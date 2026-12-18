import { test } from 'node:test';
import assert from 'node:assert/strict';
import { layoutLane, type LaneChip } from '../web/src/panels/activity-layout.ts';
import type { ActivityActor, ActivityEvent } from '../src/shared/activity.ts';

/**
 * Where the Activity lanes put each chip: rows first, a counted cluster when the
 * lane is too dense, hooks on their own sub-line and nothing painted twice in one place.
 */
const T0 = Date.parse('2026-11-12T11:00:00Z');
const HOUR = 3_600_000;
const range = { from: T0, to: T0 + HOUR };

const skill = (id: string, at: number): ActivityEvent =>
  ({ id, actorId: 'session', at, kind: 'skill', name: 'code-review', fullName: 'code-review', turn: null });
const hook = (id: string, at: number): ActivityEvent =>
  ({ id, actorId: 'session', at, kind: 'hook', hookEvent: 'PreToolUse', hookName: 'guard', status: 'ok', turn: null });
const error = (id: string, at: number): ActivityEvent =>
  ({ id, actorId: 'session', at, kind: 'error', message: 'boom', source: 'tool', errorKind: 'tool', turn: null });
const lane: ActivityActor = {
  id: 'session', kind: 'session', name: 'session', depth: 1, from: T0, to: T0 + HOUR, durationMs: HOUR,
  status: 'done', counts: { skills: 0, hooks: 0, tools: 0, messages: 0 },
  tokens: { input: 0, output: 0, cacheRead: 0, cacheCreation: 0 },
};

/** The chip's box in lane pixels, honouring the right-edge flip. */
function box(c: LaneChip, widthPx: number): { l: number; r: number } {
  const left = (c.left / 100) * widthPx;
  const width = (c.width / 100) * widthPx;
  return c.end ? { l: left - width, r: left } : { l: left, r: left + width };
}

test('a dense lane never stacks two chips: rows first, then a counted cluster', () => {
  const events = Array.from({ length: 40 }, (_, i) => skill(`s${i}`, T0 + i * 24_000));
  const l = layoutLane(events, lane, range, { widthPx: 900 });
  const total = l.chips.reduce((n, c) => n + (c.kind === 'event' ? 1 : c.events.length), 0);
  assert.equal(total, 40, 'every event is painted or counted in a cluster');
  for (const [i, a] of l.chips.entries()) {
    const ab = box(a, 900);
    assert.ok(ab.l >= -0.01 && ab.r <= 900.01, `${a.id} leaves the lane: ${ab.l}..${ab.r}`);
    for (const b of l.chips.slice(i + 1)) {
      if (Math.abs(a.top - b.top) >= 1) continue;
      const bx = box(b, 900);
      assert.ok(ab.r <= bx.l + 2 || bx.r <= ab.l + 2, `${a.id} and ${b.id} are on top of each other`);
    }
  }
  assert.ok(l.chips.some((c) => c.kind === 'cluster' && c.events.length > 1), 'the overflow becomes a counted cluster');
  assert.ok(l.rows >= 4, 'the cluster has its own row after the three main ones');
  for (const c of l.chips) assert.ok(c.top + 24 <= l.height, `${c.id} is cut by the lane height`);
});

test('two events at the same instant go in different rows, not one over the other', () => {
  const l = layoutLane([skill('a', T0 + 1000), skill('b', T0 + 2000)], lane, range, { widthPx: 900 });
  assert.equal(l.chips.length, 2);
  assert.notEqual(l.chips[0]!.top, l.chips[1]!.top);
});

test('hooks sit on their own sub-line, below the main rows', () => {
  const events = [skill('s1', T0 + 10_000), skill('s2', T0 + 20_000), hook('h1', T0 + 30_000), hook('h2', T0 + 40_000)];
  const l = layoutLane(events, lane, range, { widthPx: 900 });
  const main = l.chips.filter((c) => c.layer === 'main');
  const hooks = l.chips.filter((c) => c.layer === 'hook');
  assert.ok(main.length > 0 && hooks.length > 0);
  assert.ok(Math.min(...hooks.map((h) => h.top)) > Math.max(...main.map((m) => m.top)), 'hooks never share the skill rows');
});

test('crowded hooks are grouped too, never two diamonds in one place', () => {
  const events = Array.from({ length: 20 }, (_, i) => hook(`h${i}`, T0 + i * 500));
  const l = layoutLane(events, lane, range, { widthPx: 900 });
  assert.ok(l.chips.some((c) => c.layer === 'hook' && c.kind === 'cluster'));
});

test('a lane with nothing painted is empty: the page does not draw it', () => {
  assert.equal(layoutLane([], lane, range, { widthPx: 900 }).empty, true);
  assert.equal(layoutLane([], lane, range, { widthPx: 900 }).chips.length, 0);
});

test('a lone event in the overflow row keeps its moment and stays inside the lane', () => {
  const ms = Math.round(HOUR * 0.31);
  const events = Array.from({ length: 4 }, (_, i) => skill(`s${i}`, T0 + ms));
  const l = layoutLane(events, lane, range, { widthPx: 160 });
  const painted = l.chips.reduce((n, c) => n + (c.kind === 'event' ? 1 : c.events.length), 0);
  assert.equal(painted, 4);
  const moment = 0.31 * 160;
  for (const c of l.chips) {
    const b = box(c, 160);
    assert.ok(b.l >= -0.01 && b.r <= 160.01, `${c.id} leaves the lane: ${b.l}..${b.r}`);
    const near = c.end ? b.r : b.l;
    assert.ok(Math.abs(near - moment) <= 4, `${c.id} moved to ${near}, moment ${moment}`);
  }
  assert.equal(l.chips.filter((c) => c.top === 78).length, 1, 'one lone event in the overflow row');
});

test('errors are small marks on their own sub-line, not chips in the main rows', () => {
  const events = [skill('s1', T0 + 10_000), error('e1', T0 + 20_000), hook('h1', T0 + 30_000)];
  const l = layoutLane(events, lane, range, { widthPx: 900 });
  const err = l.chips.find((c) => c.layer === 'error')!;
  const main = l.chips.filter((c) => c.layer === 'main');
  const hooks = l.chips.filter((c) => c.layer === 'hook');
  assert.ok(err);
  assert.ok(err.top > Math.max(...main.map((m) => m.top)), 'below the main rows');
  assert.ok(Math.min(...hooks.map((h) => h.top)) > err.top, 'above the hook sub-line');
  assert.equal(l.errors, 1);
  assert.equal(l.rows, 1, 'the error does not take a main row');
});

test('a folded hook group is a pill in the hook sub-line, not a diamond', () => {
  const g: ActivityEvent = {
    ...(hook('g1', T0 + 10_000) as Extract<ActivityEvent, { kind: 'hook' }>),
    hookGroup: { count: 62, durationMs: 15_000, owner: 'battuta' },
  };
  const l = layoutLane([g], lane, range, { widthPx: 900 });
  assert.equal(l.chips.length, 1);
  assert.equal(l.chips[0]!.layer, 'hook');
  assert.ok(l.chips[0]!.width > 10, 'the group is wider than a diamond');
  assert.equal(l.hooks, 1);
});

test('a chip never leaves the lane, at any width, and stays at its moment', () => {
  for (const widthPx of [160, 320, 900]) {
    for (const frac of [0.01, 0.31, 0.99]) {
      const ms = Math.round(HOUR * frac);
      const l = layoutLane([skill(`s-${widthPx}-${frac}`, T0 + ms)], lane, range, { widthPx });
      const c = l.chips[0]!;
      const b = box(c, widthPx);
      assert.ok(b.l >= -0.01, `left edge ${b.l} at ${widthPx}px, ${frac}`);
      assert.ok(b.r <= widthPx + 0.01, `right edge ${b.r} at ${widthPx}px, ${frac}`);
      const moment = (ms / HOUR) * widthPx;
      const near = c.end ? b.r : b.l;
      assert.ok(Math.abs(near - moment) <= 4, `chip at ${near}, moment ${moment} (${widthPx}px, ${frac})`);
    }
  }
});
