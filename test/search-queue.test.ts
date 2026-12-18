import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { conversationIndexHosts, writer, type WriteTask } from '../src/system/search-index-worker.ts';
import { Indexer, SearchSuperseded, SearchUnavailable } from '../src/core/search.ts';
import { extract } from '../src/system/transcript-lines.ts';
import { localConversationReader } from '../src/system/local-reader.ts';
import { isScratchpad } from '../src/core/projects.ts';
import { tempDir } from './helpers.ts';

/** The searcher's queue and a file the index will not take. */
const L = (o: Record<string, unknown>) => JSON.stringify(o);
const user = (text: string, i: number) => L({ type: 'user', uuid: `u${i}`, cwd: '/w/tienda', timestamp: new Date(Date.UTC(2026, 10, 1, 9, 0, i)).toISOString(), message: { role: 'user', content: text } });
const settled = <T>(p: Promise<T>) => p.then((v) => ({ ok: true as const, v, at: performance.now() }), (e: unknown) => ({ ok: false as const, e, at: performance.now() }));
const noCtx = { item: () => {}, idle: () => {}, stopping: () => false };

async function corpus(dir: string, files: Record<string, string[]>): Promise<string> {
  const claude = join(dir, 'claude');
  const p = join(claude, 'projects', '-w-tienda');
  await mkdir(p, { recursive: true });
  let n = 0;
  for (const [id, lines] of Object.entries(files)) {
    await writeFile(join(p, `${id}.jsonl`), lines.join('\n') + '\n');
    // Distinct times, in the order given (the last one is the newest).
    await new Promise((r) => setTimeout(r, 15 + n++));
  }
  return claude;
}

test('extract: a model that is not a name is not taken as one (its tokens are left out, its words stay)', () => {
  const x = extract([L({ type: 'assistant', timestamp: new Date(0).toISOString(), message: { id: 'm1', role: 'assistant', model: { x: 1 }, content: [{ type: 'text', text: 'Hecho' }], usage: { input_tokens: 1, output_tokens: 1 } } })]);
  assert.deepEqual(x.msgs.map((m) => m.body), ['Hecho']);
  assert.deepEqual(x.usage, []);
});

test('a transcript with "model": {"x":1} goes into the index; the pass ends and the rest is in', async () => {
  const { dir, cleanup } = await tempDir();
  const a = '11111111-1111-4111-8111-111111111111';
  const b = '22222222-2222-4222-8222-222222222222';
  const claude = await corpus(dir, {
    [a]: [user('Las reservas antiguas', 1)],
    [b]: [user('El pago raro', 1), L({ type: 'assistant', timestamp: new Date(0).toISOString(), message: { id: 'm1', role: 'assistant', model: { x: 1 }, content: [{ type: 'text', text: 'Pago revisado' }], usage: { input_tokens: 1, output_tokens: 1 } } })],
  });
  const ix = new Indexer({ ...conversationIndexHosts(join(dir, 'index.sqlite')), reader: localConversationReader(claude), skip: isScratchpad });
  try {
    await ix.pass();
    assert.deepEqual((await ix.search('pago revisado')).hits.map((h) => h.sessionId), [b]);
    assert.deepEqual((await ix.search('reservas')).hits.map((h) => h.sessionId), [a], 'the older one too');
    assert.equal((await ix.search('reservas')).indexing, false, 'the pass ended');
  } finally {
    await ix.close();
    await cleanup();
  }
});

test('an add the index will not take answers «skipped» (its slice rolled back), never fails the task', async () => {
  const { dir, cleanup } = await tempDir();
  const w = writer(join(dir, 'index.sqlite'));
  try {
    const add = (cwd: unknown, path: string): WriteTask => ({ op: 'add', path, sessionId: 's', cwd: cwd as string, end: 10, fileId: 'id', lines: [user('hola mundo', 1)], agent: null, reset: false });
    const r = await w.handle(add({ x: 1 }, '/bad.jsonl'), noCtx);
    assert.ok(r && typeof r === 'object' && 'skipped' in r, `skipped: ${JSON.stringify(r)}`);
    assert.equal(await w.handle(add('/w', '/good.jsonl'), noCtx), null);
    const states = (await w.handle({ op: 'states' }, noCtx)) as { path: string }[];
    assert.deepEqual(states.map((s) => s.path), ['/good.jsonl'], 'nothing of the bad one stayed');
  } finally {
    w.close();
    await cleanup();
  }
});

test('a file the writer answers «skipped» for is left out until it changes; the pass goes on and ends', async () => {
  const { dir, cleanup } = await tempDir();
  const bad = '22222222-2222-4222-8222-222222222222';
  const old = '11111111-1111-4111-8111-111111111111';
  // The bad one is the newest: before, it stopped every pass before the older ones.
  const claude = await corpus(dir, { [old]: [user('Las reservas antiguas', 1)], [bad]: [user('No entra', 1)] });
  const hosts = conversationIndexHosts(join(dir, 'index.sqlite'));
  const tried: string[] = [];
  const w = {
    run: async (t: WriteTask) => {
      if (t.op === 'add') { tried.push(t.path); if (t.path.includes(bad)) return { skipped: 'Unknown named parameter' }; }
      return hosts.writer.run(t);
    },
    stop: () => hosts.writer.stop(),
  };
  const ix = new Indexer({ writer: w, searcher: hosts.searcher, reader: localConversationReader(claude), skip: isScratchpad });
  const log = console.error;
  const errors: string[] = [];
  console.error = (...a: unknown[]) => { errors.push(a.join(' ')); };
  try {
    await ix.pass();
    const r = await ix.search('reservas');
    assert.deepEqual(r.hits.map((h) => h.sessionId), [old], 'the older one is in');
    assert.equal(r.indexing, false, 'the pass ended (built)');
    assert.ok(errors.some((e) => e.includes('left out until it changes')));
    const before = tried.filter((p) => p.includes(bad)).length;
    await ix.pass();
    assert.equal(tried.filter((p) => p.includes(bad)).length, before, 'not tried again while it is the same');
  } finally {
    console.error = log;
    await ix.close();
    await cleanup();
  }
});

test('the searcher queue: one waiting search at most (the newest), and none waits for a worker starting again', async () => {
  const { dir, cleanup } = await tempDir();
  const claude = await corpus(dir, { '11111111-1111-4111-8111-111111111111': [user('El descuento de otoño', 1)] });
  // A long wait before starting again: a search that slept through it would take seconds.
  const hosts = conversationIndexHosts(join(dir, 'index.sqlite'), { url: new URL('./search-crash-worker.ts', import.meta.url), backoff: { baseMs: 5000, maxMs: 5000 }, searchTimeoutMs: 600 });
  const ix = new Indexer({ ...hosts, reader: localConversationReader(claude), skip: isScratchpad });
  try {
    await ix.pass();
    assert.equal((await ix.search('otono')).hits.length, 1);
    const t0 = performance.now();
    const stuck = settled(ix.search('hang-now'));
    const typed1 = settled(ix.search('otono'));
    const usage = settled(ix.usageSince(0));
    const typed2 = settled(ix.search('otono d'));
    // The first one typed is dropped as soon as the second comes; Uso's reading is not.
    const r1 = await typed1;
    assert.ok(!r1.ok && r1.e instanceof SearchSuperseded, 'superseded');
    assert.ok(r1.at - t0 < 1000, 'at once (not after the 5 s wait)');
    const [rs, ru, r2] = await Promise.all([stuck, usage, typed2]);
    assert.ok(!rs.ok && rs.e instanceof SearchUnavailable, 'the stuck one: unavailable');
    // Behind it, the worker is starting again (5 s): the ones waiting answer at once, not after the wait.
    assert.ok(!ru.ok && ru.e instanceof SearchUnavailable);
    assert.ok(!r2.ok && r2.e instanceof SearchUnavailable);
    assert.ok(r2.at - rs.at < 1000, `no wait behind it (${(r2.at - rs.at).toFixed(0)} ms)`);
    assert.ok(r2.at - t0 < 2500, 'well before the 5 s wait');
    // And a new one while it waits: at once too.
    const t1 = performance.now();
    await assert.rejects(ix.search('otono'), SearchUnavailable);
    assert.ok(performance.now() - t1 < 1000, 'at once, not after the 5 s wait');
  } finally {
    await ix.close();
    await cleanup();
  }
});
