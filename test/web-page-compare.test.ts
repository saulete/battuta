import './web-dom.ts';
import { describe, it, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { settle, text, button } from './web-dom.ts';
import { webSearchPanel } from './panel-gold-cases.ts';
import type { PageFile } from '../src/shared/pages/types.ts';

/**
 * A panel's figures against what they are compared with, in its box: the sessions of the last 30 days
 * against the 30 before («+196,8 %», its arrow and colour by `better`), said by the figure, the block
 * or the page; a change measure written with its sign; a chart by day with the days before; a table
 * with «Antes» and «Variación %»; and a cross by day of two zones, with its note. Over a copy of a real
 * panel of a site's visits and searches.
 */

const { PageApp } = await import('../web/src/page-engine/PageApp.tsx');
const { pagesT } = await import('../web/src/page-engine/i18n.ts');
const { validatePage } = await import('../src/shared/pages/validate.ts');
const { render, h: hp } = await import('preact');
const { act } = await import('preact/test-utils');
type VNode = import('preact').VNode;
const h = hp as unknown as (type: unknown, props: unknown, ...children: unknown[]) => VNode;

const sessions = { source: 'ga_dia', op: 'sum', column: 'sesiones' };
const clicks = { source: 'gsc_dia', op: 'sum', column: 'clics' };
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
const indicator = (label: string) => {
  const it = Array.from(root.querySelectorAll('.ds-indicator')).find((x) => text(x.querySelector('.ds-indicator-label')) === label);
  assert.ok(it, `a figure «${label}»`);
  const delta = it.querySelector('.ds-indicator-delta');
  return {
    value: text(it.querySelector('.ds-indicator-value')),
    delta: delta ? text(delta) : null,
    tone: delta ? (/ds-indicator-delta--(\w+)/.exec(delta.className)?.[1] ?? '') : null,
    arrow: !!delta?.querySelector('svg'),
    note: text(it.querySelector('.ds-indicator-note')).replace(delta ? text(delta) : '', '').trim(),
  };
};
const frame = (title: string) => {
  const f = Array.from(root.querySelectorAll('.ds-chart-frame')).find((x) => text(x.querySelector('.ds-sheet-title')) === title);
  assert.ok(f, `a block «${title}»`);
  return f;
};
/** The heads of a chart's table of data, or of a table block. */
const heads = async (title: string): Promise<string[]> => {
  const f = frame(title);
  if (!f.querySelector('table') && button(f, 'Ver los datos')) { await act(() => { button(f, 'Ver los datos').click(); }); await settle(); }
  return Array.from(frame(title).querySelectorAll('thead th')).map((th) => text(th));
};

describe('a panel compared', () => {
  it('names weeks by their ISO year: a year of weeks has no key twice, and its labels carry the year', async () => {
    const { axisOf } = await import('../web/src/page-engine/templates/panel/context.ts');
    const { bucketsOf } = await import('../src/shared/pages/templates/panel/buckets.ts');
    const { periodLabel } = await import('../web/src/design/primitives.tsx');
    const keys = bucketsOf({ from: '2025-01-01', to: '2025-12-31' }, 'week');
    const a = axisOf({ tr: pagesT('es') } as never, { kind: 'time', by: 'week', keys, now: [], before: null, window: null });
    assert.equal(new Set(a.categories).size, a.categories.length);
    assert.deepEqual([a.categories[0], a.categories.at(-1)], ['2025-W01', '2026-W01']);
    assert.deepEqual([a.labels[0], a.labels.at(-1)], ['semana 1 de 2025', 'semana 1 de 2026']);
    assert.deepEqual(['2025-W01', '2026-W01'].map((k) => periodLabel(k, 'week', a.time!.words)), ['sem 1/25', 'sem 1/26']);
    // Within one year, as #/design writes them.
    const one = axisOf({ tr: pagesT('es') } as never, { kind: 'time', by: 'week', keys: keys.slice(1, 5), now: [], before: null, window: null });
    assert.equal(periodLabel(one.categories[0]!, 'week', one.time!.words), 'sem 2');
  });


  it('says the sessions against the 30 days before: +196,8 %, its arrow and colour by `better`', async () => {
    await draw(panel([{ type: 'indicators', period: thirty, compare: 'year', items: [
      { label: 'Sesiones', measure: sessions, format: 'number', compare: 'previous' },
      { label: 'Al revés', measure: sessions, format: 'number', better: 'down', compare: 'previous' },
      { label: 'Con el año', measure: sessions, format: 'number' },
    ] }]));
    assert.deepEqual(indicator('Sesiones'), { value: '677.709', delta: '+196,8 %', tone: 'good', arrow: true, note: 'frente a los 30 días anteriores' });
    assert.equal(indicator('Al revés').tone, 'bad');
    // The block's comparison: a year before, when the copy has no data yet, says no change.
    assert.deepEqual([indicator('Con el año').value, indicator('Con el año').delta], ['677.709', null]);
  });

  it('says when the period compared with has data on fewer than half the days, and dims its change', async () => {
    // A till's tickets: every day of November, and only the last 5 days of October (invented).
    const days = (from: string, n: number) => Array.from({ length: n }, (_, i) => new Date(Date.parse(`${from}T00:00:00Z`) + i * 86_400_000).toISOString().slice(0, 10));
    const page = (october: number): PageFile => ({
      battuta_page: 2,
      recipe: {
        template: 'panel', title: 'Caja',
        sources: [{ id: 'caja', kind: 'file', file: 'caja.csv', label: 'Caja', date: 'fecha' }],
        tabs: [{ id: 'caja', title: 'Caja', blocks: [{ type: 'indicators', period: { from: '2026-11-01', to: '2026-11-30' }, items: [
          { label: 'Tickets', measure: { source: 'caja', op: 'sum', column: 'tickets' }, format: 'number', compare: 'previous' },
        ] }] }],
      },
      data: { sources: { caja: {
        origin: { kind: 'file', file: 'caja.csv', readAt: '2026-12-01T09:00:00Z', modified: '2026-12-01T09:00:00Z' },
        columns: [{ name: 'fecha', type: 'date' }, { name: 'tickets', type: 'number' }],
        rows: [...days(`2026-10-${String(32 - october).padStart(2, '0')}`, october), ...days('2026-11-01', 30)].map((d) => [d, 50]),
      } } },
    } as unknown as PageFile);
    await draw(page(5));
    const thin = indicator('Tickets');
    assert.equal(thin.delta, '+500,0 %', 'the change is still shown');
    assert.equal(thin.tone, 'muted', 'dimmed, neither good nor bad');
    assert.equal(thin.note, 'frente a los 30 días anteriores · el periodo anterior tiene pocos datos');
    await draw(page(31));
    assert.deepEqual([indicator('Tickets').tone, indicator('Tickets').note], ['flat', 'frente a los 30 días anteriores']);
    await draw(page(20));
    assert.equal(indicator('Tickets').note, 'frente a los 30 días anteriores', 'two thirds of the days is enough');
    await draw(page(5), 'en');
    assert.equal(indicator('Tickets').note, 'against the 30 days before · the period before has little data');
  });

  it('takes the page\'s comparison where a figure does not say one; the page\'s false turns them off', async () => {
    await draw(panel([{ type: 'indicators', items: [{ label: 'Sesiones', measure: sessions, format: 'number' }] }], { period: thirty, compare: 'previous' }));
    assert.equal(indicator('Sesiones').delta, '+196,8 %');
    await draw(panel([{ type: 'indicators', items: [{ label: 'Sesiones', measure: sessions, format: 'number' }] }], { period: thirty, compare: false }));
    assert.equal(indicator('Sesiones').delta, null);
  });

  it('writes a change measure with its sign, and does not compare it again', async () => {
    await draw(panel([{ type: 'indicators', period: thirty, items: [
      { label: 'Subida', measure: { op: 'change', a: sessions, b: { ...sessions, shift: '-30d' } } },
    ] }]));
    assert.deepEqual([indicator('Subida').value, indicator('Subida').delta], ['+196,8 %', null]);
  });

  it('draws a chart by day with the days just before, each named by its days', async () => {
    await draw(panel([{ type: 'chart', title: 'Sesiones por día', form: 'lines', by: 'day', period: thirty, compare: 'previous', measure: sessions, format: 'number' }]));
    const legend = Array.from(frame('Sesiones por día').querySelectorAll('.ds-chart-legend li, .ds-legend-item')).map((x) => text(x));
    assert.deepEqual(legend, ['15 nov – 14 dic', '16 oct – 14 nov']);
    // The days before in the hue of the figures, dashed: the piece of #/design for the period before.
    assert.equal(frame('Sesiones por día').querySelectorAll('.ds-chart-swatch--dash').length, 1, 'a dash in the legend for the days before');
    assert.ok(frame('Sesiones por día').querySelectorAll('.ds-chart-line--compare').length > 0, 'the days before, a dashed line');
    assert.deepEqual(await heads('Sesiones por día'), ['Fecha', '16 oct – 14 nov', '15 nov – 14 dic']);
  });

  it('compares a week the period cuts short with as many days before, and says so under the chart', async () => {
    await draw(panel([
      { type: 'chart', title: 'Por semana', form: 'columns', by: 'week', period: thirty, compare: 'previous', measure: sessions, format: 'number' },
      { type: 'chart', title: 'Semanas enteras', form: 'columns', by: 'week', period: { from: '2026-11-16', to: '2026-12-13' }, compare: 'previous', measure: sessions, format: 'number' },
    ]));
    assert.match(text(frame('Por semana')), /Una semana que el periodo corta se compara con los mismos días de antes\./);
    assert.doesNotMatch(text(frame('Semanas enteras')), /mismos días de antes/);
  });

  it('compares a year by months with «previous» against the year before, month by month, and says so', async () => {
    await draw(panel([{ type: 'chart', title: 'Por mes', form: 'columns', by: 'month', compare: 'previous', measure: sessions, format: 'number' }]));
    assert.match(text(frame('Por mes')), /El periodo anterior de un año es el año anterior: cada mes se compara con el mismo mes\./);
    assert.deepEqual(await heads('Por mes'), ['Fecha', '2025', '2026']);
  });

  it('gives a table «Antes» and «Variación %»; `compare: true`, its column as always', async () => {
    await draw(panel([
      { type: 'table', title: 'Canales', column: 'canal', period: thirty, compare: 'previous', measures: [{ label: 'Sesiones', measure: sessions, format: 'number' }] },
      { type: 'table', title: 'Canales del año', column: 'canal', compare: true, measures: [{ label: 'Sesiones', measure: sessions, format: 'number' }] },
    ]));
    assert.deepEqual(await heads('Canales'), ['canal', 'Sesiones', 'Antes', 'Variación %']);
    assert.deepEqual(await heads('Canales del año'), ['canal', 'Sesiones', 'Frente a 2025']);
  });

  it('crosses by day two sources of different zones, each by its own days, and says so', async () => {
    await draw(panel([{ type: 'chart', title: 'Clics por sesión', form: 'lines', by: 'day', period: { last: '30d' }, measure: { op: 'ratio', a: clicks, b: sessions }, format: 'decimal' }]));
    const f = frame('Clics por sesión');
    assert.match(text(f), /cuenta los días en la zona Europe\/Madrid; Búsquedas · Search Console, en America\/Los_Angeles/);
    assert.equal(f.querySelector('.ds-empty-notice'), null);
  });
});
