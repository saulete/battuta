import { createHash } from 'node:crypto';
import { constants, createReadStream } from 'node:fs';
import { mkdir, open, readFile, rm, statfs, writeFile, type FileHandle } from 'node:fs/promises';
import { dirname, isAbsolute, join } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { createGunzip } from 'node:zlib';
import { z } from 'zod';
import { appFolderName, decideOpencode, decideTop, isKeysFile } from '../shared/backup-rules.ts';
import { BackupCryptoError, DecryptStream, deriveKey, HEADER_BYTES, parseHeader } from './backup-crypto.ts';
import { TarError, TarReader, type TarEntry } from './backup-tar.ts';
import { ARCHIVE_FORMAT, type Manifest } from './backup-write.ts';
import { readCopyHead } from './backup-write.ts';

/**
 * Opening a backup to restore it (spec 4 «Copias de seguridad»): the whole copy decrypted and
 * checked into a staging folder before anything of it is used. Nothing in the data folder is touched
 * here; applying it happens at the next start (system/restore-apply.ts).
 *
 * The copy is untrusted: a copy made elsewhere, by another version, or forged. It is refused whole for
 * a wrong password, any chunk that does not authenticate, a newer format or version, an entry that is
 * not a plain file or folder, a name outside its place or that the data folder never holds (a key, a
 * program), a name twice (also by letter case where the disk ignores it), more than the room there is,
 * or a file whose size or sha256 is not the manifest's.
 *
 * One file is left out instead of refused: the encrypted keys, which copies of earlier versions carry.
 * It is checked like the others and never written, not even in the staging.
 */
export type RestoreProblem = 'not-a-copy' | 'newer' | 'wrong-password' | 'damaged' | 'unsafe' | 'no-room';
export class RestoreError extends Error {
  readonly code: RestoreProblem;
  constructor(code: RestoreProblem, detail?: string) { super(detail ? `${code}: ${detail}` : code); this.code = code; }
}

export interface CopyMeta { format: number; battutaVersion: string; createdAt: number }
export interface StagedCopy { meta: CopyMeta; manifest: Manifest; dir: string; bytes: number }

const META = 'battuta-copia.json';
const MANIFEST = 'manifest.json';
const META_MAX = 64 * 1024;
const MANIFEST_MAX = 64 * 1024 * 1024;
const MAX_ENTRIES = 1_000_000;
/** Room kept free on the disk while a copy is staged. */
export const ROOM_MARGIN = 512 * 1024 * 1024;

/** `a` newer than `b`, by their dotted numbers (a pre-release suffix is left aside). */
export function newerVersion(a: string, b: string): boolean {
  const n = (v: string) => v.split(/[-+]/)[0]!.split('.').map((x) => Number.parseInt(x, 10) || 0);
  const [x, y] = [n(a), n(b)];
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) > (y[i] ?? 0);
  }
  return false;
}

const WINDOWS_RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i;
/** A name this disk can hold as it is: on Windows, none of its forbidden characters or names. */
function fitsDisk(name: string, platform: NodeJS.Platform): boolean {
  if (/[\x00-\x1f]/.test(name)) return false;
  if (platform !== 'win32') return true;
  return name.split('/').every((p) => !/[<>:"|?*\\]/.test(p) && !/[. ]$/.test(p) && !WINDOWS_RESERVED.test(p));
}
const foldsCase = (platform: NodeJS.Platform) => platform === 'darwin' || platform === 'win32';

/** Where an entry may go: only what a copy holds, as the writer's rules say. */
export function allowed(name: string, isDir: boolean): boolean {
  // The rules ask by the name in lower case: a disk that ignores case must not take `Passkeys.json`
  // for anything but `passkeys.json`.
  const parts = name.normalize('NFC').toLowerCase().split('/');
  if (parts[0] === 'claude') {
    // `claude/projects/<folder>/<session>.jsonl` and its subagents' conversations, nothing else.
    if (parts[1] !== 'projects') return false;
    if (isDir) return parts.length <= 5 && (parts.length < 5 || parts[4] === 'subagents') && (parts.length < 4 || SESSION.test(parts[3]!));
    if (parts.length === 4) return CONVERSATION.test(parts[3]!);
    return parts.length === 6 && SESSION.test(parts[3]!) && parts[4] === 'subagents' && SUBAGENT.test(parts[5]!);
  }
  if (parts[0] !== 'data') return false;
  if (parts.length === 1) return isDir;
  const top = parts[1]!;
  const leaf = parts.length === 2;
  const d = decideTop(top, leaf ? isDir : true, true);
  // An app's folder (`data/<id>`): taken here by its name, and only if the manifest names it (stage).
  if (!d.take) return (!leaf || isDir) && appFolderName(top);
  if (d.walk === 'opencode') {
    // Only OpenCode's conversations: `assistants/opencode/data` and `state`, by its own rules.
    if (parts.length <= 3) return isDir && (parts.length === 2 || parts[2] === 'opencode');
    if (parts[2] !== 'opencode' || !['data', 'state'].includes(parts[3]!)) return false;
    if (parts.length === 4) return isDir;
    return decideOpencode(parts.slice(3).join('/')).take;
  }
  return true;
}

/** The keys file an earlier version put in its copies, right inside `data/`: checked, never used. */
function leftOut(e: TarEntry): boolean {
  const parts = e.name.split('/');
  return e.type === 'file' && parts.length === 2 && parts[0] === 'data' && isKeysFile(parts[1]!);
}

const SESSION = /^[a-z0-9-]{1,80}$/;
const CONVERSATION = /^[a-z0-9-]{1,80}\.jsonl$/;
const SUBAGENT = /^[\w.-]{1,200}\.(jsonl|meta\.json)$/;

/** The folder Claude Code keeps a project's conversations in: its path, every other character a dash. */
export const claudeSlug = (projectPath: string): string => projectPath.replace(/[^A-Za-z0-9]/g, '-');

/** A manifest's Claude Code conversations, each tied to a session of the copy and to its project's folder. */
const ClaudeEntry = z.object({ sessionId: z.string().regex(/^[A-Za-z0-9-]{1,80}$/), projectPath: z.string().min(1).max(4096), name: z.string().max(400) }).strict();

export interface StageOptions {
  file: string;
  password: string;
  /** A new, empty folder inside the data folder (same disk: applying is only renames). */
  staging: string;
  version: string;
  platform?: NodeJS.Platform;
  /** The bytes free where the staging folder is (tests). */
  free?: () => Promise<number>;
  maxEntries?: number;
  /** A cancel stops the check where it is. */
  signal?: AbortSignal;
}

/** The bytes free on the disk of `dir`. */
export async function freeBytes(dir: string): Promise<number> {
  const s = await statfs(dir);
  return Number(s.bavail) * Number(s.bsize);
}

export async function stageBackup(o: StageOptions): Promise<StagedCopy> {
  const platform = o.platform ?? process.platform;
  const head = await readCopyHead(o.file, HEADER_BYTES);
  if (!head) throw new RestoreError('not-a-copy');
  let header;
  try { header = parseHeader(head); } catch (e) {
    if (e instanceof BackupCryptoError) throw new RestoreError(e.code === 'newer' ? 'newer' : e.code === 'not-a-copy' ? 'not-a-copy' : 'damaged');
    throw e;
  }
  await mkdir(dirname(o.staging), { recursive: true, mode: 0o700 });
  // Room: the copy unpacked next to what is there now. Measured as it goes, never past the margin.
  const room = (await (o.free ?? (() => freeBytes(dirname(o.staging))))()) - ROOM_MARGIN;
  if (room <= 0) throw new RestoreError('no-room');
  await mkdir(o.staging, { recursive: false, mode: 0o700 });
  const key = await deriveKey(o.password, header);

  let meta: CopyMeta | null = null;
  let manifest: Manifest | null = null;
  /** Every file read, also the one left out: all are checked against the manifest. */
  const staged = new Map<string, { size: number; sha256: string }>();
  const seen = new Set<string>();
  const folders = new Set<string>();
  /** Every folder some name is under, said or not. */
  const prefixes = new Set<string>();
  let bytes = 0;
  let entries = 0;
  let cur: { e: TarEntry; fh: FileHandle | null; hash: ReturnType<typeof createHash>; mem: Buffer[] | null; got: number } | null = null;
  const key1 = (n: string) => (foldsCase(platform) ? n.normalize('NFC').toLowerCase() : n);

  const reader = new TarReader({
    entry: async (e) => {
      if (++entries > (o.maxEntries ?? MAX_ENTRIES)) throw new RestoreError('unsafe', 'too many entries');
      if (manifest) throw new RestoreError('damaged', 'entries after the manifest');
      if (entries === 1 && (e.name !== META || e.type !== 'file')) throw new RestoreError('damaged', 'no header entry');
      const k = key1(e.name);
      if (seen.has(k)) throw new RestoreError('unsafe', 'a name twice');
      // A file where a folder was, or under a file.
      const parts = k.split('/');
      for (let i = 1; i < parts.length; i++) if (seen.has(parts.slice(0, i).join('/')) && !folders.has(parts.slice(0, i).join('/'))) throw new RestoreError('unsafe', 'under a file');
      if (e.type === 'file' && prefixes.has(k)) throw new RestoreError('unsafe', 'a file where a folder is');
      for (let i = 1; i < parts.length; i++) prefixes.add(parts.slice(0, i).join('/'));
      seen.add(k);
      if (e.name === META || e.name === MANIFEST) {
        if (e.type !== 'file' || e.size > (e.name === META ? META_MAX : MANIFEST_MAX)) throw new RestoreError('damaged');
        cur = { e, fh: null, hash: createHash('sha256'), mem: [], got: 0 };
        return;
      }
      if (!meta) throw new RestoreError('damaged');
      const left = leftOut(e);
      if ((!left && !allowed(e.name, e.type === 'folder')) || !fitsDisk(e.name, platform)) throw new RestoreError('unsafe', 'a name a copy never holds');
      if (e.type === 'folder') {
        folders.add(k);
        await mkdir(join(o.staging, ...e.name.split('/')), { recursive: true, mode: 0o700 });
        cur = null;
        return;
      }
      if (left) {
        cur = { e, fh: null, hash: createHash('sha256'), mem: null, got: 0 };
        return;
      }
      // Each file as a disk keeps it: whole blocks, and a little for its entry.
      if ((bytes += Math.ceil(e.size / 4096) * 4096 + 512) > room) throw new RestoreError('no-room');
      await mkdir(join(o.staging, ...e.name.split('/').slice(0, -1)), { recursive: true, mode: 0o700 });
      // Staging holds only what this function made: no link can be there; never follow one anyway.
      const fh = await open(join(o.staging, ...e.name.split('/')), constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | (constants.O_NOFOLLOW ?? 0), 0o600);
      cur = { e, fh, hash: createHash('sha256'), mem: null, got: 0 };
    },
    data: async (c) => {
      if (!cur) throw new RestoreError('damaged');
      cur.hash.update(c);
      cur.got += c.length;
      if (cur.mem) cur.mem.push(c);
      else await cur.fh?.write(c);
    },
    done: async () => {
      const c = cur;
      cur = null;
      if (!c) return;
      if (!c.mem) {
        await c.fh?.close();
        staged.set(c.e.name, { size: c.got, sha256: c.hash.digest('hex') });
        return;
      }
      const raw = Buffer.concat(c.mem);
      // Kept in the staging too: applying reads the manifest (the Claude Code conversations) and the date.
      await writeFile(join(o.staging, c.e.name), raw, { flag: 'wx', mode: 0o600 });
      const text = raw.toString('utf8');
      let parsed: unknown;
      try { parsed = JSON.parse(text); } catch { throw new RestoreError('damaged'); }
      if (c.e.name === META) {
        const m = parsed as Partial<CopyMeta>;
        if (typeof m.format !== 'number' || typeof m.battutaVersion !== 'string' || !/^[0-9A-Za-z.+-]{1,40}$/.test(m.battutaVersion) || typeof m.createdAt !== 'number') throw new RestoreError('damaged');
        if (m.format > ARCHIVE_FORMAT || newerVersion(m.battutaVersion, o.version)) throw new RestoreError('newer');
        meta = m as CopyMeta;
      } else {
        manifest = parsed as Manifest;
      }
    },
  });

  try {
    await pipeline(createReadStream(o.file, { start: HEADER_BYTES }), new DecryptStream(key, header), createGunzip(), reader, { signal: o.signal ?? new AbortController().signal });
  } catch (e) {
    await (cur as { fh: FileHandle | null } | null)?.fh?.close().catch(() => {});
    await rm(o.staging, { recursive: true, force: true }).catch(() => {});
    if (e instanceof RestoreError) throw e;
    if (e instanceof BackupCryptoError) throw new RestoreError(e.code === 'wrong-password-or-damaged' ? 'wrong-password' : 'damaged');
    if (e instanceof TarError) throw new RestoreError(e.code === 'bad-name' || e.code === 'unsupported-entry' ? 'unsafe' : 'damaged');
    const errno = (e as NodeJS.ErrnoException).code;
    if (errno === 'ENOSPC') throw new RestoreError('no-room');
    if (errno?.startsWith('Z_')) throw new RestoreError('damaged');
    throw e;
  }
  try {
    const m = manifest as Manifest | null;
    if (!meta || !m || !Array.isArray(m.files) || !Array.isArray(m.claude)) throw new RestoreError('damaged', 'no manifest');
    // Exactly the manifest's files, each of its size and content.
    const listed = new Map(m.files.map((f) => [f.name, f]));
    if (listed.size !== m.files.length || listed.size !== staged.size) throw new RestoreError('damaged', 'files and manifest differ');
    for (const [name, s] of staged) {
      const f = listed.get(name);
      if (!f || f.size !== s.size || f.sha256 !== s.sha256) throw new RestoreError('damaged', 'a file is not as the manifest says');
    }
    // Each conversation: a staged file named by its session, a session of the copy's own
    // `sessions.json` with that project, and Claude Code's folder for that project.
    const sessionsOfCopy = new Map<string, string>();
    try {
      const raw = JSON.parse(await readFile(join(o.staging, 'data', 'sessions.json'), 'utf8')) as { sessions?: unknown };
      for (const x of Array.isArray(raw.sessions) ? raw.sessions : []) {
        const r = x as { id?: unknown; projectPath?: unknown };
        if (typeof r.id === 'string' && typeof r.projectPath === 'string') sessionsOfCopy.set(r.id, r.projectPath);
      }
    } catch { /* a copy without sessions: no conversation can be tied */ }
    const claude = [];
    for (const raw of m.claude) {
      const c = ClaudeEntry.safeParse(raw);
      if (!c.success) throw new RestoreError('unsafe', 'a conversation entry out of shape');
      const e = c.data;
      if (e.name !== `claude/projects/${claudeSlug(e.projectPath)}/${e.sessionId}.jsonl` || !staged.has(e.name)) throw new RestoreError('unsafe', 'a conversation not where its project keeps it');
      if (!isAbsolute(e.projectPath) || sessionsOfCopy.get(e.sessionId) !== e.projectPath) throw new RestoreError('unsafe', 'a conversation of no session of the copy');
      claude.push(e);
    }
    // Every staged conversation is one the manifest ties.
    const tied = new Set(claude.map((e) => e.name.slice(0, -'.jsonl'.length)));
    for (const name of staged.keys()) {
      if (!name.startsWith('claude/')) continue;
      const parts = name.split('/');
      if (!tied.has(parts.slice(0, 4).join('/').replace(/\.jsonl$/, ''))) throw new RestoreError('unsafe', 'a conversation the manifest does not tie');
    }
    m.claude = claude;
    m.notIncluded = (Array.isArray(m.notIncluded) ? m.notIncluded : []).filter((x) => x === 'opencode-conversations');
    // An app's folder only when the manifest names it, by the app id rule (core/apps).
    const apps = new Set((Array.isArray(m.apps) ? m.apps : []).filter((x): x is string => typeof x === 'string' && appFolderName(x)));
    const appTop = (name: string, folder: boolean) => {
      const parts = name.normalize('NFC').toLowerCase().split('/');
      return parts[0] === 'data' && parts.length >= (folder ? 2 : 3) && !decideTop(parts[1]!, true, true).take ? parts[1]! : null;
    };
    for (const [name, folder] of [...[...staged.keys()].map((n) => [n, false] as const), ...[...folders].map((n) => [n, true] as const)]) {
      const top = appTop(name, folder);
      if (top !== null && !apps.has(top)) throw new RestoreError('unsafe', 'an app folder the manifest does not name');
    }
    m.apps = [...apps];
    return { meta, manifest: m, dir: o.staging, bytes };
  } catch (e) {
    await rm(o.staging, { recursive: true, force: true }).catch(() => {});
    throw e;
  }
}
