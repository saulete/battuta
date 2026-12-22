import { OTHERS, type ChartData } from '../../../../../src/shared/pages/templates/panel/chart-data.ts';
import { plural } from '../../../../../src/shared/plural.ts';
import { bucketEnd, isChange, kindFor, lengthOf, periodKey, type AnyMeasure, type Chosen, type PageFormat, type Period, type PanelQuery, type TimeGrain, type ValueFormat, type Window } from '../../../../../src/shared/pages/templates/panel/index.ts';
import { periodLabel, timeWords, type TimeWords } from '../../../design/primitives.tsx';
import type { PageKey, Tr } from '../../i18n.ts';

/**
 * What every block of a panel is drawn with: its sources together, the tab it is in (whose source a
 * measure reads by default), the filters chosen, the words and the formats.
 */
export interface PanelCtx {
  q: PanelQuery;
  /** The source of the tab the block is in, if it has one. */
  tab?: string;
  chosen: Chosen;
  /** The page's comparison as its recipe says it (`year`, `previous`, `false`), for the blocks that do not say one. */
  compare?: unknown;
  fmt: PageFormat;
  tr: Tr;
  words: { months: string[]; monthsLong: string[]; weekdays: string[]; weekdaysShort: string[] };
  /** The sources that could not be brought up to date, by id. */
  problems: Record<string, { error: string }>;
  /** Each filtered column's name on screen («Cliente»). */
  labels: Record<string, string>;
}

/** The period a measure is drawn over: its source's, or the part both sources of a cross reach. */
export const periodOf = (c: PanelCtx, m: AnyMeasure): Period | null => c.q.periodOf(m, c.tab);

/** What a figure is compared with, under it: the same period a year before, or the days just before. */
export function vs(c: PanelCtx, m: AnyMeasure, chosen: Chosen = c.chosen): string {
  const before = c.q.windowOf(m, chosen, 'previous', c.tab);
  if (kindFor(m.period ?? chosen.period, chosen.compare ?? 'year') === 'previous') return plural(c.tr, 'pages.engine.comparePreviousOne', 'pages.engine.comparePrevious', { n: before ? lengthOf(before) : 0 });
  return c.tr('pages.engine.compareWith', { year: Number((before?.to ?? '0001').slice(0, 4)) });
}
/**
 * Whether what a figure is compared with has data on fewer than half the days its own period has: a
 * change against a period that is mostly empty misleads, so it is said and dimmed, never hidden.
 */
export function thinBefore(c: PanelCtx, m: AnyMeasure, chosen: Chosen): boolean {
  const days = (which: 'current' | 'previous') => c.q.byDay(m, chosen, c.tab, which).filter((d) => d.value !== null).length;
  const now = days('current');
  return now > 0 && days('previous') < now / 2;
}
/** The head of a chart's table of data over its first column: «Fecha» when it runs by day, week or month. */
export const categoryHead = (c: Pick<PanelCtx, 'tr'>, by: string): string =>
  c.tr(by === 'day' || by === 'week' || by === 'month' ? 'pages.engine.categoryTime' : 'pages.engine.category');
export const shown = (c: PanelCtx, v: number | null, f?: ValueFormat) => (v === null ? c.tr('pages.engine.noValue') : c.fmt.value(v, f));
/** How a measure is written: as said, else a change with its sign. */
export const formatOf = (m: AnyMeasure, f: ValueFormat | undefined): ValueFormat | undefined => f ?? (isChange(m) ? 'change' : undefined);

/** Two days as a legend says them, in the words of the time axis: «16 oct – 14 nov», with their years when they are not the same; a single day, once. */
export function rangeText(c: Pick<PanelCtx, 'tr'>, w: Window): string {
  if (w.from === w.to) return dayWords(c, w.from);
  const years = w.from.slice(0, 4) !== w.to.slice(0, 4);
  return c.tr('pages.engine.dayRange', { from: dayWords(c, w.from, years), to: dayWords(c, w.to, years) });
}

/** One day in the words of the time axis: «13 dic», with its year when asked. */
export const dayWords = (c: Pick<PanelCtx, 'tr'>, iso: string, year = false): string =>
  periodLabel(iso, 'day', timeWords((k) => c.tr(`pages.chart.${k}` as PageKey)), year);

/**
 * Sources of a chart whose days are counted in different zones: said under it, as each is crossed by
 * its own dates. The last one of another zone than the first, against the first.
 */
export function zoneNote(c: PanelCtx, measures: readonly AnyMeasure[]): string | undefined {
  const ids = measures.flatMap((m) => c.q.leaves(m).map((x) => c.q.sourceOf(x, c.tab))).filter((id): id is string => !!id);
  const zone = (id: string) => c.q.decl(id)?.time_zone || c.q.zone;
  const first = ids[0];
  const other = first ? [...ids].reverse().find((id) => zone(id) !== zone(first)) : undefined;
  if (!first || !other) return undefined;
  return c.tr('pages.engine.zoneNote', { source: sourceName(c, other), zone: zone(other), other: sourceName(c, first), otherZone: zone(first) });
}
export const keyLabel = (c: PanelCtx, k: string) => k || c.tr('pages.engine.empty');

/** The words a time axis writes with, as #/design keeps them; weeks with their year when they go over two. */
function axisWords(c: Pick<PanelCtx, 'tr'>, grain: TimeGrain, keys: readonly string[]): TimeWords {
  const words = timeWords((k) => c.tr(`pages.chart.${k}` as PageKey));
  const years = new Set(keys.map((k) => k.slice(0, 4))).size > 1;
  return grain === 'week' && years ? { ...words, week: c.tr('pages.engine.weekYear'), weekLong: words.weekLong } : words;
}

/**
 * A chart's categories: by time, each stretch's key and the axis that writes it in the reader's
 * language («15 nov», «sem 46», «T4 26»), short under the plot and whole in its table; else their
 * names. The year without a period keeps its months and days by their names, as it has always drawn them.
 */
export interface ChartAxis { categories: string[]; labels: string[]; time?: { grain: TimeGrain; words: TimeWords } }
export function axisOf(c: PanelCtx, d: ChartData, buckets?: readonly number[]): ChartAxis {
  if (d.kind !== 'time' || d.asAlways) { const labels = categoryLabels(c, d, buckets); return { categories: labels, labels }; }
  const grain = d.by as TimeGrain;
  const keys = d.keys.map((k) => periodKey(k, grain));
  const words = axisWords(c, grain, keys);
  return { categories: keys, labels: keys.map((k) => periodLabel(k, grain, words, true)), time: { grain, words } };
}

/** Each category of a chart as it is written by name: a column's value, a profile's, an age's, the year's months and days. */
export function categoryLabels(c: PanelCtx, d: ChartData, buckets?: readonly number[]): string[] {
  return d.keys.map((k, i) => {
    if (k === OTHERS) return c.tr('pages.engine.others');
    if (d.kind === 'column') return keyLabel(c, k);
    if (d.kind === 'age') {
      const b = buckets!;
      return i < b.length ? c.tr('pages.engine.ageBucket', { from: i === 0 ? 1 : b[i - 1]! + 1, to: b[i]! }) : c.tr('pages.engine.ageOver', { from: b.at(-1)! });
    }
    if (d.by === 'weekday') return c.words.weekdaysShort[Number(k)]!;
    if (d.by === 'hour') return c.tr('pages.engine.hour', { n: Number(k) });
    const month = c.words.months[Number(k.slice(5, 7)) - 1]!;
    return d.by === 'day' ? `${Number(k.slice(8, 10))} ${month}` : month;
  });
}

/**
 * The stretch still running among a chart's, from where it is on: the one its last day falls in
 * before it ends («dic.: en curso, hasta el 14»), drawn hatched. None by day, or out of date order.
 */
export function partialOf(c: PanelCtx, d: ChartData, last: string | null): { index: number; label: string; short: string } | undefined {
  const w: Window | null = d.window;
  if (d.kind !== 'time' || d.by === 'day' || !w || w.to < w.from) return undefined;
  const grain = d.by as TimeGrain;
  const index = d.keys.findIndex((k) => k <= w.to && bucketEnd(k, grain) >= w.to);
  if (index < 0 || bucketEnd(d.keys[index]!, grain) === w.to || d.keys.some((k, i) => i > 0 && k < d.keys[i - 1]!)) return undefined;
  const keys = d.keys.map((k) => periodKey(k, grain));
  const label = d.asAlways ? c.words.months[Number(d.keys[index]!.slice(5, 7)) - 1]! : periodLabel(keys[index]!, grain, axisWords(c, grain, keys));
  const day = Number(w.to.slice(8, 10));
  return {
    index,
    label: w.to === last ? c.tr('pages.engine.running', { month: label, day }) : c.tr('pages.engine.until', { label, day }),
    short: w.to === last ? c.tr('pages.engine.runningShort') : c.tr('pages.engine.untilShort', { day }),
  };
}

/** A source's name as the page says it («Web · Analytics»), or its id. */
export function sourceName(c: Pick<PanelCtx, 'q'>, id: string): string {
  const s = c.q.decl(id);
  if (!s) return id;
  return [s.label, s.system].filter(Boolean).join(' · ') || s.id;
}

/** Filters by their names on screen: «Cliente», «Zona». */
export const filterNames = (c: Pick<PanelCtx, 'labels'>, columns: readonly string[]): string => columns.map((col) => `«${c.labels[col] ?? col}»`).join(', ');

/** A calendar date as the page writes it: «28 jul. 2026». */
export const dayText = (c: Pick<PanelCtx, 'words'>, iso: string) => `${Number(iso.slice(8, 10))} ${c.words.months[Number(iso.slice(5, 7)) - 1]} ${iso.slice(0, 4)}`;
