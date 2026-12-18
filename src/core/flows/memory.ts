import type { StoreOp, StoreRecord, StoreScope } from '../data-store.ts';
import { json, memoryId, parse } from './store-keys.ts';
import { storeText, type FlowRecords } from './store-state.ts';

/**
 * What a flow remembers between runs (`estado`): the split and the steps at the end of a run read it
 * as `estado.json`, and the last end step that leaves `estado` writes the next one. It is one JSON
 * object per routine, and its last ten changes are kept so the person can go back.
 *
 * A new version is a row of its own (`flow.memory`), never an overwrite: a run cut by a restart, or
 * a person going back, always finds the one that was there before. Saving the same object again is a
 * duplicate and leaves no row, so the ten kept are ten changes and not ten identical runs.
 */

/** The newest versions kept: the one in force and the ten before it. */
export const MEMORY_KEPT = 11;

/** What the routine's memory is now, for the flow's Ajustes: empty, never absent. */
export interface FlowMemoryView {
  estado: Record<string, unknown>;
  /** When it was last saved; null for one that no run has written yet. */
  at: number | null;
  /** There is an earlier version to go back to. */
  canGoBack: boolean;
}

const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

export class FlowMemory {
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

  async #rows(limit = MEMORY_KEPT): Promise<StoreRecord[]> {
    return this.#r.find(this.#ctx(), 'flow.memory', {
      where: [{ field: 'routine', op: 'eq', value: this.#routine }],
      order: [{ field: 'seq', desc: true }], limit,
    });
  }

  async view(): Promise<FlowMemoryView> {
    const rows = await this.#rows(2);
    const newest = rows[0];
    const value = newest ? parse<unknown>(newest.data.estado, {}) : {};
    return {
      estado: isObject(value) ? value : {},
      at: newest ? Number(newest.data.at ?? newest.createdAt) : null,
      canGoBack: rows.length > 1,
    };
  }

  /** The memory a run starts with: what is saved now, or `{}`. */
  async current(): Promise<Record<string, unknown>> {
    return (await this.view()).estado;
  }

  /**
   * The rows that keep `estado` as the newest version and trim the ones past the ten before it, or
   * none when it is the one already in force. Its own write, or the same batch that closes the run
   * that left it (runner.ts): the run is never marked done without the memory it left.
   */
  async versionOps(estado: Record<string, unknown>): Promise<{ ops: StoreOp[]; id: string | null }> {
    // The same text the store takes: a step's output may carry what it refuses (a NUL, half a character).
    const text = storeText(json(estado));
    const newest = (await this.#rows(1))[0];
    if (newest && String(newest.data.estado ?? '') === text) return { ops: [], id: null };
    // A number of its own, one more each time: two versions in the same millisecond still have an order.
    const seq = Number(newest?.data.seq ?? 0) + 1;
    const at = this.#now();
    const id = memoryId(this.#routine, seq, text);
    return {
      id,
      ops: [
        { op: 'insert', space: 'flow.memory', ifExists: 'ignore', records: [{ id, scope: this.#scope, data: { routine: this.#routine, estado: text, at, seq } }] },
        { op: 'trim', space: 'flow.memory', trim: { where: [{ field: 'routine', op: 'eq', value: this.#routine }], keep: MEMORY_KEPT, order: [{ field: 'seq', desc: true }] } },
      ],
    };
  }

  /** Keeps `estado` as the newest version, unless it is the one already in force; trims to the kept ones. */
  async save(estado: Record<string, unknown>): Promise<void> {
    const { ops, id } = await this.versionOps(estado);
    if (!ops.length) return;
    const ctx = this.#ctx();
    await this.#r.write(ctx, ops, async () => !!(await this.#r.get(ctx, 'flow.memory', id!)));
  }

  /** «Empezar de cero»: the empty object, as one more version (the one before stays, to go back to). */
  async reset(): Promise<void> {
    await this.save({});
  }

  /** «Volver a la anterior»: drops the version in force; false when there is none before it. */
  async back(): Promise<boolean> {
    const rows = await this.#rows(2);
    if (rows.length < 2) return false;
    await this.#r.batch(this.#ctx(), [{ op: 'delete', space: 'flow.memory', ids: [rows[0]!.id] }]);
    return true;
  }
}
