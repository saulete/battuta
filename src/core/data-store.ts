import { randomUUID } from 'node:crypto';
import {
  DataStoreError, checkContext, checkCount, checkQuery, checkRecordData, checkScope, checkSpaceSpec, checkTrim, checkWhere,
  STORE_BATCH_BYTES_MAX, STORE_BATCH_OPS_MAX, STORE_BATCH_ROWS_MAX, STORE_IDS_MAX, STORE_INSERT_ROWS_MAX, type DataStoreErrorCode,
  type StoreContext, type StoreCount, type StoreNewRecord, type StoreOp, type StoreQuery, type StoreRecord,
  type StoreResult, type StoreFilter, type StoreSpaceSpec, type StoreTrim, type StoreValue,
} from '../shared/data-store.ts';

export * from '../shared/data-store.ts';

/**
 * The one door to the data store (spec 6): every module, routine and app asks here, never the base.
 * `kind` is the engine the person's installation uses; `backups` says who copies its data (this
 * Battuta for SQLite, whoever administers a Postgres). `snapshot` exists only when `backups` is
 * `core`.
 *
 * A write is one batch: the engine runs all of it in one transaction, so a batch is the unit that
 * Postgres and the future undo share. `insert`, `find`, `count`, `update`, `delete` and `trim` are
 * one-op batches. A batch of reads only may go to a reader.
 */
export interface DataStore {
  readonly kind: 'sqlite' | 'postgres';
  readonly backups: 'core' | 'admin';
  open(spec: StoreSpaceSpec): Promise<void>;
  insert(ctx: StoreContext, space: string, records: StoreNewRecord[], opts?: { ifExists?: 'error' | 'ignore' }): Promise<string[]>;
  find(ctx: StoreContext, space: string, query?: StoreQuery): Promise<StoreRecord[]>;
  count(ctx: StoreContext, space: string, count?: StoreCount): Promise<number>;
  update(ctx: StoreContext, space: string, id: string, data: Record<string, StoreValue>): Promise<void>;
  delete(ctx: StoreContext, space: string, ids: string[]): Promise<number>;
  trim(ctx: StoreContext, space: string, trim: StoreTrim): Promise<number>;
  batch(ctx: StoreContext, ops: StoreOp[]): Promise<StoreResult[]>;
  /** A private, coherent copy without rebuild spaces; only when `backups` is `core`. */
  snapshot?(to: string): Promise<boolean>;
  /**
   * Folds the write-ahead log into the file and empties it now (an erase that must not wait for the
   * store to close). False when a reader kept it from emptying; absent where the base is someone
   * else's to look after (Postgres: whoever administers it).
   */
  checkpoint?(): Promise<boolean>;
  /** The last open that failed (a newer format, for instance), for the page that uses the store. */
  error?(): DataStoreErrorCode | null;
  close(): Promise<void>;
}

/**
 * What every caller gets, local or from an extension: the context and every op are checked here
 * (not by an engine), ids are made here, and records that come back are checked to be the person's.
 * An engine never decides whose a row is.
 */
export class GuardedDataStore implements DataStore {
  readonly kind: 'sqlite' | 'postgres';
  readonly backups: 'core' | 'admin';
  private readonly specs = new Map<string, StoreSpaceSpec>();
  private readonly inner: DataStore;
  private readonly owner: { id: string; name: string } | null;
  private lastError: DataStoreErrorCode | null = null;
  /** Only where the engine folds its own log: a caller tells by its presence who looks after the base. */
  readonly checkpoint?: () => Promise<boolean>;

  constructor(inner: DataStore, owner?: { id: string; name: string }) {
    for (const m of ['open', 'insert', 'find', 'count', 'update', 'delete', 'trim', 'batch', 'close'] as const) {
      if (typeof (inner as unknown as Record<string, unknown>)[m] !== 'function') throw new DataStoreError('engine', `the store has no ${m}`);
    }
    if (inner.kind !== 'sqlite' && inner.kind !== 'postgres') throw new DataStoreError('engine', 'the store has no engine');
    if (inner.backups !== 'core' && inner.backups !== 'admin') throw new DataStoreError('engine', 'the store does not say who copies it');
    if (inner.backups === 'core' && typeof inner.snapshot !== 'function') throw new DataStoreError('engine', 'a store copied here needs snapshot');
    this.inner = inner;
    if (typeof inner.checkpoint === 'function') this.checkpoint = () => inner.checkpoint!();
    this.kind = inner.kind;
    this.backups = inner.backups;
    this.owner = owner ?? null;
  }

  async open(spec: StoreSpaceSpec): Promise<void> {
    const checked = checkSpaceSpec(spec);
    try {
      await this.inner.open(checked);
      this.lastError = null;
    } catch (e) {
      this.lastError = e instanceof DataStoreError ? e.code : 'engine';
      throw e;
    }
    this.specs.set(checked.name, checked);
  }

  error(): DataStoreErrorCode | null { return this.lastError; }

  private spec(space: string): StoreSpaceSpec {
    const s = this.specs.get(space);
    if (!s) throw new DataStoreError('bad-space', `the space ${space} was not opened`);
    return s;
  }

  private record(r: StoreRecord, ctx: StoreContext): StoreRecord {
    if (!r || typeof r !== 'object' || r.owner !== ctx.person.id) throw new DataStoreError('engine', 'a record of another person came back');
    return r;
  }

  private result(r: StoreResult, ctx: StoreContext): StoreResult {
    if (r && typeof r === 'object' && 'records' in r) for (const x of r.records) this.record(x, ctx);
    return r;
  }

  async insert(ctx: StoreContext, space: string, records: StoreNewRecord[], opts: { ifExists?: 'error' | 'ignore' } = {}): Promise<string[]> {
    const r = await this.batch(ctx, [{ op: 'insert', space, records, ...(opts.ifExists ? { ifExists: opts.ifExists } : {}) }]);
    const x = r[0];
    if (!x || !('ids' in x)) throw new DataStoreError('engine', 'insert gave no ids');
    return x.ids;
  }

  async find(ctx: StoreContext, space: string, query?: StoreQuery): Promise<StoreRecord[]> {
    const r = await this.batch(ctx, [{ op: 'find', space, ...(query ? { query } : {}) }]);
    const x = r[0];
    if (!x || !('records' in x)) throw new DataStoreError('engine', 'find gave no records');
    return x.records;
  }

  async count(ctx: StoreContext, space: string, count?: StoreCount): Promise<number> {
    const r = await this.batch(ctx, [{ op: 'count', space, ...(count ? { count } : {}) }]);
    const x = r[0];
    if (!x || !('count' in x)) throw new DataStoreError('engine', 'count gave no number');
    return x.count;
  }

  async update(ctx: StoreContext, space: string, id: string, data: Record<string, StoreValue>): Promise<void> {
    const r = await this.batch(ctx, [{ op: 'update', space, id, data }]);
    if (!r[0] || !('updated' in r[0])) throw new DataStoreError('engine', 'update gave no answer');
  }

  async delete(ctx: StoreContext, space: string, ids: string[]): Promise<number> {
    const r = await this.batch(ctx, [{ op: 'delete', space, ids }]);
    const x = r[0];
    if (!x || !('deleted' in x)) throw new DataStoreError('engine', 'delete gave no number');
    return x.deleted;
  }

  async trim(ctx: StoreContext, space: string, trim: StoreTrim): Promise<number> {
    const r = await this.batch(ctx, [{ op: 'trim', space, trim }]);
    const x = r[0];
    if (!x || !('removed' in x)) throw new DataStoreError('engine', 'trim gave no number');
    return x.removed;
  }

  async batch(input: StoreContext, ops: StoreOp[]): Promise<StoreResult[]> {
    const checkedContext = checkContext(input);
    if (this.owner && checkedContext.person.id !== this.owner.id) throw new DataStoreError('bad-context', 'another person');
    const ctx: StoreContext = this.owner ? { ...checkedContext, person: { ...this.owner } } : checkedContext;
    if (!Array.isArray(ops) || ops.length < 1 || ops.length > STORE_BATCH_OPS_MAX) throw new DataStoreError('too-many', 'bad number of operations');
    let rows = 0;
    let bytes = 0;
    const countBytes = (data: Record<string, StoreValue>): void => {
      for (const v of Object.values(data)) if (typeof v === 'string') bytes += Buffer.byteLength(v, 'utf8');
    };
    const checked: StoreOp[] = ops.map((op) => {
      if (!op || typeof op !== 'object') throw new DataStoreError('bad-value', 'bad operation');
      const spec = this.spec(op.space);
      switch (op.op) {
        case 'insert': {
          if (!Array.isArray(op.records) || op.records.length > STORE_INSERT_ROWS_MAX) throw new DataStoreError('too-many', 'bad number of records');
          rows += op.records.length;
          const records = op.records.map((r) => {
            if (!r || typeof r !== 'object') throw new DataStoreError('bad-value', 'bad record');
            const id = r.id ?? randomUUID();
            if (typeof id !== 'string' || id.length < 8 || id.length > 100 || /[\u0000-\u001f\u007f]/.test(id)) throw new DataStoreError('bad-value', 'bad id');
            const scope = checkScope(r.scope);
            const data = checkRecordData(spec, r.data);
            countBytes(data);
            return { id, scope, data };
          });
          if (op.ifExists !== undefined && op.ifExists !== 'error' && op.ifExists !== 'ignore') throw new DataStoreError('bad-value', 'bad ifExists');
          return { op: 'insert', space: op.space, records, ...(op.ifExists ? { ifExists: op.ifExists } : {}) };
        }
        case 'update': {
          if (typeof op.id !== 'string' || !op.id || /[\u0000-\u001f\u007f]/.test(op.id)) throw new DataStoreError('bad-value', 'bad id');
          const data = checkRecordData(spec, op.data, true);
          countBytes(data);
          return { op: 'update', space: op.space, id: op.id, data };
        }
        case 'delete': {
          if (!Array.isArray(op.ids) || op.ids.length > STORE_IDS_MAX) throw new DataStoreError('too-many', 'bad ids');
          if (op.ids.some((i) => typeof i !== 'string' || !i || /[\u0000-\u001f\u007f]/.test(i))) throw new DataStoreError('bad-value', 'bad ids');
          return { op: 'delete', space: op.space, ids: [...new Set(op.ids)] };
        }
        case 'trim': return { op: 'trim', space: op.space, trim: checkTrim(spec, op.trim) };
        case 'find': return { op: 'find', space: op.space, query: checkQuery(spec, op.query) };
        case 'count': return { op: 'count', space: op.space, count: checkCount(spec, op.count) };
        default: return badOp();
      }
    });
    if (rows > STORE_BATCH_ROWS_MAX) throw new DataStoreError('too-many', 'too many records in one batch');
    if (bytes > STORE_BATCH_BYTES_MAX) throw new DataStoreError('too-many', 'too many bytes in one batch');
    const out = await this.inner.batch(ctx, checked);
    if (!Array.isArray(out) || out.length !== checked.length) throw new DataStoreError('engine', 'the store answered another number of operations');
    return out.map((r) => this.result(r, ctx));
  }

  snapshot(to: string): Promise<boolean> {
    if (!this.inner.snapshot) throw new DataStoreError('unavailable', 'this store does not copy its data here');
    return this.inner.snapshot(to);
  }

  close(): Promise<void> { return this.inner.close(); }
}

const badOp = (): never => { throw new DataStoreError('bad-value', 'unknown operation'); };

/** Wraps what an extension gave: validation and the owner are the core's, never the engine's. */
export function guardDataStore(inner: DataStore, owner?: { id: string; name: string }): DataStore { return new GuardedDataStore(inner, owner); }
