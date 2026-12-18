import type { VNode } from 'preact';
import { AreaChart, BarChart, ChartFrame, ColumnChart, EmptyNotice, LineChart, nthColor, seriesLegend, type ChartSeries } from '../../../design/primitives.tsx';
import { kindFor, previousOf, type ChartBlock, type CompareKind, type Compared, type ValueFormat, type Window } from '../../../../../src/shared/pages/templates/panel/index.ts';
import { OTHERS } from '../../../../../src/shared/pages/templates/panel/chart-data.ts';
import { seriesData, type SeriesValues } from '../../../../../src/shared/pages/templates/panel/chart-series.ts';
import { axisOf, categoryHead, dayWords, keyLabel, partialOf, rangeText, shown, sourceName, type PanelCtx } from './context.ts';

/**
 * A chart of several series: its own, its measure split by a column, or one measure as an area or a
 * pile. Each series in its colour of the palette («Otros» in grey), read on the left axis or the
 * right one, with the period it is compared with in its own hue, dashed or as a mark, and a legend
 * that says each axis in words when there are two.
 */

export type SeriesForm = 'columns' | 'lines' | 'area' | 'bars';

/** The days a chart's series are compared with: as many just before, or a year before. */
function beforeOf(w: Window, kind: CompareKind): Window {
  return previousOf({ from: w.from, to: w.to }, { last: w.to, today: w.to }, kind);
}

/** Figures added up; none when every one is missing. */
const total = (xs: readonly (number | null)[]): number | null => (xs.every((x) => x === null) ? null : xs.reduce<number>((t, x) => t + (x ?? 0), 0));

export function SeriesChart({ b, c, cmp, notes }: { b: ChartBlock; c: PanelCtx; cmp: Compared | null; notes: (sameDays: boolean, cmp: Compared | null) => string | undefined }): VNode {
  const tr = c.tr;
  const d = seriesData(c.q, b, c.chosen, c.tab, cmp);
  const axis = axisOf(c, { ...d, now: [], before: null }, b.buckets);
  // Sources ending on different days: where the chart ends, and why.
  const end = d.cut ? tr('pages.engine.commonEnd', { day: dayWords(c, d.cut.to), source: sourceName(c, d.cut.source) }) : undefined;
  const note = [notes(!!d.sameDays && d.series.some((s) => s.before), d.series.some((s) => s.before) ? cmp : null), end].filter(Boolean).join(' ') || undefined;
  const frame = {
    title: b.title, subtitle: b.subtitle, note, span: b.span ?? 'wide',
    tableLabels: { show: tr('pages.engine.showTable'), hide: tr('pages.engine.showChart') },
  } as const;
  if (!d.series.some((s) => s.values.some((v) => v !== null))) return <ChartFrame {...frame}><EmptyNotice status>{tr('pages.engine.noData')}</EmptyNotice></ChartFrame>;
  const one = d.series.length === 1;
  // «previous» over the year by months is the year before.
  const kind = cmp ? kindFor(c.chosen.period, cmp.kind) : null;
  const prev = kind && d.window && d.window.from <= d.window.to ? beforeOf(d.window, kind) : null;
  const when = (w: Window) => (kind === 'previous' ? rangeText(c, w) : w.to.slice(0, 4));
  const nameOf = (s: SeriesValues) => (s.key === OTHERS ? tr('pages.engine.others') : s.key !== undefined ? keyLabel(c, s.key) : s.label);
  // One series compared is named by its days, as a chart of one measure; several, each by its name.
  const named = d.series.map((s) => (one && prev && d.window ? when(d.window) : nameOf(s)));
  const beforeName = (s: SeriesValues, i: number) => (one ? when(prev!) : `${named[i]} (${when(prev!)})`);
  const colorOf = (s: SeriesValues, i: number) => (s.key === OTHERS ? 'muted' as const : nthColor(i));
  const right = d.series.some((s) => s.axis === 'right');
  const side = (s: SeriesValues) => (s.axis === 'right' ? { axis: 'right' as const } : {});
  const mains: ChartSeries[] = d.series.map((s, i) => ({ name: named[i]!, values: s.values, color: colorOf(s, i), ...side(s) }));
  // A pile is compared by its total: one series, the sum of its parts before; else each series its own.
  const pile = !!b.stacked && !one;
  const withBefore = prev ? d.series.filter((s) => s.before) : [];
  const befores: ChartSeries[] = !withBefore.length ? []
    : pile ? [{ name: tr('pages.chart.pileBefore', { when: when(prev!) }), values: d.keys.map((_, i) => total(withBefore.map((s) => s.before![i] ?? null))), color: 'muted', compare: true }]
      : d.series.flatMap((s, i) => (s.before ? [{ name: beforeName(s, i), values: s.before, color: colorOf(s, i), compare: true, ...side(s) }] : []));
  const series = [...mains, ...befores];
  const formats: (ValueFormat | undefined)[] = [...d.series.map((s) => s.format), ...(pile ? withBefore.slice(0, 1) : withBefore).map((s) => s.format)];
  const leftFormat = d.series.find((s) => s.axis !== 'right')?.format ?? b.format;
  const rightFormat = d.series.find((s) => s.axis === 'right')?.format;
  const fmt = (n: number) => c.fmt.value(n, leftFormat);
  const ax = (n: number) => c.fmt.axis(n, leftFormat);
  const rightAxis = right ? { format: (n: number) => c.fmt.value(n, rightFormat), formatAxis: (n: number) => c.fmt.axis(n, rightFormat) } : undefined;
  const form = b.form as SeriesForm;
  const legend = series.length > 1 ? seriesLegend(series, form, right ? { left: tr('pages.chart.axisLeft'), right: tr('pages.chart.axisRight') } : undefined) : undefined;
  const table = {
    columns: [categoryHead(c, b.by), ...series.map((s) => s.name)],
    rows: axis.labels.map((cat, i) => [cat, ...series.map((s, k) => shown(c, s.values[i] ?? null, formats[k] ?? b.format))]),
  };
  // A stretch still running ends on the chart's last day, the same for every series.
  const partial = partialOf(c, { ...d, now: d.series[0]!.values, before: null }, d.last);
  const label = tr('pages.engine.chartHint', { title: b.title });
  const common = { label, categories: axis.categories, series, format: fmt, formatAxis: ax, partial, time: axis.time, inverted: b.inverted, right: rightAxis };
  let drawing: VNode;
  if (form === 'bars') drawing = <BarChart label={label} categories={axis.labels} series={series} format={fmt} stacked={b.stacked} inverted={b.inverted} />;
  else if (form === 'area') drawing = <AreaChart {...common} stacked={b.stacked} />;
  else if (form === 'lines') drawing = <LineChart {...common} zero={b.inverted ? false : leftFormat === 'percent' ? true : undefined} />;
  else drawing = <ColumnChart {...common} stacked={b.stacked} />;
  return <ChartFrame {...frame} legend={legend} table={table}>{drawing}</ChartFrame>;
}
