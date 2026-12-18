import './web-dom.ts';
import { describe, it, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { settle, text, button } from './web-dom.ts';

const P = await import('../web/src/design/primitives.tsx');
const { render, h: hp } = await import('preact');
type VNode = import('preact').VNode;
/** Props checked by each piece's own types; here only what is drawn is checked. */
const h = hp as unknown as (type: unknown, props: unknown, ...children: unknown[]) => VNode;
const { act } = await import('preact/test-utils');

const eur = new Intl.NumberFormat('es', { style: 'currency', currency: 'EUR', maximumFractionDigits: 0 });
const money = (n: number) => eur.format(n);
let root: HTMLElement;
beforeEach(() => { document.body.innerHTML = ''; root = document.createElement('div'); document.body.append(root); });
const mount = async (vnode: VNode) => { await act(() => { render(vnode, root); }); await settle(); };
const key = async (el: Element, k: string) => { await act(() => { el.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true })); }); };

describe('Indicator and IndicatorRow', () => {
  it('writes the figure whole, its change with a word and an arrow, and whether that is good news', async () => {
    await mount(h(P.IndicatorRow, { label: 'Cifras' },
      h(P.Indicator, { label: 'Ventas', value: '504.811 €', delta: { text: '+16,2 %', direction: 'up', good: true }, note: 'frente a 2025', spark: { values: [1, 2, 3], color: 1, partialLast: true } }),
      h(P.Indicator, { label: 'Días de cobro', value: '38', delta: { text: '+12,6 %', direction: 'up', good: false } }),
      h(P.Indicator, { label: 'Clientes', value: '12' })));
    const row = root.querySelector('section.ds-indicators')!;
    assert.equal(row.getAttribute('aria-label'), 'Cifras');
    assert.ok(row.classList.contains('ds-indicators--3'));
    const [sales, days] = Array.from(root.querySelectorAll('.ds-indicator'));
    assert.equal(text(sales!.querySelector('.ds-indicator-value')), '504.811 €');
    assert.ok(sales!.querySelector('.ds-indicator-delta--good svg'), 'an arrow beside the change');
    assert.match(text(sales!.querySelector('.ds-indicator-note')), /\+16,2 % frente a 2025/);
    assert.ok(days!.querySelector('.ds-indicator-delta--bad'), 'a rise that is bad news is said so');
    // The small line is drawn for the eye only, its running month dashed.
    const spark = sales!.querySelector('svg.ds-spark')!;
    assert.equal(spark.getAttribute('aria-hidden'), 'true');
    assert.ok(spark.querySelector('.ds-chart-line--dashed.ds-stroke-muted'), 'the running month in the quiet grey');
  });

  it('writes a name in the figure\'s place at heading size, not as a big number', async () => {
    await mount(h(P.Indicator, { label: 'Mejor mes', value: 'junio', name: true, note: '58.693 €' }));
    const value = root.querySelector('.ds-indicator-value')!;
    assert.ok(value.classList.contains('ds-indicator-value--name'));
    assert.ok(!value.classList.contains('ds-tnum'));
  });
});

describe('ColumnChart', () => {
  const months = ['ene.', 'feb.', 'mar.'];
  const chart = () => h(P.ColumnChart, {
    label: 'Ventas por mes', categories: months, format: money,
    series: [{ name: '2025', values: [10, 20, null], color: 'muted' }, { name: '2026', values: [12, 25, 5], color: 1 }],
    partial: { index: 2, label: 'mar.: en curso' },
  });

  it('draws one bar per value, the running period hatched, and is one stop for the keyboard', async () => {
    await mount(chart());
    const box = root.querySelector('.ds-chart')!;
    assert.equal(box.getAttribute('tabindex'), '0');
    assert.equal(box.getAttribute('aria-label'), 'Ventas por mes');
    const bars = root.querySelectorAll('path.ds-chart-mark');
    assert.equal(bars.length, 5, 'a missing value draws nothing');
    const hatched = Array.from(bars).filter((b) => (b.getAttribute('fill') ?? '').startsWith('url(#'));
    assert.equal(hatched.length, 1);
    assert.match(text(root), /mar\.: en curso/);
    assert.ok(root.querySelector('path.ds-fill-muted') && root.querySelector('path.ds-fill-1'));
  });

  it('walks its months with the arrows, says each one, and lets go with Esc', async () => {
    await mount(chart());
    const box = root.querySelector('.ds-chart')!;
    await key(box, 'ArrowRight');
    assert.equal(text(root.querySelector('.ds-chart-sr')), 'ene. · 2025: 10 € · 2026: 12 €');
    await key(box, 'End');
    assert.match(text(root.querySelector('.ds-chart-tip')), /mar\..*2025: —.*2026: 5 €/);
    await key(box, 'Escape');
    assert.equal(root.querySelector('.ds-chart-tip'), null);
    assert.equal(text(root.querySelector('.ds-chart-sr')), '');
  });
});

describe('BarChart', () => {
  it('puts falls left of zero in red, rises in green, and cuts a long name with a single «…»', async () => {
    const pct = (n: number) => `${n > 0 ? '+' : ''}${String(n).replace('.', ',')} %`;
    await mount(h(P.BarChart, { label: 'Crecen y caen', format: pct, color: 'sign', items: [
      { label: 'Librería Ámbar', value: 50.7 },
      { label: 'Clínica dental del Mediterráneo y del interior de la provincia', value: -7.8 },
    ] }));
    assert.equal(root.querySelectorAll('path.ds-fill-up').length, 1);
    assert.equal(root.querySelectorAll('path.ds-fill-down').length, 1);
    const names = Array.from(root.querySelectorAll('.ds-chart-text--name')).map((n) => text(n));
    assert.equal(names[0], 'Librería Ámbar');
    assert.ok(names[1]!.endsWith('…') && !names[1]!.endsWith('……'));
    assert.match(text(root), /-7,8 %/);
  });

  it('draws even a small change as a bar that shows', async () => {
    await mount(h(P.BarChart, { label: 'Crecen y caen', format: String, color: 'sign', items: [{ label: 'a', value: 50.7 }, { label: 'b', value: 0.4 }, { label: 'c', value: -0.2 }] }));
    const length = (d: string) => Math.abs(Number(/Q(-?[\d.]+),/.exec(d)![1]) - Number(/^M(-?[\d.]+),/.exec(d)![1]));
    for (const bar of Array.from(root.querySelectorAll('path.ds-chart-mark'))) assert.ok(length(bar.getAttribute('d')!) >= 3, bar.getAttribute('d')!);
  });
});

describe('the running period on a narrow chart', () => {
  const narrow = (w: number) => Object.defineProperty(HTMLElement.prototype, 'clientWidth', { configurable: true, get: () => w });
  const months = ['ene.', 'feb.', 'mar.', 'abr.', 'may.', 'jun.', 'jul.', 'ago.', 'sept.', 'oct.', 'nov.', 'dic.'];
  const chart = () => h(P.ColumnChart, { label: 'Ventas', categories: months, format: String, series: [{ name: '2026', values: months.map((_, i) => i + 1), color: 1 }], partial: { index: 11, label: 'dic.: en curso, hasta el 14', short: 'en curso' } });

  it('writes its short note and keeps its month under the axis', async () => {
    narrow(300);
    try {
      await mount(chart());
      assert.equal(text(root.querySelector('.ds-chart-partial text')), 'en curso');
      const written = Array.from(root.querySelectorAll('.ds-chart-svg > text, .ds-chart-svg > g > text')).map((t) => text(t));
      assert.ok(written.includes('dic.'), written.join(' '));
    } finally {
      delete (HTMLElement.prototype as { clientWidth?: number }).clientWidth;
    }
  });

  it('writes the whole note when there is room', async () => {
    await mount(chart());
    assert.equal(text(root.querySelector('.ds-chart-partial text')), 'dic.: en curso, hasta el 14');
  });
});

describe('LineChart', () => {
  it('puts 1 on top for a ranking', async () => {
    await mount(h(P.LineChart, { label: 'Posición', categories: ['a', 'b'], format: String, inverted: true, series: [{ name: 'Posición', values: [1, 10], color: 3 }] }));
    const [first, second] = Array.from(root.querySelectorAll('circle.ds-chart-dot'));
    assert.ok(Number(first!.getAttribute('cy')) < Number(second!.getAttribute('cy')));
  });
});

describe('DonutChart', () => {
  it('writes each part with its share beside its name', async () => {
    await mount(h(P.DonutChart, { label: 'Por zona', format: money, formatShare: (s: number) => `${Math.round(s * 100)} %`, items: [{ label: 'Levante', value: 3 }, { label: 'Norte', value: 1 }] }));
    const legend = Array.from(root.querySelectorAll('.ds-donut-legend li')).map((li) => Array.from(li.querySelectorAll('span')).map((s) => text(s)).filter(Boolean).join(' '));
    assert.deepEqual(legend, ['Levante 75 %', 'Norte 25 %']);
    assert.equal(root.querySelectorAll('path.ds-donut-arc').length, 2);
  });
});

describe('CalendarChart', () => {
  it('places each day under its weekday, Monday first, and leaves a day without data empty', async () => {
    // 1 January 2026 is a Thursday: the fourth row.
    await mount(h(P.CalendarChart, {
      label: 'Cada día', months: ['ene.'], weekdays: ['L', 'M', 'X', 'J', 'V', 'S', 'D'], less: 'menos', more: 'más', format: money, formatDate: (d: string) => d,
      days: [{ date: '2026-01-01', value: 10 }, { date: '2026-01-02', value: null }, { date: '2026-01-05', value: 0 }],
    }));
    const [thu, fri, mon] = Array.from(root.querySelectorAll('rect.ds-calendar-day'));
    assert.ok(Number(fri!.getAttribute('y')) > Number(thu!.getAttribute('y')));
    assert.ok(fri!.classList.contains('ds-calendar-day--none'));
    assert.ok(thu!.classList.contains('ds-seq-4'));
    assert.ok(mon!.classList.contains('ds-seq-0'));
    assert.match(text(root.querySelector('.ds-calendar-legend')), /menos.*más/);
  });
});

describe('BarTable', () => {
  it('draws the bar under the figure and never cuts: the rest is one press away', async () => {
    const rows = ['A', 'B', 'C', 'D'].map((c, i) => [c, { text: money(100 - i * 20), bar: (100 - i * 20) / 100 }, `${25 - i} %`]);
    await mount(h(P.BarTable, { caption: 'Mejores clientes', columns: [{ title: 'Cliente' }, { title: 'Ventas', align: 'end' }, { title: 'Parte', align: 'end' }], rows, show: 2, moreLabel: (n: number) => `Ver las ${n} filas restantes` }));
    assert.equal(root.querySelectorAll('tbody tr').length, 2);
    assert.equal((root.querySelector('.ds-bar-fill') as HTMLElement).style.width, '100%');
    assert.equal(text(root.querySelector('caption')), 'Mejores clientes');
    await act(() => { button(root, 'Ver las 2 filas restantes').click(); });
    assert.equal(root.querySelectorAll('tbody tr').length, 4);
    assert.equal(root.querySelector('.ds-bar-table > button'), null);
    // It fits: its box is no stop for the keyboard.
    assert.equal(root.querySelector('.ds-bar-table-scroll')!.getAttribute('tabindex'), null);
  });

  it('takes the focus, named by its caption, when it slides sideways', async () => {
    const sizes = { scrollWidth: 522, clientWidth: 479 };
    for (const [k, v] of Object.entries(sizes)) Object.defineProperty(HTMLElement.prototype, k, { configurable: true, get: () => v });
    try {
      await mount(h(P.BarTable, { caption: 'Mejores clientes', columns: [{ title: 'Cliente' }, { title: 'Ventas', align: 'end' }], rows: [['Hotel Brisa', { text: '1 €', bar: 1 }]] }));
      const box = root.querySelector('.ds-bar-table-scroll')!;
      assert.equal(box.getAttribute('tabindex'), '0');
      assert.equal(box.getAttribute('role'), 'region');
      assert.equal(box.getAttribute('aria-label'), 'Mejores clientes');
    } finally {
      for (const k of Object.keys(sizes)) delete (HTMLElement.prototype as unknown as Record<string, unknown>)[k];
    }
  });
});

describe('Sparkline', () => {
  it('draws a figure that does not move across the middle, not lying on zero', async () => {
    await mount(h(P.Sparkline, { values: [12, 12, 12], color: 1 }));
    const ys = (root.querySelector('polyline')!.getAttribute('points') ?? '').split(' ').map((p) => Number(p.split(',')[1]));
    assert.ok(ys.length === 3 && ys.every((y) => y > 10 && y < 24), ys.join(' '));
  });
});

describe('FilterBar and ChartFrame', () => {
  it('names each filter, tells a choice that cannot be shown, and reports a change', async () => {
    const picked: string[] = [];
    await mount(h(P.FilterBar, { label: 'Filtros', notice: '«Desde» es posterior a «Hasta».', filters: [
      { id: 'from', label: 'Desde', value: '3', options: [{ value: '1', label: 'ene.' }, { value: '3', label: 'mar.' }], onChange: (v: string) => picked.push(v) },
    ] }));
    const select = root.querySelector('select')!;
    assert.equal(root.querySelector(`label[for="${select.id}"]`)?.textContent, 'Desde');
    assert.equal(root.querySelector('[role="alert"]')?.textContent?.includes('posterior'), true);
    select.value = '1';
    await act(() => { select.dispatchEvent(new Event('change', { bubbles: true })); });
    assert.deepEqual(picked, ['1']);
  });

  it('switches between the chart and its numbers as a table', async () => {
    await mount(h(P.ChartFrame, {
      title: 'Ventas por mes', legend: [{ label: '2025', color: 'muted' }, { label: '2026', color: 1 }],
      table: { columns: ['Mes', '2025', '2026'], rows: [['ene.', '10 €', '12 €']] }, tableLabels: { show: 'Ver los datos', hide: 'Ver el gráfico' },
    }, h('p', { class: 'drawing' }, 'chart')));
    assert.equal(root.querySelectorAll('.ds-chart-legend li').length, 2);
    await act(() => { button(root, 'Ver los datos').click(); });
    assert.equal(root.querySelector('.drawing'), null);
    assert.deepEqual(Array.from(root.querySelectorAll('tbody tr > *')).map((c) => text(c)), ['ene.', '10 €', '12 €']);
    assert.equal(button(root, 'Ver el gráfico').getAttribute('aria-pressed'), 'true');
    // Without `numeric`, every column after the first is a figure, aligned as one.
    assert.equal(root.querySelectorAll('tbody td.ds-num').length, 2);
  });

  it('aligns as figures only the columns said to be numeric, and keeps rows that share their first cell', async () => {
    await mount(h(P.ChartFrame, {
      title: 'Hechos',
      table: { columns: ['Fecha', 'Hecho', 'Importe'], rows: [['12 mar.', 'Se firma', '10 €'], ['12 mar.', 'Se paga', '12 €']], numeric: [false, false, true] },
      tableLabels: { show: 'Ver los datos', hide: 'Ver el gráfico' },
    }, h('p', null, 'chart')));
    await act(() => { button(root, 'Ver los datos').click(); });
    assert.equal(root.querySelectorAll('tbody tr').length, 2, 'two facts on the same day are two rows');
    const [, what, amount] = Array.from(root.querySelectorAll('tbody tr:first-child > *'));
    assert.ok(!what!.classList.contains('ds-num'), 'a text column is not aligned as a figure');
    assert.ok(amount!.classList.contains('ds-num'));
    const heads = Array.from(root.querySelectorAll('thead th'));
    assert.deepEqual(heads.map((th) => th.classList.contains('ds-num')), [false, false, true]);
  });
});
