import { isObj, knownTimeZone } from '../../check.ts';
import { sourceData, sourcesOf, type SourceDecl } from '../../sources/index.ts';
import type { PageData } from '../../types.ts';
import { bucketEnd, bucketsOf, isGrain, type Profile, type TimeGrain } from './buckets.ts';
import { crossOf, isCross, type AnyMeasure, type Cross, type Measure } from './measure.ts';
import { addDays, isYear, lengthOf, previousOf, shiftDay, shifted, windowOf, type PeriodRef, type PeriodSpec, type Window } from './period.ts';
import { SheetQuery, periodOf, type Chosen, type Group, type Period, type Span } from './query.ts';

/**
 * A panel's sources together: each one's rows behind its own `SheetQuery`, and what crosses them. A
 * measure is taken over its period counted from its own source's last day; a cross over the stretch
 * all of its sources reach, so no month is divided by part of one. Each source's days are its own
 * dates, in the zone it counts them in: two zones are crossed day by day by their dates. A filter applies to the sources
 * that have its column; a cross it would bend on one side only gives no number.
 */

export type Which = 'current' | 'previous';
/** Where a day of a chart falls for one side of a cross: moved back by its `shift`, or into its own period. */
type DayMap = (day: string) => string;

/**
 * How one side of a cross moves the days of the whole: its own period, by as many days as its window
 * starts from the whole's; its shift, by its months or days (a month's last day to the last of the
 * other); else as the part it is in. Null: the same days.
 */
function dayMap(x: AnyMeasure, inside: DayMap | null, top: Window | null, own: Window | null): DayMap | null {
  if (x.period !== undefined && top && own) {
    const gap = lengthOf({ from: top.from, to: own.from }) - 1;
    const back = own.from < top.from ? -(lengthOf({ from: own.from, to: top.from }) - 1) : gap;
    return back === 0 ? null : (d) => addDays(d, back);
  }
  if (x.shift !== undefined) return (d) => shiftDay(inside ? inside(d) : d, x.shift!);
  return inside;
}
/** What a chart groups by in time: a stretch of the calendar, or a profile that repeats. */
export type TimeBy = TimeGrain | Profile;

export class PanelQuery {
  readonly sources: readonly SourceDecl[];
  /** The page's zone: where «today» is for a source read at an instant. */
  readonly zone: string;
  private readonly qs = new Map<string, SheetQuery>();
  private readonly data: PageData;

  constructor(recipe: unknown, data: PageData) {
    this.data = data;
    this.sources = sourcesOf(recipe);
    const z = isObj(recipe) ? recipe.time_zone : undefined;
    this.zone = typeof z === 'string' && knownTimeZone(z) ? z : 'UTC';
    for (const s of this.sources) {
      const rows = sourceData(data, s.id);
      if (!rows) continue;
      const rates = Object.fromEntries(Object.entries(s.units ?? {}).filter(([, u]) => u?.vat === 'included' && typeof u.vat_rate === 'number').map(([c, u]) => [c, u.vat_rate!]));
      this.qs.set(s.id, new SheetQuery(rows, s.date, rates));
    }
  }

  q(id: string | null | undefined): SheetQuery | null {
    return id ? this.qs.get(id) ?? null : null;
  }

  decl(id: string | null | undefined): SourceDecl | undefined {
    return this.sources.find((s) => s.id === id);
  }

  /** The source a measure reads: its own, its tab's, or the panel's only one. */
  sourceOf(m: Measure, tab?: string): string | null {
    return m.source ?? tab ?? (this.sources.length === 1 ? this.sources[0]!.id : null);
  }

  /** Every single measure in a measure or a cross, in order. */
  leaves(m: AnyMeasure): Measure[] {
    return isCross(m) ? [...this.leaves(m.a), ...this.leaves(m.b)] : [m];
  }

  /** The first source with dates: the one whose months a panel's filter offers, and the Resumen's year. */
  primary(): string | null {
    return this.sources.find((s) => this.qs.get(s.id)?.last())?.id ?? null;
  }

  period(id?: string | null): Period | null {
    return this.q(id ?? this.primary())?.period() ?? null;
  }

  /**
   * The day a source was read, in the zone it counts its days in (its own, or the page's): «today»
   * for how late a date is, and for a period up to today, so «yesterday» is never a day it has half.
   */
  today(id: string): string {
    const at = sourceData(this.data, id)?.origin.readAt;
    const t = at ? Date.parse(at) : NaN;
    if (!Number.isFinite(t)) return this.period(id)?.last ?? '1970-01-01';
    const zone = this.decl(id)?.time_zone;
    return new Intl.DateTimeFormat('en-CA', { timeZone: zone && knownTimeZone(zone) ? zone : this.zone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(t));
  }

  /**
   * What a measure's period is counted from: the earliest last day of its sources (the stretch all of
   * them reach) and the earliest day they were read. None when one of them has no dated rows.
   */
  ref(m: AnyMeasure | readonly AnyMeasure[], chosen: Chosen, tab?: string): PeriodRef | null {
    const ids = (Array.isArray(m) ? m : [m]).flatMap((x) => this.leaves(x)).map((x) => this.sourceOf(x, tab));
    let last = '';
    let today = '';
    for (const id of ids) {
      const l = this.q(id)?.last();
      if (!l) return null;
      const t = this.today(id!);
      if (!last || l < last) last = l;
      if (!today || t < today) today = t;
    }
    return last ? { last, today, ...(isYear(chosen.period) ? { months: { from: chosen.from, to: chosen.to } } : {}) } : null;
  }

  /** The window a measure is taken over, now or in what it is compared with: its own period, moved by its shift. */
  windowOf(m: AnyMeasure, chosen: Chosen, which: Which = 'current', tab?: string): Window | null {
    const ref = this.ref(m, chosen, tab);
    return ref ? this.nodeWindow(m, ref, chosen, which, null) : null;
  }

  /** The days several measures are drawn over together (the series of a chart): the stretch all their sources reach. */
  windowOfAll(ms: readonly AnyMeasure[], chosen: Chosen, tab?: string): Window | null {
    const ref = this.ref(ms, chosen, tab);
    return ref ? windowOf(chosen.period, ref) : null;
  }

  /**
   * The window of one part of a measure: of a period of its own (counted from the whole measure's
   * days), else the one it is inside of, else its block's or the person's; then moved back by its `shift`.
   */
  private nodeWindow(m: AnyMeasure, ref: PeriodRef, chosen: Chosen, which: Which, inside: Window | null): Window {
    const p = m.period ?? chosen.period;
    const w = inside && m.period === undefined ? inside
      : which === 'current' ? windowOf(p, ref) : previousOf(p, ref, chosen.compare ?? 'year');
    return shifted(w, m.shift);
  }

  /** The period of a measure as the year it has always been: its last day, its year, its month running. */
  periodOf(m: AnyMeasure, tab?: string): Period | null {
    const ref = this.ref(m, { choice: {}, from: 1, to: 12 }, tab);
    return ref ? periodOf(ref.last) : null;
  }

  /** The filters chosen whose column a source does not have: they leave it whole. */
  ignoredFilters(id: string, chosen: Chosen): string[] {
    const q = this.q(id);
    return Object.entries(chosen.choice).filter(([c, v]) => v !== null && q && !q.has(c)).map(([c]) => c);
  }

  /** The filters chosen that apply to some sources of a cross and not to others. */
  oneSided(m: Cross, chosen: Chosen, tab?: string): string[] {
    const qs = this.leaves(m).map((x) => this.q(this.sourceOf(x, tab)));
    if (qs.some((q) => !q)) return [];
    return Object.entries(chosen.choice).filter(([c, v]) => v !== null && qs.some((q) => q!.has(c)) && qs.some((q) => !q!.has(c))).map(([c]) => c);
  }

  /** The values of a column in every source that has it: what a filter offers. */
  values(column: string): string[] {
    const all = new Set<string>();
    for (const q of this.qs.values()) for (const v of q.values(column)) all.add(v);
    return [...all].sort((a, b) => a.localeCompare(b));
  }

  /** The rows a single measure reads: of its window, all of a source without dates (none before it). */
  private rowsOf(x: Measure, chosen: Chosen, which: Which, w: Window | null, tab?: string): { q: SheetQuery; span: Span; rows: ReturnType<SheetQuery['rows']> } | null {
    const q = this.q(this.sourceOf(x, tab));
    if (!q) return null;
    const span: Span = !q.dated() ? (which === 'current' ? 'all' : null) : w;
    return { q, span, rows: q.rows(chosen.choice, span) };
  }

  /**
   * A measure or a cross, each single measure of its own source over its window: the measure's, or a
   * side's own period or shift (this month against the one before, a year ago).
   */
  private over<T>(m: AnyMeasure, chosen: Chosen, which: Which, tab: string | undefined, leaf: (x: Measure, w: Window | null, map: DayMap | null) => T, join: (op: Cross['op'], a: T, b: T) => T, w = this.windowOf(m, chosen, which, tab), ref = this.ref(m, chosen, tab), map: DayMap | null = null, top = w): T {
    if (!isCross(m)) return leaf(m, w, map);
    const side = (x: AnyMeasure) => {
      const xw = ref ? this.nodeWindow(x, ref, chosen, which, w) : w;
      return this.over(x, chosen, which, tab, leaf, join, xw, ref, dayMap(x, map, top, xw), top);
    };
    return join(m.op, side(m.a), side(m.b));
  }

  value(m: AnyMeasure, chosen: Chosen, which: Which = 'current', tab?: string): number | null {
    if (isCross(m) && this.oneSided(m, chosen, tab).length) return null;
    return this.over<number | null>(m, chosen, which, tab, (x, w) => {
      const got = this.rowsOf(x, chosen, which, w, tab);
      return got ? got.q.measure(got.rows, x) : null;
    }, (op, a, b) => crossOf(op, a, b));
  }

  /**
   * The measure in each stretch of time of its window (by day up to its last day; by month the months
   * chosen), or by weekday or hour. `keys`: each stretch's first day, or the profile's 0 to 6 or 23.
   */
  timeline(m: AnyMeasure, by: TimeBy, chosen: Chosen, which: Which = 'current', tab?: string): { keys: string[]; values: (number | null)[] } {
    const w = this.windowOf(m, chosen, which, tab);
    const keys = isGrain(by) ? (w ? bucketsOf(w, by) : []) : Array.from({ length: by === 'weekday' ? 7 : 24 }, (_, i) => String(i));
    const none = keys.map(() => null);
    if (isCross(m) && this.oneSided(m, chosen, tab).length) return { keys, values: none };
    const values = this.over<(number | null)[]>(m, chosen, which, tab, (x, lw, map) => {
      const got = this.rowsOf(x, chosen, which, lw, tab);
      if (!got) return none;
      if (!isGrain(by)) return got.q.byProfile(got.rows, x, by);
      if (!map || !w) return got.q.byStretch(got.rows, x, by, lw ? bucketsOf(lw, by) : keys);
      // A side moved back or of its own period: each stretch against the same days of its own, never by place.
      return keys.map((k) => {
        const end = bucketEnd(k, by);
        const from = k < w.from ? w.from : k;
        const to = end > w.to ? w.to : end;
        return from > to ? null : got.q.measure(got.q.rows(chosen.choice, { from: map(from), to: map(to) }), x);
      });
    }, (op, a, b) => keys.map((_, i) => crossOf(op, a[i] ?? null, b[i] ?? null)), w);
    return { keys, values };
  }

  byMonth(m: AnyMeasure, chosen: Chosen, which: Which = 'current', tab?: string): (number | null)[] {
    const t = this.timeline(m, 'month', chosen, which, tab);
    // A source with nothing to show still has the months chosen, each empty.
    if (!t.keys.length && isYear(chosen.period)) return Array.from({ length: Math.max(0, chosen.to - chosen.from + 1) }, () => null);
    return t.values;
  }

  byWeekday(m: AnyMeasure, chosen: Chosen, which: Which = 'current', tab?: string): (number | null)[] {
    return this.timeline(m, 'weekday', chosen, which, tab).values;
  }

  /** Every day of the period, up to its last day, with its measure (none: null). */
  byDay(m: AnyMeasure, chosen: Chosen, tab?: string, which: Which = 'current'): { date: string; value: number | null }[] {
    const t = this.timeline(m, 'day', chosen, which, tab);
    return t.keys.map((date, i) => ({ date, value: t.values[i] ?? null }));
  }

  /** The measure by the values of a column (of every source, for a cross), largest first, with each group's earliest day and place. */
  groups(m: AnyMeasure, column: string, chosen: Chosen, which: Which = 'current', tab?: string): Group[] {
    if (isCross(m) && this.oneSided(m, chosen, tab).length) return [];
    const all = this.over<Group[]>(m, chosen, which, tab, (x, w) => {
      const got = this.rowsOf(x, chosen, which, w, tab);
      return got ? got.q.byColumn(got.rows, column, x) : [];
    }, (op, a, b) => {
      const other = new Map(b.map((g) => [g.key, g.value]));
      return a.map((g) => ({ ...g, value: crossOf(op, g.value, other.get(g.key) ?? null) })).filter((g): g is Group => g.value !== null);
    });
    return all.sort((x, y) => y.value - x.value || x.key.localeCompare(y.key));
  }

  /** The measure by the values of a column, largest first. */
  byColumn(m: AnyMeasure, column: string, chosen: Chosen, which: Which = 'current', tab?: string): { key: string; value: number }[] {
    return this.groups(m, column, chosen, which, tab).map((g) => ({ key: g.key, value: g.value }));
  }

  /** One value of a column, measured: a row of a table whose other columns read other sources. */
  valueAt(m: AnyMeasure, column: string, key: string, chosen: Chosen, which: Which = 'current', tab?: string): number | null {
    return this.value(m, { ...chosen, choice: { ...chosen.choice, [column]: key } }, which, tab);
  }

  /** The measure over every value of a column but some: «Others», after the ones a chart shows. */
  others(m: AnyMeasure, column: string, shown: readonly string[], chosen: Chosen, which: Which = 'current', tab?: string): number | null {
    if (isCross(m) && this.oneSided(m, chosen, tab).length) return null;
    const out = new Set(shown);
    return this.over<number | null>(m, chosen, which, tab, (x, w) => {
      const got = this.rowsOf(x, chosen, which, w, tab);
      if (!got) return null;
      const i = got.q.columnIndex(column);
      if (i < 0) return null;
      const rest = got.rows.filter((r) => !out.has(r[i] === null || r[i] === '' ? '' : String(r[i])));
      return rest.length ? got.q.measure(rest, x) : null;
    }, (op, a, b) => crossOf(op, a, b));
  }

  byAge(m: Measure, column: string, buckets: readonly number[], chosen: Chosen, tab?: string): (number | null)[] {
    const id = this.sourceOf(m, tab);
    const got = this.rowsOf(m, chosen, 'current', this.windowOf(m, chosen, 'current', tab), tab);
    return got ? got.q.byAge(got.rows, m, column, buckets, this.today(id!)) : buckets.map(() => null).concat(null);
  }

  /** The rows of a list: those of its source's period that its `where` keeps. */
  listed(m: Measure, chosen: Chosen, tab?: string): ReturnType<SheetQuery['rows']> {
    const got = this.rowsOf(m, chosen, 'current', this.windowOf(m, chosen, 'current', tab), tab);
    return got ? got.q.listed(chosen, m.where, got.span) : [];
  }
}

export type { PeriodSpec };
