import { test } from 'node:test';
import assert from 'node:assert/strict';
import { WorkerHost, WorkerFailure } from '../src/system/worker-host.ts';

const url = new URL('./worker-fixture.ts', import.meta.url);
type Task = { items: string[] };

const failure = async (p: Promise<unknown>): Promise<WorkerFailure> => {
  try { await p; } catch (e) { assert.ok(e instanceof WorkerFailure, String(e)); return e; }
  throw new Error('it did not fail');
};

test('a worker runs tasks one after another and stays up between them', async () => {
  const h = new WorkerHost<Task, string[]>({ url, itemTimeoutMs: 5000 });
  try {
    const [a, b] = await Promise.all([h.run({ items: ['a1', 'a2'] }), h.run({ items: ['b1'] })]);
    assert.deepEqual(a, ['a1', 'a2']);
    assert.deepEqual(b, ['b1']);
    assert.equal(h.starts, 1);
  } finally { await h.stop(); }
});

test('an item that takes too long stops the worker, names the item, and the next task gets a new worker', async () => {
  const h = new WorkerHost<Task, string[]>({ url, itemTimeoutMs: 500, backoff: { baseMs: 10, maxMs: 100 } });
  try {
    const t0 = Date.now();
    const f = await failure(h.run({ items: ['ok', 'hang-1', 'never'] }));
    assert.equal(f.kind, 'timeout');
    assert.equal(f.item, 'hang-1');
    assert.ok(Date.now() - t0 < 3000, 'stopped at its limit, not later');
    // Only the time of one item counts: a long task of quick items is fine.
    assert.deepEqual(await h.run({ items: ['slow-1', 'slow-2', 'slow-3'] }), ['slow-1', 'slow-2', 'slow-3']);
    assert.equal(h.starts, 2);
  } finally { await h.stop(); }
});

test('a worker that dies is started again, waiting longer after each failure in a row; a task that ends well resets it', async () => {
  let now = 1_000_000;
  const waits: number[] = [];
  const h = new WorkerHost<Task, string[]>({
    url, itemTimeoutMs: 5000, backoff: { baseMs: 1000, maxMs: 3000 },
    now: () => now, sleep: async (ms) => { waits.push(ms); now += ms; },
  });
  try {
    const f = await failure(h.run({ items: ['crash-1'] }));
    assert.equal(f.kind, 'crash');
    assert.equal(f.item, 'crash-1');
    assert.equal(h.waitBeforeStart(), 1000);
    await failure(h.run({ items: ['crash-2'] }));
    await failure(h.run({ items: ['crash-3'] }));
    await failure(h.run({ items: ['crash-4'] }));
    // 1 s, 2 s, then capped at 3 s.
    assert.deepEqual(waits, [1000, 2000, 3000]);
    assert.deepEqual(await h.run({ items: ['fine'] }), ['fine']);
    assert.equal(h.waitBeforeStart(), 0);
    assert.equal(h.failures, 0);
    assert.equal(h.starts, 5);
  } finally { await h.stop(); }
});

test('a task that fails inside keeps the worker; stop ends it, and later tasks are refused', async () => {
  const h = new WorkerHost<Task, string[]>({ url, itemTimeoutMs: 5000, backoff: { baseMs: 1, maxMs: 1 } });
  const f = await failure(h.run({ items: ['throw'] }));
  assert.equal(f.kind, 'failed');
  assert.deepEqual(await h.run({ items: ['x'] }), ['x']);
  assert.equal(h.starts, 1);
  // Stopped in the middle of a task: it ends after the item it is on.
  const running = h.run({ items: ['slow-a', 'slow-b', 'slow-c'] });
  await new Promise((r) => setTimeout(r, 100));
  const stopping = h.stop();
  const r = await running.catch((e: unknown) => e);
  await stopping;
  assert.ok(Array.isArray(r) ? r.length < 3 : r instanceof WorkerFailure, 'the task did not run to its end');
  assert.equal((await failure(h.run({ items: ['y'] }))).kind, 'stopped');
});

test('pause or stop during the wait after a crash: the task ends as stopped at once, and no worker starts', async () => {
  const h = new WorkerHost<Task, string[]>({ url, itemTimeoutMs: 5000, backoff: { baseMs: 60_000, maxMs: 60_000 } });
  try {
    await failure(h.run({ items: ['crash-1'] }));
    assert.equal(h.starts, 1);
    const waiting = h.run({ items: ['would-run-with-the-module-off'] });
    await new Promise((r) => setTimeout(r, 50));
    const t0 = Date.now();
    await h.pause();
    assert.equal((await failure(waiting)).kind, 'stopped');
    assert.ok(Date.now() - t0 < 1000, 'not after the minute of the wait');
    assert.equal(h.starts, 1, 'no new worker');
    // The same with stop (Battuta closing): it does not wait for the minute either.
    const again = h.run({ items: ['x'] });
    await new Promise((r) => setTimeout(r, 50));
    await h.stop();
    assert.equal((await failure(again)).kind, 'stopped');
    assert.equal(h.starts, 1);
  } finally { await h.stop(); }
});

test('only slow items do not make the wait longer; a task over its own limit fails, naming the item', async () => {
  const h = new WorkerHost<Task, string[]>({ url, itemTimeoutMs: 100, taskTimeoutMs: 60_000, backoff: { baseMs: 60_000, maxMs: 60_000 } });
  try {
    for (let i = 0; i < 3; i++) assert.equal((await failure(h.run({ items: [`hang-${i}`] }))).kind, 'timeout');
    assert.equal(h.failures, 0);
    assert.equal(h.waitBeforeStart(), 0, 'ten slow documents never cost minutes of waiting');
  } finally { await h.stop(); }
  const whole = new WorkerHost<Task, string[]>({ url, itemTimeoutMs: 10_000, taskTimeoutMs: 400 });
  try {
    // The limit is armed when the task is handed over; with the worker up first, what the failure
    // names is the item the task was on, not the worker's own start on a busy machine.
    await whole.warm();
    const f = await failure(whole.run({ items: ['slow-1', 'slow-2', 'slow-3'] }));
    assert.equal(f.kind, 'task-timeout');
    assert.ok(f.item, 'it says the item it was on, but that one is not to blame');
    assert.match(f.message, /task took too long/);
    assert.equal(whole.failures, 1, 'a task over its limit counts for the wait');
  } finally { await whole.stop(); }
});

test('pause stops the worker but takes tasks again later', async () => {
  const h = new WorkerHost<Task, string[]>({ url, itemTimeoutMs: 5000 });
  try {
    await h.run({ items: ['a'] });
    await h.pause();
    assert.deepEqual(await h.run({ items: ['b'] }), ['b']);
    assert.equal(h.starts, 2);
  } finally { await h.stop(); }
});
