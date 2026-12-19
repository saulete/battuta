import { constants, type Stats } from 'node:fs';
import { lstat, open, readdir, realpath } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';

/**
 * Reading a flow's folder from the disk (core/flows/folder.ts holds the rules): every file of a
 * tree without following links, within limits, and real paths that do not exist yet. Links are
 * refused, never followed: a flow folder is written by a session, and a link would let it name a
 * file of the person's that a fingerprint would then vouch for.
 */

export interface TreeLimits { files: number; fileBytes: number; totalBytes: number }

export type TreeProblem =
  | { kind: 'symlink' | 'not-a-file' | 'not-text' | 'hard-link'; path: string }
  /** Two names a disk that joins case and the forms of an accent (macOS, Windows) would take for one, or the skipped entry spelt another way. */
  | { kind: 'same-name'; path: string; other: string }
  | { kind: 'too-many' | 'too-big' | 'total'; path: string; limit: number };

const code = (e: unknown) => (e as NodeJS.ErrnoException).code;
/** How a disk that joins case and the forms of an accent sees a name. */
const folded = (p: string): string => p.normalize('NFC').toLowerCase();
/** Opening never follows a link (where the system has the flag: Windows makes links only with rights). */
const NO_FOLLOW = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0);

/**
 * A plain file's bytes read through one handle opened without following a link: a file swapped for a
 * link between listing and reading is refused (`link`), never followed. `single` also refuses a file
 * with another name on the disk (a hard link), which could be a file of the person's under a name
 * of the folder. Null `bytes` when bigger than `max`.
 */
export async function readPlain(path: string, max: number, o: { single?: boolean } = {}): Promise<{ bytes: Buffer | null } | { refused: 'link' | 'not-a-file' | 'hard-link' }> {
  let handle;
  try { handle = await open(path, NO_FOLLOW); } catch (e) {
    if (code(e) === 'ELOOP' || code(e) === 'EMLINK') return { refused: 'link' };
    throw e;
  }
  try {
    const st = await handle.stat();
    if (!st.isFile()) return { refused: 'not-a-file' };
    if (o.single && st.nlink > 1) return { refused: 'hard-link' };
    if (st.size > max) return { bytes: null };
    const bytes = await handle.readFile();
    return { bytes: bytes.length > max ? null : bytes };
  } finally {
    await handle.close();
  }
}

function isUtf8(bytes: Buffer): boolean {
  try { new TextDecoder('utf-8', { fatal: true }).decode(bytes); return true; } catch { return false; }
}

/**
 * Every file under `dir`, by its `/`-separated path in NFC, breadth first and by name. Names
 * starting with a dot and `__pycache__` folders are skipped (Finder's .DS_Store, a session's test
 * run): they are neither fingerprinted nor copied, and the steps run Python without bytecode.
 * `skipTop` leaves out one entry of the top folder; `text` refuses what is not UTF-8.
 */
export async function readTree(dir: string, limits: TreeLimits, o: { skipTop?: string; text: boolean }): Promise<{ ok: true; files: Map<string, Buffer> } | { ok: false; problem: TreeProblem }> {
  const files = new Map<string, Buffer>();
  const names = new Map<string, string>();
  let total = 0;
  const queue: string[] = [''];
  for (let rel = queue.shift(); rel !== undefined; rel = queue.shift()) {
    const entries = await readdir(join(dir, rel), { withFileTypes: true });
    for (const e of entries.sort((a, b) => (a.name < b.name ? -1 : 1))) {
      const name = e.name.normalize('NFC');
      if (name.startsWith('.')) continue;
      if (!rel && o.skipTop !== undefined && folded(name) === folded(o.skipTop)) {
        // «Ejemplos» is the same folder as «ejemplos» on macOS and Windows and another one on Linux.
        if (name !== o.skipTop) return { ok: false, problem: { kind: 'same-name', path: name, other: o.skipTop } };
        continue;
      }
      const path = rel ? `${rel}/${name}` : name;
      // Two names one disk takes for one would be written over each other when the copy is laid out.
      const other = names.get(folded(path));
      if (other !== undefined) return { ok: false, problem: { kind: 'same-name', path, other } };
      names.set(folded(path), path);
      if (e.isSymbolicLink()) return { ok: false, problem: { kind: 'symlink', path } };
      if (e.isDirectory()) { if (name !== '__pycache__') queue.push(path); continue; }
      if (!e.isFile()) return { ok: false, problem: { kind: 'not-a-file', path } };
      if (files.size + 1 > limits.files) return { ok: false, problem: { kind: 'too-many', path, limit: limits.files } };
      const got = await readPlain(join(dir, rel, e.name), limits.fileBytes, { single: true });
      if ('refused' in got) return { ok: false, problem: { kind: got.refused === 'link' ? 'symlink' : got.refused, path } };
      if (!got.bytes) return { ok: false, problem: { kind: 'too-big', path, limit: limits.fileBytes } };
      const bytes = got.bytes;
      total += bytes.length;
      if (total > limits.totalBytes) return { ok: false, problem: { kind: 'total', path, limit: limits.totalBytes } };
      if (o.text && !isUtf8(bytes)) return { ok: false, problem: { kind: 'not-text', path } };
      files.set(path, bytes);
    }
  }
  return { ok: true, files };
}

/** What is at `path`, without following a link. */
export async function entryKind(path: string): Promise<'folder' | 'file' | 'link' | 'other' | 'missing'> {
  try {
    const st = await lstat(path);
    return st.isSymbolicLink() ? 'link' : st.isDirectory() ? 'folder' : st.isFile() ? 'file' : 'other';
  } catch (e) {
    if (code(e) === 'ENOENT' || code(e) === 'ENOTDIR') return 'missing';
    throw e;
  }
}

/**
 * The real path of `p` through its links, or of its nearest existing parent plus the rest when it
 * is not there yet; null when a dangling link is on the way (writing through it could land anywhere).
 */
export async function realOrNearest(p: string): Promise<string | null> {
  try { return await realpath(p); } catch (e) {
    if (code(e) !== 'ENOENT' && code(e) !== 'ENOTDIR') throw e;
    if ((await entryKind(p)) === 'link') return null;
    const parent = dirname(p);
    if (parent === p) return p;
    const real = await realOrNearest(parent);
    return real === null ? null : join(real, basename(p));
  }
}


/** A file's bytes, or null when it is bigger than `max`: measured on the open file, never read whole first. */
export async function readBytesUpTo(path: string, max: number): Promise<Buffer | null> {
  const handle = await open(path, 'r');
  try {
    if ((await handle.stat()).size > max) return null;
    return await handle.readFile();
  } finally {
    await handle.close();
  }
}

/**
 * When a file last changed: its date, its change time (a cloud client that lays a file down with its
 * old date still changes it now) and when it was made (a copy on Windows keeps its source's date,
 * and may keep its change time too).
 */
const changedAtOf = (st: Stats) => Math.max(st.mtimeMs, st.ctimeMs, st.birthtimeMs);

/**
 * The plain files directly in `dir` (no subfolders, no links), by name in NFC, with when each was
 * last changed: a run takes its cases from here and leaves for the next one a file touched in
 * the last minute (a cloud folder half synced). A folder that is not there gives none.
 */
export async function caseFiles(dir: string): Promise<{ name: string; path: string; changedAt: number }[]> {
  let entries;
  try { entries = await readdir(dir, { withFileTypes: true }); } catch (e) {
    if (code(e) === 'ENOENT' || code(e) === 'ENOTDIR') return [];
    throw e;
  }
  const out: { name: string; path: string; changedAt: number }[] = [];
  for (const e of entries) {
    if (!e.isFile()) continue;
    const path = join(dir, e.name);
    const st = await lstat(path).catch(() => null);
    if (st?.isFile()) out.push({ name: e.name.normalize('NFC'), path, changedAt: changedAtOf(st) });
  }
  return out.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
}

/** When a plain file was last changed (its date or its change time), as caseFiles says it; null when it is not a plain file any more. */
export async function statNow(path: string): Promise<{ changedAt: number } | null> {
  const st = await lstat(path).catch(() => null);
  return st?.isFile() ? { changedAt: changedAtOf(st) } : null;
}

/** The names directly in `dir`, unsorted; none when it is not there. */
export async function namesIn(dir: string): Promise<string[]> {
  try { return await readdir(dir); } catch (e) {
    if (code(e) === 'ENOENT' || code(e) === 'ENOTDIR') return [];
    throw e;
  }
}

/**
 * When a plain folder or file was last written, without following a link (null for a link or
 * anything else): its content's date only, so a change of its metadata does not count.
 */
export async function writtenAt(path: string): Promise<number | null> {
  const st = await lstat(path).catch(() => null);
  return st && !st.isSymbolicLink() && (st.isFile() || st.isDirectory()) ? st.mtimeMs : null;
}

/** One plain file of a folder the person chose: its path there (`/`-separated, NFC), where it is, its size and when it last changed. */
export interface PickedFile { rel: string; path: string; size: number; changedAt: number }

/**
 * The plain files under a folder the person chose with the picker, by path, `depth` folders down at
 * most: names starting with a dot are skipped (Finder's .DS_Store, a sync client's own files) and
 * links are never followed nor listed (a link could lead out of what the person chose). `too-many`
 * past `max` files: never a part of the folder quietly left out.
 */
export async function pickedFiles(dir: string, o: { max: number; depth: number }): Promise<{ ok: true; files: PickedFile[] } | { ok: false; problem: 'too-many' }> {
  const files: PickedFile[] = [];
  // `raw`: the names as the disk has them, to read; `shown`: the same in NFC, the case's data.
  const walk = async (raw: string[], shown: string, level: number): Promise<boolean> => {
    const entries = await readdir(join(dir, ...raw), { withFileTypes: true });
    for (const e of entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))) {
      const name = e.name.normalize('NFC');
      if (name.startsWith('.')) continue;
      const rel = shown ? `${shown}/${name}` : name;
      if (e.isDirectory()) { if (level < o.depth && !await walk([...raw, e.name], rel, level + 1)) return false; continue; }
      if (!e.isFile()) continue;
      const abs = join(dir, ...raw, e.name);
      const st = await lstat(abs).catch(() => null);
      if (!st?.isFile()) continue;
      if (files.length >= o.max) return false;
      files.push({ rel, path: abs, size: st.size, changedAt: changedAtOf(st) });
    }
    return true;
  };
  return await walk([], '', 0) ? { ok: true, files } : { ok: false, problem: 'too-many' };
}
