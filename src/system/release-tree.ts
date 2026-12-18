import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { lstat, readdir, readlink } from 'node:fs/promises';
import { join } from 'node:path';

/**
 * The hash of a version's whole tree: what the signed manifest says the package unpacks to.
 * The release script computes it while packing; an install checks it before taking the version, and
 * again in the background after a start. One line per entry, sorted by path:
 *
 *   d <path>             a folder
 *   f <sha256> <path>    a file, by its content
 *   l <target> <path>    a link, as written
 *
 * fields separated by tabs, names in Unicode NFC (macOS's tar writes «ó» decomposed where the packer
 * read it composed). Two names that are the same in NFC are refused. Modes are not part of it: an
 * install sets them itself (and Battuta sets node-pty's helper executable when a terminal opens).
 * Finder's leftovers (`.DS_Store`, `._*`) are never part of a version.
 */
export interface TreeEntry { type: 'dir' | 'file' | 'link'; path: string; sha256?: string; link?: string }

const SAFE = /^[^\t\n\r\0]+$/;

/** Finder writes these when a folder is looked at: never packed, never counted. */
export const finderLeftover = (name: string): boolean => name === '.DS_Store' || name.startsWith('._');

export function treeHash(entries: TreeEntry[]): string {
  const seen = new Set<string>();
  const lines = entries.map((e) => {
    if (!SAFE.test(e.path) || (e.link !== undefined && !SAFE.test(e.link))) throw new Error(`release: a name the tree cannot hold: ${JSON.stringify(e.path)}`);
    const path = e.path.normalize('NFC');
    if (seen.has(path)) throw new Error(`release: two entries with the same name: ${JSON.stringify(path)}`);
    seen.add(path);
    const line = e.type === 'dir' ? `d\t${path}\n` : e.type === 'link' ? `l\t${(e.link ?? '').normalize('NFC')}\t${path}\n` : `f\t${e.sha256 ?? ''}\t${path}\n`;
    return { path, line };
  });
  lines.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  const h = createHash('sha256');
  for (const l of lines) h.update(l.line);
  return h.digest('hex');
}

export async function fileSha256(path: string): Promise<string> {
  const h = createHash('sha256');
  for await (const chunk of createReadStream(path)) h.update(chunk as Buffer);
  return h.digest('hex');
}

/**
 * A folder read as a tree, without following any link. Anything that is not a folder, a file or a
 * link is refused. `skip` leaves out paths (relative, with `/`) that are not part of the package.
 */
export async function treeOf(root: string, o: { skip?: (rel: string) => boolean } = {}): Promise<TreeEntry[]> {
  const out: TreeEntry[] = [];
  const walk = async (dir: string, rel: string): Promise<void> => {
    for (const name of (await readdir(dir)).sort()) {
      if (finderLeftover(name)) continue;
      const r = rel ? `${rel}/${name}` : name;
      if (o.skip?.(r)) continue;
      const p = join(dir, name);
      const st = await lstat(p);
      if (st.isSymbolicLink()) out.push({ type: 'link', path: r, link: await readlink(p) });
      else if (st.isDirectory()) { out.push({ type: 'dir', path: r }); await walk(p, r); }
      else if (st.isFile()) out.push({ type: 'file', path: r, sha256: await fileSha256(p) });
      else throw new Error(`release: ${r} is not a file, a folder or a link`);
    }
  };
  await walk(root, '');
  return out;
}
