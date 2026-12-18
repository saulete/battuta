import assert from 'node:assert/strict';
import { test } from 'node:test';
import { PanelQuery, change, type AnyMeasure, type ChartBlock, type PeriodSpec } from '../src/shared/pages/templates/panel/index.ts';
import { chartData } from '../src/shared/pages/templates/panel/chart-data.ts';
import { compareOf } from '../src/shared/pages/templates/panel/compare.ts';
import { crossOf } from '../src/shared/pages/templates/panel/measure.ts';
import { addDays, addMonths, previousOf, shifted, windowOf } from '../src/shared/pages/templates/panel/period.ts';
import { validateRecipe } from '../src/shared/pages/validate.ts';
import { warningText } from '../src/shared/pages/warning-text.ts';
import { webSearchPanel } from './panel-gold-cases.ts';

/**
 * What a panel's figures are compared with: the same days a year before or the days just before, said
 * by the page, the block or the figure; the change of one measure over another in %; a measure over a
 * period of its own or moved back in time; and sources whose days are counted in different zones
 * crossed day by day, each by its own dates.
 */

const page = webSearchPanel();
const sessions = { source: 'ga_dia', op: 'sum', column: 'sesiones' } as const;
const clicks = { source: 'gsc_dia', op: 'sum', column: 'clics' } as const;
const all = { choice: {}, from: 1, to: 12 };
const thirty = { ...all, period: { last: '30d', to: 'yesterday' } as PeriodSpec };

test('the comparison is the figure\'s, else its block\'s, else the page\'s; true takes the page\'s kind', () => {
  // A figure compares by default with the year before, as always; a block's chart or table only when it says so.
  assert.deepEqual(compareOf(undefined, undefined, undefined, true), { kind: 'year', said: false });
  assert.equal(compareOf(undefined, undefined, undefined, false), null);
  assert.deepEqual(compareOf(true, undefined, undefined), { kind: 'year', said: false });
  assert.deepEqual(compareOf(undefined, 'previous', 'year', true), { kind: 'previous', said: true });
  assert.deepEqual(compareOf(true, undefined, 'previous'), { kind: 'previous', said: true });
  assert.deepEqual(compareOf(undefined, undefined, 'previous', true), { kind: 'previous', said: true });
  assert.equal(compareOf(false, 'previous', 'previous', true), null);
  // The page's false turns off the figures that do not say otherwise.
  assert.equal(compareOf(undefined, undefined, false, true), null);
  assert.deepEqual(compareOf('year', undefined, false, true), { kind: 'year', said: true });
});

test('the sessions of the last 30 days against the 30 before: +196.8 %', () => {
  const q = new PanelQuery(page.recipe, page.data);
  const now = q.value(sessions, thirty);
  const before = q.value(sessions, { ...thirty, compare: 'previous' }, 'previous');
  assert.deepEqual([now, before], [677_709, 228_333]);
  assert.equal(change(now, before)!.toFixed(4), '1.9681');
});

test('a change: (a − b) over b, signed; none over zero or without both', () => {
  assert.equal(crossOf('change', 150, 100), 0.5);
  assert.equal(crossOf('change', 50, 100), -0.5);
  assert.equal(crossOf('change', 5, -10), 1.5);
  assert.equal(crossOf('change', 5, 0), null);
  assert.equal(crossOf('change', null, 3), null);
  const q = new PanelQuery(page.recipe, page.data);
  const moved = { op: 'change', a: sessions, b: { ...sessions, shift: '-30d' } } as AnyMeasure;
  assert.equal(q.value(moved, thirty)!.toFixed(4), '1.9681');
});

test('a measure over a period of its own, or moved back; a cross of crosses', () => {
  const q = new PanelQuery(page.recipe, page.data);
  const week = { ...sessions, period: { last: '7d', to: 'yesterday' } } as AnyMeasure;
  assert.deepEqual(q.windowOf(week, thirty), { from: '2026-12-08', to: '2026-12-14' });
  assert.equal(q.value(week, thirty), q.value(sessions, { ...all, period: { last: '7d', to: 'yesterday' } }));
  const yearAgo = { ...sessions, shift: '-1y' } as AnyMeasure;
  assert.deepEqual(q.windowOf(yearAgo, thirty), { from: '2025-11-15', to: '2025-12-14' });
  assert.deepEqual(q.windowOf({ ...sessions, shift: '-1m' } as AnyMeasure, thirty), { from: '2026-10-15', to: '2026-11-14' });
  // Clicks per session against the same 30 days before: the cross moved as one.
  const ratio = { op: 'ratio', a: clicks, b: sessions } as const;
  const latest = { ...all, period: { last: '30d' } as PeriodSpec };
  const rise = { op: 'change', a: ratio, b: { ...ratio, shift: '-30d' } } as AnyMeasure;
  const want = change(q.value(ratio, latest), q.value(ratio, { ...latest, compare: 'previous' }, 'previous'));
  assert.ok(want !== null);
  assert.equal(q.value(rise, latest)!.toFixed(6), want.toFixed(6));
  // By day, each side its own days: the moved one 30 days before, day by day.
  const t = q.timeline({ op: 'difference', a: sessions, b: { ...sessions, shift: '-30d' } } as AnyMeasure, 'day', thirty);
  assert.equal(t.keys.length, 30);
  const before = q.byDay(sessions, { ...all, period: { from: '2026-10-16', to: '2026-11-14' } });
  assert.deepEqual(t.values, q.byDay(sessions, thirty).map((d, i) => d.value! - before[i]!.value!));
});

test('a chart by day compared with the days just before draws them day by day; true by day, as always, draws none', () => {
  const q = new PanelQuery(page.recipe, page.data);
  const chart = { type: 'chart', title: 'Sesiones', form: 'lines', by: 'day', measure: sessions, period: { last: '30d', to: 'yesterday' } } as ChartBlock;
  const d = chartData(q, chart, sessions, all, undefined, { kind: 'previous', said: true });
  assert.equal(d.before?.length, 30);
  assert.equal(d.before!.reduce<number>((t, v) => t + (v ?? 0), 0), 228_333);
  assert.equal(chartData(q, chart, sessions, all, undefined, { kind: 'year', said: false }).before, null);
  // By month, true compares with the year before, as always.
  const months = chartData(q, { ...chart, by: 'month', period: undefined }, sessions, all, undefined, { kind: 'year', said: false });
  assert.equal(months.before?.length, months.now.length);
});

test('by week, each week is compared with the same days before it: a week cut short with as many days', () => {
  const q = new PanelQuery(page.recipe, page.data);
  const chart = { type: 'chart', title: 'Sesiones', form: 'columns', by: 'week', measure: sessions, period: { last: '30d', to: 'yesterday' } } as ChartBlock;
  const d = chartData(q, chart, sessions, all, undefined, { kind: 'previous', said: true });
  // From 15 November (a Sunday) to 14 December (a Monday): six weeks, the first and the last of one day.
  assert.deepEqual(d.keys, ['2026-11-09', '2026-11-16', '2026-11-23', '2026-11-30', '2026-12-07', '2026-12-14']);
  const over = (from: string, to: string) => q.value(sessions, { ...all, period: { from, to } });
  assert.deepEqual(d.before, [
    over('2026-10-16', '2026-10-16'), over('2026-10-17', '2026-10-23'), over('2026-10-24', '2026-10-30'),
    over('2026-10-31', '2026-11-06'), over('2026-11-07', '2026-11-13'), over('2026-11-14', '2026-11-14'),
  ]);
  assert.equal(d.before!.reduce<number>((t, v) => t + (v ?? 0), 0), 228_333);
  assert.equal(d.sameDays, true);
  // Against the year before, the same days a year earlier.
  const y = chartData(q, { ...chart, by: 'month', period: { last: '30d', to: 'yesterday' } }, sessions, all, undefined, { kind: 'year', said: true });
  assert.deepEqual(y.keys, ['2026-11-01', '2026-12-01']);
  assert.equal(y.before?.length, 2);
  // Whole weeks have nothing cut: no note.
  const whole = chartData(q, { ...chart, period: { from: '2026-11-16', to: '2026-12-13' } }, sessions, all, undefined, { kind: 'previous', said: true });
  assert.equal(whole.sameDays, false);
});

test('two sources counted in different zones are crossed by day, each by its own dates, without a warning', () => {
  const r = page.recipe as { tabs: unknown[] };
  const recipe = { ...page.recipe, tabs: [{ id: 'x', title: 'X', blocks: [
    { type: 'chart', title: 'Clics por sesión', form: 'lines', by: 'day', measure: { op: 'ratio', a: clicks, b: sessions } },
  ] }, ...r.tabs] };
  assert.deepEqual(validateRecipe(recipe, page.data).map((w) => w.code), []);
  const q = new PanelQuery(recipe, page.data);
  const t = q.timeline({ op: 'ratio', a: clicks, b: sessions }, 'day', { ...all, period: { last: '7d' } });
  assert.equal(t.keys.at(-1), '2026-12-13');
  assert.ok(t.values.every((v) => v !== null));
});

const blocks = (list: unknown[], over: Record<string, unknown> = {}) => ({ ...page.recipe, ...over, tabs: [{ id: 'x', title: 'X', blocks: list }] });
const codes = (r: unknown) => validateRecipe(r, page.data).map((x) => `${x.at} ${x.code}${x.vars?.field ? ` ${x.vars.field}=${x.vars.value}` : ''}`);

test('a comparison, a change and a measure\'s own period written well have no warnings', () => {
  assert.deepEqual(codes(blocks([
    { type: 'indicators', compare: 'previous', items: [
      { label: 'Sesiones', measure: sessions, better: 'up' },
      { label: 'Clics', measure: clicks, compare: 'year' },
      { label: 'Subida', measure: { op: 'change', a: sessions, b: { ...sessions, shift: '-1y' } } },
      { label: 'Semana', measure: { ...sessions, period: { last: '7d' } }, compare: false },
    ] },
    { type: 'chart', title: 'Por día', form: 'lines', by: 'day', compare: 'previous', measure: sessions },
    { type: 'chart', title: 'Por mes', form: 'columns', by: 'month', compare: true, measure: sessions },
    { type: 'table', title: 'Canales', column: 'canal', compare: 'previous', measures: [{ label: 'Sesiones', measure: sessions }] },
  ], { compare: 'previous', period: { last: '30d', to: 'yesterday' } })), []);
});

test('a comparison, a change or a shift written wrong says the field, the value and what may be', () => {
  const got = codes(blocks([
    { type: 'indicators', compare: 'semana', items: [
      { label: 'A', measure: sessions, compare: 'antes' },
      { label: 'B', measure: { ...sessions, shift: '-30 días' } },
      { label: 'C', measure: { ...sessions, shift: '+1m' } },
      { label: 'D', measure: { ...sessions, period: 'semana' } },
      { label: 'E', measure: { op: 'change', a: sessions, b: { op: 'change', a: sessions, b: { op: 'ratio', a: clicks, b: sessions } } } },
    ] },
    { type: 'chart', title: 'X', form: 'lines', by: 'day', compare: 1, measure: sessions },
  ], { compare: 'mes' }));
  assert.deepEqual(got, [
    'compare bad-value compare=mes',
    'tabs[0].blocks[0].compare bad-value compare=semana',
    'tabs[0].blocks[0].items[0].compare bad-value compare=antes',
    'tabs[0].blocks[0].items[1].measure.shift bad-value shift=-30 días',
    'tabs[0].blocks[0].items[2].measure.shift bad-value shift=+1m',
    'tabs[0].blocks[0].items[3].measure.period bad-value period=semana',
    'tabs[0].blocks[0].items[4].measure.b.b bad-value b=a cross inside a cross inside a cross',
    'tabs[0].blocks[1].compare bad-value compare=1',
  ]);
  const ws = validateRecipe(blocks([], { compare: 'mes' }), page.data);
  assert.match(warningText(ws[0]!), /`compare` cannot be «mes»; it can be: year, previous, false/);
});

// Every day from 2024 to 20 March 2026, read that day: a figure a day that changes with the month and the weekday.
const daily = (() => {
  const rows: [string, number][] = [];
  for (let t = Date.UTC(2024, 0, 1); t <= Date.UTC(2026, 2, 20); t += 86_400_000) {
    const d = new Date(t);
    rows.push([d.toISOString().slice(0, 10), 10 * (d.getUTCMonth() + 1) + d.getUTCDay() + (d.getUTCFullYear() - 2024) * 100]);
  }
  return rows;
})();
const dailyPage = {
  recipe: { template: 'panel', title: 'Diario', time_zone: 'Europe/Madrid', sources: [{ id: 'd', kind: 'file', file: 'd.csv', date: 'dia' }], tabs: [{ id: 'a', title: 'A', blocks: [] }] },
  data: { sources: { d: { origin: { kind: 'file', file: 'd.csv', readAt: '2026-03-20T12:00:00Z' }, columns: [{ name: 'dia', type: 'date' }, { name: 'n', type: 'number' }], rows: daily } } },
} as never as { recipe: unknown; data: import('../src/shared/pages/types.ts').PageData };
const n = { op: 'sum', column: 'n' } as const;
const over = (q: PanelQuery, from: string, to: string) => q.value(n, { ...all, period: { from, to } });

test('a month moved back keeps its whole month: February to January, and February to a leap one', () => {
  const lastMonth = windowOf('last_month', { last: '2026-03-20', today: '2026-03-20' });
  assert.deepEqual(lastMonth, { from: '2026-02-01', to: '2026-02-28' });
  assert.deepEqual(shifted(lastMonth, '-1m'), { from: '2026-01-01', to: '2026-01-31' });
  assert.deepEqual(shifted({ from: '2029-02-01', to: '2029-02-28' }, '-1y'), { from: '2028-02-01', to: '2028-02-29' });
  assert.deepEqual(shifted({ from: '2028-02-01', to: '2028-02-29' }, '-1y'), { from: '2027-02-01', to: '2027-02-28' });
  // A day that is not a month's last moves as it is.
  assert.deepEqual(shifted({ from: '2026-03-10', to: '2026-03-20' }, '-1m'), { from: '2026-02-10', to: '2026-02-20' });
  assert.deepEqual(previousOf({ from: '2029-02-01', to: '2029-02-28' }, { last: '2029-02-28', today: '2029-03-01' }, 'year'), { from: '2028-02-01', to: '2028-02-29' });
  const q = new PanelQuery(dailyPage.recipe, dailyPage.data);
  const c = { ...all, period: 'last_month' as PeriodSpec };
  assert.equal(q.value({ ...n, shift: '-1m' } as AnyMeasure, c), over(q, '2026-01-01', '2026-01-31'));
  const rise = q.value({ op: 'change', a: n, b: { ...n, shift: '-1m' } } as AnyMeasure, c)!;
  assert.equal(rise.toFixed(6), change(over(q, '2026-02-01', '2026-02-28'), over(q, '2026-01-01', '2026-01-31'))!.toFixed(6));
});

test('a cross with a side moved back, by week, puts each week against the same days a year before', () => {
  const q = new PanelQuery(dailyPage.recipe, dailyPage.data);
  const c = { ...all, period: { last: '30d' } as PeriodSpec };
  const t = q.timeline({ op: 'change', a: n, b: { ...n, shift: '-1y' } } as AnyMeasure, 'week', c);
  const w = q.windowOf(n, c)!;
  assert.deepEqual(w, { from: '2026-02-19', to: '2026-03-20' });
  t.keys.forEach((k, i) => {
    const end = addDays(k, 6);
    const from = k < w.from ? w.from : k;
    const to = end > w.to ? w.to : end;
    const want = change(over(q, from, to), over(q, addMonths(from, -12), addMonths(to, -12)));
    assert.equal(t.values[i]?.toFixed(6), want?.toFixed(6), `the week of ${k}`);
  });
  // By day, each day against the same day a year before.
  const days = q.timeline({ op: 'difference', a: n, b: { ...n, shift: '-1y' } } as AnyMeasure, 'day', c);
  assert.equal(days.values[0], over(q, '2026-02-19', '2026-02-19')! - over(q, '2025-02-19', '2025-02-19')!);
});

test('the days before a year by months are the year before: each month against the same month', () => {
  const q = new PanelQuery(dailyPage.recipe, dailyPage.data);
  const chart = { type: 'chart', title: 'Por mes', form: 'columns', by: 'month', measure: n } as ChartBlock;
  const d = chartData(q, chart, n, all, undefined, { kind: 'previous', said: true });
  assert.deepEqual([d.now[0], d.before![0]], [over(q, '2026-01-01', '2026-01-31'), over(q, '2025-01-01', '2025-01-31')]);
  // March, still running, against March of the year before up to the same day.
  assert.equal(d.before![2], over(q, '2025-03-01', '2025-03-20'));
  assert.deepEqual(q.windowOf(n, { ...all, compare: 'previous' }, 'previous'), q.windowOf(n, { ...all, compare: 'year' }, 'previous'));
});

test('a measure moved back or of its own period, compared with a kind said, is moved once', () => {
  const q = new PanelQuery(dailyPage.recipe, dailyPage.data);
  const moved = { ...n, shift: '-1y' } as AnyMeasure;
  const chart = { type: 'chart', title: 'Hace un año', form: 'columns', by: 'week', period: { last: '30d' }, measure: moved } as ChartBlock;
  const d = chartData(q, chart, moved, all, undefined, { kind: 'previous', said: true });
  // Its days are a year back: 19 February to 20 March 2025, against the 30 days before them.
  assert.equal(d.keys[0], '2025-02-17');
  const back = (day: string) => addDays(day, -30);
  d.keys.forEach((k, i) => {
    const end = addDays(k, 6);
    const from = k < '2025-02-19' ? '2025-02-19' : k;
    const to = end > '2025-03-20' ? '2025-03-20' : end;
    assert.equal(d.before![i], over(q, back(from), back(to)), `the week of ${k}`);
  });
  const own = { ...n, period: { last: '7d' } } as AnyMeasure;
  const e = chartData(q, { ...chart, by: 'day', measure: own, period: undefined }, own, all, undefined, { kind: 'previous', said: true });
  assert.deepEqual([e.keys[0], e.keys.length], ['2026-03-14', 7]);
  assert.deepEqual(e.before, e.keys.map((k) => over(q, addDays(k, -7), addDays(k, -7))));
});
