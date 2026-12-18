import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { lstat, readFile, readdir, readlink } from 'node:fs/promises';
import { join } from 'node:path';
import { uid } from '../download-place.ts';

/**
 * A tree taken out read-only (Battuta's Python, a flow's libraries) checked whole before each use:
 * its list (`tree.txt`, as treeText writes it) with the sha256 pinned elsewhere, every path of the
 * tree in the list with its type, size, link target and modes (Battuta's user's, nothing writable),
 * nothing more (a `.pth`, a `sitecustomize.py`) and nothing missing. A file is read whole again
 * only when its size, times, inode or mode changed since it was last read.
 */
export const TREE_LIST = 'tree.txt';

export class TreeCheck {
  /** Each file of the tree as it was last read whole: its size, times, inode and mode. */
  private readonly checked = new Map<string, string>();

  /** Forgets what was read: the next check reads every file again. */
  clear(): void { this.checked.clear(); }

  /** The tree at `dir` is exactly the one whose list has the sha256 `print`. One it cannot read is not whole either. */
  async whole(dir: string, print: string): Promise<boolean> {
    return this.wholeNow(dir, print).catch(() => false);
  }

  private async wholeNow(dir: string, print: string): Promise<boolean> {
    const me = uid();
    /** Battuta's user's, and nobody else writes it; a file, nobody at all. */
    const own = (st: { uid: number; mode: number }, file: boolean) => me === null || (st.uid === me && (st.mode & (file ? 0o222 : 0o022)) === 0);
    const root = await lstat(dir).catch(() => null);
    if (!root || !root.isDirectory() || !own(root, false)) return false;
    const listSt = await lstat(join(dir, TREE_LIST)).catch(() => null);
    if (!listSt || !listSt.isFile() || !own(listSt, true)) return false;
    const text = await readFile(join(dir, TREE_LIST), 'utf8');
    if (createHash('sha256').update(text).digest('hex') !== print) return false;
    const rows = new Map<string, [string, string, number, string]>();
    for (const line of text.split('\n')) if (line) { const r = JSON.parse(line) as [string, string, number, string]; rows.set(r[0], r); }
    let found = 0;
    const walk = async (rel: string): Promise<boolean> => {
      const names = (await readdir(rel ? join(dir, rel) : dir)).filter((n) => rel || n !== TREE_LIST);
      const looks = await Promise.all(names.map(async (n) => { const p = rel ? `${rel}/${n}` : n; return { p, st: await lstat(join(dir, p)) }; }));
      for (const { p, st } of looks) {
        const row = rows.get(p);
        // A path the list does not have: something more in the tree.
        if (!row) return false;
        found++;
        const [, type, size, value] = row;
        if (type === 'l') {
          if (!st.isSymbolicLink() || await readlink(join(dir, p)) !== value) return false;
          continue;
        }
        if (type === 'd') {
          if (!st.isDirectory() || !own(st, false)) return false;
          if (!await walk(p)) return false;
          continue;
        }
        if (!st.isFile() || st.size !== size || !own(st, true)) return false;
        const seen = `${st.size}:${st.mtimeMs}:${st.ctimeMs}:${st.ino}:${st.mode}`;
        const key = `${dir}\0${p}`;
        if (this.checked.get(key) === seen) continue;
        const h = createHash('sha256');
        for await (const chunk of createReadStream(join(dir, p))) h.update(chunk as Buffer);
        if (h.digest('hex') !== value) return false;
        this.checked.set(key, seen);
      }
      return true;
    };
    // Nothing more (the walk) and nothing missing (every path of the list found).
    if (!await walk('') || found !== rows.size) { this.checked.clear(); return false; }
    return true;
  }
}
