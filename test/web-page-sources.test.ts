import './web-dom.ts';
import { describe, it, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { settle, text } from './web-dom.ts';
import type { PageFile, SourceData } from '../src/shared/pages/types.ts';

const { PageApp } = await import('../web/src/page-engine/PageApp.tsx');
const { pagesT } = await import('../web/src/page-engine/i18n.ts');
const { validatePage } = await import('../src/shared/pages/validate.ts');
const { render, h: hp } = await import('preact');
const { act } = await import('preact/test-utils');
type VNode = import('preact').VNode;
const h = hp as unknown as (type: unknown, props: unknown, ...children: unknown[]) => VNode;

const file = (name: string, readAt: string, modified = readAt) => ({ kind: 'file' as const, file: `datos/${name}`, readAt, modified, size: 1, sha256: 'a' });
const ventas: SourceData = {
  origin: { ...file('ventas.xlsx', '2026-12-15T06:00:00Z'), sheet: 'Pedidos' },
  columns: [{ name: 'fecha', type: 'date' }, { name: 'cliente', type: 'text' }, { name: 'importe', type: 'number' }],
  rows: [['2025-01-10', 'Café Nara', 100], ['2026-01-10', 'Café Nara', 200], ['2026-01-20', 'Hotel Brisa', 100], ['2026-02-10', 'Hotel Brisa', 300], ['2026-12-14', 'Café Nara', 50]],
};
const web: SourceData = {
  origin: file('analytics.csv', '2026-12-15T05:30:00Z'),
  columns: [{ name: 'fecha', type: 'date' }, { name: 'sesiones', type: 'number' }, { name: 'organicas', type: 'number' }],
  rows: [['2026-01-01', 300, 120], ['2026-02-01', 400, 150], ['2026-12-01', 100, 40]],
};
const facturas: SourceData = {
  origin: file('facturas.json', '2026-12-15T04:00:00Z'),
  columns: [{ name: 'numero', type: 'text' }, { name: 'emitida', type: 'date' }, { name: 'vence', type: 'date' }, { name: 'cliente', type: 'text' }, { name: 'estado', type: 'text' }, { name: 'total', type: 'number' }],
  rows: [
    ['F-1', '2026-01-28', '2026-02-27', 'Hotel Brisa', 'Vencida', 121], ['F-2', '2026-10-28', '2026-11-27', 'Hotel Brisa', 'Vencida', 242],
    ['F-3', '2026-11-28', '2026-12-28', 'Café Nara', 'Pendiente', 60.5], ['F-4', '2026-09-28', '2026-10-28', 'Café Nara', 'Vencida', 363],
  ],
};
const sum = (source: string, column: string, more: Record<string, unknown> = {}) => ({ source, op: 'sum', column, ...more });
const vencida = [{ column: 'estado', is: 'Vencida' }];
const SOURCES = [
  { id: 'ventas', kind: 'file', file: 'datos/ventas.xlsx', date: 'fecha', label: 'Ventas', system: 'Excel', says: 'Lee la hoja de pedidos.', units: { importe: { unit: 'EUR', vat: 'excluded' } } },
  { id: 'web', kind: 'file', file: 'datos/analytics.csv', date: 'fecha', label: 'Web', system: 'Analytics', says: 'Sesiones por mes.' },
  { id: 'facturas', kind: 'file', file: 'datos/facturas.json', date: 'emitida', label: 'Facturas', system: 'ERP', units: { total: { unit: 'EUR', vat: 'included', vat_rate: 0.21 } } },
];
const TABS = [
  { id: 'resumen', title: 'Resumen', blocks: [
    { type: 'indicators', items: [
      { label: 'Ventas', measure: sum('ventas', 'importe'), format: 'money' },
      { label: 'Venta por sesión', measure: { op: 'ratio', a: sum('ventas', 'importe'), b: sum('web', 'sesiones') }, format: 'money', note: 'ventas entre sesiones' },
    ] },
    { type: 'funnel', title: 'De la web al pedido', steps: [{ label: 'Sesiones', measure: sum('web', 'sesiones') }, { label: 'Orgánicas', measure: sum('web', 'organicas') }, { label: 'Pedidos', measure: { source: 'ventas', op: 'count' } }] },
    { type: 'table', title: 'Quién paga tarde', column: 'cliente', measures: [
      { label: 'Ventas', measure: sum('ventas', 'importe'), format: 'money' },
      { label: 'Vencido / ventas', measure: { op: 'ratio', a: sum('facturas', 'total', { where: vencida, net: true }), b: sum('ventas', 'importe') }, format: 'percent' },
    ] },
    { type: 'origin' },
  ] },
  { id: 'web', title: 'Web · Analytics', source: 'web', blocks: [{ type: 'chart', title: 'Sesiones al mes', form: 'columns', by: 'month', measure: { op: 'sum', column: 'sesiones' } }] },
  { id: 'cobro', title: 'Cobro', source: 'facturas', blocks: [{ type: 'chart', title: 'Facturado y cobrado', form: 'columns', by: 'month', format: 'money', series: [
    { label: 'Facturado', measure: { op: 'sum', column: 'total' } }, { label: 'Pendiente', measure: { op: 'sum', column: 'total', where: [{ column: 'estado', is: 'Pendiente' }] } },
  ] }] },
  { id: 'facturas', title: 'Facturas · ERP', source: 'facturas', count: { op: 'count', where: vencida }, blocks: [
    { type: 'chart', title: 'Antigüedad de lo vencido', form: 'columns', by: 'age', column: 'vence', measure: { op: 'sum', column: 'total', where: vencida }, format: 'money' },
    { type: 'rows', title: 'Facturas vencidas', where: vencida, search: true, sort: { age: 'vence', desc: true }, columns: [
      { column: 'numero', label: 'Factura' }, { column: 'cliente', label: 'Cliente' }, { column: 'vence', label: 'Vencía', format: 'date' }, { column: 'total', label: 'Importe', format: 'money' }, { age: 'vence', label: 'Días de retraso' },
    ] },
  ] },
];
const page = (over: Record<string, unknown> = {}): PageFile => ({
  battuta_page: 2,
  recipe: { template: 'panel', title: 'Panel del negocio', time_zone: 'Europe/Madrid', sources: SOURCES, filters: [{ type: 'choice', column: 'cliente', label: 'Cliente' }, { type: 'months' }], tabs: TABS, ...over } as PageFile['recipe'],
  data: { sources: { ventas, web, facturas } },
});

let root: HTMLElement;
beforeEach(() => { document.body.innerHTML = ''; root = document.createElement('div'); document.body.append(root); });
const draw = async (p: PageFile, problems: Record<string, { error: string }> = {}) => {
  const { page: ok, warnings } = validatePage(p);
  assert.deepEqual(warnings, []);
  await act(() => { render(h(PageApp, { page: ok, warnings, tr: pagesT('es'), lang: 'es', problems }), root); });
  await settle();
};
const open = async (id: string) => {
  await act(() => { (root.querySelector(`[role="tab"][id$="-${id}"]`) as HTMLElement).click(); });
  await settle();
};
const select = async (label: string, value: string) => {
  const el = Array.from(root.querySelectorAll('label')).find((l) => text(l) === label)!;
  const s = document.getElementById(el.getAttribute('for')!) as HTMLSelectElement;
  s.value = value;
  await act(() => { s.dispatchEvent(new Event('change', { bubbles: true })); });
};

describe('a panel of several sources', () => {
  it('says in its header where each source comes from and when, in the page\'s zone', async () => {
    await draw(page());
    assert.deepEqual(Array.from(root.querySelectorAll('.pg-origins li')).map((li) => text(li)), [
      'Ventas · Excel · ventas.xlsx, hoja «Pedidos» · 15 dic. 2026, 07:00',
      'Web · Analytics · analytics.csv · 15 dic. 2026, 06:30',
      'Facturas · ERP · facturas.json · 15 dic. 2026, 05:00',
    ]);
  });

  it('crosses its sources in the Resumen, and a filter that only one side has gives no number', async () => {
    await draw(page());
    const value = (i: number) => text(root.querySelectorAll('.ds-indicator-value')[i]!);
    // Sales up to 1 December (the web's last day): 600 € over 800 sessions.
    assert.equal(value(1), '0,75 €');
    await select('Cliente', 'Hotel Brisa');
    assert.equal(value(0), '400 €');
    assert.equal(value(1), '—');
    assert.match(text(root.querySelectorAll('.ds-indicator')[1]!.querySelector('.ds-indicator-note')), /«Cliente» no vale para las dos fuentes/);
  });

  it('draws a funnel that narrows, with the share of each step, and as figures when a step grows', async () => {
    await draw(page());
    const steps = Array.from(root.querySelectorAll('.ds-funnel-step'));
    assert.equal(steps.length, 3);
    assert.match(text(steps[1]!), /38,8 % del paso anterior/);
    // Only one client: 2 orders, but the sessions stay whole; still narrowing. Two steps that grow are figures.
    const grows = TABS.map((t) => (t.id === 'resumen' ? { ...t, blocks: [{ type: 'funnel', title: 'Al revés', steps: [{ label: 'Pedidos', measure: { source: 'ventas', op: 'count' } }, { label: 'Sesiones', measure: sum('web', 'sesiones') }] }] } : t));
    const { page: ok } = validatePage(page({ tabs: grows }));
    await act(() => { render(h(PageApp, { page: ok, warnings: [], tr: pagesT('es'), lang: 'es' }), root); });
    await settle();
    assert.equal(root.querySelectorAll('.ds-funnel').length, 0);
    assert.match(text(root.querySelector('.ds-chart-note')), /no encajan como embudo/);
  });

  it('says what share of the invoiced the overdue is, and draws the month line of a cross', async () => {
    const items = [
      { label: 'Venta por sesión', measure: { op: 'ratio', a: sum('ventas', 'importe'), b: sum('web', 'sesiones') }, format: 'money' },
      { label: 'Vencido sin cobrar', measure: sum('facturas', 'total', { where: vencida }), format: 'money', compare: false, of: { label: 'lo facturado', measure: sum('facturas', 'total') } },
    ];
    await draw(page({ tabs: [{ id: 'resumen', title: 'Resumen', blocks: [{ type: 'indicators', items }] }] }));
    const [cross, overdue] = Array.from(root.querySelectorAll('.ds-indicator'));
    assert.ok(cross!.querySelector('svg'), 'the cross has its little line');
    // 726 overdue of 786,5 invoiced.
    assert.match(text(overdue!.querySelector('.ds-indicator-note')), /^92,3\s%\sde lo facturado$/);
  });

  it('a source read with no rows says it brings no data for the period, in grey, never as a failure', async () => {
    await draw({ ...page(), data: { sources: { ventas, web: { ...web, rows: [] }, facturas } } });
    await open('web');
    assert.equal(text(root.querySelector('.pg-tab [role="status"]')), 'Web · Analytics no trae datos para este periodo.');
    assert.equal(root.querySelector('.pg-tab .ds-banner'), null);
  });

  it('keeps VAT off the overdue before dividing it by the sales', async () => {
    await draw(page());
    const rows = Array.from(root.querySelectorAll('.ds-bar-table tbody tr')).map((tr) => Array.from(tr.children).map((c) => text(c)));
    // Hotel Brisa: (121 + 242) / 1,21 = 300 overdue without VAT, over 400 sold.
    assert.deepEqual(rows.find((r) => r[0] === 'Hotel Brisa'), ['Hotel Brisa', '400 €', '75,0 %']);
  });

  it('opens each tab with what it reads, and says a filter it does not have leaves it whole', async () => {
    await draw(page());
    await select('Cliente', 'Café Nara');
    await open('web');
    assert.equal(text(root.querySelector('.pg-tab-origin')), 'Web · Analytics · analytics.csv · 15 dic. 2026, 06:30');
    assert.match(text(root.querySelector('.pg-tab [role="status"]')), /«Cliente» no vale para Web · Analytics/);
  });

  it('counts the overdue beside the tab\'s name, groups them by how late they are and lists them, searchable', async () => {
    await draw(page());
    assert.match(text(root.querySelector('[role="tab"][id$="-facturas"]')), /3/);
    await open('facturas');
    const table = root.querySelector('.ds-chart-frame .ds-chart-legend') ? null : root.querySelectorAll('.ds-chart-frame')[0]!;
    assert.ok(table);
    const listed = () => Array.from(root.querySelectorAll('.ds-bar-table tbody tr')).map((tr) => Array.from(tr.children).map((c) => text(c)));
    // Read on 15 December: F-1 is 291 days late, F-4 48, F-2 18.
    assert.deepEqual(listed().map((r) => [r[0], r[4]]), [['F-1', '291'], ['F-4', '48'], ['F-2', '18']]);
    assert.equal(listed()[0]![2], '27 feb. 2026');
    const search = root.querySelector('input[type="search"]') as HTMLInputElement;
    search.value = 'cafe';
    await act(() => { search.dispatchEvent(new Event('input', { bubbles: true })); });
    assert.deepEqual(listed().map((r) => r[0]), ['F-4']);
    assert.equal(text(root.querySelector('.pg-rows-tools [role="status"]')), '1 fila');
  });

  it('a source that could not be brought up to date says so in its tab, shows its last picture, and the others go on', async () => {
    await draw(page(), { facturas: { error: 'missing' } });
    assert.match(text(root.querySelector('.pg-origin--stale')), /Facturas · ERP .* · sin poner al día/);
    assert.match(text(root.querySelector('.pg-tab [role="status"]')), /Algunas fuentes no se pudieron poner al día.*Facturas · ERP/);
    await open('facturas');
    assert.match(text(root.querySelector('.pg-tab [role="status"]')), /No se pudo poner al día Facturas · ERP: el fichero ya no está\. Se enseñan sus datos de 15 dic\. 2026, 05:00\./);
    assert.ok(root.querySelector('.ds-bar-table'), 'its last rows are still drawn');
    await open('web');
    assert.equal(root.querySelector('.pg-tab [role="status"]'), null);
  });

  it('draws several measures in one chart, each with its colour and its legend', async () => {
    await draw(page());
    await open('cobro');
    assert.deepEqual(Array.from(root.querySelectorAll('.ds-chart-legend li')).map((li) => text(li)), ['Facturado', 'Pendiente']);
  });

  it('says where the data comes from, each source with its sentence', async () => {
    await draw(page());
    const items = Array.from(root.querySelectorAll('.pg-origin-item')).map((li) => text(li));
    assert.match(items[0]!, /^Ventas · ExcelLee la hoja de pedidos\.ventas\.xlsx, hoja «Pedidos» · 15 dic\. 2026, 07:00$/);
    assert.equal(items.length, 3);
  });
});
