import { createHash } from 'node:crypto';
import { STORE_QUERY_LIMIT_MAX, STORE_QUERY_OFFSET_MAX, type StoreScope } from '../data-store.ts';
import type { OutputLedger, SeriesClaim } from './step-files.ts';
import type { FlowRecords } from './store-state.ts';

/**
 * What a routine wrote in the project, kept in the data store (`flow.outputs`), so Battuta replaces
 * only its own files after a restart too (plan of Flujos, §2, «Lo que sale»): a file there that this
 * routine did not write, or that changed since, is the person's. A claim is made before the file is
 * written; the newest few per path are kept, which covers a write that was claimed and then cut.
 */

/** Claims kept per routine and path: the file now, and one claimed but not written yet. */
export const OUTPUT_CLAIMS_KEPT = 3;

const id = (routine: string, path: string, sha256: string) => `o${createHash('sha256').update(`${routine}\0${path}\0${sha256}`).digest('hex').slice(0, 40)}`;

export class StoreLedger implements OutputLedger {
  readonly #r: FlowRecords;
  readonly #routine: string;
  readonly #scope: StoreScope;
  readonly #now: () => number;

  constructor(r: FlowRecords, o: { routine: string; scope: StoreScope; now?: () => number }) {
    this.#r = r;
    this.#routine = o.routine;
    this.#scope = o.scope;
    this.#now = o.now ?? Date.now;
  }

  #ctx() { return this.#r.ctx({ kind: 'automation', id: this.#routine }); }

  async owns(path: string, sha256: string): Promise<boolean> {
    return !!(await this.#r.get(this.#ctx(), 'flow.outputs', id(this.#routine, path, sha256)));
  }

  async slotted(slot: string): Promise<string | null> {
    const got = await this.#r.find(this.#ctx(), 'flow.outputs', { where: [{ field: 'routine', op: 'eq', value: this.#routine }, { field: 'slot', op: 'eq', value: slot }], order: [{ field: 'at', desc: true }], limit: 1 });
    return got[0] ? String(got[0].data.path) : null;
  }

  async claim(path: string, sha256: string, slot?: string, series?: string, run?: string, rel?: string): Promise<void> {
    const ctx = this.#ctx();
    const at = this.#now();
    const rid = id(this.#routine, path, sha256);
    // The run the file belongs to, also when it is not part of a series: «Dejó» of that run lists it;
    // `rel`, its path inside the folder chosen, so that list can say the subfolder.
    const tags = { ...(slot ? { slot } : {}), ...(series ? { series } : {}), ...(run ? { run } : {}), ...(rel ? { rel } : {}) };
    // Claimed again: it becomes the newest, so trimming never drops the file that is there now.
    await this.#r.write(ctx, [
      { op: 'insert', space: 'flow.outputs', ifExists: 'ignore', records: [{ id: rid, scope: this.#scope, data: { routine: this.#routine, path, sha256, at, ...tags } }] },
      { op: 'update', space: 'flow.outputs', id: rid, data: { at, ...tags } },
      { op: 'trim', space: 'flow.outputs', trim: { where: [{ field: 'routine', op: 'eq', value: this.#routine }, { field: 'path', op: 'eq', value: path }], keep: OUTPUT_CLAIMS_KEPT, order: [{ field: 'at', desc: true }] } },
    ], async () => (await this.#r.get(ctx, 'flow.outputs', rid))?.data.at === at);
  }

  async ever(path: string): Promise<boolean> {
    return (await this.#r.count(this.#ctx(), 'flow.outputs', [{ field: 'routine', op: 'eq', value: this.#routine }, { field: 'path', op: 'eq', value: path }])) > 0;
  }

  async *seriesClaims(series: string): AsyncIterable<SeriesClaim> {
    // A page at a time, newest first: the caller stops once it has seen enough.
    for (let offset = 0; offset <= STORE_QUERY_OFFSET_MAX; offset += STORE_QUERY_LIMIT_MAX) {
      const rows = await this.#r.find(this.#ctx(), 'flow.outputs', { where: [{ field: 'routine', op: 'eq', value: this.#routine }, { field: 'series', op: 'eq', value: series }], order: [{ field: 'at', desc: true }, { field: 'id' }], limit: STORE_QUERY_LIMIT_MAX, offset });
      for (const r of rows) yield { path: String(r.data.path), sha256: String(r.data.sha256), run: typeof r.data.run === 'string' && r.data.run ? r.data.run : null };
      if (rows.length < STORE_QUERY_LIMIT_MAX) return;
    }
  }

  async forget(path: string): Promise<void> {
    const ctx = this.#ctx();
    const rows = await this.#r.find(ctx, 'flow.outputs', { where: [{ field: 'routine', op: 'eq', value: this.#routine }, { field: 'path', op: 'eq', value: path }], limit: 100 });
    if (rows.length) await this.#r.batch(ctx, [{ op: 'delete', space: 'flow.outputs', ids: rows.map((r) => r.id) }]);
  }
}
