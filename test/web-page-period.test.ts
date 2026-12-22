import './web-dom.ts';
import { describe, it, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { settle, text, button } from './web-dom.ts';
import { webSearchPanel } from './panel-gold-cases.ts';
import type { PageFile } from '../src/shared/pages/types.ts';

/**
 * A panel drawn over its period, in its box: a chart by day of the last 30 days up to yesterday, the
 * `range` filter the person changes (7, 30 or 90 days, two days of their own) and every block
 * recomputed, weeks written «sem 46» under the plot and whole in its table, a column in alphabetical order with «Otros». Over a copy of a
 * real panel of a site's visits and searches.
 */

const { PageApp } = await import('../web/src/page-engine/PageApp.tsx');
const { pagesT } = await import('../web/src/page-engine/i18n.ts');
const { validatePage } = await import('../src/shared/pages/validate.ts');
const { render, h: hp } = await import('preact');
const { act } = await import('preact/test-utils');
type VNode = import('preact').VNode;
const h = hp as unknown as (type: unknown, props: unknown, ...children: unknown[]) => VNode;

const sessions = { source: 'ga_dia', op: 'sum', column: 'sesiones' };
/** The copy of the panel with a first tab of the new fields, and the person's filter of its period. */
function panel(blocks: unknown[], over: Record<string, unknown> = {}): PageFile {
  const p = webSearchPanel();
  p.recipe = { ...p.recipe, ...over, tabs: [{ id: 'nuevo', title: 'Nuevo', blocks }, ...p.recipe.tabs] };
  return p;
}

let root: HTMLElement;
beforeEach(() => { document.body.innerHTML = ''; root = document.createElement('div'); document.body.append(root); });
const draw = async (p: PageFile, lang = 'es') => {
  const { page: ok, warnings } = validatePage(p);
  assert.deepEqual(warnings, []);
  await act(() => { render(h(PageApp, { page: ok, warnings, tr: pagesT(lang), lang }), root); });
  await settle();
};
const field = (label: string) => {
  const el = Array.from(root.querySelectorAll('label')).find((l) => text(l) === label);
  assert.ok(el, `a field «${label}»`);
  return document.getElementById(el.getAttribute('for')!) as HTMLSelectElement | HTMLInputElement;
};
const choose = async (label: string, value: string) => {
  const s = field(label);
  s.value = value;
  await act(() => { s.dispatchEvent(new Event('change', { bubbles: true })); });
  await settle();
};
const frame = (title: string) => {
  const f = Array.from(root.querySelectorAll('.ds-chart-frame')).find((x) => text(x.querySelector('.ds-sheet-title')) === title);
  assert.ok(f, `a chart «${title}»`);
  return f;
};
/** The categories of a chart, read from its table of data. */
const categories = async (title: string): Promise<string[]> => {
  const f = frame(title);
  if (!f.querySelector('.ds-chart-table')) { await act(() => { button(f, 'Ver los datos').click(); }); await settle(); }
  return Array.from(frame(title).querySelectorAll('.ds-chart-table tbody th')).map((th) => text(th));
};
const figure = (label: string) => {
  const it = Array.from(root.querySelectorAll('.ds-indicator')).find((x) => text(x.querySelector('.ds-indicator-label')) === label);
  return text(it?.querySelector('.ds-indicator-value'));
};

describe('a panel over its period', () => {
  it('draws the sessions of the last 30 days up to yesterday, one column a day, in date order', async () => {
    await draw(panel([{ type: 'chart', title: 'Sesiones por día', form: 'columns', by: 'day', period: { last: '30d', to: 'yesterday' }, measure: sessions, format: 'number' }]));
    const days = await categories('Sesiones por día');
    assert.equal(days.length, 30);
    assert.deepEqual([days[0], days[1], days.at(-1)], ['15 nov 2026', '16 nov 2026', '14 dic 2026']);
  });

  it('recomputes every block when the person chooses 7, 30 or 90 days, and on two days of their own', async () => {
    await draw(panel([
      { type: 'indicators', items: [{ label: 'Sesiones', measure: sessions, format: 'number', compare: false }] },
      { type: 'chart', title: 'Sesiones por día', form: 'lines', by: 'day', measure: sessions, format: 'number' },
      { type: 'chart', title: 'Sesiones por semana', form: 'columns', by: 'week', measure: sessions, format: 'number' },
    ], { filters: [{ type: 'range', options: ['7d', '30d', '90d', 'this_month', 'last_month', 'ytd', 'custom'], default: '30d' }, ...(webSearchPanel().recipe.filters as unknown[])] }));
    const period = field('Periodo') as HTMLSelectElement;
    assert.deepEqual(Array.from(period.options).map((o) => o.textContent), ['Últimos 7 días', 'Últimos 30 días', 'Últimos 90 días', 'Este mes', 'El mes pasado', 'En lo que va de año', 'Personalizado']);
    assert.equal(period.value, '30d');
    const thirty = figure('Sesiones');
    assert.equal((await categories('Sesiones por día')).length, 30);
    // Weeks from Monday, written as the person reads them: short under the plot, as the time axis of #/design writes it, and whole in its table.
    assert.ok(Array.from(frame('Sesiones por semana').querySelectorAll('.ds-chart-text')).some((t) => text(t) === 'sem 46'));
    assert.deepEqual((await categories('Sesiones por semana'))[0], 'semana 46 de 2026');
    await choose('Periodo', '7d');
    assert.equal((await categories('Sesiones por día')).length, 7);
    const seven = figure('Sesiones');
    await choose('Periodo', '90d');
    assert.equal((await categories('Sesiones por día')).length, 90);
    assert.notEqual(seven, thirty);
    assert.notEqual(figure('Sesiones'), thirty);
    await choose('Periodo', 'custom');
    await choose('Desde el día', '2026-12-01');
    await choose('Hasta el día', '2026-12-10');
    assert.deepEqual(await categories('Sesiones por día'), Array.from({ length: 10 }, (_, i) => `${i + 1} dic 2026`));
    // A week cut by the person's last day is not «running»: it says up to which day.
    await act(() => { button(frame('Sesiones por semana'), 'Ver el gráfico').click(); });
    await settle();
    assert.match(text(frame('Sesiones por semana').querySelector('.ds-chart-partial')), /^(sem 50: hasta el 10|hasta el 10)$/);
    await choose('Desde el día', '2026-12-12');
    assert.match(text(root.querySelector('.ds-filter-bar [role="alert"]')), /El día de inicio es posterior al final/);
  });

  it('offers today and yesterday first, and draws the day chosen, or says it has no data', async () => {
    await draw(panel([
      { type: 'indicators', items: [{ label: 'Sesiones', measure: sessions, format: 'number', compare: 'previous' }] },
      { type: 'chart', title: 'Sesiones por día', form: 'columns', by: 'day', measure: sessions, format: 'number' },
      { type: 'chart', title: 'Frente a antes', form: 'lines', by: 'day', compare: 'previous', measure: sessions, format: 'number' },
    ], { filters: [{ type: 'range' }] }));
    const period = field('Periodo') as HTMLSelectElement;
    assert.deepEqual(Array.from(period.options).map((o) => o.textContent), ['Hoy', 'Ayer', 'Últimos 7 días', 'Últimos 30 días', 'Últimos 90 días', 'Este mes', 'El mes pasado', 'En lo que va de año', 'Personalizado']);
    assert.equal(period.value, '30d');
    await choose('Periodo', 'yesterday');
    assert.deepEqual(await categories('Sesiones por día'), ['14 dic 2026']);
    assert.match(figure('Sesiones'), /\d/);
    assert.match(text(root.querySelector('.ds-indicator')), /frente al día anterior/);
    // One day against another: each named once, never «13 dic – 13 dic».
    assert.match(text(frame('Frente a antes')), /13 dic/);
    assert.doesNotMatch(text(frame('Frente a antes')), /13 dic – 13 dic/);
    // The data was read on the 15th and reaches the 14th.
    await choose('Periodo', 'today');
    assert.doesNotMatch(figure('Sesiones'), /\d/);
    assert.equal(frame('Sesiones por día').querySelector('.ds-chart-table'), null);
  });

  it('orders a chart by a column alphabetically and keeps «Otros» after the ones it shows', async () => {
    await draw(panel([{ type: 'chart', title: 'Por canal', form: 'columns', by: 'column', column: 'canal', sort: { by: 'label' }, limit: 3, others: true, period: { last: '30d' }, measure: sessions }]));
    const got = await categories('Por canal');
    assert.equal(got.at(-1), 'Otros');
    const names = got.slice(0, -1);
    assert.deepEqual(names, [...names].sort((a, b) => a.localeCompare(b)));
  });

  it('a block keeps a period of its own, whatever the person chooses', async () => {
    await draw(panel([
      { type: 'chart', title: 'Este mes', form: 'columns', by: 'day', period: 'this_month', measure: sessions },
    ], { filters: [{ type: 'range' }] }));
    assert.equal((await categories('Este mes')).length, 14);
    await choose('Periodo', '7d');
    assert.equal((await categories('Este mes')).length, 14);
  });

  it('writes the period in English for an English reader', async () => {
    await draw(panel([{ type: 'chart', title: 'By week', form: 'columns', by: 'week', period: { last: '30d' }, measure: sessions }], { filters: [{ type: 'range' }] }), 'en');
    const period = field('Period') as HTMLSelectElement;
    assert.equal(period.selectedOptions[0]!.textContent, 'Last 30 days');
    assert.deepEqual(Array.from(period.options).slice(0, 2).map((o) => o.textContent), ['Today', 'Yesterday']);
  });
});
