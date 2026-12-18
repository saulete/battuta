import { execFile, spawn } from 'node:child_process';
import { lstat, mkdtemp, readdir, realpath, rename, rm, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { withoutSecrets } from './exec.ts';

/** How long a clone may take: it runs before a session starts in its new worktree. */
export const CLONE_TIMEOUT_MS = 15_000;

type Command = [string, string[]];

/**
 * The program that copies `src` to `dest` only by cloning (copy on write: no data copied, almost no
 * disk used until a file changes). macOS: `cp -c`, which on a volume that cannot clone would quietly
 * copy every byte, so it is used on APFS only. Linux: `cp --reflink=always` (btrfs, xfs…), which fails
 * rather than copy (ext4, the overlay of a container). Windows: none (Node's own clone flag is not
 * done there, nor on macOS).
 */
function cloneCommand(src: string, dest: string): Command | null {
  if (process.platform === 'darwin') return ['/bin/cp', ['-c', '-a', '--', src, dest]];
  if (process.platform === 'linux') return ['cp', ['--reflink=always', '-a', '--', src, dest]];
  return null;
}

/** Whether a volume can clone, by its device id: asked once per volume while Battuta runs. */
const clones = new Map<number, Promise<boolean>>();

/**
 * Whether the volume of `src` can clone: on macOS, APFS as `mount` says; on Linux, one file of `src`
 * cloned for real into `work` (it fails at once on ext4 or an overlay, instead of after thousands of
 * files). Windows: no.
 */
function canClone(dev: number, src: string, work: string): Promise<boolean> {
  let v = clones.get(dev);
  if (!v) {
    v = (process.platform === 'darwin' ? onApfs(src) : process.platform === 'linux' ? oneFileClones(src, work) : Promise.resolve(false)).catch(() => false);
    clones.set(dev, v);
  }
  return v;
}

/** The type of the deepest mount point holding the folder, as `mount` says, is APFS. */
async function onApfs(folder: string): Promise<boolean> {
  const real = await realpath(folder);
  const out = await new Promise<string>((done) => {
    execFile('/sbin/mount', [], { timeout: 5_000, env: withoutSecrets() }, (err, stdout) => done(err ? '' : String(stdout)));
  });
  let best: { at: string; type: string } | null = null;
  for (const line of out.split('\n')) {
    // «/dev/disk3s5 on /System/Volumes/Data (apfs, local, journaled)»; a mount point may have spaces.
    const m = /^.+? on (\/.*) \(([^,)]+)/.exec(line);
    if (!m) continue;
    const at = m[1]!;
    const holds = at === '/' || real === at || real.startsWith(`${at}/`);
    if (holds && (!best || at.length > best.at.length)) best = { at, type: m[2]! };
  }
  return best?.type === 'apfs';
}

/** One plain file at the top of `src`, cloned into `work` with `cp --reflink=always`. */
async function oneFileClones(src: string, work: string): Promise<boolean> {
  const file = (await readdir(src, { withFileTypes: true })).find((e) => e.isFile());
  if (!file) return false;
  const probe = join(work, 'probe');
  const ok = await runUntil(['cp', ['--reflink=always', '--', join(src, file.name), probe]], 5_000);
  await rm(probe, { force: true }).catch(() => {});
  return ok;
}

/** One clone at a time: each is thousands of files on the same disk. */
let turn: Promise<unknown> = Promise.resolve();

/**
 * Clones the folder `src` to `dest`, which must not exist yet: first into a new folder inside
 * `scratch` (a folder git ignores, on the same volume as `src`), then moved to `dest` in one rename, so
 * `dest` is never left half made. `drop` are folders of the copy removed before it moves (caches that
 * keep absolute paths of `src`). True when `dest` is the whole clone. Nothing is copied where cloning
 * is not possible (another volume, a filesystem that cannot clone), and nothing is left behind when it
 * fails or takes longer than `timeoutMs`: the copy is stopped first, then its half is removed.
 * `command` is for tests: the program that clones, with the volume taken as able.
 */
export function cloneDir(src: string, dest: string, o: { scratch: string; drop?: string[]; timeoutMs?: number; command?: (src: string, dest: string) => Command | null }): Promise<boolean> {
  const mine = turn.then(() => cloneNow(src, dest, o), () => cloneNow(src, dest, o));
  turn = mine.catch(() => false);
  return mine;
}

async function cloneNow(src: string, dest: string, o: { scratch: string; drop?: string[]; timeoutMs?: number; command?: (src: string, dest: string) => Command | null }): Promise<boolean> {
  if (await lstat(dest).then(() => true, () => false)) return false;
  const [from, into] = await Promise.all([lstat(src).catch(() => null), stat(o.scratch).catch(() => null)]);
  // On another volume even a clone command copies every byte.
  if (!from?.isDirectory() || !into?.isDirectory() || from.dev !== into.dev) return false;
  const work = await mkdtemp(join(o.scratch, 'clone-')).catch(() => null);
  if (!work) return false;
  const half = join(work, 'copy');
  try {
    if (!o.command && !(await canClone(from.dev, src, work))) return false;
    const cmd = o.command ? o.command(src, half) : cloneCommand(src, half);
    if (!cmd || !(await runUntil(cmd, o.timeoutMs ?? CLONE_TIMEOUT_MS))) return false;
    for (const d of o.drop ?? []) await rm(join(half, d), { recursive: true, force: true });
    // Made meanwhile (an install started at the same time): theirs stays, the clone goes.
    if (await lstat(dest).then(() => true, () => false)) return false;
    await rename(half, dest);
    return true;
  } catch {
    return false;
  } finally {
    await rm(work, { recursive: true, force: true, maxRetries: 3 }).catch(() => {});
  }
}

/** Runs the program; true if it ended well in time. Past the time it is killed, and only once it has ended does this return. */
function runUntil([bin, args]: Command, timeoutMs: number): Promise<boolean> {
  return new Promise((done) => {
    const child = spawn(bin, args, { stdio: 'ignore', env: withoutSecrets(), windowsHide: true });
    let late = false;
    const timer = setTimeout(() => { late = true; child.kill('SIGKILL'); }, timeoutMs);
    child.on('error', () => { clearTimeout(timer); done(false); });
    child.on('close', (code) => { clearTimeout(timer); done(!late && code === 0); });
  });
}
