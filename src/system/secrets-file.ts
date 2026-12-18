import { createCipheriv, createDecipheriv, createHmac, hkdfSync, randomBytes } from 'node:crypto';
import { chmod, link, mkdir, open, readdir, readFile, rename, stat, unlink, type FileHandle } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { hostname } from 'node:os';
import { existsSync, readlinkSync } from 'node:fs';
import { writeJsonAtomic } from './store.ts';

/**
 * Battuta's own encrypted store, for where there is no system one: a container, a Linux
 * without Secret Service, or `BATTUTA_SECRETS=file`. One file per person, in their data folder, 0600;
 * each entry encrypted apart with AES-256-GCM under a key derived from the master key and the
 * person, its name bound as associated data. The master key is `BATTUTA_SECRETS_KEY` (32 bytes in
 * base64) or, without it, one generated once in the server's folder (0600).
 *
 * Rotation: an entry says which master key sealed it (`kid`). The previous key, in
 * `BATTUTA_SECRETS_KEY_OLD`, or the generated one while a variable takes over, still opens it, and it
 * is sealed again with the current one at start (`reseal`) and when read. With one person, the
 * generated key is removed once nothing needs it.
 *
 * Every change runs under a lock: a queue in this process and a lock file between processes. Nothing
 * here ever logs or throws a value: errors are codes, and an entry that does not open reads as
 * missing and is left as it was.
 */
export const SECRETS_FILE = 'secrets.enc.json';
export const MASTER_KEY_FILE = 'secrets.key';
export const MASTER_KEY_VAR = 'BATTUTA_SECRETS_KEY';
export const OLD_KEY_VAR = 'BATTUTA_SECRETS_KEY_OLD';

const INFO = 'battuta secrets v1';
const BASE64_32 = /^[A-Za-z0-9+/]{43}=$/;
/** The generated key's line: 44 characters of base64 and a newline. */
const KEY_LINE = 45;
/** A key file younger than this may still be being written (on a volume without hard links). */
const FRESH_MS = 2000;
/** A lock older than this is from a process that is gone or stuck: changes take milliseconds. */
const LOCK_STALE_MS = 30_000;
const LOCK_WAIT_MS = 10_000;

/** 32 bytes in standard base64 (`openssl rand -base64 32`), or null. */
export function parseMasterKey(text: string): Buffer | null {
  const s = text.trim();
  if (!BASE64_32.test(s)) return null;
  // Its own memory, not a slice of Node's shared pool, so it can be wiped after use.
  const b = Buffer.alloc(32);
  return b.write(s, 'base64') === 32 ? b : null;
}

/** `bad-master-key`: the variable is malformed; `bad-key-file`: the generated key's file is unreadable or not a key. */
export type MasterKey = { ok: true; key: Buffer } | { ok: false; reason: 'bad-master-key' | 'bad-key-file' };

/** How the generated key is put in place; a test replaces `link`, which some volumes refuse. */
/** The calls a test may stand in for: the hard link, and the open of a file written beside its place. */
export interface KeyFs { link: (from: string, to: string) => Promise<void>; open?: (path: string, flags: string, mode: number) => Promise<FileHandle> }
const realFs: KeyFs = { link };
/** Codes of a filesystem without hard links: the key is then created in place, exclusively. */
const NO_LINKS = new Set(['EPERM', 'EXDEV', 'ENOSYS', 'ENOTSUP', 'EOPNOTSUPP', 'EMLINK', 'EACCES']);

const given = (env: Record<string, string | undefined>, name: string): string | null => {
  const v = env[name];
  return v !== undefined && v.trim() !== '' ? v : null;
};

/**
 * The master key: the variable when given (a malformed one never falls back to a generated key,
 * which would protect less), else the server's generated key.
 */
export async function masterKey(serverHome: string, env: Record<string, string | undefined>, create: boolean, fs: KeyFs = realFs): Promise<MasterKey | null> {
  const v = given(env, MASTER_KEY_VAR);
  if (v !== null) {
    const key = parseMasterKey(v);
    return key ? { ok: true, key } : { ok: false, reason: 'bad-master-key' };
  }
  return generatedKey(serverHome, create, fs);
}

/**
 * The generated key, made once when `create`. Several processes of a server may start at once: the
 * file is written aside, synced, and linked into place, so exactly one wins. On a volume without hard
 * links it is created in place with an exclusive open (still exactly one winner), and a process that
 * reads it while the winner is still writing waits for the whole line; an old short file does not wait.
 */
export async function generatedKey(serverHome: string, create: boolean, fs: KeyFs = realFs): Promise<MasterKey | null> {
  const file = join(serverHome, MASTER_KEY_FILE);
  const read = async (): Promise<MasterKey | null> => {
    for (let tries = 0; ; tries++) {
      let text: string;
      try {
        text = await readFile(file, 'utf8');
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code === 'ENOENT') return null;
        return { ok: false, reason: 'bad-key-file' };
      }
      const key = parseMasterKey(text);
      if (key) return { ok: true, key };
      if (text.length < KEY_LINE && /^[A-Za-z0-9+/=]*$/.test(text) && tries < 40) {
        const age = await stat(file).then((s) => Date.now() - s.mtimeMs, () => Infinity);
        if (age < FRESH_MS) {
          await new Promise((r) => setTimeout(r, 25));
          continue;
        }
      }
      return { ok: false, reason: 'bad-key-file' };
    }
  };
  // A key put aside to be removed and stranded by a cut before it was removed or put back: restored.
  if (!existsSync(file)) {
    const stranded = (await readdir(serverHome).catch(() => [] as string[])).filter((f) => f.startsWith(`.${MASTER_KEY_FILE}.`) && f.endsWith('.removing')).sort();
    for (const f of stranded) if (await putBack(join(serverHome, f), file)) break;
  }
  const found = await read();
  if (found || !create) return found;
  await mkdir(serverHome, { recursive: true });
  const line = `${randomBytes(32).toString('base64')}\n`;
  const tmp = join(serverHome, `.${MASTER_KEY_FILE}.${randomBytes(6).toString('hex')}.tmp`);
  // Removed however it ends, also when it could not be written (ENOSPC, EIO).
  try {
    // On disk before it is linked: a power cut must not leave an empty key beside a saved file.
    const h = await (fs.open ?? open)(tmp, 'wx', 0o600);
    try {
      await h.writeFile(line);
      await h.sync();
    } finally {
      await h.close();
    }
    await chmod(tmp, 0o600);
    try {
      await fs.link(tmp, file);
    } catch (e) {
      const code = (e as NodeJS.ErrnoException).code ?? '';
      if (NO_LINKS.has(code)) await createInPlace(file, line);
      else if (code !== 'EEXIST') throw e;
    }
  } finally {
    await unlink(tmp).catch(() => {});
  }
  await syncFolder(serverHome);
  return read();
}

/**
 * A file put aside goes back to its place, unless something is there already: linked where links
 * work, renamed where they do not. It is never removed unless its place has it; true when it is back.
 */
async function putBack(aside: string, target: string): Promise<boolean> {
  try {
    await link(aside, target);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'EEXIST') return false;
    if (existsSync(target)) return false;
    try { await rename(aside, target); return true; } catch { return false; }
  }
  await unlink(aside).catch(() => {});
  return true;
}

/** A folder's entries on disk too (not on Windows, where a folder cannot be opened). */
async function syncFolder(dir: string): Promise<void> {
  if (process.platform === 'win32') return;
  const h = await open(dir, 'r').catch(() => null);
  if (!h) return;
  try { await h.sync(); } catch { /* some filesystems refuse it */ } finally { await h.close(); }
}

/** The key created where it goes, exclusively: only one process makes it; the others find it. */
async function createInPlace(file: string, line: string): Promise<void> {
  let h: FileHandle;
  try {
    h = await open(file, 'wx', 0o600);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'EEXIST') return;
    throw e;
  }
  try {
    await h.writeFile(line);
    await h.sync();
  } finally {
    await h.close();
  }
}

interface Entry { kid: string; iv: string; tag: string; data: string }
interface Stored { v: 1; salt: string; entries: Record<string, Entry> }
type Loaded = { state: 'ok'; data: Stored } | { state: 'missing' } | { state: 'broken' };

const B64 = /^[A-Za-z0-9+/]*={0,2}$/;
const isEntry = (e: unknown): e is Entry => {
  if (!e || typeof e !== 'object') return false;
  const x = e as Record<string, unknown>;
  return ['kid', 'iv', 'tag', 'data'].every((k) => typeof x[k] === 'string' && (k === 'kid' || B64.test(x[k] as string)));
};

async function load(file: string): Promise<Loaded> {
  let text: string;
  try {
    text = await readFile(file, 'utf8');
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return { state: 'missing' };
    throw e;
  }
  try {
    const d = JSON.parse(text) as Partial<Stored>;
    const ok = d && d.v === 1 && typeof d.salt === 'string' && B64.test(d.salt) && Buffer.from(d.salt, 'base64').length >= 16
      && d.entries && typeof d.entries === 'object' && !Array.isArray(d.entries) && Object.values(d.entries).every(isEntry);
    return ok ? { state: 'ok', data: d as Stored } : { state: 'broken' };
  } catch {
    return { state: 'broken' };
  }
}

/** Short, one-way fingerprint of the master key: which key sealed an entry, without trying. */
const kidOf = (master: Buffer) => createHmac('sha256', master).update(`${INFO} kid`).digest('hex').slice(0, 16);
const keyFor = (master: Buffer, salt: string, owner: string) => Buffer.from(hkdfSync('sha256', master, Buffer.from(salt, 'base64'), `${INFO}\0${owner}`, 32));
const aad = (name: string) => Buffer.from(`${INFO}\0${name}`);

function seal(key: Buffer, kid: string, name: string, value: string): Entry {
  const iv = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', key, iv, { authTagLength: 16 });
  c.setAAD(aad(name));
  const data = Buffer.concat([c.update(value, 'utf8'), c.final()]);
  return { kid, iv: iv.toString('base64'), tag: c.getAuthTag().toString('base64'), data: data.toString('base64') };
}

function unseal(key: Buffer, name: string, e: Entry): string | null {
  try {
    const tag = Buffer.from(e.tag, 'base64');
    const iv = Buffer.from(e.iv, 'base64');
    if (tag.length !== 16 || iv.length !== 12) return null;
    const d = createDecipheriv('aes-256-gcm', key, iv, { authTagLength: 16 });
    d.setAAD(aad(name));
    d.setAuthTag(tag);
    return Buffer.concat([d.update(Buffer.from(e.data, 'base64')), d.final()]).toString('utf8');
  } catch {
    return null;
  }
}

/** One change at a time per file in this process: a save never drops another. */
const queues = new Map<string, Promise<unknown>>();
let badOldSaid = false;
function queued<T>(file: string, fn: () => Promise<T>): Promise<T> {
  const next = (queues.get(file) ?? Promise.resolve()).catch(() => {}).then(fn);
  queues.set(file, next);
  next.finally(() => { if (queues.get(file) === next) queues.delete(file); }).catch(() => {});
  return next;
}

/** Whether a process is the one that took a lock: same pid and same start; null when it is gone. */
export type StartOf = (pid: number) => Promise<string | null | undefined>;

export interface FileStoreOptions {
  /** The server's folder: the generated master key. */
  serverHome: string;
  /** The person's data folder: their file. */
  dataHome: string;
  /** Who the file is for (the principal's id): another person's copy opens nothing. */
  owner: string;
  env: Record<string, string | undefined>;
  /** Only for tests: a filesystem without hard links. */
  fs?: KeyFs;
  /** How long a change waits for another process's lock before it fails. */
  lockWaitMs?: number;
  /** A process's start (process-identity.ts); without it, only the pid and the lock's age count. */
  startOf?: StartOf;
  /**
   * This Battuta is the only person of its server (no extension): only then may the generated key be
   * removed once a variable took over. Never inferred from folders: a tenancy may give one person the
   * server's folder while others still need the key.
   */
  onePerson?: boolean;
  /** Only for tests: runs right before the generated key is put aside to be removed. */
  beforeRemoveKey?: () => void | Promise<void>;
  /** Only for tests: this process's namespace (another container on the same volume has another). */
  namespace?: string;
}

/**
 * Which pids this process can see: the host and, on Linux, its pid namespace. Two containers on one
 * volume (an overlapping redeploy) have different ones, and a pid of the other means nothing here.
 */
function ownNamespace(): string {
  let ns = '';
  try { ns = readlinkSync('/proc/self/ns/pid'); } catch { /* not Linux */ }
  return `${hostname()}|${ns}`;
}

/** A master key's fingerprint and the key it gives for one file's salt; the master key itself is wiped. */
interface Slot { kid: string; key: Buffer }
interface Ring {
  current: Slot | null;
  /** Why there is no current key, when it is not just «none made yet». */
  reason?: 'bad-master-key' | 'bad-key-file';
  /** Keys that still open old entries: `_OLD`, and the generated one while a variable takes over. */
  old: Slot[];
  generatedKid: string | null;
}

export interface ResealResult { resealed: number; unreadable: number }
/** What Estado shows: entries waiting for the current key, entries no key here opens. */
export interface SecretsFileState { old: number; unreadable: number; total: number }

export class SecretsFile {
  private readonly o: FileStoreOptions;
  private readonly file: string;
  private readonly lockFile: string;
  /** Which pids this process sees (ownNamespace). */
  private readonly ns: string;
  /** Keys derived in this process, by fingerprint and salt. */
  private readonly derived = new Map<string, Buffer>();
  constructor(o: FileStoreOptions) {
    this.o = o;
    this.file = join(o.dataHome, SECRETS_FILE);
    this.lockFile = `${this.file}.lock`;
    this.ns = o.namespace ?? ownNamespace();
  }

  /** The keys for this salt; every master key read is wiped once its key is derived. */
  private async ring(salt: string, create: boolean): Promise<Ring> {
    const derive = (master: Buffer): Slot => {
      try {
        const kid = kidOf(master);
        const id = `${kid}:${salt}`;
        let key = this.derived.get(id);
        if (!key) { key = keyFor(master, salt, this.o.owner); this.derived.set(id, key); }
        return { kid, key };
      } finally {
        master.fill(0);
      }
    };
    const ring: Ring = { current: null, old: [], generatedKid: null };
    const variable = given(this.o.env, MASTER_KEY_VAR) !== null;
    const cur = await masterKey(this.o.serverHome, this.o.env, create && !variable, this.o.fs);
    if (cur?.ok) ring.current = derive(cur.key);
    else if (cur) ring.reason = cur.reason;
    const oldText = given(this.o.env, OLD_KEY_VAR);
    const old = oldText === null ? null : parseMasterKey(oldText);
    if (old) ring.old.push(derive(old));
    else if (oldText !== null && !badOldSaid) {
      badOldSaid = true;
      console.warn(`secrets: ${OLD_KEY_VAR} is not 32 bytes in base64; it is ignored`);
    }
    if (variable) {
      const g = await generatedKey(this.o.serverHome, false, this.o.fs);
      if (g?.ok) { const slot = derive(g.key); ring.generatedKid = slot.kid; ring.old.push(slot); }
    }
    ring.old = ring.old.filter((s, i, all) => s.kid !== ring.current?.kid && all.findIndex((x) => x.kid === s.kid) === i);
    return ring;
  }

  async get(name: string): Promise<string | null> {
    const l = await load(this.file);
    if (l.state !== 'ok') return null;
    const e = l.data.entries[name];
    if (!e) return null;
    const ring = await this.ring(l.data.salt, false);
    if (ring.current && e.kid === ring.current.kid) return unseal(ring.current.key, name, e);
    const old = ring.old.find((s) => s.kid === e.kid);
    if (!old) return null;
    const value = unseal(old.key, name, e);
    // Opened with a previous key: sealed again with the current one now. A failure leaves the old
    // entry as it was, still readable with the previous key.
    if (value !== null) await this.locked(() => this.moveEntries([name])).catch(() => {});
    return value;
  }

  /** false when the master key is unusable. */
  async set(name: string, value: string): Promise<boolean> {
    return this.locked(async () => {
      // A malformed variable or key file refuses before anything is touched, even a broken file.
      const usable = await masterKey(this.o.serverHome, this.o.env, false, this.o.fs);
      if (usable && !usable.ok) return false;
      usable?.key.fill(0);
      const data = await this.current();
      const ring = await this.ring(data.salt, true);
      if (!ring.current) return false;
      data.entries[name] = seal(ring.current.key, ring.current.kid, name, value);
      await this.write(data);
      return true;
    });
  }

  async delete(name: string): Promise<void> {
    await this.locked(async () => {
      const l = await load(this.file);
      if (l.state !== 'ok' || !(name in l.data.entries)) return;
      delete l.data.entries[name];
      await this.write(l.data);
    });
  }

  /**
   * At start: every entry of this person sealed with a previous key passes to the current one. With
   * one person, the generated key is removed once a variable has taken over and no entry needs it: under
   * the lock, never in the start that moved entries (a process of the previous deploy may still write
   * its copy), and checked on the file read right before and right after it is put aside.
   */
  async reseal(): Promise<ResealResult> {
    return this.locked(async () => {
      const r = await this.moveEntries(null);
      if (!r.resealed) await this.removeGeneratedKey();
      return r;
    });
  }

  /** Entries waiting for the current key, and those no key here opens; nothing is written. */
  async state(): Promise<SecretsFileState> {
    const l = await load(this.file).catch(() => ({ state: 'broken' as const }));
    if (l.state !== 'ok') return { old: 0, unreadable: 0, total: 0 };
    const ring = await this.ring(l.data.salt, false);
    let old = 0;
    let unreadable = 0;
    for (const e of Object.values(l.data.entries)) {
      if (ring.current && e.kid === ring.current.kid) continue;
      if (ring.old.some((s) => s.kid === e.kid)) old++;
      else unreadable++;
    }
    return { old, unreadable, total: Object.keys(l.data.entries).length };
  }

  async check(): Promise<{ ok: boolean; reason?: string }> {
    const m = await masterKey(this.o.serverHome, this.o.env, false, this.o.fs);
    if (m?.ok) m.key.fill(0);
    return m && !m.ok ? { ok: false, reason: m.reason } : { ok: true };
  }

  /** Seals again with the current key the named entries (all with null) that a previous key opens. Under the lock. */
  private async moveEntries(names: string[] | null): Promise<ResealResult> {
    const l = await load(this.file);
    if (l.state !== 'ok') return { resealed: 0, unreadable: 0 };
    const pending = Object.entries(l.data.entries).filter(([n]) => !names || names.includes(n));
    const first = await this.ring(l.data.salt, false);
    // Only what a previous key opens moves; a current key is made only for that.
    const movable = pending.some(([, e]) => e.kid !== first.current?.kid && first.old.some((o) => o.kid === e.kid));
    if (!movable) return { resealed: 0, unreadable: pending.filter(([, e]) => e.kid !== first.current?.kid).length };
    // A current key is made only now that something has to move to it.
    const ring = first.current || first.reason ? first : await this.ring(l.data.salt, true);
    let resealed = 0;
    let unreadable = 0;
    for (const [name, e] of pending) {
      if (ring.current && e.kid === ring.current.kid) continue;
      const old = ring.old.find((s) => s.kid === e.kid);
      const value = old ? unseal(old.key, name, e) : null;
      if (value === null || !ring.current) { unreadable++; continue; }
      l.data.entries[name] = seal(ring.current.key, ring.current.kid, name, value);
      resealed++;
    }
    if (resealed) await this.write(l.data);
    return { resealed, unreadable };
  }

  private async removeGeneratedKey(): Promise<void> {
    if (!this.o.onePerson || given(this.o.env, MASTER_KEY_VAR) === null) return;
    let generated: string | null = null;
    const needed = async (): Promise<boolean | null> => {
      const l = await load(this.file);
      if (l.state === 'broken') return true;
      const ring = await this.ring(l.state === 'ok' ? l.data.salt : randomBytes(16).toString('base64'), false);
      if (!ring.current) return true;
      if (!ring.generatedKid) return null;
      generated = ring.generatedKid;
      return l.state === 'ok' && Object.values(l.data.entries).some((e) => e.kid === ring.generatedKid);
    };
    if ((await needed()) !== false) return;
    await this.stillHeld();
    await syncFolder(this.o.dataHome);
    await this.o.beforeRemoveKey?.();
    // Put aside first, then looked at once more: an entry sealed with it meanwhile brings it back.
    const key = join(this.o.serverHome, MASTER_KEY_FILE);
    const aside = join(this.o.serverHome, `.${MASTER_KEY_FILE}.${randomBytes(6).toString('hex')}.removing`);
    try { await rename(key, aside); } catch { return; }
    const after = await load(this.file).catch(() => ({ state: 'broken' as const }));
    const back = after.state === 'broken' || (after.state === 'ok' && Object.values(after.data.entries).some((e) => e.kid === generated));
    if (back) {
      await putBack(aside, key);
      return;
    }
    await unlink(aside).catch(() => {});
    await syncFolder(this.o.serverHome);
    console.log('secrets: the generated master key is no longer needed (BATTUTA_SECRETS_KEY took over); removed');
  }

  /** Written only while this process still holds the lock: one taken from it (paused too long) never writes. */
  private async write(data: Stored): Promise<void> {
    await this.stillHeld();
    await writeJsonAtomic(this.file, data, { mode: 0o600 });
  }

  private async stillHeld(): Promise<void> {
    const seen = await readFile(this.lockFile, 'utf8').catch(() => null);
    if (!this.holding || !seen || !seen.includes(`"token":"${this.holding}"`)) throw new Error('secrets: the lock of the secrets file was lost');
  }

  /** What is there to change; a file that cannot be read is set aside first, never lost. */
  private async current(): Promise<Stored> {
    const l = await load(this.file);
    if (l.state === 'ok') return l.data;
    if (l.state === 'broken') {
      const aside = join(this.o.dataHome, `secrets.enc.corrupt-${new Date().toISOString().replace(/[:.]/g, '-')}.json`);
      await rename(this.file, aside);
      await chmod(aside, 0o600).catch(() => {});
      console.warn(`secrets: ${SECRETS_FILE} could not be read; set aside as ${aside}, starting a new one`);
    }
    return { v: 1, salt: randomBytes(16).toString('base64'), entries: {} };
  }

  /** The queue of this process, then the lock file shared with the other processes of this person. */
  private holding: string | null = null;
  private locked<T>(fn: () => Promise<T>): Promise<T> {
    return queued(this.file, async () => {
      const token = await this.acquire();
      this.holding = token;
      try { return await fn(); } finally { this.holding = null; await this.release(token); }
    });
  }


  private async acquire(): Promise<string> {
    const token = randomBytes(8).toString('hex');
    const start = await this.o.startOf?.(process.pid).catch(() => undefined);
    const body = JSON.stringify({ pid: process.pid, ...(typeof start === 'string' ? { start } : {}), ns: this.ns, at: Date.now(), token });
    const deadline = Date.now() + (this.o.lockWaitMs ?? LOCK_WAIT_MS);
    await mkdir(this.o.dataHome, { recursive: true });
    await this.sweepLockTemps();
    for (let wait = 10; ; wait = Math.min(wait * 2, 200)) {
      try {
        await this.placeLock(body, token);
        return token;
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
      }
      const seen = await readFile(this.lockFile, 'utf8').catch(() => null);
      if (seen !== null && (await this.stale(seen)) && (await this.takeAway(seen))) continue;
      // Held, or stale but it could not be taken away (a folder it cannot change): wait, up to the end.
      if (Date.now() >= deadline) throw new Error('secrets: the lock of the secrets file is held');
      await new Promise((r) => setTimeout(r, wait));
    }
  }

  /**
   * The lock appears whole or not at all: written beside it first, then linked into its place (which
   * fails with EEXIST when it is taken). A process cut while taking it leaves at most that temporary
   * file, never an empty lock, which would hold everyone else until it is old (LOCK_STALE_MS). On a
   * volume without hard links, created in place as before.
   */
  private async placeLock(body: string, token: string): Promise<void> {
    // Taken already: no temporary file is made for it (each turn of the wait would leave one more).
    if (await stat(this.lockFile).then(() => true, () => false)) throw Object.assign(new Error('the lock is taken'), { code: 'EEXIST' });
    const tmp = `${this.lockFile}.${randomBytes(6).toString('hex')}.tmp`;
    const opener = this.o.fs?.open ?? open;
    // Removed however it ends, also when it could not be written (ENOSPC, EIO).
    try {
      const h = await opener(tmp, 'wx', 0o600);
      try { await h.writeFile(body); } finally { await h.close(); }
      try {
        await (this.o.fs?.link ?? link)(tmp, this.lockFile);
      } catch (e) {
        const code = (e as NodeJS.ErrnoException).code ?? '';
        if (code === 'EEXIST' && (await this.ours(token))) return;
        if (!NO_LINKS.has(code)) throw e;
        await this.placeInPlace(body, token);
      }
    } finally {
      await unlink(tmp).catch(() => {});
    }
  }

  /** Without hard links: created in place, exclusively; one that could not be written is taken back. */
  private async placeInPlace(body: string, token: string): Promise<void> {
    let h: FileHandle;
    try {
      h = await open(this.lockFile, 'wx', 0o600);
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'EEXIST' && (await this.ours(token))) return;
      throw e;
    }
    try {
      await h.writeFile(body);
    } catch (e) {
      await h.close().catch(() => {});
      await unlink(this.lockFile).catch(() => {});
      throw e;
    }
    await h.close();
  }

  /**
   * Whether the lock in place is this process's own: over NFS a link or an exclusive create that
   * reached the server can still answer EEXIST (its retry finds what it made), and then it is taken.
   */
  private async ours(token: string): Promise<boolean> {
    const seen = await readFile(this.lockFile, 'utf8').catch(() => null);
    return !!seen && seen.includes(`"token":"${token}"`);
  }

  /** The temporary files of a lock left by processes cut while taking it, once they are old (LOCK_STALE_MS). */
  private async sweepLockTemps(): Promise<void> {
    const prefix = `${basename(this.lockFile)}.`;
    const names = await readdir(this.o.dataHome).catch(() => [] as string[]);
    for (const n of names) {
      if (!n.startsWith(prefix) || !n.endsWith('.tmp')) continue;
      const p = join(this.o.dataHome, n);
      const age = await stat(p).then((st) => Date.now() - st.mtimeMs, () => 0);
      if (age > LOCK_STALE_MS) await unlink(p).catch(() => {});
    }
  }

  /**
   * A stale lock taken away only if it is still that one: it is renamed aside (one process wins the
   * rename), and a fresh lock that another process put there meanwhile is put back.
   */
  private async takeAway(seen: string): Promise<boolean> {
    const aside = `${this.lockFile}.${randomBytes(6).toString('hex')}.stale`;
    try { await rename(this.lockFile, aside); } catch { return false; }
    const moved = await readFile(aside, 'utf8').catch(() => null);
    if (moved !== seen) {
      await putBack(aside, this.lockFile);
      return false;
    }
    await unlink(aside).catch(() => {});
    return true;
  }

  private async stale(text: string): Promise<boolean> {
    let lock: { pid?: unknown; start?: unknown; at?: unknown; ns?: unknown };
    try { lock = JSON.parse(text) as typeof lock; } catch {
      // Half written by its taker, or garbage: stale only once it is old.
      const age = await stat(this.lockFile).then((s) => Date.now() - s.mtimeMs, () => 0);
      return age > LOCK_STALE_MS;
    }
    if (typeof lock.at !== 'number' || Date.now() - lock.at > LOCK_STALE_MS) return true;
    if (typeof lock.pid !== 'number' || !Number.isInteger(lock.pid) || lock.pid <= 0) return true;
    // Another container or machine on the same folder: its pid means nothing here, only its age counts.
    if (typeof lock.ns === 'string' && lock.ns !== this.ns) return false;
    const now = this.o.startOf ? await this.o.startOf(lock.pid).catch(() => undefined) : alive(lock.pid) ? undefined : null;
    if (now === null) return true;
    return typeof now === 'string' && typeof lock.start === 'string' && now !== lock.start;
  }

  private async release(token: string): Promise<void> {
    const seen = await readFile(this.lockFile, 'utf8').catch(() => null);
    if (seen && seen.includes(`"token":"${token}"`)) await unlink(this.lockFile).catch(() => {});
  }
}

/** Without a way to read a process's start: whether the pid exists at all. */
function alive(pid: number): boolean {
  try { process.kill(pid, 0); return true; } catch (e) { return (e as NodeJS.ErrnoException).code === 'EPERM'; }
}
