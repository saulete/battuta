import { AGE_BUCKETS, type ChartBlock, type ChartSort } from './rules.ts';
import { bucketEnd, isGrain, type TimeGrain } from './buckets.ts';
import type { Measure } from './measure.ts';
import type { PanelQuery, TimeBy } from './panel-query.ts';
import { addDays, isYear, kindFor, lengthOf, yearBefore, type PeriodSpec, type Window } from './period.ts';
import type { Chosen, Group } from './query.ts';
import { comparedBy, type Compared } from './compare.ts';

/**
 * What a chart of a panel shows, before it is drawn: its categories in order (stretches of time, a
 * profile, a column's values or how late a date is), its figures, the ones it is compared with, and
 * «Others» after the ones a chart by a column shows. The same in Battuta's box and a downloaded file.
 */

/** The key of «Others»: no value of a column can be it. */
export const OTHERS = '\u0000others';

export interface ChartData {
  kind: 'time' | 'profile' | 'column' | 'age';
  /** By time, the stretch's grain; by a profile, `weekday` or `hour`. */
  by: TimeBy | 'column' | 'age';
  /** Each category: a stretch's first day, a profile's index, a column's value, an age bucket's index; `OTHERS` last when there are. */
  keys: string[];
  now: (number | null)[];
  before: (number | null)[] | null;
  /** The days the figures are taken over (by time: also the axis). */
  window: Window | null;
  /** The year without a period, by month or by day: its categories by their names, as a panel has always drawn them. */
  asAlways?: boolean;
  /** Some stretch is cut by the period (a week begun before it): each is compared with as many days, said under the chart. */
  sameDays?: boolean;
}

/** The filters chosen, with a block's own period when it has one. */
export const scoped = (chosen: Chosen, period: PeriodSpec | undefined): Chosen => (period === undefined ? chosen : { ...chosen, period });

const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });

/** A column's groups in the order asked: by value (largest first), by name, by their earliest day or as their source has them. */
export function sortGroups(groups: readonly Group[], sort: ChartSort | undefined): Group[] {
  // Unsaid, as the query gives them: largest first, ties by name.
  if (!sort) return [...groups];
  const by = sort?.by ?? 'value';
  const desc = sort?.desc ?? by === 'value';
  const cmp: Record<ChartSort['by'], (a: Group, b: Group) => number> = {
    value: (a, b) => a.value - b.value || collator.compare(b.key, a.key),
    label: (a, b) => collator.compare(a.key, b.key),
    date: (a, b) => (a.first ?? '9999').localeCompare(b.first ?? '9999') || collator.compare(a.key, b.key),
    source: (a, b) => a.at - b.at,
  };
  return [...groups].sort((a, b) => (desc ? -1 : 1) * cmp[by](a, b));
}

/** Indexes of a timeline in the order asked: by date unless said, by value largest first. */
function timeOrder(values: readonly (number | null)[], sort: ChartSort | undefined): number[] {
  const idx = values.map((_, i) => i);
  if (!sort || sort.by !== 'value') return sort?.desc ? idx.reverse() : idx;
  const desc = sort.desc ?? true;
  return idx.sort((a, b) => (desc ? -1 : 1) * ((values[a] ?? -Infinity) - (values[b] ?? -Infinity)) || a - b);
}

/**
 * What each stretch of a timeline is compared with: the same days moved back (as many days as the
 * period, or a year), so a week the period cuts to two days is compared with two days, never by place
 * with a whole week. `cut`: some stretch was.
 */
function sameDaysBefore(q: PanelQuery, m: ChartBlock['measure'], grain: TimeGrain, keys: readonly string[], c: Chosen, tab: string | undefined): { values: (number | null)[]; cut: boolean } {
  const now = q.windowOf(m, c, 'current', tab);
  const prev = q.windowOf(m, c, 'previous', tab);
  if (!now || !prev) return { values: keys.map(() => null), cut: false };
  const gap = lengthOf({ from: prev.from, to: now.from }) - 1;
  const kind = kindFor(m.period ?? c.period, c.compare ?? 'year');
  const back = (d: string) => (kind === 'previous' ? addDays(d, -gap) : yearBefore(d));
  // The days asked are already the measure's own (its period, its shift): it is not moved again.
  const bare = { ...m, period: undefined, shift: undefined } as ChartBlock['measure'];
  let cut = false;
  const values = keys.map((k) => {
    const end = bucketEnd(k, grain);
    const from = k < now.from ? now.from : k;
    const to = end > now.to ? now.to : end;
    if (from > to) return null;
    if (from !== k || to !== end) cut = true;
    return q.value(bare, { ...c, period: { from: back(from), to: back(to) } }, 'current', tab);
  });
  return { values, cut };
}

/**
 * A chart's categories and figures for one measure, and what it is compared with: by day only when
 * a kind was said (a `true` alone by day draws none, as it never has); by age, never.
 */
export function chartData(q: PanelQuery, b: ChartBlock, m: ChartBlock['measure'], chosen: Chosen, tab: string | undefined, cmp: Compared | null): ChartData {
  const c = comparedBy(scoped(chosen, b.period), cmp);
  const compare = !!cmp;
  const window = q.windowOf(m, c, 'current', tab);
  if (b.by === 'age') {
    const buckets = b.buckets ?? [...AGE_BUCKETS];
    const now = q.byAge(m as Measure, b.column!, buckets, c, tab);
    return { kind: 'age', by: 'age', keys: now.map((_, i) => String(i)), now, before: null, window };
  }
  if (b.by === 'column') {
    const sorted = sortGroups(q.groups(m, b.column!, c, 'current', tab), b.sort);
    const shown = sorted.slice(0, b.limit ?? 12);
    const prev = compare ? new Map(q.byColumn(m, b.column!, c, 'previous', tab).map((g) => [g.key, g.value])) : null;
    const keys = shown.map((g) => g.key);
    const now: (number | null)[] = shown.map((g) => g.value);
    const before = prev ? keys.map((k) => prev.get(k) ?? null) : null;
    if (b.others && sorted.length > shown.length) {
      keys.push(OTHERS);
      now.push(q.others(m, b.column!, shown.map((g) => g.key), c, 'current', tab));
      before?.push(q.others(m, b.column!, shown.map((g) => g.key), c, 'previous', tab));
    }
    return { kind: 'column', by: 'column', keys, now, before, window };
  }
  const by = b.by as TimeBy;
  const t = q.timeline(m, by, c, 'current', tab);
  // By month of the year, the months chosen even when the source has nothing to show.
  const now = by === 'month' ? q.byMonth(m, c, 'current', tab) : t.values;
  const keys = t.keys.length || !now.length ? t.keys : now.map((_, i) => `0000-${String(c.from + i).padStart(2, '0')}-01`);
  const drawsBefore = compare && (by !== 'day' || cmp!.said);
  // The year by months as always; the other stretches longer than a day by the same days before them.
  const months = by === 'month' && isYear(c.period);
  const aligned = drawsBefore && isGrain(by) && by !== 'day' && !months ? sameDaysBefore(q, m, by, t.keys, c, tab) : null;
  const before = !drawsBefore ? null : aligned ? aligned.values : months ? q.byMonth(m, c, 'previous', tab) : q.timeline(m, by, c, 'previous', tab).values;
  const order = timeOrder(now, b.sort);
  return {
    kind: isGrain(by) ? 'time' : 'profile', by, window, ...((months || by === 'day') && isYear(c.period) ? { asAlways: true } : {}), ...(aligned ? { sameDays: aligned.cut } : {}),
    keys: order.map((i) => keys[i]!), now: order.map((i) => now[i] ?? null), before: before ? order.map((i) => before[i] ?? null) : null,
  };
}

/** The stretch a timeline's key is of, when it is one. */
export const grainOf = (d: ChartData): TimeGrain | null => (d.kind === 'time' ? d.by as TimeGrain : null);
