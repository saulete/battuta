import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chmod, mkdir, writeFile } from 'node:fs/promises';
import { statSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { join } from 'node:path';
import { SearchIndex, SearchIndexReader } from '../src/system/search-index.ts';
import { conversationIndexHosts } from '../src/system/search-index-worker.ts';
import { Indexer } from '../src/core/search.ts';
import { localConversationReader } from '../src/system/local-reader.ts';
import { isScratchpad } from '../src/core/projects.ts';
import type { ConversationReader } from '../src/core/conversation-reader.ts';
import { tempDir, countMainThreadWrites } from './helpers.ts';

/**
 * Moving to schema 4: the index of before is made again in its own file, in the
 * writer's worker. Battuta's start does not wait; searches say «indexing» until a whole pass ends;
 * a cut rebuild goes on cleanly; the old index and the new one never take the disk together.
 */
const L = (o: Record<string, unknown>) => JSON.stringify(o);
const filler = 'carrito pago descuento reserva factura cliente pedido envío almacén precio tarjeta sesión ';
const user = (text: string, i: number) => L({ type: 'user', uuid: `u${i}`, cwd: '/w/tienda', timestamp: new Date(Date.UTC(2026, 10, 1, 9, 0, i % 60)).toISOString(), message: { role: 'user', content: text } });
const size = (file: string) => { let n = 0; for (const f of [file, `${file}-wal`]) { try { n += statSync(f).size; } catch { /* none */ } } return n; };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** An index as main left it (schema 3): `path` in the FTS table, one row per message. */
function oldIndex(file: string, rows: number): void {
  const db = new DatabaseSync(file);
  db.exec(`PRAGMA journal_mode = WAL;
    CREATE TABLE files (path TEXT PRIMARY KEY, session_id TEXT NOT NULL, offset INTEGER NOT NULL, file_id TEXT NOT NULL, cwd TEXT);
    CREATE VIRTUAL TABLE msgs USING fts5(body, session_id UNINDEXED, role UNINDEXED, at UNINDEXED, path UNINDEXED, tokenize = 'unicode61 remove_diacritics 2');
    CREATE TABLE usage (session_id TEXT NOT NULL, message_id TEXT NOT NULL, path TEXT NOT NULL, at INTEGER NOT NULL, model TEXT NOT NULL,
      input INTEGER NOT NULL, output INTEGER NOT NULL, cache_read INTEGER NOT NULL, cache_creation INTEGER NOT NULL, agent TEXT, PRIMARY KEY (session_id, message_id));
    CREATE INDEX usage_at ON usage (at);`);
  db.exec('BEGIN');
  const m = db.prepare('INSERT INTO msgs (body, session_id, role, at, path) VALUES (?, ?, ?, ?, ?)');
  for (let i = 0; i < rows; i++) m.run(`viejo ${i} ${filler.repeat(4)}`, `old-${i % 100}`, 'user', i, `/old/${i % 100}.jsonl`);
  db.prepare("INSERT INTO files VALUES ('/old/0.jsonl', 'old-0', 10, 'x', '/w')").run();
  db.exec('COMMIT; PRAGMA user_version = 3; PRAGMA wal_checkpoint(TRUNCATE);');
  db.close();
}

/** `n` transcripts of `per` messages each, every message with a word of its own (`u<file>x<i>`). */
async function transcripts(dir: string, n: number, per: number): Promise<string> {
  const claude = join(dir, 'claude');
  const p = join(claude, 'projects', '-w-tienda');
  await mkdir(p, { recursive: true });
  for (let f = 0; f < n; f++) {
    const lines = Array.from({ length: per }, (_, i) => user(`u${f}x${i} nuevo ${filler.repeat(4)}`, i));
    await writeFile(join(p, `${String(f).padStart(8, '0')}-1111-4111-8111-111111111111.jsonl`), lines.join('\n') + '\n');
  }
  return claude;
}

test('the old index is made again in the background: the start does not wait, searches say «indexing», the disk never holds both', async () => {
  const { dir, cleanup } = await tempDir();
  const file = join(dir, 'index.sqlite');
  oldIndex(file, 30_000);
  const oldSize = size(file);
  const claude = await transcripts(dir, 6, 2000);
  const hosts = conversationIndexHosts(file);
  // The rebuild runs in the writer's worker: its «open» is watched, not timed.
  const writer = hosts.writer.run.bind(hosts.writer);
  let rebuilding = false;
  let opened: Promise<unknown> | null = null;
  hosts.writer.run = (task) => {
    const r = writer(task);
    // Watched, never left unhandled: its failure is the test's to see where it awaits it.
    if ((task as { op: string }).op === 'open') { rebuilding = true; opened = r.finally(() => { rebuilding = false; }); opened.catch(() => {}); }
    return r;
  };
  // The search goes to its own worker while the rebuild runs: the indexer does not wait for it.
  const searcher = hosts.searcher.run.bind(hosts.searcher);
  let askedDuringRebuild: boolean | null = null;
  hosts.searcher.run = (task) => { askedDuringRebuild ??= rebuilding; return searcher(task); };
  // Nothing of the index written on this thread: the rebuild never stalls it (each write counted).
  const ix = new Indexer({ ...hosts, reader: localConversationReader(claude), skip: isScratchpad, slice: 256 * 1024 });
  const here = await countMainThreadWrites();
  let peak = 0;
  const timer = setInterval(() => { peak = Math.max(peak, size(file)); }, 5);
  try {
    ix.open();
    // A search while the old index is being emptied: asked of the searcher while the rebuild still
    // runs (an indexer that waited for it could not), and an answer saying it is being built.
    const during = await ix.search('viejo');
    assert.equal(askedDuringRebuild, true, 'asked while the rebuild ran: open() did not make it wait');
    assert.deepEqual(during, { hits: [], indexing: true }, 'nothing of the old one, and it says why');
    await opened;
    // The old index is gone from the disk before the new one is written.
    await hosts.writer.run({ op: 'states' });
    const emptied = size(file);
    assert.ok(emptied < oldSize / 10, `the old index gave its space back: ${oldSize} → ${emptied}`);
    // The first pass: while it runs, «indexing»; at its end, not.
    const pass = ix.pass();
    await sleep(30);
    const mid = await ix.search('nuevo');
    assert.equal(mid.indexing, true);
    await pass;
    const after = await ix.search('nuevo');
    assert.equal(after.indexing, false);
    assert.ok(after.hits.length > 0);
    for (const w of ['u0x0', 'u5x1999']) assert.equal((await ix.search(w)).hits.length, 1, w);
    assert.equal((await ix.search('viejo')).hits.length, 0);
    assert.equal((await ix.stats()).messages, 12_000);
    const newSize = size(file);
    assert.ok(peak < Math.max(oldSize, newSize) * 1.25, `never both at once: old ${oldSize}, new ${newSize}, peak ${peak}`);
    assert.equal(here.count(), 0, 'the main thread wrote nothing of the index: it kept going');
  } finally {
    clearInterval(timer);
    here.restore();
    await ix.close();
    await cleanup();
  }
});

test('a rebuild cut halfway (its worker killed) goes on from there: nothing old, no row twice', async () => {
  const { dir, cleanup } = await tempDir();
  const file = join(dir, 'index.sqlite');
  oldIndex(file, 2000);
  const claude = await transcripts(dir, 5, 1000);
  // The first Battuta: killed during its first pass (its writer terminated in the middle of a slice).
  const first = conversationIndexHosts(file);
  const local = localConversationReader(claude);
  let reads = 0;
  const reader: ConversationReader = { ...local, readFrom: async (c, offset, max) => { if (++reads === 4) void first.writer.stop(0); return local.readFrom(c, offset, max); } };
  const one = new Indexer({ ...first, reader, skip: isScratchpad, slice: 16 * 1024 });
  one.open();
  await one.pass();
  await one.close();
  // The second Battuta, on the same file.
  const second = conversationIndexHosts(file);
  const two = new Indexer({ ...second, reader: local, skip: isScratchpad, slice: 16 * 1024 });
  try {
    const cut = await two.stats();
    assert.ok(cut.messages > 0 && cut.messages < 5000, `cut halfway (${cut.messages} of 5000)`);
    assert.equal(cut.indexing, true, 'it says it is not done');
    await two.pass();
    const done = await two.stats();
    assert.deepEqual(done, { files: 5, messages: 5000, indexing: false }, 'every message once');
    for (const w of ['u0x0', 'u2x500', 'u4x999', 'u1x123']) assert.equal((await two.search(w)).hits[0]?.hits, 1, `${w}: once`);
    assert.equal((await two.search('viejo')).hits.length, 0, 'nothing of the old index');
  } finally {
    await two.close();
    await cleanup();
  }
});

test('cut between the rebuild\'s steps: the next start finds a file it understands and makes the new schema', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    // Cut after the old tables went (version still 3, nothing in it).
    const a = join(dir, 'a.sqlite');
    const db = new DatabaseSync(a);
    db.exec('PRAGMA user_version = 3;');
    db.close();
    // Cut with something of another schema left (a table of a newer attempt, rows in it).
    const b = join(dir, 'b.sqlite');
    oldIndex(b, 50);
    const db2 = new DatabaseSync(b);
    db2.exec("CREATE TABLE meta (k TEXT PRIMARY KEY, v TEXT NOT NULL); INSERT INTO meta VALUES ('built', '1'); CREATE TABLE leftover (x);");
    db2.close();
    // A file that says 4 but lacks `meta` (as an early version wrote them): before
    // it is made again, the searcher answers «indexing» instead of failing.
    const c = join(dir, 'c.sqlite');
    const db3 = new DatabaseSync(c);
    db3.exec(`CREATE TABLE files (id INTEGER PRIMARY KEY, path TEXT NOT NULL UNIQUE, session_id TEXT NOT NULL, offset INTEGER NOT NULL, file_id TEXT NOT NULL, cwd TEXT, next INTEGER NOT NULL DEFAULT 0);
      CREATE VIRTUAL TABLE msgs USING fts5(body, session_id UNINDEXED, role UNINDEXED, at UNINDEXED, tokenize = 'unicode61 remove_diacritics 2');
      CREATE TABLE usage (session_id TEXT NOT NULL, message_id TEXT NOT NULL, file INTEGER NOT NULL, at INTEGER NOT NULL, model TEXT NOT NULL,
        input INTEGER NOT NULL, output INTEGER NOT NULL, cache_read INTEGER NOT NULL, cache_creation INTEGER NOT NULL, agent TEXT, PRIMARY KEY (session_id, message_id));
      INSERT INTO msgs (rowid, body, session_id, role, at) VALUES (1, 'hola de antes', 's', 'user', 1);
      PRAGMA user_version = 4;`);
    db3.close();
    const early = new SearchIndexReader(c);
    try {
      assert.deepEqual(early.search('hola', 5), { hits: [], indexing: true });
      assert.deepEqual(early.usageSince(0), { rows: [], indexing: true });
    } finally { early.close(); }
    for (const f of [a, b, c]) {
      const ix = new SearchIndex(f);
      try {
        assert.deepEqual(ix.stats(), { files: 0, messages: 0 });
        assert.equal(ix.built(), false, 'not built: a pass has to run');
        ix.add('/x.jsonl', 's', '/w', 1, 'id', [{ body: 'hola', role: 'user', at: 1 }], []);
        assert.equal(ix.search('hola', 5).length, 1);
      } finally { ix.close(); }
      const check = new DatabaseSync(f, { readOnly: true });
      try {
        const names = (check.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'msgs_%' ORDER BY name").all() as { name: string }[]).map((r) => r.name);
        assert.deepEqual(names, ['files', 'meta', 'msgs', 'usage'], 'only the new tables');
      } finally { check.close(); }
    }
  } finally {
    await cleanup();
  }
});

test('a first pass that could not list the conversations does not make the index built; an empty folder does', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const claude = join(dir, 'claude');
    const local = localConversationReader(claude);
    const run = async (name: string, reader: ConversationReader) => {
      const ix = new Indexer({ ...conversationIndexHosts(join(dir, `${name}.sqlite`)), reader, skip: isScratchpad });
      try { await ix.pass(); return (await ix.stats()).indexing; } finally { await ix.close(); }
    };
    // No projects folder at all (Claude Code never ran): nothing to index, and that is whole.
    assert.equal(await local.listable!(), true);
    assert.equal(await run('none', local), false);
    // A folder that cannot be read just now: the listing is empty, and it says nothing about the conversations.
    assert.equal(await run('unreadable', { ...local, list: async () => [], listable: async () => false }), true, 'still indexing');
    // A reader that cannot tell: an empty listing counts as empty.
    const { listable: _, ...plain } = local;
    assert.equal(await run('plain', plain as ConversationReader), false);
    if (process.platform !== 'win32' && process.getuid?.() !== 0) {
      await mkdir(join(claude, 'projects'), { recursive: true });
      await chmod(join(claude, 'projects'), 0o000);
      try {
        assert.equal(await local.listable!(), false, 'the Mac door tells an unreadable folder');
        assert.equal(await run('locked', local), true);
      } finally { await chmod(join(claude, 'projects'), 0o755); }
      assert.equal(await local.listable!(), true, 'an empty folder is listable');
    }
  } finally {
    await cleanup();
  }
});
