import { realpathSync } from 'node:fs';
import { lstat, realpath, rm } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, resolve, sep } from 'node:path';

/**
 * Whether a path is strictly inside the folder its projects live in, as written or as that folder
 * really is (it may be behind a link, and Battuta keeps a project by its real path): a quick check
 * before any owner is asked, never the one that lets a folder be erased (projectFolderReal is).
 */
export function insideProjectsIn(projectsIn: string, p: string): boolean {
  if (!projectsIn.trim() || !p.trim()) return false;
  const a = resolve(p);
  const bases = [resolve(projectsIn)];
  try { bases.push(realpathSync(projectsIn)); } catch { /* not there: only as written */ }
  return bases.some((b) => a !== b && a.startsWith(b + sep));
}

/**
 * The disk of a project's working folder erased for good (src/core/project-erase/): the one check
 * before it, and removing it.
 */

/**
 * Removes a project's working folder: only a real folder inside the folder its projects live in, as
 * it really is — never through a link, never another place. True when it is gone (or was never there).
 */
export async function removeProjectFolder(projectsIn: string, path: string): Promise<boolean> {
  const base = await realpath(projectsIn).catch(() => null);
  const st = await lstat(path).catch(() => null);
  if (!st) return true;
  if (!base || !st.isDirectory() || st.isSymbolicLink()) return false;
  const real = await realpath(path).catch(() => null);
  if (!real || !real.startsWith(base + sep)) return false;
  await rm(real, { recursive: true, force: true });
  return true;
}

const inside = (p: string, base: string) => p !== base && p.startsWith(base.endsWith(sep) ? base : base + sep);

/**
 * A project's working folder as it really is, when it is one: an absolute path inside the folder its
 * projects live in, never that folder itself. Only the folders above it are resolved: the project's
 * own folder is never a link (one pointing to another project would erase that one), so its real path
 * is `realpath(dirname(path))` + `basename(path)`. One already gone (a stop after it was removed) is
 * taken that way too, or as written when its parent is gone. Null for anything else: nothing of it is
 * erased.
 */
export async function projectFolderReal(projectsIn: string, path: string): Promise<string | null> {
  if (!path.trim() || !isAbsolute(path) || !projectsIn.trim()) return null;
  const written = resolve(path);
  const within = resolve(projectsIn);
  const withinReal = await realpath(within).catch(() => null);
  const st = await lstat(written).catch(() => null);
  if (st && (st.isSymbolicLink() || !st.isDirectory())) return null;
  const parent = await realpath(dirname(written)).catch(() => null);
  if (parent) {
    const real = join(parent, basename(written));
    return withinReal && inside(real, withinReal) ? real : null;
  }
  if (st) return null;
  return inside(written, within) || (!!withinReal && inside(written, withinReal)) ? written : null;
}
