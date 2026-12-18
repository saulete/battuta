import { link, lstat, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { hostname } from 'node:os';

const FILE = 'battuta.lock';
export interface LockInfo {
  pid: number; port: number; startedAt: number;
  /** This holder's own mark: release never removes another one's lock. */
  token?: string;
  /**
   * The machine that wrote it: its host name, a container's id. A lock from before has none.
   * Its pid and its listener mean nothing from another machine, so taking one of another machine is said.
   */
  host?: string;
  /** When the holder last showed it is alive. A lock from before this field has none. */
  heartbeatAt?: number;
}
/** A stale lock of another machine this start took: it may still be running there. */
export interface TookFrom { host: string; pid: number; startedAt: number }
/** Another machine's lock that still beats: a start waits for it. Its port is never opened; the local probe is only the token proof. */
export interface Elsewhere { host: string; pid: number; port: number; startedAt: number; heartbeatAt?: number }
/** `starting`: held by a live Battuta that does not answer yet; wait for it (waitForStart), never take it. */
export type LockResult = { ok: true; release: () => Promise<void>; setPort: (port: number) => Promise<void>; beat: () => Promise<void>; lost: Promise<void>; tookFrom?: TookFrom } | ({ ok: false; starting?: boolean; elsewhere?: Elsewhere } & LockInfo);

/**
 * How long a Battuta may take to answer after writing its lock. A first start after installing
 * takes 6–8 s; a busy computer, more. Past this, a lock that does not answer is stale, as before.
 */
export const STARTING_MS = 90_000;
/** How long one caller waits for a start, at most, on a clock the wall clock cannot move. */
export const WAIT_START_MS = 120_000;
/** How often the holder renews its lock. */
export const HEARTBEAT_EVERY_MS = 10_000;
/** A heartbeat older than this is no sign of life: its lock can be taken, as an old one was. */
export const HEARTBEAT_STALE_MS = 90_000;
/** How long a start waits for another machine's lock to stop beating, at most. */
export const WAIT_OTHER_HOST_MS = 100_000;

export interface LockClock {
  /** Whether the process is there (a pid of another user's answers EPERM: it is). */
  alive?: (pid: number) => boolean;
  now?: () => number;
  /** How a file is looked at (tests: a system whose files have no identity). */
  stat?: Look;
  /** This machine's name (tests: two containers). */
  host?: string;
}

export const pidAlive = (pid: number): boolean => {
  try { process.kill(pid, 0); return true; } catch (e) { return (e as NodeJS.ErrnoException).code === 'EPERM'; }
};

/**
 * A heartbeat written less than HEARTBEAT_STALE_MS ago. A time in the future counts as fresh: a
 * clock behind the writer's is no reason to take a live lock. No heartbeat (an older version) is not fresh.
 */
const heartbeatFresh = (info: LockInfo, now: number): boolean =>
  info.heartbeatAt !== undefined && info.heartbeatAt > 0 && now - info.heartbeatAt < HEARTBEAT_STALE_MS;

/**
 * A lock written less than STARTING_MS ago by a live process. Only a non-negative age counts: a
 * lock from the future (the clock was set back, or another machine wrote it) is stale, never young
 * forever.
 */
export function isStarting(info: LockInfo, now: number, alive: (pid: number) => boolean = pidAlive): boolean {
  const age = now - info.startedAt;
  return info.startedAt > 0 && age >= 0 && age < STARTING_MS && info.pid > 0 && alive(info.pid);
}

export async function readLock(home: string): Promise<LockInfo | null> {
  try {
    return parseLock(await readFile(join(home, FILE), 'utf8'));
  } catch {
    return null;
  }
}

/**
 * The owner's own read: only a missing lock is a loss. A busy, protected or damaged file is read
 * again next beat; taking it for a loss would stop Battuta for an antivirus or a network volume.
 */
type OwnRead = { info: LockInfo } | { gone: true } | { error: unknown };
async function readOwnLock(home: string): Promise<OwnRead> {
  try {
    const info = parseLock(await readFile(join(home, FILE), 'utf8'));
    return info ? { info } : { error: new Error('unreadable lock') };
  } catch (e) {
    const code = (e as NodeJS.ErrnoException | null)?.code;
    return code === 'ENOENT' || code === 'ENOTDIR' ? { gone: true } : { error: e };
  }
}

function parseLock(text: string): LockInfo | null {
  try {
    const v = JSON.parse(text);
    return typeof v?.pid === 'number' && typeof v?.port === 'number'
      ? { pid: v.pid, port: v.port, startedAt: Number(v.startedAt) || 0, ...(typeof v?.token === 'string' ? { token: v.token } : {}), ...(typeof v?.host === 'string' && v.host ? { host: v.host.slice(0, 255) } : {}), ...(typeof v?.heartbeatAt === 'number' && v.heartbeatAt > 0 ? { heartbeatAt: v.heartbeatAt } : {}) }
      : null;
  } catch {
    return null;
  }
}

/** A lock file as it was: its text and its identity (`dev`/`ino`, which a rename keeps, and `mtimeMs`). */
interface Seen { text: string; dev: number; ino: number; mtimeMs: number; size: number }
type Look = (path: string) => Promise<{ dev: number; ino: number; mtimeMs: number; size: number }>;

async function lookAt(path: string, look: Look): Promise<Seen | null> {
  try {
    const before = await look(path);
    const text = await readFile(path, 'utf8');
    const after = await look(path);
    // Changed while it was read: not something to compare against.
    if (before.mtimeMs !== after.mtimeMs || before.size !== after.size || before.ino !== after.ino) return null;
    return { text, dev: after.dev, ino: after.ino, mtimeMs: after.mtimeMs, size: after.size };
  } catch {
    return null;
  }
}

/**
 * The same lock file: the same text and modification time, and the same identity where the system
 * gives one (an `ino` of 0, as on some Windows volumes, gives none).
 */
function sameLock(a: Seen, b: Seen): boolean {
  if (a.text !== b.text || a.mtimeMs !== b.mtimeMs || a.size !== b.size) return false;
  return !a.ino || !b.ino || (a.ino === b.ino && a.dev === b.dev);
}

/** A lock moved aside while it is taken over: `.battuta.lock.stale-<random>`. */
const ASIDE = `.${FILE}.stale-`;
/** How old a lock kept aside must be before a start clears it. */
export const ASIDE_KEEP_MS = 24 * 60 * 60_000;

/** Another machine's lock, for the start that waits for it. */
const elsewhereOf = (info: LockInfo): Elsewhere => ({
  host: info.host!,
  pid: info.pid,
  port: info.port,
  startedAt: info.startedAt,
  ...(info.heartbeatAt !== undefined ? { heartbeatAt: info.heartbeatAt } : {}),
});

/**
 * Locks kept aside (one that could not go back to its place) older than a day, whose process is
 * gone: removed when a start takes the lock. One of a live process, or one that cannot be read, stays.
 */
async function sweepAside(home: string, alive: (pid: number) => boolean, now: () => number): Promise<void> {
  const names = await readdir(home).catch(() => [] as string[]);
  for (const n of names.filter((x) => x.startsWith(ASIDE))) {
    const path = join(home, n);
    const st = await lstat(path).catch(() => null);
    if (!st || !st.isFile() || now() - st.mtimeMs < ASIDE_KEEP_MS) continue;
    const info = parseLock(await readFile(path, 'utf8').catch(() => ''));
    if (!info || (info.pid > 0 && alive(info.pid))) continue;
    await rm(path, { force: true });
  }
}

/**
 * Single instance. The lock is created atomically (temporary file + link, which fails if it exists).
 * `isHeld` decides whether an existing lock still belongs to a running Battuta: the caller checks the
 * listener's identity proof, because a pid alone can be reused after a crash.
 */
export async function acquireLock(home: string, port: number, isHeld: (info: LockInfo) => Promise<boolean>, clock: LockClock = {}, seenHeartbeat?: number): Promise<LockResult> {
  const file = join(home, FILE);
  const token = randomBytes(16).toString('hex');
  const look: Look = clock.stat ?? ((p) => stat(p));
  const host = clock.host ?? hostname();
  const now = (): number => (clock.now ?? Date.now)();
  const mine: LockInfo = { pid: process.pid, port, startedAt: now(), token, host, heartbeatAt: now() };
  // The last stale lock of another machine moved aside on the way here: said by the caller.
  let tookFrom: TookFrom | undefined;
  let released = false;
  let timer: ReturnType<typeof setInterval> | null = null;
  let writing: Promise<void> = Promise.resolve();
  let lostNow = false;
  let resolveLost!: () => void;
  const lost = new Promise<void>((resolve) => { resolveLost = resolve; });
  const lose = (): void => {
    if (lostNow || released) return;
    lostNow = true;
    if (timer) clearInterval(timer);
    resolveLost();
  };
  let readErrors = 0;
  const ownLock = async (): Promise<OwnRead> => {
    const r = await readOwnLock(home);
    if ('error' in r) {
      readErrors++;
      if (readErrors === 2 || readErrors % 10 === 0) console.error('battuta.lock: could not be read; trying again:', r.error instanceof Error ? r.error.message : String(r.error));
    } else readErrors = 0;
    return r;
  };
  /**
   * The holder's sign of life. One write at a time, and only over its own lock: a start that took
   * this lock meanwhile is never written over, and a release that happened meanwhile is not undone.
   * A lock that is gone or has another token means this process no longer owns the data: `lost` says so.
   */
  const beat = (): Promise<void> => {
    writing = writing.then(async () => {
      if (released) return;
      const read = await ownLock();
      if ('error' in read) return;
      if ('gone' in read) { lose(); return; }
      if (read.info.token !== token) { lose(); return; }
      mine.heartbeatAt = now();
      const t2 = join(home, `.${FILE}.${randomBytes(6).toString('hex')}`);
      try { await writeFile(t2, JSON.stringify(mine), { mode: 0o600 }); } catch { await rm(t2, { force: true }).catch(() => {}); return; }
      if (released) { await rm(t2, { force: true }); return; }
      try { await rename(t2, file); } catch (e) { await rm(t2, { force: true }).catch(() => {}); throw e; }
      if (released) {
        const again = await readLock(home);
        if (again?.token === token) await rm(file, { force: true });
      }
    }).catch(() => {});
    return writing;
  };
  for (let attempt = 0; attempt < 3; attempt++) {
    const tmp = join(home, `.${FILE}.${randomBytes(6).toString('hex')}`);
    await writeFile(tmp, JSON.stringify(mine), { mode: 0o600 });
    try {
      await link(tmp, file);
      await rm(tmp, { force: true });
      await sweepAside(home, clock.alive ?? pidAlive, now);
      timer = setInterval(() => void beat(), HEARTBEAT_EVERY_MS);
      timer.unref?.();
      return {
        ok: true,
        ...(tookFrom ? { tookFrom } : {}),
        beat,
        lost,
        release: async () => {
          released = true;
          if (timer) clearInterval(timer);
          await writing;
          // Only its own: another start may have taken the lock with the same pid reused.
          const held = await readLock(home);
          if (held?.pid === process.pid && (held.token === undefined || held.token === token)) await rm(file, { force: true });
        },
        setPort: async (p) => {
          mine.port = p;
          mine.heartbeatAt = now();
          await (writing = writing.then(async () => {
            if (released) return;
            // Only over its own lock, as release: one another start took is never written over.
            const read = await ownLock();
            if ('error' in read) return;
            if ('gone' in read) { lose(); return; }
            if (read.info.token !== token) { lose(); return; }
            const t2 = join(home, `.${FILE}.${randomBytes(6).toString('hex')}`);
            try { await writeFile(t2, JSON.stringify(mine), { mode: 0o600 }); } catch { await rm(t2, { force: true }).catch(() => {}); return; }
            if (released) { await rm(t2, { force: true }); return; }
            try { await rename(t2, file); } catch (e) { await rm(t2, { force: true }).catch(() => {}); throw e; }
          }).catch(() => {}));
        },
      };
    } catch (e) {
      await rm(tmp, { force: true });
      if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
    }
    // What is read is remembered as it was (its text and the file's identity): only that is moved aside.
    const seen = await lookAt(file, look);
    const held = seen ? parseLock(seen.text) : null;
    if (!seen) continue;
    if (!held) {
      // Unreadable: maybe being written right now. Only a lock older than a few seconds is junk.
      const age = now() - seen.mtimeMs;
      if (age < 5000) return { ok: false, pid: 0, port, startedAt: 0 };
    } else if (await isHeld(held)) {
      return { ok: false, ...held };
    } else {
      const at = now();
      const sameHost = !held.host || held.host === host;
      const fresh = heartbeatFresh(held, at);
      const alive = clock.alive ?? pidAlive;
      // A container is pid 1 on every start: a lock with our own pid and host is the one a previous
      // start left, never a live holder that could be us.
      const ownPid = sameHost && held.pid === process.pid;
      // A heartbeat from another machine is not taken on a single look: the wait reads it again
      // after a beat's time and only takes it when it did not change. A direct caller that already
      // saw the same value may pass it as `seenHeartbeat`.
      if (!sameHost && held.heartbeatAt !== undefined && (seenHeartbeat === undefined || held.heartbeatAt !== seenHeartbeat)) {
        return { ok: false, elsewhere: elsewhereOf(held), ...held };
      }
      // A recent beat is life, even when the listener does not answer (it may be starting or busy).
      // A dead pid on this machine is not: its beat is the last one it could write.
      if (fresh && !ownPid && sameHost && held.pid !== process.pid && isStarting(held, at, alive)) {
        // Not answering yet, but starting: a second launch, or the autostart job, waits for it.
        return { ok: false, starting: true, ...held };
      }
      if (fresh && !ownPid && (sameHost ? held.pid <= 0 || alive(held.pid) : true)) {
        if (!sameHost) return { ok: false, elsewhere: elsewhereOf(held), ...held };
        return { ok: false, ...held };
      }
      if (!sameHost) {
        // A lock from a version before heartbeats: give it the same starting grace as a local one.
        // With a heartbeat that went stale, it is stale now.
        const legacy = held.heartbeatAt === undefined;
        const age = at - held.startedAt;
        if (legacy && held.startedAt > 0 && age >= 0 && age < STARTING_MS) return { ok: false, elsewhere: elsewhereOf(held), ...held };
      } else if (held.pid !== process.pid && isStarting(held, at, alive)) {
        // Not answering yet, but starting: a second launch, or the autostart job, waits for it.
        return { ok: false, starting: true, ...held };
      }
    }
    // Stale: move it aside under a unique name (only one taker wins the rename), then retry. If what
    // was moved is not the lock read (another start took the lock meanwhile), it goes back to its
    // place; when it cannot (a third one is there already), it stays aside, never removed blindly.
    // Looked at again right before: the holder check took up to seconds, the rename takes microseconds.
    const still = await lookAt(file, look);
    if (!still || !sameLock(seen, still)) continue;
    const aside = join(home, `${ASIDE}${randomBytes(6).toString('hex')}`);
    if (!await rename(file, aside).then(() => true, () => false)) continue;
    const moved = await lookAt(aside, look);
    if (moved && sameLock(seen, moved)) {
      await rm(aside, { force: true });
      // Another machine's: its pid and listener could not be checked from here.
      tookFrom = held?.host && held.host !== host ? { host: held.host, pid: held.pid, startedAt: held.startedAt } : undefined;
    }
    else if (await link(aside, file).then(() => true, () => false)) await rm(aside, { force: true });
    else console.error(`battuta.lock: a lock moved aside by mistake could not go back (another start holds the place); kept as ${aside}`);
  }
  throw new Error('could not take the lock');
}

/**
 * A start that finds another machine's live lock waits for it a while, looking again: a container
 * being replaced keeps its old lock until its heartbeat stops, and the new one should take it then
 * instead of failing for a beat it can no longer see. The other machine's port is never opened: the
 * identity proof still asks `127.0.0.1:<port>`, which from another container is not theirs.
 * Past the cap, the lock is still theirs: the caller says so and stops.
 */
export async function acquireLockWaiting(
  home: string,
  port: number,
  isHeld: (info: LockInfo) => Promise<boolean>,
  o: LockClock & { capMs?: number; pollMs?: number; clock?: () => number; sleep?: (ms: number) => Promise<void>; onWait?: (other: Elsewhere) => void } = {},
): Promise<LockResult> {
  let r = await acquireLock(home, port, isHeld, o);
  if (r.ok || !r.elsewhere) return r;
  o.onWait?.(r.elsewhere);
  let seen = r.elsewhere.heartbeatAt;
  let first = true;
  const clock = o.clock ?? (() => performance.now());
  const sleep = o.sleep ?? ((ms: number) => new Promise<void>((res) => setTimeout(res, ms)));
  const pollMs = o.pollMs ?? 5_000;
  const end = clock() + (o.capMs ?? WAIT_OTHER_HOST_MS);
  while (clock() < end) {
    // A lock that already looked stale is read once more after a full beat: a clock behind its
    // writer can make a live one look old, and only a value that does not change can be taken.
    await sleep(first && seen !== undefined ? HEARTBEAT_EVERY_MS + pollMs : pollMs);
    first = false;
    // A beat that changes between two looks is alive, even when its timestamp looks old from here.
    const peek = await readLock(home);
    if (peek?.heartbeatAt !== undefined && peek.heartbeatAt !== seen) { seen = peek.heartbeatAt; continue; }
    r = await acquireLock(home, port, isHeld, o, seen);
    if (r.ok || !r.elsewhere) return r;
    seen = r.elsewhere.heartbeatAt;
  }
  return r;
}

/**
 * Waits for a Battuta that is starting: the lock is read again every round (its port may change
 * once it listens). The answering holder; `gone` when the holder died, the lock went or it is no
 * longer starting (the caller tries to take the lock again); `timeout` past `capMs`, counted on
 * a monotonic clock so a wall clock set back cannot keep it waiting.
 */
export async function waitForStart(home: string, isHeld: (info: LockInfo) => Promise<boolean>, o: LockClock & { capMs?: number; pollMs?: number; clock?: () => number; sleep?: (ms: number) => Promise<void> } = {}): Promise<LockInfo | 'gone' | 'timeout'> {
  const clock = o.clock ?? (() => performance.now());
  const sleep = o.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const pollMs = o.pollMs ?? 500;
  const end = clock() + (o.capMs ?? WAIT_START_MS);
  for (;;) {
    const held = await readLock(home);
    if (!held) return 'gone';
    if (await isHeld(held)) return held;
    if (!isStarting(held, (o.now ?? Date.now)(), o.alive)) return 'gone';
    if (clock() >= end) return 'timeout';
    await sleep(pollMs);
  }
}
