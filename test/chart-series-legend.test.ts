import assert from 'node:assert/strict';
import { test } from 'node:test';
import { foldSeries, seriesLegend, LEGEND_MAX } from '../web/src/design/charts/series-legend.ts';
import { nthColor } from '../web/src/design/charts/scale.ts';
import type { ChartSeries } from '../web/src/design/charts/columns.tsx';

const s = (name: string, values: (number | null)[], i: number, extra: Partial<ChartSeries> = {}): ChartSeries => ({ name, values, color: nthColor(i), ...extra });

test('up to six series keep their place and hue; the rest add up into «Otros», in grey', () => {
  const nine = Array.from({ length: 9 }, (_, i) => s(`canal ${i + 1}`, [i, i === 8 ? null : 1], i));
  const folded = foldSeries(nine, 'Otros');
  assert.equal(LEGEND_MAX, 6);
  assert.equal(folded.length, 7);
  assert.deepEqual(folded.slice(0, 6).map((x) => x.name), nine.slice(0, 6).map((x) => x.name));
  const others = folded[6]!;
  assert.deepEqual([others.name, others.color], ['Otros', 'muted']);
  // Position by position: 6 + 7 + 8 = 21, and 1 + 1 + nothing = 2.
  assert.deepEqual(others.values, [21, 2]);
  // Seven series fit as they are: «Otros» would only rename the seventh.
  assert.equal(foldSeries(nine.slice(0, 7), 'Otros').length, 7);
  assert.equal(foldSeries(nine.slice(0, 7), 'Otros')[6]!.name, 'canal 7');
});

test('a comparison is never folded, and «Otros» stays empty where every part was', () => {
  const many = [...Array.from({ length: 8 }, (_, i) => s(`c${i}`, [null, i], i)), s('periodo anterior', [3, 4], 0, { compare: true })];
  const folded = foldSeries(many, 'Otros');
  assert.ok(folded.some((x) => x.compare && x.name === 'periodo anterior'));
  assert.deepEqual(folded.find((x) => x.name === 'Otros')!.values, [null, 6 + 7]);
});

test('the legend: a dot per series, a dashed line or a mark for the comparison, and each axis said', () => {
  const series = [s('Sesiones', [1], 0), s('Conversión', [0.1], 1, { axis: 'right' }), s('periodo anterior', [1], 0, { compare: true })];
  const words = { left: 'eje izquierdo', right: 'eje derecho' };
  assert.deepEqual(seriesLegend(series, 'lines', words), [
    { label: 'Sesiones', color: 1, mark: 'dot', note: 'eje izquierdo' },
    { label: 'Conversión', color: 2, mark: 'dot', note: 'eje derecho' },
    { label: 'periodo anterior', color: 1, mark: 'dash', note: 'eje izquierdo' },
  ]);
  assert.equal(seriesLegend(series, 'columns', words)[2]!.mark, 'tick');
  // With one axis there is nothing to tell apart.
  assert.deepEqual(seriesLegend([s('a', [1], 0), s('b', [1], 1)], 'area', words).map((x) => x.note), [undefined, undefined]);
});

test('«Otros» never adds up two axes: each axis folds its own rest, read on that axis', () => {
  const left = Array.from({ length: 6 }, (_, i) => s(`l${i}`, [10, 10], i));
  const right = [s('r1', [0.1, 0.2], 6, { axis: 'right' }), s('r2', [0.3, null], 7, { axis: 'right' }), s('r3', [0.1, 0.1], 0, { axis: 'right' })];
  const folded = foldSeries([...left, ...right, s('l6', [1, 1], 1), s('l7', [2, 2], 2)], 'Otros');
  const others = folded.filter((x) => x.name === 'Otros');
  assert.equal(others.length, 2);
  const [l, r] = [others.find((o) => (o.axis ?? 'left') === 'left')!, others.find((o) => o.axis === 'right')!];
  assert.deepEqual(l.values, [3, 3]);
  assert.ok(Math.abs(r.values[0]! - 0.5) < 1e-9 && Math.abs(r.values[1]! - 0.3) < 1e-9, JSON.stringify(r.values));
});

test('a comparison whose series went into «Otros» goes with it: it has nothing left to compare', () => {
  const many = Array.from({ length: 8 }, (_, i) => s(`c${i}`, [i, i], i));
  const folded = foldSeries([...many, s('antes de c0', [1, 1], 0, { compare: true }), s('antes de c7', [1, 1], 7, { compare: true })], 'Otros');
  assert.deepEqual(folded.filter((x) => x.compare).map((x) => x.name), ['antes de c0']);
});

test('past 45 columns the period before is a dashed line, and its entry says so', () => {
  const long = Array.from({ length: 90 }, () => 1);
  const series = [s('Pedidos', long, 0), s('periodo anterior', long, 0, { compare: true })];
  assert.equal(seriesLegend(series, 'columns')[1]!.mark, 'dash');
  assert.equal(seriesLegend(series.map((x) => ({ ...x, values: x.values.slice(0, 30) })), 'columns')[1]!.mark, 'tick');
});
