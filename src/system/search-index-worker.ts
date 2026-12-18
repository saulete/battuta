import { SearchIndex, SearchIndexReader, damaged } from './search-index.ts';
import { WorkerHost, type WorkerContext } from './worker-host.ts';
import { extract } from './transcript-lines.ts';

/**
 * The conversations' index (spec 6) in two worker threads, through WorkerHost, so the
 * server's thread never parses a transcript, writes the index or runs a query:
 *
 * - the **writer** takes what the reader door read (whole lines of a transcript, from a position),
 *   turns them into messages and tokens (`extract`) and writes them; it also prunes the files that
 *   are gone and ends each pass (space given back, log emptied). One slice of one file per task, so
 *   a file that takes too long or kills the worker is named (`item`) and left out.
 * - the **searcher** runs the searches and Uso's reading, on its own connection: a search never
 *   waits for a slice being written, nor for the writer to start again after a failure.
 *
 * Transcripts are never opened here: lines come from the reader door (core/conversation-reader.ts),
 * as the main thread read them. The index's file comes from wiring, in `workerData`. The thread's
 * entry is search-index-thread.ts (this module has no side effects, so a test's worker can reuse it).
 */
export type WriteTask =
  | { op: 'open' }
  | { op: 'states' }
  | { op: 'add'; path: string; sessionId: string; cwd: string | null; end: number; fileId: string; lines: string[]; agent: string | null; reset: boolean }
  | { op: 'prune'; present: string[] }
  /** `complete`: the pass listed the conversations (an empty listing it could not read does not make the index built). */
  | { op: 'finish'; complete: boolean };
export type ReadTask = { op: 'search'; text: string; limit: number } | { op: 'usage'; since: number } | { op: 'usage-totals'; since: number } | { op: 'stats' };

/** What an `add` answers: null when written; `skipped` when this file could not be (and why). */
export type AddResult = null | { skipped: string };

export interface SearchWorkerData { kind: 'search-write' | 'search-read'; file: string }

export interface ConversationIndexOptions {
  /** Tests: another worker module (that crashes on purpose) and shorter waits. */
  url?: URL;
  searchTimeoutMs?: number;
  backoff?: { baseMs: number; maxMs: number };
}

/** The two hosts of one index file. */
export function conversationIndexHosts(file: string, o: ConversationIndexOptions = {}): { writer: WorkerHost<WriteTask, unknown>; searcher: WorkerHost<ReadTask, unknown> } {
  const url = o.url ?? new URL('./search-index-thread.ts', import.meta.url);
  return {
    // A slice is at most a few MB of lines: one that takes a minute is stuck, and its file is left out.
    writer: new WorkerHost<WriteTask, unknown>({
      url, workerData: { kind: 'search-write', file } satisfies SearchWorkerData, resourceLimits: { maxOldGenerationSizeMb: 1024 }, itemTimeoutMs: 60_000,
      ...(o.backoff ? { backoff: o.backoff } : {}),
    }),
    // A search over its limit stops its worker: the page says so and offers to try again.
    searcher: new WorkerHost<ReadTask, unknown>({
      url, workerData: { kind: 'search-read', file } satisfies SearchWorkerData, resourceLimits: { maxOldGenerationSizeMb: 512 },
      itemTimeoutMs: o.searchTimeoutMs ?? 10_000, taskTimeoutMs: o.searchTimeoutMs ?? 10_000, backoff: o.backoff ?? { baseMs: 500, maxMs: 30_000 },
    }),
  };
}

/** The writer's side: one connection, open from a pass's first task to its end. */
export function writer(file: string): { handle: (t: WriteTask, ctx: WorkerContext) => Promise<unknown>; close: () => void } {
  let db: SearchIndex | null = null;
  const conn = () => (db ??= new SearchIndex(file));
  const close = () => { db?.close(); db = null; };
  const once = (t: WriteTask, ctx: WorkerContext): unknown => {
    switch (t.op) {
      case 'open': conn(); return null;
      case 'states': return conn().states();
      case 'prune': return conn().prune(t.present);
      case 'finish': conn().finish(t.complete); close(); return null;
      case 'add': {
        ctx.item(t.path);
        try {
          // A subagent's own file is all sidechain: its tokens count, its words are not searched.
          const x = extract(t.lines, t.agent !== null);
          conn().add(t.path, t.sessionId, t.cwd, t.end, t.fileId, t.agent === null ? x.msgs : [], x.usage, t.agent, t.reset);
        } catch (e) {
          // The index itself is broken: handled below, for every task.
          if (damaged(e)) throw e;
          // Something in this file SQLite will not take (its slice was rolled back): only this file is
          // left out (until it changes), and the pass goes on with the rest.
          return { skipped: e instanceof Error ? e.message : String(e) } satisfies AddResult;
        } finally {
          ctx.idle();
        }
        return null;
      }
    }
  };
  const handle = async (t: WriteTask, ctx: WorkerContext): Promise<unknown> => {
    try {
      return once(t, ctx);
    } catch (e) {
      // A damaged index is deleted and made again: this pass ends, the next one builds it anew.
      if (damaged(e) && file !== ':memory:') {
        console.error('index.sqlite damaged, building it again:', e instanceof Error ? e.message : e);
        close();
        SearchIndex.remove(file);
        conn();
      }
      throw e;
    }
  };
  return { handle, close };
}

/** The searcher's side. */
export function searcher(file: string): { handle: (t: ReadTask) => Promise<unknown>; close: () => void } {
  const r = new SearchIndexReader(file);
  return {
    handle: async (t) => (t.op === 'search' ? r.search(t.text, t.limit) : t.op === 'usage' ? r.usageSince(t.since) : t.op === 'usage-totals' ? r.usageTotalsSince(t.since) : r.stats()),
    close: () => r.close(),
  };
}
