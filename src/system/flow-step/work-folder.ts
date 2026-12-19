import { constants, createReadStream, createWriteStream } from 'node:fs';
import { lstat, mkdir, mkdtemp, open, readdir, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { removeTree } from '../python/index.ts';

/**
 * A python step's work folder (plan of Flujos, §3): new for each attempt, everything the step needs
 * side by side in it (the flow's copy, entrada.json, anteriores.jsonl, the case's file under its fixed
 * name, what it declares in `lee`, an empty salida/ and tmp/), removed when the attempt closes. What a
 * cut left behind is swept at start. The folder is named after the process that made it, so a server
 * with several processes never sweeps another's step that is still running.
 */

const NAME = /^step-(\d+)-[A-Za-z0-9]+(\.log)?$/;
const NO_FOLLOW = constants.O_NOFOLLOW ?? 0;

/** Where work folders go unless told: the system's temporary folder (its real path), out of Battuta's data. */
export const defaultWorkBase = (): Promise<string> => realpath(tmpdir());

/**
 * A new work folder in `base` (its real path), only Battuta's user's (0700), with the log of what
 * the step prints beside it (out of the step's reach), made now and also only Battuta's user's: it
 * carries customers' data, and the temporary folder may be every user's (Linux). Made new or not at
 * all, so nobody else's file or link under that name is written through.
 */
export async function newWorkFolder(base: string): Promise<string> {
  await mkdir(base, { recursive: true });
  const work = await realpath(await mkdtemp(join(await realpath(base), `step-${process.pid}-`)));
  mine.add(basename(work));
  await writeFile(`${work}.log`, '', { flag: 'wx', mode: 0o600 });
  return work;
}

export async function removeWorkFolder(work: string): Promise<void> {
  await removeTree(work);
  await rm(`${work}.log`, { force: true });
  mine.delete(basename(work));
}

/** The work folders this process made and has not removed yet, by name. */
const mine = new Set<string>();

const alive = (pid: number) => {
  try { process.kill(pid, 0); return true; } catch (e) { return (e as NodeJS.ErrnoException).code === 'EPERM'; }
};

/**
 * At start: the work folders (and their logs) of processes that are gone. One with this process's
 * own number that this process did not make is from before a restart, and goes too: a container
 * starts Battuta with the same number every time. Nothing else in `base` is touched, and one that
 * cannot be removed (another user's) does not keep the rest.
 */
export async function sweepWorkFolders(base: string): Promise<void> {
  for (const n of await readdir(base).catch(() => [] as string[])) {
    const m = NAME.exec(n);
    if (!m) continue;
    const pid = Number(m[1]);
    if (pid === process.pid ? mine.has(m[2] ? n.slice(0, -m[2].length) : n) : alive(pid)) continue;
    const p = join(base, n);
    await (m[2] ? rm(p, { force: true }) : removeTree(p)).catch(() => {});
  }
}

/** A file written in the work folder, its folders made on the way; never over something there. */
async function put(work: string, rel: string, body: string | Buffer): Promise<void> {
  const path = join(work, ...rel.split('/'));
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, body, { flag: 'wx', mode: 0o600 });
}

/**
 * A file of the project copied into the work folder: by its real path (already checked to be inside
 * the project), opened without following a link put there since, a plain file and within `max` bytes.
 */
async function copyIn(real: string, work: string, rel: string, max: number): Promise<void> {
  const fh = await open(real, constants.O_RDONLY | NO_FOLLOW).catch((e: NodeJS.ErrnoException) => {
    throw new Error(e.code === 'ELOOP' ? `«${rel}» is a link` : `«${rel}» cannot be read (${e.code ?? e.message})`);
  });
  try {
    const st = await fh.stat();
    if (!st.isFile()) throw new Error(`«${rel}» is not a plain file`);
    if (st.size > max) throw new Error(`«${rel}» is bigger than ${Math.round(max / 1024 / 1024)} MB`);
    const to = join(work, ...rel.split('/'));
    await mkdir(dirname(to), { recursive: true });
    await pipeline(createReadStream('', { fd: fh, autoClose: false, end: max }), createWriteStream(to, { flags: 'wx', mode: 0o600 }));
  } finally { await fh.close(); }
}

export interface WorkContents {
  /** The flow's files by their path in the flow (`/`-separated), as text. */
  files: ReadonlyMap<string, string>;
  entrada: Record<string, unknown>;
  anteriores: string;
  /** The flow's memory, for the split and the steps at the end of a run (memory.ts); absent for a case step. */
  estado?: Record<string, unknown>;
  /**
   * The case's file and its fixed name: by its real path in the project, or its bytes already read
   * (a trial: what runs is what was fingerprinted, whatever the disk holds now).
   */
  caseFile: ({ real: string } | { bytes: Buffer }) & { fixedName: string } | null;
  /** Each file the step reads: its path in the work folder, and its real path in the project or its bytes already read. */
  reads: (({ real: string } | { bytes: Buffer }) & { path: string })[];
  /** The most bytes a file the step reads may have. */
  readBytes: number;
}

/** Everything the step needs, put in its work folder. Throws with what went wrong, naming no path of the person's. */
export async function fillWorkFolder(work: string, c: WorkContents): Promise<void> {
  for (const [rel, text] of c.files) await put(work, rel, text);
  await put(work, 'entrada.json', JSON.stringify(c.entrada));
  await put(work, 'anteriores.jsonl', c.anteriores);
  if (c.estado !== undefined) await put(work, 'estado.json', JSON.stringify(c.estado));
  await mkdir(join(work, 'salida'));
  await mkdir(join(work, 'tmp'));
  if (c.caseFile) await bring(c.caseFile, work, c.caseFile.fixedName, c.readBytes);
  for (const r of c.reads) await bring(r, work, r.path, c.readBytes);
}

/** A file that enters: its bytes already read, within the same limit, or copied from its real path. */
async function bring(from: { real: string } | { bytes: Buffer }, work: string, rel: string, max: number): Promise<void> {
  if ('real' in from) return copyIn(from.real, work, rel, max);
  if (from.bytes.length > max) throw new Error(`«${rel}» is bigger than ${Math.round(max / 1024 / 1024)} MB`);
  await put(work, rel, from.bytes);
}

/** What the step left in salida.json (null when it left none), read without following a link. */
export async function readSalida(work: string, max: number): Promise<{ ok: true; text: string | null } | { ok: false; error: string }> {
  const fh = await open(join(work, 'salida.json'), constants.O_RDONLY | NO_FOLLOW).catch((e: NodeJS.ErrnoException) => e);
  if (!('read' in fh)) return fh.code === 'ENOENT' ? { ok: true, text: null } : { ok: false, error: `salida.json cannot be read (${fh.code === 'ELOOP' ? 'a link' : fh.code})` };
  try {
    const st = await fh.stat();
    if (!st.isFile()) return { ok: false, error: 'salida.json is not a plain file' };
    // One byte more than the limit is enough to know it is past it.
    const buf = Buffer.alloc(Math.min(st.size, max + 1));
    const { bytesRead } = await fh.read(buf, 0, buf.length, 0);
    return { ok: true, text: buf.subarray(0, bytesRead).toString('utf8') };
  } finally { await fh.close(); }
}

export type EntryKind = 'file' | 'folder' | 'link' | 'other';

/**
 * Every entry under `dir` by its `/`-separated path, without following links, folders before what
 * they hold; null past `max` entries. A missing folder is empty. `dir` itself must be a real folder:
 * a link put in its place would list, and then hand over, a folder the step never could read.
 */
export async function listEntries(dir: string, max: number): Promise<{ path: string; kind: EntryKind; size: number; exec?: boolean }[] | null> {
  const out: { path: string; kind: EntryKind; size: number; exec?: boolean }[] = [];
  const top = await lstat(dir).catch((e: NodeJS.ErrnoException) => { if (e.code === 'ENOENT') return null; throw e; });
  if (!top) return out;
  if (!top.isDirectory()) throw new Error('not a plain folder (a link or a file in its place)');
  const walk = async (rel: string): Promise<boolean> => {
    const names = await readdir(rel ? join(dir, ...rel.split('/')) : dir);
    for (const n of names.sort()) {
      const path = rel ? `${rel}/${n}` : n;
      const st = await lstat(join(dir, ...path.split('/'))).catch(() => null);
      if (!st) continue;
      const kind: EntryKind = st.isSymbolicLink() ? 'link' : st.isDirectory() ? 'folder' : st.isFile() ? 'file' : 'other';
      // `exec`: a file with the permission to run, which a system may run when it is opened.
      out.push({ path, kind, size: kind === 'file' ? st.size : 0, ...(kind === 'file' && (st.mode & 0o111) !== 0 ? { exec: true } : {}) });
      if (out.length > max) return false;
      if (kind === 'folder' && !await walk(path)) return false;
    }
    return true;
  };
  return await walk('') ? out : null;
}

/** How much the work folder (and its log) holds now: bytes and entries, counted up to `maxEntries`. */
export async function workUsage(work: string, maxEntries: number): Promise<{ bytes: number; entries: number }> {
  const list = await listEntries(work, maxEntries).catch(() => []);
  const log = await lstat(`${work}.log`).then((s) => s.size, () => 0);
  if (list === null) return { bytes: log, entries: maxEntries + 1 };
  return { bytes: log + list.reduce((s, e) => s + e.size, 0), entries: list.length };
}

/** A file the step left, read without following a link: a plain file within `max` bytes, or why not. */
export async function readLeft(path: string, max: number): Promise<Buffer> {
  const fh = await open(path, constants.O_RDONLY | NO_FOLLOW);
  try {
    const st = await fh.stat();
    if (!st.isFile()) throw new Error('not a plain file');
    if (st.size > max) throw new Error('too big');
    const buf = Buffer.alloc(st.size);
    const { bytesRead } = await fh.read(buf, 0, st.size, 0);
    if (bytesRead !== st.size) throw new Error('changed while read');
    return buf;
  } finally { await fh.close(); }
}

/**
 * The last bytes of the step's log (what it printed), for the reason of a failure, with no path of
 * this machine: a file of the work folder by its path there (`comparar.py`), one of Python's tree
 * as `python/…`. A trace reaches the session and the record, and those paths carry the folder of
 * Battuta's data and the person's user name. Read wider than kept, so a path is never cut in two.
 */
export async function logTail(work: string, o: { python?: string; libs?: string; bytes?: number } = {}): Promise<string> {
  const bytes = o.bytes ?? 2000;
  const fh = await open(`${work}.log`, constants.O_RDONLY).catch(() => null);
  if (!fh) return '';
  let text: string;
  try {
    const { size } = await fh.stat();
    const buf = Buffer.alloc(Math.min(size, bytes * 4));
    await fh.read(buf, 0, buf.length, Math.max(0, size - buf.length));
    text = buf.toString('utf8');
  } finally { await fh.close(); }
  // Python's own folder: where `python.exe` sits on Windows, the folder above `bin/` elsewhere.
  const home = o.python ? (basename(dirname(o.python)) === 'bin' ? dirname(dirname(o.python)) : dirname(o.python)) : null;
  // Python on Windows ends its lines with CRLF: the reason reads as one text, with LF.
  const clean = withoutMachinePaths(text.replace(/\r\n/g, '\n'), [
    { from: work, to: '' },
    ...(home ? [{ from: home, to: 'python' }, { from: await realpath(home).catch(() => home), to: 'python' }] : []),
    ...(o.libs ? [{ from: o.libs, to: 'librerias' }, { from: await realpath(o.libs).catch(() => o.libs!), to: 'librerias' }] : []),
  ]).trim();
  return clean.length > bytes ? clean.slice(-bytes) : clean;
}

const escapeRegExp = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Each folder's path (and its spelling without macOS's `/private`) replaced by `to`; what is left of a work folder's name too. */
function withoutMachinePaths(text: string, folders: { from: string; to: string }[]): string {
  // The longest first: one spelling may end another (`/private/var/…` holds `/var/…`), and would leave its start behind.
  const spellings = folders
    .flatMap(({ from, to }) => [...new Set([from, from.replace(/^\/private(?=\/)/, '')])].map((spelling) => ({ spelling, to })))
    .sort((a, b) => b.spelling.length - a.spelling.length);
  let out = text;
  for (const { spelling, to } of spellings) {
    // What follows the folder, to the end of the path, with «/» too (Windows writes «\\»): `python/Lib/json/decoder.py`.
    out = out.replace(new RegExp(`${escapeRegExp(spelling)}[\\\\/]([^\\s"'(),:]*)`, 'g'), (_, rest: string) => `${to ? `${to}/` : ''}${rest.split('\\').join('/')}`);
    out = out.split(spelling).join(to || '.');
  }
  // A path into another step's work folder (a script may print one): only what is inside it.
  return out.replace(/[^\s"'(]*step-\d+-[A-Za-z0-9]+[\\/]/g, '');
}
