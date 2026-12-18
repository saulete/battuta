import './web-dom.ts';
import { describe, it, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { settle, text, button } from './web-dom.ts';
import { webSearchPanel } from './panel-gold-cases.ts';
import type { PageFile } from '../src/shared/pages/types.ts';

/**
 * Several series in a chart of a panel, in its box: sessions on the left and clicks on the right, each
 * with its 30 days before dashed; channels in alphabetical order with sessions and views side by side;
 * a position by day with 1 on top; sessions split by channel, piled, with «Otros». Over a copy of a
 * real panel of a site's visits and searches.
 */

const { PageApp } = await import('../web/src/page-engine/PageApp.tsx');
const { pagesT } = await import('../web/src/page-engine/i18n.ts');
const { validatePage } = await import('../src/shared/pages/validate.ts');
const { PanelQuery } = await import('../src/shared/pages/templates/panel/index.ts');
const { seriesData } = await import('../src/shared/pages/templates/panel/chart-series.ts');
const { render, h: hp } = await import('preact');
const { act } = await import('preact/test-utils');
type VNode = import('preact').VNode;
const h = hp as unknown as (type: unknown, props: unknown, ...children: unknown[]) => VNode;

const sessions = { source: 'ga_dia', op: 'sum', column: 'sesiones' };
const views = { source: 'ga_dia', op: 'sum', column: 'vistas' };
const clicks = { source: 'gsc_dia', op: 'sum', column: 'clics' };
const position = { source: 'gsc_dia', op: 'mean', column: 'posicion', weight: 'impresiones' };
const thirty = { last: '30d', to: 'yesterday' };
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
const frame = (title: string) => {
  const f = Array.from(root.querySelectorAll('.ds-chart-frame')).find((x) => text(x.querySelector('.ds-sheet-title')) === title);
  assert.ok(f, `a chart «${title}»`);
  return f;
};
const legend = (title: string) => Array.from(frame(title).querySelectorAll('.ds-chart-legend li')).map((x) => Array.from(x.querySelectorAll('span')).map((s) => text(s)).filter(Boolean).join(' '));
const table = async (title: string): Promise<{ heads: string[]; rows: string[][] }> => {
  const f = frame(title);
  if (!f.querySelector('table')) { await act(() => { button(f, 'Ver los datos').click(); }); await settle(); }
  const t = frame(title);
  return {
    heads: Array.from(t.querySelectorAll('thead th')).map((x) => text(x)),
    rows: Array.from(t.querySelectorAll('tbody tr')).map((r) => Array.from(r.querySelectorAll('th, td')).map((x) => text(x))),
  };
};

describe('a panel chart of several series', () => {
  it('draws sessions on the left and clicks on the right by day, each with the 30 days before dashed', async () => {
    await draw(panel([{ type: 'chart', title: 'Sesiones y clics', form: 'lines', by: 'day', period: { last: '30d' }, compare: 'previous', series: [
      { label: 'Sesiones', measure: sessions, format: 'number' },
      { label: 'Clics', measure: clicks, format: 'number', axis: 'right' },
    ] }]));
    const f = frame('Sesiones y clics');
    assert.deepEqual(legend('Sesiones y clics'), [
      'Sesiones eje izquierdo', 'Clics eje derecho', 'Sesiones (15 oct – 13 nov) eje izquierdo', 'Clics (15 oct – 13 nov) eje derecho',
    ]);
    assert.equal(f.querySelectorAll('.ds-chart-swatch--dash').length, 2, 'each series its days before, dashed');
    assert.ok(f.querySelectorAll('.ds-chart-line--compare').length >= 2);
    // Both over the days both sources reach, up to 13 December; the zones said under it.
    const t = await table('Sesiones y clics');
    assert.equal(t.rows.length, 30);
    assert.deepEqual([t.rows[0]![0], t.rows.at(-1)![0]], ['14 nov 2026', '13 dic 2026']);
    assert.deepEqual(t.heads, ['Fecha', 'Sesiones', 'Clics', 'Sesiones (15 oct – 13 nov)', 'Clics (15 oct – 13 nov)']);
    assert.match(text(frame('Sesiones y clics')), /cuenta los días en la zona/);
  });

  it('puts channels in alphabetical order, sessions and views side by side', async () => {
    await draw(panel([{ type: 'chart', title: 'Canales', form: 'columns', by: 'column', column: 'canal', sort: { by: 'label' }, period: thirty, series: [
      { label: 'Sesiones', measure: sessions, format: 'number' }, { label: 'Vistas', measure: views, format: 'number' },
    ] }]));
    assert.deepEqual(legend('Canales'), ['Sesiones', 'Vistas']);
    const t = await table('Canales');
    const names = t.rows.map((r) => r[0]!);
    assert.deepEqual(names, [...names].sort((a, b) => a.localeCompare(b, 'es', { sensitivity: 'base', numeric: true })));
    assert.deepEqual(t.heads, ['Valor', 'Sesiones', 'Vistas']);
    assert.equal(t.rows.find((r) => r[0] === 'Direct')![1], '551.754');
  });

  it('draws a position by day in columns with 1 on top', async () => {
    await draw(panel([{ type: 'chart', title: 'Posición media por día', form: 'columns', by: 'day', inverted: true, period: { last: '30d' }, measure: position, format: 'decimal' }]));
    const ticks = Array.from(frame('Posición media por día').querySelectorAll('.ds-chart-grid text'))
      .map((t) => ({ y: Number(t.getAttribute('y')), v: Number(text(t).replace(',', '.')) }))
      .filter((t) => Number.isFinite(t.v)).sort((a, b) => a.y - b.y);
    assert.ok(ticks.length >= 2);
    assert.ok(ticks[0]!.v < ticks.at(-1)!.v, `the best, smallest, on top: ${JSON.stringify(ticks)}`);
  });

  it('splits sessions by channel into the largest three and «Otros», piled in an area', async () => {
    await draw(panel([{ type: 'chart', title: 'Por canal', form: 'area', stacked: true, by: 'week', period: thirty, measure: sessions, split: { column: 'canal', limit: 3, others: true }, format: 'number' }]));
    assert.deepEqual(legend('Por canal'), ['Direct', 'Organic Search', 'Organic Social', 'Otros']);
    assert.ok(frame('Por canal').querySelector('svg'));
  });

  it('a pile compared: one total of the period before, the sum of its parts before', async () => {
    const b = { type: 'chart', title: 'Pila', form: 'columns', stacked: true, by: 'week', period: thirty, compare: 'previous', measure: sessions, split: { column: 'canal', limit: 3, others: true }, format: 'number' };
    await draw(panel([b]));
    const entries = legend('Pila');
    assert.deepEqual(entries.slice(0, 4), ['Direct', 'Organic Search', 'Organic Social', 'Otros']);
    assert.equal(entries.length, 5, entries.join(' | '));
    assert.match(entries[4]!, /^Total del periodo anterior \(/);
    // Its mark across each pile, in the legend as the only comparison.
    assert.equal(frame('Pila').querySelectorAll('.ds-chart-legend .ds-chart-swatch--tick, .ds-chart-legend .ds-chart-swatch--dash').length, 1);
    const t = await table('Pila');
    assert.equal(t.heads.length, 6, t.heads.join(' | '));
    const p = webSearchPanel();
    const d = seriesData(new PanelQuery(p.recipe, p.data), b as never, { choice: {}, from: 1, to: 12 }, undefined, { kind: 'previous', said: true });
    const sums = d.keys.map((_, i) => d.series.reduce((x, s) => x + (s.before![i] ?? 0), 0));
    assert.deepEqual(t.rows.map((r) => Number(r[5]!.replace(/\./g, ''))), sums);
    await act(() => { button(frame('Pila'), 'Ver el gráfico').click(); }); await settle();
    assert.equal(frame('Pila').querySelectorAll('.ds-chart-compare').length, d.keys.length, 'one mark per week, across its whole pile');
  });

  it('two sources ending on different days: the note says where the chart ends and why, and the month runs to it', async () => {
    await draw(panel([
      { type: 'chart', title: 'Por día', form: 'lines', by: 'day', period: { last: '30d' }, series: [{ label: 'Sesiones', measure: sessions }, { label: 'Clics', measure: clicks, axis: 'right' }] },
      { type: 'chart', title: 'Por mes', form: 'columns', by: 'month', period: { last: '3m' }, series: [{ label: 'Sesiones', measure: sessions }, { label: 'Clics', measure: clicks, axis: 'right' }] },
      { type: 'chart', title: 'Una fuente', form: 'lines', by: 'day', period: { last: '30d' }, series: [{ label: 'Sesiones', measure: sessions }, { label: 'Vistas', measure: views }] },
    ]));
    assert.match(text(frame('Por día')), /Hasta el 13 dic, el último día con datos de Búsquedas · Search Console\./);
    assert.doesNotMatch(text(frame('Una fuente')), /el último día con datos/);
    // December runs up to the 13th, the chart's last day: «en curso», not cut short.
    assert.match(text(frame('Por mes')), /en curso/);
  });
});
