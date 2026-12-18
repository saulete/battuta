import { readFileSync } from 'node:fs';
import type { PageFile, SourceData } from '../src/shared/pages/types.ts';

/**
 * The panels the golden test keeps as they are drawn today: the recipes of the panel's own tests
 * (one sheet, several sources, crosses, ages, series) and a copy of a real panel of web analytics and
 * searches (its texts and figures changed, its shape and proportions kept). A recipe without the
 * fields of periods, comparisons and series must compute and draw exactly the same after them.
 */

type Recipe = PageFile['recipe'];
const sheetOrigin = { file: 'datos/ventas.xlsx', sheet: 'Pedidos', readAt: '2026-12-15T06:00:00Z', modified: '2026-12-15T06:00:00Z', size: 1, sha256: 'a'.repeat(64) };

/** The sheet of the box's own tests: one row every three days of two years. */
function longSheet(): NonNullable<PageFile['data']['sheet']> {
  const clients = ['Hotel Brisa', 'Clínica Sorolla', 'Café Nara', 'Estudio Lino', 'Bodega Alta', 'Farmacia Olmo', 'Librería Ámbar y Papelería del Puerto'];
  const zones = ['Levante', 'Centro', 'Sur', 'Norte'];
  const rows: (string | number)[][] = [];
  for (const year of [2025, 2026]) {
    for (let d = 0; d < 348; d += 3) {
      const day = new Date(Date.UTC(year, 0, 1 + d)).toISOString().slice(0, 10);
      rows.push([day, clients[d % clients.length]!, zones[d % zones.length]!, 100 + ((d * 37) % 400) + (year === 2026 ? 20 : 0)]);
    }
  }
  return { source: sheetOrigin, columns: [{ name: 'fecha', type: 'date' }, { name: 'cliente', type: 'text' }, { name: 'zona', type: 'text' }, { name: 'importe', type: 'number' }], rows };
}

const sum = { op: 'sum', column: 'importe' };
const sheetRecipe = (tabs: unknown[]): Recipe => ({
  template: 'panel', title: 'Panel de ventas', subtitle: 'Las ventas del año', source: { file: 'datos/ventas.xlsx', sheet: 'Pedidos' }, date: 'fecha', time_zone: 'Europe/Madrid',
  filters: [{ type: 'choice', column: 'cliente', label: 'Cliente', all: 'Todos los clientes' }, { type: 'months' }], tabs,
} as Recipe);

const SHEET_TABS = [
  { id: 'resumen', title: 'Resumen', blocks: [
    { type: 'indicators', items: [{ label: 'Ventas', measure: sum, format: 'money' }, { label: 'Pedidos', measure: { op: 'count' } }, { label: 'Clientes', measure: { op: 'distinct', column: 'cliente' }, compare: false, spark: false }] },
    { type: 'chart', title: 'Ventas por mes', form: 'columns', by: 'month', measure: sum, format: 'money', compare: true },
    { type: 'highlights', title: 'Lo más destacado', measure: sum, format: 'money', column: 'cliente', span: 'half' },
    { type: 'chart', title: 'Por zona', form: 'donut', by: 'column', column: 'zona', measure: sum, format: 'money', span: 'half' },
    { type: 'text', text: 'Datos de **prueba**, con un [enlace](https://example.com).' },
    { type: 'note', text: 'Diciembre sigue en curso.', tone: 'amber' },
  ] },
  { id: 'ventas', title: 'Ventas', blocks: [
    { type: 'chart', title: 'Cada día del año', form: 'calendar', by: 'day', measure: sum, format: 'money' },
    { type: 'table', title: 'Mejores clientes', column: 'cliente', measures: [{ label: 'Ventas', measure: sum, format: 'money', bar: true }], share: true, compare: true, limit: 5 },
    { type: 'chart', title: 'Qué clientes crecen y cuáles caen', form: 'bars', by: 'column', column: 'cliente', measure: sum, compare: true, span: 'half' },
    { type: 'chart', title: 'Por día de la semana', form: 'lines', by: 'weekday', measure: sum, format: 'money', span: 'half' },
    { type: 'chart', title: 'Ventas cada día', form: 'lines', by: 'day', measure: sum, format: 'money' },
    { type: 'chart', title: 'Clientes', form: 'columns', by: 'column', column: 'cliente', measure: { op: 'count' }, limit: 4 },
    { type: 'chart', title: 'Por zona en barras', form: 'bars', by: 'column', column: 'zona', measure: sum, format: 'money' },
    { type: 'funnel', title: 'Pedidos y clientes', steps: [{ label: 'Pedidos', measure: { op: 'count' } }, { label: 'Clientes', measure: { op: 'distinct', column: 'cliente' } }] },
    { type: 'rows', title: 'Pedidos grandes', where: [{ column: 'zona', is: 'Sur' }], columns: [{ column: 'fecha', label: 'Fecha', format: 'date' }, { column: 'cliente', label: 'Cliente' }, { column: 'importe', label: 'Importe', format: 'money' }], sort: { column: 'importe', desc: true }, search: true, show: 5 },
  ] },
];

/** Several sources: crosses by month, a funnel, a table of two sources, ages, rows and series. */
function sourcesPanel(): PageFile {
  const at = (file: string, readAt: string) => ({ kind: 'file' as const, file: `datos/${file}`, readAt, modified: readAt, size: 1, sha256: 'a' });
  const ventas: SourceData = {
    origin: { ...at('ventas.xlsx', '2026-12-15T06:00:00Z'), sheet: 'Pedidos' },
    columns: [{ name: 'fecha', type: 'date' }, { name: 'cliente', type: 'text' }, { name: 'importe', type: 'number' }],
    rows: [
      ['2025-01-10', 'Café Nara', 100], ['2025-12-20', 'Café Nara', 500], ['2026-01-10', 'Café Nara', 200], ['2026-01-20', 'Hotel Brisa', 100],
      ['2026-02-10', 'Hotel Brisa', 300], ['2026-06-02', 'Estudio Lino', 90], ['2026-11-28', 'Hotel Brisa', 75], ['2026-12-14', 'Café Nara', 50],
    ],
  };
  const web: SourceData = {
    origin: at('analytics.csv', '2026-12-15T05:30:00Z'),
    columns: [{ name: 'fecha', type: 'date' }, { name: 'canal', type: 'text' }, { name: 'sesiones', type: 'number' }, { name: 'organicas', type: 'number' }, { name: 'posicion', type: 'number' }, { name: 'impresiones', type: 'number' }],
    rows: [
      ['2025-11-03', 'Directo', 250, 90, 3, 20], ['2026-01-01', 'Directo', 300, 120, 2, 10], ['2026-01-02', 'Búsqueda', 200, 80, 8, 30],
      ['2026-02-01', 'Directo', 400, 150, 4, 60], ['2026-06-15', 'Búsqueda', 120, 70, 6, 15], ['2026-11-30', 'Directo', 100, 40, 1, 1],
    ],
  };
  const facturas: SourceData = {
    origin: at('facturas.json', '2026-12-15T04:00:00Z'),
    columns: [{ name: 'numero', type: 'text' }, { name: 'emitida', type: 'date' }, { name: 'vence', type: 'date' }, { name: 'cliente', type: 'text' }, { name: 'estado', type: 'text' }, { name: 'total', type: 'number' }],
    rows: [
      ['F-1', '2026-01-28', '2026-02-27', 'Hotel Brisa', 'Vencida', 121], ['F-2', '2026-10-28', '2026-11-27', 'Hotel Brisa', 'Vencida', 242],
      ['F-3', '2026-11-28', '2026-12-28', 'Café Nara', 'Pendiente', 60.5], ['F-4', '2026-09-28', '2026-10-28', 'Café Nara', 'Vencida', 363], ['F-5', '2026-01-28', '2026-02-27', 'Café Nara', 'Cobrada', 363],
    ],
  };
  const s = (source: string, column: string, more: Record<string, unknown> = {}) => ({ source, op: 'sum', column, ...more });
  const vencida = [{ column: 'estado', is: 'Vencida' }];
  const ratio = { op: 'ratio', a: s('ventas', 'importe'), b: s('web', 'sesiones') };
  const tabs = [
    { id: 'resumen', title: 'Resumen', blocks: [
      { type: 'indicators', items: [
        { label: 'Ventas', measure: s('ventas', 'importe'), format: 'money' },
        { label: 'Venta por sesión', measure: ratio, format: 'money', note: 'ventas entre sesiones' },
        { label: 'Pedidos por 100 sesiones', measure: { op: 'per100', a: { source: 'ventas', op: 'count' }, b: s('web', 'sesiones') }, format: 'decimal' },
        { label: 'Vencido', measure: s('facturas', 'total', { where: vencida }), format: 'money', of: { label: 'lo facturado', measure: s('facturas', 'total') } },
      ] },
      { type: 'chart', title: 'Venta por sesión', form: 'lines', by: 'month', measure: ratio, format: 'money', span: 'half' },
      { type: 'chart', title: 'Venta por sesión, día a día de la semana', form: 'lines', by: 'weekday', measure: ratio, format: 'money', span: 'half' },
      { type: 'funnel', title: 'De la web al pedido', span: 'half', steps: [{ label: 'Sesiones', measure: s('web', 'sesiones') }, { label: 'Orgánicas', measure: s('web', 'organicas') }, { label: 'Pedidos', measure: { source: 'ventas', op: 'count' } }] },
      { type: 'table', title: 'Quién paga tarde', column: 'cliente', measures: [
        { label: 'Ventas', measure: s('ventas', 'importe'), format: 'money' },
        { label: 'Vencido sin IVA', measure: s('facturas', 'total', { where: vencida, net: true }), format: 'money' },
        { label: 'Vencido / ventas', measure: { op: 'ratio', a: s('facturas', 'total', { where: vencida, net: true }), b: s('ventas', 'importe') }, format: 'percent' },
      ] },
      { type: 'chart', title: 'Facturado y pendiente', form: 'columns', by: 'month', format: 'money', series: [{ label: 'Facturado', measure: s('facturas', 'total') }, { label: 'Pendiente', measure: s('facturas', 'total', { where: [{ column: 'estado', is: 'Pendiente' }] }) }] },
      { type: 'chart', title: 'Sesiones y orgánicas cada día', form: 'lines', by: 'day', series: [{ label: 'Sesiones', measure: s('web', 'sesiones') }, { label: 'Orgánicas', measure: s('web', 'organicas') }] },
      { type: 'origin' },
    ] },
    { id: 'web', title: 'Web · Analytics', source: 'web', blocks: [
      { type: 'chart', title: 'Sesiones al mes', form: 'columns', by: 'month', measure: { op: 'sum', column: 'sesiones' }, compare: true },
      { type: 'chart', title: 'Posición', form: 'lines', by: 'month', measure: { op: 'mean', column: 'posicion', weight: 'impresiones' }, format: 'decimal', inverted: true },
      { type: 'chart', title: 'Por canal', form: 'donut', by: 'column', column: 'canal', measure: { op: 'sum', column: 'sesiones' } },
      { type: 'highlights', measure: { op: 'sum', column: 'sesiones' }, column: 'canal' },
    ] },
    { id: 'facturas', title: 'Facturas · ERP', source: 'facturas', count: { op: 'count', where: vencida }, blocks: [
      { type: 'chart', title: 'Antigüedad de lo vencido', form: 'columns', by: 'age', column: 'vence', measure: { op: 'sum', column: 'total', where: vencida }, format: 'money', span: 'half' },
      { type: 'chart', title: 'Antigüedad en dos tramos', form: 'columns', by: 'age', column: 'vence', buckets: [60, 180], measure: { op: 'count', where: vencida }, span: 'half' },
      { type: 'chart', title: 'Vencido por cliente', form: 'bars', by: 'column', column: 'cliente', measure: { op: 'sum', column: 'total', where: vencida }, format: 'money', span: 'half' },
      { type: 'chart', title: 'Cada día', form: 'calendar', by: 'day', measure: { op: 'sum', column: 'total' }, format: 'money', span: 'half' },
      { type: 'rows', title: 'Facturas vencidas', where: vencida, search: true, sort: { age: 'vence', desc: true }, columns: [{ column: 'numero', label: 'Factura' }, { column: 'cliente', label: 'Cliente' }, { column: 'vence', label: 'Vencía', format: 'date' }, { column: 'total', label: 'Importe', format: 'money' }, { age: 'vence', label: 'Días de retraso' }] },
    ] },
  ];
  return {
    battuta_page: 2,
    recipe: {
      template: 'panel', title: 'Panel del negocio', time_zone: 'Europe/Madrid', filters: [{ type: 'choice', column: 'cliente', label: 'Cliente' }, { type: 'months' }],
      sources: [
        { id: 'ventas', kind: 'file', file: 'datos/ventas.xlsx', date: 'fecha', label: 'Ventas', system: 'Excel', says: 'Lee los pedidos.', units: { importe: { unit: 'EUR', vat: 'excluded' } } },
        { id: 'web', kind: 'file', file: 'datos/analytics.csv', date: 'fecha', label: 'Web', system: 'Analytics', time_zone: 'America/Los_Angeles' },
        { id: 'facturas', kind: 'file', file: 'datos/facturas.json', date: 'emitida', label: 'Facturas', system: 'ERP', units: { total: { unit: 'EUR', vat: 'included', vat_rate: 0.21 } } },
      ],
      tabs,
    } as Recipe,
    data: { sources: { ventas, web, facturas } },
  };
}

/** A copy of a real panel of a site's visits (Analytics) and searches (Search Console), its texts and figures changed. */
export const webSearchPanel = (): PageFile => JSON.parse(readFileSync(new URL('./fixtures/pages/web-search-panel.page.json', import.meta.url), 'utf8')) as PageFile;

export interface GoldCase { name: string; page: () => PageFile }

export const GOLD_CASES: GoldCase[] = [
  { name: 'one sheet', page: () => ({ battuta_page: 1, recipe: sheetRecipe(SHEET_TABS), data: { sheet: longSheet() } }) },
  { name: 'several sources', page: sourcesPanel },
  { name: 'web and searches', page: webSearchPanel },
];
