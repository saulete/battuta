import { fork, type ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { withoutSecrets } from './exec.ts';
import {
  type DataStore, type DataStoreErrorCode, type StoreContext, type StoreCount, type StoreNewRecord,
  type StoreOp, type StoreQuery, type StoreRecord, type StoreResult, type StoreSpaceSpec, type StoreTrim,
  type StoreValue,
} from '../core/data-store.ts';
import { DataStoreError } from '../shared/data-store.ts';

/**
 * The local store: SQLite in a separate child process, because `DatabaseSync` has no interrupt and
 * a worker's `terminate()` does not stop native code. Two processes, a writer and a reader, so a
 * slow read never holds a write; after `idleMs` without work both end and the next use starts them
 * again. A query past `timeoutMs` is SIGKILLed, and the caller only hears `timeout` after the
 * process has exited and SQLite has rolled its transaction back.
 */
export interface SqliteDataStoreOptions {
  file: string;
  /** One query (or batch) may take this long; a snapshot has its own, longer one. */
  timeoutMs?: number;
  snapshotTimeoutMs?: number;
  idleMs?: number;
  /** A child that died on its own waits this before the next start; a timeout waits nothing. */
  restartDelayMs?: number;
  /** How long a child may take to say it is ready (default 30 s). */
  startTimeoutMs?: number;
  /** Tests: a child module that fails on purpose, and the slow native hooks. */
  childUrl?: URL;
  allowSlowForTests?: boolean;
  now?: () => number;
}

/** How long a child may take to say it is ready: starting Node on a busy machine can take seconds. */
const START_TIMEOUT_MS = 30_000;

type Task =
  | { type: 'open'; spec: StoreSpaceSpec }
  | { type: 'batch'; ctx: StoreContext; ops: StoreOp[] }
  | { type: 'snapshot'; to: string }
  | { type: 'checkpoint' }
  | { type: 'slow'; ms: number }
  | { type: 'slow-tx'; ctx: StoreContext; spec: StoreSpaceSpec; record: StoreNewRecord }
  | { type: 'crash' }
  | { type: 'close' };
type Reply = { type: 'ready' } | { type: 'init-failed'; code: string } | { id: number; ok: boolean; result?: unknown; code?: string; message?: string };

class ChildHost {
  private readonly o: { url: URL; file: string; readOnly: boolean; timeoutMs: number; idleMs: number; restartDelayMs: number; startTimeoutMs: number; allowSlow: boolean; now: () => number };
  private child: ChildProcess | null = null;
  private starting: Promise<ChildProcess> | null = null;
  private closing: Promise<void> | null = null;
  private ready: { resolve: () => void; reject: (e: Error) => void } | null = null;
  private pending: { id: number; resolve: (v: unknown) => void; reject: (e: Error) => void; timer: NodeJS.Timeout; fallback?: NodeJS.Timeout } | null = null;
  private seq = 0;
  private closed = false;
  private idleTimer: NodeJS.Timeout | null = null;
  private restartAt = 0;
  private dying: 'timeout' | 'crash' | 'idle' | 'closed' | null = null;
  private chain: Promise<unknown> = Promise.resolve();
  private waiting = 0;
  starts = 0;

  constructor(o: { url: URL; file: string; readOnly: boolean; timeoutMs: number; idleMs: number; restartDelayMs: number; startTimeoutMs: number; allowSlow: boolean; now: () => number }) {
    this.o = o;
  }

  pid(): number | null { return this.child?.pid ?? null; }

  request<T>(task: Task): Promise<T> {
    if (this.idleTimer) { clearTimeout(this.idleTimer); this.idleTimer = null; }
    this.waiting++;
    const run = this.chain.then(() => this.run(task)).finally(() => {
      this.waiting--;
      this.scheduleIdle();
    });
    this.chain = run.catch(() => {});
    return run as Promise<T>;
  }

  private async run(task: Task): Promise<unknown> {
    const child = await this.start();
    if (this.child !== child) throw new DataStoreError('crash', 'the store process ended before the task');
    const id = ++this.seq;
    return new Promise<unknown>((resolve, reject) => {
      const timer = setTimeout(() => this.timeout(child, id), this.o.timeoutMs);
      timer.unref?.();
      this.pending = { id, resolve, reject, timer };
      try {
        child.send({ id, task }, (e) => {
          if (!e) return;
          const p = this.pending;
          if (p && p.id === id) {
            this.pending = null;
            clearTimeout(p.timer);
            p.reject(new DataStoreError('crash', 'the store process could not take the task'));
          }
          this.fail(child, 'crash');
        });
      } catch {
        this.fail(child, 'crash');
      }
    });
  }

  private async start(): Promise<ChildProcess> {
    if (this.closed) throw new DataStoreError('closed', 'the store is closed');
    if (this.closing) await this.closing;
    if (this.closed) throw new DataStoreError('closed', 'the store is closed');
    if (this.child) return this.child;
    if (this.starting) return this.starting;
    this.starting = (async () => {
      const wait = this.restartAt - this.o.now();
      if (wait > 0) await new Promise<void>((r) => setTimeout(r, wait)).catch(() => {});
      if (this.closed) throw new DataStoreError('closed', 'the store is closed');
      const child = fork(fileURLToPath(this.o.url), [], {
        stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
        env: withoutSecrets(process.env),
        execArgv: [],
        cwd: process.cwd(),
      });
      this.child = child;
      this.starts++;
      child.on('message', (m: Reply) => this.onMessage(child, m));
      child.on('exit', () => this.onExit(child));
      child.on('error', () => this.onExit(child));
      const ready = new Promise<void>((resolve, reject) => { this.ready = { resolve, reject }; });
      const timer = setTimeout(() => { this.ready?.reject(new DataStoreError('engine', 'the store process did not start')); this.ready = null; this.fail(child, 'crash'); }, this.o.startTimeoutMs);
      timer.unref?.();
      try {
        child.send({ type: 'init', file: this.o.file, readOnly: this.o.readOnly, allowSlow: this.o.allowSlow });
        await ready;
        return child;
      } catch (e) {
        this.fail(child, 'crash');
        throw e;
      } finally { clearTimeout(timer); }
    })().finally(() => { this.starting = null; });
    return this.starting;
  }

  private onMessage(child: ChildProcess, m: Reply): void {
    if (this.child !== child) return;
    if ('type' in m && m.type === 'ready') { this.ready?.resolve(); this.ready = null; return; }
    if ('type' in m && m.type === 'init-failed') {
      const r = this.ready;
      this.ready = null;
      r?.reject(new DataStoreError(m.code as DataStoreErrorCode, 'the store process refused its file'));
      return;
    }
    if ('type' in m) return;
    const p = this.pending;
    if (!p || p.id !== m.id) return;
    this.pending = null;
    clearTimeout(p.timer);
    if (p.fallback) clearTimeout(p.fallback);
    if (m.ok) p.resolve(m.result);
    else p.reject(new DataStoreError((m.code ?? 'engine') as DataStoreErrorCode, m.message ?? 'the store failed'));
    this.scheduleIdle();
  }

  private onExit(child: ChildProcess): void {
    if (this.child !== child) return;
    this.child = null;
    const ready = this.ready;
    this.ready = null;
    ready?.reject(new DataStoreError(this.closed ? 'closed' : 'crash', 'the store process ended before it was ready'));
    const p = this.pending;
    this.pending = null;
    if (p) {
      clearTimeout(p.timer);
      if (p.fallback) clearTimeout(p.fallback);
      p.reject(new DataStoreError(this.dying === 'timeout' ? 'timeout' : this.closed ? 'closed' : 'crash', 'the store process ended'));
    }
    if (!this.closed && this.dying !== 'timeout' && this.dying !== 'idle' && this.dying !== 'closed') {
      this.restartAt = this.o.now() + this.o.restartDelayMs;
    }
    this.dying = null;
    this.scheduleIdle();
  }

  private timeout(child: ChildProcess, id: number): void {
    const p = this.pending;
    if (!p || p.id !== id) return;
    clearTimeout(p.timer);
    this.dying = 'timeout';
    // The answer comes after the process is gone; a process that will not die keeps the store
    // unavailable rather than opening a second writer over the same file.
    p.fallback = setTimeout(() => {
      if (this.pending === p) {
        this.pending = null;
        p.reject(new DataStoreError('timeout', 'the store process did not end'));
        this.closed = true;
      }
    }, 5000);
    p.fallback.unref?.();
    child.kill('SIGKILL');
  }

  private fail(child: ChildProcess, why: 'crash'): void {
    if (this.child !== child) return;
    this.dying = why;
    child.kill('SIGKILL');
  }

  private scheduleIdle(): void {
    if (this.idleTimer) { clearTimeout(this.idleTimer); this.idleTimer = null; }
    if (this.closed || !this.child || this.pending || this.waiting > 0 || this.o.idleMs <= 0 || this.closing) return;
    this.idleTimer = setTimeout(() => { this.idleTimer = null; void this.closeIdle(); }, this.o.idleMs);
    this.idleTimer.unref?.();
  }

  private async closeIdle(): Promise<void> {
    if (!this.child || this.pending || this.waiting > 0 || this.closed || this.closing) return;
    const child = this.child;
    this.closing = (async () => {
      this.dying = 'idle';
      await new Promise<void>((resolve) => {
        const timer = setTimeout(() => { child.kill('SIGKILL'); resolve(); }, 2000);
        timer.unref?.();
        child.once('exit', () => { clearTimeout(timer); resolve(); });
        try { child.send({ id: ++this.seq, task: { type: 'close' } }); } catch { child.kill('SIGKILL'); }
      });
      if (this.child === child) this.child = null;
      this.dying = null;
    })().finally(() => { this.closing = null; });
    await this.closing;
  }

  async close(): Promise<void> {
    this.closed = true;
    if (this.idleTimer) { clearTimeout(this.idleTimer); this.idleTimer = null; }
    if (this.starting) await this.starting.catch(() => {});
    if (this.closing) await this.closing.catch(() => {});
    const child = this.child;
    if (!child) return;
    let exited = false;
    await new Promise<void>((resolve) => {
      let hard: NodeJS.Timeout | undefined;
      const done = () => { exited = true; if (hard) clearTimeout(hard); resolve(); };
      child.once('exit', done);
      const timer = setTimeout(() => {
        // A task that did not end in two seconds: the process is killed, and its pending promise is
        // rejected with `closed` even if the exit takes a moment; close() still waits for the exit.
        const p = this.pending;
        this.dying = 'closed';
        if (p) {
          this.pending = null;
          clearTimeout(p.timer);
          if (p.fallback) clearTimeout(p.fallback);
          p.reject(new DataStoreError('closed', 'the store closed during the task'));
        }
        child.kill('SIGKILL');
        hard = setTimeout(() => {
          if (exited) return;
          this.child = null;
          resolve();
        }, 5000);
        hard.unref?.();
      }, 2000);
      timer.unref?.();
      child.once('exit', () => clearTimeout(timer));
      try { child.send({ id: ++this.seq, task: { type: 'close' } }); } catch { child.kill('SIGKILL'); }
    });
    this.child = null;
  }
}

export class SqliteDataStore implements DataStore {
  readonly kind = 'sqlite' as const;
  readonly backups = 'core' as const;
  readonly file: string;
  private readonly writer: ChildHost;
  private readonly reader: ChildHost;
  private readonly snapshots = new Set<ChildHost>();
  private closed = false;
  private readonly options: Required<Pick<SqliteDataStoreOptions, 'timeoutMs' | 'snapshotTimeoutMs' | 'idleMs' | 'restartDelayMs' | 'startTimeoutMs' | 'allowSlowForTests' | 'now'>> & { childUrl: URL };

  constructor(o: SqliteDataStoreOptions) {
    this.file = o.file;
    this.options = {
      timeoutMs: o.timeoutMs ?? 5000, snapshotTimeoutMs: o.snapshotTimeoutMs ?? 120_000,
      idleMs: o.idleMs ?? 5 * 60_000, restartDelayMs: o.restartDelayMs ?? 100,
      startTimeoutMs: o.startTimeoutMs ?? START_TIMEOUT_MS,
      allowSlowForTests: o.allowSlowForTests === true, now: o.now ?? Date.now,
      childUrl: o.childUrl ?? new URL('./data-store-child.ts', import.meta.url),
    };
    mkdirSync(dirname(o.file), { recursive: true, mode: 0o700 });
    const common = { url: this.options.childUrl, file: o.file, timeoutMs: this.options.timeoutMs, idleMs: this.options.idleMs, restartDelayMs: this.options.restartDelayMs, startTimeoutMs: this.options.startTimeoutMs, allowSlow: this.options.allowSlowForTests, now: this.options.now };
    this.writer = new ChildHost({ ...common, readOnly: false });
    this.reader = new ChildHost({ ...common, readOnly: true });
  }

  async open(spec: StoreSpaceSpec): Promise<void> { await this.writer.request({ type: 'open', spec }); }

  async batch(ctx: StoreContext, ops: StoreOp[]): Promise<StoreResult[]> {
    const reads = ops.every((o) => o.op === 'find' || o.op === 'count');
    return await (reads ? this.reader : this.writer).request<StoreResult[]>({ type: 'batch', ctx, ops });
  }

  async insert(ctx: StoreContext, space: string, records: StoreNewRecord[], opts: { ifExists?: 'error' | 'ignore' } = {}): Promise<string[]> {
    const out = await this.batch(ctx, [{ op: 'insert', space, records, ...(opts.ifExists ? { ifExists: opts.ifExists } : {}) }]);
    return (out[0] as { ids: string[] }).ids;
  }
  async find(ctx: StoreContext, space: string, query?: StoreQuery): Promise<StoreRecord[]> {
    const out = await this.batch(ctx, [{ op: 'find', space, ...(query ? { query } : {}) }]);
    return (out[0] as { records: StoreRecord[] }).records;
  }
  async count(ctx: StoreContext, space: string, count?: StoreCount): Promise<number> {
    const out = await this.batch(ctx, [{ op: 'count', space, ...(count ? { count } : {}) }]);
    return (out[0] as { count: number }).count;
  }
  async update(ctx: StoreContext, space: string, id: string, data: Record<string, StoreValue>): Promise<void> { await this.batch(ctx, [{ op: 'update', space, id, data }]); }
  async delete(ctx: StoreContext, space: string, ids: string[]): Promise<number> {
    const out = await this.batch(ctx, [{ op: 'delete', space, ids }]);
    return (out[0] as { deleted: number }).deleted;
  }
  async trim(ctx: StoreContext, space: string, trim: StoreTrim): Promise<number> {
    const out = await this.batch(ctx, [{ op: 'trim', space, trim }]);
    return (out[0] as { removed: number }).removed;
  }

  /**
   * A one-off process of the same engine, with its own connection: `VACUUM INTO` is a consistent read
   * even with writes running, and the rebuild spaces are removed from the private copy before it is
   * packaged. It works also when this store refused its format: the backup still takes the file.
   */
  async snapshot(to: string): Promise<boolean> {
    if (this.closed) throw new DataStoreError('closed', 'the store is closed');
    if (!existsSync(this.file)) return false;
    const host = new ChildHost({
      url: this.options.childUrl, file: this.file, readOnly: false, timeoutMs: this.options.snapshotTimeoutMs,
      idleMs: 0, restartDelayMs: this.options.restartDelayMs, startTimeoutMs: this.options.startTimeoutMs, allowSlow: false, now: this.options.now,
    });
    this.snapshots.add(host);
    try { return await host.request<boolean>({ type: 'snapshot', to }); }
    finally { await host.close(); this.snapshots.delete(host); }
  }

  /** The writer folds the log into the file and empties it (an erase that must not wait for close). */
  async checkpoint(): Promise<boolean> {
    if (this.closed) throw new DataStoreError('closed', 'the store is closed');
    return await this.writer.request<boolean>({ type: 'checkpoint' });
  }

  /** Tests: native SQLite work that only killing the process can stop. */
  slowForTests(ms = 0): Promise<void> {
    if (!this.options.allowSlowForTests) throw new DataStoreError('engine', 'no test hooks');
    return this.writer.request({ type: 'slow', ms });
  }
  slowTxForTests(ctx: StoreContext, spec: StoreSpaceSpec, record: StoreNewRecord): Promise<void> {
    if (!this.options.allowSlowForTests) throw new DataStoreError('engine', 'no test hooks');
    return this.writer.request({ type: 'slow-tx', ctx, spec, record });
  }
  /** Tests: the writer dies on its own; the task in flight fails as a crash. */
  crashForTests(): Promise<void> {
    if (!this.options.allowSlowForTests) throw new DataStoreError('engine', 'no test hooks');
    return this.writer.request({ type: 'crash' });
  }

  /** For tests and Estado: what is running now, and how many times each role started. */
  diagnostics(): { writerPid: number | null; readerPid: number | null; writerStarts: number; readerStarts: number } {
    return {
      writerPid: this.writer.pid(),
      readerPid: this.reader.pid(),
      writerStarts: this.writer.starts, readerStarts: this.reader.starts,
    };
  }

  async close(): Promise<void> {
    this.closed = true;
    // A snapshot in flight is the store's too: it is closed (or killed after its grace) before the
    // writer, and close() does not return while it lives.
    await Promise.all([...this.snapshots].map((h) => h.close().catch(() => {})));
    // The reader first: the writer's final checkpoint can then truncate the log.
    await this.reader.close().catch(() => {});
    await this.writer.close().catch(() => {});
  }
}
