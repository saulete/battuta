import { stat as fsStat, lstat, mkdir, readdir, realpath, writeFile } from 'node:fs/promises';
import { existsSync, lstatSync, realpathSync, statSync } from 'node:fs';
import { basename, dirname, join, resolve, sep } from 'node:path';

/** The system refused a read (EPERM/EACCES: on a Mac, a folder Battuta has no permission for). */
export const isDenied = (e: unknown): boolean => ['EPERM', 'EACCES'].includes((e as NodeJS.ErrnoException | null)?.code ?? '');

const real = new Map<string, string>();
/** A path with its links resolved (cached), so a linked temp folder and its real path compare equal. */
export function canonical(p: string): string {
  let r = real.get(p);
  if (r === undefined) {
    try {
      r = realpathSync(p);
      if (real.size > 5000) real.clear();
      real.set(p, r);
    } catch {
      // Not there (yet): resolved as given, and never kept: it may be a link the next time.
      r = resolve(p);
    }
  }
  return r;
}

/**
 * A path as it really is, also when it does not exist yet: its nearest existing ancestor with its
 * links resolved, and the rest as given (not cached: for one-off paths, not folders compared often).
 */
export const realSpelling = (p: string): string => nearestReal(p, (q) => realpathSync(q));

/** `p` through `real` at its nearest existing ancestor, the rest as given; `p` resolved when none is there. */
function nearestReal(p: string, real: (q: string) => string): string {
  let probe = resolve(p);
  const rest: string[] = [];
  for (;;) {
    try { return join(real(probe), ...rest.reverse()); } catch {
      const parent = dirname(probe);
      if (parent === probe) return resolve(p);
      rest.push(basename(probe));
      probe = parent;
    }
  }
}

/**
 * realSpelling without blocking: the same nearest existing ancestor and rest, resolved
 * by the system's realpath in the background (fs.promises.realpath), so a folder of thousands of
 * links does not stop the server while each one is resolved. The system's realpath may spell a path
 * otherwise than realSpelling (a Windows short name or subst drive): realSpellingNative gives the
 * roots in that spelling too, so both always meet.
 */
export async function realSpellingNow(p: string, opts: { strict?: boolean } = {}): Promise<string> {
  let probe = resolve(p);
  const rest: string[] = [];
  for (;;) {
    try {
      const here = await realpath(probe);
      // A path under something that is not a folder is blocked, also where the system answers ENOENT
      // for it (Windows does with a file on the way): strict does not take it as a missing name.
      if (opts.strict && rest.length && !(await fsStat(probe)).isDirectory()) {
        throw Object.assign(new Error(`ENOTDIR: not a directory, realpath '${p}'`), { code: 'ENOTDIR' });
      }
      return join(here, ...rest.reverse());
    } catch (e) {
      // Strict: a path blocked by something that is not a missing name (ENOTDIR, EACCES, ELOOP) is
      // an error, not a path to take as it reads.
      if (opts.strict && (e as NodeJS.ErrnoException).code !== 'ENOENT') throw e;
      const parent = dirname(probe);
      if (parent === probe) return resolve(p);
      rest.push(basename(probe));
      probe = parent;
    }
  }
}

/** realSpelling through the system's realpath, as realSpellingNow spells it (synchronous: for roots worked out once). */
export const realSpellingNative = (p: string): string => nearestReal(p, (q) => realpathSync.native(q));

/** The folders without repeats, comparing their real paths; the first spelling of each is kept. */
export function uniqueFolders(paths: Iterable<string>): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const p of paths) {
    const key = canonical(p);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(p);
  }
  return out;
}

/** A link whose target is not there (writing through it may create a file anywhere). */
export function danglingLink(abs: string): boolean {
  try {
    if (!lstatSync(abs).isSymbolicLink()) return false;
  } catch {
    return false;
  }
  try { realpathSync(abs); return false; } catch { return true; }
}

/** True if `child` is `parent` or inside it. */
export function within(child: string, parent: string): boolean {
  const c = canonical(child);
  const p = canonical(parent);
  return c === p || c.startsWith(p.endsWith(sep) ? p : p + sep);
}

/**
 * A path as the forbidden check compares it: without case, everywhere. A home folder on a
 * disk that does not tell case apart (APFS and NTFS by default; exFAT or SMB on Linux, where
 * realpath keeps the case it is given) reaches `~/.ssh` spelt `~/.SSH`. Which disk a path is on
 * cannot be told reliably (the home folder, a moved store and a mount inside the home may each be
 * on another), so the check never tells case apart. The price, on a disk that does: a file or
 * folder whose name differs from a forbidden one only by case (`.SSH` next to `.ssh`) is hidden too.
 *
 * Folded as such disks fold: composed (NFC, so an accent typed apart is
 * the same letter), then lower, upper and lower case again, so `ſ` (long s) is `s`, `ß` and `ẞ`
 * are `ss`, `ı` is `i` and the Kelvin sign is `k`: on APFS `~/.ſſh` and `~/.ẞh` are `~/.ssh`.
 * Lower case alone left those apart; the first lower case is for `ẞ`, whose upper case is itself.
 * Folding twice gives the same. Full-width letters (`ｓ`) stay full-width, as on those disks.
 */
export const foldCase = (p: string) => p.normalize('NFC').toLowerCase().toUpperCase().toLowerCase();

/** `child` is `parent` or inside it, whatever the case of their letters (foldCase), with their links resolved. */
export function withinFolded(child: string, parent: string): boolean {
  const c = foldCase(canonical(child));
  const p = foldCase(canonical(parent));
  return c === p || c.startsWith(p.endsWith(sep) ? p : p + sep);
}

/** True if the path exists and is a folder. */
export async function isDirectory(path: string): Promise<boolean> {
  try {
    return (await fsStat(path)).isDirectory();
  } catch {
    return false;
  }
}

/** A path with its links resolved now, without any cache (a file can become a link); null if it is not there. */
export async function realPathNow(path: string): Promise<string | null> {
  return realpath(path).catch(() => null);
}

/** True if the path is a plain file now (its metadata only: a cloud placeholder is never downloaded). */
export async function isFile(path: string): Promise<boolean> {
  try {
    return (await fsStat(path)).isFile();
  } catch {
    return false;
  }
}

/**
 * Whether the path is there, by `lstat` alone: `missing` only when the system says ENOENT; any other
 * refusal (EACCES, ELOOP…) is `error`, and the caller must not take it for a file that was not there.
 */
export async function presence(path: string): Promise<'there' | 'missing' | 'error'> {
  try {
    await lstat(path);
    return 'there';
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'ENOENT' ? 'missing' : 'error';
  }
}

/** Size and modification time, or null if it does not exist. */
export async function stat(path: string): Promise<{ size: number; mtimeMs: number } | null> {
  try {
    const s = await fsStat(path);
    return { size: s.size, mtimeMs: s.mtimeMs };
  } catch {
    return null;
  }
}

/**
 * Bytes on disk of a folder, links not followed, `skip` folders (absolute) left out. Stops after
 * `deadlineMs` and says so: a huge folder gives a lower bound instead of blocking a page.
 */
export async function folderSize(path: string, opts: { skip?: string[]; deadlineMs?: number } = {}): Promise<{ bytes: number; complete: boolean }> {
  const skip = new Set((opts.skip ?? []).map((p) => resolve(p)));
  const end = Date.now() + (opts.deadlineMs ?? 4000);
  let bytes = 0;
  const stack = [resolve(path)];
  while (stack.length) {
    if (Date.now() > end) return { bytes, complete: false };
    const dir = stack.pop()!;
    let names: string[];
    try { names = await readdir(dir); } catch { continue; }
    for (const n of names) {
      const p = join(dir, n);
      if (skip.has(p)) continue;
      const st = await lstat(p).catch(() => null);
      if (!st) continue;
      if (st.isDirectory()) stack.push(p);
      else if (st.isFile()) bytes += st.size;
    }
  }
  return { bytes, complete: true };
}

/** True now if the path is a folder, links followed (a shell's `cd` goes there). */
export function folderThere(path: string): boolean {
  try { return statSync(path).isDirectory(); } catch { return false; }
}

/** True if the folder holds a `.git` entry (a checkout's root: a repo, or a worktree's file). */
export function holdsGit(dir: string): boolean {
  return existsSync(join(dir, '.git'));
}

/**
 * Which folder this is: its device, inode and, where the disk keeps it, its birth time,
 * so a folder removed and made again at the same path is told apart. Links are not followed: a link
 * (or anything that is not a folder) gives null, as does a path that is not there.
 */
export interface FolderIdentity { dev: string; ino: string; birth?: string }
export function folderIdentity(path: string): FolderIdentity | null {
  try {
    const st = lstatSync(path, { bigint: true });
    if (!st.isDirectory()) return null;
    return { dev: String(st.dev), ino: String(st.ino), ...(st.birthtimeNs > 0n ? { birth: String(st.birthtimeNs) } : {}) };
  } catch {
    return null;
  }
}

/** The same folder: same device and inode and, when both know it, the same birth time. */
export const sameFolderIdentity = (a: FolderIdentity, b: FolderIdentity): boolean =>
  a.dev === b.dev && a.ino === b.ino && (a.birth === undefined || b.birth === undefined || a.birth === b.birth);

/** A path's own modification time (ms), or null if it cannot be read. */
export function mtimeOf(path: string): Promise<number | null> {
  return fsStat(path).then((st) => st.mtimeMs, () => null);
}

/** Folders a «last change» walk never goes into: git's own and rebuildable ones. */
const NOT_WORK = new Set(['.git', 'node_modules', '.venv', 'venv', 'target', 'dist', 'build', '.next', '__pycache__', '.cache', '.turbo', '.gradle', '.parcel-cache']);

/**
 * When something in a folder last changed (ms): the newest time of the folder, its files and
 * subfolders (a removed file changes its folder's), without `.git`, `node_modules` and other rebuildable folders,
 * links not followed. Bounded: at most `maxEntries` entries and `deadlineMs`; then the newest seen
 * so far. Null if nothing could be read.
 */
export async function lastChangeIn(path: string, opts: { maxEntries?: number; deadlineMs?: number } = {}): Promise<number | null> {
  const end = Date.now() + (opts.deadlineMs ?? 2000);
  let left = opts.maxEntries ?? 5000;
  // The folder itself too: removing a file at its top changes only its time.
  // The folder git lists may itself be a link: followed for it, not for what is inside.
  const self = await fsStat(resolve(path)).catch(() => null);
  if (!self?.isDirectory()) return null;
  let newest: number | null = self.mtimeMs;
  const stack = [resolve(path)];
  while (stack.length && left > 0 && Date.now() <= end) {
    const dir = stack.pop()!;
    let names: string[];
    try { names = await readdir(dir); } catch { continue; }
    for (const n of names) {
      if (NOT_WORK.has(n)) continue;
      if (--left < 0) break;
      const st = await lstat(join(dir, n)).catch(() => null);
      if (!st) continue;
      if (newest === null || st.mtimeMs > newest) newest = st.mtimeMs;
      if (st.isDirectory()) stack.push(join(dir, n));
    }
  }
  return newest === null ? null : Math.floor(newest);
}

/** Writes a file, making its folder (the fake engine's stand-in for what a command would leave). */
export async function writeWithFolder(path: string, data: Buffer): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, data);
}
