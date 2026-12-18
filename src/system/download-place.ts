import { randomBytes } from 'node:crypto';
import { link, lstat, mkdir, open, readFile, rename, rm, stat } from 'node:fs/promises';

/**
 * Where a program Battuta downloads itself is kept (an assistant's executable, the Python it brings):
 * folders of Battuta's own user that nobody else can write, checked before each use, and one lock
 * between processes so that one downloads while the others wait (on a server each person has their
 * own Battuta process, and the program is one copy in the server's folder).
 */

/** Battuta's user, or null where the system has none to compare (Windows). */
export const uid = (): number | null => (typeof process.getuid === 'function' ? process.getuid() : null);

/** A release's name for this system (`darwin-arm64`, `linux-x64-musl`…), or null when no release has one for it. */
export function platformKey(platform: string, arch: string, musl: boolean): string | null {
  const os = platform === 'darwin' ? 'darwin' : platform === 'linux' ? 'linux' : platform === 'win32' ? 'windows' : null;
  if (!os || (arch !== 'x64' && arch !== 'arm64')) return null;
  return `${os}-${arch}${os === 'linux' && musl ? '-musl' : ''}`;
}

/** A Linux whose C library is musl (Alpine and other small images): Node says no glibc version. */
export function isMusl(): boolean {
  if (process.platform !== 'linux') return false;
  const header = (process.report?.getReport() as { header?: { glibcVersionRuntime?: string } } | undefined)?.header;
  return !header?.glibcVersionRuntime;
}

export type DownloadFailure = 'network' | 'damaged' | 'disk' | 'folder' | 'other';

/** Why a download or its check failed, from the error it threw, in the words Estado says. */
export function failureReason(e: unknown): DownloadFailure {
  const m = e instanceof Error ? e.message : String(e);
  if (m.startsWith('folder:')) return 'folder';
  if (/ENOSPC/.test(m)) return 'disk';
  if (/^(sha256|size|archive):/.test(m)) return 'damaged';
  if (/fetch failed|network|timeout|stalled|redirect|status \d|ECONN|ENOTFOUND|EAI_AGAIN|missing/.test(m)) return 'network';
  return 'other';
}

/**
 * The server's folder must be Battuta's user's own and nobody else's to write (it may be readable:
 * it holds more than this); each of `dirs`, in order, is made owner-only, or found so. Shared: others
 * may pass through and read, never write. Anything else stops it with a `folder:` error.
 */
export async function ownFolders(home: string, dirs: readonly string[], shared = false): Promise<void> {
  const me = uid();
  // The server's folder may be a link (a data folder moved to another disk): where it leads is checked.
  const st0 = await stat(home).catch(() => null);
  if (!st0 || !st0.isDirectory()) throw new Error(`folder: ${home} is not a folder`);
  if (me !== null && (st0.uid !== me || (st0.mode & 0o022) !== 0)) throw new Error(`folder: ${home} is not Battuta's user's own, or others can write it`);
  for (const d of dirs) {
    await mkdir(d, { mode: 0o700 }).catch((e: NodeJS.ErrnoException) => { if (e.code !== 'EEXIST') throw e; });
    const st = await lstat(d).catch(() => null);
    if (!st || st.isSymbolicLink() || !st.isDirectory()) throw new Error(`folder: ${d} is not a folder of its own`);
    const closed = shared ? (st.mode & 0o022) === 0 : (st.mode & 0o077) === 0;
    if (me !== null && (st.uid !== me || !closed)) throw new Error(`folder: ${d} is not Battuta's user's own, or others can reach it`);
  }
}

/** Tells a process that died from one at work: its start time by pid, and this boot. */
export interface LockIdentity { startOf(pid: number): Promise<string | null | undefined>; bootId(): Promise<string | undefined> }

export type ReleaseLock = () => Promise<void>;

/** Who holds it (`identity`, `pid`: tests give two) and how often one waiting looks again (default 500 ms). */
export interface LockOptions { identity?: LockIdentity | undefined; pid?: number | undefined; pollMs?: number | undefined }

/** A lock older than this is taken whatever it says: no download lasts that long (its own limit is 30 minutes). */
const LOCK_STALE_MS = 45 * 60_000;
/** A lock that cannot be read is being written for a moment at most: older than this, its writer failed. */
const LOCK_UNREAD_MS = 10_000;

/** The lock between processes: a file created in exclusive, with who holds it. */
export class DownloadLock {
  private readonly file: string;
  private readonly o: LockOptions;

  constructor(file: string, o: LockOptions) {
    this.file = file;
    this.o = o;
  }

  /**
   * Takes the lock, waiting while a live process holds it; a lock of a process that died (or too old
   * to be a download's) is taken over. Null when, while waiting, `done` turned true (another finished).
   */
  async acquire(done: () => Promise<boolean>, stopped: () => boolean): Promise<ReleaseLock | null> {
    for (;;) {
      if (stopped()) throw new Error('cancelled');
      const release = await this.tryLock();
      if (release) {
        // Under the lock, looked at again: another may have just finished.
        if (await done()) { await release(); return null; }
        return release;
      }
      if (await this.takeOverDead()) continue;
      await new Promise((r) => setTimeout(r, this.o.pollMs ?? 500));
      if (await done()) return null;
    }
  }

  /** For a sweep: the lock now, or null while a live process holds it (its half files stay). */
  async now(): Promise<ReleaseLock | null> {
    let release = await this.tryLock().catch(() => null);
    if (!release && await this.takeOverDead()) release = await this.tryLock().catch(() => null);
    return release;
  }

  /**
   * The lock, if nobody holds it: created in exclusive, with this process and a token of its own. Its
   * release removes it only while it is still this one's (never a lock another took over meanwhile).
   * A lock that could not be written whole goes at once (a full disk never leaves one behind).
   */
  async tryLock(): Promise<ReleaseLock | null> {
    const id = this.o.identity;
    const pid = this.o.pid ?? process.pid;
    const token = randomBytes(12).toString('hex');
    // Who this is, worked out before the lock exists (it may take a while): the lock is written at once.
    const body = JSON.stringify({ pid, start: (await id?.startOf(pid)) ?? null, boot: (await id?.bootId()) ?? null, at: Date.now(), token });
    let fh;
    try { fh = await open(this.file, 'wx', 0o600); } catch (e) { if ((e as NodeJS.ErrnoException).code === 'EEXIST') return null; throw e; }
    try {
      await fh.writeFile(body);
    } catch (e) {
      await fh.close().catch(() => {});
      await rm(this.file, { force: true });
      throw e;
    }
    await fh.close();
    return async () => {
      const now = await readFile(this.file, 'utf8').catch(() => '');
      if (now.includes(`"token":"${token}"`)) await rm(this.file, { force: true });
    };
  }

  /**
   * A dead holder's lock taken away, atomically: moved aside under a name of its own, then checked to
   * be the one judged dead. If a live one came meanwhile, it goes back (never over another).
   * True when the way is free again.
   */
  async takeOverDead(): Promise<boolean> {
    const judged = await this.lockDead();
    if (!judged) return false;
    const aside = `${this.file}.${randomBytes(6).toString('hex')}.stale`;
    try { await rename(this.file, aside); } catch { return true; }
    const moved = await readFile(aside, 'utf8').catch(() => null);
    if (moved === judged.text) { await rm(aside, { force: true }); return true; }
    // Not the one judged dead: back where it was, unless another one is there now. (Should a third
    // process create one in that instant, the live holder's lock is lost: two races in a row, accepted.)
    await link(aside, this.file).catch(() => {});
    await rm(aside, { force: true });
    return false;
  }

  /**
   * The lock as it is when its holder is gone (another boot, its process dead or another under its pid,
   * the lock too old, or one that cannot be read and is not being written any more); else null.
   */
  private async lockDead(): Promise<{ text: string } | null> {
    const st = await lstat(this.file).catch(() => null);
    if (!st) return null;
    const text = await readFile(this.file, 'utf8').catch(() => null);
    if (text === null) return null;
    const age = Date.now() - st.mtimeMs;
    if (age > LOCK_STALE_MS) return { text };
    let held: { pid?: unknown; start?: unknown; boot?: unknown };
    try { held = JSON.parse(text) as typeof held; } catch { return age > LOCK_UNREAD_MS ? { text } : null; }
    if (typeof held.pid !== 'number') return age > LOCK_UNREAD_MS ? { text } : null;
    const id = this.o.identity;
    if (!id) return null;
    const boot = await id.bootId();
    if (boot && typeof held.boot === 'string' && held.boot !== boot) return { text };
    const start = await id.startOf(held.pid);
    if (start === null) return { text };
    return start !== undefined && typeof held.start === 'string' && start !== held.start ? { text } : null;
  }
}
