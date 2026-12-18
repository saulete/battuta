import { DatabaseSync } from 'node:sqlite';
import { chmodSync, mkdirSync, rmSync, statSync } from 'node:fs';
import { dirname } from 'node:path';
// The same query as the conversations' index: every word, as a prefix.
import { matchQuery } from './search-index.ts';

/**
 * The text index of the projects' documents (Documental, spec 6): `node:sqlite` with
 * FTS5 in a file of its own (`docs.sqlite`, apart from the conversations' index.sqlite). Its path is
 * always a parameter. It holds copies of what the documents
 * say, never anything else, and can be deleted at any time: it is built again.
 *
 * One row per document (`docs`: its folder, path, size and time, or why it was left out) and its
 * text in pieces (`chunks`), so a match points at a passage and `hits` counts the passages that
 * match. A piece's rowid is its document's id times CHUNK_SPAN plus its number, so a document's
 * pieces go with one range, without reading the others.
 *
 * Nothing that leaves the index stays in the file: FTS5 `secure-delete` takes its words out of the
 * index, `secure_delete` overwrites the pages it freed, and each pass ends with the write-ahead log
 * emptied (wal_checkpoint TRUNCATE).
 *
 * Written by one connection only (the worker, doc-index-worker.ts); the server only reads.
 */
export interface DocRow { id: number; size: number; mtimeMs: number; state: 'ok' | 'skipped'; why: string | null; chunks: number }
export interface DocMatch { root: string; rel: string; mtimeMs: number; snippet: string; hits: number }
export interface DocStats { documents: number; skipped: number; lastPass: number | null; bytes: number }

const SCHEMA = 1;
/** Pieces a document may have (with CHUNK_CHARS, more than the text kept per document). */
export const CHUNK_SPAN = 4096;
/** Characters per piece, cut at a line or a space when there is one. */
export const CHUNK_CHARS = 2000;

/** Into pieces of about CHUNK_CHARS, at most CHUNK_SPAN of them. */
export function chunksOf(text: string): string[] {
  const out: string[] = [];
  let at = 0;
  while (at < text.length && out.length < CHUNK_SPAN) {
    let end = Math.min(text.length, at + CHUNK_CHARS);
    if (end < text.length) {
      const nl = text.lastIndexOf('\n', end);
      const sp = text.lastIndexOf(' ', end);
      const cut = nl > at + CHUNK_CHARS / 2 ? nl : sp > at + CHUNK_CHARS / 2 ? sp : end;
      end = cut;
    }
    const piece = text.slice(at, end).trim();
    if (piece) out.push(piece);
    at = end;
  }
  return out;
}

const open = (file: string, readOnly: boolean): DatabaseSync => {
  const db = new DatabaseSync(file, readOnly ? { readOnly: true } : {});
  if (!readOnly) db.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA secure_delete = ON;');
  db.exec('PRAGMA busy_timeout = 2000;');
  return db;
};

const version = (db: DatabaseSync) => (db.prepare('PRAGMA user_version').get() as { user_version: number }).user_version;


export class DocIndex {
  private db: DatabaseSync;
  readonly file: string;

  /** The writer: makes the file and its tables (a broken file is deleted and made again). */
  constructor(file: string) {
    this.file = file;
    if (file !== ':memory:') mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
    let v: number;
    try {
      this.db = open(file, false);
      v = version(this.db);
    } catch (e) {
      if (file === ':memory:') throw e;
      console.error('docs.sqlite unreadable, building it again:', e);
      DocIndex.remove(file);
      this.db = open(file, false);
      v = 0;
    }
    // It holds copies of documents: readable by the user only.
    if (file !== ':memory:') for (const f of [file, `${file}-wal`, `${file}-shm`]) { try { chmodSync(f, 0o600); } catch { /* not there yet */ } }
    // A damaged file can open and fail here: its connection is closed before the pass rebuilds it.
    if (v !== SCHEMA) try {
      this.db.exec('DROP TABLE IF EXISTS docs; DROP TABLE IF EXISTS chunks; DROP TABLE IF EXISTS meta;');
      this.db.exec(`
        CREATE TABLE docs (id INTEGER PRIMARY KEY, root TEXT NOT NULL, rel TEXT NOT NULL, size INTEGER NOT NULL, mtime REAL NOT NULL,
          state TEXT NOT NULL, why TEXT, chunks INTEGER NOT NULL DEFAULT 0, UNIQUE (root, rel));
        CREATE VIRTUAL TABLE chunks USING fts5(body, tokenize = 'unicode61 remove_diacritics 2');
        INSERT INTO chunks (chunks, rank) VALUES ('secure-delete', 1);
        CREATE TABLE meta (k TEXT PRIMARY KEY, v TEXT NOT NULL);
        PRAGMA user_version = ${SCHEMA};
      `);
    } catch (e) {
      this.close();
      throw e;
    }
  }

  /** The index's files, gone (a damaged one: it is built again). */
  static remove(file: string): void {
    for (const f of [file, `${file}-wal`, `${file}-shm`]) rmSync(f, { force: true });
  }

  /** Every document kept for a folder, by its path from it. */
  rows(root: string): Map<string, DocRow> {
    const out = new Map<string, DocRow>();
    const all = this.db.prepare('SELECT id, rel, size, mtime, state, why, chunks FROM docs WHERE root = ?').all(root) as { id: number; rel: string; size: number; mtime: number; state: string; why: string | null; chunks: number }[];
    for (const r of all) out.set(r.rel, { id: r.id, size: r.size, mtimeMs: r.mtime, state: r.state === 'ok' ? 'ok' : 'skipped', why: r.why, chunks: r.chunks });
    return out;
  }

  roots(): string[] {
    return (this.db.prepare('SELECT DISTINCT root FROM docs').all() as { root: string }[]).map((r) => r.root);
  }

  /** A document's text (null: left out, with why), in place of what was kept before. */
  put(root: string, rel: string, size: number, mtimeMs: number, text: string | null, why: string | null = null): void {
    this.tx(() => {
      const old = this.db.prepare('SELECT id, chunks FROM docs WHERE root = ? AND rel = ?').get(root, rel) as { id: number; chunks: number } | undefined;
      if (old) this.dropChunks(old.id, old.chunks);
      const pieces = text === null ? [] : chunksOf(text);
      const state = text === null ? 'skipped' : 'ok';
      let id: number;
      if (old) {
        this.db.prepare('UPDATE docs SET size = ?, mtime = ?, state = ?, why = ?, chunks = ? WHERE id = ?').run(size, mtimeMs, state, why, pieces.length, old.id);
        id = old.id;
      } else {
        id = Number(this.db.prepare('INSERT INTO docs (root, rel, size, mtime, state, why, chunks) VALUES (?, ?, ?, ?, ?, ?, ?)').run(root, rel, size, mtimeMs, state, why, pieces.length).lastInsertRowid);
      }
      const ins = this.db.prepare('INSERT INTO chunks (rowid, body) VALUES (?, ?)');
      pieces.forEach((p, i) => ins.run(id * CHUNK_SPAN + i, p));
    });
  }

  /** Documents that are gone, or no longer may be here. */
  drop(root: string, rels: string[]): void {
    if (!rels.length) return;
    this.tx(() => {
      const get = this.db.prepare('SELECT id, chunks FROM docs WHERE root = ? AND rel = ?');
      const del = this.db.prepare('DELETE FROM docs WHERE id = ?');
      for (const rel of rels) {
        const r = get.get(root, rel) as { id: number; chunks: number } | undefined;
        if (!r) continue;
        this.dropChunks(r.id, r.chunks);
        del.run(r.id);
      }
    });
  }

  /** A folder that is no longer a project: all of it. */
  dropRoot(root: string): void {
    this.drop(root, [...this.rows(root).keys()]);
  }

  /**
   * Up to `n` documents of a folder that leaves, in one transaction: a big folder goes in pieces, each
   * one kept once written (secure_delete makes each document slow to take out). How many went.
   */
  dropSome(root: string, n: number): number {
    const ids = (this.db.prepare('SELECT rel FROM docs WHERE root = ? LIMIT ?').all(root, n) as { rel: string }[]).map((r) => r.rel);
    this.drop(root, ids);
    return ids.length;
  }

  /** How many documents are kept, of one folder or of all. */
  count(root?: string): number {
    const r = (root === undefined ? this.db.prepare('SELECT COUNT(*) AS n FROM docs').get() : this.db.prepare('SELECT COUNT(*) AS n FROM docs WHERE root = ?').get(root)) as { n: number };
    return Number(r.n);
  }

  meta(k: string): string | null {
    const r = this.db.prepare('SELECT v FROM meta WHERE k = ?').get(k) as { v: string } | undefined;
    return r?.v ?? null;
  }

  private dropChunks(id: number, n: number): void {
    if (n > 0) this.db.prepare('DELETE FROM chunks WHERE rowid >= ? AND rowid < ?').run(id * CHUNK_SPAN, id * CHUNK_SPAN + CHUNK_SPAN);
  }

  setMeta(k: string, v: string): void {
    this.db.prepare('INSERT INTO meta (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v').run(k, v);
  }

  /**
   * The file gives back the space its dropped documents left (VACUUM), when that is at least
   * `minFree` bytes and a quarter of it: `done`, `none` (nothing worth giving back) or `failed` (a
   * reader kept it busy, or no room for the copy VACUUM makes).
   */
  compact(minFree: number): 'done' | 'none' | 'failed' {
    try {
      const n = (q: string) => Number(Object.values(this.db.prepare(q).get() as Record<string, unknown>)[0]);
      const pages = n('PRAGMA page_count');
      const free = n('PRAGMA freelist_count');
      const size = n('PRAGMA page_size');
      if (free * size < minFree || free * 4 < pages) return 'none';
      this.db.exec('VACUUM');
      return 'done';
    } catch {
      return 'failed';
    }
  }

  /** The end of a pass: the log written into the file and emptied. */
  checkpoint(): void {
    try { this.db.exec('PRAGMA wal_checkpoint(TRUNCATE)'); } catch { /* a reader in the middle: next pass */ }
  }

  close(): void {
    try { this.db.close(); } catch { /* closed */ }
  }

  private tx(fn: () => void): void {
    this.db.exec('BEGIN');
    try { fn(); this.db.exec('COMMIT'); } catch (e) { this.db.exec('ROLLBACK'); throw e; }
  }

  // ---------- reading (also from the reader below) ----------

  static search(db: DatabaseSync, text: string, limit: number): DocMatch[] {
    const q = matchQuery(text);
    if (!q) return [];
    const rows = db.prepare(`SELECT rowid AS id, snippet(chunks, 0, '\u0002', '\u0003', '…', 16) AS snippet FROM chunks WHERE chunks MATCH ? ORDER BY rank LIMIT 2000`).all(q) as { id: number; snippet: string }[];
    const by = new Map<number, { snippet: string; hits: number }>();
    for (const r of rows) {
      const doc = Math.floor(Number(r.id) / CHUNK_SPAN);
      const h = by.get(doc);
      if (h) h.hits += 1;
      else by.set(doc, { snippet: r.snippet, hits: 1 });
    }
    const get = db.prepare("SELECT root, rel, mtime FROM docs WHERE id = ? AND state = 'ok'");
    const out: DocMatch[] = [];
    for (const [id, h] of by) {
      if (out.length >= limit) break;
      const d = get.get(id) as { root: string; rel: string; mtime: number } | undefined;
      if (d) out.push({ root: d.root, rel: d.rel, mtimeMs: Number(d.mtime), snippet: h.snippet, hits: h.hits });
    }
    return out;
  }

  static stats(db: DatabaseSync, file: string): DocStats {
    const n = (state: string) => (db.prepare('SELECT count(*) AS n FROM docs WHERE state = ?').get(state) as { n: number }).n;
    const last = db.prepare("SELECT v FROM meta WHERE k = 'lastPass'").get() as { v: string } | undefined;
    return { documents: n('ok'), skipped: n('skipped'), lastPass: last ? Number(last.v) : null, bytes: fileBytes(file) };
  }

  search(text: string, limit = 50): DocMatch[] { return DocIndex.search(this.db, text, limit); }
  stats(): DocStats { return DocIndex.stats(this.db, this.file); }
}

/** What the index takes on disk, its log included. */
export function fileBytes(file: string): number {
  let n = 0;
  for (const f of [file, `${file}-wal`]) { try { n += statSync(f).size; } catch { /* none */ } }
  return n;
}

/**
 * The server's side: reads the index the worker writes, never writing. Opened when the file is
 * there, and again when the worker made it anew (another file, or another schema).
 */
export class DocIndexReader {
  private readonly file: string;
  private db: DatabaseSync | null = null;
  private ino = -1;

  constructor(file: string) {
    this.file = file;
  }

  private conn(): DatabaseSync | null {
    let ino: number;
    try { ino = statSync(this.file).ino; } catch { this.close(); return null; }
    if (this.db && ino === this.ino) return this.db;
    this.close();
    try {
      const db = open(this.file, true);
      if (version(db) !== SCHEMA) { db.close(); return null; }
      this.db = db;
      this.ino = ino;
      return db;
    } catch { return null; }
  }

  search(text: string, limit = 50): DocMatch[] {
    const db = this.conn();
    if (!db) return [];
    try { return DocIndex.search(db, text, limit); } catch { this.close(); return []; }
  }

  stats(): DocStats {
    const db = this.conn();
    const none = { documents: 0, skipped: 0, lastPass: null, bytes: fileBytes(this.file) };
    if (!db) return none;
    try { return DocIndex.stats(db, this.file); } catch { this.close(); return none; }
  }

  close(): void {
    try { this.db?.close(); } catch { /* closed */ }
    this.db = null;
    this.ino = -1;
  }
}
