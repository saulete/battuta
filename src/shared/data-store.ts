/**
 * The data store's shared vocabulary (spec 6 «Almacén de datos»): spaces with typed fields, records
 * that know whose they are and what they belong to, filters, order and batches. Pure types and
 * checks, so the core, its SQLite process and an extension's engine (Postgres) speak the same.
 *
 * Every write carries who acts: the person, the actor (a person, a session, an agent, an app or an
 * automation) and, when it is part of one, a batch. The core fills the owner; an engine never
 * decides whose a row is. History, undo and permissions are not here yet: only the signature they
 * will need.
 */

export const STORE_FORMAT_VERSION = 1;
export const STORE_ADDITIVE_LEVEL = 1;

/** Fixed columns; a space's own fields may not take these names. */
export const STORE_RESERVED_FIELDS = [
  'id', 'owner', 'actor_kind', 'actor_id', 'batch_id', 'scope_kind', 'scope_id', 'created_at', 'updated_at', 'createdAt', 'updatedAt',
] as const;

export const STORE_TEXT_MAX = 4 * 1024 * 1024;
export const STORE_BATCH_OPS_MAX = 100;
export const STORE_BATCH_ROWS_MAX = 2000;
export const STORE_BATCH_BYTES_MAX = 16 * 1024 * 1024;
export const STORE_INSERT_ROWS_MAX = 500;
export const STORE_IDS_MAX = 1000;
export const STORE_IN_VALUES_MAX = 200;
export const STORE_WHERE_MAX = 20;
export const STORE_ORDER_MAX = 4;
export const STORE_QUERY_LIMIT_MAX = 1000;
export const STORE_QUERY_OFFSET_MAX = 1_000_000;
export const STORE_TRIM_KEEP_MAX = 1_000_000;

export type StoreFieldType = 'text' | 'number' | 'boolean' | 'time';
export interface StoreFieldSpec { type: StoreFieldType; index?: boolean }
export interface StoreSpaceSpec {
  /** A piece's prefix and a name: `mail.messages`; later `app.<id>.state`. */
  name: string;
  fields: Record<string, StoreFieldSpec>;
  /** The data is downloaded again (a cache): it never goes in a backup. */
  rebuild?: boolean;
}

export type StoreValue = string | number | boolean | null;

/** A project by its stable id (projectId), Mi Espacio, or what belongs to all of them. */
export type StoreScope =
  | { kind: 'project'; id: string }
  | { kind: 'home' }
  | { kind: 'all' };

export type StoreActorKind = 'person' | 'session' | 'agent' | 'app' | 'automation';
export interface StoreActor { kind: StoreActorKind; id: string }
export interface StorePerson { id: string; name: string }

/** Who writes and on whose behalf. The core builds it; a caller cannot choose the owner. */
export interface StoreContext {
  person: StorePerson;
  actor: StoreActor;
  /** A group of writes that go together (undo will use it later). */
  batch?: string;
}

export interface StoreNewRecord {
  /** When absent, the core makes one; a caller that needs idempotence brings its own. */
  id?: string;
  scope: StoreScope;
  data: Record<string, StoreValue>;
}

export interface StoreRecord {
  id: string;
  owner: string;
  actor: StoreActor;
  batch: string | null;
  scope: StoreScope;
  createdAt: number;
  updatedAt: number;
  data: Record<string, StoreValue>;
}

export type StoreFilter =
  | { field: string; op: 'eq' | 'ne' | 'lt' | 'le' | 'gt' | 'ge'; value: StoreValue }
  | { field: string; op: 'in'; value: StoreValue[] }
  | { field: string; op: 'null' }
  | { field: string; op: 'not-null' };
export interface StoreOrder { field: string; desc?: boolean }
export interface StoreQuery { where?: StoreFilter[]; scope?: StoreScope[]; order?: StoreOrder[]; limit?: number; offset?: number }
export interface StoreCount { where?: StoreFilter[]; scope?: StoreScope[] }
export interface StoreTrim { where?: StoreFilter[]; scope?: StoreScope[]; keep: number; order: StoreOrder[] }

export type StoreWriteOp =
  | { op: 'insert'; space: string; records: StoreNewRecord[]; ifExists?: 'error' | 'ignore' }
  | { op: 'update'; space: string; id: string; data: Record<string, StoreValue> }
  | { op: 'delete'; space: string; ids: string[] }
  | { op: 'trim'; space: string; trim: StoreTrim };
export type StoreReadOp =
  | { op: 'find'; space: string; query?: StoreQuery }
  | { op: 'count'; space: string; count?: StoreCount };
export type StoreOp = StoreWriteOp | StoreReadOp;

export type StoreResult =
  | { ids: string[] }
  | { updated: true }
  | { deleted: number }
  | { removed: number }
  | { records: StoreRecord[] }
  | { count: number };

export type DataStoreErrorCode =
  | 'bad-space' | 'bad-field' | 'bad-value' | 'bad-context'
  | 'duplicate' | 'not-found' | 'too-many' | 'timeout' | 'closed' | 'schema' | 'crash' | 'unavailable' | 'engine';

export class DataStoreError extends Error {
  readonly code: DataStoreErrorCode;
  constructor(code: DataStoreErrorCode, message?: string) {
    super(message ?? code);
    this.name = 'DataStoreError';
    this.code = code;
  }
}

const FIELD = /^[a-z][a-zA-Z0-9_]{0,63}$/;
const SPACE = /^[a-z][a-z0-9-]{0,31}(?:\.[a-z][a-z0-9_-]{0,63})+$/;
const ACTOR: readonly StoreActorKind[] = ['person', 'session', 'agent', 'app', 'automation'];
const TYPES: readonly StoreFieldType[] = ['text', 'number', 'boolean', 'time'];

const bad = (code: DataStoreErrorCode, message: string): never => { throw new DataStoreError(code, message); };
const isPlain = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const clean = (s: unknown, max: number): s is string => typeof s === 'string' && s.length > 0 && s.length <= max && !/[\u0000-\u001f\u007f]/.test(s);
const has = (o: Record<string, unknown>, key: string): boolean => Object.hasOwn(o, key);

/** `project:<id>`, `home` or `all`: what the columns hold, and what the tests compare. */
export function scopeKey(s: StoreScope): string {
  if (s.kind === 'project') return `project:${s.id}`;
  return s.kind;
}

export function checkScope(s: unknown): StoreScope {
  if (!isPlain(s)) return bad('bad-value', 'scope is not an object');
  if (s.kind === 'home' || s.kind === 'all') return { kind: s.kind };
  if (s.kind === 'project' && clean(s.id, 100)) return { kind: 'project', id: s.id };
  return bad('bad-value', 'scope is not project, home or all');
}

export function checkContext(c: unknown): StoreContext {
  if (!isPlain(c) || !isPlain(c.person)) return bad('bad-context', 'no person');
  if (!clean(c.person.id, 100) || typeof c.person.name !== 'string' || c.person.name.length > 200 || /[\u0000-\u001f\u007f]/.test(c.person.name)) return bad('bad-context', 'bad person');
  if (!isPlain(c.actor) || !ACTOR.includes(c.actor.kind as StoreActorKind) || !clean(c.actor.id, 200)) return bad('bad-context', 'bad actor');
  if (c.batch !== undefined && !clean(c.batch, 100)) return bad('bad-context', 'bad batch');
  return {
    person: { id: c.person.id, name: c.person.name },
    actor: { kind: c.actor.kind as StoreActorKind, id: c.actor.id },
    ...(c.batch !== undefined ? { batch: c.batch } : {}),
  };
}

export function checkSpaceSpec(spec: unknown): StoreSpaceSpec {
  if (!isPlain(spec) || typeof spec.name !== 'string' || !SPACE.test(spec.name)) return bad('bad-space', 'bad space name');
  if (!isPlain(spec.fields)) return bad('bad-field', 'fields is not an object');
  if (Object.keys(spec.fields).length > 100) return bad('bad-field', 'too many fields');
  const fields: Record<string, StoreFieldSpec> = {};
  for (const [name, f] of Object.entries(spec.fields)) {
    if (!FIELD.test(name) || (STORE_RESERVED_FIELDS as readonly string[]).includes(name)) return bad('bad-field', `bad field ${name}`);
    if (!isPlain(f) || !TYPES.includes(f.type as StoreFieldType)) return bad('bad-field', `bad type for ${name}`);
    if (f.index !== undefined && typeof f.index !== 'boolean') return bad('bad-field', `bad index for ${name}`);
    fields[name] = { type: f.type as StoreFieldType, ...(f.index ? { index: true } : {}) };
  }
  if (spec.rebuild !== undefined && typeof spec.rebuild !== 'boolean') return bad('bad-space', 'bad rebuild');
  return { name: spec.name, fields, ...(spec.rebuild ? { rebuild: true } : {}) };
}

export function checkValue(type: StoreFieldType, value: unknown, what: string): StoreValue {
  if (value === null) return null;
  if (type === 'text') {
    if (typeof value !== 'string' || value.length > STORE_TEXT_MAX) return bad('bad-value', `${what} is not text`);
    if (value.includes('\u0000') || /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(value)) {
      return bad('bad-value', `${what} has NUL or an unpaired surrogate`);
    }
    return value;
  }
  if (type === 'number') {
    if (typeof value !== 'number' || !Number.isFinite(value) || !Number.isSafeInteger(value) && Math.abs(value) > Number.MAX_SAFE_INTEGER) return bad('bad-value', `${what} is not a finite number`);
    return value;
  }
  if (type === 'boolean') {
    if (typeof value !== 'boolean') return bad('bad-value', `${what} is not boolean`);
    return value;
  }
  if (typeof value !== 'number' || !Number.isSafeInteger(value)) return bad('bad-value', `${what} is not a whole time`);
  return value;
}

export function checkRecordData(spec: StoreSpaceSpec, data: unknown, partial = false): Record<string, StoreValue> {
  if (!isPlain(data)) return bad('bad-value', 'data is not an object');
  const out: Record<string, StoreValue> = {};
  for (const [name, value] of Object.entries(data)) {
    const f = has(spec.fields, name) ? spec.fields[name] : undefined;
    if (!f) return bad('bad-field', `unknown field ${name}`);
    out[name] = checkValue(f.type, value, name);
  }
  if (!partial) for (const name of Object.keys(spec.fields)) if (!Object.hasOwn(out, name)) out[name] = null;
  return out;
}

/** Fixed fields a caller may filter or order by (besides the space's own). */
export const STORE_FIXED_FIELDS: Record<string, StoreFieldType> = { id: 'text', createdAt: 'time', updatedAt: 'time' };
export function storeFieldType(spec: StoreSpaceSpec, name: string): StoreFieldType | undefined {
  if (has(spec.fields, name)) return spec.fields[name]!.type;
  return has(STORE_FIXED_FIELDS, name) ? STORE_FIXED_FIELDS[name] : undefined;
}

export function checkWhere(spec: StoreSpaceSpec, where: unknown): StoreFilter[] {
  if (where === undefined) return [];
  if (!Array.isArray(where) || where.length > STORE_WHERE_MAX) return bad('bad-value', 'bad where');
  return where.map((w) => {
    const type = isPlain(w) && typeof w.field === 'string' ? storeFieldType(spec, w.field) : undefined;
    if (!isPlain(w) || typeof w.field !== 'string' || !type) return bad('bad-field', 'unknown filter field');
    const field: string = w.field;
    const f = { type };
    if (w.op === 'null' || w.op === 'not-null') return { field, op: w.op };
    if (w.op === 'in') {
      if (!Array.isArray(w.value) || w.value.length > STORE_IN_VALUES_MAX) return bad('bad-value', 'bad in');
      const values = w.value.map((v) => { const x = checkValue(f.type, v, field); if (x === null) return bad('bad-value', 'null in in'); return x; });
      return { field, op: 'in', value: values };
    }
    if (!['eq', 'ne', 'lt', 'le', 'gt', 'ge'].includes(String(w.op))) return bad('bad-value', 'bad filter op');
    checkValue(f.type, w.value, field);
    if (w.value === null) return bad('bad-value', 'null is null/not-null');
    return { field, op: w.op as 'eq' | 'ne' | 'lt' | 'le' | 'gt' | 'ge', value: w.value as StoreValue };
  });
}

export function checkOrder(spec: StoreSpaceSpec, order: unknown): StoreOrder[] {
  if (order === undefined) return [];
  if (!Array.isArray(order) || order.length > STORE_ORDER_MAX) return bad('bad-value', 'bad order');
  return order.map((o) => {
    const type = isPlain(o) && typeof o.field === 'string' ? storeFieldType(spec, o.field) : undefined;
    if (!isPlain(o) || typeof o.field !== 'string' || !type) return bad('bad-field', 'unknown order field');
    if (o.desc !== undefined && typeof o.desc !== 'boolean') return bad('bad-value', 'bad order direction');
    return { field: o.field, ...(o.desc ? { desc: true } : {}) };
  });
}

export function checkScopes(scopes: unknown): StoreScope[] | undefined {
  if (scopes === undefined) return undefined;
  if (!Array.isArray(scopes) || scopes.length < 1 || scopes.length > 10) return bad('bad-value', 'bad scopes');
  return scopes.map(checkScope);
}

export function checkQuery(spec: StoreSpaceSpec, query: unknown): StoreQuery {
  if (query === undefined) return { limit: 100, offset: 0 };
  if (!isPlain(query)) return bad('bad-value', 'bad query');
  const limit = query.limit === undefined ? 100 : query.limit;
  const offset = query.offset === undefined ? 0 : query.offset;
  if (!Number.isInteger(limit) || (limit as number) < 1 || (limit as number) > STORE_QUERY_LIMIT_MAX) return bad('bad-value', 'bad limit');
  if (!Number.isInteger(offset) || (offset as number) < 0 || (offset as number) > STORE_QUERY_OFFSET_MAX) return bad('bad-value', 'bad offset');
  const scopes = checkScopes(query.scope);
  return { ...(query.where !== undefined ? { where: checkWhere(spec, query.where) } : {}), ...(scopes ? { scope: scopes } : {}), ...(query.order !== undefined ? { order: checkOrder(spec, query.order) } : {}), limit: limit as number, offset: offset as number };
}

export function checkCount(spec: StoreSpaceSpec, count: unknown): StoreCount {
  if (count === undefined) return {};
  if (!isPlain(count)) return bad('bad-value', 'bad count');
  const scopes = checkScopes(count.scope);
  return { ...(count.where !== undefined ? { where: checkWhere(spec, count.where) } : {}), ...(scopes ? { scope: scopes } : {}) };
}

export function checkTrim(spec: StoreSpaceSpec, trim: unknown): StoreTrim {
  if (!isPlain(trim)) return bad('bad-value', 'bad trim');
  if (!Number.isInteger(trim.keep) || (trim.keep as number) < 0 || (trim.keep as number) > STORE_TRIM_KEEP_MAX) return bad('bad-value', 'bad keep');
  const order = checkOrder(spec, trim.order);
  if (!order.length) return bad('bad-value', 'trim needs an order');
  const scopes = checkScopes(trim.scope);
  return { keep: trim.keep as number, order, ...(trim.where !== undefined ? { where: checkWhere(spec, trim.where) } : {}), ...(scopes ? { scope: scopes } : {}) };
}

/** The space each op names, so the caller can validate it against the spec it opened. */
export function opSpace(op: StoreOp): string { return op.space; }
