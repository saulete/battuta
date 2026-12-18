import { Worker, parentPort, type ResourceLimits } from 'node:worker_threads';

/**
 * A background job in a worker thread, so the main thread (the server) never parses what a job
 * reads (Documental; the conversation index can use it too). One task at a time.
 *
 * What the worker says, as messages: `{ type: 'ready' }` when it can take a task, `{ type: 'item', id }`
 * when it starts on one thing (a file), `{ type: 'idle' }` when that thing is done, `{ type:
 * 'done', result }` at the end of the task and `{ type: 'failed', error }` when the task itself
 * fails. The host stops the worker when one thing
 * takes longer than `itemTimeoutMs` (a parser stuck on a malformed file cannot be interrupted from
 * inside: its thread is busy), or when it dies (out of memory, a crash); the task then fails with
 * WorkerFailure, naming the thing it was on, so the caller can leave it out and go on. A worker
 * that failed starts again on the next task, after a wait that doubles with each failure in a row
 * (`backoff`); a task that ends well resets it. An item that only took too long does not make the
 * wait longer: the caller leaves it out and goes on at once. A whole task has its own limit too
 * (`taskTimeoutMs`: a folder on a network disk that never answers). stop() and pause() also end a
 * wait under way: no worker starts after them. Nothing a worker does ever stops Battuta.
 */
export interface WorkerHostOptions {
  /** The worker's module (a .ts file runs as it is: Node strips the types). */
  url: URL;
  /** Given to the worker as `workerData` when it starts. */
  workerData?: unknown;
  /** Memory the worker may take: past it, the worker dies and Battuta does not. */
  resourceLimits?: ResourceLimits;
  /** Longest one item may take. */
  itemTimeoutMs: number;
  /** Longest a whole task may take (30 min). */
  taskTimeoutMs?: number;
  /** The wait before starting again after a failure: `baseMs`, doubling, at most `maxMs`. */
  backoff?: { baseMs: number; maxMs: number };
  /** Tests: the clock and the wait. */
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
}

/** `timeout`: one item took too long; `task-timeout`: the whole task did (the item it was on may not be the slow part). */
export type WorkerFailureKind = 'timeout' | 'task-timeout' | 'crash' | 'stopped' | 'failed';

/** A task that did not end: why, and the item the worker was on (null between items). */
export class WorkerFailure extends Error {
  readonly kind: WorkerFailureKind;
  readonly item: string | null;
  constructor(kind: WorkerFailureKind, item: string | null, detail = '') {
    super(`worker ${kind}${item ? ` on ${item}` : ''}${detail ? `: ${detail}` : ''}`);
    this.kind = kind;
    this.item = item;
  }
}

type FromWorker = { type: 'ready' } | { type: 'item'; id: string } | { type: 'idle' } | { type: 'done'; result: unknown } | { type: 'failed'; error: string };

interface Running {
  resolve: (v: unknown) => void;
  reject: (e: unknown) => void;
  item: string | null;
  timer: NodeJS.Timeout | null;
  taskTimer: NodeJS.Timeout | null;
}

const DEFAULT_BACKOFF = { baseMs: 1000, maxMs: 5 * 60_000 };

export class WorkerHost<Task, Result> {
  private readonly o: WorkerHostOptions;
  private worker: Worker | null = null;
  private running: Running | null = null;
  private queue: Promise<unknown> = Promise.resolve();
  private failuresInRow = 0;
  private failedAt = 0;
  private stopped = false;
  /** Grows at each stop() or pause(): a task that was waiting to start then does not. */
  private gen = 0;
  /** Ends the wait before a start at once (stop, pause). */
  private wake: (() => void) | null = null;
  /** Workers started so far (Estado, tests). */
  starts = 0;
  /** The worker that has said it is ready; another worker is a different one, so it does not count. */
  private readyWorker: Worker | null = null;

  constructor(o: WorkerHostOptions) {
    this.o = o;
  }

  private now(): number { return (this.o.now ?? Date.now)(); }

  /** How long the next start waits now: none after a task that ended well. */
  waitBeforeStart(): number {
    if (!this.failuresInRow) return 0;
    const b = this.o.backoff ?? DEFAULT_BACKOFF;
    const wait = Math.min(b.maxMs, b.baseMs * 2 ** (this.failuresInRow - 1));
    return Math.max(0, this.failedAt + wait - this.now());
  }

  get failures(): number { return this.failuresInRow; }

  /**
   * Starts the worker now and waits until it has said it is ready. A task's own limit is armed when
   * the task is handed over, so a test that measures that limit warms the worker first: what it
   * names is the item the task was on, not the worker's own start on a busy machine.
   */
  async warm(): Promise<void> {
    const w = this.worker ?? this.start();
    if (this.readyWorker === w) return;
    await new Promise<void>((resolve) => {
      function finish() { w.off('message', onMessage); w.off('exit', finish); resolve(); }
      function onMessage(m: FromWorker) { if (m.type === 'ready') finish(); }
      w.on('message', onMessage);
      // A worker that dies while it starts ends the wait; the task after it fails on its own.
      w.once('exit', finish);
    });
  }

  /** Runs one task; a second call waits for the first. */
  run(task: Task): Promise<Result> {
    const next = this.queue.catch(() => {}).then(() => this.runNow(task));
    this.queue = next;
    return next;
  }

  private async runNow(task: Task): Promise<Result> {
    if (this.stopped) throw new WorkerFailure('stopped', null);
    const gen = this.gen;
    const wait = this.waitBeforeStart();
    if (wait > 0) {
      const sleep = this.o.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms).unref()));
      await Promise.race([sleep(wait), new Promise<void>((r) => { this.wake = r; })]);
      this.wake = null;
    }
    // Stopped or paused meanwhile: no worker starts, no task runs with its module off.
    if (this.stopped || gen !== this.gen) throw new WorkerFailure('stopped', null);
    const w = this.worker ?? this.start();
    return new Promise<Result>((resolve, reject) => {
      const taskTimer = setTimeout(() => this.fail(w, 'task-timeout', 'the task took too long'), this.o.taskTimeoutMs ?? 30 * 60_000);
      taskTimer.unref();
      this.running = { resolve: resolve as (v: unknown) => void, reject, item: null, timer: null, taskTimer };
      w.postMessage({ type: 'task', task });
    });
  }

  private start(): Worker {
    const w = new Worker(this.o.url, { workerData: this.o.workerData, ...(this.o.resourceLimits ? { resourceLimits: this.o.resourceLimits } : {}) });
    this.starts++;
    // It never keeps Battuta (or a test) running by itself.
    w.unref();
    w.on('message', (m: FromWorker) => this.onMessage(w, m));
    w.on('error', (e) => this.fail(w, 'crash', e instanceof Error ? e.message : String(e)));
    w.on('exit', (code) => this.fail(w, this.stopped ? 'stopped' : 'crash', `exit ${code}`));
    this.worker = w;
    return w;
  }

  private onMessage(w: Worker, m: FromWorker): void {
    if (w !== this.worker) return;
    if (m.type === 'ready') { this.readyWorker = w; return; }
    const r = this.running;
    if (!r) return;
    if (m.type === 'item') {
      if (r.timer) clearTimeout(r.timer);
      r.item = m.id;
      // Only slow, not broken: the caller leaves it out and goes on, with no longer wait.
      r.timer = setTimeout(() => this.fail(w, 'timeout', `over ${this.o.itemTimeoutMs} ms`, true), this.o.itemTimeoutMs);
      r.timer.unref();
    } else if (m.type === 'idle') {
      if (r.timer) clearTimeout(r.timer);
      r.timer = null;
      r.item = null;
    } else if (m.type === 'done' || m.type === 'failed') {
      if (r.timer) clearTimeout(r.timer);
      if (r.taskTimer) clearTimeout(r.taskTimer);
      this.running = null;
      if (m.type === 'done') { this.failuresInRow = 0; r.resolve(m.result); }
      // The task failed inside, but the worker is fine: it is kept, and the failure counts for the wait.
      else { this.failuresInRow++; this.failedAt = this.now(); r.reject(new WorkerFailure('failed', null, m.error)); }
    }
  }

  /** The worker went wrong: it is stopped for good, and the task fails with the item it was on. */
  private fail(w: Worker, kind: WorkerFailureKind, detail: string, slowItem = false): void {
    if (w !== this.worker) return;
    this.worker = null;
    void w.terminate().catch(() => {});
    const r = this.running;
    this.running = null;
    if (kind !== 'stopped' && !slowItem) { this.failuresInRow++; this.failedAt = this.now(); }
    if (!r) return;
    if (r.timer) clearTimeout(r.timer);
    if (r.taskTimer) clearTimeout(r.taskTimer);
    r.reject(new WorkerFailure(kind, r.item, detail));
  }

  /**
   * Asks the worker to stop after the item it is on (`{ type: 'stop' }`), and stops it after
   * `graceMs` if it has not ended by then. A task running fails as `stopped`; later ones too.
   */
  async stop(graceMs = 2000): Promise<void> {
    this.stopped = true;
    this.gen++;
    this.wake?.();
    const w = this.worker;
    if (!w) return;
    const exited = new Promise<void>((r) => w.once('exit', () => r()));
    w.postMessage({ type: 'stop' });
    const timer = setTimeout(() => void w.terminate().catch(() => {}), graceMs);
    timer.unref();
    await exited;
    clearTimeout(timer);
  }

  /** Stops the worker (a module turned off) but takes tasks again later. */
  async pause(graceMs = 2000): Promise<void> {
    await this.stop(graceMs);
    this.stopped = false;
  }
}

/** What a worker's task gets: say what it is on, and whether it was asked to stop. */
export interface WorkerContext {
  item(id: string): void;
  idle(): void;
  stopping(): boolean;
}

/**
 * The worker's side of WorkerHost: runs each task it is given with `handle` and answers. Asked to
 * stop, it ends when the task gives back (handle checks `stopping()` between items) or at once
 * when idle.
 */
export function serveWorker<Task, Result>(handle: (task: Task, ctx: WorkerContext) => Promise<Result>): void {
  const port = parentPort;
  if (!port) throw new Error('not a worker');
  let stopping = false;
  let busy = false;
  const ctx: WorkerContext = {
    item: (id) => port.postMessage({ type: 'item', id }),
    idle: () => port.postMessage({ type: 'idle' }),
    stopping: () => stopping,
  };
  port.on('message', (m: { type: 'task'; task: Task } | { type: 'stop' }) => {
    if (m.type === 'stop') {
      stopping = true;
      if (!busy) port.close();
      return;
    }
    busy = true;
    void handle(m.task, ctx).then(
      (result) => port.postMessage({ type: 'done', result }),
      (e: unknown) => port.postMessage({ type: 'failed', error: e instanceof Error ? e.message : String(e) }),
    ).finally(() => { busy = false; if (stopping) port.close(); });
  });
  port.postMessage({ type: 'ready' });
}
