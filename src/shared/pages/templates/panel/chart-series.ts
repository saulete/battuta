import { chartData, OTHERS, scoped, type ChartData } from './chart-data.ts';
import { comparedBy, type Compared } from './compare.ts';
import type { ValueFormat } from './formats.ts';
import { isCross, wheres, type AnyMeasure, type Where } from './measure.ts';
import type { PanelQuery } from './panel-query.ts';
import { isYear } from './period.ts';
import type { Chosen } from './query.ts';
import type { ChartBlock } from './rules.ts';

/**
 * The series of a chart, before they are drawn: its own (each its measure, the rows it keeps, its
 * format and axis), its measure split by a column into one series per value (the largest first, the
 * rest as «Others»), or its one measure. Several are taken over the days all their sources reach, so
 * day 1 is the same day in each; each with the period it is compared with, day by day.
 */

/** A split shows its five largest values unless it says, and «Others» makes six. */
export const SPLIT_LIMIT = 5;

export interface SeriesSpec { label: string; measure: AnyMeasure; axis: 'left' | 'right'; format?: ValueFormat; key?: string }
export interface SeriesValues extends SeriesSpec { values: (number | null)[]; before: (number | null)[] | null }
export interface SeriesChartData extends Omit<ChartData, 'now' | 'before'> {
  series: SeriesValues[];
  /** The last day with data of every series: where a stretch still running ends. */
  last: string | null;
  /** Several sources ending on different days: the chart ends on the earlier one, of this source. */
  cut?: { to: string; source: string };
}

/** A measure keeping only some rows too: a series\'s `where`, a value of a split. */
const keeping = (m: AnyMeasure, where: readonly Where[]): AnyMeasure => (isCross(m) || !where.length ? m : { ...m, where: [...(m.where ?? []), ...where] });

/** What a chart draws: its series, its measure split by a column, or its one measure. */
export function seriesOf(q: PanelQuery, b: ChartBlock, chosen: Chosen, tab: string | undefined): SeriesSpec[] {
  if (Array.isArray(b.series)) return b.series.map((s) => ({ label: s.label, measure: keeping(s.measure, wheres(s.where)), axis: s.axis ?? 'left', format: s.format ?? b.format }));
  if (b.split && !isCross(b.measure)) {
    const { column } = b.split;
    const groups = q.groups(b.measure, column, chosen, 'current', tab);
    const top = groups.slice(0, b.split.limit ?? SPLIT_LIMIT);
    const out: SeriesSpec[] = top.map((g) => ({ label: g.key, key: g.key, measure: keeping(b.measure, [{ column, is: g.key }]), axis: 'left', format: b.format }));
    if (b.split.others && groups.length > top.length) {
      out.push({ label: OTHERS, key: OTHERS, measure: keeping(b.measure, top.map((g) => ({ column, not: g.key }))), axis: 'left', format: b.format });
    }
    return out;
  }
  return [{ label: b.title, measure: b.measure, axis: 'left', format: b.format }];
}

/** Every series of a chart over the same categories, and what each is compared with. */
export function seriesData(q: PanelQuery, b: ChartBlock, chosen: Chosen, tab: string | undefined, cmp: Compared | null): SeriesChartData {
  let c = comparedBy(scoped(chosen, b.period), cmp);
  const specs = seriesOf(q, b, c, tab);
  const lasts = specs.map((s) => q.periodOf(s.measure, tab)?.last ?? null).filter((d): d is string => !!d);
  const last = lasts.length ? lasts.reduce((a, d) => (d < a ? d : a)) : null;
  let cut: SeriesChartData['cut'];
  // Several series over the days all of them reach; the year by months, each its own as always.
  if (specs.length > 1 && !isYear(c.period)) {
    const w = q.windowOfAll(specs.map((s) => s.measure), c, tab);
    if (w) {
      if (specs.some((s) => (q.windowOf(s.measure, c, 'current', tab)?.to ?? '') > w.to)) cut = { to: w.to, source: earliest(q, specs, tab) };
      c = { ...c, period: { from: w.from, to: w.to } };
    }
  }
  const block = { ...b, period: undefined };
  const first = chartData(q, block, specs[0]!.measure, c, tab, cmp);
  const { now: _now, before: _before, ...shape } = first;
  const series: SeriesValues[] = [{ ...specs[0]!, values: first.now, before: first.before }];
  // The others by their own dates, each placed on the first's: in order of value, the first's order.
  const unsorted = { ...block, sort: undefined };
  for (const s of specs.slice(1)) {
    if (first.kind !== 'column') {
      const d = chartData(q, unsorted, s.measure, c, tab, cmp);
      const at = new Map(d.keys.map((k, i) => [k, i]));
      const place = (xs: readonly (number | null)[]) => first.keys.map((k) => { const i = at.get(k); return i === undefined ? null : xs[i] ?? null; });
      series.push({ ...s, values: place(d.now), before: d.before ? place(d.before) : null });
      if (d.sameDays) shape.sameDays = true;
      continue;
    }
    // By a column, the categories of the first series, each with this one\'s figure.
    const col = b.column!;
    const shown = first.keys.filter((k) => k !== OTHERS);
    const at = (which: 'current' | 'previous') => {
      const by = new Map(q.groups(s.measure, col, comparedBy(c, cmp), which, tab).map((g) => [g.key, g.value]));
      return first.keys.map((k) => (k === OTHERS ? q.others(s.measure, col, shown, comparedBy(c, cmp), which, tab) : by.get(k) ?? null));
    };
    series.push({ ...s, values: at('current'), before: first.before ? at('previous') : null });
  }
  return { ...shape, series, last, ...(cut ? { cut } : {}) };
}

/** The source whose data ends first among a chart's series. */
function earliest(q: PanelQuery, specs: readonly SeriesSpec[], tab: string | undefined): string {
  let best: { id: string; last: string } | null = null;
  for (const m of specs.flatMap((s) => q.leaves(s.measure))) {
    const id = q.sourceOf(m, tab);
    const last = q.periodOf(m, tab)?.last;
    if (id && last && (!best || last < best.last)) best = { id, last };
  }
  return best?.id ?? '';
}
