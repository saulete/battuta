import { lstat } from 'node:fs/promises';
import { isAbsolute, join, relative, sep } from 'node:path';

/**
 * Whether every folder on the way from `root` to `rel` (with «/», not the last part) is a real
 * folder and not a link (lstat, never following one). Asked by each folder, not by comparing
 * spellings: on a Mac the disk may write a name otherwise than git's index or the request does
 * (decomposed «año», «Src» for «src»), and it is still the same folder.
 * `seen` keeps each folder's answer for one look (a search, a replace); a folder is asked once.
 */
export function foldersAreReal(root: string, rel: string, seen: Map<string, Promise<boolean>> = new Map()): Promise<boolean> {
  const parts = rel.split('/').slice(0, -1);
  const checks: Promise<boolean>[] = [];
  for (let i = 1; i <= parts.length; i++) {
    const key = parts.slice(0, i).join('/');
    let one = seen.get(key);
    if (!one) {
      one = lstat(join(root, ...parts.slice(0, i))).then((s) => s.isDirectory() && !s.isSymbolicLink(), () => false);
      seen.set(key, one);
    }
    checks.push(one);
  }
  return Promise.all(checks).then((all) => all.every(Boolean));
}

/**
 * Whether a trash restore may write `to`: every folder on the way
 * from `root` down to `to`'s parent that exists is a real folder, not a link (lstat, never
 * following one); the first one missing ends the look, since what is made from there is made by the
 * restore itself. `to` must be inside `root`. `root` itself is checked by its real path elsewhere.
 */
export async function placeIsReal(root: string, to: string): Promise<boolean> {
  const rel = relative(root, to);
  if (!rel || rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel)) return false;
  const parts = rel.split(sep).slice(0, -1);
  for (let i = 1; i <= parts.length; i++) {
    const st = await lstat(join(root, ...parts.slice(0, i))).catch((e: NodeJS.ErrnoException) => (e.code === 'ENOENT' ? 'gone' as const : null));
    if (st === 'gone') return true;
    if (!st || st.isSymbolicLink() || !st.isDirectory()) return false;
  }
  return true;
}
