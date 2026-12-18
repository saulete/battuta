import { createHash, randomUUID } from 'node:crypto';
import { constants, createReadStream } from 'node:fs';
import { link, lstat, mkdir, open, readdir, readFile, rename, rm, stat, type FileHandle } from 'node:fs/promises';
import { dirname, join, posix, sep, win32 } from 'node:path';
import { secretName } from './history.ts';

/**
 * The disk side of Entregables' copies (spec 4): what a session shows is copied into Battuta's data
 * folder. The names and the folders are chosen in `core/deliverables.ts`; here, only the files.
 */

export const sha256Of = (file: string): Promise<string> => new Promise((ok, fail) => {
  const h = createHash('sha256');
  createReadStream(file).on('error', fail).on('data', (c) => h.update(c)).on('end', () => ok(h.digest('hex')));
});

export const fileExists = (p: string): Promise<boolean> => lstat(p).then(() => true, () => false);
/** A small text file of the data folder (a record of a version), or null when it cannot be read. */
export const readTextOrNull = (p: string): Promise<string | null> => readFile(p, 'utf8').catch(() => null);
/** A file's size, or null when it cannot be told. */
/**
 * A small plain file's text, opened once without following a link or waiting on a FIFO, checked on
 * that same descriptor (a regular file of at most `max` bytes), and read up to `max`; null otherwise.
 */
export async function readSmallPlain(p: string, max: number): Promise<string | null> {
  return (await readPlainBytes(p, max))?.toString('utf8') ?? null;
}

/** `readSmallPlain`'s bytes, as they are (a picture of a document's copy, served to the page). */
export async function readPlainBytes(p: string, max: number): Promise<Buffer | null> {
  let fh: FileHandle | null = null;
  try {
    // Where O_NOFOLLOW does not exist (Windows), a link is refused by its own look first.
    if (!NO_FOLLOW && !(await lstat(p)).isFile()) return null;
    fh = await open(p, constants.O_RDONLY | NO_FOLLOW | NO_WAIT);
    const st = await fh.stat();
    if (!st.isFile() || st.size > max) return null;
    const buf = Buffer.alloc(Math.min(st.size, max));
    const { bytesRead } = await fh.read(buf, 0, buf.length, 0);
    return buf.subarray(0, bytesRead);
  } catch { return null; } finally { await fh?.close().catch(() => {}); }
}

/** A folder of the data folder made if missing (with its parents). */
export const ensureFolder = (dir: string, mode?: number): Promise<unknown> => mkdir(dir, { recursive: true, ...(mode !== undefined ? { mode } : {}) });

/** A temporary copy put whole at a name kept by its content: renamed into place (the same bytes if one is already there). */
export const putByContent = (tmp: string, target: string): Promise<void> => rename(tmp, target);

/** When a plain file was last changed, by `lstat` alone (a link is not followed); null for anything else or any error. */
export const plainMtime = (p: string): Promise<number | null> => lstat(p).then((s) => (s.isFile() ? s.mtimeMs : null), () => null);

export const sizeOf = (p: string): Promise<number | null> => stat(p).then((s) => s.size, () => null);
/** A file of the data folder moved to another place of it (its folder made if needed), by renaming. */
export async function moveFile(from: string, to: string): Promise<void> {
  await mkdir(dirname(to), { recursive: true, mode: 0o700 });
  await rename(from, to);
}

/** How long one copy may take before it is given up: the copies of every session wait behind it. */
export const COPY_TIMEOUT_MS = 120_000;
/** Windows has neither flag (nor FIFOs, and its links need a privilege): 0 there. */
const NO_FOLLOW = constants.O_NOFOLLOW ?? 0;
const NO_WAIT = constants.O_NONBLOCK ?? 0;
const CHUNK = 1024 * 1024;
/** How long a copy given up is waited for to stop, before its caller goes on. */
const STOP_GRACE_MS = 2000;
const isZip = (b: Buffer) => b[0] === 0x50 && b[1] === 0x4b && b[2] === 0x03 && b[3] === 0x04;

/** Why a file was shown but not copied: its name looks like a secret, or it is over the limit. */
export type Refused = { refused: 'secret' | 'too-big' };
/** `mtimeMs`: the original's modification time as it was opened, for «ya estaba al día». */
export interface Aside { tmp: string; sha256: string; size: number; mtimeMs: number }

/**
 * Copies `src` into `dir` under a hidden temporary name and hashes the copy (what was read, even if
 * the original changes meanwhile). `place` then puts it under the first name that is free, or finds
 * one with the same content; `discard` removes it when it is not needed. A restart in the middle
 * leaves the original untouched and, at most, an unused temporary.
 *
 * Everything is read from one descriptor, checked before a byte is copied: opened without following
 * a link (its final name was already resolved when show_file accepted it, so a link there now was
 * put after the checks) and without waiting (a FIFO would hold the queue of copies of every
 * session), then a regular file, at most `maxFile` (also while it is read: it may grow). A name that
 * looks like a secret is refused before it is opened; a `.key` (`maybe-key`) is one unless its bytes
 * are a ZIP (a Keynote file). Past `timeoutMs`, counted from before the open, the copy is given up
 * ('timeout') and its temporary removed. `openFile`: the tests swap it (an open that hangs).
 */
export async function copyAside(src: string, dir: string, o: { maxFile: number; timeoutMs?: number; openFile?: typeof open }): Promise<Aside | Refused> {
  const byName = secretName(src.split(sep).join('/'));
  if (byName === 'secret') return { refused: 'secret' };
  let fh: FileHandle | null = null;
  let tmp: string | null = null;
  let given = false;
  let timer: NodeJS.Timeout | undefined;
  // The limit covers the open too: on a network mount that hangs, the open is what waits.
  const copy = async (): Promise<Aside | Refused> => {
    fh = await (o.openFile ?? open)(src, constants.O_RDONLY | NO_FOLLOW | NO_WAIT);
    if (given) throw new Error('timeout');
    const st = await fh.stat();
    if (!st.isFile()) throw new Error('not-a-file');
    if (st.size > o.maxFile) return { refused: 'too-big' };
    const buf = Buffer.alloc(CHUNK);
    if (byName === 'maybe-key') {
      const { bytesRead } = await fh.read(buf, 0, 4, 0);
      if (bytesRead < 4 || !isZip(buf)) return { refused: 'secret' };
    }
    // Only its owner reads it, as the rest of the data folder (a server may have other accounts).
    await mkdir(dir, { recursive: true, mode: 0o700 });
    tmp = join(dir, `.${randomUUID()}.partial`);
    const out = await open(tmp, 'wx', 0o600);
    const h = createHash('sha256');
    let size = 0;
    try {
      for (;;) {
        const { bytesRead } = await fh.read(buf, 0, CHUNK, size);
        if (given) throw new Error('timeout');
        if (bytesRead === 0) break;
        size += bytesRead;
        if (size > o.maxFile) return { refused: 'too-big' };
        h.update(buf.subarray(0, bytesRead));
        await out.write(buf, 0, bytesRead);
      }
    } finally { await out.close(); }
    return { tmp, sha256: h.digest('hex'), size, mtimeMs: st.mtimeMs };
  };
  const late = new Promise<never>((_, fail) => {
    timer = setTimeout(() => { given = true; fail(new Error('timeout')); }, o.timeoutMs ?? COPY_TIMEOUT_MS);
  });
  const work = copy();
  try {
    const r = await Promise.race([work, late]);
    if ('refused' in r && tmp) await discard(tmp);
    return r;
  } catch (e) {
    given = true;
    // The copy stops at its next read: waited for a moment, so nothing is left behind when the
    // caller looks; a read that hangs is not waited for, and its temporary goes once it stops.
    // Before the open there is nothing to leave behind: not waited for at all.
    const stopped = work.then(() => undefined, () => undefined);
    if (fh) {
      let grace: NodeJS.Timeout | undefined;
      await Promise.race([stopped, new Promise<void>((r) => { grace = setTimeout(r, STOP_GRACE_MS); })]);
      clearTimeout(grace);
    }
    void stopped.finally(() => (tmp ? discard(tmp) : undefined));
    if (tmp) await discard(tmp);
    throw e;
  } finally {
    clearTimeout(timer);
    void work.catch(() => undefined).finally(() => (fh as FileHandle | null)?.close().catch(() => undefined));
  }
}

/**
 * The temporary copy put under `nameOf(1)`, `nameOf(2)`…: the first name that is free takes it
 * ('saved'); a name already holding the same content is that copy ('same'). Never overwrites: the
 * caller makes one copy at a time.
 */
export async function place(c: { tmp: string; sha256: string }, dir: string, nameOf: (n: number) => string): Promise<{ name: string; kept: 'saved' | 'same' }> {
  try {
    for (let n = 1; ; n++) {
      const name = nameOf(n);
      const target = join(dir, name);
      if (!(await fileExists(target))) {
        await rename(c.tmp, target);
        return { name, kept: 'saved' };
      }
      if ((await sha256Of(target)) === c.sha256) return { name, kept: 'same' };
    }
  } finally {
    await discard(c.tmp);
  }
}

export const discard = (tmp: string): Promise<void> => rm(tmp, { force: true });

/**
 * The temporary copy put under `nameOf(1)`, `nameOf(2)`…: the first name that no row
 * holds (`held`) and that is free on disk takes it. Never over a file, also one another Battuta puts
 * there at the same moment: a hard link fails when the name is taken. Where a link cannot be made (a
 * file system without them), renamed after a look, as `place`.
 * A content already kept was found before, by its hash; the only file read here is one no row holds
 * under the name tried, of the same size (a copy left without its row by a stop before the register
 * was saved): with the same content it is that copy ('same'), never a second one. Any failure of the
 * link but a taken name (a volume without links: FAT, exFAT, some network shares; a refusal) goes the
 * renaming way. The temporary is removed at the end; a failure there never undoes a copy placed
 * (the sweep at start removes what is left).
 */
export async function placeVersion(
  c: { tmp: string; sha256: string; size: number }, dir: string, nameOf: (step: number) => string, held: (name: string) => boolean,
  o: { link?: (from: string, to: string) => Promise<void> } = {},
): Promise<{ name: string; kept: 'saved' | 'same' }> {
  const makeLink = o.link ?? link;
  // Opened without following a link and looked at through its descriptor: what is hashed is what was looked at.
  const ours = async (target: string) => {
    const fh = await open(target, constants.O_RDONLY | NO_FOLLOW | NO_WAIT).catch(() => null);
    if (!fh) return false;
    try {
      const s = await fh.stat();
      if (!s.isFile() || s.size !== c.size) return false;
      const h = createHash('sha256');
      for await (const chunk of fh.createReadStream({ autoClose: false })) h.update(chunk as Buffer);
      return h.digest('hex') === c.sha256;
    } catch { return false; } finally { await fh.close().catch(() => undefined); }
  };
  try {
    for (let step = 1; ; step++) {
      const name = nameOf(step);
      if (held(name)) continue;
      const target = join(dir, name);
      try {
        await makeLink(c.tmp, target);
        return { name, kept: 'saved' };
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== 'EEXIST' && !(await fileExists(target))) {
          await rename(c.tmp, target);
          return { name, kept: 'saved' };
        }
        if (await ours(target)) return { name, kept: 'same' };
      }
    }
  } finally {
    await discard(c.tmp).catch(() => undefined);
  }
}

/** A plain file's size, by `lstat` alone; null for anything else or any error. */
export const plainSize = (p: string): Promise<number | null> => lstat(p).then((s) => (s.isFile() ? s.size : null), () => null);

/**
 * The temporary copy put under its content's name (`<sha256>.<ext>`): one file per content
 * in a project's folder. Already there with that content: the copy is dropped ('same'). There with
 * another content (a copy cut short by a crash, a file edited by hand): replaced, renamed over it.
 * Never `place`, whose names change with `n`: this name does not.
 */
export async function placeBlob(c: { tmp: string; sha256: string }, dir: string, name: string): Promise<'saved' | 'same'> {
  const target = join(dir, name);
  try {
    if ((await fileExists(target)) && (await sha256Of(target).catch(() => null)) === c.sha256) return 'same';
    await rename(c.tmp, target);
    return 'saved';
  } finally {
    await discard(c.tmp);
  }
}


/**
 * What the dead-row pass asks the disk: `lstat` without following links and a folder's names.
 * The tests swap it (errors, a disk that hangs, another system's paths).
 */
export interface ProbeFs {
  lstat(p: string): Promise<{ dev: number; isSymbolicLink(): boolean }>;
  readdir(p: string): Promise<string[]>;
}
const realProbe: ProbeFs = { lstat, readdir };

/** How long one look at the disk may take: past it, a folder on a network that went away. */
export const PROBE_TIMEOUT_MS = 5000;
/** Looks still without an answer (from this pass or earlier ones) past which nothing more is asked. */
export const PROBE_HUNG_MAX = 2;
/** A look that did not answer in time. Its call is left behind: nothing more is asked of that disk. */
export class ProbeHung extends Error { constructor() { super('probe-hung'); } }
/**
 * The looks that timed out and have not answered yet, kept by whoever runs the passes (one per
 * person's register): a share that never answers keeps its calls, and Node's disk threads, across
 * passes, so a later pass starts counting from them.
 */
export interface ProbeStuck { n: number }

/** The answers of `lstat` that say for sure a path is not there. */
const GONE_CODES = new Set(['ENOENT', 'ENOTDIR']);
/** Where Mac and Linux mount other disks: the folder itself, or a volume right under it. */
const MOUNT_PARENTS = ['/Volumes', '/mnt', '/media'];
const isMountPlace = (p: string) => MOUNT_PARENTS.some((m) => p === m || posix.dirname(p) === m)
  || p === '/run/media' || /^\/run\/media\/[^/]+(\/[^/]+)?$/.test(p);

type Stat = Awaited<ReturnType<ProbeFs['lstat']>>;
type Look = { there: Stat } | 'gone' | 'unknown';

/**
 * One pass of the dead-row rule over the disk. Only for sure: a path is gone when `lstat`
 * says ENOENT or ENOTDIR, under both forms of its accents, with no iCloud marker beside it, and its
 * nearest existing folder is a real one (not a link, maybe to a disk that is not there); any other
 * answer is «unknown» and keeps the row. Looks are made one at a time, each with a time limit: one
 * that hangs gives up its project (`ProbeHung`), and with two still unanswered (`ProbeStuck`, also
 * from earlier passes) nothing more is asked (`abandoned`), so a network share that went away never
 * holds more than two of Node's disk threads.
 */
export class DiskProbe {
  private readonly path: typeof posix;
  private readonly fs: ProbeFs;
  private readonly timeoutMs: number;
  private readonly platform: NodeJS.Platform;
  private readonly stuck: ProbeStuck;
  constructor(o: { fs?: ProbeFs; timeoutMs?: number; platform?: NodeJS.Platform; stuck?: ProbeStuck } = {}) {
    this.fs = o.fs ?? realProbe;
    this.timeoutMs = o.timeoutMs ?? PROBE_TIMEOUT_MS;
    this.platform = o.platform ?? process.platform;
    this.stuck = o.stuck ?? { n: 0 };
    this.path = this.platform === 'win32' ? win32 : posix;
  }

  /** Too many looks without an answer: nothing more is asked until one answers. */
  get abandoned(): boolean { return this.stuck.n >= PROBE_HUNG_MAX; }

  private timed<T>(ask: () => Promise<T>): Promise<T> {
    if (this.abandoned) return Promise.reject(new ProbeHung());
    const work = ask();
    let late = false;
    let timer: NodeJS.Timeout | undefined;
    const limit = new Promise<never>((_, fail) => {
      timer = setTimeout(() => { late = true; this.stuck.n++; fail(new ProbeHung()); }, this.timeoutMs);
    });
    // Answered at last: its thread is free again.
    void work.then(() => undefined, () => undefined).finally(() => { if (late) this.stuck.n--; });
    return Promise.race([work, limit]).finally(() => clearTimeout(timer));
  }

  private async look(p: string): Promise<Look> {
    try { return { there: await this.timed(() => this.fs.lstat(p)) }; } catch (e) {
      if (e instanceof ProbeHung) throw e;
      return GONE_CODES.has((e as NodeJS.ErrnoException).code ?? '') ? 'gone' : 'unknown';
    }
  }

  /** A folder is there, can be read and holds something (not a mount point left empty). */
  async usable(dir: string): Promise<boolean> {
    try { return (await this.timed(() => this.fs.readdir(dir))).length > 0; } catch (e) {
      if (e instanceof ProbeHung) throw e;
      return false;
    }
  }

  /**
   * Whether a file is gone for sure. Asked by its path, never by listing its folder (so case is the
   * disk's business), in both forms of its accents. `outside`: the path is not under its project, so
   * its own volume is checked too.
   */
  async gone(file: string, outside: boolean): Promise<'gone' | 'there' | 'unknown'> {
    let unknown = false;
    for (const form of new Set([file, file.normalize('NFC'), file.normalize('NFD')])) {
      const marker = this.path.join(this.path.dirname(form), `.${this.path.basename(form)}.icloud`);
      for (const p of [form, marker]) {
        const l = await this.look(p);
        if (l === 'unknown') unknown = true;
        else if (l !== 'gone') return 'there';
      }
    }
    if (unknown) return 'unknown';
    const near = await this.nearest(file);
    // Through a link (a symlink, a Windows junction) that leads nowhere now: maybe a disk unplugged.
    if (!near || near.stat.isSymbolicLink()) return 'unknown';
    return !outside || (await this.volumeThere(file, near)) ? 'gone' : 'unknown';
  }

  /** The nearest folder of a path that is there (a file, for ENOTDIR); null when it cannot be told. */
  private async nearest(file: string): Promise<{ dir: string; stat: Stat } | null> {
    const P = this.path;
    for (let dir = P.dirname(file); ; ) {
      const l = await this.look(dir);
      if (l === 'unknown') return null;
      if (l !== 'gone') return { dir, stat: l.there };
      const up = P.dirname(dir);
      if (up === dir) return null;
      dir = up;
    }
  }

  /**
   * A path outside its project is judged gone only on a disk that is there: its nearest existing
   * folder holds something (an empty one may be a mount point with nothing mounted); on Windows its
   * drive's root is there; elsewhere that folder is neither where disks are mounted nor a mount point
   * itself (another device than its parent). Anything not known keeps the row.
   */
  private async volumeThere(file: string, near: { dir: string; stat: Stat }): Promise<boolean> {
    const P = this.path;
    if (this.platform === 'win32') {
      const root = P.parse(file).root;
      return !!root && typeof (await this.look(root)) === 'object' && (await this.usable(near.dir));
    }
    if (near.dir === P.parse(near.dir).root || isMountPlace(near.dir)) return false;
    const parent = await this.look(P.dirname(near.dir));
    return typeof parent === 'object' && parent.there.dev === near.stat.dev && (await this.usable(near.dir));
  }
}

/** How long the look at a file's metadata may take when a deliverable is listed or opened. */
export const INFO_TIMEOUT_MS = 2000;
/** What «el original ha cambiado» compares: only metadata, so a file only in the cloud is never downloaded. */
export interface FileInfo { size: number; mtimeMs: number; regular: boolean; blocks?: number }

/**
 * A file's size, modification time and whether it is a regular file, from `lstat` (a link is not
 * followed: it is not regular). Null when it cannot be told: not there, an error, or past `timeoutMs`
 * (a folder on a network that went away); the late answer is dropped.
 */
export async function fileInfo(abs: string, timeoutMs = INFO_TIMEOUT_MS, look: (p: string) => Promise<{ size: number; mtimeMs: number; blocks?: number; isFile(): boolean }> = lstat): Promise<FileInfo | null> {
  let timer: NodeJS.Timeout | undefined;
  const work = look(abs).then((s) => ({ size: s.size, mtimeMs: s.mtimeMs, regular: s.isFile(), ...(typeof s.blocks === 'number' ? { blocks: s.blocks } : {}) }), () => null);
  const late = new Promise<null>((ok) => { timer = setTimeout(() => ok(null), timeoutMs); });
  try { return await Promise.race([work, late]); } finally { clearTimeout(timer); }
}

/**
 * Whether a file may be in the cloud only, so reading it would download it: automatic
 * versions never read such a file; the notice and «Actualizar» stay. On macOS, a file with a size
 * and no blocks on disk (iCloud and File Provider placeholders; a compressed file may look the same,
 * and only loses its automatic versions). Anywhere, a file under a folder synced with a cloud or
 * connected through Battuta (`roots`): Windows tells no placeholder apart, and Linux reports no
 * blocks for a file just written on some disks (ZFS, btrfs), so the rule of blocks is only macOS's.
 */
export function maybeCloudOnly(abs: string, info: Pick<FileInfo, 'size' | 'blocks'>, o: { platform: NodeJS.Platform; roots: readonly string[] }): boolean {
  if (o.platform === 'darwin' && info.blocks === 0 && info.size > 0) return true;
  const P = o.platform === 'win32' ? win32 : posix;
  const fold = (p: string) => (o.platform === 'linux' ? p : p.toLowerCase());
  const file = fold(P.resolve(abs));
  return o.roots.some((r) => {
    if (!r || !P.isAbsolute(r)) return false;
    const rel = P.relative(fold(P.resolve(r)), file);
    return rel !== '' && rel !== '..' && !rel.startsWith(`..${P.sep}`) && !P.isAbsolute(rel);
  });
}

/**
 * The folders a cloud client keeps in sync on this system, where they usually are: iCloud Drive and
 * File Provider (Dropbox, OneDrive, Google Drive) on macOS; OneDrive (its environment variables),
 * iCloud Drive, Dropbox and Google Drive on Windows; Dropbox, OneDrive and Google Drive elsewhere.
 * Not complete: a client set to another folder is not known, and its files are read as any other.
 */
export function cloudRoots(o: { platform: NodeJS.Platform; home: string; env: NodeJS.ProcessEnv }): string[] {
  const P = o.platform === 'win32' ? win32 : posix;
  const h = o.home;
  if (o.platform === 'darwin') return [P.join(h, 'Library', 'Mobile Documents'), P.join(h, 'Library', 'CloudStorage'), P.join(h, 'Dropbox'), P.join(h, 'Google Drive')];
  if (o.platform === 'win32') {
    const env = [o.env.OneDrive, o.env.OneDriveConsumer, o.env.OneDriveCommercial].filter((x): x is string => !!x);
    return [...env, P.join(h, 'OneDrive'), P.join(h, 'iCloudDrive'), P.join(h, 'Dropbox'), P.join(h, 'Google Drive')];
  }
  return [P.join(h, 'Dropbox'), P.join(h, 'OneDrive'), P.join(h, 'Google Drive')];
}
