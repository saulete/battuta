import { posix } from 'node:path';
import type { DocPassTask, DocPassResult } from '../system/doc-index-worker.ts';
import type { DocMatch, DocStats } from '../system/doc-index.ts';
import { WorkerFailure } from '../system/worker-host.ts';
import type { DocHit, DocsStatusView } from '../shared/api.ts';

/**
 * Documental (spec 6): search inside the projects' documents. This part decides
 * which folders (the known projects', without the scratchpads, as for the conversations'
 * index), runs the passes in the worker (doc-index-worker.ts, through WorkerHost) and turns what
 * the index finds into hits of a project. Each pass only reads what changed since the last one (by
 * size and time); what is gone, now excluded, or of a project that was removed leaves the index.
 *
 * A document that takes too long or stops the worker is named by the host: the pass starts again
 * (after the host's wait) with that one kept as left out, so one bad file never stops the others.
 */
export interface DocSearchDeps {
  host: { run(task: DocPassTask): Promise<DocPassResult>; pause(): Promise<void>; stop(): Promise<void> };
  reader: { search(text: string, limit: number): DocMatch[]; stats(): DocStats; close(): void };
  /** The known projects. */
  projects: () => Promise<{ id: string; path: string; exists: boolean }[]>;
  /** Folders never indexed (the scratchpads). */
  skip: (path: string) => boolean;
  /** The module is on. */
  on: () => boolean;
  /** The rest of each pass's task: the index file, the hidden git, the environment, the forbidden places. */
  task: Omit<DocPassTask, 'roots' | 'skip'>;
  /** Tries in one pass after a document is left out (each one leaves one out). */
  maxRetries?: number;
  /** After each whole pass: the projects the system did not let it read. */
  denied?: (denied: string[]) => void;
}

export class DocSearch {
  private readonly d: DocSearchDeps;
  private running: Promise<void> | null = null;
  /** The one pass asked for while another ran, shared by every call meanwhile. */
  private next: Promise<void> | null = null;
  private stopped = false;
  /** Documents to keep as left out in the next pass, until one ends well. */
  private readonly skips = new Map<string, string>();
  private known = new Map<string, string>();
  private knownAt = 0;
  last: { at: number; result: DocPassResult } | null = null;

  constructor(d: DocSearchDeps) {
    this.d = d;
  }

  /**
   * One pass that sees what changed up to this call. A pass reads from its first step (the project
   * list), so a call while one runs gets one pass more, after it, shared by every call meanwhile:
   * never a queue, never two at once. Nothing while the module is off; once stopped or off, a pass
   * asked for meanwhile ends without running.
   */
  pass(): Promise<void> {
    if (this.stopped || !this.d.on()) return Promise.resolve();
    if (!this.running) {
      this.running = this.run().finally(() => { this.running = null; });
      return this.running;
    }
    // A pass someone started once the current one ended also began after every waiting call: it serves them.
    this.next ??= this.running.catch(() => {}).then(() => { this.next = null; return this.running ?? this.pass(); });
    return this.next;
  }

  idle(): Promise<void> {
    return this.next ?? this.running ?? Promise.resolve();
  }

  private remember(list: { id: string; path: string }[]): void {
    this.known = new Map(list.map((p) => [p.path, p.id]));
    this.knownAt = Date.now();
  }

  private async run(): Promise<void> {
    let list: { id: string; path: string; exists: boolean }[];
    // Projects not readable now: no pass, never a reason to forget what is kept.
    try { list = await this.d.projects(); } catch { return; }
    this.remember(list);
    // Also the ones not on disk now (a disk not plugged in): the worker keeps what they had until
    // they are back or stop being projects. Only a project removed loses its rows.
    const roots = list.filter((p) => !this.d.skip(p.path)).map((p) => p.path);
    const tries = this.d.maxRetries ?? 20;
    for (let i = 0; i <= tries; i++) {
      if (this.stopped || !this.d.on()) return;
      try {
        const result = await this.d.host.run({ ...this.d.task, roots, skip: [...this.skips].map(([path, why]) => ({ path, why })) });
        // They are written down as left out now: until they change, never read again.
        if (!result.stopped) this.skips.clear();
        this.last = { at: Date.now(), result };
        // Only a whole pass says what stands: one cut short did not look at every folder.
        // Not after the module went off meanwhile: that cleared what it said.
        if (!result.stopped && this.d.on()) this.d.denied?.(result.denied ?? []);
        return;
      } catch (e) {
        // Only a document that was slow itself, or stopped the worker, is left out. A pass over its own
        // limit (`task-timeout`) may have been slow walking a folder: no document is blamed, and the
        // next pass tries again.
        if (e instanceof WorkerFailure && (e.kind === 'timeout' || e.kind === 'crash') && e.item) {
          console.error(`documents: ${e.message}; left out`);
          this.skips.set(e.item, e.kind === 'timeout' ? 'timeout' : 'crashed');
          continue;
        }
        if (!(e instanceof WorkerFailure && e.kind === 'stopped')) console.error('documents:', e instanceof Error ? e.message : e);
        return;
      }
    }
  }

  /** The documents where every word appears, best first, of the projects known now. */
  async search(text: string, limit = 50): Promise<DocHit[]> {
    if (!this.d.on()) return [];
    if (Date.now() - this.knownAt > 30_000) { try { this.remember(await this.d.projects()); } catch { /* the last list */ } }
    const out: DocHit[] = [];
    for (const m of this.d.reader.search(text, limit * 2)) {
      const projectId = this.known.get(m.root);
      if (!projectId || this.d.skip(m.root)) continue;
      out.push({ projectId, projectPath: m.root, path: m.rel, name: posix.basename(m.rel), at: m.mtimeMs, snippet: m.snippet, hits: m.hits });
      if (out.length >= limit) break;
    }
    return out;
  }

  /** Estado: what the index takes, how many documents, and when the last pass ended. */
  status(): DocsStatusView {
    const s = this.d.reader.stats();
    return { bytes: s.bytes, documents: s.documents, skipped: s.skipped, lastPass: s.lastPass, running: this.running !== null };
  }

  /** The module was turned off: the worker goes (what is kept stays, as for every module). */
  async pause(): Promise<void> {
    await this.d.host.pause();
  }

  async stop(): Promise<void> {
    this.stopped = true;
    await this.d.host.stop();
    await this.idle().catch(() => {});
    this.d.reader.close();
  }
}
