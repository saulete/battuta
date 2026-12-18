import { test } from 'node:test';
import assert from 'node:assert/strict';
import { LIST_CAP, cut, isOpen, sessionUrgency, splitByUrgency, urgencyOf } from '../web/src/context-lists.ts';
import { PANEL_FOLDS } from '../src/shared/api.ts';
import type { StateDot } from '../web/src/session-order.ts';

/**
 * The context panel's lists: what waits for the person first, then what works, and the
 * sessions that finished with nothing pending apart, in one line. Each list shows five and
 * «Ver todas (N)». «Finished» is the dot the row already draws: nothing asked, nothing working,
 * nothing alive below, the same facts Te toca reads.
 */
test('urgency comes from the row\'s dot: the person\'s first, then anything alive, then finished', () => {
  const expected: Record<StateDot, number> = {
    'dot-yours': 0,
    // A finished turn nobody looked at stays in sight with what works, not among the finished.
    'dot-see': 1, 'dot-running': 1, 'dot-starting': 1, 'dot-stuck': 1, 'dot-waiting': 1, 'dot-orphan': 1,
    'dot-idle': 2, 'dot-closed': 2,
  };
  for (const [dot, n] of Object.entries(expected)) assert.equal(urgencyOf(dot as StateDot), n, dot);
});

type Row = { id: string; dot: StateDot };
const row = (id: string, dot: StateDot): Row => ({ id, dot });
const ids = (list: Row[]) => list.map((x) => x.id);

test('the issue\'s case: 13 that answer, 3 alive and 10 finished, show the 3 and «10 terminadas»', () => {
  const list = [
    ...Array.from({ length: 6 }, (_, i) => row(`done${i}`, 'dot-idle')),
    row('works', 'dot-running'),
    ...Array.from({ length: 4 }, (_, i) => row(`closed${i}`, 'dot-closed')),
    row('asks', 'dot-yours'),
    row('below', 'dot-waiting'),
  ];
  const { active, done } = splitByUrgency(list, (x) => urgencyOf(x.dot));
  assert.deepEqual(ids(active), ['asks', 'works', 'below'], 'the person\'s first, then the alive ones in their order');
  assert.equal(done.length, 10);
  assert.deepEqual(ids(done), [...Array.from({ length: 6 }, (_, i) => `done${i}`), ...Array.from({ length: 4 }, (_, i) => `closed${i}`)], 'the finished keep the list\'s order');
});

test('the order inside one urgency is the list\'s own: rows never shuffle among equals', () => {
  const list = [row('a', 'dot-running'), row('b', 'dot-orphan'), row('c', 'dot-yours'), row('d', 'dot-starting'), row('e', 'dot-yours')];
  assert.deepEqual(ids(splitByUrgency(list, (x) => urgencyOf(x.dot)).active), ['c', 'e', 'a', 'b', 'd']);
});

test('a pinned row (the session on screen) goes first and is never folded away with the finished', () => {
  const list = [row('a', 'dot-yours'), row('me', 'dot-idle'), row('b', 'dot-idle')];
  const { active, done } = splitByUrgency(list, (x) => urgencyOf(x.dot), (x) => x.id === 'me');
  assert.deepEqual(ids(active), ['me', 'a']);
  assert.deepEqual(ids(done), ['b']);
});

test('a list longer than five shows five, and shows them all when asked', () => {
  assert.equal(LIST_CAP, 5);
  const seven = Array.from({ length: 7 }, (_, i) => i);
  assert.deepEqual(cut(seven, false), [0, 1, 2, 3, 4]);
  assert.deepEqual(cut(seven, true), seven);
  assert.deepEqual(cut([0, 1, 2, 3, 4], false), [0, 1, 2, 3, 4], 'five is not cut');
  assert.deepEqual(cut([], false), []);
});

test('an idle session with a message about to run is alive; one held, or only scheduled, is finished', () => {
  const q = (held: boolean) => ({ id: 'q', text: 'sigue', held, createdAt: 1 });
  assert.equal(sessionUrgency({ status: 'open', queue: [q(false)] }, 'dot-idle'), 1, 'a message waiting to run');
  assert.equal(sessionUrgency({ status: 'open', queue: [q(true)] }, 'dot-idle'), 2, 'held by a stop or a limit');
  assert.equal(sessionUrgency({ status: 'open', queue: [] }, 'dot-idle'), 2, 'nothing in its queue (a scheduled message is not in it)');
  assert.equal(sessionUrgency({ status: 'closed', queue: [q(false)] }, 'dot-closed'), 2, 'a closed one runs nothing');
  assert.equal(sessionUrgency({ status: 'open', queue: [q(false)] }, 'dot-yours'), 0, 'the person\'s stays the person\'s');
});

test('each fold has its default until the person changes it: the tree and the agents open, the rest shut', () => {
  assert.deepEqual([...PANEL_FOLDS], ['tree', 'agents', 'scheduled', 'treeDone', 'answersDone'], '«Ver todas» is not kept: it lasts one visit');
  for (const key of PANEL_FOLDS) assert.equal(isOpen(undefined, key), key === 'tree' || key === 'agents', key);
  assert.equal(isOpen({ tree: false }, 'tree'), false);
  assert.equal(isOpen({ treeDone: true }, 'treeDone'), true);
  assert.equal(isOpen({ treeDone: true }, 'answersDone'), false, 'one block does not open another');
});
