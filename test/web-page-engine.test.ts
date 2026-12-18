import './web-dom.ts';
import { describe, it, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { settle, text, button } from './web-dom.ts';
import type { PageFile } from '../src/shared/pages/types.ts';

const { PageApp } = await import('../web/src/page-engine/PageApp.tsx');
const { pagesT } = await import('../web/src/page-engine/i18n.ts');
const { validatePage } = await import('../src/shared/pages/validate.ts');
const { render, h: hp } = await import('preact');
const { act } = await import('preact/test-utils');
type VNode = import('preact').VNode;
const h = hp as unknown as (type: unknown, props: unknown, ...children: unknown[]) => VNode;

const rows: (string | number)[][] = [
  ['2025-02-10', 'Café Nara', 'Levante', 100], ['2025-06-10', 'Hotel Brisa', 'Sur', 300], ['2025-12-01', 'Café Nara', 'Levante', 50],
  ['2026-02-11', 'Café Nara', 'Levante', 150], ['2026-06-12', 'Hotel Brisa', 'Sur', 240], ['2026-12-14', 'Café Nara', 'Levante', 80],
];
const page = (tabs: unknown[], over: Record<string, unknown> = {}): PageFile => ({
  battuta_page: 1,
  recipe: { template: 'panel', title: 'Panel de ventas', subtitle: 'Las ventas del año', source: { file: 'datos/ventas.xlsx' }, date: 'fecha', time_zone: 'Europe/Madrid',
    filters: [{ type: 'choice', column: 'cliente', label: 'Cliente', all: 'Todos los clientes' }, { type: 'months' }], tabs, ...over } as PageFile['recipe'],
  data: { sheet: {
    source: { file: 'datos/ventas.xlsx', sheet: 'Pedidos', readAt: '2026-12-15T06:00:00Z', modified: '2026-12-15T06:00:00Z', size: 1, sha256: 'a'.repeat(64) },
    columns: [{ name: 'fecha', type: 'date' }, { name: 'cliente', type: 'text' }, { name: 'zona', type: 'text' }, { name: 'importe', type: 'number' }],
    rows,
  } },
});
const sum = { op: 'sum', column: 'importe' };
const RESUMEN = { id: 'resumen', title: 'Resumen', blocks: [
  { type: 'indicators', items: [{ label: 'Ventas', measure: sum, format: 'money' }, { label: 'Pedidos', measure: { op: 'count' } }] },
  { type: 'highlights', measure: sum, format: 'money', column: 'cliente', span: 'half' },
] };
const VENTAS = { id: 'ventas', title: 'Ventas · Excel', blocks: [
  { type: 'chart', title: 'Ventas por mes', form: 'columns', by: 'month', measure: sum, format: 'money', compare: true },
  { type: 'table', title: 'Mejores clientes', column: 'cliente', measures: [{ label: 'Ventas', measure: sum, format: 'money', bar: true }], share: true },
  { type: 'chart', title: 'Por zona', form: 'donut', by: 'column', column: 'zona', measure: sum },
] };

let root: HTMLElement;
beforeEach(() => { document.body.innerHTML = ''; root = document.createElement('div'); document.body.append(root); });
const draw = async (p: PageFile, lang = 'es') => {
  const { page: ok, warnings } = validatePage(p);
  await act(() => { render(h(PageApp, { page: ok, warnings, tr: pagesT(lang), lang }), root); });
  await settle();
};
const select = async (label: string, value: string) => {
  const el = Array.from(root.querySelectorAll('label')).find((l) => text(l) === label)!;
  const s = document.getElementById(el.getAttribute('for')!) as HTMLSelectElement;
  s.value = value;
  await act(() => { s.dispatchEvent(new Event('change', { bubbles: true })); });
};

describe('the box in the reader', () => {
  it('is never of Battuta\'s origin: its sandbox has no allow-same-origin', async () => {
    const { PAGE_BOX_SANDBOX } = await import('../web/src/components/PageView.tsx');
    assert.ok(PAGE_BOX_SANDBOX.split(' ').includes('allow-scripts'));
    assert.ok(!PAGE_BOX_SANDBOX.includes('allow-same-origin'));
  });
});

describe('a panel in its box', () => {
  it('says where its data comes from and when, in the page\'s time zone', async () => {
    await draw(page([RESUMEN]));
    assert.equal(text(root.querySelector('h1')), 'Panel de ventas');
    // 06:00 UTC is 07:00 in Madrid, whatever the zone of the machine that draws it.
    assert.equal(text(root.querySelector('.pg-origin')), 'Datos de ventas.xlsx, hoja «Pedidos» · 15 dic. 2026, 07:00');
  });

  it('draws its figures against the year before up to the same day, and its highlights as computed facts', async () => {
    await draw(page([RESUMEN]));
    const figures = Array.from(root.querySelectorAll('.ds-indicator'));
    assert.equal(text(figures[0]!.querySelector('.ds-indicator-value')), '470 €');
    // 2025 up to 14 December: 100 + 300 + 50 = 450.
    assert.match(text(figures[0]!.querySelector('.ds-indicator-note')), /\+4,4 % frente al mismo periodo de 2025/);
    const facts = figures.slice(2).map((f) => [text(f.querySelector('.ds-indicator-label')), text(f.querySelector('.ds-indicator-value'))]);
    // Beside a chart, two by two; the names at heading size, not as big numbers.
    assert.ok(root.querySelector('.ds-indicators.ds-span-half .ds-indicator-value--name'));
    assert.deepEqual(facts, [['Mejor mes', 'junio'], ['Primero por cliente', 'Hotel Brisa'], ['Mayor subida', 'Café Nara'], ['Mayor bajada', 'Hotel Brisa']]);
  });

  it('filters every tab by a column and by months, and says when «Desde» is after «Hasta»', async () => {
    await draw(page([RESUMEN]));
    await select('Cliente', 'Hotel Brisa');
    assert.equal(text(root.querySelector('.ds-indicator-value')), '240 €');
    await select('Desde', '7');
    await select('Hasta', '3');
    assert.match(text(root.querySelector('[role="alert"]')), /«Desde» es posterior a «Hasta»/);
    assert.equal(text(root.querySelector('.ds-indicator-value')), '—');
  });

  it('opens each tab with its chart, its table with a bar and its ring', async () => {
    await draw(page([RESUMEN, VENTAS]));
    await act(() => { (root.querySelector('[role="tab"][id$="-ventas"]') as HTMLElement).click(); });
    await settle();
    assert.equal(root.querySelectorAll('.ds-chart-frame').length, 3);
    assert.match(text(root.querySelector('.ds-chart-partial')), /dic\.: en curso, hasta el 14/);
    assert.deepEqual(Array.from(root.querySelectorAll('.ds-chart-legend li')).slice(0, 2).map((li) => text(li)), ['2025', '2026']);
    assert.deepEqual(Array.from(root.querySelectorAll('.ds-bar-table tbody th')).map((th) => text(th)), ['Hotel Brisa', 'Café Nara']);
    // Three columns: half a row, as the sketch has it beside a chart.
    assert.ok(root.querySelector('.ds-chart-frame.ds-span-half .ds-bar-table'));
    await act(() => { button(root, 'Ver los datos').click(); });
    assert.ok(root.querySelector('.ds-chart-table'));
  });

  it('gives a table of more than three columns the whole row, its comparison under a short heading', async () => {
    const wide = { id: 'w', title: 'Clientes', blocks: [{ type: 'table', title: 'Mejores clientes', column: 'cliente', measures: [{ label: 'Ventas', measure: sum, format: 'money', bar: true }], share: true, compare: true }] };
    await draw(page([wide]));
    assert.ok(root.querySelector('.ds-chart-frame.ds-span-wide .ds-bar-table'));
    assert.deepEqual(Array.from(root.querySelectorAll('.ds-bar-table thead th')).map((th) => text(th)), ['cliente', 'Ventas', 'Parte', 'Frente a 2025']);
  });

  it('draws each block written wrong as its warning, in its place, and the others as they are', async () => {
    const bad = { id: 'mal', title: 'Mal', blocks: [
      { type: 'chart', title: 'Por provincia', form: 'donut', by: 'column', column: 'provincia', measure: sum },
      { type: 'text', text: '**Bien** escrito, con un [enlace](https://example.com) y un [otro](javascript:alert(1)).' },
    ] };
    await draw(page([bad], { time_zone: 'Europe/Madird' }));
    const alerts = Array.from(root.querySelectorAll('[role="alert"]')).map((a) => text(a));
    assert.ok(alerts.some((a) => /La página tiene problemas:.*time_zone.*«Europe\/Madird» no es el nombre de una zona horaria/.test(a)), alerts.join('\n'));
    assert.ok(alerts.some((a) => /«Por provincia» no se puede dibujar.*tabs\[0\]\.blocks\[0\]\.column.*la hoja no tiene la columna «provincia»/.test(a)), alerts.join('\n'));
    assert.equal(text(root.querySelector('.pg-prose strong')), 'Bien');
    const links = Array.from(root.querySelectorAll('.pg-prose a'));
    assert.deepEqual(links.map((a) => a.getAttribute('href')), ['https://example.com']);
    assert.match(text(root.querySelector('.pg-prose')), /\[otro\]\(javascript:alert\(1\)\)/);
  });

  it('holds a page inside a tab, its tabs a second level', async () => {
    const inner = { template: 'panel', title: 'Dentro', source: { file: 'datos/ventas.xlsx' }, date: 'fecha', tabs: [RESUMEN, VENTAS] };
    await draw(page([{ id: 'a', title: 'Por fuera', blocks: [{ type: 'text', text: 'fuera' }] }, { id: 'b', title: 'Una página', page: inner }]));
    await act(() => { (root.querySelector('[role="tab"][id$="-b"]') as HTMLElement).click(); });
    await settle();
    assert.equal(text(root.querySelector('.pg-nested-title')), 'Dentro');
    assert.equal(root.querySelectorAll('[role="tablist"]').length, 2);
  });

  it('writes the same page in English for an English reader', async () => {
    await draw(page([RESUMEN]), 'en');
    assert.equal(text(root.querySelector('.ds-indicator-value')), '€470');
    assert.equal(text(root.querySelector('.pg-origin')), 'Data from ventas.xlsx, sheet «Pedidos» · Dec 15, 2026, 07:00');
  });
});
