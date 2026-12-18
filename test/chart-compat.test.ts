import './web-dom.ts';
import { describe, it, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { settle } from './web-dom.ts';

/**
 * The charts a panel drew before series, stacks, a right axis and comparisons came: with the same
 * data, the same drawing, mark by mark. The fixture keeps a digest of each drawing, written from the
 * pieces as they were (`CHART_COMPAT_WRITE=1` writes it again; only when a change of drawing is
 * meant). On a failure the drawing is in the message: run the same on `main` to compare.
 */

const P = await import('../web/src/design/primitives.tsx');
const { render, h: hp } = await import('preact');
const { act } = await import('preact/test-utils');
type VNode = import('preact').VNode;
const h = hp as unknown as (type: unknown, props: unknown, ...children: unknown[]) => VNode;

const FIXTURE = new URL('./fixtures/chart-compat.json', import.meta.url);
const eur = new Intl.NumberFormat('es', { style: 'currency', currency: 'EUR', maximumFractionDigits: 0 });
const money = (n: number) => eur.format(n);
const compact = new Intl.NumberFormat('es', { notation: 'compact', maximumFractionDigits: 1 });
const months = ['ene.', 'feb.', 'mar.', 'abr.', 'may.', 'jun.', 'jul.', 'ago.', 'sept.', 'oct.', 'nov.', 'dic.'];
const NOW = [33_100, 38_200, 45_400, 50_100, 56_700, 58_800, 58_300, 41_100, 44_800, 33_400, 31_700, 14_200];
const BEFORE = [35_200, 32_000, 41_300, 41_200, 44_300, 47_800, 45_600, 37_700, 37_600, 29_600, 27_700, 16_300];
const days = Array.from({ length: 31 }, (_, i) => `${i + 1} dic.`);
const daily = days.map((_, i) => (i % 7 === 6 ? null : ((i * 37) % 11) * 180));

/** Each case: a name, the drawing, and the keys pressed on it before it is read. */
const CASES: [string, () => VNode, string[]][] = [
  ['columns, this year against the last, the running month hatched', () => h(P.ColumnChart, {
    label: 'Ventas', categories: months, format: money, formatAxis: (n: number) => compact.format(n),
    series: [{ name: '2025', values: BEFORE, color: 'muted' }, { name: '2026', values: NOW, color: 1 }],
    partial: { index: 11, label: 'dic.: en curso, hasta el 14', short: 'en curso' },
  }), []],
  ['columns, one series by day with gaps, walked to the end', () => h(P.ColumnChart, {
    label: 'Por día', categories: days, format: money, series: [{ name: 'Ventas', values: daily, color: 1 }], height: 'sm',
  }), ['ArrowRight', 'End']],
  ['columns, three measures side by side', () => h(P.ColumnChart, {
    label: 'Tres', categories: months.slice(0, 4), format: String,
    series: [{ name: 'a', values: [1, 2, 3, 4], color: 1 }, { name: 'b', values: [2, null, 1, 0], color: 2 }, { name: 'c', values: [-1, 3, 2, 1], color: 3 }],
  }), ['ArrowRight']],
  ['lines, two years, the running month dashed', () => h(P.LineChart, {
    label: 'Líneas', categories: months, format: money, formatAxis: (n: number) => compact.format(n),
    series: [{ name: '2025', values: BEFORE, color: 'muted' }, { name: '2026', values: NOW, color: 1 }],
    partial: { index: 11, label: 'dic.: en curso', short: 'en curso' },
  }), ['ArrowRight', 'ArrowRight']],
  ['lines, a position with 1 on top', () => h(P.LineChart, {
    label: 'Posición', categories: months.slice(0, 6), format: String, inverted: true, zero: false,
    series: [{ name: 'Posición', values: [4.2, 3.1, null, 2.5, 1.8, 9.8], color: 1 }], height: 'lg',
  }), []],
  ['lines, a rate whose axis fits the data, by day', () => h(P.LineChart, {
    label: 'Tasa', categories: days, format: String, zero: false,
    series: [{ name: 'Tasa', values: daily.map((v) => (v === null ? null : 50 + v / 100)), color: 2 }],
  }), []],
  ['bars by sign', () => h(P.BarChart, {
    label: 'Crecen y caen', format: (n: number) => `${n} %`, color: 'sign',
    items: [{ label: 'Librería Ámbar', value: 50.7 }, { label: 'Clínica dental del Mediterráneo y del interior', value: -7.8 }, { label: 'c', value: 0 }],
  }), ['ArrowDown']],
  ['bars of one hue', () => h(P.BarChart, {
    label: 'Por cliente', format: money, color: 3,
    items: [{ label: 'Uno', value: 91_825 }, { label: 'Dos', value: 40_000 }, { label: 'Tres', value: 1200 }],
  }), []],
];

const WIDTHS = [640, 390, 300];

const set = (w: number) => Object.defineProperty(HTMLElement.prototype, 'clientWidth', { configurable: true, get: () => w });

let root: HTMLElement;
beforeEach(() => { document.body.innerHTML = ''; root = document.createElement('div'); document.body.append(root); });

async function drawn(make: () => VNode, keys: string[], width: number): Promise<string> {
  set(width);
  try {
    await act(() => { render(make(), root); });
    await settle();
    const box = root.querySelector('.ds-chart')!;
    for (const k of keys) await act(() => { box.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true })); });
    // useId's numbers depend on how many charts were drawn before: only where they point matters.
    return root.innerHTML.replace(/P\d+-\d+/g, 'ID');
  } finally {
    delete (HTMLElement.prototype as { clientWidth?: number }).clientWidth;
    await act(() => { render(null, root); });
  }
}

describe('the charts of before draw the same with the same data', () => {
  const write = process.env.CHART_COMPAT_WRITE === '1';
  const stored = write ? {} as Record<string, string> : JSON.parse(readFileSync(FIXTURE, 'utf8')) as Record<string, string>;
  for (const [name, make, keys] of CASES) {
    for (const width of WIDTHS) {
      it(`${name}, at ${width} px`, async () => {
        const html = await drawn(make, keys, width);
        const digest = createHash('sha256').update(html).digest('hex');
        if (write) stored[`${name} @${width}`] = digest;
        else assert.equal(digest, stored[`${name} @${width}`], html);
      });
    }
  }
  if (write) it('writes the fixture', () => { writeFileSync(FIXTURE, `${JSON.stringify(stored, null, 1)}\n`); });
});
