import { createHash, randomBytes } from 'node:crypto';
import { execFile } from 'node:child_process';
import { chmod, lstat, readdir, rename, rm, statfs, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { downloadTo, type Fetch } from '../releases.ts';
import { DownloadLock, failureReason, ownFolders, type DownloadFailure, type LockIdentity } from '../download-place.ts';
import { extractTree, removeTree, treeText, type TreeRules } from './extract-tree.ts';
import type { PythonAsset, PythonRelease } from './release.ts';
import { TREE_LIST, TreeCheck } from './tree-check.ts';

/**
 * The Python Battuta brings (plan of Flujos, §3), downloaded the first time a routine needs it, never
 * from the PATH. From its pinned release (release.ts): the package checked by size and sha256 as it
 * arrives, taken out as a tree into a new folder (extract-tree.ts), its list compared with the pinned
 * one (nothing missing, nothing more), the interpreter asked its version, and only then moved into
 * place in one step. Per installation, in the server's folder:
 *
 *   <home>/runtimes/python/<version>-<build>/tree/{python/…, tree.txt}
 *
 * The folders on that way are Battuta's user's own and nobody else's (download-place.ts), the tree
 * read-only. Before each use the whole tree is checked, not only the interpreter: the standard library
 * is code every step runs, so a `.py` changed or a file more (a `.pth`, a `sitecustomize.py`) means a
 * new download. Files are compared by size, time and inode, and read whole only when those changed.
 * Steps run it with `-I -S` (P4), so neither the environment nor `site` add anything to it.
 */
export type PythonState =
  | { state: 'absent' }
  /** `received` of `total` bytes once the package is on its way (not while waiting for another's download). */
  | { state: 'downloading'; received?: number; total?: number }
  | { state: 'ready'; path: string; version: string }
  /** `noexec`: its folder does not let programs run; the rest, as for an assistant's program. */
  | { state: 'failed'; reason: DownloadFailure | 'noexec'; at: number }
  | { state: 'unsupported' };

export interface PythonRuntimeOptions {
  /** The server's folder (BATTUTA_HOME), per installation. */
  home: string;
  release: PythonRelease;
  /** This system's key (platformKey), or null: no package for it. */
  platform: string | null;
  fetch: Fetch;
  onChange?: (s: PythonState) => void;
  /** A whole download may take this long (default 30 minutes). */
  totalMs?: number;
  /** Nothing received for this long: given up (default 60 s). */
  stallMs?: number;
  /** Battuta closing: a download under way stops. */
  signal?: AbortSignal;
  /** Who holds the download, between the processes of a server (download-place.ts). */
  identity?: LockIdentity;
  /** This process's pid (tests give two). */
  pid?: number;
  /** How often one waiting for another's download looks again (default 500 ms). */
  pollMs?: number;
  /** Tests: the bytes free on the disk of a folder. */
  freeSpace?: (dir: string) => Promise<number>;
  /** Tests: what the interpreter says its version is. */
  probe?: (exe: string) => Promise<string>;
}

/** Room left over beyond the package and its tree, so the disk is not left full. */
const MARGIN = 16 * 1024 * 1024;
const PART = /^\.(dl|x)-[A-Za-z0-9_-]+\.part$/;
const VERSION = /^\d+\.\d+\.\d+-\d{8}$/;

/** What the disk joins and what a Windows package may hold, by the package's system. */
export function rulesFor(platform: string): TreeRules {
  const windows = platform.startsWith('windows');
  return { windows, foldCase: windows || platform.startsWith('darwin') };
}

async function freeSpaceOf(dir: string): Promise<number> {
  const s = await statfs(dir).catch(() => null);
  return s ? s.bavail * s.bsize : Number.POSITIVE_INFINITY;
}

/** The interpreter's own version, asked with `-I -S -B` and an empty environment. */
function askVersion(exe: string): Promise<string> {
  // Windows's own folder, which Python needs to start there; nothing else of the environment.
  const root = process.platform === 'win32' ? process.env.SystemRoot ?? process.env.windir : undefined;
  const env: Record<string, string> = root ? { SystemRoot: root } : {};
  const code = 'import sys; print("%d.%d.%d" % sys.version_info[:3])';
  return new Promise((resolve, reject) => {
    execFile(exe, ['-I', '-S', '-B', '-c', code], { env, cwd: dirname(exe), timeout: 30_000, windowsHide: true }, (err, out) => (err ? reject(err) : resolve(String(out).trim())));
  });
}

const sha256 = (b: Buffer | string) => createHash('sha256').update(b).digest('hex');

export class PythonRuntime {
  private readonly o: PythonRuntimeOptions;
  private state: PythonState;
  private running: Promise<string> | null = null;
  private abort: AbortController | null = null;
  /** What of the tree was last read whole (tree-check.ts). */
  private readonly treeCheck = new TreeCheck();
  private readonly downloadLock: DownloadLock;
  /** Steps running on the tree now, and who waits for none to be left before replacing it. */
  private users = 0;
  private idleWaiters: (() => void)[] = [];
  /** A download is about to take the tree away: a step that comes now waits for the new one. */
  private replacing = false;

  constructor(o: PythonRuntimeOptions) {
    this.o = o;
    this.downloadLock = new DownloadLock(join(this.base, '.download.lock'), { identity: o.identity, pid: o.pid, pollMs: o.pollMs });
    this.state = this.asset ? { state: 'absent' } : { state: 'unsupported' };
  }

  status(): PythonState { return this.state; }

  private set(s: PythonState): void {
    this.state = s;
    this.o.onChange?.(s);
  }

  private get asset(): PythonAsset | null { return this.o.platform ? this.o.release.assets[this.o.platform] ?? null : null; }
  private get base(): string { return join(this.o.home, 'runtimes', 'python'); }
  private get dir(): string { return join(this.base, `${this.o.release.version}-${this.o.release.build}`); }
  private get tree(): string { return join(this.dir, 'tree'); }
  private get exe(): string { return join(this.tree, ...this.asset!.exe.split('/')); }

  /** The interpreter, ready to run: its whole tree checked (and downloaded first if it is not whole). Two at once share one. */
  ensure(): Promise<string> {
    if (!this.asset) return Promise.reject(new Error('python: unsupported on this system'));
    const prev = this.running;
    if (prev && !this.abort?.signal.aborted) return prev;
    if (this.state.state !== 'ready') this.set({ state: 'downloading' });
    const stop = new AbortController();
    this.abort = stop;
    const run: Promise<string> = (prev ? prev.catch(() => {}).then(() => this.ensureNow(stop)) : this.ensureNow(stop))
      .finally(() => { if (this.running === run) this.running = null; if (this.abort === stop) this.abort = null; });
    this.running = run;
    return run;
  }

  /**
   * Runs `fn` with the interpreter, its tree checked, and keeps the tree in place while it runs: a
   * download that finds it changed waits for every step using it to end before taking it away (in
   * this process; other processes of a server check it themselves before each use).
   */
  async use<T>(fn: (exe: string) => Promise<T>): Promise<T> {
    let exe = await this.ensure();
    while (this.replacing) exe = await this.ensure();
    this.users++;
    try { return await fn(exe); } finally {
      if (--this.users === 0) for (const wake of this.idleWaiters.splice(0)) wake();
    }
  }

  private idle(): Promise<void> {
    return this.users === 0 ? Promise.resolve() : new Promise((r) => { this.idleWaiters.push(r); });
  }

  /** Stops a download under way (or a wait for another's): back to «absent», nothing half kept. */
  cancel(): void { this.abort?.abort(); }

  private async ensureNow(stop: AbortController): Promise<string> {
    const a = this.asset!;
    try {
      if (stop.signal.aborted) throw new Error('cancelled');
      await this.ownFolders();
      if (await this.whole(a)) return this.ready();
      if (this.state.state !== 'downloading') this.set({ state: 'downloading' });
      const release = await this.downloadLock.acquire(() => this.whole(a), () => !!this.o.signal?.aborted || stop.signal.aborted);
      if (!release) return this.ready();
      try {
        return await this.download(a, stop);
      } finally { await release(); }
    } catch (e) {
      this.treeCheck.clear();
      if (stop.signal.aborted && !this.o.signal?.aborted) this.set({ state: 'absent' });
      else this.set({ state: 'failed', reason: e instanceof Error && e.message.startsWith('noexec:') ? 'noexec' : failureReason(e), at: Date.now() });
      throw e;
    }
  }

  private ready(): string {
    if (this.state.state !== 'ready') this.set({ state: 'ready', path: this.exe, version: this.o.release.version });
    return this.exe;
  }

  /** Under the lock: what is in its place goes only if it is still not whole, then the package is fetched and taken out. */
  private async download(a: PythonAsset, stop: AbortController): Promise<string> {
    if (await this.whole(a)) return this.ready();
    if (stop.signal.aborted) throw new Error('cancelled');
    // Never from under a step that is running on it.
    this.replacing = true;
    try { return await this.replace(a, stop); } finally { this.replacing = false; }
  }

  /** The tree taken away (once no step uses it) and the package fetched and taken out in its place. */
  private async replace(a: PythonAsset, stop: AbortController): Promise<string> {
    await this.idle();
    await removeTree(this.tree);
    // The package and its tree must fit, with room to spare: otherwise nothing is begun.
    const free = await (this.o.freeSpace ?? freeSpaceOf)(this.dir);
    const needed = a.size + a.bytes + MARGIN;
    if (free < needed) throw Object.assign(new Error(`ENOSPC: ${free} bytes free, Python needs ${needed}`), { code: 'ENOSPC' });
    const tag = randomBytes(9).toString('base64url');
    const archive = join(this.dir, `.dl-${tag}.part`);
    const part = join(this.dir, `.x-${tag}.part`);
    const progress = (received: number) => { if (this.state.state === 'downloading') this.state = { state: 'downloading', received, total: a.size }; };
    progress(0);
    try {
      const signal = this.o.signal ? AbortSignal.any([this.o.signal, stop.signal]) : stop.signal;
      await downloadTo(`${this.o.release.base}/${a.file}`, archive, { size: a.size, sha256: a.sha256 }, { fetch: this.o.fetch, totalMs: this.o.totalMs ?? 30 * 60_000, stallMs: this.o.stallMs ?? 60_000, signal }, progress);
      const entries = await extractTree(archive, part, { files: a.files, bytes: a.bytes, rules: rulesFor(this.o.platform!) });
      await rm(archive, { force: true });
      const list = treeText(entries);
      if (sha256(list) !== a.tree) throw new Error('sha256: the tree taken out is not the pinned one');
      await writeFile(join(part, TREE_LIST), list, { mode: 0o400, flag: 'wx' });
      if (process.platform !== 'win32') await chmod(part, 0o500);
      const said = await (this.o.probe ?? askVersion)(join(part, ...a.exe.split('/'))).catch((e: NodeJS.ErrnoException) => {
        if (e.code === 'EACCES' || e.code === 'EPERM') throw new Error(`noexec: its folder does not let programs run (${e.code})`);
        throw new Error(`archive: the interpreter did not run (${e.message})`);
      });
      if (said !== this.o.release.version) throw new Error(`archive: the interpreter says ${said.slice(0, 40)}, not ${this.o.release.version}`);
      await rename(part, this.tree);
    } finally {
      await rm(archive, { force: true });
      await removeTree(part);
    }
    if (!await this.whole(a)) throw new Error('sha256: the tree in its place is not the one checked');
    this.set({ state: 'ready', path: this.exe, version: this.o.release.version });
    return this.exe;
  }

  private ownFolders(): Promise<void> {
    return ownFolders(this.o.home, [join(this.o.home, 'runtimes'), this.base, this.dir]);
  }

  /** The tree there is exactly the pinned one, read-only and Battuta's user's (tree-check.ts). */
  private whole(a: PythonAsset): Promise<boolean> {
    return this.treeCheck.whole(this.tree, a.tree);
  }

  /** At start, or when Estado asks: «ready» when the tree is already there and whole; nothing is downloaded. */
  async peek(): Promise<void> {
    const a = this.asset;
    // Nothing there yet: no folder is made just by looking.
    if (!a || this.state.state !== 'absent' || !await lstat(this.tree).catch(() => null)) return;
    const ok = await this.ownFolders().then(() => this.whole(a), () => false);
    if (ok && this.state.state === 'absent') this.set({ state: 'ready', path: this.exe, version: this.o.release.version });
  }

  /**
   * At start, under the lock (never while another process downloads): other versions and what a
   * process cut halfway left (a package, a half tree) go. Only Battuta's own names are touched.
   */
  async sweep(): Promise<void> {
    // Never downloaded here: nothing to sweep, and no folder is made for it.
    if (!this.asset || !await lstat(this.base).catch(() => null)) return;
    if (!await this.ownFolders().then(() => true, () => false)) return;
    const release = await this.downloadLock.now();
    if (!release) return;
    try {
      for (const n of await readdir(this.base).catch(() => [] as string[])) {
        if (VERSION.test(n) && n !== `${this.o.release.version}-${this.o.release.build}`) await removeTree(join(this.base, n));
      }
      for (const n of await readdir(this.dir).catch(() => [] as string[])) if (PART.test(n)) await removeTree(join(this.dir, n));
    } finally { await release(); }
  }
}
