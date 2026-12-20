import assert from 'node:assert/strict';
import { test } from 'node:test';
import { alignedAxis, bestFirstAxis, columnGeometry, floorAxis, marksAcross, pairedAxes, stack, stackExtent } from '../web/src/design/charts/series-layout.ts';
import { niceAxis } from '../web/src/design/charts/scale.ts';

test('stacked parts start where the one below ends: positives up from zero, negatives down', () => {
  const s = stack([[10, 5, null], [20, -3, 4], [-2, -1, 6]]);
  assert.deepEqual(s[0], [{ from: 0, to: 10 }, { from: 0, to: 5 }, { from: 0, to: 0 }]);
  assert.deepEqual(s[1], [{ from: 10, to: 30 }, { from: 0, to: -3 }, { from: 0, to: 4 }]);
  assert.deepEqual(s[2], [{ from: 0, to: -2 }, { from: -3, to: -4 }, { from: 4, to: 10 }]);
  // What the value axis has to cover: the tallest pile up, and the deepest down.
  assert.deepEqual(stackExtent(s), [-4, 30]);
  assert.deepEqual(stackExtent(stack([])), [0, 0]);
});

test('a right axis takes as many steps as the left, so their rules fall on the same lines', () => {
  const left = niceAxis([12_400, 58_300]);
  const right = alignedAxis([0.012, 0.047], left.ticks.length - 1);
  assert.equal(right.ticks.length, left.ticks.length);
  assert.equal(right.min, 0);
  assert.ok(right.max >= 0.047 && right.max <= 0.06 + 1e-9, String(right.max));
  // Round steps: 1, 2, 2.5 or 5 times a power of ten.
  const step = right.ticks[1]! - right.ticks[0]!;
  assert.ok([1, 2, 2.5, 5].some((u) => Math.abs(step / 10 ** Math.floor(Math.log10(step)) - u) < 1e-9), String(step));
  // Negatives on the right keep zero in sight, and a flat series still spans something.
  const neg = alignedAxis([-30, 120], 4);
  assert.equal(neg.ticks.length, 5);
  assert.ok(neg.min <= -30 && neg.max >= 120 && neg.ticks.some((t) => Math.abs(t) < 1e-9), JSON.stringify(neg));
  const flat = alignedAxis([7, 7], 5);
  assert.ok(flat.max > flat.min && flat.ticks.length === 6);
  // A rate that never nears zero, with `zero` off: it fits the data.
  const rate = alignedAxis([52, 58], 4, false);
  assert.ok(rate.min > 0 && rate.min <= 52 && rate.max >= 58, JSON.stringify(rate));
});

test('two axes with a negative share where zero falls, and still share their steps', () => {
  const zeroAt = (a: { ticks: number[] }) => a.ticks.findIndex((t) => Math.abs(t) < 1e-9);
  for (const [l, r] of [[[-20, 40], [0, 5]], [[0, 40], [-3, 5]], [[-20, 40], [-1, 0.5]], [[-100, -10], [2, 8]]] as [number[], number[]][]) {
    const { left, right } = pairedAxes(l, r);
    assert.equal(left.ticks.length, right.ticks.length, JSON.stringify({ l, r, left, right }));
    assert.ok(zeroAt(left) >= 0 && zeroAt(left) === zeroAt(right), JSON.stringify({ l, r, left, right }));
    assert.ok(left.min <= Math.min(0, ...l) && left.max >= Math.max(0, ...l), JSON.stringify(left));
    assert.ok(right.min <= Math.min(0, ...r) && right.max >= Math.max(0, ...r), JSON.stringify(right));
    for (const a of [left, right]) {
      const step = a.ticks[1]! - a.ticks[0]!;
      assert.ok([1, 2, 2.5, 5].some((u) => Math.abs(step / 10 ** Math.floor(Math.log10(step)) - u) < 1e-9), String(step));
    }
  }
  // With no negatives on either side, the axes of before: the left one round, the right one aligned to it.
  const plain = pairedAxes([12_400, 58_300], [0.012, 0.047]);
  assert.deepEqual(plain.left, niceAxis([12_400, 58_300]));
  assert.deepEqual(plain.right, alignedAxis([0.012, 0.047], plain.left.ticks.length - 1));
});

test('an inverted axis for marks that stand on the floor keeps a step under the worst value', () => {
  // Positions 1 to 10: 1 on top, and 10 still stands a step above the floor.
  const a = floorAxis([1, 4, 10]);
  assert.ok(a.min <= 1, String(a.min));
  assert.ok(a.max > 10, String(a.max));
  assert.equal(a.ticks.at(-1), a.max);
  // When the round axis already leaves room under the worst, nothing is added.
  const b = floorAxis([1.2, 3.1]);
  assert.deepEqual(b, niceAxis([1.2, 3.1], 5, false));
});

test('less is better with positions (all 1 or more): the best end is 1, not the best value there is', () => {
  // An average position of 5 to 8 does not read as the top: 1 is.
  const a = bestFirstAxis([5, 6.2, 8]);
  assert.equal(a.min, 1);
  assert.equal(a.ticks[0], 1);
  assert.ok(a.max >= 8, String(a.max));
  assert.equal(a.ticks.at(-1), a.max);
  assert.ok(a.ticks.every((t, i) => i === 0 || t > a.ticks[i - 1]!), 'rising ticks');
  // Standing on the floor too, with its step under the worst.
  const f = floorAxis([5, 6.2, 8]);
  assert.equal(f.min, 1);
  assert.ok(f.max > 8);
  // A rate or anything below 1 keeps its round axis.
  assert.deepEqual(bestFirstAxis([0.2, 0.5]), niceAxis([0.2, 0.5], 5, false));
  assert.deepEqual(bestFirstAxis([-3, 4]), niceAxis([-3, 4], 5, false));
});

test('columns side by side: the drawing of before, and thin columns that never spill into the next slot', () => {
  // One series in a wide slot: 72 % of it, 28 px at most.
  assert.deepEqual(columnGeometry(50, 1), { bar: 28, gap: 0, used: 28 });
  // Two series: 2 px between them, as before.
  const two = columnGeometry(40, 2);
  assert.equal(two.gap, 2);
  assert.ok(Math.abs(two.bar - (40 * 0.72 - 2) / 2) < 1e-9);
  // 90 days on a phone (a slot of under 4 px): one column per day, inside its slot.
  const phone = columnGeometry(340 / 90, 1);
  assert.ok(phone.used <= 340 / 90 && phone.bar >= 2, JSON.stringify(phone));
  // Three series in a slot of 6 px: no gap, and the three fit in the slot.
  const crowd = columnGeometry(6, 3);
  assert.equal(crowd.gap, 0);
  assert.ok(crowd.used <= 6, JSON.stringify(crowd));
});

test('a mark at a category falls on its centre, and between two it is interpolated between their centres', () => {
  // Ten categories in slots of 20 px from 40: the centres are 50, 70… 230.
  const at = (v: number) => marksAcross([{ at: v, label: 'x' }], 10, 40, 20);
  assert.deepEqual(at(0), [{ x: 50, label: 'x' }]);
  assert.deepEqual(at(9), [{ x: 230, label: 'x' }]);
  // 5.47: between the 6th category (centre 150) and the 7th (170), 47 % of the way.
  assert.ok(Math.abs(at(5.47)[0]!.x - 159.4) < 1e-9, JSON.stringify(at(5.47)));
});

test('a mark outside the categories, or not a number, is not drawn', () => {
  const marks = [{ at: -0.01, label: 'before' }, { at: 9.01, label: 'after' }, { at: Number.NaN, label: 'nan' }, { at: 3, label: 'in' }];
  assert.deepEqual(marksAcross(marks, 10, 0, 10).map((m) => m.label), ['in']);
  assert.deepEqual(marksAcross([{ at: 0, label: 'x' }], 0, 0, 10), [], 'no categories, no marks');
  assert.deepEqual(marksAcross(undefined, 10, 0, 10), []);
});
