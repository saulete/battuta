import { constants, chmod, copyFile, cp, link, lstat, mkdir, readdir, readlink, rename, rm, rmdir, symlink, utimes } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { renameWithRetry } from './durable.ts';

/** The two calls that behave differently across disks; the tests swap them (EXDEV, EPERM). */
export interface MoveOps { rename: typeof rename; link: typeof link }
/** What moveTo uses: the rename, and a `mkdir` the tests swap to change a place right after it. */
export type MoveToOps = Pick<MoveOps, 'rename'> & { mkdir?: typeof mkdir };
/** What moveNoClobber uses: the two ways it claims a name, and a `mkdir` the tests swap. */
export type MoveNoClobberOps = Partial<MoveOps> & { mkdir?: typeof mkdir };
const fsOps: MoveOps = { rename, link };
const codeOf = (e: unknown) => (e as NodeJS.ErrnoException).code;

/**
 * Moves a file or folder, also across disks (copy, then remove). Returns false if it was not there.
 * Never overwrites: if the destination exists it fails with EEXIST (a restore must not pisar a
 * transcript that came back meanwhile). Links inside are copied as they
 * are: a relative one still points to its neighbour, never back into the source.
 *
 * Across disks (as moveNoClobber copies): a copy that fails takes back what it made at `to`, never
 * what another process put there, and `from` is untouched. Once the copy is whole the move counts as done even if `from` cannot be removed
 * entirely (a locked file): what is left there is logged, never a reason to undo, because undoing
 * would remove the only whole copy.
 *
 * `guard` (a trash restore) looks at the place again and throws to refuse: before the
 * mkdir, after it, and right before the rename (and the copy across disks), so the time between the
 * look and the move is as short as it can be. It cannot be zero: Node has no renameat with
 * O_NOFOLLOW nor a way to rename relative to an open folder, so a parent swapped for a link in the
 * instant between the last look and the rename is still followed.
 */
export async function moveTo(from: string, to: string, ops: MoveToOps = fsOps, guard?: () => Promise<void>): Promise<boolean> {
  // Both looked at themselves, never through a link: a relative link kept in the trash leads nowhere
  // from there and still goes back, and a dangling link at `to` is something there, never replaced.
  if (!(await lstat(from).then(() => true, () => false))) return false;
  if (await lstat(to).then(() => true, () => false)) throw Object.assign(new Error(`exists: ${to}`), { code: 'EEXIST' });
  await guard?.();
  await (ops.mkdir ?? mkdir)(dirname(to), { recursive: true });
  await guard?.();
  try {
    await renameWithRetry(from, to, { rename: ops.rename ?? rename });
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'EXDEV') throw e;
    // Copied as moveNoClobber copies, the name claimed first: a folder another process made at `to`
    // meanwhile is never merged into, and a failed copy takes back only what this call made.
    const otherDisk = () => Promise.reject(Object.assign(new Error('EXDEV'), { code: 'EXDEV' }));
    const made = await moveNoClobber(from, to, { rename: otherDisk, link: otherDisk, ...(ops.mkdir ? { mkdir: ops.mkdir } : {}) }, guard);
    if (!made) throw Object.assign(new Error(`exists: ${to}`), { code: 'EEXIST' });
  }
  return true;
}

/**
 * Moves `from` to `to` only if nothing at all is there (also no link, not even a dangling one),
 * claiming the name in one step so a file that appears meanwhile is never overwritten. False if
 * the name is taken. A file is linked, or copied with its time and mode where a hard link cannot
 * be made (another disk, exFAT, SMB…); a link stays a link; a folder takes an empty one it made
 * itself and, across disks, gets its contents copied in («Restaurar como copia»). What it
 * made is removed if it fails, and `from` goes only once the copy is whole.
 *
 * `guard` (a trash restore) looks at the place again and throws to refuse: before the
 * mkdir, and right before the name is claimed (the link, the folder or the copy), so a parent
 * swapped for a link between the caller's look and the claim is not followed. As in moveTo, that
 * instant cannot be closed entirely: Node has no renameat with O_NOFOLLOW.
 */
export async function moveNoClobber(from: string, to: string, ops: MoveNoClobberOps = fsOps, guard?: () => Promise<void>): Promise<boolean> {
  const renameInto = ops.rename ?? fsOps.rename;
  const linkInto = ops.link ?? fsOps.link;
  const makeDir = ops.mkdir ?? mkdir;
  const st = await lstat(from);
  await guard?.();
  await makeDir(dirname(to), { recursive: true });
  await guard?.();
  const taken = (e: unknown) => { if (codeOf(e) === 'EEXIST') return false; throw e; };
  if (st.isSymbolicLink()) {
    try { await symlink(await readlink(from), to); } catch (e) { return taken(e); }
  } else if (st.isDirectory()) {
    // The name is claimed with an empty folder first, so a file or a folder that appears there is
    // never replaced (Windows says EPERM when the rename would meet anything). Over that empty folder
    // a rename replaces it on macOS and Linux; on Windows it cannot (it says EPERM), so the contents
    // are copied in. Across disks it is the same copy.
    try { await makeDir(to); } catch (e) { return taken(e); }
    try {
      // Over the empty folder just made: a rename replaces an empty folder, never one with anything.
      await guard?.();
      await renameWithRetry(from, to, { rename: renameInto });
      return true;
    } catch (e) {
      const code = codeOf(e);
      const cannotReplace = code === 'EXDEV' || (process.platform === 'win32' && code !== undefined && ['EPERM', 'EACCES', 'ENOTEMPTY'].includes(code));
      if (!cannotReplace) { await rmdir(to).catch(() => {}); throw e; }
    }
    const copied: string[] = [];
    try {
      await guard?.();
      // Into the folder just made, child by child: anything that appeared there meanwhile is an
      // error (never skipped: `from` is removed after), and links are copied as they are.
      for (const name of await readdir(from)) {
        const dest = join(to, name);
        if (await somethingAt(dest)) throw Object.assign(new Error(`exists: ${dest}`), { code: 'EEXIST' });
        try {
          await cp(join(from, name), dest, { recursive: true, preserveTimestamps: true, force: false, errorOnExist: true, verbatimSymlinks: true });
        } catch (e) {
          // A name that appeared between the look and the copy is not ours: left alone.
          if (codeOf(e) !== 'EEXIST') copied.push(dest);
          throw e;
        }
        copied.push(dest);
      }
      await chmod(to, st.mode & 0o7777).catch(() => {});
      await utimes(to, st.atime, st.mtime).catch(() => {});
    } catch (e) {
      // Only what this call copied goes; what another process put in the claimed folder stays, and the
      // folder itself goes only if that leaves it empty.
      for (const dest of copied.reverse()) await rm(dest, { recursive: true, force: true }).catch(() => {});
      await rmdir(to).catch(() => {});
      throw e;
    }
  } else {
    try { await linkInto(from, to); } catch (e) {
      if (codeOf(e) === 'EEXIST') return false;
      await guard?.();
      try { await copyFile(from, to, constants.COPYFILE_EXCL); } catch (e2) {
        if (codeOf(e2) === 'EEXIST') return false;
        await rm(to, { force: true }).catch(() => {});
        throw e2;
      }
      await chmod(to, st.mode & 0o7777).catch(() => {});
      await utimes(to, st.atime, st.mtime).catch(() => {});
    }
  }
  // The copy is whole: what cannot be removed from the trash (a file another program holds on
  // Windows) is left there and said, never a failed restore.
  await rm(from, { recursive: true, force: true }).catch((e: unknown) => console.error(`moved to ${to}, but some of ${from} is left:`, e));
  return true;
}

/** Anything at `path`, also a link (even a dangling one). */
export async function somethingAt(path: string): Promise<boolean> {
  return lstat(path).then(() => true, () => false);
}

/** `path` itself is a link (lstat, never following it); false if nothing is there. */
export async function isLink(path: string): Promise<boolean> {
  return lstat(path).then((s) => s.isSymbolicLink(), () => false);
}

export async function removeForever(path: string): Promise<void> {
  await rm(path, { recursive: true, force: true });
}

/** The folders right inside `dir` (none if it is not there), and when each last changed. */
export async function foldersIn(dir: string): Promise<{ path: string; mtimeMs: number }[]> {
  const out = [];
  for (const d of await readdir(dir, { withFileTypes: true }).catch(() => [])) {
    if (!d.isDirectory()) continue;
    const path = join(dir, d.name);
    out.push({ path, mtimeMs: (await lstat(path).catch(() => null))?.mtimeMs ?? 0 });
  }
  return out;
}

/** The bytes of a file, or of everything inside a folder (links as themselves); 0 if not there. */
export async function sizeOf(path: string): Promise<number> {
  const st = await lstat(path).catch(() => null);
  if (!st) return 0;
  if (!st.isDirectory()) return st.size;
  let n = 0;
  for (const name of await readdir(path).catch(() => [])) n += await sizeOf(join(path, name));
  return n;
}

/** What a file or folder is now: its bytes (all inside, for a folder) and its time; null if not there. */
export async function fingerprint(path: string): Promise<{ size: number; mtimeMs: number } | null> {
  const st = await lstat(path).catch(() => null);
  return st ? { size: await sizeOf(path), mtimeMs: st.mtimeMs } : null;
}

/** The names inside a folder (none if it is not there). */
export async function namesIn(dir: string): Promise<string[]> {
  return readdir(dir).catch(() => []);
}

/** Removes a folder only if it is empty; anything else (not there, not empty) is left as it is. */
export async function removeIfEmpty(path: string): Promise<void> {
  await rmdir(path).catch(() => {});
}

export const nameOf = basename;
export const joinPath = join;
