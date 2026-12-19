import { execFileSync, type ChildProcess } from 'node:child_process';
import { readdirSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, realpath, rm, stat, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { homedir, tmpdir } from 'node:os';
import { isAbsolute, join, parse, relative, resolve, sep } from 'node:path';

/**
 * The node_modules folder Node takes this checkout's packages from, as it resolves `zod`: the
 * checkout's own, or one above it (a git worktree inside another checkout has none of its own).
 * A test that links the packages into a temporary folder links this one, never `../node_modules`.
 */
export function packagesFolder(): string {
  const found = createRequire(import.meta.url).resolve('zod');
  const mark = `${sep}node_modules${sep}`;
  const at = found.lastIndexOf(mark);
  if (at < 0) throw new Error(`zod is not in a node_modules folder: ${found}`);
  return found.slice(0, at + mark.length - 1);
}

/**
 * Whether `lsof` can run here: Battuta needs it to tell whether a process holds a worktree (never on
 * Windows). Tests that depend on it skip with a reason instead of failing on a machine without it.
 */
export function hasLsof(): boolean {
  if (process.platform === 'win32') return false;
  try { execFileSync('lsof', ['-v'], { stdio: 'ignore', timeout: 10_000 }); return true; } catch { return false; }
}

/**
 * Why a test that sends SIGTERM to a child does not run on Windows: libuv has no signals there,
 * so `child.kill('SIGTERM')` ends the process at once, and the drain its handler would do is never
 * seen. False where a signal reaches the process and its handler runs.
 */
export function noSignals(platform: NodeJS.Platform = process.platform): string | false {
  return platform === 'win32' ? 'Windows has no SIGTERM: the process ends at once, with no drain to wait for' : false;
}

/** Where test folders may be made, best first: the system's temporary folder, then fallbacks. */
function tempCandidates(): string[] {
  const out = [tmpdir()];
  if (process.platform === 'darwin') {
    try { out.push(execFileSync('getconf', ['DARWIN_USER_TEMP_DIR'], { encoding: 'utf8', timeout: 10_000 }).trim()); } catch { /* none */ }
  }
  if (process.platform !== 'win32') out.push('/tmp', '/var/tmp');
  return out.filter(Boolean);
}

const within = (child: string, parent: string): boolean => {
  const fold = (p: string) => (process.platform === 'darwin' || process.platform === 'win32' ? p.toLowerCase() : p);
  const r = relative(fold(parent), fold(child));
  return r === '' || (!r.startsWith('..') && !isAbsolute(r));
};

/**
 * The folder test folders are made in: the first candidate that exists, is not inside the home
 * (Battuta refuses a data root or a session folder there, and a session launched from
 * Battuta has its TMPDIR under ~/.battuta) and, outside Windows, gives a new folder the process's
 * group (on macOS a folder under /tmp takes the group of /tmp, and the test launcher declares
 * the process's). With none, the system's temporary folder, as before (on Windows it is always
 * inside the home).
 */
export async function tempBase(o: { candidates?: string[]; home?: string } = {}): Promise<string> {
  const candidates = o.candidates ?? tempCandidates();
  let home: string;
  try { home = await realpath(o.home ?? homedir()); } catch { home = resolve(o.home ?? homedir()); }
  for (const c of candidates) {
    let real: string;
    try { real = await realpath(c); } catch { continue; }
    if (within(real, home) || within(home, real)) continue;
    if (process.platform !== 'win32') {
      let probe: string | undefined;
      try {
        probe = await mkdtemp(join(c, 'battuta-probe-'));
        if ((await stat(probe)).gid !== process.getgid!()) continue;
      } catch { continue; } finally { if (probe) await rm(probe, { recursive: true, force: true }); }
    }
    return c;
  }
  return tmpdir();
}

let base: Promise<string> | undefined;

/**
 * A path as the shell of a fixture command takes it (git runs filters and drivers through `sh`,
 * also on Windows, where `C:\a\b` is read as escapes): forward slashes.
 */
export const shPath = (p: string): string => p.split('\\').join('/');

/** A folder of the system on this platform, never a project: Windows' own folder, or POSIX's /etc. */
export const SYSTEM_DIR = process.platform === 'win32' ? (process.env.SystemRoot ?? 'C:\\Windows') : '/etc';

/**
 * A folder right under the root of a drive that holds none of the folders a test lives in: the
 * temporary one, the home and the checkout. Such a holder is refused for its own reason (it holds
 * the home, or a guarded folder), not as a top-level folder. The checkout's drive first, then the
 * system's: on GitHub's Windows runners the checkout's drive holds nothing but the checkout and the
 * temporary folder. It can also be listed: one this user may not open is read as missing.
 */
export function underDiskRoot(): string {
  const win = process.platform === 'win32';
  const key = (p: string) => (win ? resolve(p).toLowerCase() : resolve(p));
  const held = [tmpdir(), homedir(), process.cwd(), process.env.RUNNER_TEMP].filter((p): p is string => !!p).map(key);
  const holds = (dir: string) => held.some((p) => p === dir || p.startsWith(dir + sep));
  // A folder this user cannot list (Windows' «$RECYCLE.BIN» or «System Volume Information») reads as missing.
  const opens = (dir: string) => { try { readdirSync(dir); return true; } catch { return false; } };
  const roots = [...new Set([process.cwd(), SYSTEM_DIR].map((p) => parse(resolve(p)).root))];
  for (const root of roots) {
    const child = readdirSync(root, { withFileTypes: true })
      .filter((e) => e.isDirectory())
      .map((e) => join(root, e.name))
      .find((dir) => !holds(key(dir)) && key(dir) !== key(SYSTEM_DIR) && opens(dir));
    if (child) return child;
  }
  return roots[0]!;
}

/** Creates a fresh temporary folder, outside the home (see `tempBase`), and returns it with a cleanup function. */
export async function tempDir(prefix = 'battuta-test-'): Promise<{ dir: string; cleanup: () => Promise<void> }> {
  const dir = await mkdtemp(join(await (base ??= tempBase()), prefix));
  // Windows: a file still closing makes rmdir fail for a moment.
  return { dir, cleanup: () => rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }) };
}

/** The child's exit code, watched from now on (also when it has already exited). */
export function exitOf(child: ChildProcess): Promise<number | null> {
  if (child.exitCode !== null || child.signalCode !== null) return Promise.resolve(child.exitCode);
  return new Promise((resolve) => child.once('exit', (code) => resolve(code)));
}

/**
 * Waits for `exited`, at most `ms`: a server that never exits is killed and the test fails with what
 * it printed, instead of hanging the whole suite.
 */
export async function exitWithin(exited: Promise<number | null>, child: ChildProcess, ms: number, output: () => string): Promise<number | null> {
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      child.kill('SIGKILL');
      reject(new Error(`the server did not exit within ${ms} ms; it printed:\n${output()}`));
    }, ms);
  });
  try { return await Promise.race([exited, late]); } finally { clearTimeout(timer); }
}

/**
 * Battuta's list of its own worktrees, written before the app starts: the worktrees a
 * test made by hand count as Battuta's, as if a Battuta session had worked in them.
 */
export async function ownWorktrees(home: string, paths: string[]): Promise<void> {
  await mkdir(home, { recursive: true });
  const { folderIdentity } = await import('../src/system/fsinfo.ts');
  await writeFile(join(home, 'worktree-owners.json'), JSON.stringify({ version: 1, folders: Object.fromEntries(paths.map((p) => [p, { at: Date.now(), id: folderIdentity(p) }])) }));
}

/**
 * A worktree Battuta let go: waiting in its worktree trash (7 days, «Deshacer») or removed for good,
 * which is what happens to one nothing was ever done in (spec 6).
 */
export async function worktreeLetGo(home: string, path: string): Promise<boolean> {
  const state = JSON.parse(await readFile(join(home, 'worktrees.json'), 'utf8').catch(() => '{}')) as { trashed?: Record<string, unknown> };
  return !!state.trashed?.[path] || !(await stat(path).then(() => true, () => false));
}

/**
 * Counts the conversations' index writes made on this thread (every write method of SearchIndex)
 * until `restore()`: a pass or a rebuild that runs in its worker makes none here (work counted
 * instead of the gaps of a timer). A write method added to SearchIndex is counted too.
 */
export async function countMainThreadWrites(): Promise<{ count: () => number; restore: () => void }> {
  const { SearchIndex } = await import('../src/system/search-index.ts');
  const proto = SearchIndex.prototype as unknown as Record<string, unknown>;
  const reads = new Set(['constructor', 'search', 'usageSince', 'stats', 'fileState', 'states', 'built', 'close']);
  const names = Object.getOwnPropertyNames(SearchIndex.prototype).filter((n) => !reads.has(n) && typeof proto[n] === 'function');
  const kept = names.map((n) => [n, proto[n]] as const);
  let n = 0;
  for (const [name, f] of kept) proto[name] = function (this: unknown, ...a: unknown[]) { n++; return (f as (...x: unknown[]) => unknown).apply(this, a); };
  return { count: () => n, restore: () => { for (const [name, f] of kept) proto[name] = f; } };
}

/**
 * OpenCode turned on by the person whose data folder this is, as Ajustes leaves it:
 * for tests that start a Battuta with OpenCode already on (its program is given by the test).
 */
export async function opencodeChosen(home: string): Promise<void> {
  const { mkdir, writeFile } = await import('node:fs/promises');
  const { join } = await import('node:path');
  await mkdir(home, { recursive: true });
  await writeFile(join(home, 'assistant-settings.json'), JSON.stringify({ version: 1, opencode: { freeModels: false, on: true } }));
}
