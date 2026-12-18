import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Gate, type GateState } from '../src/core/gate.ts';
import type { SelfUpdateWait } from '../src/shared/api.ts';

const working = (id: string, kind: SelfUpdateWait['kind'] = 'working'): SelfUpdateWait => ({ kind, id, name: id, n: 1 });

function make(list: SelfUpdateWait[] = []) {
  let now = 1_000;
  let wall = 1_000;
  let reopened = 0;
  const seen: SelfUpdateWait[][] = [];
  const changes: GateState[] = [];
  const g = new Gate({ whatWorks: () => list, onReopen: () => { reopened++; }, onWaiting: (l) => seen.push(l), onChange: (s) => changes.push(s), now: () => now, wall: () => wall, pollMs: 5 });
  return { g, set: (l: SelfUpdateWait[]) => { list = l; }, tick: (ms: number) => { now += ms; wall += ms; }, jumpWall: (ms: number) => { wall += ms; }, reopened: () => reopened, seen, changes };
}

test('a hold is only granted while Battuta is free, and says what works when it is not', () => {
  const m = make([working('a'), working('b', 'routine')]);
  const r = m.g.hold(60_000);
  assert.equal(r.ok, false);
  assert.deepEqual(!r.ok && r.waitingFor.map((w) => w.id), ['a', 'b']);
  assert.equal(m.g.closed(), false);
  m.set([]);
  const ok = m.g.hold(60_000);
  assert.deepEqual(ok, { ok: true, until: 61_000 });
  assert.equal(m.g.closed(), true);
  assert.deepEqual(m.g.state(), { heldUntil: 61_000, draining: false, preparing: false });
});

test('a hold ends by itself after its time, or at once with release, and then what waited goes', async () => {
  const m = make();
  m.g.hold(60_000);
  m.tick(60_001);
  assert.equal(m.g.closed(), false);
  assert.deepEqual(m.g.state(), { heldUntil: null, draining: false, preparing: false });

  m.g.hold(10);
  m.g.release();
  assert.equal(m.g.closed(), false);
  assert.equal(m.reopened(), 1);
  // Releasing when nothing was held reopens nothing.
  m.g.release();
  assert.equal(m.reopened(), 1);
  m.g.stop();
});

test('the reopen timer fires when a hold runs out', async () => {
  const g = new Gate({ whatWorks: () => [], onReopen: () => { fired++; } });
  let fired = 0;
  g.hold(20);
  assert.equal(g.closed(), true);
  await new Promise((r) => setTimeout(r, 60));
  assert.equal(g.closed(), false);
  assert.equal(fired, 1);
});

test('a drain closes for good, waits for what works (not a /loop cron) and returns when it ends', async () => {
  const m = make([working('a'), working('c', 'crons')]);
  const done = m.g.drain(60_000);
  assert.equal(m.g.closed(), true);
  // A hold during a drain changes nothing; release does not reopen it.
  m.g.release();
  assert.equal(m.g.closed(), true);
  await new Promise((r) => setTimeout(r, 20));
  m.set([working('c', 'crons')]);
  assert.deepEqual(await done, []);
  assert.deepEqual(m.seen.map((l) => l.map((w) => w.id)), [['a'], []]);
  assert.equal(m.reopened(), 0);
});

test('a drain gives up after its time and returns what was still working', async () => {
  const m = make([working('a', 'tasks')]);
  const done = m.g.drain(1_000);
  m.tick(1_000);
  assert.deepEqual((await done).map((w) => w.id), ['a']);
});

test('a drain of 0 returns at once; stop ends a drain under way', async () => {
  const m = make([working('a')]);
  assert.deepEqual((await m.g.drain(0)).map((w) => w.id), ['a']);
  const m2 = make([working('a')]);
  const done = m2.g.drain(60_000);
  await new Promise((r) => setTimeout(r, 10));
  m2.g.stop();
  assert.deepEqual((await done).map((w) => w.id), ['a']);
});

test('the hold runs on a monotonic clock and is reported in wall time; each change is told', () => {
  const m = make();
  m.g.hold(60_000);
  // The wall clock jumps an hour ahead (a time change): the hold still lasts its minute.
  m.jumpWall(3_600_000);
  assert.equal(m.g.closed(), true);
  assert.deepEqual(m.g.state(), { heldUntil: 1_000 + 3_600_000 + 60_000, draining: false, preparing: false });
  m.g.release();
  void m.g.drain(0);
  assert.deepEqual(m.changes.map((c) => [c.heldUntil !== null, c.draining]), [[true, false], [false, false], [false, true]]);
});
