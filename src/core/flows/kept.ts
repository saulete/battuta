import { createHash } from 'node:crypto';
import type { StoreRecord, StoreScope } from '../data-store.ts';
import type { FlowRecords } from './store-state.ts';
import { VERSION_DAYS, VERSIONS_PER_FILE } from './writing.ts';

/**
 * The versions of the files a routine writes as «siempre el mismo, reemplazado» (writing.ts), kept
 * in Battuta's own data and never in the person's folder: each run's file as it wrote it, and the
 * person's own version found there before replacing it, so nothing of theirs is lost. A row per
 * file and bytes in the data store (`flow.kept`), which lives through restarts and on Postgres; the
 * bytes in the data folder by their sha256 (system/flow-step/kept-bytes.ts).
 *
 * Its own store, not Historial's: Historial needs git (a computer of the Oficina profile, or
 * Windows, may have none), keeps nothing with its module off and leaves out what git ignores. A
 * replaced file must keep its version whatever those say, with its own limits: the routine's own
 * VERSIONS_PER_FILE per file, and VERSION_DAYS days. The person's versions only go by days: they are
 * what protects what the person changed, and a busy routine must not push them out.
 */

/** Where the bytes go: the disk in Battuta's data folder, played in memory by the tests. */
export interface KeptBytes {
  put(routine: string, sha256: string, bytes: Buffer): Promise<void>;
  get(routine: string, sha256: string): Promise<Buffer | null>;
  list(routine: string): Promise<{ kept: string[]; parts: string[] }>;
  drop(routine: string, name: string): Promise<void>;
}

/** Who made a version: this routine (`routine`, a run's file) or the person (found changed before a run replaced it, or before «Volver a esta versión»). */
export type KeptWhy = 'routine' | 'person';

export interface KeptVersion { id: string; path: string; rel: string; sha256: string; size: number; at: number; run: string | null; why: KeptWhy }

/** The port a run and «Volver a esta versión» are given: keeping bytes as a version, and reading one back. */
export interface KeptPort {
  /** Keeps these bytes as a version of the file at `path` (its real path; `rel` from the chosen folder). Its id, or null when it could not be kept. */
  keep(v: { path: string; rel: string; bytes: Buffer; why: KeptWhy; run: string | null }): Promise<string | null>;
  /** One version and its bytes, or null when it is no longer kept. */
  read(id: string): Promise<{ version: KeptVersion; bytes: Buffer } | null>;
}

const DAY = 24 * 60 * 60_000;
const ID = /^[a-z0-9]{1,48}$/;
const sha256 = (b: Buffer) => createHash('sha256').update(b).digest('hex');
const keptId = (routine: string, path: string, sha: string) => `k${createHash('sha256').update(`${routine}\0${path}\0${sha}`).digest('hex').slice(0, 40)}`;

const view = (r: StoreRecord): KeptVersion => ({
  id: r.id, path: String(r.data.path), rel: String(r.data.rel ?? ''), sha256: String(r.data.sha256), size: Number(r.data.size ?? 0),
  at: Number(r.data.at ?? 0), run: typeof r.data.run === 'string' && r.data.run ? r.data.run : null, why: r.data.why === 'person' ? 'person' : 'routine',
});

export class KeptVersions implements KeptPort {
  readonly #r: FlowRecords;
  readonly #bytes: KeptBytes;
  readonly #routine: string;
  readonly #scope: StoreScope;
  readonly #now: () => number;

  constructor(r: FlowRecords, bytes: KeptBytes, o: { routine: string; scope: StoreScope; now?: () => number }) {
    this.#r = r;
    this.#bytes = bytes;
    this.#routine = o.routine;
    this.#scope = o.scope;
    this.#now = o.now ?? Date.now;
  }

  #ctx() { return this.#r.ctx({ kind: 'automation', id: this.#routine }); }

  /**
   * The bytes first, then the row: a cut between them leaves bytes no row names, which the next
   * sweep drops. The same bytes at the same path are one version: kept again, it keeps its row.
   */
  async keep(v: { path: string; rel: string; bytes: Buffer; why: KeptWhy; run: string | null }): Promise<string | null> {
    const sha = sha256(v.bytes);
    const id = keptId(this.#routine, v.path, sha);
    try {
      await this.#bytes.put(this.#routine, sha, v.bytes);
      const ctx = this.#ctx();
      const data = { routine: this.#routine, path: v.path, rel: v.rel, sha256: sha, size: v.bytes.length, at: this.#now(), why: v.why, ...(v.run ? { run: v.run } : {}) };
      await this.#r.write(ctx, [{ op: 'insert', space: 'flow.kept', ifExists: 'ignore', records: [{ id, scope: this.#scope, data }] }], async () => !!(await this.#r.get(ctx, 'flow.kept', id)));
      await this.sweep(v.path);
      return (await this.#r.get(ctx, 'flow.kept', id)) ? id : null;
    } catch (e) {
      console.error('flow versions:', e);
      return null;
    }
  }

  async read(id: string): Promise<{ version: KeptVersion; bytes: Buffer } | null> {
    if (!ID.test(id)) return null;
    const row = await this.#r.get(this.#ctx(), 'flow.kept', id);
    if (!row || row.data.routine !== this.#routine) return null;
    const version = view(row);
    const bytes = await this.#bytes.get(this.#routine, version.sha256);
    return bytes ? { version, bytes } : null;
  }

  /**
   * Within the limits: none past VERSION_DAYS, and per file the routine's newest VERSIONS_PER_FILE
   * (only `path`'s when given); the person's are not counted. Then the bytes no row names any more
   * go, and what a cut write left.
   */
  async sweep(path?: string): Promise<number> {
    const ctx = this.#ctx();
    const rows = (await this.#r.all(ctx, 'flow.kept', { where: [{ field: 'routine', op: 'eq', value: this.#routine }], order: [{ field: 'at', desc: true }, { field: 'id' }] })).map(view);
    const cutoff = this.#now() - VERSION_DAYS * DAY;
    const perPath = new Map<string, number>();
    const drop = new Set<string>();
    for (const v of rows) {
      if (v.at < cutoff) { drop.add(v.id); continue; }
      if (v.why === 'person') continue;
      const n = (perPath.get(v.path) ?? 0) + 1;
      perPath.set(v.path, n);
      if (n > VERSIONS_PER_FILE && (path === undefined || v.path === path)) drop.add(v.id);
    }
    const ids = [...drop];
    for (let i = 0; i < ids.length; i += 100) await this.#r.batch(ctx, [{ op: 'delete', space: 'flow.kept', ids: ids.slice(i, i + 100) }]);
    const named = new Set(rows.filter((v) => !drop.has(v.id)).map((v) => v.sha256));
    const { kept, parts } = await this.#bytes.list(this.#routine);
    for (const sha of kept) if (!named.has(sha)) await this.#bytes.drop(this.#routine, sha);
    for (const p of parts) await this.#bytes.drop(this.#routine, p);
    return ids.length;
  }
}

/**
 * The routines that have versions past their days, with the scope their rows have: the daily sweep
 * looks only at these, so a routine that stopped running still loses what is old.
 */
export async function keptRoutines(r: FlowRecords, o: { now?: () => number } = {}): Promise<{ routine: string; scope: StoreScope }[]> {
  const cutoff = (o.now ?? Date.now)() - VERSION_DAYS * DAY;
  const rows = await r.all(r.ctx({ kind: 'person', id: r.person.id }), 'flow.kept', { where: [{ field: 'at', op: 'lt', value: cutoff }], order: [{ field: 'at' }] }, 5000);
  const out = new Map<string, StoreScope>();
  for (const row of rows) if (!out.has(String(row.data.routine))) out.set(String(row.data.routine), row.scope);
  return [...out].map(([routine, scope]) => ({ routine, scope }));
}

/** Versions in memory, for the tests of what a step leaves: the same rules of whose and of keeping. */
export class MemoryKept implements KeptPort {
  readonly versions = new Map<string, { version: KeptVersion; bytes: Buffer }>();
  #n = 0;
  async keep(v: { path: string; rel: string; bytes: Buffer; why: KeptWhy; run: string | null }): Promise<string | null> {
    const sha = sha256(v.bytes);
    for (const [id, x] of this.versions) if (x.version.path === v.path && x.version.sha256 === sha) return id;
    const id = `k${++this.#n}`;
    this.versions.set(id, { version: { id, path: v.path, rel: v.rel, sha256: sha, size: v.bytes.length, at: this.#n, run: v.run, why: v.why }, bytes: v.bytes });
    return id;
  }
  async read(id: string): Promise<{ version: KeptVersion; bytes: Buffer } | null> { return this.versions.get(id) ?? null; }
}
