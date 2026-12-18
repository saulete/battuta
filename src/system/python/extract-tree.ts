import { createHash, type Hash } from 'node:crypto';
import { chmod, lstat, mkdir, open, readdir, rm, symlink, type FileHandle } from 'node:fs/promises';
import { join } from 'node:path';
import { readTarGz, tarBad as bad, type TarHeader } from '../tar-gz.ts';
import { WINDOWS_RESERVED } from '../../shared/folder-name.ts';

/**
 * The Python package taken out as a tree (plan of Flujos, §3): every entry checked before it is
 * written, and one bad entry refuses the whole archive. Only files, folders and links that stay
 * inside come out; never a hard link, a device, an extension header, an absolute path or «..», a path
 * twice (by case or by the form of an accent too, where the disk joins them), a write through a link,
 * nor on Windows any link, a reserved name, «:» or a backslash. Setuid, setgid and writing are taken
 * off: files and folders end read-only. Capped in entries and bytes, also while it inflates. It goes
 * into a new folder, removed whole on any failure; what came out is then compared, by its list, with
 * the tree pinned in release.ts (runtime.ts).
 */
export interface TreeRules {
  /** The package is Windows's: no links, no reserved names, no «:» nor backslash. */
  windows: boolean;
  /** The disk joins names by case and by the form of an accent (macOS, Windows). */
  foldCase: boolean;
}

export type TreeEntry =
  | { path: string; type: 'd'; size: 0 }
  | { path: string; type: 'f'; size: number; sha256: string }
  | { path: string; type: 'l'; size: 0; target: string };

export interface ExtractOptions {
  /** At most this many entries in the archive (folders it only implies do not count). */
  files: number;
  /** At most this many bytes of files in all. */
  bytes: number;
  rules: TreeRules;
  /** Tests: how a file is opened (a disk that fills up). */
  open?: typeof open;
}

/** The tree's list as compared and kept: one JSON array per entry, sorted by path. */
export function treeText(entries: readonly TreeEntry[]): string {
  const rows = entries.map((e) => [e.path, e.type, e.size, e.type === 'f' ? e.sha256 : e.type === 'l' ? e.target : ''] as const);
  rows.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
  return rows.map((r) => `${JSON.stringify(r)}\n`).join('');
}

/** A tree taken out (read-only folders included) removed whole; never through a link. */
export async function removeTree(dir: string): Promise<void> {
  const st = await lstat(dir).catch(() => null);
  if (!st) return;
  if (st.isDirectory() && process.platform !== 'win32') {
    const open = async (d: string): Promise<void> => {
      await chmod(d, 0o700).catch(() => {});
      for (const e of await readdir(d, { withFileTypes: true }).catch(() => [])) if (e.isDirectory()) await open(join(d, e.name));
    };
    await open(dir);
  }
  await rm(dir, { recursive: true, force: true });
}

/** A path from the archive, checked: relative, its parts plain, and keepable on Windows when it is Windows's. */
export function checkedPath(name: string, rules: TreeRules): string[] {
  if (!name) throw bad('an entry with no name');
  if (name.startsWith('/')) throw bad(`an absolute path ${JSON.stringify(name.slice(0, 200))}`);
  if (rules.windows && /[\\:]/.test(name)) throw bad(`a name Windows cannot keep ${JSON.stringify(name.slice(0, 200))}`);
  const parts = name.split('/');
  for (const p of parts) {
    if (p === '' || p === '.') throw bad(`an empty or «.» part in ${JSON.stringify(name.slice(0, 200))}`);
    if (p === '..') throw bad(`a «..» part in ${JSON.stringify(name.slice(0, 200))}`);
    if (rules.windows && /[. ]$/.test(p)) throw bad(`a name Windows cannot keep ${JSON.stringify(name.slice(0, 200))}`);
    if (rules.windows && WINDOWS_RESERVED.test(p)) throw bad(`a name reserved on Windows ${JSON.stringify(name.slice(0, 200))}`);
  }
  return parts;
}

/** A name as a disk that joins case and the forms of an accent sees it. */
const folded = (p: string): string => p.normalize('NFC').toLowerCase();

/**
 * The first link (its path, in parts) whose way goes through another link (`u -> ..`, then
 * `v -> u/../..`): by its words it stays inside, on disk it would not. Null when none does. The links
 * are told by case and by the form of an accent whatever the system's rules: Linux's package may be on
 * a disk that joins them (a container's volume on a Mac's disk), where `d/u` is the link `d/U`. Its
 * terminfo pairs are not refused by this: they are files, folders and links beside each other, never
 * a folder on a link's way named as a link but for its case.
 */
export function linkThroughLink(links: readonly { parts: readonly string[]; target: string }[]): readonly string[] | null {
  const linked = new Set(links.map((l) => folded(l.parts.join('/'))));
  for (const l of links) {
    const at = l.parts.slice(0, -1);
    const steps = l.target.split('/').filter((p) => p !== '' && p !== '.');
    for (const p of steps.slice(0, -1)) {
      if (p === '..') { at.pop(); continue; }
      at.push(p);
      if (linked.has(folded(at.join('/')))) return l.parts;
    }
  }
  return null;
}

/** Takes `archive` out into `dest` (created new: never an existing folder) and gives what came out. */
export async function extractTree(archive: string, dest: string, o: ExtractOptions): Promise<TreeEntry[]> {
  await mkdir(dest, { mode: 0o700 });
  try {
    return await extractInto(archive, dest, o);
  } catch (e) {
    await removeTree(dest);
    throw e;
  }
}

async function extractInto(archive: string, dest: string, o: ExtractOptions): Promise<TreeEntry[]> {
  const { rules } = o;
  const openFile = o.open ?? open;
  const key = (p: string) => (rules.foldCase ? p.normalize('NFC').toLowerCase() : p);
  /** What is at each path so far, by the name the disk sees, with its spelling in the archive. */
  const seen = new Map<string, { kind: TreeEntry['type']; path: string }>();
  const entries: TreeEntry[] = [];
  const links: { parts: string[]; target: string }[] = [];
  let count = 0;
  let bytes = 0;
  let file: { fh: FileHandle; hash: Hash; path: string; size: number; written: number; exec: boolean } | null = null;

  const folder = async (path: string) => {
    await mkdir(join(dest, path), { mode: 0o700 });
    seen.set(key(path), { kind: 'd', path });
    entries.push({ path, type: 'd', size: 0 });
  };
  const close = async () => {
    if (!file) return;
    const f = file;
    file = null;
    await f.fh.close();
    if (f.written !== f.size) throw bad('cut short');
    entries.push({ path: f.path, type: 'f', size: f.size, sha256: f.hash.digest('hex') });
    await chmod(join(dest, f.path), f.exec ? 0o500 : 0o400);
  };

  const entry = async (h: TarHeader) => {
    await close();
    if (++count > o.files) throw bad(`more than the ${o.files} entries allowed`);
    if (h.type === '1') throw bad(`a hard link ${JSON.stringify(h.name.slice(0, 200))}`);
    if (h.type !== '0' && h.type !== '2' && h.type !== '5') throw bad(`an entry of type ${JSON.stringify(h.type)}`);
    const parts = checkedPath(h.type === '5' ? h.name.replace(/\/$/, '') : h.name, rules);
    const path = parts.join('/');
    // Every folder on its way: one the archive made or implied, never a link nor a file.
    for (let i = 1; i < parts.length; i++) {
      const up = parts.slice(0, i).join('/');
      const at = seen.get(key(up));
      if (at?.kind === 'l') throw bad(`${JSON.stringify(path.slice(0, 200))} writes through a link`);
      if (at?.kind === 'f') throw bad(`${JSON.stringify(up.slice(0, 200))} is a file, not a folder`);
      if (at && at.path !== up) throw bad(`a path twice, by case or accent: ${JSON.stringify(up.slice(0, 200))}`);
      if (!at) await folder(up);
    }
    const at = seen.get(key(path));
    if (at) {
      if (h.type === '5' && at.kind === 'd' && at.path === path) return;
      throw bad(`a path twice: ${JSON.stringify(path.slice(0, 200))}`);
    }
    if (h.type === '5') { await folder(path); return; }
    if (h.type === '2') {
      if (rules.windows) throw bad(`a link ${JSON.stringify(path.slice(0, 200))}, which a Windows package does not have`);
      const target = h.linkname;
      if (!target || target.startsWith('/')) throw bad(`a link that leads outside (absolute or empty): ${JSON.stringify(path.slice(0, 200))}`);
      const at2 = parts.slice(0, -1);
      for (const p of target.split('/')) {
        if (p === '' || p === '.') continue;
        if (p === '..') { if (!at2.length) throw bad(`a link that leads outside: ${JSON.stringify(path.slice(0, 200))}`); at2.pop(); } else at2.push(p);
      }
      await symlink(target, join(dest, path));
      seen.set(key(path), { kind: 'l', path });
      entries.push({ path, type: 'l', size: 0, target });
      links.push({ parts, target });
      return;
    }
    bytes += h.size;
    if (bytes > o.bytes) throw bad(`more than the ${o.bytes} bytes allowed`);
    const fh = await openFile(join(dest, path), 'wx', 0o600);
    seen.set(key(path), { kind: 'f', path });
    // Setuid, setgid, sticky and every write bit go: only whether it runs is kept.
    file = { fh, hash: createHash('sha256'), path, size: h.size, written: 0, exec: (h.mode & 0o111) !== 0 };
  };

  const data = async (b: Buffer) => {
    if (!file) throw bad('data outside a file');
    file.written += b.length;
    file.hash.update(b);
    await file.fh.write(b);
  };

  try {
    // What may inflate: the files, a header and padding for each entry, and the archive's last record.
    await readTarGz(archive, o.bytes + o.files * 1024 + 20 * 1024, { entry, data });
    await close();
  } finally {
    const left = file as { fh: FileHandle } | null;
    if (left) await left.fh.close().catch(() => {});
  }
  const through = linkThroughLink(links);
  if (through) throw bad(`a link that goes through a link: ${JSON.stringify(through.join('/').slice(0, 200))}`);
  if (process.platform !== 'win32') for (const e of entries) if (e.type === 'd') await chmod(join(dest, e.path), 0o500);
  return entries;
}
