import { DatabaseSync } from 'node:sqlite';
import { chmodSync, mkdirSync, rmSync } from 'node:fs';
import { dirname } from 'node:path';
import { createHash } from 'node:crypto';
import {
  DataStoreError, STORE_ADDITIVE_LEVEL, STORE_FORMAT_VERSION, storeFieldType,
  type StoreContext, type StoreFieldType, type StoreFilter, type StoreNewRecord, type StoreOp, type StoreOrder,
  type StoreRecord, type StoreResult, type StoreScope, type StoreSpaceSpec, type StoreValue,
} from '../shared/data-store.ts';

/**
 * SQLite's side of the data store, run only inside its child process (spec 6): the schema and its
 * additive migrations, the rows, filters and trims, and the private snapshot. Nothing here decides
 * whose a row is: the context comes from the core and its owner is written as given.
 */
const FIXED = [
  'id', 'owner', 'actor_kind', 'actor_id', 'batch_id', 'scope_kind', 'scope_id', 'created_at', 'updated_at',
] as const;
const DECL: Record<StoreFieldType, string> = { text: 'TEXT', number: 'REAL', boolean: 'INTEGER', time: 'INTEGER' };
const q = (n: string) => `"${n.replace(/"/g, '""')}"`;
const columnOf = (n: string) => n === 'createdAt' ? 'created_at' : n === 'updatedAt' ? 'updated_at' : n;
const tableFor = (space: string) => `t_${createHash('sha256').update(space).digest('hex').slice(0, 20)}`;
interface Loaded { spec: StoreSpaceSpec; table: string }

export class SqliteDataEngine {
  readonly file: string;
  readonly readOnly: boolean;
  private db: DatabaseSync;
  private spaces = new Map<string, Loaded>();

  constructor(file: string, readOnly = false) {
    this.file = file;
    this.readOnly = readOnly;
    this.db = new DatabaseSync(file, readOnly ? { readOnly: true } : {});
    // The wait comes before the journal mode: opening WAL can find another connection and fail
    // without it.
    this.db.exec('PRAGMA busy_timeout = 5000; PRAGMA foreign_keys = ON;');
    // secure_delete: what is deleted is overwritten in the file, not only unlinked from its page (third
    // parties' data deleted from a project must not stay readable on the disk).
    if (!readOnly) this.db.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA secure_delete = ON;');
    if (!readOnly) for (const f of [file, `${file}-wal`, `${file}-shm`]) { try { chmodSync(f, 0o600); } catch { /* not there yet */ } }
  }

  /** Creates the space or adds what its spec has gained; never removes a column. */
  open(spec: StoreSpaceSpec): void {
    if (this.readOnly) throw new DataStoreError('engine', 'a reader cannot migrate');
    this.meta();
    const row = this.db.prepare('SELECT table_name, format_version FROM _store_spaces WHERE name = ?').get(spec.name) as { table_name: string; format_version: number } | undefined;
    if (row && Number(row.format_version) > STORE_FORMAT_VERSION) throw new DataStoreError('schema', 'the space was written by a newer Battuta');
    const table = row?.table_name ?? tableFor(spec.name);
    const cols = ['id TEXT NOT NULL', 'owner TEXT NOT NULL', 'actor_kind TEXT NOT NULL', 'actor_id TEXT NOT NULL', 'batch_id TEXT',
      'scope_kind TEXT NOT NULL', 'scope_id TEXT', 'created_at INTEGER NOT NULL', 'updated_at INTEGER NOT NULL'];
    for (const [name, f] of Object.entries(spec.fields)) cols.push(`${q(name)} ${DECL[f.type]}`);
    this.db.exec(`CREATE TABLE IF NOT EXISTS ${q(table)} (${cols.join(', ')}, PRIMARY KEY (owner, id))`);
    const have = new Map((this.db.prepare(`PRAGMA table_info(${q(table)})`).all() as { name: string; type: string }[]).map((c) => [c.name, c.type.toUpperCase()]));
    for (const name of FIXED) if (!have.has(name)) throw new DataStoreError('schema', `the table ${table} has no ${name}`);
    for (const [name, f] of Object.entries(spec.fields)) {
      const got = have.get(name);
      if (got === undefined) {
        this.db.exec(`ALTER TABLE ${q(table)} ADD COLUMN ${q(name)} ${DECL[f.type]}`);
      } else if (!sameType(got, f.type)) {
        throw new DataStoreError('schema', `the field ${name} is ${got}, not ${DECL[f.type]}`);
      }
    }
    this.db.exec(`CREATE INDEX IF NOT EXISTS ${q(`i_${table}_owner_scope`)} ON ${q(table)} (owner, scope_kind, scope_id)`);
    for (const [name, f] of Object.entries(spec.fields)) if (f.index) this.db.exec(`CREATE INDEX IF NOT EXISTS ${q(`i_${table}_${name}`)} ON ${q(table)} (${q(name)})`);
    this.db.prepare(`INSERT INTO _store_spaces (name, table_name, rebuild, format_version, additive_level, spec) VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT(name) DO UPDATE SET rebuild = excluded.rebuild, format_version = excluded.format_version, additive_level = excluded.additive_level, spec = excluded.spec`)
      .run(spec.name, table, spec.rebuild ? 1 : 0, STORE_FORMAT_VERSION, STORE_ADDITIVE_LEVEL, JSON.stringify(spec));
    this.spaces.set(spec.name, { spec, table });
  }

  private meta(): void {
    this.db.exec(`CREATE TABLE IF NOT EXISTS _store_meta (k TEXT PRIMARY KEY, v TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS _store_spaces (name TEXT PRIMARY KEY, table_name TEXT NOT NULL UNIQUE, rebuild INTEGER NOT NULL DEFAULT 0,
        format_version INTEGER NOT NULL, additive_level INTEGER NOT NULL, spec TEXT NOT NULL);`);
    const get = (k: string) => (this.db.prepare('SELECT v FROM _store_meta WHERE k = ?').get(k) as { v: string } | undefined)?.v;
    const format = get('format_version');
    if (format === undefined) {
      this.db.prepare('INSERT INTO _store_meta (k, v) VALUES (?, ?)').run('format_version', String(STORE_FORMAT_VERSION));
    } else if (!Number.isInteger(Number(format)) || Number(format) !== STORE_FORMAT_VERSION) {
      throw new DataStoreError('schema', 'the data store has another format');
    }
    const additive = get('additive_level');
    if (additive === undefined) {
      this.db.prepare('INSERT INTO _store_meta (k, v) VALUES (?, ?)').run('additive_level', String(STORE_ADDITIVE_LEVEL));
    } else if (!Number.isInteger(Number(additive))) {
      throw new DataStoreError('schema', 'the data store has no usable additive level');
    } else if (Number(additive) < STORE_ADDITIVE_LEVEL) {
      // A file from before this program: its level is brought up. A higher one is left as it is:
      // this program opens it and ignores the columns it does not know.
      this.db.prepare('UPDATE _store_meta SET v = ? WHERE k = ?').run(String(STORE_ADDITIVE_LEVEL), 'additive_level');
    }
  }

  private loaded(space: string): Loaded {
    const hit = this.spaces.get(space);
    if (hit) return hit;
    const row = this.db.prepare('SELECT table_name, rebuild, spec FROM _store_spaces WHERE name = ?').get(space) as { table_name: string; rebuild: number; spec: string } | undefined;
    if (!row) throw new DataStoreError('bad-space', `the space ${space} was not opened`);
    let spec: StoreSpaceSpec;
    try { spec = JSON.parse(row.spec) as StoreSpaceSpec; } catch { throw new DataStoreError('schema', 'the space has no usable fields'); }
    spec = { ...spec, name: space, ...(row.rebuild ? { rebuild: true } : {}) };
    const loaded = { spec, table: row.table_name };
    this.spaces.set(space, loaded);
    return loaded;
  }

  /** All the ops of one batch in one transaction; the caller already checked them. */
  batch(ctx: StoreContext, ops: StoreOp[]): StoreResult[] {
    const write = ops.some((o) => o.op !== 'find' && o.op !== 'count');
    if (write && this.readOnly) throw new DataStoreError('engine', 'a reader cannot write');
    this.db.exec(write ? 'BEGIN IMMEDIATE' : 'BEGIN');
    try {
      const at = Date.now();
      const out = ops.map((op) => this.apply(ctx, op, at));
      this.db.exec('COMMIT');
      return out;
    } catch (e) {
      try { this.db.exec('ROLLBACK'); } catch { /* no transaction left */ }
      throw e;
    }
  }

  private apply(ctx: StoreContext, op: StoreOp, at: number): StoreResult {
    const { spec, table } = this.loaded(op.space);
    switch (op.op) {
      case 'insert': return { ids: this.insert(ctx, spec, table, op.records, op.ifExists ?? 'error', at) };
      case 'update': {
        const keys = Object.keys(op.data);
        if (!keys.length) throw new DataStoreError('bad-value', 'empty update');
        const sets = [...keys.map((k) => `${q(k)} = ?`), 'updated_at = ?'];
        const vals = [...keys.map((k) => toDb(spec.fields[k]!.type, op.data[k]!)), at, op.id, ctx.person.id];
        const r = this.db.prepare(`UPDATE ${q(table)} SET ${sets.join(', ')} WHERE id = ? AND owner = ?`).run(...vals);
        if (Number(r.changes) !== 1) throw new DataStoreError('not-found', 'no such row');
        return { updated: true };
      }
      case 'delete': {
        if (!op.ids.length) return { deleted: 0 };
        const r = this.db.prepare(`DELETE FROM ${q(table)} WHERE owner = ? AND id IN (${op.ids.map(() => '?').join(',')})`).run(ctx.person.id, ...op.ids);
        return { deleted: Number(r.changes) };
      }
      case 'trim': {
        const where = this.where(spec, table, ctx, op.trim.where, op.trim.scope);
        const order = this.order(spec, op.trim.order);
        const r = this.db.prepare(`DELETE FROM ${q(table)} WHERE id IN (SELECT id FROM ${q(table)}${where.sql} ORDER BY ${order} LIMIT -1 OFFSET ${op.trim.keep})`).run(...where.args);
        return { removed: Number(r.changes) };
      }
      case 'find': {
        const q2 = op.query ?? { limit: 100, offset: 0 };
        const where = this.where(spec, table, ctx, q2.where, q2.scope);
        const order = this.order(spec, q2.order);
        const rows = this.db.prepare(`SELECT ${this.select(spec)} FROM ${q(table)}${where.sql} ORDER BY ${order} LIMIT ${q2.limit} OFFSET ${q2.offset}`).all(...where.args) as Record<string, unknown>[];
        return { records: rows.map((r) => this.record(spec, r)) };
      }
      case 'count': {
        const where = this.where(spec, table, ctx, op.count?.where, op.count?.scope);
        const r = this.db.prepare(`SELECT count(*) AS n FROM ${q(table)}${where.sql}`).get(...where.args) as { n: number };
        return { count: Number(r.n) };
      }
    }
  }

  private insert(ctx: StoreContext, spec: StoreSpaceSpec, table: string, records: StoreNewRecord[], ifExists: 'error' | 'ignore', at: number): string[] {
    const fields = Object.keys(spec.fields);
    const cols = ['id', 'owner', 'actor_kind', 'actor_id', 'batch_id', 'scope_kind', 'scope_id', 'created_at', 'updated_at', ...fields];
    const sql = `${ifExists === 'ignore' ? 'INSERT OR IGNORE' : 'INSERT'} INTO ${q(table)} (${cols.map(q).join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`;
    const st = this.db.prepare(sql);
    const ids: string[] = [];
    for (const r of records) {
      const scope = r.scope;
      const vals = [r.id!, ctx.person.id, ctx.actor.kind, ctx.actor.id, ctx.batch ?? null, scope.kind, scope.kind === 'project' ? scope.id : null, at, at,
        ...fields.map((f) => toDb(spec.fields[f]!.type, r.data[f] ?? null))];
      try {
        const out = st.run(...vals);
        if (Number(out.changes) === 1) ids.push(r.id!);
      } catch (e) {
        if (isUnique(e)) throw new DataStoreError('duplicate', 'the id is already there');
        throw e;
      }
    }
    return ids;
  }

  private select(spec: StoreSpaceSpec): string {
    return [...FIXED.map(q), ...Object.keys(spec.fields).map(q)].join(', ');
  }

  private where(spec: StoreSpaceSpec, _table: string, ctx: StoreContext, filters: StoreFilter[] = [], scopes?: StoreScope[]): { sql: string; args: (string | number | null)[] } {
    const parts = ['owner = ?'];
    const args: (string | number | null)[] = [ctx.person.id];
    for (const f of filters) {
      const col = q(columnOf(f.field));
      const type = storeFieldType(spec, f.field)!;
      if (f.op === 'null') { parts.push(`${col} IS NULL`); continue; }
      if (f.op === 'not-null') { parts.push(`${col} IS NOT NULL`); continue; }
      if (f.op === 'in') {
        if (!f.value.length) { parts.push('0'); continue; }
        parts.push(`${col} IN (${f.value.map(() => '?').join(',')})`);
        args.push(...f.value.map(bind));
        continue;
      }
      parts.push(`${col}${type === 'text' ? ' COLLATE BINARY' : ''} ${f.op === 'eq' ? '=' : f.op === 'ne' ? '!=' : f.op === 'lt' ? '<' : f.op === 'le' ? '<=' : f.op === 'gt' ? '>' : '>='} ?`);
      args.push(bind(f.value as StoreValue));
    }
    if (scopes?.length) {
      const groups = scopes.map((s) => {
        if (s.kind === 'home') return "scope_kind = 'home'";
        if (s.kind === 'all') return "scope_kind = 'all'";
        args.push(s.id);
        return "(scope_kind = 'project' AND scope_id = ?)";
      });
      parts.push(`(${groups.join(' OR ')})`);
    }
    return { sql: ` WHERE ${parts.join(' AND ')}`, args };
  }

  private order(spec: StoreSpaceSpec, order: StoreOrder[] = []): string {
    const all = [...order];
    if (!all.some((o) => o.field === 'id')) all.push({ field: 'id' });
    return all.map((o) => `${q(columnOf(o.field))}${storeFieldType(spec, o.field) === 'text' ? ' COLLATE BINARY' : ''} ${o.desc ? 'DESC' : 'ASC'} NULLS LAST`).join(', ');
  }

  private record(spec: StoreSpaceSpec, r: Record<string, unknown>): StoreRecord {
    const data: Record<string, StoreValue> = {};
    for (const [name, f] of Object.entries(spec.fields)) {
      const v = r[name];
      data[name] = v === null || v === undefined ? null : f.type === 'boolean' ? v === 1 || v === true : f.type === 'time' || f.type === 'number' ? Number(v) : String(v);
    }
    const kind = String(r.scope_kind);
    const scope: StoreScope = kind === 'project' ? { kind: 'project', id: String(r.scope_id) } : kind === 'all' ? { kind: 'all' } : { kind: 'home' };
    return {
      id: String(r.id), owner: String(r.owner), actor: { kind: String(r.actor_kind) as StoreRecord['actor']['kind'], id: String(r.actor_id) },
      batch: r.batch_id === null || r.batch_id === undefined ? null : String(r.batch_id), scope,
      createdAt: Number(r.created_at), updatedAt: Number(r.updated_at), data,
    };
  }

  /**
   * A private copy: `VACUUM INTO` with this store's own file, then the rebuild spaces and their
   * registry rows are removed, so a restore brings them back empty and never downloads them from a
   * copy. The copy is 0600; anything breaking leaves no file.
   */
  snapshot(to: string): boolean {
    if (!this.file || this.file === ':memory:') return false;
    rmSync(to, { force: true });
    mkdirSync(dirname(to), { recursive: true, mode: 0o700 });
    const src = new DatabaseSync(this.file);
    try {
      src.exec('PRAGMA busy_timeout = 5000');
      src.prepare('VACUUM INTO ?').run(to);
    } finally { src.close(); }
    try { chmodSync(to, 0o600); } catch { /* Windows: no POSIX modes */ }
    const copy = new DatabaseSync(to);
    try {
      const has = copy.prepare("SELECT 1 AS x FROM sqlite_master WHERE type = 'table' AND name = '_store_spaces'").get();
      if (has) {
        const rebuild = copy.prepare('SELECT name, table_name FROM _store_spaces WHERE rebuild = 1').all() as { name: string; table_name: string }[];
        for (const r of rebuild) copy.exec(`DROP TABLE IF EXISTS ${q(r.table_name)}`);
        if (rebuild.length) copy.exec('DELETE FROM _store_spaces WHERE rebuild = 1');
      }
      copy.exec('VACUUM');
    } finally { copy.close(); }
    try { chmodSync(to, 0o600); } catch { /* Windows: no POSIX modes */ }
    return true;
  }

  /** The log folded into the file and emptied now; false when a reader in the middle kept part of it. */
  checkpoint(): boolean {
    if (this.readOnly) return false;
    const r = this.db.prepare('PRAGMA wal_checkpoint(TRUNCATE)').get() as { busy?: number } | undefined;
    return Number(r?.busy ?? 1) === 0;
  }

  /** Test hook: native SQLite work that only killing the process can stop. */
  slow(ms = 0): void {
    void ms;
    this.db.prepare('WITH RECURSIVE c(x) AS (SELECT 1 UNION ALL SELECT x + 1 FROM c WHERE x < 100000000) SELECT count(*) AS n FROM c').get();
  }

  /** Test hook: a transaction that inserts a row and then stays in native SQLite work. */
  slowTx(ctx: StoreContext, spec: StoreSpaceSpec, record: StoreNewRecord): void {
    this.open(spec);
    this.db.exec('BEGIN IMMEDIATE');
    this.apply(ctx, { op: 'insert', space: spec.name, records: [record] }, Date.now());
    this.slow();
    this.db.exec('COMMIT');
  }

  close(): void {
    try { if (!this.readOnly) this.db.exec('PRAGMA wal_checkpoint(TRUNCATE)'); } catch { /* a reader in the middle */ }
    try { this.db.close(); } catch { /* closed */ }
  }
}

function sameType(got: string, want: StoreFieldType): boolean {
  if (want === 'text') return /TEXT|CHAR|CLOB/.test(got);
  if (want === 'boolean' || want === 'time') return /INT/.test(got);
  return /REAL|FLOA|DOUB|NUM|INT/.test(got);
}
function toDb(type: StoreFieldType, v: StoreValue): string | number | null {
  if (v === null) return null;
  if (type === 'boolean') return v ? 1 : 0;
  return v as string | number;
}
function bind(v: StoreValue): string | number | null {
  if (typeof v === 'boolean') return v ? 1 : 0;
  return v;
}
function isUnique(e: unknown): boolean {
  const code = (e as { errcode?: number } | null)?.errcode;
  return typeof code === 'number' && (code & 0xff) === 19;
}
