import assert from 'node:assert/strict';
import { test } from 'node:test';
import { PanelQuery, type AnyMeasure, type Measure } from '../src/shared/pages/templates/panel/index.ts';
import { validateRecipe } from '../src/shared/pages/validate.ts';
import type { PageData, SourceData } from '../src/shared/pages/types.ts';

const origin = (readAt = '2026-12-15T07:00:00Z') => ({ kind: 'file' as const, file: 'x', readAt });
const ventas: SourceData = {
  origin: origin(),
  columns: [{ name: 'fecha', type: 'date' }, { name: 'cliente', type: 'text' }, { name: 'importe', type: 'number' }],
  rows: [
    ['2025-01-10', 'Café Nara', 100], ['2025-12-20', 'Café Nara', 500],
    ['2026-01-10', 'Café Nara', 200], ['2026-01-20', 'Hotel Brisa', 100], ['2026-02-10', 'Hotel Brisa', 300], ['2026-12-14', 'Café Nara', 50],
  ],
};
// The web stops a month earlier than the sales: a cross never divides a whole month by a part of one.
const web: SourceData = {
  origin: origin('2026-12-15T06:30:00Z'),
  columns: [{ name: 'fecha', type: 'date' }, { name: 'canal', type: 'text' }, { name: 'sesiones', type: 'number' }, { name: 'posicion', type: 'number' }, { name: 'impresiones', type: 'number' }],
  rows: [['2026-01-01', 'Directo', 100, 2, 10], ['2026-01-02', 'Búsqueda', 200, 8, 30], ['2026-02-01', 'Directo', 400, 4, 60], ['2026-11-30', 'Directo', 10, 1, 1]],
};
const facturas: SourceData = {
  origin: origin('2026-12-15T05:00:00Z'),
  columns: [{ name: 'emitida', type: 'date' }, { name: 'vence', type: 'date' }, { name: 'cliente', type: 'text' }, { name: 'estado', type: 'text' }, { name: 'total', type: 'number' }],
  rows: [
    ['2026-01-28', '2026-02-27', 'Café Nara', 'Cobrada', 363], ['2026-01-28', '2026-02-27', 'Hotel Brisa', 'Vencida', 121],
    ['2026-10-28', '2026-11-27', 'Hotel Brisa', 'Vencida', 242], ['2026-12-14', '2027-01-13', 'Café Nara', 'Pendiente', 60.5],
  ],
};
const data: PageData = { sources: { ventas, web, facturas } };
const SOURCES = [
  { id: 'ventas', kind: 'file', file: 'v.xlsx', date: 'fecha', units: { importe: { unit: 'EUR', vat: 'excluded' } } },
  { id: 'web', kind: 'file', file: 'w.csv', date: 'fecha' },
  { id: 'facturas', kind: 'file', file: 'f.json', date: 'emitida', units: { total: { unit: 'EUR', vat: 'included', vat_rate: 0.21 } } },
];
const recipe = (blocks: unknown[], over: Record<string, unknown> = {}) => ({
  template: 'panel', title: 'Negocio', time_zone: 'Europe/Madrid', sources: SOURCES,
  filters: [{ type: 'choice', column: 'cliente', label: 'Cliente' }, { type: 'months' }],
  tabs: [{ id: 'resumen', title: 'Resumen', blocks }], ...over,
});
const all = { choice: {}, from: 1, to: 12 };
const sum = (source: string, column: string, more: Record<string, unknown> = {}) => ({ source, op: 'sum', column, ...more }) as Measure;
/** A measure or a cross as a recipe writes it. */
const M = (m: unknown) => m as AnyMeasure;

test('a cross divides month by month, only up to the last day both sources reach', () => {
  const q = new PanelQuery(recipe([]), data);
  const ratio = M({ op: 'ratio', a: sum('ventas', 'importe'), b: sum('web', 'sesiones') });
  const months = q.byMonth(ratio, all);
  assert.equal(months[0], 300 / 300);
  assert.equal(months[1], 300 / 400);
  // December: sales up to the 14th, the web only to 30 November: no month is divided by part of one.
  assert.equal(months[11], null);
  // The whole: the sales up to 30 November (600) over every session (710).
  assert.equal(q.value(ratio, all), 600 / 710);
  assert.equal(q.value(M({ op: 'per100', a: { source: 'ventas', op: 'count' }, b: sum('web', 'sesiones') }), all), (3 / 710) * 100);
});

test('VAT is taken off when asked, at the rate the source declares', () => {
  const q = new PanelQuery(recipe([]), data);
  const vencido = sum('facturas', 'total', { where: [{ column: 'estado', is: 'Vencida' }], net: true });
  assert.equal(q.value(vencido, all), 300);
  const rows = q.byColumn(M({ op: 'ratio', a: vencido, b: sum('ventas', 'importe') }), 'cliente', all);
  // Hotel Brisa: 300 overdue without VAT over 400 sold.
  assert.deepEqual(rows.find((r) => r.key === 'Hotel Brisa')?.value, 300 / 400);
  // Café Nara has invoices but none overdue: 0, not «no data»; a client with no invoices at all has none.
  assert.equal(q.valueAt(vencido, 'cliente', 'Café Nara', all), 0);
  assert.equal(q.valueAt(vencido, 'cliente', 'Estudio Lino', all), null);
  // Grouped by client, only who has something overdue.
  assert.deepEqual(q.byColumn(vencido, 'cliente', all).map((g) => g.key), ['Hotel Brisa']);
});

test('a filter applies to the sources that have its column; a cross it would bend on one side only says so instead of a number', () => {
  const q = new PanelQuery(recipe([]), data);
  const brisa = { ...all, choice: { cliente: 'Hotel Brisa' } };
  assert.equal(q.value(sum('ventas', 'importe'), brisa), 400);
  // The web has no column «cliente»: the filter leaves it whole.
  assert.equal(q.value(sum('web', 'sesiones'), brisa), 710);
  const ratio = { op: 'ratio' as const, a: sum('ventas', 'importe'), b: sum('web', 'sesiones') };
  assert.deepEqual(q.oneSided(ratio, brisa), ['cliente']);
  assert.equal(q.value(ratio, brisa), null);
  assert.deepEqual(q.ignoredFilters('web', brisa), ['cliente']);
});

test('a mean weighted by another column: the position Search Console reports', () => {
  const q = new PanelQuery(recipe([]), data);
  assert.equal(q.value(M({ source: 'web', op: 'mean', column: 'posicion', weight: 'impresiones' }), all), (2 * 10 + 8 * 30 + 4 * 60 + 1 * 1) / 101);
});

test('days overdue are counted up to the day the source was read, in the page\'s zone', () => {
  const q = new PanelQuery(recipe([]), data);
  const ages = q.byAge(M({ source: 'facturas', op: 'sum', column: 'total', where: [{ column: 'estado', is: 'Vencida' }] }) as Measure, 'vence', [30, 60, 90], all);
  // Read on 15 December: 27 Feb is 291 days late, 27 Nov is 18 days late.
  assert.deepEqual(ages, [242, null, null, 121]);
});

test('a good recipe of three sources and their crosses has no warnings', () => {
  const w = validateRecipe(recipe([
    { type: 'indicators', items: [
      { label: 'Ventas', measure: sum('ventas', 'importe'), format: 'money' },
      { label: 'Venta por sesión', measure: { op: 'ratio', a: sum('ventas', 'importe'), b: sum('web', 'sesiones') }, format: 'money', note: 'ventas entre sesiones' },
    ] },
    { type: 'chart', title: 'Venta por sesión', form: 'lines', by: 'month', measure: { op: 'ratio', a: sum('ventas', 'importe'), b: sum('web', 'sesiones') }, format: 'money' },
    { type: 'table', title: 'Quién paga tarde', column: 'cliente', measures: [
      { label: 'Ventas', measure: sum('ventas', 'importe'), format: 'money' },
      { label: 'Vencido sin IVA', measure: sum('facturas', 'total', { where: [{ column: 'estado', is: 'Vencida' }], net: true }), format: 'money' },
    ] },
    { type: 'funnel', title: 'De la web al pedido', steps: [{ label: 'Sesiones', measure: sum('web', 'sesiones') }, { label: 'Pedidos', measure: { source: 'ventas', op: 'count' } }] },
  ], { tabs: [
    { id: 'resumen', title: 'Resumen', blocks: [] },
    { id: 'facturas', title: 'Facturas · ERP', source: 'facturas', count: { op: 'count', where: [{ column: 'estado', is: 'Vencida' }] }, blocks: [
      { type: 'chart', title: 'Antigüedad', form: 'columns', by: 'age', column: 'vence', measure: { op: 'sum', column: 'total', where: [{ column: 'estado', is: 'Vencida' }] }, format: 'money' },
      { type: 'rows', title: 'Vencidas', where: [{ column: 'estado', is: 'Vencida' }], columns: [{ column: 'cliente', label: 'Cliente' }, { column: 'vence', label: 'Vencía', format: 'date' }, { age: 'vence', label: 'Días de retraso' }], sort: { age: 'vence', desc: true }, search: true },
      { type: 'origin' },
    ] },
  ] }), data);
  assert.deepEqual(w, []);
});

test('amounts with and without VAT are never mixed, and a money figure needs its unit', () => {
  const w = validateRecipe(recipe([
    { type: 'table', title: 'Vencido / ventas', column: 'cliente', measures: [
      { label: 'Ventas', measure: sum('ventas', 'importe'), format: 'money' },
      { label: 'Vencido / ventas', measure: { op: 'ratio', a: sum('facturas', 'total'), b: sum('ventas', 'importe') }, format: 'percent' },
    ] },
    { type: 'indicators', items: [{ label: 'Diferencia', measure: { op: 'difference', a: sum('facturas', 'total'), b: sum('web', 'sesiones') } }] },
    { type: 'chart', title: 'Sesiones en euros', form: 'columns', by: 'month', measure: sum('web', 'sesiones'), format: 'money' },
    { type: 'indicators', items: [{ label: 'Neto', measure: sum('ventas', 'importe', { net: true }), format: 'money' }] },
  ]), data);
  const got = w.map((x) => `${x.at} ${x.code}`);
  for (const want of [
    'tabs[0].blocks[0].measures[1].measure vat-mismatch',
    'tabs[0].blocks[1].items[0].measure unit-mismatch',
    'tabs[0].blocks[2].measure.column unit-missing',
    'tabs[0].blocks[3].items[0].measure.net net-without-rate',
  ]) assert.ok(got.includes(want), `${want} in:\n${got.join('\n')}`);
});

test('a figure may say what share it is of another, never of amounts with VAT against amounts without', () => {
  const overdue = sum('facturas', 'total', { where: [{ column: 'estado', is: 'Vencida' }] });
  const ok = validateRecipe(recipe([{ type: 'indicators', items: [{ label: 'Vencido', measure: overdue, format: 'money', of: { label: 'lo facturado', measure: sum('facturas', 'total') } }] }]), data);
  assert.deepEqual(ok, []);
  const w = validateRecipe(recipe([{ type: 'indicators', items: [
    { label: 'Vencido', measure: overdue, format: 'money', of: { label: 'lo vendido', measure: sum('ventas', 'importe') } },
    { label: 'Vencido', measure: overdue, format: 'money', of: { label: 'las sesiones', measure: sum('web', 'sesiones') } },
    { label: 'Vencido', measure: overdue, format: 'money', of: { measure: sum('facturas', 'total') } },
  ] }]), data);
  assert.deepEqual(w.map((x) => `${x.at} ${x.code}`), [
    'tabs[0].blocks[0].items[0].of vat-mismatch',
    'tabs[0].blocks[0].items[1].of unit-mismatch',
    'tabs[0].blocks[0].items[2].of.label missing-field',
  ]);
});

test('a measure of several sources must name its source; a source it names must exist and have a date to go by month', () => {
  const w = validateRecipe(recipe([
    { type: 'indicators', items: [{ label: 'Sin fuente', measure: { op: 'sum', column: 'importe' } }, { label: 'Otra', measure: sum('erp', 'total') }] },
  ], { sources: [...SOURCES.slice(0, 2), { id: 'facturas', kind: 'file', file: 'f.json', units: { total: { unit: 'EUR', vat: 'included', vat_rate: 0.21 } } }],
    tabs: [{ id: 'resumen', title: 'Resumen', blocks: [
      { type: 'indicators', items: [{ label: 'Sin fuente', measure: { op: 'sum', column: 'importe' } }, { label: 'Otra', measure: sum('erp', 'total') }] },
      { type: 'chart', title: 'Facturas por mes', form: 'columns', by: 'month', measure: sum('facturas', 'total') },
    ] }] }), data);
  const got = w.map((x) => `${x.at} ${x.code}`);
  for (const want of ['tabs[0].blocks[0].items[0].measure no-source', 'tabs[0].blocks[0].items[1].measure.source unknown-source', 'tabs[0].blocks[1].measure no-date']) {
    assert.ok(got.includes(want), `${want} in:\n${got.join('\n')}`);
  }
});

test('a cross of two zones is drawn by day as by month, each source by its own dates', () => {
  const zoned = SOURCES.map((s) => (s.id === 'web' ? { ...s, time_zone: 'America/Los_Angeles' } : s));
  const ratio = { op: 'ratio', a: sum('ventas', 'importe'), b: sum('web', 'sesiones') };
  const w = validateRecipe(recipe([
    { type: 'chart', title: 'Por día', form: 'lines', by: 'day', measure: ratio },
    { type: 'chart', title: 'Por mes', form: 'lines', by: 'month', measure: ratio },
  ], { sources: zoned }), data);
  assert.deepEqual(w.map((x) => [x.at, x.code]), []);
});

test('a funnel whose step grows is said, with the step', () => {
  const w = validateRecipe(recipe([{ type: 'funnel', title: 'De Google al pedido', steps: [
    { label: 'Pedidos', measure: { source: 'ventas', op: 'count' } },
    { label: 'Sesiones', measure: sum('web', 'sesiones') },
  ] }]), data);
  assert.deepEqual(w.map((x) => [x.at, x.code, x.vars?.step]), [['tabs[0].blocks[0].steps[1]', 'funnel-grows', 'Sesiones']]);
});

test('several measures in one chart over time; never with a measure, nor of more than four', () => {
  const good = validateRecipe(recipe([{ type: 'chart', title: 'Facturado y cobrado', form: 'columns', by: 'month', format: 'money', series: [
    { label: 'Facturado', measure: sum('facturas', 'total') },
    { label: 'Cobrado', measure: sum('facturas', 'total', { where: [{ column: 'estado', is: 'Cobrada' }] }) },
  ] }]), data);
  assert.deepEqual(good, []);
  const bad = validateRecipe(recipe([{ type: 'chart', title: 'Mal', form: 'donut', by: 'column', column: 'cliente', measure: sum('ventas', 'importe'), series: [{ label: 'Una', measure: sum('ventas', 'importe') }] }]), data);
  assert.deepEqual(bad.map((x) => [x.at, x.code]), [['tabs[0].blocks[0].series', 'bad-value']]);
});
