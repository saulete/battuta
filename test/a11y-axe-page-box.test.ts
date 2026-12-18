import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { openA11y, RULES, skip, type A11yPage } from './a11y-axe-support.ts';
import { tempDir } from './helpers.ts';
import { singleFile, type PageLook } from '../src/shared/pages/single-file.ts';
import type { PageFile } from '../src/shared/pages/types.ts';
import { webSearchPanel } from './panel-gold-cases.ts';

/**
 * axe inside the box. The reader frames a page in a box of another origin, which axe over Battuta's
 * page never enters; so it runs over the box's own document (`/page-frame`) with a panel written in
 * it, as it is downloaded: every block, both tabs, light and dark, and on a phone (where a table and
 * the calendar slide sideways and must take the focus).
 */
let axe: A11yPage;
let cleanup: () => Promise<void> = async () => {};
let shell = '';
before(async () => {
  if (skip) return;
  axe = await openA11y();
  // The box's document, as Battuta serves it (read once: the checks then open files from the disk).
  shell = String(await axe.evaluate(`fetch('/page-frame').then((r) => r.text())`));
});
after(async () => { await axe?.close(); await cleanup(); });

const CLIENTS = ['Hotel Brisa', 'Clínica Sorolla', 'Café Nara', 'Estudio Lino', 'Bodega Alta', 'Farmacia Olmo', 'Librería Ámbar y Papelería del Puerto'];
const ZONES = ['Levante', 'Centro', 'Sur', 'Norte'];
function sheet(): NonNullable<PageFile['data']['sheet']> {
  const rows: (string | number)[][] = [];
  for (const year of [2025, 2026]) {
    for (let d = 0; d < 348; d += 3) {
      const day = new Date(Date.UTC(year, 0, 1 + d)).toISOString().slice(0, 10);
      rows.push([day, CLIENTS[d % CLIENTS.length]!, ZONES[d % ZONES.length]!, 100 + ((d * 37) % 400) + (year === 2026 ? 20 : 0)]);
    }
  }
  return {
    source: { file: 'ventas.xlsx', sheet: 'Pedidos', readAt: '2026-12-15T06:00:00Z', modified: '2026-12-15T06:00:00Z', size: 1, sha256: 'a'.repeat(64) },
    columns: [{ name: 'fecha', type: 'date' }, { name: 'cliente', type: 'text' }, { name: 'zona', type: 'text' }, { name: 'importe', type: 'number' }],
    rows,
  };
}
const sum = { op: 'sum', column: 'importe' };
const recipe = (tabs: unknown[]) => ({
  template: 'panel', title: 'Panel de ventas', subtitle: 'Los pedidos frente al año anterior.', source: { file: 'ventas.xlsx', sheet: 'Pedidos' }, date: 'fecha', time_zone: 'Europe/Madrid',
  filters: [{ type: 'choice', column: 'cliente', label: 'Cliente', all: 'Todos los clientes' }, { type: 'months' }], tabs,
});
const RESUMEN = { id: 'resumen', title: 'Resumen', blocks: [
  { type: 'indicators', items: [{ label: 'Ventas', measure: sum, format: 'money' }, { label: 'Pedidos', measure: { op: 'count' } }, { label: 'Clientes', measure: { op: 'distinct', column: 'cliente' }, compare: false, spark: false }] },
  { type: 'chart', title: 'Ventas por mes', form: 'columns', by: 'month', measure: sum, format: 'money', compare: true },
  { type: 'highlights', title: 'Lo más destacado', measure: sum, format: 'money', column: 'cliente', span: 'half' },
  { type: 'chart', title: 'Por zona', form: 'donut', by: 'column', column: 'zona', measure: sum, format: 'money', span: 'half' },
  { type: 'text', text: 'Datos de **prueba**, con un [enlace](https://example.com).' },
  { type: 'note', text: 'Diciembre sigue en curso.', tone: 'amber' },
] };
const VENTAS = { id: 'ventas', title: 'Ventas', blocks: [
  { type: 'chart', title: 'Cada día del año', form: 'calendar', by: 'day', measure: sum, format: 'money' },
  { type: 'table', title: 'Mejores clientes', column: 'cliente', measures: [{ label: 'Ventas', measure: sum, format: 'money', bar: true }], share: true, compare: true },
  { type: 'chart', title: 'Qué clientes crecen y cuáles caen', form: 'bars', by: 'column', column: 'cliente', measure: sum, compare: true, span: 'half' },
  { type: 'chart', title: 'Por día de la semana', form: 'lines', by: 'weekday', measure: sum, format: 'money', span: 'half' },
] };

async function boxWith(tabs: unknown[], look: PageLook): Promise<string> {
  const { dir, cleanup: c } = await tempDir('battuta-box-');
  const old = cleanup;
  cleanup = async () => { await old(); await c(); };
  const file = join(dir, 'panel.html');
  await writeFile(file, singleFile(shell, { battuta_page: 1, recipe: recipe(tabs) as PageFile['recipe'], data: { sheet: sheet() } }, look));
  return file;
}

/** A panel of three sources: the Resumen that crosses them (a funnel, a table of two sources, where the data comes from) and the ERP's tab (by age, a list of rows to search). */
function sourcesPage(first: 'resumen' | 'facturas'): PageFile {
  const at = (readAt: string) => ({ kind: 'file' as const, file: 'datos/x', readAt, modified: readAt, size: 1, sha256: 'a' });
  const ventas = sheet();
  const facturas = { origin: at('2026-12-15T04:00:00Z'), columns: [{ name: 'numero', type: 'text' as const }, { name: 'cliente', type: 'text' as const }, { name: 'emitida', type: 'date' as const }, { name: 'vence', type: 'date' as const }, { name: 'estado', type: 'text' as const }, { name: 'total', type: 'number' as const }],
    rows: CLIENTS.flatMap((c, i) => [[`F-${i}a`, c, '2026-08-28', '2026-09-27', 'Vencida', 1000 + i * 121], [`F-${i}b`, c, '2026-11-28', '2026-12-28', 'Pendiente', 500]]) };
  const web = { origin: at('2026-12-15T05:30:00Z'), columns: [{ name: 'fecha', type: 'date' as const }, { name: 'sesiones', type: 'number' as const }, { name: 'organicas', type: 'number' as const }],
    rows: Array.from({ length: 12 }, (_, m) => [`2026-${String(m + 1).padStart(2, '0')}-01`, 3000 + m * 100, 1200 + m * 50]) };
  const s = (source: string, column: string, more: Record<string, unknown> = {}) => ({ source, op: 'sum', column, ...more });
  const vencida = [{ column: 'estado', is: 'Vencida' }];
  const tabs = [
    { id: 'resumen', title: 'Resumen', blocks: [
      { type: 'indicators', items: [{ label: 'Ventas', measure: s('ventas', 'importe'), format: 'money' }, { label: 'Venta por sesión', measure: { op: 'ratio', a: s('ventas', 'importe'), b: s('web', 'sesiones') }, format: 'money' }] },
      { type: 'chart', title: 'Venta por sesión', form: 'lines', by: 'month', measure: { op: 'ratio', a: s('ventas', 'importe'), b: s('web', 'sesiones') }, format: 'money', span: 'half' },
      { type: 'funnel', title: 'De la web al pedido', span: 'half', steps: [{ label: 'Sesiones', measure: s('web', 'sesiones') }, { label: 'Orgánicas', measure: s('web', 'organicas') }, { label: 'Pedidos', measure: { source: 'ventas', op: 'count' } }] },
      { type: 'table', title: 'Quién paga tarde', column: 'cliente', measures: [{ label: 'Ventas', measure: s('ventas', 'importe'), format: 'money' }, { label: 'Vencido sin IVA', measure: s('facturas', 'total', { where: vencida, net: true }), format: 'money' }] },
      { type: 'chart', title: 'Facturado y pendiente', form: 'columns', by: 'month', format: 'money', series: [{ label: 'Facturado', measure: s('facturas', 'total') }, { label: 'Pendiente', measure: s('facturas', 'total', { where: [{ column: 'estado', is: 'Pendiente' }] }) }] },
      { type: 'origin' },
    ] },
    { id: 'facturas', title: 'Facturas · ERP', source: 'facturas', count: { op: 'count', where: vencida }, blocks: [
      { type: 'chart', title: 'Antigüedad de lo vencido', form: 'columns', by: 'age', column: 'vence', measure: { op: 'sum', column: 'total', where: vencida }, format: 'money', span: 'half' },
      { type: 'chart', title: 'Vencido por cliente', form: 'bars', by: 'column', column: 'cliente', measure: { op: 'sum', column: 'total', where: vencida }, format: 'money', span: 'half' },
      { type: 'rows', title: 'Facturas vencidas', where: vencida, search: true, sort: { age: 'vence', desc: true }, columns: [{ column: 'numero', label: 'Factura' }, { column: 'cliente', label: 'Cliente' }, { column: 'vence', label: 'Vencía', format: 'date' }, { column: 'total', label: 'Importe', format: 'money' }, { age: 'vence', label: 'Días de retraso' }] },
    ] },
  ];
  return {
    battuta_page: 2,
    recipe: {
      template: 'panel', title: 'Panel del negocio', time_zone: 'Europe/Madrid', filters: [{ type: 'choice', column: 'cliente', label: 'Cliente' }, { type: 'months' }],
      sources: [
        { id: 'ventas', kind: 'file', file: 'ventas.xlsx', date: 'fecha', label: 'Ventas', system: 'Excel', says: 'Lee los pedidos.', units: { importe: { unit: 'EUR', vat: 'excluded' } } },
        { id: 'web', kind: 'file', file: 'web.csv', date: 'fecha', label: 'Web', system: 'Analytics' },
        { id: 'facturas', kind: 'file', file: 'facturas.json', date: 'emitida', label: 'Facturas', system: 'ERP', units: { total: { unit: 'EUR', vat: 'included', vat_rate: 0.21 } } },
      ],
      tabs: first === 'resumen' ? tabs : [tabs[1], tabs[0]],
    } as PageFile['recipe'],
    data: { sources: { ventas: { origin: { kind: 'file', ...ventas.source }, columns: ventas.columns, rows: ventas.rows }, web, facturas } },
  };
}

async function boxOf(page: PageFile, look: PageLook): Promise<string> {
  const { dir, cleanup: c } = await tempDir('battuta-box-');
  const old = cleanup;
  cleanup = async () => { await old(); await c(); };
  const file = join(dir, 'panel.html');
  await writeFile(file, singleFile(shell, page, look));
  return file;
}

async function check(file: string, width: number, height: number, mobile: boolean, scheme: 'light' | 'dark'): Promise<string> {
  await axe.view(width, height, mobile, scheme);
  await axe.send('Page.navigate', { url: `file://${file}` });
  for (let i = 0; i < 100 && (await axe.evaluate(`!!document.querySelector('.pg-title') && !!document.querySelector('.ds-chart-svg')`)) !== true; i++) await new Promise((ok) => setTimeout(ok, 100));
  // Settled: a sliding box has measured itself (if it never does, axe says so below).
  for (let i = 0; i < 20 && (await axe.evaluate(`[...document.querySelectorAll('.ds-bar-table-scroll')].some((e) => e.scrollWidth > e.clientWidth + 1 && !e.hasAttribute('tabindex'))`)) === true; i++) await new Promise((ok) => setTimeout(ok, 100));
  await axe.evaluate(await readFile(createRequire(import.meta.url).resolve('axe-core/axe.min.js'), 'utf8'));
  const found = await axe.evaluate(`axe.run(document, { runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice'] }, resultTypes: ['violations'] })
    .then((r) => JSON.stringify(r.violations.map((v) => ({ id: v.id, targets: v.nodes.slice(0, 4).map((n) => n.target.join(' ') + ' — ' + (n.any[0]?.message || n.all[0]?.message || n.none[0]?.message || '').slice(0, 140)) }))))`);
  const violations = (JSON.parse(String(found)) as { id: string; targets: string[] }[]).filter((v) => RULES.has(v.id));
  return violations.map((v) => `${v.id}\n  ${v.targets.join('\n  ')}`).join('\n');
}

test('the box as served reaches nothing: no request, socket, storage or Battuta API in its engine', { skip }, () => {
  const script = /<script>([\s\S]*?)<\/script>/.exec(shell)?.[1] ?? '';
  assert.ok(script.length > 1000, 'the engine is in the box');
  for (const word of ['fetch(', 'XMLHttpRequest', 'WebSocket', 'EventSource', 'localStorage', 'sessionStorage', 'indexedDB', 'sendBeacon', '/api/']) assert.ok(!script.includes(word), word);
});

for (const [scheme, width, height, mobile] of [['light', 1280, 2400, false], ['dark', 1280, 2400, false], ['light', 390, 4200, true]] as const) {
  test(`axe inside the box: a panel's two tabs (${scheme}, ${mobile ? 'phone' : 'desktop'})`, { skip }, async () => {
    for (const tabs of [[RESUMEN, VENTAS], [VENTAS, RESUMEN]]) {
      const file = await boxWith(tabs, { skin: 'warm', theme: scheme, lang: 'es' });
      assert.equal(await check(file, width, height, mobile, scheme), '', `axe-core found violations in the «${(tabs[0] as { title: string }).title}» tab`);
    }
  });
}

test('axe inside the box: a panel of several sources, its Resumen and a source\'s tab (light, desktop and phone)', { skip }, async () => {
  for (const [width, height, mobile] of [[1280, 3200, false], [390, 5200, true]] as const) {
    for (const first of ['resumen', 'facturas'] as const) {
      const file = await boxOf(sourcesPage(first), { skin: 'warm', theme: 'light', lang: 'es' });
      assert.equal(await check(file, width, height, mobile, 'light'), '', `axe-core found violations in the «${first}» tab (${width} px)`);
    }
  }
});

/** A panel over its period: the person's filter open on two days of their own, charts by day, week and hour, a column in alphabetical order with «Otros». */
function periodPage(): PageFile {
  const p = webSearchPanel();
  const sessions = { source: 'ga_dia', op: 'sum', column: 'sesiones' };
  const tab = { id: 'periodo', title: 'Periodo', blocks: [
    { type: 'indicators', items: [{ label: 'Sesiones', measure: sessions, format: 'number' }, { label: 'Clics', measure: { source: 'gsc_dia', op: 'sum', column: 'clics' }, format: 'number' }] },
    { type: 'chart', title: 'Sesiones por día', form: 'columns', by: 'day', measure: sessions, span: 'half' },
    { type: 'chart', title: 'Sesiones por semana', form: 'lines', by: 'week', measure: sessions, span: 'half' },
    { type: 'chart', title: 'Por canal', form: 'columns', by: 'column', column: 'canal', sort: { by: 'label' }, limit: 3, others: true, measure: sessions },
  ] };
  p.recipe = { ...p.recipe, filters: [{ type: 'range', options: ['7d', '30d', '90d', 'custom'], default: 'custom' }], tabs: [tab, ...p.recipe.tabs] };
  return p;
}

/** The same copy compared with the 30 days before: figures with their arrows, a chart by day with the days before, a table with «Antes» and «Variación %», a cross of two zones. */
function comparePage(): PageFile {
  const p = webSearchPanel();
  const sessions = { source: 'ga_dia', op: 'sum', column: 'sesiones' };
  const clicks = { source: 'gsc_dia', op: 'sum', column: 'clics' };
  const tab = { id: 'comparado', title: 'Comparado', blocks: [
    { type: 'indicators', items: [
      { label: 'Sesiones', measure: sessions, format: 'number' },
      { label: 'Posición', measure: { source: 'gsc_dia', op: 'mean', column: 'posicion', weight: 'impresiones' }, format: 'decimal', better: 'down' },
      { label: 'Subida', measure: { op: 'change', a: sessions, b: { ...sessions, shift: '-30d' } } },
    ] },
    { type: 'chart', title: 'Sesiones por día', form: 'lines', by: 'day', compare: 'previous', measure: sessions, span: 'half' },
    { type: 'chart', title: 'Sesiones por semana', form: 'columns', by: 'week', compare: 'previous', measure: sessions, span: 'half' },
    { type: 'chart', title: 'Clics por sesión', form: 'lines', by: 'day', measure: { op: 'ratio', a: clicks, b: sessions }, format: 'decimal' },
    { type: 'table', title: 'Canales', column: 'canal', compare: 'previous', measures: [{ label: 'Sesiones', measure: sessions, format: 'number' }] },
  ] };
  p.recipe = { ...p.recipe, period: { last: '30d', to: 'yesterday' }, compare: 'previous', tabs: [tab, ...p.recipe.tabs] };
  return p;
}

/** The same copy with several series: two axes compared, channels side by side, a split piled with «Otros», a position with 1 on top, piled bars. */
function seriesPage(): PageFile {
  const p = webSearchPanel();
  const sessions = { source: 'ga_dia', op: 'sum', column: 'sesiones' };
  const views = { source: 'ga_dia', op: 'sum', column: 'vistas' };
  const clicks = { source: 'gsc_dia', op: 'sum', column: 'clics' };
  const tab = { id: 'series', title: 'Series', blocks: [
    { type: 'chart', title: 'Sesiones y clics', form: 'lines', by: 'day', compare: 'previous', series: [{ label: 'Sesiones', measure: sessions }, { label: 'Clics', measure: clicks, axis: 'right' }] },
    { type: 'chart', title: 'Canales', form: 'columns', by: 'column', column: 'canal', sort: { by: 'label' }, series: [{ label: 'Sesiones', measure: sessions }, { label: 'Vistas', measure: views }], span: 'half' },
    { type: 'chart', title: 'Por canal', form: 'area', stacked: true, by: 'week', measure: sessions, split: { column: 'canal', limit: 3, others: true }, span: 'half' },
    { type: 'chart', title: 'Posición media por día', form: 'columns', by: 'day', inverted: true, measure: { source: 'gsc_dia', op: 'mean', column: 'posicion', weight: 'impresiones' }, format: 'decimal', span: 'half' },
    { type: 'chart', title: 'Dispositivos', form: 'bars', by: 'column', column: 'dispositivo', stacked: true, measure: sessions, split: { column: 'canal', limit: 2, others: true }, span: 'half' },
  ] };
  p.recipe = { ...p.recipe, period: { last: '30d' }, tabs: [tab, ...p.recipe.tabs] };
  return p;
}

test('axe inside the box: a panel of several series (light, desktop and phone)', { skip }, async () => {
  for (const [width, height, mobile] of [[1280, 3200, false], [390, 5200, true]] as const) {
    const file = await boxOf(seriesPage(), { skin: 'warm', theme: 'light', lang: 'es' });
    assert.equal(await check(file, width, height, mobile, 'light'), '', `axe-core found violations in a panel of series (${width} px)`);
  }
});

test('axe inside the box: a panel compared with the days before (light, desktop and phone)', { skip }, async () => {
  for (const [width, height, mobile] of [[1280, 3200, false], [390, 5200, true]] as const) {
    const file = await boxOf(comparePage(), { skin: 'warm', theme: 'light', lang: 'es' });
    assert.equal(await check(file, width, height, mobile, 'light'), '', `axe-core found violations in a panel compared (${width} px)`);
  }
});

test('axe inside the box: a panel over its period, its filter of two days of the person\'s own (light, desktop and phone)', { skip }, async () => {
  for (const [width, height, mobile] of [[1280, 3200, false], [390, 5200, true]] as const) {
    const file = await boxOf(periodPage(), { skin: 'warm', theme: 'light', lang: 'es' });
    assert.equal(await check(file, width, height, mobile, 'light'), '', `axe-core found violations in a panel over its period (${width} px)`);
  }
});
