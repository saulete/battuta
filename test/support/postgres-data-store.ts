import pg from 'pg';
import { createHash } from 'node:crypto';
import {
  DataStoreError, STORE_ADDITIVE_LEVEL, STORE_FORMAT_VERSION, storeFieldType,
  type DataStore, type StoreContext, type StoreFieldType, type StoreFilter, type StoreNewRecord, type StoreOp,
  type StoreOrder, type StoreRecord, type StoreResult, type StoreScope, type StoreSpaceSpec, type StoreValue,
} from '../../src/core/data-store.ts';

/**
 * A reference Postgres engine for the common battery: test-only, because the multi-person layer
 * brings its own engine outside this repository. It uses the same spaces, columns, owners, scopes
 * and batches; the core never imports it, and `pg` is a devDependency.
 */
const q = (n: string) => `"${n.replace(/"/g, '""')}"`;
const columnOf = (n: string) => n === 'createdAt' ? 'created_at' : n === 'updatedAt' ? 'updated_at' : n;
const tableFor = (space: string) => `t_${createHash('sha256').update(space).digest('hex').slice(0, 20)}`;
const FIXED = ['id', 'owner', 'actor_kind', 'actor_id', 'batch_id', 'scope_kind', 'scope_id', 'created_at', 'updated_at'];
const DECL: Record<StoreFieldType, string> = { text: 'TEXT', number: 'DOUBLE PRECISION', boolean: 'BOOLEAN', time: 'BIGINT' };

interface Loaded { spec: StoreSpaceSpec; table: string }

export class PostgresTestStore implements DataStore {
  readonly kind = 'postgres' as const;
  readonly backups = 'admin' as const;
  private readonly pool: pg.Pool;
  private readonly schema: string;
  private spaces = new Map<string, Loaded>();

  constructor(pool: pg.Pool, schema: string) {
    this.pool = pool;
    this.schema = schema;
  }

  private t(table: string): string { return `${q(this.schema)}.${q(table)}`; }

  async open(spec: StoreSpaceSpec): Promise<void> {
    const c = await this.pool.connect();
    try {
      await c.query(`CREATE SCHEMA IF NOT EXISTS ${q(this.schema)}`);
      await c.query(`CREATE TABLE IF NOT EXISTS ${this.t('_store_meta')} (k TEXT PRIMARY KEY, v TEXT NOT NULL)`);
      await c.query(`CREATE TABLE IF NOT EXISTS ${this.t('_store_spaces')} (name TEXT PRIMARY KEY, table_name TEXT NOT NULL UNIQUE,
        rebuild BOOLEAN NOT NULL DEFAULT FALSE, format_version INTEGER NOT NULL, additive_level INTEGER NOT NULL, spec TEXT NOT NULL)`);
      const format = await c.query(`SELECT v FROM ${this.t('_store_meta')} WHERE k = 'format_version'`);
      if (!format.rowCount) {
        await c.query(`INSERT INTO ${this.t('_store_meta')} (k, v) VALUES ('format_version', $1), ('additive_level', $2)`, [String(STORE_FORMAT_VERSION), String(STORE_ADDITIVE_LEVEL)]);
      } else if (Number(format.rows[0].v) !== STORE_FORMAT_VERSION) {
        throw new DataStoreError('schema', 'the data store has another format');
      }
      const row = await c.query(`SELECT table_name, format_version FROM ${this.t('_store_spaces')} WHERE name = $1`, [spec.name]);
      if (row.rowCount && Number(row.rows[0].format_version) > STORE_FORMAT_VERSION) throw new DataStoreError('schema', 'the space was written by a newer Battuta');
      const table = row.rowCount ? String(row.rows[0].table_name) : tableFor(spec.name);
      const cols = ['id TEXT NOT NULL', 'owner TEXT NOT NULL', 'actor_kind TEXT NOT NULL', 'actor_id TEXT NOT NULL', 'batch_id TEXT',
        'scope_kind TEXT NOT NULL', 'scope_id TEXT', 'created_at BIGINT NOT NULL', 'updated_at BIGINT NOT NULL'];
      for (const [name, f] of Object.entries(spec.fields)) cols.push(`${q(name)} ${DECL[f.type]}`);
      await c.query(`CREATE TABLE IF NOT EXISTS ${this.t(table)} (${cols.join(', ')}, PRIMARY KEY (owner, id))`);
      const have = new Map((await c.query(`SELECT column_name, data_type FROM information_schema.columns WHERE table_schema = $1 AND table_name = $2`, [this.schema, table])).rows.map((x) => [String(x.column_name), String(x.data_type).toUpperCase()]));
      for (const name of FIXED) if (!have.has(name)) throw new DataStoreError('schema', `the table ${table} has no ${name}`);
      for (const [name, f] of Object.entries(spec.fields)) {
        const got = have.get(name);
        if (got === undefined) await c.query(`ALTER TABLE ${this.t(table)} ADD COLUMN ${q(name)} ${DECL[f.type]}`);
        else if (!sameType(got, f.type)) throw new DataStoreError('schema', `the field ${name} is ${got}, not ${DECL[f.type]}`);
      }
      await c.query(`CREATE INDEX IF NOT EXISTS ${q(`i_${table}_owner_scope`)} ON ${this.t(table)} (owner, scope_kind, scope_id)`);
      for (const [name, f] of Object.entries(spec.fields)) if (f.index) await c.query(`CREATE INDEX IF NOT EXISTS ${q(`i_${table}_${name}`)} ON ${this.t(table)} (${q(name)})`);
      await c.query(`INSERT INTO ${this.t('_store_spaces')} (name, table_name, rebuild, format_version, additive_level, spec) VALUES ($1, $2, $3, $4, $5, $6)
        ON CONFLICT (name) DO UPDATE SET rebuild = EXCLUDED.rebuild, format_version = EXCLUDED.format_version, additive_level = EXCLUDED.additive_level, spec = EXCLUDED.spec`,
      [spec.name, table, !!spec.rebuild, STORE_FORMAT_VERSION, STORE_ADDITIVE_LEVEL, JSON.stringify(spec)]);
      this.spaces.set(spec.name, { spec, table });
    } finally { c.release(); }
  }

  private async loaded(space: string): Promise<Loaded> {
    const hit = this.spaces.get(space);
    if (hit) return hit;
    const r = await this.pool.query(`SELECT table_name, rebuild, spec FROM ${this.t('_store_spaces')} WHERE name = $1`, [space]);
    if (!r.rowCount) throw new DataStoreError('bad-space', `the space ${space} was not opened`);
    const spec = JSON.parse(String(r.rows[0].spec)) as StoreSpaceSpec;
    const loaded = { spec: { ...spec, name: space, ...(r.rows[0].rebuild ? { rebuild: true } : {}) }, table: String(r.rows[0].table_name) };
    this.spaces.set(space, loaded);
    return loaded;
  }

  async batch(ctx: StoreContext, ops: StoreOp[]): Promise<StoreResult[]> {
    const c = await this.pool.connect();
    const write = ops.some((o) => o.op !== 'find' && o.op !== 'count');
    try {
      await c.query(write ? 'BEGIN' : 'BEGIN ISOLATION LEVEL REPEATABLE READ');
      const at = Date.now();
      const out: StoreResult[] = [];
      for (const op of ops) out.push(await this.apply(c, ctx, op, at));
      await c.query('COMMIT');
      return out;
    } catch (e) {
      await c.query('ROLLBACK').catch(() => {});
      throw e;
    } finally { c.release(); }
  }

  async insert(ctx: StoreContext, space: string, records: StoreNewRecord[], opts: { ifExists?: 'error' | 'ignore' } = {}): Promise<string[]> {
    const out = await this.batch(ctx, [{ op: 'insert', space, records, ...(opts.ifExists ? { ifExists: opts.ifExists } : {}) }]);
    return (out[0] as { ids: string[] }).ids;
  }
  async find(ctx: StoreContext, space: string, query?: import('../../src/core/data-store.ts').StoreQuery): Promise<StoreRecord[]> {
    const out = await this.batch(ctx, [{ op: 'find', space, ...(query ? { query } : {}) }]);
    return (out[0] as { records: StoreRecord[] }).records;
  }
  async count(ctx: StoreContext, space: string, count?: import('../../src/core/data-store.ts').StoreCount): Promise<number> {
    const out = await this.batch(ctx, [{ op: 'count', space, ...(count ? { count } : {}) }]);
    return (out[0] as { count: number }).count;
  }
  async update(ctx: StoreContext, space: string, id: string, data: Record<string, StoreValue>): Promise<void> { await this.batch(ctx, [{ op: 'update', space, id, data }]); }
  async delete(ctx: StoreContext, space: string, ids: string[]): Promise<number> {
    const out = await this.batch(ctx, [{ op: 'delete', space, ids }]);
    return (out[0] as { deleted: number }).deleted;
  }
  async trim(ctx: StoreContext, space: string, trim: import('../../src/core/data-store.ts').StoreTrim): Promise<number> {
    const out = await this.batch(ctx, [{ op: 'trim', space, trim }]);
    return (out[0] as { removed: number }).removed;
  }

  private async apply(c: pg.PoolClient, ctx: StoreContext, op: StoreOp, at: number): Promise<StoreResult> {
    const { spec, table } = await this.loaded(op.space);
    switch (op.op) {
      case 'insert': {
        const ids: string[] = [];
        const fields = Object.keys(spec.fields);
        const cols = ['id', 'owner', 'actor_kind', 'actor_id', 'batch_id', 'scope_kind', 'scope_id', 'created_at', 'updated_at', ...fields];
        for (const r of op.records) {
          const scope = r.scope;
          const vals = [r.id!, ctx.person.id, ctx.actor.kind, ctx.actor.id, ctx.batch ?? null, scope.kind, scope.kind === 'project' ? scope.id : null, at, at,
            ...fields.map((f) => r.data[f] ?? null)];
          try {
            const sql = `INSERT INTO ${this.t(table)} (${cols.map(q).join(', ')}) VALUES (${vals.map((_, i) => `$${i + 1}`).join(', ')})
              ${op.ifExists === 'ignore' ? 'ON CONFLICT (owner, id) DO NOTHING' : ''} RETURNING id`;
            const res = await c.query(sql, vals);
            if (res.rowCount === 1) ids.push(r.id!);
          } catch (e) {
            if ((e as { code?: string }).code === '23505') throw new DataStoreError('duplicate', 'the id is already there');
            throw e;
          }
        }
        return { ids };
      }
      case 'update': {
        const keys = Object.keys(op.data);
        if (!keys.length) throw new DataStoreError('bad-value', 'empty update');
        const vals = [...keys.map((k) => op.data[k]), at, op.id, ctx.person.id];
        const r = await c.query(`UPDATE ${this.t(table)} SET ${[...keys.map((k, i) => `${q(k)} = $${i + 1}`), `updated_at = $${keys.length + 1}`].join(', ')}
          WHERE id = $${keys.length + 2} AND owner = $${keys.length + 3}`, vals);
        if (r.rowCount !== 1) throw new DataStoreError('not-found', 'no such row');
        return { updated: true };
      }
      case 'delete': {
        if (!op.ids.length) return { deleted: 0 };
        const r = await c.query(`DELETE FROM ${this.t(table)} WHERE owner = $1 AND id = ANY($2::text[])`, [ctx.person.id, op.ids]);
        return { deleted: r.rowCount ?? 0 };
      }
      case 'trim': {
        const where = this.where(spec, ctx, op.trim.where, op.trim.scope, 1);
        const order = this.order(spec, op.trim.order);
        const r = await c.query(`DELETE FROM ${this.t(table)} WHERE id IN (SELECT id FROM ${this.t(table)}${where.sql} ORDER BY ${order} OFFSET ${op.trim.keep})`, where.args);
        return { removed: r.rowCount ?? 0 };
      }
      case 'find': {
        const query = op.query ?? { limit: 100, offset: 0 };
        const where = this.where(spec, ctx, query.where, query.scope, 1);
        const order = this.order(spec, query.order);
        const r = await c.query(`SELECT ${this.select(spec)} FROM ${this.t(table)}${where.sql} ORDER BY ${order} LIMIT ${query.limit} OFFSET ${query.offset}`, where.args);
        return { records: r.rows.map((x) => this.record(spec, x)) };
      }
      case 'count': {
        const where = this.where(spec, ctx, op.count?.where, op.count?.scope, 1);
        const r = await c.query(`SELECT count(*)::int AS n FROM ${this.t(table)}${where.sql}`, where.args);
        return { count: Number(r.rows[0].n) };
      }
    }
  }

  private select(spec: StoreSpaceSpec): string { return [...FIXED, ...Object.keys(spec.fields)].map(q).join(', '); }

  private where(spec: StoreSpaceSpec, ctx: StoreContext, filters: StoreFilter[] = [], scopes?: StoreScope[], start = 1): { sql: string; args: StoreValue[] } {
    const parts = [`owner = $1`];
    const args: StoreValue[] = [ctx.person.id];
    let n = start + 1;
    for (const f of filters) {
      const col = q(columnOf(f.field));
      const type = storeFieldType(spec, f.field)!;
      if (f.op === 'null') { parts.push(`${col} IS NULL`); continue; }
      if (f.op === 'not-null') { parts.push(`${col} IS NOT NULL`); continue; }
      if (f.op === 'in') {
        if (!f.value.length) { parts.push('FALSE'); continue; }
        parts.push(`${col} IN (${f.value.map(() => `$${n++}`).join(',')})`);
        args.push(...f.value);
        continue;
      }
      parts.push(`${col}${type === 'text' ? ' COLLATE "C"' : ''} ${f.op === 'eq' ? '=' : f.op === 'ne' ? '!=' : f.op === 'lt' ? '<' : f.op === 'le' ? '<=' : f.op === 'gt' ? '>' : '>='} $${n++}`);
      args.push(f.value as StoreValue);
    }
    if (scopes?.length) {
      const groups = scopes.map((s) => {
        if (s.kind === 'home') return `scope_kind = 'home'`;
        if (s.kind === 'all') return `scope_kind = 'all'`;
        const at = `$${n++}`;
        args.push(s.id);
        return `(scope_kind = 'project' AND scope_id = ${at})`;
      });
      parts.push(`(${groups.join(' OR ')})`);
    }
    return { sql: ` WHERE ${parts.join(' AND ')}`, args };
  }

  private order(spec: StoreSpaceSpec, order: StoreOrder[] = []): string {
    const all = [...order];
    if (!all.some((o) => o.field === 'id')) all.push({ field: 'id' });
    return all.map((o) => `${q(columnOf(o.field))}${storeFieldType(spec, o.field) === 'text' ? ' COLLATE "C"' : ''} ${o.desc ? 'DESC' : 'ASC'} NULLS LAST`).join(', ');
  }

  private record(spec: StoreSpaceSpec, r: Record<string, unknown>): StoreRecord {
    const data: Record<string, StoreValue> = {};
    for (const [name, f] of Object.entries(spec.fields)) {
      const v = r[name];
      data[name] = v === null || v === undefined ? null : f.type === 'boolean' ? v === true : f.type === 'time' || f.type === 'number' ? Number(v) : String(v);
    }
    const kind = String(r.scope_kind);
    const scope: StoreScope = kind === 'project' ? { kind: 'project', id: String(r.scope_id) } : kind === 'all' ? { kind: 'all' } : { kind: 'home' };
    return {
      id: String(r.id), owner: String(r.owner), actor: { kind: String(r.actor_kind) as StoreRecord['actor']['kind'], id: String(r.actor_id) },
      batch: r.batch_id === null || r.batch_id === undefined ? null : String(r.batch_id), scope,
      createdAt: Number(r.created_at), updatedAt: Number(r.updated_at), data,
    };
  }

  async close(): Promise<void> { await this.pool.end(); }
}

function sameType(got: string, want: StoreFieldType): boolean {
  if (want === 'text') return /TEXT|CHAR|CLOB/.test(got);
  if (want === 'boolean') return /BOOL/.test(got);
  if (want === 'time') return /BIGINT|INT/.test(got);
  return /DOUBLE|REAL|NUM|INT/.test(got);
}
