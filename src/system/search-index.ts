import { DatabaseSync } from 'node:sqlite';
import { mkdirSync, rmSync, chmodSync, statSync } from 'node:fs';
import { dirname } from 'node:path';

/**
 * The text index of every conversation (spec 6): `node:sqlite` with FTS5, one row per message,
 * in `~/.battuta/index.sqlite`. It holds copies of what the transcripts say, never anything else, and
 * can be deleted at any time: it is built again. Usage rows (tokens per assistant message) feed Uso.
 *
 * Written by one connection only, in the index's worker (search-index-worker.ts); searched by
 * another, in the search worker (SearchIndexReader). Neither runs on the server's thread.
 *
 * Each file has an id, and its messages take the rowids [id * SPAN, (id + 1) * SPAN): a file's rows
 * go with one rowid range, which FTS5 finds without reading the others (before, `WHERE path = ?`
 * read the whole table). The file is `auto_vacuum = INCREMENTAL`: what a pass removed is given back
 * at its end (`incremental_vacuum`), so the file shrinks when transcripts go.
 */
export interface IndexedMessage { body: string; role: 'user' | 'assistant'; at: number }
export interface IndexedUsage { messageId: string; at: number; model: string; input: number; output: number; cacheRead: number; cacheCreation: number }
export interface FileState { offset: number; id: string; sessionId: string; cwd: string | null }
export interface Hit { sessionId: string; role: string; at: number; snippet: string; hits: number }
export interface UsageRow { sessionId: string; at: number; model: string; input: number; output: number; cacheRead: number; cacheCreation: number; agent: string | null }
/** A session's tokens since a time, added up in SQL. */
export interface UsageSessionTotal { sessionId: string; tokens: number }
/** An agent's tokens and the sessions it ran for, since a time. */
export interface UsageAgentTotal { agent: string; tokens: number; runs: number }

const SCHEMA = 4;
/** Rowids per file: more messages than any transcript has (past it, a file's text stops growing). */
export const SPAN = 2 ** 24;
/** Rowids are bound as integers: FTS5 takes a JS number as a REAL, and ignores `rowid = ?` with one. */
const rowid = (id: number, n = 0) => BigInt(id) * BigInt(SPAN) + BigInt(n);
/** Rows looked at per search: the best of them per session, `hits` counted among them. */
const ROWS = 2000;

/** The FTS5 query of what was typed: every word, as a prefix (also Documental's). */
export function matchQuery(text: string): string | null {
  const words = text.normalize('NFC').split(/[\s"'()*:^{}\[\]+-]+/u).filter((w) => w.length > 0).slice(0, 12);
  return words.length ? words.map((w) => `"${w.replace(/"/g, '')}"*`).join(' ') : null;
}

const open = (file: string, readOnly: boolean): DatabaseSync => {
  const db = new DatabaseSync(file, readOnly ? { readOnly: true } : {});
  // secure_delete: a conversation pruned (its session erased for good) is overwritten in the file,
  // not only unlinked; its text must not stay readable in an index of copies.
  if (!readOnly) db.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA secure_delete = ON;');
  db.exec('PRAGMA busy_timeout = 2000;');
  return db;
};

const version = (db: DatabaseSync) => (db.prepare('PRAGMA user_version').get() as { user_version: number }).user_version;

/** The tables this schema needs. */
const TABLES = ['files', 'msgs', 'usage', 'meta'];

/**
 * The file has this schema: its version and every table of it. The version alone is not enough: a
 * file can say 4 and lack `meta` (an early version wrote such files), or be half
 * made some other way; such a file is made again instead of failing every search.
 */
const schemaOk = (db: DatabaseSync): boolean => {
  if (version(db) !== SCHEMA) return false;
  const have = new Set((db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as { name: string }[]).map((r) => r.name));
  return TABLES.every((t) => have.has(t));
};

/** Per connection: the sessions a search has given a passage to, and how many more it may give. */
const firstHits = new WeakMap<DatabaseSync, { seen: Set<string>; left: number }>();
const firstHit = (db: DatabaseSync): { seen: Set<string>; left: number } => {
  let s = firstHits.get(db);
  if (!s) {
    const st = { seen: new Set<string>(), left: 0 };
    db.function('battuta_first_hit', { deterministic: false }, (id: unknown) => {
      const k = String(id);
      if (st.left <= 0 || st.seen.has(k)) return 0;
      st.seen.add(k);
      st.left--;
      return 1;
    });
    firstHits.set(db, st);
    s = st;
  }
  return s;
};

/** SQLite says the file is damaged (SQLITE_CORRUPT) or not a database (SQLITE_NOTADB). */
export const damaged = (e: unknown): boolean => {
  const code = (e as { errcode?: unknown } | null)?.errcode;
  if (typeof code === 'number' && [11, 26].includes(code & 0xff)) return true;
  return e instanceof Error && /malformed|not a database/i.test(e.message);
};

export class SearchIndex {
  private db!: DatabaseSync;
  readonly file: string;
  /** Rows went since the last vacuum: the pass gives the space back at its end. */
  private removed = false;

  /** The writer: makes the file and its tables (a broken file is deleted and made again). */
  constructor(file: string) {
    this.file = file;
    if (file !== ':memory:') mkdirSync(dirname(file), { recursive: true });
    let ok: boolean;
    try {
      this.db = open(file, false);
      ok = schemaOk(this.db);
    } catch (e) {
      // A broken index never stops Battuta: it is only a copy, so it is deleted and built again.
      if (file === ':memory:') throw e;
      console.error('index.sqlite unreadable, building it again:', e);
      // A reader may hold it open (Windows cannot delete a file in use): then the tables are built
      // again in place, which drops the old ones all the same.
      try { SearchIndex.remove(file); } catch { /* rebuilt in place below */ }
      this.db = open(file, false);
      ok = false;
    }
    // It holds copies of conversations: readable by the user only.
    if (file !== ':memory:') for (const f of [file, `${file}-wal`, `${file}-shm`]) { try { chmodSync(f, 0o600); } catch { /* not there yet */ } }
    if (!ok) {
      try {
        this.rebuild();
      } catch (e) {
        this.close();
        throw e;
      }
    }
  }

  /**
   * Another schema (an index of before, or one left half made): made again in this same file, in
   * three steps that each leave a file the next start understands. 1. Everything of before goes in
   * one transaction (all or nothing: never half old, half new). 2. VACUUM, which gives the space back
   * to the disk at once (so the old index and the new one never take the disk together) and turns
   * on auto_vacuum. 3. The new tables and the version, in one transaction. Cut after 1 or 2, the next
   * start finds the old version with nothing in it and goes on; cut after 3, the passes fill it,
   * newest first, each slice in its own transaction (a cut pass goes on from its last slice, with no
   * row twice). Until a whole pass ends (`built` in meta), searches say the index is being built.
   * Runs in the writer's worker: Battuta's start never waits for it.
   */
  private rebuild(): void {
    const tables = () => (this.db.prepare("SELECT name, sql FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'").all() as { name: string; sql: string | null }[]);
    const drop = (n: string) => this.db.exec(`DROP TABLE IF EXISTS "${n.replace(/"/g, '""')}"`);
    // Everything goes and the VACUUM below rewrites the file: overwriting each page first would only
    // fill the log with the whole old index and hold both on the disk at once.
    this.db.exec('PRAGMA secure_delete = OFF');
    this.tx(() => {
      // Virtual tables first: their own tables go with them.
      for (const t of tables()) if (/^CREATE VIRTUAL TABLE/i.test(t.sql ?? '')) drop(t.name);
      for (const t of tables()) drop(t.name);
    });
    // auto_vacuum only changes with a VACUUM; on the emptied file it is quick.
    this.db.exec('PRAGMA auto_vacuum = INCREMENTAL; VACUUM; PRAGMA secure_delete = ON;');
    try { this.db.exec('PRAGMA wal_checkpoint(TRUNCATE)'); } catch { /* a reader in the middle: later */ }
    this.tx(() => {
      this.db.exec(`
          CREATE TABLE files (id INTEGER PRIMARY KEY, path TEXT NOT NULL UNIQUE, session_id TEXT NOT NULL, offset INTEGER NOT NULL,
            file_id TEXT NOT NULL, cwd TEXT, next INTEGER NOT NULL DEFAULT 0);
          CREATE VIRTUAL TABLE msgs USING fts5(body, session_id UNINDEXED, role UNINDEXED, at UNINDEXED, tokenize = 'unicode61 remove_diacritics 2');
          CREATE TABLE usage (session_id TEXT NOT NULL, message_id TEXT NOT NULL, file INTEGER NOT NULL, at INTEGER NOT NULL, model TEXT NOT NULL,
            input INTEGER NOT NULL, output INTEGER NOT NULL, cache_read INTEGER NOT NULL, cache_creation INTEGER NOT NULL, agent TEXT, PRIMARY KEY (session_id, message_id));
          CREATE INDEX usage_at ON usage (at);
          CREATE INDEX usage_file ON usage (file);
          CREATE TABLE meta (k TEXT PRIMARY KEY, v TEXT NOT NULL);
          PRAGMA user_version = ${SCHEMA};
      `);
    });
  }

  /** The index's files, gone (a damaged one: it is built again). */
  static remove(file: string): void {
    for (const f of [file, `${file}-wal`, `${file}-shm`]) rmSync(f, { force: true });
  }

  fileState(path: string): FileState | null {
    const r = this.db.prepare('SELECT offset, file_id, session_id, cwd FROM files WHERE path = ?').get(path) as { offset: number; file_id: string; session_id: string; cwd: string | null } | undefined;
    return r ? { offset: r.offset, id: r.file_id, sessionId: r.session_id, cwd: r.cwd } : null;
  }

  /** Every file's state, for a whole pass at once. */
  states(): (FileState & { path: string })[] {
    return (this.db.prepare('SELECT path, offset, file_id, session_id, cwd FROM files').all() as { path: string; offset: number; file_id: string; session_id: string; cwd: string | null }[])
      .map((r) => ({ path: r.path, offset: r.offset, id: r.file_id, sessionId: r.session_id, cwd: r.cwd }));
  }

  /** A file that was replaced or shrank: its rows go, and it is read again from the start. */
  forget(path: string): void {
    this.tx(() => this.drop([path]));
  }

  /** Files no longer on disk: all of them in one transaction. */
  prune(present: Set<string> | string[]): number {
    const keep = present instanceof Set ? present : new Set(present);
    const gone = (this.db.prepare('SELECT path FROM files').all() as { path: string }[]).map((r) => r.path).filter((p) => !keep.has(p));
    if (gone.length) this.tx(() => this.drop(gone));
    return gone.length;
  }

  private drop(paths: string[]): void {
    const get = this.db.prepare('SELECT id FROM files WHERE path = ?');
    const ids: number[] = [];
    for (const p of paths) { const r = get.get(p) as { id: number } | undefined; if (r) ids.push(Number(r.id)); }
    if (!ids.length) return;
    this.clear(ids);
    const list = JSON.stringify(ids);
    this.db.prepare('DELETE FROM files WHERE id IN (SELECT value FROM json_each(?))').run(list);
  }

  /** The messages and tokens of these files. */
  private clear(ids: number[]): void {
    const range = this.db.prepare('DELETE FROM msgs WHERE rowid >= ? AND rowid < ?');
    for (const id of ids) range.run(rowid(id), rowid(id + 1));
    this.db.prepare('DELETE FROM usage WHERE file IN (SELECT value FROM json_each(?))').run(JSON.stringify(ids));
    this.removed = true;
  }

  /**
   * `agent`: the kind of subagent when the file is a subagent's (its text is not indexed, only its
   * tokens). `reset`: the file was replaced; what it had goes first, in the same transaction.
   */
  add(path: string, sessionId: string, cwd: string | null, end: number, fileId: string, msgs: IndexedMessage[], usage: IndexedUsage[], agent: string | null = null, reset = false): void {
    this.tx(() => {
      const row = this.db.prepare('SELECT id, next FROM files WHERE path = ?').get(path) as { id: number; next: number } | undefined;
      // Replaced: it keeps its id, with nothing of what it said before.
      if (row && reset) this.clear([Number(row.id)]);
      const id = row ? Number(row.id) : Number(this.db.prepare('INSERT INTO files (path, session_id, offset, file_id, cwd) VALUES (?, ?, 0, ?, ?)').run(path, sessionId, fileId, cwd).lastInsertRowid);
      let next = row && !reset ? Number(row.next) : 0;
      const m = this.db.prepare('INSERT INTO msgs (rowid, body, session_id, role, at) VALUES (?, ?, ?, ?, ?)');
      for (const x of msgs) {
        if (next >= SPAN) break;
        m.run(rowid(id, next), x.body, sessionId, x.role, x.at);
        next++;
      }
      // A message streamed in several entries repeats its usage: one row per message id.
      const u = this.db.prepare('INSERT OR REPLACE INTO usage (session_id, message_id, file, at, model, input, output, cache_read, cache_creation, agent) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)');
      for (const x of usage) u.run(sessionId, x.messageId, id, x.at, x.model, x.input, x.output, x.cacheRead, x.cacheCreation, agent);
      this.db.prepare('UPDATE files SET offset = ?, file_id = ?, cwd = COALESCE(cwd, ?), next = ? WHERE id = ?').run(end, fileId, cwd, next, id);
    });
  }

  /** The end of a pass: the pages freed given back to the disk, and the log written into the file. */
  finish(complete = true): void {
    // The first whole pass on this file: it has everything now, and searches stop saying it is being
    // built. Not after a pass that could not list the conversations: it saw nothing.
    if (complete) this.db.prepare("INSERT OR IGNORE INTO meta (k, v) VALUES ('built', ?)").run(String(Date.now()));
    if (this.removed) {
      try { this.db.exec('PRAGMA incremental_vacuum'); } catch { /* busy: next pass */ }
      this.removed = false;
    }
    try { this.db.exec('PRAGMA wal_checkpoint(TRUNCATE)'); } catch { /* a reader in the middle: next pass */ }
  }

  search(text: string, limit = 50): Hit[] { return SearchIndex.search(this.db, text, limit); }
  usageSince(since: number): UsageRow[] { return SearchIndex.usageSince(this.db, since); }
  usageTotalsSince(since: number): { sessions: UsageSessionTotal[]; agents: UsageAgentTotal[] } { return SearchIndex.usageTotalsSince(this.db, since); }
  stats(): { files: number; messages: number } { return SearchIndex.stats(this.db); }

  close(): void {
    try { this.db.close(); } catch { /* closed */ }
  }

  private tx(fn: () => void): void {
    this.db.exec('BEGIN');
    try { fn(); this.db.exec('COMMIT'); } catch (e) { this.db.exec('ROLLBACK'); throw e; }
  }

  // ---------- reading (also from the reader below) ----------

  /**
   * Every word, as a prefix, must appear; without accents or capitals. Best match per session; `hits`
   * counts its rows among the best ROWS. The passage is cut only for the rows returned, the first of
   * each of the first `limit` sessions (before, for all ROWS: 2000 passages to return 50). Cutting
   * them in a second query would cost more than it saves: each one runs the match again (measured).
   * So a function of this connection says, row by row, whether the row is one of those:
   * FTS5 hands the rows in rank order (it takes ORDER BY rank itself) and the columns of each row
   * are worked out as it is handed. The golden test compares it with the query of before.
   */
  static search(db: DatabaseSync, text: string, limit: number): Hit[] {
    const q = matchQuery(text);
    if (!q) return [];
    const first = firstHit(db);
    first.seen = new Set();
    first.left = limit;
    const rows = db.prepare(`
      SELECT session_id, role, at, CASE WHEN battuta_first_hit(session_id) THEN snippet(msgs, 0, '\u0002', '\u0003', '…', 14) END AS snippet
      FROM msgs WHERE msgs MATCH ? ORDER BY rank LIMIT ${ROWS}`).all(q) as { session_id: string; role: string; at: number; snippet: string | null }[];
    const by = new Map<string, Hit>();
    for (const r of rows) {
      const h = by.get(r.session_id);
      if (h) h.hits += 1;
      else by.set(r.session_id, { sessionId: r.session_id, role: r.role, at: Number(r.at), snippet: r.snippet ?? '', hits: 1 });
    }
    return [...by.values()].slice(0, limit);
  }

  /** Tokens per session since a time (Uso: the sessions outside Battuta). */
  static usageSince(db: DatabaseSync, since: number): UsageRow[] {
    return (db.prepare('SELECT session_id, at, model, input, output, cache_read, cache_creation, agent FROM usage WHERE at >= ?').all(since) as { session_id: string; at: number; model: string; input: number; output: number; cache_read: number; cache_creation: number; agent: string | null }[])
      .map((r) => ({ sessionId: r.session_id, at: Number(r.at), model: r.model, input: r.input, output: r.output, cacheRead: r.cache_read, cacheCreation: r.cache_creation, agent: r.agent }));
  }

  /**
   * Uso's totals since a time, added up by SQLite: a row per session and a row per agent, never one
   * per message. The caller applies what only it knows (which sessions are Battuta's, a handed-out
   * custody) on these few rows, or asks `usageSince` for the detail when it needs the times.
   */
  static usageTotalsSince(db: DatabaseSync, since: number): { sessions: UsageSessionTotal[]; agents: UsageAgentTotal[] } {
    const tokens = 'input + output + cache_read + cache_creation';
    const sessions = db.prepare(`SELECT session_id, SUM(${tokens}) AS tokens FROM usage WHERE at >= ? GROUP BY session_id`).all(since) as { session_id: string; tokens: number }[];
    const agents = db.prepare(`SELECT agent, SUM(${tokens}) AS tokens, COUNT(DISTINCT session_id) AS runs FROM usage WHERE at >= ? AND agent IS NOT NULL GROUP BY agent`).all(since) as { agent: string; tokens: number; runs: number }[];
    return {
      sessions: sessions.map((r) => ({ sessionId: r.session_id, tokens: Number(r.tokens) })),
      agents: agents.map((r) => ({ agent: r.agent, tokens: Number(r.tokens), runs: Number(r.runs) })),
    };
  }

  /** A whole pass ended on this file (before, it may lack the oldest conversations). */
  static built(db: DatabaseSync): boolean {
    return !!db.prepare("SELECT 1 AS x FROM meta WHERE k = 'built'").get();
  }

  built(): boolean { return SearchIndex.built(this.db); }

  static stats(db: DatabaseSync): { files: number; messages: number } {
    const f = (db.prepare('SELECT count(*) AS n FROM files').get() as { n: number }).n;
    const m = (db.prepare('SELECT count(*) AS n FROM msgs').get() as { n: number }).n;
    return { files: f, messages: m };
  }
}

/**
 * The search worker's side: reads the index the other worker writes, never writing. Opened when the
 * file is there with this schema, and again when it was made anew (another file).
 */
export class SearchIndexReader {
  private readonly file: string;
  private db: DatabaseSync | null = null;
  private ino = -1;

  constructor(file: string) {
    this.file = file;
  }

  private conn(): DatabaseSync | null {
    let ino: number;
    try { ino = statSync(this.file).ino; } catch { this.close(); return null; }
    if (this.db && ino === this.ino) {
      // Rebuilt in place for a new schema: read it again once it is ready.
      if (schemaOk(this.db)) return this.db;
      return null;
    }
    this.close();
    try {
      const db = open(this.file, true);
      this.db = db;
      this.ino = ino;
      return schemaOk(db) ? db : null;
    } catch { this.close(); return null; }
  }

  /**
   * `indexing`: no whole pass has ended on this index yet (not made yet, being made again for a new
   * schema, or still on its first pass): what it answers may lack the oldest conversations, and the
   * page says so. A failure opens it again next time.
   */
  private read<T>(fn: (db: DatabaseSync) => T, none: T): { value: T; indexing: boolean } {
    const db = this.conn();
    if (!db) return { value: none, indexing: true };
    try { return { value: fn(db), indexing: !SearchIndex.built(db) }; } catch (e) { this.close(); throw e; }
  }

  search(text: string, limit = 50): { hits: Hit[]; indexing: boolean } {
    const r = this.read((db) => SearchIndex.search(db, text, limit), []);
    return { hits: r.value, indexing: r.indexing };
  }

  usageSince(since: number): { rows: UsageRow[]; indexing: boolean } {
    const r = this.read((db) => SearchIndex.usageSince(db, since), []);
    return { rows: r.value, indexing: r.indexing };
  }

  usageTotalsSince(since: number): { sessions: UsageSessionTotal[]; agents: UsageAgentTotal[]; indexing: boolean } {
    const r = this.read((db) => SearchIndex.usageTotalsSince(db, since), { sessions: [], agents: [] });
    return { ...r.value, indexing: r.indexing };
  }

  stats(): { files: number; messages: number; indexing: boolean } {
    const r = this.read((db) => SearchIndex.stats(db), { files: 0, messages: 0 });
    return { ...r.value, indexing: r.indexing };
  }

  close(): void {
    try { this.db?.close(); } catch { /* closed */ }
    this.db = null;
    this.ino = -1;
  }
}
