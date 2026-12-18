import { test } from 'node:test';
import assert from 'node:assert/strict';
import { liveRefresher, nextActivity, type LiveClock } from '../web/src/activity-live.ts';
import type { ActivityDelta, ActivityView } from '../src/shared/activity.ts';

/**
 * The open tab following a working session: the asks are grouped (at most one per gap, never two
 * at once) and each answer is merged into the view it holds. A fake clock; no network.
 */
function fakeClock() {
  let t = 0;
  let timers: { at: number; fn: () => void; id: number }[] = [];
  let next = 1;
  const clock: LiveClock = {
    now: () => t,
    set: (fn, ms) => { const id = next++; timers.push({ at: t + ms, fn, id }); return id; },
    clear: (id) => { timers = timers.filter((x) => x.id !== id); },
  };
  const advance = async (ms: number) => {
    const end = t + ms;
    for (let i = 0; i < 5; i++) await Promise.resolve();
    for (;;) {
      const due = timers.filter((x) => x.at <= end).sort((a, b) => a.at - b.at)[0];
      if (!due) break;
      timers = timers.filter((x) => x !== due);
      t = due.at;
      due.fn();
      for (let i = 0; i < 5; i++) await Promise.resolve();
    }
    t = end;
  };
  return { clock, advance };
}

test('many events in a burst make one ask now and one more after the gap', async () => {
  const { clock, advance } = fakeClock();
  let asks = 0;
  const r = liveRefresher(async () => { asks++; }, { gapMs: () => 1000, clock });
  for (let i = 0; i < 50; i++) r.poke();
  await advance(0);
  assert.equal(asks, 1, 'the first one goes at once');
  for (let i = 0; i < 50; i++) r.poke();
  await advance(999);
  assert.equal(asks, 1, 'no second ask inside the gap');
  await advance(1);
  assert.equal(asks, 2, 'what came meanwhile is one more ask');
  await advance(5000);
  assert.equal(asks, 2, 'nothing new, nothing asked');
  r.stop();
});

test('never two asks at once: a slow answer holds the next one', async () => {
  const { clock, advance } = fakeClock();
  let asks = 0;
  let finish!: () => void;
  const r = liveRefresher(() => { asks++; return new Promise<void>((res) => { finish = res; }); }, { gapMs: () => 100, clock });
  r.poke();
  await advance(0);
  r.poke();
  await advance(1000);
  assert.equal(asks, 1, 'still waiting for the first answer');
  finish();
  await advance(0);
  assert.equal(asks, 2, 'the waiting poke goes once the answer is in');
  finish();
  r.stop();
});

test('the gap is read on each ask: a bigger view is asked less often', async () => {
  const { clock, advance } = fakeClock();
  let asks = 0;
  let gap = 1000;
  const r = liveRefresher(async () => { asks++; }, { gapMs: () => gap, clock });
  r.poke();
  await advance(0);
  gap = 5000;
  r.poke();
  await advance(1000);
  assert.equal(asks, 1);
  await advance(4000);
  assert.equal(asks, 2);
  r.stop();
});

test('«Actualizar» asks at once, inside the gap, but never on top of an ask that is out', async () => {
  const { clock, advance } = fakeClock();
  let asks = 0;
  let finish: (() => void) | null = null;
  const r = liveRefresher(() => { asks++; return new Promise<void>((res) => { finish = res; }); }, { gapMs: () => 1000, clock });
  r.poke(true);
  assert.equal(asks, 1, 'the first read does not wait for a timer');
  r.poke(true);
  assert.equal(asks, 1, 'one ask at a time');
  finish!();
  await advance(0);
  assert.equal(asks, 2, 'the one asked meanwhile goes once the answer is in');
  finish!();
  await advance(10);
  r.poke(true);
  assert.equal(asks, 3, 'inside the gap, at once');
  r.stop();
});

test('stopped, it asks nothing more', async () => {
  const { clock, advance } = fakeClock();
  let asks = 0;
  const r = liveRefresher(async () => { asks++; }, { gapMs: () => 1000, clock });
  r.poke();
  await advance(0);
  r.poke();
  r.stop();
  await advance(5000);
  r.poke();
  await advance(5000);
  assert.equal(asks, 1);
});

const T0 = Date.parse('2026-11-12T11:00:00Z');
const view = (revision: string, ids: string[]): ActivityView => ({
  sessionId: 's1', revision, generatedAt: T0, range: { from: T0, to: T0 + 60_000 },
  coverage: { complete: true, sources: 1 },
  totals: { skills: ids.length, subagents: 0, hooks: 0, messages: 0, durationMs: 60_000, tokens: { input: 0, output: 0, cacheRead: 0, cacheCreation: 0 }, errors: 0, permissions: 0, battutaHooks: 0 },
  actors: [], turns: [], signals: [], highlights: [], refresh: { mode: 'auto', afterMs: 1000 },
  events: ids.map((id, i) => ({ id, kind: 'skill', actorId: 'session', at: T0 + i * 1000, name: id, fullName: id, turn: null })),
});

test('an answer is merged into the view the tab holds; a delta for another one asks for the whole', () => {
  const v1 = view('r1', ['a', 'b']);
  assert.equal(nextActivity(v1, { unchanged: true, revision: 'r1' }), v1, 'unchanged keeps the same view');
  const { events: _e, ...rest } = view('r2', []);
  const d: ActivityDelta = { ...rest, delta: true, base: 'r1', upsert: [{ id: 'c', kind: 'skill', actorId: 'session', at: T0 + 5000, name: 'c', fullName: 'c', turn: null }], remove: ['a'] };
  const v2 = nextActivity(v1, d);
  assert.ok(v2);
  assert.equal(v2.revision, 'r2');
  assert.deepEqual(v2.events.map((e) => e.id), ['b', 'c']);
  // Applied twice (a repeated answer), nothing is duplicated: the base no longer matches.
  assert.equal(nextActivity(v2, d), null);
  assert.equal(nextActivity(null, d), null);
  const whole = view('r3', ['x']);
  assert.equal(nextActivity(v1, whole), whole);
});

test('every: the heartbeat ticks on its clock until it is stopped', async () => {
  const { every } = await import('../web/src/activity-live.ts');
  const { clock, advance } = fakeClock();
  let ticks = 0;
  const stop = every(clock, 5000, () => { ticks++; });
  await advance(4999);
  assert.equal(ticks, 0);
  await advance(1);
  assert.equal(ticks, 1);
  await advance(10_000);
  assert.equal(ticks, 3);
  stop();
  await advance(60_000);
  assert.equal(ticks, 3, 'stopped: no more ticks');
});
