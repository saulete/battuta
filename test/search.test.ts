import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, writeFile, appendFile, rm, readFile } from 'node:fs/promises';
import { chmodSync, statSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { join } from 'node:path';
import { SearchIndex, matchQuery, type IndexedMessage } from '../src/system/search-index.ts';
import { conversationIndexHosts, type ConversationIndexOptions } from '../src/system/search-index-worker.ts';
import { WorkerHost } from '../src/system/worker-host.ts';
import type { ReadTask, SearchWorkerData } from '../src/system/search-index-worker.ts';
import { Indexer, SearchUnavailable } from '../src/core/search.ts';
import { extract } from '../src/system/transcript-lines.ts';
import { localConversationReader } from '../src/system/local-reader.ts';
import { isScratchpad } from '../src/core/projects.ts';
import { tempDir, countMainThreadWrites } from './helpers.ts';

const L = (o: Record<string, unknown>) => JSON.stringify(o);
const user = (text: string, i: number, cwd = '/w/tienda') => L({ type: 'user', uuid: `u${i}`, cwd, timestamp: new Date(Date.UTC(2026, 10, 1, 9, 0, i)).toISOString(), message: { role: 'user', content: text } });
const asst = (text: string, i: number, id = `m${i}`) => L({ type: 'assistant', uuid: `a${i}`, timestamp: new Date(Date.UTC(2026, 10, 1, 9, 1, i % 60)).toISOString(), message: { id, role: 'assistant', model: 'claude-haiku', content: [{ type: 'text', text }], usage: { input_tokens: 10, output_tokens: 5, cache_read_input_tokens: 100, cache_creation_input_tokens: 0 } } });
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** An indexer over a Claude Code folder, with its two workers on a file of `dir`. */
const indexer = (dir: string, claude: string, o: ConversationIndexOptions & { slice?: number } = {}) => {
  const hosts = conversationIndexHosts(join(dir, 'index.sqlite'), o);
  return { hosts, ix: new Indexer({ ...hosts, reader: localConversationReader(claude), skip: isScratchpad, slice: o.slice ?? 64 * 1024 }) };
};

test('extract: words of the user and of Claude, usage once per message, no meta or commands', () => {
  const x = extract([
    user('Añade el descuento de otoño', 1),
    asst('Hecho', 2, 'same'), asst('y más', 3, 'same'),
    L({ type: 'user', isMeta: true, message: { role: 'user', content: 'meta' } }),
    L({ type: 'user', message: { role: 'user', content: '<command-name>/clear</command-name>' } }),
    L({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', content: 'secret output' }] } }),
    '{"broken',
  ]);
  assert.deepEqual(x.msgs.map((m) => m.body), ['Añade el descuento de otoño', 'Hecho', 'y más']);
  assert.equal(x.usage.length, 2, 'both entries; the index keeps one per message id');
});

test('the index: built in slices, grows from the end, restarts a rewritten file, no scratchpads, no accents', async () => {
  const { dir, cleanup } = await tempDir();
  const claude = join(dir, 'claude');
  const p = join(claude, 'projects', '-w-tienda');
  const scratch = join(claude, 'projects', '-tmp-scratch');
  await mkdir(p, { recursive: true });
  await mkdir(scratch, { recursive: true });
  const a = '11111111-1111-4111-8111-111111111111';
  const b = '22222222-2222-4222-8222-222222222222';
  const s = '33333333-3333-4333-8333-333333333333';
  const big: string[] = [];
  for (let i = 0; i < 3000; i++) big.push(i % 2 ? asst(`respuesta número ${i} sobre el carrito`, i, `m${i}`) : user(`pregunta ${i} del checkout`, i));
  big.push(user('El descuento de OTOÑO no se aplica', 9999));
  await writeFile(join(p, `${a}.jsonl`), big.join('\n') + '\n');
  await writeFile(join(p, `${b}.jsonl`), user('Migra las reservas', 1, '/w/reservas') + '\n' + '{"type":"user","message":{"role":"user","content":"a medias');
  await writeFile(join(scratch, `${s}.jsonl`), user('otoño secreto', 1, '/private/tmp/claude-501/x/0123abcd-0000-4000-8000-000000000000/scratchpad') + '\n');
  const { ix } = indexer(dir, claude);
  try {
    await ix.pass();
    let hits = (await ix.search('otono')).hits;
    assert.deepEqual(hits.map((h) => h.sessionId), [a], 'without accents; the scratchpad stays out');
    assert.match(hits[0]!.snippet, /\u0002OTOÑO\u0003/);
    assert.deepEqual((await ix.search('migr res')).hits.map((h) => h.sessionId), [b], 'prefixes, all words');
    assert.equal((await ix.search('a medias')).hits.length, 0, 'a line still being written waits');
    // It grows: the rest of the line arrives.
    await appendFile(join(p, `${b}.jsonl`), '"}}\n' + user('Y las cancelaciones', 2, '/w/reservas') + '\n');
    await ix.pass();
    assert.deepEqual((await ix.search('cancelaciones')).hits.map((h) => h.sessionId), [b]);
    assert.deepEqual((await ix.search('medias')).hits.map((h) => h.sessionId), [b]);
    assert.equal((await ix.usageSince(0)).rows.filter((u) => u.sessionId === a).length, 1500);
    // A subagent of session b: its tokens count, under its kind; its words are not searched.
    const sub = join(p, b, 'subagents');
    await mkdir(sub, { recursive: true });
    await writeFile(join(sub, 'agent-abc123.jsonl'), L({ type: 'assistant', isSidechain: true, timestamp: new Date().toISOString(), message: { id: 'sm1', role: 'assistant', model: 'claude-haiku', content: [{ type: 'text', text: 'subagentword' }], usage: { input_tokens: 7, output_tokens: 3, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 } } }) + '\n');
    await writeFile(join(sub, 'agent-abc123.meta.json'), JSON.stringify({ agentType: 'Explore' }));
    await ix.pass();
    assert.deepEqual((await ix.usageSince(0)).rows.filter((u) => u.agent).map((u) => [u.sessionId, u.agent, u.input + u.output]), [[b, 'Explore', 10]]);
    // The totals are worked out in SQL: one row per session and per agent, not every message row.
    const totals = await ix.usageTotalsSince(0);
    assert.equal(totals.sessions.find((x) => x.sessionId === a)?.tokens, 1500 * 115);
    assert.deepEqual(totals.agents.map((x) => [x.agent, x.tokens, x.runs]), [['Explore', 10, 1]]);
    assert.equal(totals.indexing, false);
    assert.equal((await ix.search('subagentword')).hits.length, 0);
    // Rewritten (a new file in its place, shorter): read again from the start.
    await rm(join(p, `${b}.jsonl`));
    await writeFile(join(p, `${b}.jsonl`), user('Otra cosa', 1, '/w/reservas') + '\n');
    await ix.pass();
    assert.equal((await ix.search('cancelaciones')).hits.length, 0);
    assert.deepEqual((await ix.search('otra')).hits.map((h) => h.sessionId), [b]);
    // Deleted: gone from the index.
    await rm(join(p, `${a}.jsonl`));
    await ix.pass();
    assert.equal((await ix.search('otono')).hits.length, 0);
    assert.equal((await ix.search('" OR *')).hits.length, 0, 'query syntax is not passed through');
    assert.deepEqual(await ix.stats(), { files: 3, messages: 1, indexing: false }, 'b, its subagent (tokens only) and the scratchpad (left out)');
  } finally {
    await ix.close();
    await cleanup();
  }
});

// ---------- the same results as the earlier search (schema 3) ----------

/** A synthetic corpus, the same on every run: sessions of short and long messages, some repeated word for word (ties). */
function corpus(): { path: string; sessionId: string; msgs: IndexedMessage[] }[] {
  let seed = 7;
  const rnd = () => { seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  const words = 'carrito pago descuento otoño reserva cancelación factura cliente pedido envío almacén precio tarjeta sesión índice consulta prueba error rama migración página botón correo informe rendimiento memoria hilo tarea rutina proyecto carpeta fichero búsqueda filtro Ñandú CAFÉ'.split(' ');
  const pick = () => words[Math.floor(rnd() * words.length)]!;
  const out: { path: string; sessionId: string; msgs: IndexedMessage[] }[] = [];
  for (let f = 0; f < 70; f++) {
    const sessionId = `${String(f).padStart(8, '0')}-0000-4000-8000-000000000000`;
    const msgs: IndexedMessage[] = [];
    const n = 20 + Math.floor(rnd() * 60);
    for (let i = 0; i < n; i++) {
      const len = rnd() < 0.1 ? 300 + Math.floor(rnd() * 400) : 3 + Math.floor(rnd() * 25);
      const body = rnd() < 0.08 ? 'el pago del carrito falla' : Array.from({ length: len }, pick).join(' ');
      msgs.push({ body, role: i % 2 ? 'assistant' : 'user', at: Date.UTC(2026, 9, 1) + f * 3_600_000 + i * 1000 });
    }
    out.push({ path: `/claude/projects/-w-p${f % 5}/${sessionId}.jsonl`, sessionId, msgs });
  }
  return out;
}

/** The earlier search (schema 3, `path` in the FTS table, a snippet for each of 2000 rows). */
function searchBefore(files: ReturnType<typeof corpus>): (text: string, limit: number) => unknown[] {
  const db = new DatabaseSync(':memory:');
  db.exec("CREATE VIRTUAL TABLE msgs USING fts5(body, session_id UNINDEXED, role UNINDEXED, at UNINDEXED, path UNINDEXED, tokenize = 'unicode61 remove_diacritics 2')");
  const m = db.prepare('INSERT INTO msgs (body, session_id, role, at, path) VALUES (?, ?, ?, ?, ?)');
  for (const f of files) for (const x of f.msgs) m.run(x.body, f.sessionId, x.role, x.at, f.path);
  return (text, limit) => {
    const q = matchQuery(text);
    if (!q) return [];
    const rows = db.prepare(`
      SELECT session_id, role, at, snippet(msgs, 0, '\u0002', '\u0003', '…', 14) AS snippet, rank
      FROM msgs WHERE msgs MATCH ? ORDER BY rank LIMIT 2000`).all(q) as { session_id: string; role: string; at: number; snippet: string }[];
    const by = new Map<string, { sessionId: string; role: string; at: number; snippet: string; hits: number }>();
    for (const r of rows) {
      const h = by.get(r.session_id);
      if (h) h.hits += 1;
      else by.set(r.session_id, { sessionId: r.session_id, role: r.role, at: Number(r.at), snippet: r.snippet, hits: 1 });
    }
    return [...by.values()].slice(0, limit);
  };
}

test('the same hits, order, passages and counts as the earlier search (golden comparison on a synthetic corpus)', () => {
  const files = corpus();
  const before = searchBefore(files);
  const now = new SearchIndex(':memory:');
  try {
    for (const f of files) now.add(f.path, f.sessionId, '/w', 1, 'id', f.msgs, []);
    const rows = files.reduce((n, f) => n + f.msgs.length, 0);
    assert.ok(rows > 3000, `enough rows for the 2000 cap (${rows})`);
    const queries = ['carrito', 'pago carrito', 'otono', 'OTOÑO pago', 'cancel', 'nandu', 'café', 'factura cliente pedido', 'rama migr', 'el pago del carrito falla', 'zzz', '" OR *', 'p', 'b'];
    let compared = 0;
    for (const q of queries) {
      for (const limit of [1, 5, 50, 200]) {
        const want = before(q, limit);
        assert.deepEqual(now.search(q, limit), want, `"${q}" limit ${limit}`);
        compared += want.length;
      }
    }
    assert.ok(compared > 500, `hits compared (${compared})`);
  } finally { now.close(); }
});

// ---------- forget and prune ----------

test('forget and prune: only the files that go lose their rows (by rowid range), in one transaction; the file gives the space back', async () => {
  const { dir, cleanup } = await tempDir();
  const file = join(dir, 'index.sqlite');
  const ix = new SearchIndex(file);
  const words = (w: string, n: number): IndexedMessage[] => Array.from({ length: n }, (_, i) => ({ body: `${w} número ${i} ${'relleno '.repeat(40)}`, role: 'user', at: i }));
  const u = (id: string) => [{ messageId: id, at: 1, model: 'claude-haiku', input: 1, output: 1, cacheRead: 0, cacheCreation: 0 }];
  try {
    ix.add('/a.jsonl', 'A', '/w', 10, 'ia', words('alfa', 50), u('ma'));
    ix.add('/b.jsonl', 'B', '/w', 10, 'ib', words('beta', 50), u('mb'));
    ix.add('/c.jsonl', 'C', '/w', 10, 'ic', words('gamma', 50), u('mc'));
    ix.add('/c.jsonl', 'C', '/w', 20, 'ic', words('delta', 5), []);
    assert.deepEqual(ix.stats(), { files: 3, messages: 155 });
    // Prune: b is gone.
    assert.equal(ix.prune(new Set(['/a.jsonl', '/c.jsonl'])), 1);
    assert.deepEqual(ix.stats(), { files: 2, messages: 105 });
    assert.equal(ix.search('beta', 50).length, 0);
    assert.equal(ix.search('alfa', 50).length, 1);
    assert.deepEqual(ix.usageSince(0).map((x) => x.sessionId).sort(), ['A', 'C']);
    assert.equal(ix.prune(['/a.jsonl', '/c.jsonl']), 0, 'nothing more');
    // Forget: a goes, c stays whole (its two slices).
    ix.forget('/a.jsonl');
    assert.equal(ix.fileState('/a.jsonl'), null);
    assert.deepEqual(ix.stats(), { files: 1, messages: 55 });
    assert.equal(ix.search('gamma', 5)[0]!.hits, 50);
    assert.equal(ix.search('delta', 5)[0]!.hits, 5);
    // Replaced (reset): what c said before goes in the same write.
    ix.add('/c.jsonl', 'C', '/w', 7, 'ic2', words('epsilon', 3), u('mc2'), null, true);
    assert.equal(ix.search('gamma', 5).length, 0);
    assert.equal(ix.search('epsilon', 5)[0]!.hits, 3);
    assert.deepEqual(ix.fileState('/c.jsonl'), { offset: 7, id: 'ic2', sessionId: 'C', cwd: '/w' });
    assert.deepEqual(ix.usageSince(0).map((x) => x.sessionId), ['C']);
    // Space: a big file in, then out; at the end of the pass the file is small again.
    ix.add('/big.jsonl', 'Z', '/w', 10, 'iz', words('zeta', 4000), []);
    ix.finish();
    const full = statSync(file).size;
    ix.prune(['/c.jsonl']);
    ix.finish();
    const after = statSync(file).size;
    assert.ok(after < full / 3, `the space came back: ${full} → ${after}`);
    // The delete by file goes through the rowid range and the usage index, never through the whole table.
    const db = new DatabaseSync(file, { readOnly: true });
    try {
      const plan = (sql: string) => (db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all() as { detail: string }[]).map((r) => r.detail).join(' | ');
      assert.match(plan('DELETE FROM usage WHERE file IN (SELECT value FROM json_each(\'[1]\'))'), /USING (COVERING )?INDEX usage_file/);
      assert.match(plan('DELETE FROM msgs WHERE rowid >= 1 AND rowid < 2'), /VIRTUAL TABLE INDEX 0:></, 'a rowid range, not a scan');
    } finally { db.close(); }
  } finally {
    ix.close();
    await cleanup();
  }
});

test('an index of another schema is made again in place, readable by the user only', { skip: process.platform === 'win32' && 'Windows has no POSIX file modes: there is no 0600 to check' }, async () => {
  const { dir, cleanup } = await tempDir();
  const file = join(dir, 'index.sqlite');
  const old = new DatabaseSync(file);
  old.exec("CREATE VIRTUAL TABLE msgs USING fts5(body, session_id UNINDEXED, role UNINDEXED, at UNINDEXED, path UNINDEXED); INSERT INTO msgs VALUES ('viejo', 's', 'user', 1, '/x'); PRAGMA user_version = 3;");
  old.close();
  chmodSync(file, 0o644);
  const ix = new SearchIndex(file);
  try {
    assert.deepEqual(ix.stats(), { files: 0, messages: 0 });
    assert.equal(ix.search('viejo', 5).length, 0);
    assert.equal(statSync(file).mode & 0o777, 0o600);
    const db = new DatabaseSync(file, { readOnly: true });
    try {
      assert.equal((db.prepare('PRAGMA user_version').get() as { user_version: number }).user_version, 4);
      assert.equal((db.prepare('PRAGMA auto_vacuum').get() as { auto_vacuum: number }).auto_vacuum, 2, 'incremental');
    } finally { db.close(); }
  } finally {
    ix.close();
    await cleanup();
  }
});

// ---------- off the server's thread ----------

test('a long pass never stalls the main thread, and a search during it answers at once', async (t) => {
  const { dir, cleanup } = await tempDir();
  const claude = join(dir, 'claude');
  const p = join(claude, 'projects', '-w-tienda');
  await mkdir(p, { recursive: true });
  const filler = 'carrito pago descuento reserva factura cliente pedido envío almacén precio '.repeat(12);
  for (let f = 0; f < 3; f++) {
    const lines: string[] = [];
    for (let i = 0; i < 12_000; i++) lines.push(i % 2 ? asst(`${filler} r${i}`, i, `m${f}-${i}`) : user(`${filler} p${i}`, i));
    await writeFile(join(p, `${f}${'1111111-1111-4111-8111-111111111111'}.jsonl`), lines.join('\n') + '\n');
  }
  await writeFile(join(p, '99999999-1111-4111-8111-111111111111.jsonl'), user('una aguja en el pajar', 1) + '\n');
  // Big slices (a whole 12 MB file each): parsing and writing one here would stall the thread for
  // hundreds of ms; reading it through the door and handing the lines over costs tens.
  const { hosts, ix } = indexer(dir, claude, { slice: 16 * 1024 * 1024 });
  // The work is counted, not the gaps of a timer (under load the system stalls this thread
  // whatever runs on it). On this thread: no slice parsed or written, ever (each SearchIndex write
  // here is counted). In the writer: each slice, in flight while the searches answer.
  const here = await countMainThreadWrites();
  const writer = hosts.writer.run.bind(hosts.writer);
  let adds = 0;
  let addsDone = 0;
  let parsedHere = false;
  hosts.writer.run = (task) => {
    if ((task as { op: string }).op !== 'add') return writer(task);
    adds++;
    // What goes to the writer is the transcript's own lines: parsing them is the writer's too.
    const t = task as { lines?: unknown[]; msgs?: unknown };
    if (!Array.isArray(t.lines) || t.lines.some((l) => typeof l !== 'string') || 'msgs' in t) parsedHere = true;
    return writer(task).finally(() => { addsDone++; });
  };
  try {
    let passDone = false;
    const pass = ix.pass().then(() => { passDone = true; });
    // Searches while it runs, until the newest file (written first) is found, and until one answers
    // whole inside one slice's write: a search that waited for the writer could never do that.
    let during: Awaited<ReturnType<typeof ix.search>>['hits'] = [];
    let insideAWrite = false;
    while (!passDone && !(during.length && insideAWrite)) {
      const before = { adds, addsDone };
      const hits = (await ix.search('aguja')).hits;
      if (hits.length) during = hits;
      if (before.adds > before.addsDone && addsDone === before.addsDone && adds === before.adds) insideAWrite = true;
      await sleep(5);
    }
    const whilePass = !passDone;
    await pass;
    t.diagnostic(`${adds} slices written by the writer; ${here.count()} index writes on this thread`);
    assert.ok(whilePass, 'the search ran while the pass did');
    assert.deepEqual(during.map((h) => h.sessionId), ['99999999-1111-4111-8111-111111111111'], 'the newest file was in first');
    assert.ok(insideAWrite, 'a search answered while one slice was being written: it did not wait for the pass');
    assert.ok(adds >= 3, `the big files went to the writer in slices (${adds})`);
    assert.equal(parsedHere, false, 'the slices go to the writer unparsed: nothing parsed on this thread');
    assert.equal(here.count(), 0, 'nothing written on this thread: it never stalls it');
    assert.equal((await ix.stats()).messages, 36_001);
  } finally {
    here.restore();
    await ix.close();
    await cleanup();
  }
});

test('the search worker crashes or hangs: an error at once, never a wait, then it answers again', async () => {
  const { dir, cleanup } = await tempDir();
  const claude = join(dir, 'claude');
  const p = join(claude, 'projects', '-w-tienda');
  await mkdir(p, { recursive: true });
  const id = '11111111-1111-4111-8111-111111111111';
  await writeFile(join(p, `${id}.jsonl`), user('El descuento de otoño', 1) + '\n');
  // The searcher's wait before it starts again goes by a clock of the test's own, never the
  // computer's (under load, 2 s of real time pass between any two lines here).
  const url = new URL('./search-crash-worker.ts', import.meta.url);
  const file = join(dir, 'index.sqlite');
  let clock = 1_000_000;
  const searcher = new WorkerHost<ReadTask, unknown>({
    // As conversationIndexHosts makes it, with the test's clock and a 1 s limit.
    url, workerData: { kind: 'search-read', file } satisfies SearchWorkerData, resourceLimits: { maxOldGenerationSizeMb: 512 }, itemTimeoutMs: 1000, taskTimeoutMs: 1000,
    backoff: { baseMs: 2000, maxMs: 2000 }, now: () => clock,
  });
  const ix = new Indexer({ ...conversationIndexHosts(file, { url }), searcher, reader: localConversationReader(claude), skip: isScratchpad, slice: 64 * 1024 });
  try {
    await ix.pass();
    assert.equal((await ix.search('otono')).hits.length, 1);
    await assert.rejects(ix.search('crash-now'), SearchUnavailable);
    // Starting again (its 2 s not over on its clock): answered at once, without asking a worker.
    await assert.rejects(ix.search('otono'), (e: unknown) => e instanceof SearchUnavailable && /restarting/.test(e.message));
    await assert.rejects(ix.usageSince(0), (e: unknown) => e instanceof SearchUnavailable && /restarting/.test(e.message));
    clock += 2001;
    assert.equal((await ix.search('otono')).hits.length, 1, 'back');
    // A search that never ends: stopped at its limit, then back.
    await assert.rejects(ix.search('hang-now'), SearchUnavailable);
    await assert.rejects(ix.search('otono'), (e: unknown) => e instanceof SearchUnavailable && /restarting/.test(e.message));
    clock += 2001;
    assert.equal((await ix.search('otono')).hits.length, 1, 'back again');
  } finally {
    await ix.close();
    await cleanup();
  }
});

test('a transcript that kills the writer is left out until it changes; the pass goes on with the rest', async () => {
  const { dir, cleanup } = await tempDir();
  const claude = join(dir, 'claude');
  const p = join(claude, 'projects', '-w-tienda');
  await mkdir(p, { recursive: true });
  const good = '11111111-1111-4111-8111-111111111111';
  const bad = '22222222-2222-4222-8222-222222222222';
  await writeFile(join(p, `${good}.jsonl`), user('Las reservas de verano', 1) + '\n');
  await sleep(20);
  await writeFile(join(p, `${bad}.jsonl`), user('KILL-THE-WORKER verano', 1) + '\n');
  const { ix, hosts } = indexer(dir, claude, { url: new URL('./search-crash-worker.ts', import.meta.url), backoff: { baseMs: 50, maxMs: 50 } });
  const errors: unknown[] = [];
  const log = console.error;
  console.error = (...a: unknown[]) => { errors.push(a.join(' ')); };
  try {
    await ix.pass();
    assert.deepEqual((await ix.search('verano')).hits.map((h) => h.sessionId), [good], 'the other one is in');
    assert.ok(errors.some((e) => String(e).includes('left out')), 'said why');
    const starts = hosts.writer.starts;
    await ix.pass();
    assert.equal(hosts.writer.starts, starts, 'not tried again while it is the same');
  } finally {
    console.error = log;
    await ix.close();
    await cleanup();
  }
});

test('a pruned conversation leaves no readable text in the index file (secure_delete), with others kept', async () => {
  const { dir, cleanup } = await tempDir();
  const file = join(dir, 'index.sqlite');
  const ix = new SearchIndex(file);
  try {
    const secret = 'Marcador-del-caso-inventado-5e21';
    const keep = 'Se-queda-en-el-indice-0b77';
    ix.add('/c/gone.jsonl', 'gone', '/w', 1, 'a', [{ body: `${secret} ${'relleno '.repeat(20)}`, role: 'user', at: 1 }], []);
    ix.add('/c/kept.jsonl', 'kept', '/w', 1, 'b', [{ body: keep, role: 'user', at: 2 }], []);
    ix.finish();
    assert.equal(ix.prune(['/c/kept.jsonl']), 1);
    ix.finish();
    ix.close();
    const bytes = Buffer.concat([await readFile(file), await readFile(`${file}-wal`).catch(() => Buffer.alloc(0))]);
    assert.equal(bytes.includes(Buffer.from(keep)), true);
    assert.equal(bytes.includes(Buffer.from(secret)), false);
  } finally { try { ix.close(); } catch { /* closed */ } await cleanup(); }
});
