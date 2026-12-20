import './web-dom.ts';
import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { settle, text } from './web-dom.ts';

/**
 * The charts of several series as a panel draws them: columns side by side and piled, areas, a
 * comparison with the period before, a second value axis, less-is-better, periods on the axis, and
 * the legend that tells them apart. What is drawn is read back as numbers from the drawing.
 */

const P = await import('../web/src/design/primitives.tsx');
const { render, h: hp } = await import('preact');
const { act } = await import('preact/test-utils');
type VNode = import('preact').VNode;
const h = hp as unknown as (type: unknown, props: unknown, ...children: unknown[]) => VNode;

const dict = JSON.parse(readFileSync('src/shared/i18n/messages/es/pages.json', 'utf8')).pages.chart as Record<string, string>;
const words = P.timeWords((k: string) => dict[k]!);
const fmt = (n: number) => String(n);
const pct = (n: number) => `${Math.round(n * 100)} %`;

let root: HTMLElement;
const width = (w: number) => Object.defineProperty(HTMLElement.prototype, 'clientWidth', { configurable: true, get: () => w });
beforeEach(() => { document.body.innerHTML = ''; root = document.createElement('div'); document.body.append(root); width(640); });
afterEach(async () => { await act(() => { render(null, root); }); delete (HTMLElement.prototype as { clientWidth?: number }).clientWidth; });
const mount = async (vnode: VNode) => { await act(() => { render(vnode, root); }); await settle(); };
const key = async (k: string) => { await act(() => { root.querySelector('.ds-chart')!.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true })); }); };

const N = '(-?[\\d.e-]+)';
/** A vertical bar's left and right edges, the line it stands on and its free end. */
function column(d: string): { x0: number; x1: number; base: number; end: number } {
  const m = new RegExp(`^M${N},${N}V${N}Q${N},${N} ${N},${N}H${N}Q${N},`).exec(d)!;
  return { x0: Number(m[1]), base: Number(m[2]), end: Number(m[5]), x1: Number(m[9]) };
}
/** A horizontal bar's top and bottom edges, the line it starts on and its free end. */
function bar(d: string): { y0: number; y1: number; base: number; end: number } {
  const m = new RegExp(`^M${N},${N}H${N}Q${N},${N} ${N},${N}V${N}Q${N},${N}`).exec(d)!;
  return { base: Number(m[1]), y0: Number(m[2]), end: Number(m[4]), y1: Number(m[10]) };
}
const marks = (sel = 'path.ds-chart-mark') => Array.from(root.querySelectorAll(sel));
const near = (a: number, b: number, eps = 0.01) => Math.abs(a - b) < eps;

describe('columns of several series', () => {
  const channels = ['Web', 'Correo', 'Redes', 'Directo'];

  it('side by side by category (a channel with its sessions and views), never overlapping', async () => {
    await mount(h(P.ColumnChart, { label: 'Por canal', categories: channels, format: fmt, series: [
      { name: 'Sesiones', values: [120, 80, 60, 30], color: 1 },
      { name: 'Vistas', values: [300, 150, 90, 40], color: 2 },
    ] }));
    const cols = marks().map((p) => column(p.getAttribute('d')!));
    assert.equal(cols.length, 8);
    for (let i = 0; i < 4; i++) {
      const [a, b] = [cols[i * 2]!, cols[i * 2 + 1]!];
      assert.ok(a.x1 <= b.x0, `category ${i}: side by side`);
      assert.ok(near(a.base, b.base), 'standing on the same zero');
    }
  });

  it('piled: each part starts where the one below ends, and only the top one is rounded', async () => {
    await mount(h(P.ColumnChart, { label: 'Apiladas', categories: channels, format: fmt, stacked: true, series: [
      { name: 'a', values: [10, 20, 30, 40], color: 1 },
      { name: 'b', values: [5, null, 10, 0], color: 2 },
      { name: 'c', values: [5, 5, 5, 5], color: 3 },
    ] }));
    const parts = marks('path.ds-chart-mark--piled');
    assert.equal(parts.length, 10, 'a missing or zero part draws nothing');
    const first = parts.slice(0, 3).map((p) => column(p.getAttribute('d')!));
    assert.ok(near(first[0]!.end, first[1]!.base) && near(first[1]!.end, first[2]!.base), 'piled');
    assert.ok(near(first[0]!.x0, first[2]!.x0), 'one column per category');
    assert.ok(parts[0]!.getAttribute('d')!.includes(`Q${first[0]!.x0},${first[0]!.end} ${first[0]!.x0},`), 'the bottom part is square');
    assert.ok(!parts[2]!.getAttribute('d')!.includes(`Q${first[2]!.x0},${first[2]!.end} ${first[2]!.x0},`), 'the top part is rounded');
  });

  it('the period before: a mark across its column, at its value, on a halo of the sheet', async () => {
    await mount(h(P.ColumnChart, { label: 'Con el periodo anterior', categories: channels, format: fmt, series: [
      { name: 'Sesiones', values: [100, 80, 60, 40], color: 1 },
      { name: 'periodo anterior', values: [50, null, 90, 40], color: 1, compare: true },
    ] }));
    const cols = marks().map((p) => column(p.getAttribute('d')!));
    assert.equal(cols.length, 4, 'the comparison draws no column');
    const ticks = Array.from(root.querySelectorAll('.ds-chart-compare'));
    assert.equal(ticks.length, 3);
    const mark = ticks[0]!.querySelector('.ds-chart-compare-mark')!;
    assert.ok(ticks[0]!.querySelector('.ds-chart-compare-halo'));
    assert.ok(mark.classList.contains('ds-stroke-1'));
    // Half the column's height: 50 against 100, across the column and a little past it.
    const c = cols[0]!;
    assert.ok(near(Number(mark.getAttribute('y1')), c.base + (c.end - c.base) / 2, 0.5));
    assert.ok(Number(mark.getAttribute('x1')) <= c.x0 && Number(mark.getAttribute('x2')) >= c.x1);
    await key('ArrowRight');
    assert.equal(text(root.querySelector('.ds-chart-sr')), 'Web · Sesiones: 100 · periodo anterior: 50');
    assert.ok(root.querySelector('.ds-chart-tip .ds-chart-swatch--dash.ds-ink-1'), 'the tip marks the comparison as the legend does');
  });

  it('two value axes: each series read on its own, the right one written and drawn in its hue', async () => {
    await mount(h(P.ColumnChart, { label: 'Dos ejes', categories: channels, format: fmt, right: { format: pct }, series: [
      { name: 'Sesiones', values: [1200, 800, 600, 300], color: 1 },
      { name: 'Conversión', values: [0.02, 0.05, 0.01, 0.04], color: 2, axis: 'right' },
    ] }));
    const sides = Array.from(root.querySelectorAll('line.ds-chart-side'));
    assert.deepEqual(sides.map((l) => l.getAttribute('class')), ['ds-chart-side ds-stroke-1', 'ds-chart-side ds-stroke-2']);
    const rightX = Number(sides[1]!.getAttribute('x1'));
    const rightTicks = Array.from(root.querySelectorAll('.ds-chart-grid text')).filter((t) => Number(t.getAttribute('x')) > rightX);
    assert.ok(rightTicks.length >= 3 && rightTicks.every((t) => text(t).endsWith('%')), rightTicks.map(text).join(' '));
    // The rules serve both: as many ticks on the right as on the left.
    const leftTicks = Array.from(root.querySelectorAll('.ds-chart-grid text')).filter((t) => t.getAttribute('text-anchor') === 'end');
    assert.equal(rightTicks.length, leftTicks.length);
    // 5 % is the tallest on its axis, though 0.05 is the smallest number of all.
    const cols = marks().map((p) => column(p.getAttribute('d')!));
    const conv = [cols[1]!, cols[3]!, cols[5]!, cols[7]!];
    assert.ok(conv[1]!.end < conv[0]!.end && conv[1]!.end < conv[3]!.end);
    assert.ok(Math.abs(cols[0]!.end - conv[1]!.end) < 60, 'both use the height of the plot');
    await key('ArrowRight');
    assert.equal(text(root.querySelector('.ds-chart-sr')), 'Web · Sesiones: 1200 · Conversión: 2 %');
  });

  it('two axes with a negative: both zeros on the same line', async () => {
    await mount(h(P.ColumnChart, { label: 'Dos ejes', categories: ['a', 'b'], format: fmt, right: { format: fmt }, series: [
      { name: 'Margen', values: [-20, 40], color: 1 },
      { name: 'Pedidos', values: [0, 5], color: 2, axis: 'right' },
    ] }));
    const zeros = Array.from(root.querySelectorAll('.ds-chart-grid text')).filter((t) => text(t) === '0');
    assert.equal(zeros.length, 2);
    assert.equal(zeros[0]!.getAttribute('y'), zeros[1]!.getAttribute('y'));
  });

  it('a comparison with no column of its own is not drawn across the group', async () => {
    await mount(h(P.ColumnChart, { label: 'Sin pareja', categories: ['a', 'b'], format: fmt, series: [
      { name: 'Sesiones', values: [10, 20], color: 1 },
      { name: 'antes de otra', values: [5, 5], color: 'muted', compare: true },
    ] }));
    assert.equal(root.querySelectorAll('.ds-chart-compare').length, 0);
  });

  it('more than 45 columns: the period before is a dashed line, not a crowd of marks', async () => {
    const keys = Array.from({ length: 90 }, (_, i) => new Date(Date.UTC(2026, 7, 18) + i * 864e5).toISOString().slice(0, 10));
    await mount(h(P.ColumnChart, { label: 'Por día', categories: keys, format: fmt, time: { grain: 'day', words }, series: [
      { name: 'Pedidos', values: keys.map((_, i) => 10 + (i % 7)), color: 1 },
      { name: 'periodo anterior', values: keys.map((_, i) => (i === 40 ? null : 9 + (i % 5))), color: 1, compare: true },
    ] }));
    assert.equal(root.querySelectorAll('.ds-chart-compare').length, 0);
    const dashed = Array.from(root.querySelectorAll('line.ds-chart-line--compare'));
    assert.equal(dashed.length, 87, 'a stretch between each two values, broken where one is missing');
    assert.ok(dashed[0]!.classList.contains('ds-stroke-1'));
    // Through the middle of each column.
    const col = column(marks()[0]!.getAttribute('d')!);
    assert.ok(near(Number(dashed[0]!.getAttribute('x1')), (col.x0 + col.x1) / 2));
  });

  it('less is better: 1 on top, every column standing on the floor, the best the tallest', async () => {
    await mount(h(P.ColumnChart, { label: 'Posición', categories: channels, format: fmt, inverted: true, series: [{ name: 'Posición', values: [1, 3, 10, 6], color: 1 }] }));
    const cols = marks().map((p) => column(p.getAttribute('d')!));
    assert.ok(cols.every((c) => near(c.base, cols[0]!.base)), 'one floor');
    assert.ok(cols.every((c) => c.end < c.base), 'standing up, none hanging');
    const tall = cols.map((c) => c.base - c.end);
    assert.ok(tall[0]! > tall[1]! && tall[1]! > tall[3]! && tall[3]! > tall[2]! && tall[2]! >= 3, tall.join(' '));
    // The axis reads 1 near the top and the floor below the worst.
    const ticks = Array.from(root.querySelectorAll('.ds-chart-grid text')).map((t) => [Number(text(t)), Number(t.getAttribute('y'))] as const);
    const top = ticks.reduce((a, b) => (b[1] < a[1] ? b : a));
    const floor = ticks.reduce((a, b) => (b[1] > a[1] ? b : a));
    assert.ok(top[0] <= 1 && floor[0] > 10, JSON.stringify(ticks));
  });

  it('less is better with positions: the top of the axis is 1, even when the best value is 5', async () => {
    const top = () => Array.from(root.querySelectorAll('.ds-chart-grid text'))
      .map((t) => [Number(text(t)), Number(t.getAttribute('y'))] as const).filter(([v]) => Number.isFinite(v))
      .reduce((a, b) => (b[1] < a[1] ? b : a));
    const topTick = () => top()[0];
    await mount(h(P.ColumnChart, { label: 'Posición', categories: channels, format: fmt, inverted: true, series: [{ name: 'Posición', values: [5, 6, 8, 7], color: 1 }] }));
    assert.equal(topTick(), 1, 'columns');
    // The best column, a 5, the tallest, still well under the 1 at the top.
    const ends = marks().map((p) => column(p.getAttribute('d')!).end);
    assert.ok(Math.min(...ends) === ends[0] && ends[0]! > top()[1] + 20, `${ends.join(' ')} under ${top()[1]}`);
    await mount(h(P.LineChart, { label: 'Posición', categories: channels, format: fmt, inverted: true, series: [{ name: 'Posición', values: [5, 6, 8, 7], color: 1 }] }));
    assert.equal(topTick(), 1, 'lines');
    // Not inverted, the axis is as it was: from zero.
    await mount(h(P.ColumnChart, { label: 'Sesiones', categories: channels, format: fmt, series: [{ name: 'Sesiones', values: [5, 6, 8, 7], color: 1 }] }));
    assert.equal(Math.min(...Array.from(root.querySelectorAll('.ds-chart-grid text')).map((t) => Number(text(t))).filter(Number.isFinite)), 0);
  });

  it('less is better, piled: the pile as tall as its total reads, its parts sharing that height', async () => {
    await mount(h(P.ColumnChart, { label: 'Errores', categories: ['a', 'b'], format: fmt, inverted: true, stacked: true, series: [
      { name: 'x', values: [2, 6], color: 1 },
      { name: 'y', values: [2, 2], color: 2 },
    ] }));
    const p = marks().map((m) => column(m.getAttribute('d')!));
    const [a1, a2, b1, b2] = [p[0]!, p[1]!, p[2]!, p[3]!];
    assert.ok(a1.base - a2.end > b1.base - b2.end, 'a total of 4 stands taller than one of 8');
    assert.ok(near(a1.base - a1.end, a2.base - a2.end), 'two halves of the pile');
    assert.ok(near(a1.end, a2.base));
  });

  it('90 days on a phone: one thin column per day inside its slot, and labels on round dates', async () => {
    width(390);
    const keys = Array.from({ length: 90 }, (_, i) => new Date(Date.UTC(2026, 7, 18) + i * 864e5).toISOString().slice(0, 10));
    await mount(h(P.ColumnChart, { label: 'Por día', categories: keys, format: fmt, time: { grain: 'day', words }, series: [{ name: 'Ventas', values: keys.map((_, i) => 10 + (i % 7)), color: 1 }] }));
    const cols = marks().map((p) => column(p.getAttribute('d')!));
    assert.equal(cols.length, 90);
    for (let i = 1; i < 90; i++) assert.ok(cols[i - 1]!.x1 < cols[i]!.x0, `day ${i} apart from the one before`);
    const labels = Array.from(root.querySelectorAll('.ds-chart-svg > g > text[text-anchor="middle"]')).map(text);
    assert.ok(labels.length >= 3 && labels.length <= 7, labels.join(' '));
    assert.ok(labels.every((l) => /^(1|15) \w+$|^\w+ \d\d$/.test(l)), labels.join(' '));
    await key('End');
    assert.match(text(root.querySelector('.ds-chart-tip-title')), /^15 nov 2026$/);
  });
});

describe('lines and areas', () => {
  const days = ['2026-11-09', '2026-11-10', '2026-11-11', '2026-11-12', '2026-11-13'];

  it('the period before is a dashed line with no points, day 1 under day 1', async () => {
    await mount(h(P.LineChart, { label: 'Sesiones', categories: days, format: fmt, time: { grain: 'day', words }, series: [
      { name: 'Sesiones', values: [10, 12, 9, 14, 15], color: 1 },
      { name: 'periodo anterior', values: [8, 9, 11, 10, 12], color: 1, compare: true },
    ] }));
    const dashed = root.querySelectorAll('line.ds-chart-line--compare');
    assert.equal(dashed.length, 4);
    assert.equal(root.querySelectorAll('circle.ds-chart-dot').length, 5, 'points for the main series only');
    const solid = root.querySelector('line.ds-chart-line:not(.ds-chart-line--compare)')!;
    assert.equal(dashed[0]!.getAttribute('x1'), solid.getAttribute('x1'));
    assert.match(text(root), /9 nov/);
  });

  it('an area under each run of values, broken where a value is missing, standing on zero', async () => {
    await mount(h(P.AreaChart, { label: 'Áreas', categories: days, format: fmt, series: [
      { name: 'a', values: [10, 12, null, 14, 15], color: 1 },
      { name: 'b', values: [3, 4, 5, 6, 7], color: 2 },
    ] }));
    const shapes = Array.from(root.querySelectorAll('polygon.ds-chart-area'));
    assert.equal(shapes.length, 3);
    const zeroY = Number(root.querySelector('line.ds-chart-zero')!.getAttribute('y1'));
    for (const s of shapes) assert.equal(Number(s.getAttribute('points')!.split(' ').at(-1)!.split(',')[1]), zeroY);
    assert.ok(shapes[0]!.classList.contains('ds-fill-1') && shapes[2]!.classList.contains('ds-fill-2'));
  });

  it('piled areas: each band from the top of the one below, the line on its top', async () => {
    await mount(h(P.AreaChart, { label: 'Apiladas', categories: days, format: fmt, stacked: true, series: [
      { name: 'a', values: [10, 12, 9, 14, 15], color: 1 },
      { name: 'b', values: [3, 4, null, 6, 7], color: 2 },
    ] }));
    const [a, b] = Array.from(root.querySelectorAll('polygon.ds-chart-area--piled')).map((p) => p.getAttribute('points')!.split(' ').map((pt) => pt.split(',').map(Number)));
    // The bottom of b, read backwards, is the top of a.
    assert.deepEqual(b!.slice(5).reverse(), a!.slice(0, 5));
    const bLine = Array.from(root.querySelectorAll('line.ds-stroke-2'));
    assert.equal(Number(bLine[0]!.getAttribute('y1')), b![0]![1]);
  });

  it('less is better: the area stands on the floor under the line', async () => {
    await mount(h(P.AreaChart, { label: 'Posición', categories: days, format: fmt, inverted: true, series: [{ name: 'Posición', values: [1, 2, 4, 3, 2], color: 1 }] }));
    const pts = root.querySelector('polygon.ds-chart-area')!.getAttribute('points')!.split(' ').map((pt) => pt.split(',').map(Number));
    const ys = pts.slice(0, 5).map((p) => p[1]!);
    assert.ok(ys[0]! < ys[2]!, 'position 1 above position 4');
    assert.ok(pts.at(-1)![1]! > Math.max(...ys), 'the floor is under every point');
  });
});

describe('marks across the categories', () => {
  const hours = Array.from({ length: 10 }, (_, i) => `${String(i + 8).padStart(2, '0')}:00`);
  const series = [{ name: 'Sesiones', values: hours.map((_, i) => 10 + i), color: 1 as const }];
  const flags = () => Array.from(root.querySelectorAll('.ds-chart-flag')).map((g) => ({ x: Number(g.querySelector('line')!.getAttribute('x1')), text: text(g.querySelector('text')) }));

  for (const [name, chart] of [['lines', 'LineChart'], ['columns', 'ColumnChart']] as const) {
    it(`${name}: a dashed line at its place with its label above, said to a screen reader, the tip still walking`, async () => {
      await mount(h(P[chart], { label: 'Por hora', categories: hours, format: fmt, series, marks: [{ at: 4.5, label: '12:30' }, { at: 12, label: 'fuera' }, { at: -1, label: 'antes' }] }));
      const drawn = flags();
      assert.deepEqual(drawn.map((f) => f.text), ['12:30'], 'only the one inside the categories');
      const hits = Array.from(root.querySelectorAll('rect.ds-chart-hit')).map((r) => Number(r.getAttribute('x')) + Number(r.getAttribute('width')) / 2);
      assert.ok(near(drawn[0]!.x, (hits[4]! + hits[5]!) / 2), `halfway between the 5th and 6th centres: ${drawn[0]!.x}`);
      const line = root.querySelector('.ds-chart-flag line')!;
      assert.ok(line.classList.contains('ds-chart-partial-line'), 'dashed in the quiet grey, as the running period');
      assert.match(root.querySelector('.ds-chart')!.getAttribute('aria-label')!, /^Por hora · 12:30$/);
      if (chart === 'LineChart') assert.equal(root.querySelectorAll('line.ds-chart-line--dashed').length, 0, 'the line itself is not dashed');
      await key('ArrowRight');
      assert.equal(text(root.querySelector('.ds-chart-tip-title')), '08:00');
    });
  }

  it('with no marks, nothing is drawn and the label is as given', async () => {
    await mount(h(P.LineChart, { label: 'Por hora', categories: hours, format: fmt, series }));
    assert.equal(flags().length, 0);
    assert.equal(root.querySelector('.ds-chart')!.getAttribute('aria-label'), 'Por hora');
  });
});

describe('horizontal bars of several series', () => {
  const regions = ['Norte', 'Centro', 'Sur'];

  it('side by side in each row, each value written', async () => {
    await mount(h(P.BarChart, { label: 'Por zona', categories: regions, format: fmt, series: [
      { name: '2025', values: [40, 30, 20], color: 1 },
      { name: '2026', values: [50, 25, 10], color: 2 },
    ] }));
    const bars = marks().map((p) => bar(p.getAttribute('d')!));
    assert.equal(bars.length, 6);
    assert.ok(bars[0]!.y1 <= bars[1]!.y0, 'one above the other in their row');
    assert.ok(bars[1]!.y1 < bars[2]!.y0, 'rows apart');
    assert.equal(root.querySelectorAll('.ds-chart-text--value').length, 6);
  });

  it('piled: one bar per row with its total at the end, and the period before as a mark across it', async () => {
    await mount(h(P.BarChart, { label: 'Apiladas', categories: regions, format: fmt, stacked: true, series: [
      { name: 'a', values: [40, 30, 20], color: 1 },
      { name: 'b', values: [10, 5, 5], color: 2 },
      { name: 'antes', values: [45, null, 30], color: 1, compare: true },
    ] }));
    const p = marks().map((m) => bar(m.getAttribute('d')!));
    assert.equal(p.length, 6);
    assert.ok(near(p[0]!.end, p[1]!.base), 'b starts where a ends');
    assert.deepEqual(Array.from(root.querySelectorAll('.ds-chart-text--value')).map(text), ['50', '35', '25']);
    assert.equal(root.querySelectorAll('.ds-chart-compare').length, 2);
  });

  it('piled with its period before beyond the pile: the mark stays inside the drawing', async () => {
    await mount(h(P.BarChart, { label: 'Apiladas', categories: ['a'], format: fmt, stacked: true, series: [
      { name: 'x', values: [5], color: 1 },
      { name: 'y', values: [5], color: 2 },
      { name: 'antes', values: [30], color: 1, compare: true },
    ] }));
    const mark = root.querySelector('.ds-chart-compare-mark')!;
    assert.ok(Number(mark.getAttribute('x1')) <= 640, mark.getAttribute('x1')!);
    const bars = marks().map((m) => bar(m.getAttribute('d')!));
    assert.ok(bars[1]!.end < Number(mark.getAttribute('x1')), 'the pile of 10 ends before the mark at 30');
  });

  it('piled with a fall: the total written is the net', async () => {
    await mount(h(P.BarChart, { label: 'Neto', categories: ['a', 'b'], format: fmt, stacked: true, series: [
      { name: 'x', values: [10, -2], color: 1 },
      { name: 'y', values: [-4, -3], color: 2 },
    ] }));
    assert.deepEqual(Array.from(root.querySelectorAll('.ds-chart-text--value')).map(text), ['6', '-5']);
    const totals = Array.from(root.querySelectorAll('.ds-chart-text--value'));
    // A row that only falls writes its total left of its pile.
    assert.equal(totals[1]!.getAttribute('text-anchor'), 'end');
  });

  it('less is better: the best is the longest, for a plain list of items too', async () => {
    await mount(h(P.BarChart, { label: 'Posición', format: fmt, inverted: true, items: [{ label: 'a', value: 1 }, { label: 'b', value: 5 }, { label: 'c', value: 3 }] }));
    const len = marks().map((m) => { const b = bar(m.getAttribute('d')!); return b.end - b.base; });
    assert.ok(len[0]! > len[2]! && len[2]! > len[1]! && len[1]! >= 3, len.join(' '));
    assert.deepEqual(Array.from(root.querySelectorAll('.ds-chart-text--value')).map(text), ['1', '5', '3']);
  });
});

describe('the legend of a chart of series', () => {
  it('a dot per series, the comparison as it is drawn, and each axis said', async () => {
    const series = [
      { name: 'Sesiones', values: [1], color: 1 },
      { name: 'Conversión', values: [0.1], color: 2, axis: 'right' },
      { name: 'periodo anterior', values: [1], color: 1, compare: true },
    ];
    await mount(h(P.ChartFrame, { title: 'Tráfico', legend: P.seriesLegend(series as never, 'lines', { left: dict.axisLeft!, right: dict.axisRight! }) }, h('p', null, 'x')));
    const items = Array.from(root.querySelectorAll('.ds-chart-legend-item'));
    assert.deepEqual(items.map(text), ['Sesioneseje izquierdo', 'Conversióneje derecho', 'periodo anterioreje izquierdo']);
    assert.ok(items[0]!.querySelector('.ds-chart-swatch.ds-bg-1'));
    assert.ok(items[2]!.querySelector('.ds-chart-swatch--dash.ds-ink-1'));
  });

  it('the period before reads as dashed: long enough for three dashes of its line, on a phone too', () => {
    const css = readFileSync('web/src/design/charts/series.css', 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
    const rule = (sel: string) => {
      const all = [...css.matchAll(/([^{}]+)\{([^}]*)\}/g)].filter((m) => m[1]!.split(',').some((x) => x.trim() === sel));
      assert.equal(all.length, 1, `one rule for ${sel}, no other one on a phone`);
      return all[0]![2]!;
    };
    // The chart's dashed line: its dash and its gap.
    const [dash, gap] = /stroke-dasharray:\s*([\d.]+)\s+([\d.]+)/.exec(rule('.ds-chart-line--compare'))!.slice(1).map(Number) as [number, number];
    // Two classes, so the dot's rule, later in the page's styles, never takes its width back.
    const swatch = rule('.ds-chart-swatch.ds-chart-swatch--dash');
    const wide = Number(/(?:^|\s)width:\s*([\d.]+)px/.exec(swatch)![1]);
    // The swatch draws the same dashes and gaps, side by side.
    assert.match(swatch, new RegExp(`currentColor 0 ${dash}px, transparent ${dash}px ${dash + gap}px`));
    assert.ok(Math.floor((wide + gap) / (dash + gap)) >= 3, `${wide} px hold three dashes of ${dash}`);
    assert.match(css + readFileSync('web/src/design/tokens.css', 'utf8'), /\.ds-chart-swatch \{[^}]*flex: none/, 'it never shrinks in a narrow legend');
  });

  it('nine channels: six by name, «Otros» in grey, legible as a list', async () => {
    const nine = Array.from({ length: 9 }, (_, i) => ({ name: `canal ${i + 1}`, values: [i + 1, i + 2], color: P.nthColor(i) }));
    const folded = P.foldSeries(nine, 'Otros');
    await mount(h(P.ChartFrame, { title: 'Canales', legend: P.seriesLegend(folded, 'columns') },
      h(P.ColumnChart, { label: 'Canales', categories: ['a', 'b'], format: fmt, stacked: true, series: folded })));
    const names = Array.from(root.querySelectorAll('.ds-chart-legend-name')).map(text);
    assert.deepEqual(names, ['canal 1', 'canal 2', 'canal 3', 'canal 4', 'canal 5', 'canal 6', 'Otros']);
    assert.ok(root.querySelector('.ds-chart-legend-item:last-child .ds-bg-muted'));
    assert.ok(root.querySelector('path.ds-fill-muted'), '«Otros» drawn in grey too');
  });
});
