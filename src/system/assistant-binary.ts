import { createHash, randomBytes } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { chmod, lstat, readdir, rename, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { downloadTo, type Fetch } from './releases.ts';
import { extractOnlyMember, type ArchiveKind } from './single-member.ts';
import { DownloadLock, failureReason, ownFolders, uid, type DownloadFailure, type LockIdentity } from './download-place.ts';

/**
 * An assistant's own program, downloaded the first time it is used, never shipped in Battuta's
 * package and never taken from the PATH. From its pinned release (opencode-release.ts): the archive
 * checked by size and sha256 as it arrives, then its one executable taken out and checked by its own
 * size and sha256, and only then put in its place. Per installation, in the server's folder:
 *
 *   <home>/assistants/<id>/<version>/<executable>
 *
 * Every folder on that way is Battuta's user's own, not a link, and nobody else can write it; the
 * executable too. They are checked before each use, not only after the download: a folder that does
 * not pass is not used (and nothing is downloaded into it), an executable that changed is downloaded
 * again. That finds accidents and other users, not Battuta's own user, who runs the sessions anyway.
 * On Windows the folders are under the person's own profile and the owner and mode are not looked at.
 */
export interface BinaryAsset {
  /** The archive's name in the release. */
  file: string;
  size: number;
  sha256: string;
  /** The one entry the archive holds: the executable, by its exact name. */
  member: string;
  binarySize: number;
  binarySha256: string;
}

export interface BinaryRelease {
  id: string;
  version: string;
  /** Where the release's files are: an address on GitHub, the only host downloads may reach. */
  base: string;
  assets: Partial<Record<string, BinaryAsset>>;
}

export type BinaryState =
  | { state: 'absent' }
  /** `received` of `total` bytes once the archive is on its way (not while waiting for another's download). */
  | { state: 'downloading'; received?: number; total?: number }
  | { state: 'ready'; path: string; version: string }
  /** `folder`: its folder is not Battuta's own; `damaged`: what came is not the manifest's. */
  | { state: 'failed'; reason: DownloadFailure; at: number }
  | { state: 'unsupported' };

export interface AssistantBinaryOptions {
  /** The server's folder (BATTUTA_HOME), per installation. */
  home: string;
  release: BinaryRelease;
  /** This system's key (platformKey), or null: no program for it. */
  platform: string | null;
  fetch: Fetch;
  onChange?: (s: BinaryState) => void;
  /** A whole download may take this long (default 30 minutes: over 100 MB on a slow line). */
  totalMs?: number;
  /** Nothing received for this long: given up (default 60 s). */
  stallMs?: number;
  /** Battuta closing: a download under way stops. */
  signal?: AbortSignal;
  /**
   * Run by other users (an extension's launcher): its folders may be passed through
   * (0711) and its own folder and executable read and run by others (0755), never written by them.
   */
  shared?: boolean;
  /**
   * Who holds the download (a lock between processes): on a server each person has their
   * own Battuta process, and the program is one copy. Tells a process that died from one at work.
   */
  identity?: LockIdentity;
  /** This process's pid (tests give two). */
  pid?: number;
  /** How often one waiting for another's download looks again (default 500 ms). */
  pollMs?: number;
}

const PART = /^\.(dl|bin)-[A-Za-z0-9_-]+\.part$/;
const VERSION = /^\d+\.\d+\.\d+$/;

export class AssistantBinary {
  private readonly o: AssistantBinaryOptions;
  private state: BinaryState;
  private running: Promise<string> | null = null;
  /** The download under way, to stop it when the person turns the assistant off. */
  private abort: AbortController | null = null;
  /** The executable as it was last checked whole: its size, time and inode. */
  private checked: string | null = null;
  /** One download at a time between processes, in the assistant's folder. */
  private readonly downloadLock: DownloadLock;

  constructor(o: AssistantBinaryOptions) {
    this.o = o;
    this.downloadLock = new DownloadLock(join(this.base, '.download.lock'), { identity: o.identity, pid: o.pid, pollMs: o.pollMs });
    this.state = o.platform && o.release.assets[o.platform] ? { state: 'absent' } : { state: 'unsupported' };
  }

  status(): BinaryState { return this.state; }

  private set(s: BinaryState): void {
    this.state = s;
    this.o.onChange?.(s);
  }

  private get asset(): BinaryAsset | null { return this.o.platform ? this.o.release.assets[this.o.platform] ?? null : null; }
  private get base(): string { return join(this.o.home, 'assistants', this.o.release.id); }
  private get dir(): string { return join(this.base, this.o.release.version); }
  private get exe(): string { return join(this.dir, this.asset!.member); }

  /**
   * The executable, ready to run: checked (and downloaded first if it is not there or not whole).
   * Two at once share one download.
   */
  ensure(): Promise<string> {
    if (!this.asset) return Promise.reject(new Error(`${this.o.release.id}: unsupported on this system`));
    // A run stopped by the person is not shared: a new one starts once it has let go of everything.
    // Each run has its own stop from the moment it is asked for, so a stop reaches one not started yet.
    const prev = this.running;
    if (prev && !this.abort?.signal.aborted) return prev;
    // Said at once, before any wait: whoever asked sees it downloading (or ready, if it turns out whole).
    if (this.state.state !== 'ready') this.set({ state: 'downloading' });
    const stop = new AbortController();
    this.abort = stop;
    const run: Promise<string> = (prev ? prev.catch(() => {}).then(() => this.ensureNow(stop)) : this.ensureNow(stop))
      .finally(() => { if (this.running === run) this.running = null; if (this.abort === stop) this.abort = null; });
    this.running = run;
    return run;
  }

  /** Stops a download under way (or a wait for another's): back to «absent», nothing half kept. */
  cancel(): void { this.abort?.abort(); }

  private async ensureNow(stop: AbortController): Promise<string> {
    const a = this.asset!;
    try {
      // Stopped before it began (behind another stopped run): nothing is done.
      if (stop.signal.aborted) throw new Error('cancelled');
      await this.ownFolders();
      if (await this.whole(a)) return this.ready();
      if (this.state.state !== 'downloading') this.set({ state: 'downloading' });
      // One process at a time downloads; one waiting finds the program there when the lock goes.
      const release = await this.lock(a, stop);
      if (!release) return this.ready();
      try {
        return await this.download(a, stop);
      } finally { await release(); }
    } catch (e) {
      this.checked = null;
      // Stopped by the person: not a failure, nothing to retry.
      if (stop.signal.aborted && !this.o.signal?.aborted) this.set({ state: 'absent' });
      else this.set({ state: 'failed', reason: failureReason(e), at: Date.now() });
      throw e;
    }
  }

  private ready(): string {
    if (this.state.state !== 'ready') this.set({ state: 'ready', path: this.exe, version: this.o.release.version });
    return this.exe;
  }

  /** Waits for the download lock; null when, while waiting, the program came whole. */
  private lock(a: BinaryAsset, stop: AbortController): Promise<(() => Promise<void>) | null> {
    return this.downloadLock.acquire(() => this.whole(a), () => !!this.o.signal?.aborted || stop.signal.aborted);
  }

  /** Under the lock: what is in its place goes only if it is still not whole, then the release is fetched. */
  private async download(a: BinaryAsset, stop: AbortController): Promise<string> {
    {
      // Whatever is in its place (a broken file, a folder) goes: the folder is Battuta's own, checked;
      // looked at once more right before, so a program checked whole is never removed.
      if (await this.whole(a)) return this.ready();
      if (stop.signal.aborted) throw new Error('cancelled');
      await rm(this.exe, { recursive: true, force: true });
      const tag = randomBytes(9).toString('base64url');
      const archive = join(this.dir, `.dl-${tag}.part`);
      const bin = join(this.dir, `.bin-${tag}.part`);
      // The bytes go in the state as they arrive, without onChange: listeners hear changes of state,
      // and whoever shows the progress asks for it (every chunk would flood every tab).
      const progress = (received: number) => { if (this.state.state === 'downloading') this.state = { state: 'downloading', received, total: a.size }; };
      progress(0);
      try {
        await downloadTo(`${this.o.release.base}/${a.file}`, archive, { size: a.size, sha256: a.sha256 }, { fetch: this.o.fetch, totalMs: this.o.totalMs ?? 30 * 60_000, stallMs: this.o.stallMs ?? 60_000, signal: this.o.signal ? AbortSignal.any([this.o.signal, stop.signal]) : stop.signal }, progress);
        const kind: ArchiveKind = a.file.endsWith('.zip') ? 'zip' : 'tar.gz';
        await extractOnlyMember(archive, kind, a.member, { size: a.binarySize, sha256: a.binarySha256 }, bin);
        if (this.o.shared) await chmod(bin, 0o755);
        await rename(bin, this.exe);
      } finally {
        await rm(archive, { force: true });
        await rm(bin, { force: true });
      }
      if (!await this.whole(a)) throw new Error('sha256: the executable in its place is not the one checked');
      this.set({ state: 'ready', path: this.exe, version: this.o.release.version });
      return this.exe;
    }
  }

  /** Every folder from `assistants` down is Battuta's user's own (download-place.ts); anything else stops it. */
  private ownFolders(): Promise<void> {
    return ownFolders(this.o.home, [join(this.o.home, 'assistants'), this.base, this.dir], this.o.shared);
  }

  /** The executable there is the manifest's: a plain file of Battuta's user, owner-only, its size and sha256. */
  private async whole(a: BinaryAsset): Promise<boolean> {
    // One it cannot read (its mode, the disk) is not whole either: it is downloaded again.
    return this.wholeNow(a).catch(() => false);
  }

  private async wholeNow(a: BinaryAsset): Promise<boolean> {
    const st = await lstat(this.exe).catch(() => null);
    if (!st || !st.isFile() || st.isSymbolicLink() || st.size !== a.binarySize) return false;
    const me = uid();
    const closed = this.o.shared ? (st.mode & 0o022) === 0 : (st.mode & 0o077) === 0;
    if (me !== null && (st.uid !== me || !closed || (st.mode & 0o100) === 0)) return false;
    const seen = `${st.size}:${st.mtimeMs}:${st.ctimeMs}:${st.ino}:${st.mode}`;
    if (this.checked === seen) return true;
    const h = createHash('sha256');
    for await (const chunk of createReadStream(this.exe)) h.update(chunk as Buffer);
    if (h.digest('hex') !== a.binarySha256) return false;
    // Shared, and checked whole: others must be able to run it (one downloaded before is 0700).
    if (this.o.shared && (st.mode & 0o055) !== 0o055) await chmod(this.exe, 0o755);
    this.checked = seen;
    return true;
  }

  /** At start: «ready» when the program is already there and whole; nothing is downloaded. */
  async peek(): Promise<void> {
    const a = this.asset;
    if (!a || this.state.state !== 'absent') return;
    const ok = await this.ownFolders().then(() => this.whole(a), () => false);
    if (ok && this.state.state === 'absent') this.set({ state: 'ready', path: this.exe, version: this.o.release.version });
  }

  /**
   * At start, before any session and under the server's lock (never while a download runs): half
   * downloads and other versions of this assistant go. Only
   * Battuta's own names are touched (a version folder, a `.part` file); nothing else in the folder.
   */
  async sweep(): Promise<void> {
    // Only in folders that pass the same checks: never through a link, never in someone else's.
    if (!this.asset || !await this.ownFolders().then(() => true, () => false)) return;
    // Only holding the lock: another person's process downloading now (a server) keeps its half files.
    const release = await this.downloadLock.now();
    if (!release) return;
    try {
      await this.sweepNow();
    } finally { await release(); }
  }

  private async sweepNow(): Promise<void> {
    const names = await readdir(this.base).catch(() => [] as string[]);
    for (const n of names) {
      if (VERSION.test(n) && n !== this.o.release.version) await rm(join(this.base, n), { recursive: true, force: true });
    }
    for (const n of await readdir(this.dir).catch(() => [] as string[])) {
      if (PART.test(n)) await rm(join(this.dir, n), { force: true });
    }
  }
}
