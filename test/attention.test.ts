import { test } from 'node:test';
import assert from 'node:assert/strict';
import { attention, canTakeAnswer, DELEGATED_MS, delegatedList } from '../web/src/attention.ts';
import { summaryOf } from './web-dom.ts';
import type { SessionSummary } from '../src/shared/api.ts';

/**
 * Who holds a finished turn: its coordinator while it can take it, and back to the user
 * when no coordinator does. Made-up sessions only.
 */
const at = 1_000_000;
const boss = (over: Partial<SessionSummary> = {}) => summaryOf({ id: 'boss', lastTurnAt: at - 60_000, ...over });
const kid = (over: Partial<SessionSummary> = {}) => summaryOf({
  id: 'kid', parentId: 'boss', unseen: true, lastTurnOk: true, lastText: 'Hecho', lastTurnAt: at, ...over,
});

test('a good answer within the ten minutes is its coordinator’s, not the user’s', () => {
  const d = attention([boss(), kid()], at);
  assert.equal(d.delegated.has('kid'), true);
  assert.equal(d.delegated.get('kid')!.by.id, 'boss');
  assert.equal(d.below.get('boss'), 1);
  assert.equal(d.need.has('kid'), false, 'not a card for the user');
  assert.deepEqual(delegatedList(d).map((x) => x.s.id), ['kid']);
});

test('after ten minutes with the coordinator idle and without a turn since, the answer expires calmly', () => {
  const late = at + DELEGATED_MS;
  const d = attention([boss(), kid()], late);
  assert.equal(d.delegated.has('kid'), false);
  assert.equal(d.expired.has('kid'), true);
  assert.equal(d.need.has('kid'), true, 'the user sees it');
  assert.deepEqual(delegatedList(d), [], 'not in the folded line');
});

test('a coordinator working keeps it past the ten minutes; one that ran after has collected it', () => {
  const late = at + DELEGATED_MS * 2;
  assert.equal(attention([boss({ state: 'running', busySince: at + 1 }), kid()], late).delegated.has('kid'), true);
  assert.equal(attention([boss({ state: 'requires_action' }), kid()], late).delegated.has('kid'), true);
  const done = attention([boss({ lastTurnAt: at + 1 }), kid()], late);
  assert.equal(done.delegated.has('kid'), false, 'not still in hand');
  assert.equal(done.collected.has('kid'), true, 'collected by the turn after');
  assert.equal(done.below.get('boss'), undefined, 'nor in «N acabadas»');
});

test('child finishes, coordinator finishes after: its card shows, and the child is not a card', () => {
  const waitingBoss = boss({ unseen: true, lastTurnAt: at + 1 });
  const d = attention([waitingBoss, kid()], at + 2);
  assert.equal(d.collected.has('kid'), true);
  assert.equal(d.need.has('boss'), true, 'the tree rests: the coordinator card is the one');
  assert.equal(d.need.has('kid'), false, 'its answer was collected');
  assert.equal(d.below.get('boss'), undefined);
});

test('a background task does not stop the ten minutes: the child comes back although the coordinator works in the background', () => {
  const busyBackground = boss({ tasks: [{ id: 't', description: 'npm test -- --watch', startedAt: at + 1 }] });
  const d = attention([busyBackground, kid()], at + DELEGATED_MS);
  assert.equal(d.delegated.has('kid'), false);
  assert.equal(d.expired.has('kid'), true, 'working() does not count background tasks');
  assert.equal(d.need.has('kid'), true);
});

test('a session that answers to itself is not delegated to itself', () => {
  const d = attention([kid({ id: 'kid', parentId: 'kid' })], at);
  assert.equal(d.delegated.has('kid'), false);
  assert.equal(d.collected.has('kid'), false);
  assert.equal(d.expired.has('kid'), false);
  assert.equal(d.need.has('kid'), true, 'it is still the user’s');
});

test('a coordinator that cannot take it hands it back at once', () => {
  for (const over of [
    { status: 'closed' as const },
    { status: 'archived' as const },
    { state: 'orphan' as const },
    { alsoOutside: true },
    { origin: 'routine' as const },
  ]) {
    const d = attention([boss(over), kid()], at);
    assert.equal(d.delegated.has('kid'), false, JSON.stringify(over));
    assert.equal(d.need.has('kid'), true);
  }
});

test('a permission, a cut, a failed turn, no text or no coordinator is always the user’s', () => {
  for (const over of [
    { asks: [{ id: 'a', ask: 'permission' as const, toolName: 'Bash', input: {}, rule: null, acceptEdits: false, createdAt: at }] },
    { interrupted: 'cut' },
    { lastTurnOk: false },
    { lastText: null },
    { parentId: null },
    { unseen: false },
  ]) {
    const d = attention([boss(), kid(over)], at);
    assert.equal(d.delegated.has('kid'), false, JSON.stringify(over));
    assert.equal(d.need.has('kid'), over.unseen === false ? false : true);
  }
});

test('a coordinator’s own stopped turn waits only while something below is live or about to run', () => {
  const waitingBoss = boss({ unseen: true, lastTurnAt: at - 60_000 });
  // A delegated child does not hide the coordinator's own card: when the tree rests, it shows.
  assert.equal(attention([waitingBoss, kid()], at).need.has('boss'), true);
  // A live child: the tree still moves, so not yet.
  assert.equal(attention([waitingBoss, kid({ parentId: 'boss', state: 'running', unseen: false, lastTurnAt: null })], at).need.has('boss'), false);
  // A message about to run: same.
  assert.equal(attention([{ ...waitingBoss, queue: [{ id: 'q', text: 'later', held: false, createdAt: at }] }], at).need.has('boss'), false);
  // A message held by stop, limit or cap does not hide the card it had in main.
  assert.equal(attention([{ ...waitingBoss, queue: [{ id: 'q', text: 'later', held: true, heldBy: 'stop', createdAt: at }] }], at).need.has('boss'), true);
  // Nothing below: it is the one card of its tree.
  assert.equal(attention([waitingBoss], at).need.has('boss'), true);
});

test('a coordinator with a permission or a cut of its own is the user’s whatever hangs below', () => {
  const ask = { id: 'a', ask: 'permission' as const, toolName: 'Bash', input: {}, rule: null, acceptEdits: false, createdAt: at };
  assert.equal(attention([boss({ unseen: true, asks: [ask] }), kid()], at).need.has('boss'), true);
  assert.equal(attention([boss({ unseen: true, interrupted: 'cut' }), kid()], at).need.has('boss'), true);
});

test('canTakeAnswer says which coordinators are reachable (spec 6)', () => {
  assert.equal(canTakeAnswer(boss()), true);
  for (const over of [{ status: 'closed' as const }, { status: 'archived' as const }, { state: 'orphan' as const }, { alsoOutside: true }, { origin: 'routine' as const }]) {
    assert.equal(canTakeAnswer(boss(over)), false, JSON.stringify(over));
  }
});
