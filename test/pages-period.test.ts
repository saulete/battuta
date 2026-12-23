import assert from 'node:assert/strict';
import { test } from 'node:test';
import { PanelQuery, type AnyMeasure, type ChartBlock } from '../src/shared/pages/templates/panel/index.ts';
import { chartData, OTHERS } from '../src/shared/pages/templates/panel/chart-data.ts';
import { bucketsOf, periodKey, weekNumber } from '../src/shared/pages/templates/panel/buckets.ts';
import { previousOf, shifted, windowOf, type PeriodSpec } from '../src/shared/pages/templates/panel/period.ts';
import { validateRecipe } from '../src/shared/pages/validate.ts';
import { warningText } from '../src/shared/pages/warning-text.ts';
import { webSearchPanel } from './panel-gold-cases.ts';
import type { PageData, SourceData } from '../src/shared/pages/types.ts';

/**
 * A panel's period: relative to its data (the last 30 days up to the last day each source has, or up
 * to the day it was read), fixed or named, with the year by months as it has always been; what it is
 * compared with; grouped by any stretch of time, a weekday or an hour; ordered, cut and «Others».
 */

const ref = { last: '2026-12-14', today: '2026-12-15' };
const w = (p: PeriodSpec | undefined, r = ref) => windowOf(p, r);

test('a period is counted from the data: relative, fixed and named, the year by months as always', () => {
  assert.deepEqual(w(undefined), { from: '2026-01-01', to: '2026-12-14', axisTo: '2026-12-31' });
  assert.deepEqual(windowOf('year', { ...ref, months: { from: 3, to: 6 } }), { from: '2026-03-01', to: '2026-06-30', axisTo: '2026-06-30' });
  assert.deepEqual(w({ last: '30d' }), { from: '2026-11-15', to: '2026-12-14' });
  assert.deepEqual(w({ last: '30d', to: 'yesterday' }), { from: '2026-11-15', to: '2026-12-14' });
  assert.deepEqual(w({ last: '7d', to: 'today' }), { from: '2026-12-09', to: '2026-12-15' });
  assert.deepEqual(w({ last: '12w' }), { from: '2026-09-22', to: '2026-12-14' });
  assert.deepEqual(w({ last: '6m' }), { from: '2026-06-15', to: '2026-12-14' });
  assert.deepEqual(w({ last: '1y' }), { from: '2025-12-15', to: '2026-12-14' });
  assert.deepEqual(w({ from: '2026-02-01', to: '2026-02-28' }), { from: '2026-02-01', to: '2026-02-28' });
  assert.deepEqual(w('ytd'), { from: '2026-01-01', to: '2026-12-14' });
  assert.deepEqual(w('this_month'), { from: '2026-12-01', to: '2026-12-14' });
  assert.deepEqual(w('this_quarter'), { from: '2026-10-01', to: '2026-12-14' });
  assert.deepEqual(w('last_month'), { from: '2026-11-01', to: '2026-11-30' });
  // Named periods count from today, not from the last day with data: on 1 April the month before is March.
  assert.deepEqual(w('last_month', { last: '2026-03-31', today: '2026-04-01' }), { from: '2026-03-01', to: '2026-03-31' });
  // On 1 December, «this month» is December, empty while the data reach 30 November; the month before is November.
  const dec1 = { last: '2026-11-30', today: '2026-12-01' };
  assert.deepEqual(w('this_month', dec1), { from: '2026-12-01', to: '2026-11-30' });
  assert.deepEqual(w('last_month', dec1), { from: '2026-11-01', to: '2026-11-30' });
  assert.deepEqual(w('this_quarter', dec1), { from: '2026-10-01', to: '2026-11-30' });
  assert.deepEqual(w('ytd', { last: '2026-12-31', today: '2027-01-02' }), { from: '2027-01-01', to: '2026-12-31' });
  // Data up to a day before today: the month runs up to the last day there is.
  assert.deepEqual(w('this_month', { last: '2026-12-10', today: '2026-12-15' }), { from: '2026-12-01', to: '2026-12-10' });
});

test('today and yesterday are one whole day of the calendar, counted from the day the source was read', () => {
  assert.deepEqual(w('today'), { from: '2026-12-15', to: '2026-12-15' });
  assert.deepEqual(w('yesterday'), { from: '2026-12-14', to: '2026-12-14' });
  // A source that publishes late keeps the day asked, empty: never its last day under another name.
  assert.deepEqual(w('yesterday', { last: '2026-12-10', today: '2026-12-15' }), { from: '2026-12-14', to: '2026-12-14' });
  assert.deepEqual(w('yesterday', { last: '2027-01-01', today: '2027-01-01' }), { from: '2026-12-31', to: '2026-12-31' });
  assert.deepEqual(previousOf('today', ref, 'previous'), { from: '2026-12-14', to: '2026-12-14' });
  assert.deepEqual(previousOf('yesterday', ref, 'previous'), { from: '2026-12-13', to: '2026-12-13' });
  assert.deepEqual(previousOf('today', ref, 'year'), { from: '2025-12-15', to: '2025-12-15' });
  // The day after 28 February, a year before a leap year's 1 March.
  assert.deepEqual(previousOf('yesterday', { last: '2028-03-01', today: '2028-03-01' }, 'year'), { from: '2027-02-28', to: '2027-02-28' });
});

test('compared with a year before up to the same day, or with as many days just before', () => {
  assert.deepEqual(previousOf({ last: '30d' }, ref, 'previous'), { from: '2026-10-16', to: '2026-11-14' });
  assert.deepEqual(previousOf({ last: '30d' }, ref, 'year'), { from: '2025-11-15', to: '2025-12-14' });
  assert.deepEqual(previousOf('this_month', ref, 'previous'), { from: '2026-11-17', to: '2026-11-30' });
  // A year whose 29 February is not in the year before: up to the 28th.
  assert.deepEqual(previousOf(undefined, { last: '2028-02-29', today: '2028-03-01' }, 'year'), { from: '2027-01-01', to: '2027-02-28', axisTo: '2027-12-31' });
  // The year before a leap year keeps its 29th when its whole February is compared.
  assert.deepEqual(previousOf(undefined, { last: '2025-12-14', today: '2025-12-15', months: { from: 1, to: 2 } }, 'year'), { from: '2024-01-01', to: '2024-02-29', axisTo: '2024-02-29' });
  assert.deepEqual(shifted({ from: '2026-11-15', to: '2026-12-14' }, '-1m'), { from: '2026-10-15', to: '2026-11-14' });
});

test('a stretch\'s key as a chart\'s time axis reads it: a week by its ISO year, never twice', () => {
  assert.deepEqual(['2024-12-30', '2025-01-06', '2025-12-29'].map((d) => periodKey(d, 'week')), ['2025-W01', '2025-W02', '2026-W01']);
  assert.deepEqual([periodKey('2026-11-15', 'day'), periodKey('2026-11-01', 'month'), periodKey('2026-10-01', 'quarter'), periodKey('2026-01-01', 'year')], ['2026-11-15', '2026-11', '2026-Q4', '2026']);
  const year = bucketsOf({ from: '2025-01-01', to: '2025-12-31' }, 'week').map((d) => periodKey(d, 'week'));
  assert.equal(new Set(year).size, year.length);
  assert.deepEqual([year[0], year.at(-1)], ['2025-W01', '2026-W01']);
});

test('stretches of time: ISO weeks from Monday, quarters, years', () => {
  assert.deepEqual(bucketsOf({ from: '2026-11-15', to: '2026-12-14' }, 'week'), ['2026-11-09', '2026-11-16', '2026-11-23', '2026-11-30', '2026-12-07', '2026-12-14']);
  assert.deepEqual(bucketsOf({ from: '2025-11-15', to: '2026-12-14' }, 'quarter'), ['2025-10-01', '2026-01-01', '2026-04-01', '2026-07-01', '2026-10-01']);
  assert.deepEqual(bucketsOf({ from: '2025-11-15', to: '2026-12-14' }, 'year'), ['2025-01-01', '2026-01-01']);
  assert.equal(weekNumber('2026-11-12'), 46);
  assert.equal(weekNumber('2027-01-01'), 53);
  assert.equal(weekNumber('2026-01-01'), 1);
});

// The copy of a real panel: Analytics up to 14 December, Search Console (Los Angeles) up to the 13th, read on the 15th.
const page = webSearchPanel();
const sessions = { source: 'ga_dia', op: 'sum', column: 'sesiones' } as AnyMeasure;
const clicks = { source: 'gsc_dia', op: 'sum', column: 'clics' } as AnyMeasure;
const all = { choice: {}, from: 1, to: 12 };

test('the last 30 days up to yesterday: 30 days in date order; up to the latest, each source its own last day', () => {
  const q = new PanelQuery(page.recipe, page.data);
  const thirty = { ...all, period: { last: '30d', to: 'yesterday' } as PeriodSpec };
  const days = q.byDay(sessions, thirty);
  assert.equal(days.length, 30);
  assert.deepEqual([days[0]!.date, days.at(-1)!.date], ['2026-11-15', '2026-12-14']);
  assert.ok(days.every((d, i) => i === 0 || d.date > days[i - 1]!.date));
  // The sessions of the last 30 days, the same the source names «Últimos 30 días».
  assert.equal(q.value(sessions, thirty), 225_903 * 3);
  const latest = { ...all, period: { last: '30d' } as PeriodSpec };
  assert.deepEqual(q.windowOf(clicks, latest), { from: '2026-11-14', to: '2026-12-13' });
  assert.deepEqual(q.windowOf(sessions, latest), { from: '2026-11-15', to: '2026-12-14' });
  // A cross over the stretch both reach: up to the 13th.
  assert.deepEqual(q.windowOf({ op: 'ratio', a: clicks, b: sessions } as AnyMeasure, latest), { from: '2026-11-14', to: '2026-12-13' });
});

test('«today» is the day a source was read in its own zone: up to yesterday never takes a day half read', () => {
  const p = webSearchPanel();
  // Read at 06:30 UTC: 15 December in Madrid, still the 14th in Los Angeles.
  for (const s of Object.values(p.data.sources!)) s.origin.readAt = '2026-12-15T06:30:00Z';
  const q = new PanelQuery(p.recipe, p.data);
  assert.deepEqual([q.today('ga_dia'), q.today('gsc_dia')], ['2026-12-15', '2026-12-14']);
  assert.deepEqual(q.windowOf(clicks, { ...all, period: { last: '7d', to: 'yesterday' } }), { from: '2026-12-07', to: '2026-12-13' });
  assert.deepEqual(q.windowOf(sessions, { ...all, period: { last: '7d', to: 'yesterday' } }), { from: '2026-12-08', to: '2026-12-14' });
});

test('a panel over today or yesterday: each source its own day, and a day without data has no figure', () => {
  const q = new PanelQuery(page.recipe, page.data);
  const yesterday = { ...all, period: 'yesterday' as PeriodSpec };
  const today = { ...all, period: 'today' as PeriodSpec };
  const last = q.byDay(sessions, { ...all, period: { last: '30d' } }).at(-1)!;
  assert.equal(last.date, '2026-12-14');
  assert.deepEqual(q.byDay(sessions, yesterday), [last]);
  assert.equal(q.value(sessions, yesterday), last.value);
  // Search Console reaches the 13th: nothing yesterday, and nothing crossed with it.
  assert.equal(q.value(clicks, yesterday), null);
  assert.equal(q.value({ op: 'ratio', a: clicks, b: sessions } as AnyMeasure, yesterday), null);
  assert.equal(q.value(sessions, today), null);
  assert.equal(q.value(sessions, { ...today, compare: 'previous' }, 'previous'), last.value);
  // Read at 06:30 UTC, it is still the 14th in Los Angeles.
  const p = webSearchPanel();
  for (const s of Object.values(p.data.sources!)) s.origin.readAt = '2026-12-15T06:30:00Z';
  const zoned = new PanelQuery(p.recipe, p.data);
  assert.deepEqual(zoned.windowOf(sessions, today), { from: '2026-12-15', to: '2026-12-15' });
  assert.deepEqual(zoned.windowOf(clicks, today), { from: '2026-12-14', to: '2026-12-14' });
});

test('by week, quarter and year over a period; a figure is taken only over its days', () => {
  const q = new PanelQuery(page.recipe, page.data);
  const thirty = { ...all, period: { last: '30d' } as PeriodSpec };
  const weeks = q.timeline(sessions, 'week', thirty);
  assert.deepEqual(weeks.keys, ['2026-11-09', '2026-11-16', '2026-11-23', '2026-11-30', '2026-12-07', '2026-12-14']);
  assert.equal(weeks.values.reduce<number>((t, v) => t + (v ?? 0), 0), q.value(sessions, thirty));
  const quarter = q.timeline(sessions, 'quarter', { ...all, period: '1y' as never });
  assert.ok(quarter.keys.length >= 1);
  assert.deepEqual(q.timeline(sessions, 'year', { ...all, period: { last: '90d' } }).keys, ['2026-01-01']);
});

const timed: SourceData = {
  origin: { kind: 'file', file: 'x.csv', readAt: '2026-12-15T07:00:00Z' },
  columns: [{ name: 'cuando', type: 'date' }, { name: 'canal', type: 'text' }, { name: 'pedidos', type: 'number' }],
  rows: [
    ['2026-12-14T09:30', 'Web', 2], ['2026-12-14T09:50', 'Tienda', 1], ['2026-12-13T18:05', 'Web', 4], ['2026-12-01T18:59', 'Correo', 3],
    ['2026-11-20T10:00', 'Web', 5], ['2026-10-02T10:00', 'Tienda', 7], ['2026-10-01T10:00', 'Alfombra', 1],
  ],
};
const shop = { template: 'panel', title: 'Tienda', sources: [{ id: 'pedidos', kind: 'file', file: 'x.csv', date: 'cuando' }], tabs: [{ id: 'a', title: 'A', blocks: [] }] };
const shopData: PageData = { sources: { pedidos: timed } };

test('by hour, from dates with their time', () => {
  const q = new PanelQuery(shop, shopData);
  const hours = q.timeline({ op: 'sum', column: 'pedidos' }, 'hour', { ...all, period: 'this_month' });
  assert.equal(hours.values.length, 24);
  assert.deepEqual([hours.values[9], hours.values[18], hours.values[10]], [3, 7, null]);
});

test('a chart by a column in the order asked, cut with «Others»; by time, in date order', () => {
  const q = new PanelQuery(shop, shopData);
  const sum = { op: 'sum', column: 'pedidos' } as AnyMeasure;
  const chart = (over: Partial<ChartBlock>) => ({ type: 'chart', title: 'x', form: 'columns', by: 'column', column: 'canal', measure: sum, ...over }) as ChartBlock;
  const d = (over: Partial<ChartBlock>) => chartData(q, chart(over), sum, all, undefined, null);
  assert.deepEqual(d({}).keys, ['Web', 'Tienda', 'Correo', 'Alfombra']);
  assert.deepEqual(d({ sort: { by: 'label' } }).keys, ['Alfombra', 'Correo', 'Tienda', 'Web']);
  assert.deepEqual(d({ sort: { by: 'label', desc: true } }).keys, ['Web', 'Tienda', 'Correo', 'Alfombra']);
  // By their earliest day; as the source has them.
  assert.deepEqual(d({ sort: { by: 'date' } }).keys, ['Alfombra', 'Tienda', 'Web', 'Correo']);
  assert.deepEqual(d({ sort: { by: 'source' } }).keys, ['Web', 'Tienda', 'Correo', 'Alfombra']);
  const cut = d({ limit: 2, others: true });
  assert.deepEqual(cut.keys, ['Web', 'Tienda', OTHERS]);
  assert.deepEqual(cut.now, [11, 8, 4]);
  const days = chartData(q, chart({ by: 'week', period: { last: '30d' } }), sum, all, undefined, null);
  assert.deepEqual(days.keys, ['2026-11-09', '2026-11-16', '2026-11-23', '2026-11-30', '2026-12-07', '2026-12-14']);
  const byValue = chartData(q, chart({ by: 'week', period: { last: '30d' }, sort: { by: 'value' } }), sum, all, undefined, null);
  assert.deepEqual(byValue.keys.slice(0, 2), ['2026-11-16', '2026-12-07']);
});

const recipe = (over: Record<string, unknown>, blocks: unknown[] = []) => ({ ...shop, ...over, tabs: [{ id: 'a', title: 'A', blocks }] });
const codes = (r: unknown, data = shopData) => validateRecipe(r, data).map((x) => `${x.at} ${x.code}${x.vars?.field ? ` ${x.vars.field}=${x.vars.value}` : ''}`);

test('a period, a range filter, an order and «Others» written well have no warnings', () => {
  assert.deepEqual(codes(recipe({ period: { last: '30d', to: 'yesterday' }, filters: [{ type: 'range', options: ['today', 'yesterday', '7d', '30d', '90d', 'this_month', 'last_month', 'ytd', 'custom'], default: 'today' }] }, [
    { type: 'indicators', period: 'yesterday', items: [{ label: 'Pedidos', measure: { op: 'sum', column: 'pedidos' } }] },
    { type: 'chart', title: 'Por día', form: 'columns', by: 'day', measure: { op: 'sum', column: 'pedidos' } },
    { type: 'chart', title: 'Por semana', form: 'lines', by: 'week', period: { from: '2026-10-01', to: '2026-12-14' }, measure: { op: 'sum', column: 'pedidos' } },
    { type: 'chart', title: 'Por hora', form: 'columns', by: 'hour', measure: { op: 'count' } },
    { type: 'chart', title: 'Canales', form: 'columns', by: 'column', column: 'canal', sort: { by: 'label' }, limit: 3, others: true, measure: { op: 'count' } },
    { type: 'table', title: 'Canales', column: 'canal', period: 'last_month', measures: [{ label: 'Pedidos', measure: { op: 'count' } }] },
  ])), []);
});

test('a period written wrong says which field, what was written and what may be, in English and Spanish', () => {
  const got = codes(recipe({ period: 'semana' }, [
    { type: 'chart', title: 'A', form: 'lines', by: 'day', period: { last: '30 días' }, measure: { op: 'count' } },
    { type: 'chart', title: 'B', form: 'lines', by: 'day', period: { from: '2026-12-01', to: '2026-11-01' }, measure: { op: 'count' } },
    { type: 'chart', title: 'C', form: 'lines', by: 'day', period: { from: '2026-02-30', to: '2026-03-01' }, measure: { op: 'count' } },
    { type: 'chart', title: 'D', form: 'lines', by: 'day', period: { last: '7d', to: 'ayer' }, measure: { op: 'count' } },
    { type: 'chart', title: 'E', form: 'columns', by: 'column', column: 'canal', sort: { by: 'tamaño' }, measure: { op: 'count' } },
    { type: 'chart', title: 'F', form: 'lines', by: 'month', others: true, measure: { op: 'count' } },
    { type: 'chart', title: 'G', form: 'donut', by: 'week', measure: { op: 'count' } },
  ]));
  assert.deepEqual(got, [
    'period bad-value period=semana',
    'tabs[0].blocks[0].period.last bad-value last=30 días',
    'tabs[0].blocks[1].period period-order',
    'tabs[0].blocks[2].period.from bad-value from=2026-02-30',
    'tabs[0].blocks[3].period.to bad-value to=ayer',
    'tabs[0].blocks[4].sort.by bad-value by=tamaño',
    'tabs[0].blocks[5].others bad-value others=true',
    'tabs[0].blocks[6].by bad-value by=week',
  ]);
  const ws = validateRecipe(recipe({ period: 'semana' }), shopData);
  assert.match(warningText(ws[0]!), /`period` cannot be «semana»; it can be: today, yesterday, year, ytd, this_month, last_month, this_quarter, \{ last: "30d"/);
  // What a page says in Spanish carries no English of its own: the amounts are their examples.
  const last = validateRecipe(recipe({ period: { last: '30x' } }), shopData)[0]!;
  assert.equal(last.vars?.allowed, '7d, 30d, 90d, 12w, 6m, 1y');
});

test('one filter chooses the period; the months only in the year; by hour needs times', () => {
  assert.deepEqual(codes(recipe({ filters: [{ type: 'months' }, { type: 'range' }] })), ['filters[1] two-period-filters']);
  assert.deepEqual(codes(recipe({ period: { last: '30d' }, filters: [{ type: 'months' }] })), ['filters[0] months-with-period']);
  assert.deepEqual(codes(recipe({ filters: [{ type: 'range', options: ['7d', 'semana'], default: '90d' }] })), [
    'filters[0].options[1] bad-value options=semana', 'filters[0].default bad-value default=90d',
  ]);
  const dayOnly: SourceData = { ...timed, rows: timed.rows.map((r) => [String(r[0]).slice(0, 10), r[1]!, r[2]!]) };
  assert.deepEqual(codes(recipe({}, [{ type: 'chart', title: 'Por hora', form: 'columns', by: 'hour', measure: { op: 'count' } }]), { sources: { pedidos: dayOnly } }), ['tabs[0].blocks[0].by no-hours']);
});
