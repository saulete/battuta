import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fitText, labelStep, level, niceAxis, nthColor, place, shares, textWidth } from '../web/src/design/charts/scale.ts';

test('an axis of a magnitude starts at zero and ends on a round number above the largest value', () => {
  const a = niceAxis([12_400, 58_300, 31_000]);
  assert.equal(a.min, 0);
  assert.equal(a.max, 60_000);
  assert.deepEqual(a.ticks, [0, 10_000, 20_000, 30_000, 40_000, 50_000, 60_000]);
});

test('negatives keep zero in sight', () => {
  const a = niceAxis([-7.8, 50.7]);
  assert.ok(a.min < 0 && a.min <= -7.8);
  assert.ok(a.ticks.includes(0));
  assert.ok(a.max >= 50.7);
});

test('a position axis does not start at zero, and a flat series still has a span', () => {
  const pos = niceAxis([4.2, 9.8], 5, false);
  assert.ok(pos.min > 0 && pos.min <= 4.2, String(pos.min));
  const flat = niceAxis([3, 3, 3]);
  assert.ok(flat.max > flat.min);
  const empty = niceAxis([]);
  assert.deepEqual([empty.min, empty.max > 0], [0, true]);
});

test('place maps a value between the two ends', () => {
  const a = { min: 0, max: 100, ticks: [] };
  assert.equal(place(25, a, 200, 0), 150);
});

test('labels that do not fit are written one of every two, three…: never touching', () => {
  const months = ['ene.', 'feb.', 'mar.', 'abr.', 'may.', 'jun.', 'jul.', 'ago.', 'sept.', 'oct.', 'nov.', 'dic.'];
  assert.equal(labelStep(months, 60), 1);
  const narrow = labelStep(months, 22);
  assert.ok(narrow >= 2, String(narrow));
  // What is written fits in the slots it is given, with the gap.
  assert.ok(Math.max(...months.map((m) => textWidth(m))) + 8 <= 22 * narrow);
  // Hours on a wide chart (the «07:0008:00» of the review): one of every two when they do not fit.
  const hours = Array.from({ length: 12 }, (_, i) => `${String(7 + i).padStart(2, '0')}:00`);
  assert.ok(labelStep(hours, 30) >= 2);
});

test('a long label is cut with a single «…» to the width it is given', () => {
  const cut = fitText('Clínica dental del Mediterráneo', 90);
  assert.ok(cut.endsWith('…') && !cut.endsWith('……'));
  assert.ok(textWidth(cut) <= 90);
  assert.equal(fitText('Café Nara', 200), 'Café Nara');
});

test('series take the palette in order, and a ninth is grey, never a recycled hue', () => {
  assert.deepEqual([0, 1, 7, 8].map(nthColor), [1, 2, 8, 'muted']);
});

test('shares and magnitude levels', () => {
  assert.deepEqual(shares([1, 3]), [0.25, 0.75]);
  assert.deepEqual(shares([0, 0]), [0, 0]);
  assert.equal(level(null, 10), null);
  assert.equal(level(0, 10), 0);
  assert.equal(level(0.1, 10), 1);
  assert.equal(level(10, 10), 4);
});

test('a bar stands square on its axis and rounds only its free end', async () => {
  const { barPath } = await import('../web/src/design/charts/scale.ts');
  // Upwards from y=100 to y=40, 20 wide at x=10: starts and ends on the base line.
  const up = barPath(10, 20, 100, 40);
  assert.match(up, /^M10,100V44Q10,40 14,40H26Q30,40 30,44V100Z$/);
  // A bar of 2 px is not rounded more than its length.
  assert.match(barPath(0, 20, 100, 98), /^M0,100V100/);
  // Sideways, to the left of the zero line (a fall).
  assert.match(barPath(0, 10, 50, 20, false), /^M50,0H24Q20,0 20,4V6Q20,10 24,10H50Z$/);
});
