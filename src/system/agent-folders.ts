import { execFile } from 'node:child_process';
import { chmod, lstat, mkdir, readdir, rm, writeFile, chown } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { withoutSecrets } from './exec.ts';

/**
 * The folders an assistant that is not Claude Code works with: Battuta's user's alone, and
 * empty where nobody but Battuta should put anything. Each failure says where and why, as
 * `agent-folder: <label> <not-own | not-alone | not-empty>` (the page says it in the person's language).
 */
const uid = (): number | null => (typeof process.getuid === 'function' ? process.getuid() : null);
const folderError = (label: string, why: string) => new Error(`agent-folder: ${label} ${why}`);

/**
 * A folder of Battuta's user alone (owner only, not a link), made so if missing. `passable`: one on the
 * way others pass through (0711 with an extension's launcher): nobody else may write it.
 */
export async function ownFolder(dir: string, label: string, passable = false): Promise<void> {
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const st = await lstat(dir).catch(() => null);
  if (!st || st.isSymbolicLink() || !st.isDirectory()) throw folderError(label, 'not-own');
  const me = uid();
  const closed = passable ? (st.mode & 0o022) === 0 : (st.mode & 0o077) === 0;
  if (me !== null && (st.uid !== me || !closed)) throw folderError(label, 'not-alone');
}

/**
 * Nothing in it, or not there at all; a link in its place is refused too. `welcome`: an entry the
 * assistant writes there itself, let stay. The first other entry is named, by name only.
 */
export async function emptyFolder(dir: string, label: string, welcome?: (path: string, name: string) => Promise<boolean>): Promise<void> {
  const st = await lstat(dir).catch(() => null);
  if (!st) return;
  if (st.isSymbolicLink() || !st.isDirectory()) throw folderError(label, 'not-own');
  for (const name of (await readdir(dir)).sort()) {
    if (welcome && await welcome(join(dir, name), name).catch(() => false)) continue;
    throw folderError(label, `not-empty (${name})`);
  }
}

/**
 * A small plain file of Battuta's user (opened without following a link) whose JSON passes `shape`.
 * Its content is only parsed and given to `shape`: never kept, logged or put in an error.
 */
export async function plainJsonOfShape(path: string, maxBytes: number, shape: (v: unknown) => boolean): Promise<boolean> {
  const { open } = await import('node:fs/promises');
  const { constants } = await import('node:fs');
  // Where the system has no O_NOFOLLOW (Windows), the link is seen here.
  const l = await lstat(path).catch(() => null);
  if (!l || l.isSymbolicLink() || !l.isFile()) return false;
  const f = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0)).catch(() => null);
  if (!f) return false;
  try {
    const st = await f.stat();
    const me = uid();
    if (!st.isFile() || st.size > maxBytes || (me !== null && st.uid !== me)) return false;
    const text = await f.readFile('utf8');
    try { return shape(JSON.parse(text)); } catch { return false; }
  } finally { await f.close(); }
}

/** The path when it is a plain file there, never a link (which could lead anywhere); else null. */
export async function plainFile(path: string): Promise<string | null> {
  const st = await lstat(path).catch(() => null);
  return st && st.isFile() && !st.isSymbolicLink() ? path : null;
}

/**
 * Whether a program in that folder can run (a volume mounted «noexec» cannot): a tiny script written
 * there, run, and removed. On Windows there is no such mount: true.
 */
export async function canExecuteIn(dir: string): Promise<boolean> {
  if (process.platform === 'win32') return true;
  await ownFolder(dir, 'tmp');
  const probe = join(dir, `.exec-probe-${process.pid}`);
  await writeFile(probe, '#!/bin/sh\nexit 0\n', { mode: 0o700 });
  await chmod(probe, 0o700);
  try {
    return await new Promise<boolean>((resolve) => execFile(probe, [], { timeout: 5000, env: withoutSecrets() }, (err) => resolve(!err)));
  } finally { await rm(probe, { force: true }); }
}

/** A folder Battuta writes again for each start, removed first. */
export async function removeTree(dir: string): Promise<void> {
  await rm(dir, { recursive: true, force: true });
}

/**
 * With an extension's launcher, an assistant runs as the person's own user, who must
 * reach what is on its way (the program, the person's folders) without seeing anything else. Each
 * folder of `chain` becomes 0711 (passed through by name, never listed), `end` 0755; everything else in
 * those folders is closed to others (what Battuta owns is closed here; anything still open stops it).
 * When the launcher gives the person's user and the system has ACLs, `u:<uid>:--x` too. Never through
 * a link.
 */
export async function openChain(chain: readonly string[], end: string, forUid?: number, endMode = 0o755): Promise<void> {
  for (const d of chain) await passable(d, 0o711);
  await passable(end, endMode);
  const keep = new Set<string>([...chain.slice(1), end]);
  for (const d of chain) {
    for (const n of await readdir(d)) {
      const p = join(d, n);
      if (keep.has(p)) continue;
      const st = await lstat(p).catch(() => null);
      if (st && !st.isSymbolicLink() && st.uid === uid() && (st.mode & 0o077) !== 0) await chmod(p, st.mode & 0o7700 & ~0o077);
    }
  }
  if (forUid !== undefined) await allowThrough([...chain, end], forUid);
  await closedAround(chain, keep);
}

/** Linux with ACLs: that user may pass through these folders (`u:<uid>:--x`); 0711 stays as the fallback. */
export async function allowThrough(dirs: readonly string[], forUid: number): Promise<void> {
  if (process.platform !== 'linux') return;
  for (const d of dirs) await new Promise<void>((r) => execFile('setfacl', ['-m', `u:${forUid}:--x`, d], { env: withoutSecrets() }, () => r()));
}

async function passable(dir: string, mode: number): Promise<void> {
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const st = await lstat(dir).catch(() => null);
  if (!st || st.isSymbolicLink() || !st.isDirectory()) throw folderError(basename(dir), 'not-own');
  const me = uid();
  if (me !== null && st.uid !== me) throw folderError(basename(dir), 'not-own');
  if ((st.mode & 0o777) !== mode) await chmod(dir, mode);
}

/** Nothing in the folders of `chain` but what is on the way (`keep`) is reachable by others. */
export async function closedAround(chain: readonly string[], keep: ReadonlySet<string>): Promise<void> {
  for (const d of chain) {
    const st = await lstat(d).catch(() => null);
    if (!st || st.isSymbolicLink() || (st.mode & 0o022) !== 0) throw folderError(basename(d), 'not-alone');
    for (const n of await readdir(d)) {
      const p = join(d, n);
      if (keep.has(p)) continue;
      const c = await lstat(p).catch(() => null);
      // A link's own mode means nothing: what it points to keeps its own.
      if (c && !c.isSymbolicLink() && (c.mode & 0o077) !== 0) throw folderError(n, 'open-to-others');
    }
  }
}

/**
 * A copy the person's own user reads through its group (the Library's skills in `config`):
 * folders 0750 and files 0640, never through a link; the group comes from `config`'s own (setgid).
 */
export async function shareRead(dir: string): Promise<void> {
  const st = await lstat(dir).catch(() => null);
  if (!st || st.isSymbolicLink()) return;
  if (st.isDirectory()) {
    await chmod(dir, 0o750);
    for (const n of await readdir(dir)) await shareRead(join(dir, n));
  } else if (st.isFile()) await chmod(dir, 0o640);
}

/**
 * One file (or folder) the person's own user reads through its group, given that group explicitly from
 * `groupOf` (the person's `config`): a file made later inside a folder is never left with the core's own
 * group, as a setgid bit chmod may drop would. Never through a link.
 */
export async function shareOne(path: string, groupOf: string): Promise<void> {
  const st = await lstat(path).catch(() => null);
  if (!st || st.isSymbolicLink()) return;
  const group = await lstat(groupOf).catch(() => null);
  if (group) await chown(path, -1, group.gid).catch(() => {});
  await chmod(path, st.isDirectory() ? 0o750 : 0o640);
}

/** Whether `path` has the group of `groupOf` (both looked at with lstat; a missing one: no). */
export async function sameGroup(path: string, groupOf: string): Promise<boolean> {
  const [a, b] = await Promise.all([lstat(path).catch(() => null), lstat(groupOf).catch(() => null)]);
  return !!a && !!b && a.gid === b.gid;
}

export interface StatLike { uid: number; gid: number; mode: number; isDirectory(): boolean; isSymbolicLink(): boolean }

/**
 * A person's OpenCode folders when it runs as their own user (after the launcher's `prepareAgentHome`):
 * their parent the core's (0711, nobody else writes it); `config` and `system` the core's, of the
 * person's group, 0750 (the person reads them, cannot write them); `data`, `state`, `cache`, `tmp` and
 * `home` the person's, 0700. Looked at one by one with lstat: a link anywhere is refused.
 */
export async function verifyAgentHome(base: string, home: { uid: number; gid: number }, me: { uid: number }, look: (p: string) => Promise<StatLike | null> = (p) => lstat(p).catch(() => null)): Promise<void> {
  const check = async (path: string, label: string, owner: number, ok: (s: StatLike) => boolean) => {
    const s = await look(path);
    if (!s || s.isSymbolicLink() || !s.isDirectory() || s.uid !== owner) throw folderError(label, 'not-own');
    if (!ok(s)) throw folderError(label, 'not-alone');
  };
  await check(base, 'assistants/opencode', me.uid, (s) => (s.mode & 0o022) === 0);
  // setgid: what the core writes there (the Library's skills) takes the person's group too.
  for (const d of ['config', 'system']) await check(join(base, d), d, me.uid, (s) => s.gid === home.gid && (s.mode & 0o777) === 0o750 && (s.mode & 0o2000) !== 0);
  for (const d of ['data', 'state', 'cache', 'tmp', 'home']) await check(join(base, d), d, home.uid, (s) => (s.mode & 0o077) === 0);
}
