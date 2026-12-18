import { createHash, randomBytes } from 'node:crypto';
import { constants, createReadStream } from 'node:fs';
import { lstat, mkdir, open, readdir, realpath, rm, stat, type FileHandle } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { PassThrough, Writable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { createGzip } from 'node:zlib';
import { DatabaseSync } from 'node:sqlite';
import { appFolderName, decideInside, decideOpencode, decideTop, OPENCODE_DIRS, type BackupPart, type ExcludedReason } from '../shared/backup-rules.ts';
import { deriveKey, EncryptStream, makeHeader } from './backup-crypto.ts';
import { TarWriter } from './backup-tar.ts';
import { renameWithRetry, syncDir, syncFile } from './durable.ts';

/**
 * Writes one backup of a person's data folder (spec 4 «Copias de seguridad»): a tar, gzip and
 * the encryption of backup-crypto.ts, as it goes, into `.<name>.part` in the chosen folder, flushed
 * and renamed when whole. Nothing is followed through a link; what stays out is listed with its
 * reason. The archive holds:
 *
 * - `battuta-copia.json` first: the format, Battuta's version, the date (a newer one is refused
 *   before anything else is read);
 * - `data/<path>`: the data folder's files that go;
 * - `claude/projects/<folder>/<session>.jsonl` and its subagents: the person's Claude Code
 *   conversations, read only;
 * - `manifest.json` last: every file with its size and sha256 (and a JSON's `version`), each Claude
 *   Code conversation with its session and project, and what stayed out and why.
 */
export const ARCHIVE_FORMAT = 1;
/** A JSON file at most this big is read whole: one coherent read, and its `version` for the manifest. */
const WHOLE_JSON = 16 * 1024 * 1024;

export interface BackupSession { id: string; assistant: string; projectPath: string }
export interface WriteBackupOptions {
  dataHome: string;
  claudeHome: string;
  /**
   * Where a session's conversation is, by the reader door (ConversationReader.locatePlain): a plain
   * file right inside a project folder of Claude Code's tree, nothing reached through a link.
   */
  locateTranscript: (sessionId: string) => Promise<{ path: string } | { error: 'not-found' | 'forbidden' }>;
  /** The desktop: the server's `settings.json` is the person's too. */
  withSettings: boolean;
  /**
   * The folders of the apps this data folder has held (`<data>/<id>`, core/apps), installed now or not;
   * `any` while what it remembers of them cannot be read: every folder with an app's name that is not the core's.
   */
  apps?: readonly string[] | 'any';
  /** The store's own coherent copy; false when it cannot make one (the copy says so). */
  snapshotStore?: (to: string) => Promise<boolean>;
  /** The person's sessions (sessions.json): their attachments and Claude Code conversations go. */
  sessions: BackupSession[];
  password: string;
  folder: string;
  name: string;
  version: string;
  now?: () => number;
  /** Tests: smaller key costs. */
  params?: { log2N: number; r: number; p: number; log2Chunk: number };
}
export interface ManifestFile { name: string; size: number; sha256: string; version?: number }
export interface Excluded { path: string; reason: ExcludedReason }
export interface Manifest {
  format: number;
  battutaVersion: string;
  createdAt: number;
  files: ManifestFile[];
  claude: { sessionId: string; projectPath: string; name: string }[];
  excluded: Excluded[];
  /** What a person would miss, said plainly: `opencode-conversations` when its folders could not be read. */
  notIncluded: string[];
  /** The apps' folders the copy holds (`data/<id>`): a restore takes them back, installed or not. */
  apps?: string[];
}
export interface BackupResult { file: string; size: number; parts: Record<BackupPart, number>; files: number; excluded: number; notIncluded: string[] }

/** `real`: where the file must really be (its folder's real path and its name), checked on the open descriptor. */
interface Item { archive: string; source: string; real: string; part: BackupPart; sqlite?: boolean; store?: boolean; opencode?: boolean }

const isMissing = (e: unknown) => (e as NodeJS.ErrnoException)?.code === 'ENOENT';
const isDenied = (e: unknown) => ['EACCES', 'EPERM'].includes((e as NodeJS.ErrnoException)?.code ?? '');
/** SQLite's own codes for a base it cannot open or read (CANTOPEN, READONLY, AUTH). */
const sqliteDenied = (e: unknown) => [14, 8, 23].includes((e as { errcode?: number })?.errcode ?? -1);

/** Every plain file under `dir`, never through a link; what is not plain is listed out. */
async function walk(dir: string, rel: string, keep: (rel: string, name: string) => { take: true; sqlite?: boolean } | { take: false; reason: ExcludedReason }, out: { rel: string; sqlite?: boolean }[], excluded: Excluded[], base: string): Promise<void> {
  if (!rel) {
    // The folder walked must itself be a real folder, never a link to somewhere else.
    let st: import('node:fs').Stats;
    try { st = await lstat(dir); } catch (e) {
      if (!isMissing(e)) excluded.push({ path: base, reason: 'unreadable' });
      return;
    }
    if (!st.isDirectory()) { excluded.push({ path: base, reason: st.isSymbolicLink() ? 'link' : 'not-plain' }); return; }
  }
  let names: import('node:fs').Dirent[];
  try { names = await readdir(dir, { withFileTypes: true }); } catch (e) {
    if (isMissing(e)) return;
    excluded.push({ path: `${base}/${rel}`.replace(/\/$/, ''), reason: 'unreadable' });
    return;
  }
  for (const d of names.sort((a, b) => (a.name < b.name ? -1 : 1))) {
    const r = rel ? `${rel}/${d.name}` : d.name;
    if (d.isSymbolicLink()) { excluded.push({ path: `${base}/${r}`, reason: 'link' }); continue; }
    const k = keep(r, d.name);
    if (!k.take) { excluded.push({ path: `${base}/${r}`, reason: k.reason }); continue; }
    if (d.isDirectory()) await walk(join(dir, d.name), r, keep, out, excluded, base);
    else if (d.isFile()) out.push({ rel: r, ...(k.sqlite ? { sqlite: true } : {}) });
    else excluded.push({ path: `${base}/${r}`, reason: 'not-plain' });
  }
}

/** What goes, and what stays out with its reason. Read only: nothing is opened yet. */
export async function planBackup(o: Pick<WriteBackupOptions, 'dataHome' | 'claudeHome' | 'locateTranscript' | 'withSettings' | 'sessions' | 'apps'>): Promise<{ items: Item[]; excluded: Excluded[]; claude: Manifest['claude']; notIncluded: string[]; apps: string[] }> {
  const items: Item[] = [];
  const excluded: Excluded[] = [];
  const notIncluded: string[] = [];
  const entries = (await readdir(o.dataHome, { withFileTypes: true })).sort((a, b) => (a.name < b.name ? -1 : 1));
  const appSet = new Set(o.apps === 'any' ? entries.filter((d) => d.isDirectory() && appFolderName(d.name)).map((d) => d.name) : o.apps ?? []);
  const apps: string[] = [];
  const sessionIds = new Set(o.sessions.map((s) => s.id));
  // Every file is checked, when opened, to be at its real place under the real data folder.
  const realData = await realpath(o.dataHome);
  const realOf = (rel: string) => join(realData, ...rel.split('/'));
  for (const d of entries) {
    if (d.isSymbolicLink()) { excluded.push({ path: d.name, reason: 'link' }); continue; }
    if (!d.isDirectory() && !d.isFile()) { excluded.push({ path: d.name, reason: 'not-plain' }); continue; }
    const top = decideTop(d.name, d.isDirectory(), o.withSettings, appSet);
    if (!top.take) { excluded.push({ path: d.name, reason: top.reason }); continue; }
    if (d.isDirectory() && appSet.has(d.name.normalize('NFC').toLowerCase()) && !decideTop(d.name, true, o.withSettings).take) apps.push(d.name);
    if (d.isFile()) { items.push({ archive: `data/${d.name}`, source: join(o.dataHome, d.name), real: realOf(d.name), part: top.part, ...(top.store ? { store: true } : {}) }); continue; }
    const found: { rel: string; sqlite?: boolean }[] = [];
    if (top.walk === 'attachments') {
      // Only the attachments named by the person's sessions: never `new`, never an orphan's.
      for (const s of (await readdir(join(o.dataHome, d.name), { withFileTypes: true }).catch(() => [])).sort((a, b) => (a.name < b.name ? -1 : 1))) {
        if (s.isSymbolicLink()) { excluded.push({ path: `${d.name}/${s.name}`, reason: 'link' }); continue; }
        if (!s.isDirectory() || !sessionIds.has(s.name)) { excluded.push({ path: `${d.name}/${s.name}`, reason: 'not-a-session' }); continue; }
        const inside: { rel: string }[] = [];
        await walk(join(o.dataHome, d.name, s.name), '', (_r, n) => decideInside(n), inside, excluded, `${d.name}/${s.name}`);
        for (const f of inside) found.push({ rel: `${s.name}/${f.rel}` });
      }
    } else if (top.walk === 'opencode') {
      const base = join(o.dataHome, 'assistants', 'opencode');
      const before = excluded.length;
      // Each folder on the way, real: `assistants`, `assistants/opencode`, then `data` and `state` (walk).
      const chain = await Promise.all([join(o.dataHome, 'assistants'), base].map((p) => lstat(p).then((s) => s, (e: unknown) => (isMissing(e) ? null : 'unreadable' as const))));
      const blocked = chain.find((s) => s === 'unreadable' || (s && !s.isDirectory()));
      if (blocked) excluded.push({ path: 'assistants/opencode', reason: blocked === 'unreadable' ? 'unreadable' : blocked.isSymbolicLink() ? 'link' : 'not-plain' });
      else if (chain.every((s) => s)) {
        for (const sub of OPENCODE_DIRS) {
          const inside: { rel: string; sqlite?: boolean }[] = [];
          await walk(join(base, sub), '', (r) => decideOpencode(`${sub}/${r}`), inside, excluded, `assistants/opencode/${sub}`);
          for (const f of inside) found.push({ rel: `opencode/${sub}/${f.rel}`, ...(f.sqlite ? { sqlite: true } : {}) });
        }
      }
      // A server whose launcher runs OpenCode as the person's own user: its folders may not be ours to read.
      if (excluded.slice(before).some((x) => x.reason === 'unreadable')) notIncluded.push('opencode-conversations');
      excluded.push({ path: 'assistants/opencode (program, configuration, cache)', reason: 'program' });
    } else {
      await walk(join(o.dataHome, d.name), '', (_r, n) => decideInside(n), found, excluded, d.name);
    }
    for (const f of found) items.push({ archive: `data/${d.name}/${f.rel}`, source: join(o.dataHome, d.name, ...f.rel.split('/')), real: realOf(`${d.name}/${f.rel}`), part: top.part, ...(f.sqlite ? { sqlite: true } : {}), ...(top.walk === 'opencode' ? { opencode: true } : {}) });
  }
  // The person's Claude Code conversations, read only, from where Claude Code keeps them.
  const claude: Manifest['claude'] = [];
  const mine = new Map(o.sessions.filter((s) => s.assistant === 'claude-code').map((s) => [s.id, s.projectPath]));
  if (mine.size) {
    const root = join(o.claudeHome, 'projects');
    const realRoot = await realpath(root).catch(() => null);
    for (const [sessionId, project] of [...mine].sort(([a], [b]) => (a < b ? -1 : 1))) {
      if (!realRoot) break;
      const found = await o.locateTranscript(sessionId).catch(() => ({ error: 'not-found' as const }));
      if ('error' in found) {
        if (found.error === 'forbidden') excluded.push({ path: `claude/${sessionId}`, reason: 'link' });
        continue;
      }
      const t = { sessionId, path: found.path, slug: basename(dirname(found.path)) };
      // The folder of its project and the file itself, real: never one reached through a link.
      const slugStat = await lstat(join(root, t.slug)).catch(() => null);
      const fileStat = await lstat(t.path).catch(() => null);
      if (!slugStat?.isDirectory() || !fileStat?.isFile() || (await realpath(t.path).catch(() => '')) !== join(realRoot, t.slug, `${t.sessionId}.jsonl`)) {
        excluded.push({ path: `claude/${t.sessionId}`, reason: 'link' });
        continue;
      }
      const name = `claude/projects/${t.slug}/${t.sessionId}.jsonl`;
      items.push({ archive: name, source: t.path, real: join(realRoot, t.slug, `${t.sessionId}.jsonl`), part: 'conversations' });
      claude.push({ sessionId: t.sessionId, projectPath: project, name });
      // Its subagents: the session's folder and `subagents` real folders (walk checks the latter), and
      // only their conversations, never anything else that could have been put there.
      const sub = join(root, t.slug, t.sessionId, 'subagents');
      const sessionDir = await lstat(join(root, t.slug, t.sessionId)).catch(() => null);
      if (sessionDir?.isDirectory()) {
        const inside: { rel: string }[] = [];
        const conversation = (_r: string, n: string) => (/\.(jsonl|meta\.json)$/.test(n) || !n.includes('.') ? decideInside(n) : { take: false as const, reason: 'unknown' as const });
        await walk(sub, '', conversation, inside, excluded, `claude/${t.sessionId}/subagents`);
        for (const f of inside) items.push({ archive: `claude/projects/${t.slug}/${t.sessionId}/subagents/${f.rel}`, source: join(sub, ...f.rel.split('/')), real: join(realRoot, t.slug, t.sessionId, 'subagents', ...f.rel.split('/')), part: 'conversations' });
      } else if (sessionDir) excluded.push({ path: `claude/${t.sessionId}/subagents`, reason: sessionDir.isSymbolicLink() ? 'link' : 'not-plain' });
    }
  }
  return { items, excluded, claude, notIncluded, apps };
}

/**
 * A file opened once, never through a link or onto a FIFO; null when gone or not plain. With `real`,
 * the path is checked after the open to lead, through no link at all, to the very file opened: a
 * folder on the way swapped for a link meanwhile (by someone who owns it) never brings another file.
 */
async function openPlain(p: string, real?: string): Promise<{ fh: FileHandle; size: number; mtimeMs: number } | null> {
  const NO_FOLLOW = constants.O_NOFOLLOW ?? 0;
  const NO_WAIT = constants.O_NONBLOCK ?? 0;
  if (!NO_FOLLOW && !(await lstat(p).then((s) => s.isFile(), () => false))) return null;
  let fh: FileHandle | null = null;
  try {
    fh = await open(p, constants.O_RDONLY | NO_FOLLOW | NO_WAIT);
    const st = await fh.stat({ bigint: true });
    if (!st.isFile()) { await fh.close(); return null; }
    if (real !== undefined) {
      const there = await realpath(p).catch(() => null);
      const now = await lstat(p, { bigint: true }).catch(() => null);
      if (there !== real || !now || now.dev !== st.dev || now.ino !== st.ino) { await fh.close(); return null; }
    }
    return { fh, size: Number(st.size), mtimeMs: Number(st.mtimeMs) };
  } catch (e) {
    await fh?.close().catch(() => {});
    if (isMissing(e) || (e as NodeJS.ErrnoException).code === 'ELOOP') return null;
    throw e;
  }
}

/** Copies a file opened with openPlain (checked at its real place) to `to`, whole. */
async function copyChecked(from: string, real: string, to: string): Promise<boolean> {
  const f = await openPlain(from, real);
  if (!f) return false;
  const out = await open(to, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL, 0o600);
  try {
    const buf = Buffer.alloc(1024 * 1024);
    for (let at = 0; ;) {
      const { bytesRead } = await f.fh.read(buf, 0, buf.length, at);
      if (!bytesRead) break;
      await out.write(buf.subarray(0, bytesRead));
      at += bytesRead;
    }
    return true;
  } finally { await f.fh.close().catch(() => {}); await out.close().catch(() => {}); }
}

/**
 * A coherent snapshot of an SQLite base, even while it is open. SQLite follows links, and the base may
 * belong to another user: the base and its WAL are first copied, each opened without a link and
 * checked at its real place, and the copy is what SQLite opens, checks and `VACUUM INTO`s.
 */
async function snapshotSqlite(from: string, real: string, to: string): Promise<'ok' | 'unreadable'> {
  const copy = `${to}.src`;
  if (!(await copyChecked(from, real, copy))) return 'unreadable';
  // Its write-ahead log, when there is one, holds what is not in the base yet.
  const wal = await lstat(`${from}-wal`).catch(() => null);
  if (wal?.isFile()) await copyChecked(`${from}-wal`, `${real}-wal`, `${copy}-wal`).catch(() => false);
  const db = new DatabaseSync(copy);
  try {
    const ok = (db.prepare('PRAGMA quick_check').get() as { quick_check?: string } | undefined)?.quick_check;
    if (ok !== 'ok') throw new Error('the base changed while it was copied');
    db.prepare('VACUUM INTO ?').run(to);
  } finally { db.close(); }
  return 'ok';
}

export async function writeBackup(o: WriteBackupOptions): Promise<BackupResult> {
  const now = o.now ?? Date.now;
  const final = join(o.folder, o.name);
  const part = join(o.folder, `.${o.name}.part`);
  const scratch = join(o.dataHome, 'tmp', `backup-${randomBytes(6).toString('hex')}`);
  const plan = await planBackup(o);
  const header = makeHeader(o.params);
  const key = await deriveKey(o.password, header);
  const parts = Object.fromEntries((['data', 'history', 'conversations', 'deliverables', 'library', 'routines', 'attachments'] as const).map((p) => [p, 0])) as Record<BackupPart, number>;
  const files: ManifestFile[] = [];
  const out = await open(part, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL, 0o600);
  let ok = false;
  try {
    const tarOut = new PassThrough();
    const gzip = createGzip({ level: 6 });
    const enc = new EncryptStream(key, header);
    // Straight to the open file: it is flushed and closed here, never by a stream behind our back.
    const sink = new Writable({ write: (c: Buffer, _e, done) => { out.write(c).then(() => done(), done); } });
    const flowing = pipeline(tarOut, gzip, enc, sink);
    const tar = new TarWriter(tarOut);
    const filling = (async () => {
      await tar.buffer('battuta-copia.json', Buffer.from(JSON.stringify({ format: ARCHIVE_FORMAT, battutaVersion: o.version, createdAt: now() })));
      for (const it of plan.items) {
        let source = it.source;
        // What could not be read is said; under OpenCode's folders, as its conversations not included.
        const unreadable = () => {
          plan.excluded.push({ path: it.archive, reason: 'unreadable' });
          if (it.opencode && !plan.notIncluded.includes('opencode-conversations')) plan.notIncluded.push('opencode-conversations');
        };
        let real: string | undefined = it.real;
        if (it.store) {
          await mkdir(scratch, { recursive: true, mode: 0o700 });
          source = join(scratch, `${files.length}.db`);
          real = undefined;
          try {
            if (!o.snapshotStore || !(await o.snapshotStore(source))) {
              if (!plan.notIncluded.includes('store')) plan.notIncluded.push('store');
              continue;
            }
          } catch {
            if (!plan.notIncluded.includes('store')) plan.notIncluded.push('store');
            continue;
          }
        } else if (it.sqlite) {
          await mkdir(scratch, { recursive: true, mode: 0o700 });
          source = join(scratch, `${files.length}.db`);
          real = undefined;
          try {
            if ((await snapshotSqlite(it.source, it.real, source)) === 'unreadable') { unreadable(); continue; }
          } catch (e) {
            if (isDenied(e) || sqliteDenied(e)) { unreadable(); continue; }
            throw e;
          }
        }
        let f: Awaited<ReturnType<typeof openPlain>>;
        try { f = await openPlain(source, real); } catch (e) {
          if (isDenied(e)) { unreadable(); continue; }
          throw e;
        }
        if (!f) { plan.excluded.push({ path: it.archive, reason: 'not-plain' }); continue; }
        try {
          const hash = createHash('sha256');
          let version: number | undefined;
          if (it.archive.endsWith('.json') && f.size <= WHOLE_JSON) {
            const data = await f.fh.readFile();
            hash.update(data);
            try { const v = (JSON.parse(data.toString('utf8')) as { version?: unknown }).version; if (typeof v === 'number') version = v; } catch { /* not JSON: kept as it is */ }
            await tar.buffer(it.archive, data, f.mtimeMs);
            files.push({ name: it.archive, size: data.length, sha256: hash.digest('hex'), ...(version !== undefined ? { version } : {}) });
            parts[it.part] += data.length;
          } else {
            const stream = createReadStream('', { fd: f.fh, autoClose: false, start: 0, end: Math.max(0, f.size - 1) });
            const hashed = (async function* () { for await (const c of stream) { hash.update(c as Buffer); yield c as Buffer; } })();
            await tar.file(it.archive, f.size, f.mtimeMs, f.size ? hashed : (async function* () {})());
            files.push({ name: it.archive, size: f.size, sha256: hash.digest('hex') });
            parts[it.part] += f.size;
          }
        } finally { await f.fh.close().catch(() => {}); }
        if (it.sqlite) await rm(source, { force: true });
        if (it.store) await rm(source, { force: true });
      }
      const manifest: Manifest = { format: ARCHIVE_FORMAT, battutaVersion: o.version, createdAt: now(), files, claude: plan.claude, excluded: plan.excluded, notIncluded: plan.notIncluded, ...(plan.apps.length ? { apps: plan.apps } : {}) };
      await tar.buffer('manifest.json', Buffer.from(JSON.stringify(manifest)));
      await tar.end();
      tarOut.end();
    })();
    // A failure on either side stops both: the writer is told through the stream it writes to.
    await Promise.all([filling.catch((e: unknown) => { tarOut.destroy(e as Error); throw e; }), flowing]);
    await syncFile(out);
    await out.close();
    await renameWithRetry(part, final);
    await syncDir(o.folder);
    ok = true;
    const size = (await stat(final)).size;
    return { file: final, size, parts, files: files.length, excluded: plan.excluded.length, notIncluded: plan.notIncluded };
  } finally {
    if (!ok) { await out.close().catch(() => {}); await rm(part, { force: true }).catch(() => {}); }
    await rm(scratch, { recursive: true, force: true }).catch(() => {});
  }
}

/** A copy's first bytes: what tells one of ours from any other file before it is deleted or listed. */
export async function readCopyHead(file: string, bytes: number): Promise<Buffer | null> {
  const f = await openPlain(file).catch(() => null);
  if (!f) return null;
  try {
    const b = Buffer.alloc(bytes);
    const { bytesRead } = await f.fh.read(b, 0, bytes, 0);
    return b.subarray(0, bytesRead);
  } finally { await f.fh.close().catch(() => {}); }
}

