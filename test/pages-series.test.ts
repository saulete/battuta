import assert from 'node:assert/strict';
import { test } from 'node:test';
import { PanelQuery, type ChartBlock, type PeriodSpec } from '../src/shared/pages/templates/panel/index.ts';
import { seriesData } from '../src/shared/pages/templates/panel/chart-series.ts';
import { OTHERS } from '../src/shared/pages/templates/panel/chart-data.ts';
import { validateRecipe } from '../src/shared/pages/validate.ts';
import { warningText } from '../src/shared/pages/warning-text.ts';
import { webSearchPanel } from './panel-gold-cases.ts';

/**
 * Several series in one chart: each its own measure (and source, `where`, format and axis), by any
 * stretch of time or by a column, over the days all of them reach; a measure split by a column into
 * one series per value with «Others»; and the period before of each, day by day.
 */

const page = webSearchPanel();
const sessions = { source: 'ga_dia', op: 'sum', column: 'sesiones' } as const;
const views = { source: 'ga_dia', op: 'sum', column: 'vistas' } as const;
const clicks = { source: 'gsc_dia', op: 'sum', column: 'clics' } as const;
const all = { choice: {}, from: 1, to: 12 };
const chart = (over: Partial<ChartBlock>) => ({ type: 'chart', title: 'X', form: 'lines', by: 'day', ...over }) as ChartBlock;

test('two sources in one chart by day: the days both reach, each series day by day, and the days before of each', () => {
  const q = new PanelQuery(page.recipe, page.data);
  const b = chart({ period: { last: '30d' }, series: [{ label: 'Sesiones', measure: sessions }, { label: 'Clics', measure: clicks, axis: 'right' }] });
  const d = seriesData(q, b, all, undefined, { kind: 'previous', said: true });
  // Analytics reaches 14 December, Search Console the 13th: both over the 30 days up to the 13th.
  assert.deepEqual([d.keys[0], d.keys.at(-1), d.keys.length], ['2026-11-14', '2026-12-13', 30]);
  assert.deepEqual(d.series.map((s) => [s.label, s.axis, s.values.length, s.before?.length]), [['Sesiones', 'left', 30, 30], ['Clics', 'right', 30, 30]]);
  const over = (m: typeof sessions | typeof clicks, period: PeriodSpec) => q.value(m, { ...all, period });
  assert.equal(d.series[0]!.values.reduce<number>((t, v) => t + (v ?? 0), 0), over(sessions, { from: '2026-11-14', to: '2026-12-13' }));
  assert.equal(d.series[1]!.before!.reduce<number>((t, v) => t + (v ?? 0), 0), over(clicks, { from: '2026-10-15', to: '2026-11-13' }));
});

test('by a column, in alphabetical order, two series side by side: each value of the column with both', () => {
  const q = new PanelQuery(page.recipe, page.data);
  const b = chart({ form: 'columns', by: 'column', column: 'canal', sort: { by: 'label' }, period: { last: '30d', to: 'yesterday' }, series: [{ label: 'Sesiones', measure: sessions }, { label: 'Vistas', measure: views }] });
  const d = seriesData(q, b, all, undefined, null);
  assert.deepEqual(d.keys, [...d.keys].sort((x, y) => x.localeCompare(y, undefined, { sensitivity: 'base', numeric: true })));
  assert.ok(d.keys.includes('Direct') && d.keys.includes('Organic Search'));
  const c = { ...all, period: { last: '30d', to: 'yesterday' } as PeriodSpec };
  d.keys.forEach((k, i) => {
    assert.equal(d.series[0]!.values[i], q.valueAt(sessions, 'canal', k, c));
    assert.equal(d.series[1]!.values[i], q.valueAt(views, 'canal', k, c));
  });
});

test('a measure split by a column: one series per value, largest first, the rest as «Others»; together, the whole', () => {
  const q = new PanelQuery(page.recipe, page.data);
  const b = chart({ form: 'area', stacked: true, by: 'week', period: { last: '30d', to: 'yesterday' }, measure: sessions, split: { column: 'canal', limit: 3, others: true } });
  const d = seriesData(q, b, all, undefined, null);
  assert.deepEqual(d.series.map((s) => s.label), ['Direct', 'Organic Search', 'Organic Social', OTHERS]);
  const whole = q.timeline(sessions, 'week', { ...all, period: { last: '30d', to: 'yesterday' } }).values;
  d.keys.forEach((_, i) => assert.equal(d.series.reduce((t, s) => t + (s.values[i] ?? 0), 0), whole[i]));
  // Without `others`, only the three.
  assert.equal(seriesData(q, { ...b, split: { column: 'canal', limit: 3 } }, all, undefined, null).series.length, 3);
});

test('a position by day: the same values, drawn with 1 on top by the piece', () => {
  const q = new PanelQuery(page.recipe, page.data);
  const position = { source: 'gsc_dia', op: 'mean', column: 'posicion', weight: 'impresiones' } as const;
  const d = seriesData(q, chart({ form: 'columns', inverted: true, period: { last: '30d' }, measure: position }), all, undefined, null);
  assert.equal(d.series.length, 1);
  assert.deepEqual(d.series[0]!.values, q.byDay(position, { ...all, period: { last: '30d' } }).map((x) => x.value));
});

const blocks = (list: unknown[]) => ({ ...page.recipe, tabs: [{ id: 'x', title: 'X', blocks: list }] });
const codes = (r: unknown) => validateRecipe(r, page.data).map((x) => `${x.at} ${x.code}${x.vars?.field ? ` ${x.vars.field}=${x.vars.value}` : ''}`);

test('series, a split, areas, piles, a right axis and inverted written well have no warnings', () => {
  assert.deepEqual(codes(blocks([
    { type: 'chart', title: 'A', form: 'lines', by: 'day', compare: 'previous', series: [{ label: 'Sesiones', measure: sessions }, { label: 'Clics', measure: clicks, axis: 'right', format: 'number' }] },
    { type: 'chart', title: 'B', form: 'columns', by: 'column', column: 'canal', sort: { by: 'label' }, series: [{ label: 'Sesiones', measure: sessions }, { label: 'Vistas', measure: views }] },
    { type: 'chart', title: 'C', form: 'area', stacked: true, by: 'week', measure: sessions, split: { column: 'canal', limit: 5, others: true } },
    { type: 'chart', title: 'D', form: 'columns', by: 'day', inverted: true, measure: { source: 'gsc_dia', op: 'mean', column: 'posicion', weight: 'impresiones' } },
    { type: 'chart', title: 'E', form: 'bars', by: 'column', column: 'dispositivo', stacked: true, series: [{ label: 'Móvil', measure: sessions, where: [{ column: 'canal', is: 'Direct' }] }, { label: 'Resto', measure: sessions, where: [{ column: 'canal', not: 'Direct' }] }] },
    { type: 'chart', title: 'F', form: 'area', by: 'month', measure: sessions },
    { type: 'chart', title: 'G', form: 'lines', by: 'week', series: [{ label: 'a', measure: sessions }, { label: 'b', measure: views }, { label: 'c', measure: sessions }, { label: 'd', measure: views }, { label: 'e', measure: sessions }, { label: 'f', measure: views }] },
  ])), []);
});

test('series written wrong say the field, the value and what may be', () => {
  const seven = Array.from({ length: 7 }, (_, i) => ({ label: `s${i}`, measure: sessions }));
  const got = codes(blocks([
    { type: 'chart', title: 'A', form: 'lines', by: 'day', series: seven },
    { type: 'chart', title: 'B', form: 'lines', by: 'day', series: [{ label: 'a', measure: sessions, axis: 'centro' }, { label: 'b', measure: views }] },
    { type: 'chart', title: 'C', form: 'columns', by: 'day', stacked: true, series: [{ label: 'a', measure: sessions }, { label: 'b', measure: clicks, axis: 'right' }] },
    { type: 'chart', title: 'D', form: 'lines', by: 'day', series: [{ label: 'a', measure: sessions, axis: 'right' }, { label: 'b', measure: views, axis: 'right' }] },
    { type: 'chart', title: 'E', form: 'lines', by: 'day', stacked: true, measure: sessions },
    { type: 'chart', title: 'F', form: 'area', by: 'column', column: 'canal', measure: sessions },
    { type: 'chart', title: 'G', form: 'lines', by: 'day', measure: { op: 'ratio', a: clicks, b: sessions }, split: { column: 'canal' } },
    { type: 'chart', title: 'H', form: 'lines', by: 'day', measure: sessions, split: { column: 'canal', limit: 9 } },
    { type: 'chart', title: 'I', form: 'lines', by: 'day', measure: sessions, split: { column: 'color' } },
    { type: 'chart', title: 'J', form: 'donut', by: 'column', column: 'canal', series: [{ label: 'a', measure: sessions }, { label: 'b', measure: views }] },
  ]));
  assert.deepEqual(got, [
    'tabs[0].blocks[0].series bad-value series=7',
    'tabs[0].blocks[1].series[0].axis bad-value axis=centro',
    'tabs[0].blocks[2].series[1].axis bad-value axis=right',
    'tabs[0].blocks[3].series bad-value series=no series on the left axis',
    'tabs[0].blocks[4].stacked bad-value stacked=true',
    'tabs[0].blocks[5].by bad-value by=column',
    'tabs[0].blocks[6].split bad-value split=a cross',
    'tabs[0].blocks[7].split.limit bad-value limit=9',
    'tabs[0].blocks[8].split.column unknown-column',
    'tabs[0].blocks[9].series bad-value series=donut by column',
  ]);
  const ws = validateRecipe(blocks([{ type: 'chart', title: 'A', form: 'lines', by: 'day', series: seven }]), page.data);
  assert.match(warningText(ws[0]!), /`series` cannot be «7»; it can be: 2–6/);
});

test('a series\'s `where` written as one condition keeps the same rows as a list of one', () => {
  const q = new PanelQuery(page.recipe, page.data);
  const period = { last: '30d', to: 'yesterday' } as const;
  const of = (where: unknown) => seriesData(q, chart({ period, series: [{ label: 'Direct', measure: sessions, ...(where ? { where } : {}) }, { label: 'Clics', measure: clicks }] } as never), all, undefined, null).series[0]!.values;
  const one = of({ column: 'canal', is: 'Direct' });
  assert.deepEqual(one, of([{ column: 'canal', is: 'Direct' }]));
  assert.notDeepEqual(one, of(null), 'Direct is not every channel');
  assert.deepEqual(codes(blocks([{ type: 'chart', title: 'A', form: 'lines', by: 'day', series: [{ label: 'Direct', measure: sessions, where: { column: 'canal', is: 'Direct' } }, { label: 'Clics', measure: clicks }] }])), []);
});

test('by time in order of value, every series follows the first: each figure stays on its own day', () => {
  const q = new PanelQuery(page.recipe, page.data);
  const period = { last: '30d', to: 'yesterday' } as const;
  const check = (b: ChartBlock, cmp: { kind: 'previous'; said: true } | null) => {
    const sorted = seriesData(q, { ...b, sort: { by: 'value' } }, all, undefined, cmp);
    const plain = seriesData(q, b, all, undefined, cmp);
    const first = sorted.series[0]!.values.map((v) => v ?? -Infinity);
    assert.deepEqual(first, [...first].sort((x, y) => y - x), 'the first by its value, largest first');
    sorted.keys.forEach((k, i) => {
      const j = plain.keys.indexOf(k);
      sorted.series.forEach((s, n) => {
        assert.equal(s.values[i], plain.series[n]!.values[j], `${s.label} on ${k}`);
        if (s.before) assert.equal(s.before[i], plain.series[n]!.before![j], `${s.label} before ${k}`);
      });
    });
  };
  check(chart({ form: 'columns', period, series: [{ label: 'Sesiones', measure: sessions }, { label: 'Clics', measure: clicks, axis: 'right' }] }), { kind: 'previous', said: true });
  check(chart({ form: 'area', stacked: true, by: 'week', period, measure: sessions, split: { column: 'canal', limit: 3, others: true } }), null);
});

test('two sources ending on different days: the chart ends on the earlier, says which, and runs to it', () => {
  const q = new PanelQuery(page.recipe, page.data);
  const d = seriesData(q, chart({ period: { last: '30d' }, series: [{ label: 'Sesiones', measure: sessions }, { label: 'Clics', measure: clicks, axis: 'right' }] }), all, undefined, null);
  assert.deepEqual(d.cut, { to: '2026-12-13', source: 'gsc_dia' });
  assert.equal(d.last, '2026-12-13', 'the running stretch ends where the chart does');
  // One source, or two ending on the same day: nothing to say.
  const one = seriesData(q, chart({ period: { last: '30d' }, series: [{ label: 'Sesiones', measure: sessions }, { label: 'Vistas', measure: views }] }), all, undefined, null);
  assert.equal(one.cut, undefined);
  assert.equal(one.last, '2026-12-14');
});

test('a pile adds its parts up: a mean, a cross or a position cannot be piled', () => {
  const position = { source: 'gsc_dia', op: 'mean', column: 'posicion', weight: 'impresiones' };
  const got = codes(blocks([
    { type: 'chart', title: 'A', form: 'columns', by: 'week', stacked: true, measure: position, split: { column: 'dispositivo' } },
    { type: 'chart', title: 'B', form: 'area', by: 'week', stacked: true, series: [{ label: 'a', measure: sessions }, { label: 'b', measure: { op: 'ratio', a: clicks, b: sessions } }] },
    { type: 'chart', title: 'C', form: 'bars', by: 'column', column: 'canal', stacked: true, series: [{ label: 'a', measure: sessions }, { label: 'b', measure: { source: 'ga_dia', op: 'distinct', column: 'canal' } }] },
    { type: 'chart', title: 'D', form: 'columns', by: 'week', stacked: true, measure: { source: 'ga_dia', op: 'count' }, split: { column: 'canal' } },
  ]));
  assert.deepEqual(got, ['tabs[0].blocks[0].stacked bad-value stacked=mean', 'tabs[0].blocks[1].stacked bad-value stacked=ratio', 'tabs[0].blocks[2].stacked bad-value stacked=distinct']);
  const ws = validateRecipe(blocks([{ type: 'chart', title: 'A', form: 'columns', by: 'week', stacked: true, measure: position, split: { column: 'dispositivo' } }]), page.data);
  assert.match(warningText(ws[0]!), /`stacked` cannot be «mean»; it can be: .*sum or count/);
});

test('series by a column in lines or areas: the warning says what may be, as it is', () => {
  const ws = validateRecipe(blocks([{ type: 'chart', title: 'A', form: 'lines', by: 'column', column: 'canal', series: [{ label: 'a', measure: sessions }, { label: 'b', measure: views }] }]), page.data);
  const said = warningText(ws[0]!);
  assert.match(said, /columns by day, .*, hour or column; lines or areas by day, .*, hour; bars by column/);
});
