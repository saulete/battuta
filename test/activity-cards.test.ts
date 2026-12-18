import { test } from 'node:test';
import assert from 'node:assert/strict';
import { pickCards, withoutHidden } from '../web/src/panels/activity-cards.ts';
import type { ActivityHighlight, ActivitySignal } from '../src/shared/activity.ts';

/** The card row: severity first, one highlight reserved, the rest behind «+N». */
const T0 = Date.parse('2026-11-12T11:00:00Z');
const signal = (id: string, severity: ActivitySignal['severity'], at: number, eventIds: string[] = []): ActivitySignal => ({
  id, kind: 'k', severity, at, titleKey: 'activity.signals.toolError.title', detailKey: 'activity.signals.toolError.detail',
  params: {}, eventIds,
});
const highlight = (id: string, at: number, eventIds: string[] = []): ActivityHighlight => ({
  id, kind: 'k', at, titleKey: 'activity.highlights.topSkill.title', detailKey: 'activity.highlights.topSkill.detail',
  params: {}, eventIds,
});

test('bad signals come first, a highlight keeps a slot, and the rest waits behind +N', () => {
  const signals = [
    signal('i1', 'info', T0 + 1), signal('w1', 'warn', T0 + 2), signal('b1', 'bad', T0 + 3),
    signal('b2', 'bad', T0 + 4), signal('b3', 'bad', T0 + 5),
  ];
  const highlights = [highlight('h1', T0 + 6, ['x1']), highlight('h2', T0 + 7, ['x2'])];
  const small = pickCards(signals, highlights, false);
  assert.equal(small.cards.length, 4);
  assert.equal(small.more, 3);
  assert.deepEqual(small.cards.slice(0, 3).map((c) => 'severity' in c && c.id), ['b1', 'b2', 'b3']);
  assert.equal('severity' in small.cards[3]!, false, 'the fourth slot is the highlight');
  const open = pickCards(signals, highlights, true);
  assert.equal(open.more, 0);
  assert.equal(open.cards.length, 7);
});

test('a highlight that shares an event with a shown signal is not repeated', () => {
  const signals = [signal('b1', 'bad', T0, ['e1'])];
  const highlights = [highlight('h1', T0, ['e1']), highlight('h2', T0 + 1, ['e2'])];
  const { cards } = pickCards(signals, highlights, false);
  assert.deepEqual(cards.map((c) => c.id), ['b1', 'h2']);
});

test('a card whose only events are hidden is left out; a mixed one stays', () => {
  const hidden = new Set(['b1']);
  const { signals, highlights } = withoutHidden(
    [signal('s1', 'warn', T0, ['b1']), signal('s2', 'warn', T0, ['b1', 'x']), signal('s3', 'info', T0, [])],
    [highlight('h1', T0, ['b1']), highlight('h2', T0, ['x'])],
    hidden,
  );
  assert.deepEqual(signals.map((s) => s.id), ['s2', 's3']);
  assert.deepEqual(highlights.map((h) => h.id), ['h2']);
});

test('without signals the row is all highlights; without both it is empty', () => {
  assert.deepEqual(pickCards([], [highlight('h1', T0)], false).cards.map((c) => c.id), ['h1']);
  assert.deepEqual(pickCards([], [], false), { cards: [], more: 0 });
});
