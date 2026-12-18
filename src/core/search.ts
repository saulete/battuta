import type { FileState, Hit, UsageRow } from '../system/search-index.ts';
import type { AddResult, ReadTask, WriteTask } from '../system/search-index-worker.ts';
import { WorkerFailure } from '../system/worker-host.ts';
import type { Conversation, ConversationReader, SubagentConversation } from './conversation-reader.ts';

/**
 * Builds the text index in the background (spec 6): only what is new in each transcript, a slice
 * at a time, newest first. Scratchpads stay out, as in Proyectos. This side only reads through the
 * reader door and decides what to read; parsing the lines, writing the index and every search run in
 * worker threads (system/search-index-worker.ts), so the server's thread never waits
 * for the index.
 */
export interface IndexerDeps {
  /** The index's writer (a WorkerHost). */
  writer: { run(task: WriteTask): Promise<unknown>; stop(): Promise<void> };
  /** Its searcher (another WorkerHost): `waitBeforeStart` says it is starting again after a failure. */
  searcher: { run(task: ReadTask): Promise<unknown>; waitBeforeStart(): number; stop(): Promise<void> };
  /** The conversations; of subagents only their tokens are kept (Uso by subagent). */
  reader: ConversationReader;
  skip: (cwd: string) => boolean;
  /** Bytes read per slice. */
  slice?: number;
}

/** The search cannot answer now (its worker failed, or is starting again): the page says so. */
export class SearchUnavailable extends Error {
  constructor(detail: string) {
    super(`search unavailable: ${detail}`);
  }
}

/** A search that was still waiting when a newer one came (typing): only the newest runs. */
export class SearchSuperseded extends Error {
  constructor() {
    super('search superseded');
  }
}

/** What a search answers; `indexing`: no whole pass has ended on the index yet, so the oldest may be missing. */
export interface SearchResult { hits: Hit[]; indexing: boolean }

interface Pending { task: ReadTask; resolve: (v: unknown) => void; reject: (e: unknown) => void }

export class Indexer {
  private readonly d: IndexerDeps;
  private running: Promise<void> | null = null;
  private stopped = false;
  /** When the last whole pass started: files untouched since then are not opened again. */
  private lastPass = 0;
  /** Files that took too long, stopped the writer or could not be written, at the size they had: left out until they change. */
  private readonly troubled = new Map<string, number>();
  /** The task with the searcher now, and what waits for it (at most one search: the newest). */
  private querying = false;
  private readonly waiting: Pending[] = [];

  constructor(d: IndexerDeps) {
    this.d = d;
  }

  /** Opens the index (a new schema is made then), so searching works before the first pass. */
  open(): void {
    void this.d.writer.run({ op: 'open' }).catch((e: unknown) => console.error('index:', e instanceof Error ? e.message : e));
  }

  /** One pass over every transcript; a second call while one runs waits for it. */
  pass(): Promise<void> {
    if (this.stopped) return Promise.resolve();
    if (!this.running) this.running = this.run().finally(() => { this.running = null; });
    return this.running;
  }

  /** Waits for a pass that is running, if any. */
  idle(): Promise<void> {
    return this.running ?? Promise.resolve();
  }

  /** No more passes, and the one running ends after its slice. */
  stop(): void {
    this.stopped = true;
  }

  /**
   * Stops passes and both workers. The workers first: stopping also ends a wait to start again (a
   * writer that failed may be waiting minutes), and the slice being written ends before its worker does.
   */
  async close(): Promise<void> {
    this.stopped = true;
    await Promise.all([this.d.writer.stop(), this.d.searcher.stop()]);
    await this.idle().catch(() => {});
  }

  /**
   * The best match per session. Throws SearchUnavailable when its worker cannot answer now (never
   * waits for it to start again), and SearchSuperseded when a newer search came while it waited.
   */
  async search(text: string, limit = 50): Promise<SearchResult> {
    return (await this.query({ op: 'search', text, limit })) as SearchResult;
  }

  /** Tokens per message since a time (Uso: the sessions outside Battuta); `indexing` as for search. */
  async usageSince(since: number): Promise<{ rows: UsageRow[]; indexing: boolean }> {
    return (await this.query({ op: 'usage', since })) as { rows: UsageRow[]; indexing: boolean };
  }

  /** Uso's totals since a time, added up by SQLite: one row per session and one per agent. */
  async usageTotalsSince(since: number): Promise<{ sessions: { sessionId: string; tokens: number }[]; agents: { agent: string; tokens: number; runs: number }[]; indexing: boolean }> {
    return (await this.query({ op: 'usage-totals', since })) as { sessions: { sessionId: string; tokens: number }[]; agents: { agent: string; tokens: number; runs: number }[]; indexing: boolean };
  }

  async stats(): Promise<{ files: number; messages: number; indexing: boolean }> {
    return (await this.query({ op: 'stats' })) as { files: number; messages: number; indexing: boolean };
  }

  /**
   * One task with the searcher at a time, from this queue: the host's own queue stays empty, so a
   * task never reaches it while it waits to start a worker again (it would sleep through that wait).
   * Typing sends a search per pause: one that still waits when the next comes
   * is dropped (SearchSuperseded); Uso's readings are not.
   */
  private query(task: ReadTask): Promise<unknown> {
    // Starting again after a failure: an answer now, not after the wait.
    if (this.d.searcher.waitBeforeStart() > 0) return Promise.reject(new SearchUnavailable('restarting'));
    return new Promise((resolve, reject) => {
      if (task.op === 'search') {
        const i = this.waiting.findIndex((p) => p.task.op === 'search');
        if (i >= 0) this.waiting.splice(i, 1)[0]!.reject(new SearchSuperseded());
      }
      this.waiting.push({ task, resolve, reject });
      this.next();
    });
  }

  private next(): void {
    if (this.querying) return;
    const p = this.waiting.shift();
    if (!p) return;
    // The task before it stopped the worker: no wait for the new one, an answer now.
    if (this.d.searcher.waitBeforeStart() > 0) {
      p.reject(new SearchUnavailable('restarting'));
      this.next();
      return;
    }
    this.querying = true;
    this.d.searcher.run(p.task).then(p.resolve, (e: unknown) => p.reject(e instanceof WorkerFailure ? new SearchUnavailable(e.message) : e))
      .finally(() => { this.querying = false; this.next(); });
  }

  private async run(): Promise<void> {
    const started = Date.now();
    const subs = await this.d.reader.subagents().catch(() => []);
    const files: (Conversation | SubagentConversation)[] = [...await this.d.reader.list(), ...subs];
    // Nothing listed: really nothing, or a folder that could not be read just now. Only
    // the first makes a first pass whole; a reader that cannot tell counts as the first.
    const complete = files.length > 0 || (await this.d.reader.listable?.().catch(() => false)) !== false;
    const states = new Map(((await this.d.writer.run({ op: 'states' })) as (FileState & { path: string })[]).map((s) => [s.path, s]));
    // An empty listing may be a folder that could not be read for a moment: never a reason to
    // forget the whole index.
    if (files.length) await this.d.writer.run({ op: 'prune', present: files.map((f) => f.key) });
    // Newest first: what was just said is what is looked for.
    for (const f of [...files].sort((a, b) => b.mtimeMs - a.mtimeMs)) {
      if (this.stopped) return;
      try {
        await this.file(f, states.get(f.key) ?? null);
      } catch (e) {
        if (!(e instanceof WorkerFailure)) continue; // gone or unreadable: next pass
        // Only this file was the trouble: it is left out (until it changes) and the pass goes on.
        if ((e.kind === 'timeout' || e.kind === 'crash') && e.item === f.key) {
          console.error(`index: ${e.message}; left out until it changes`);
          this.troubled.set(f.key, f.size);
          continue;
        }
        if (e.kind === 'stopped') return;
        // The index failed: this pass ends; the next one goes on from where it was.
        throw e;
      }
    }
    if (this.stopped) return;
    await this.d.writer.run({ op: 'finish', complete });
    this.lastPass = started;
  }

  /** The index keeps each conversation under its `key` (its path, on the Mac). */
  private async file(f: Conversation | SubagentConversation, known: FileState | null): Promise<void> {
    const agent = 'agentType' in f ? f.agentType ?? 'agent' : null;
    const bad = this.troubled.get(f.key);
    if (bad !== undefined) { if (bad === f.size) return; this.troubled.delete(f.key); }
    let st = known;
    // Same size and not touched since the last pass: nothing new. Touched with the same size may be
    // a rewritten file: readFrom below compares its identity.
    if (st && st.offset === f.size && f.mtimeMs < this.lastPass) return;
    let cwd = st?.cwd ?? null;
    const add = async (end: number, fileId: string, lines: string[], reset: boolean): Promise<boolean> => {
      const r = (await this.d.writer.run({ op: 'add', path: f.key, sessionId: f.sessionId, cwd, end, fileId, lines, agent, reset })) as AddResult;
      if (!r) return true;
      // Something in it the index would not take: only this file waits (until it changes); the pass goes on.
      console.error(`index: ${f.key}: ${r.skipped}; left out until it changes`);
      this.troubled.set(f.key, f.size);
      return false;
    };
    if (!st) {
      cwd = await this.d.reader.firstCwd(f).catch(() => null);
      if (cwd && this.d.skip(cwd)) { await add(f.size, 'skipped', [], false); return; }
    }
    if (st?.id === 'skipped') return;
    const slice = this.d.slice ?? 2 * 1024 * 1024;
    let reset = false;
    for (;;) {
      if (this.stopped) return;
      const offset = st?.offset ?? 0;
      const r = await this.d.reader.readFrom(f, offset, slice);
      // Replaced or shrunk (a rewritten transcript): start it again; what it had goes with the next write.
      if (st && (r.id !== st.id || r.size < st.offset)) { st = null; reset = true; continue; }
      if (r.end === offset) { if (reset) await add(r.end, r.id, [], true); return; }
      if (!(await add(r.end, r.id, r.lines, reset))) return;
      reset = false;
      st = { offset: r.end, id: r.id, sessionId: f.sessionId, cwd };
    }
  }
}
