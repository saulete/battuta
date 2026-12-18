import type { Measure, Where } from './measure.ts';
import type { Cell, ColumnType } from '../../types.ts';
import { bucketOf, hourOf, weekdayOf, type TimeGrain } from './buckets.ts';
import { daysInMonth, windowOf, within, type CompareKind, type PeriodSpec, type Window } from './period.ts';

/**
 * What a panel computes from one source's rows, the same in Battuta's box and in a downloaded file:
 * the last day its data reaches, the rows of a stretch of days a filter leaves, a measure over them,
 * and the same grouped by stretches of time, by a column or by how late a date is. Pure: dates are
 * read as written (`YYYY-MM-DD…`), never through a zone.
 */

/**
 * The filters chosen: a value per filtered column (null: all), the months of the year (1 to 12),
 * and, when the page or the person says so, the period and what it is compared with.
 */
export interface Chosen {
  choice: Record<string, string | null>;
  from: number;
  to: number;
  period?: PeriodSpec;
  compare?: CompareKind;
}

/** The stretch the data covers: its year, its last day, and the month still running, if any. */
export interface Period {
  year: number;
  /** The last day with data, `YYYY-MM-DD`. */
  last: string;
  /** Month and day of `last`: the year before is compared up to the same day. */
  cut: string;
  /** The month of `last` when it is not its month's last day: still running, drawn so. */
  running: number | null;
}

/** The rows a measure is taken over: those of a window of days, all of a source without dates, or none. */
export type Span = Window | 'all' | null;

export interface Rows { columns: { name: string; type: ColumnType }[]; rows: Cell[][] }

/** A group of a column: its value, its measure, its earliest day and where it first comes in the rows. */
export interface Group { key: string; value: number; first: string | null; at: number }

export { weekdayOf } from './buckets.ts';
/** Days from one calendar date to another (`YYYY-MM-DD…`). */
export const daysBetween = (from: string, to: string): number =>
  Math.round((Date.parse(`${to.slice(0, 10)}T00:00:00Z`) - Date.parse(`${from.slice(0, 10)}T00:00:00Z`)) / 86_400_000);

export function periodOf(last: string): Period {
  const year = Number(last.slice(0, 4));
  const month = Number(last.slice(5, 7));
  return { year, last, cut: last.slice(5), running: Number(last.slice(8, 10)) < daysInMonth(year, month) ? month : null };
}

/** Amounts with VAT, taken off at a rate: kept to twelve figures, so 363 / 1.21 is 300. */
const net = (n: number, rate: number) => Number((n / (1 + rate)).toPrecision(12));

export class SheetQuery {
  private readonly index: Map<string, number>;
  private readonly date: number;
  private readonly sheet: Rows;
  private readonly rates: Record<string, number>;
  private lastDay: string | null | undefined;

  /** `rates`: the VAT rate of each column whose amounts carry it, to take it off when a measure asks. */
  constructor(sheet: Rows, dateColumn: string | undefined, rates: Record<string, number> = {}) {
    this.sheet = sheet;
    this.rates = rates;
    this.index = new Map(sheet.columns.map((c, i) => [c.name, i]));
    this.date = dateColumn === undefined ? -1 : this.index.get(dateColumn) ?? -1;
  }

  private dayOf(row: readonly Cell[]): string | null {
    const v = this.date >= 0 ? row[this.date] : null;
    return typeof v === 'string' && /^\d{4}-\d{2}-\d{2}/.test(v) ? v.slice(0, 10) : null;
  }

  /** Whether the rows have that column. */
  has(column: string): boolean {
    return this.index.has(column);
  }

  /** Whether the rows have a date column: what any period needs. */
  dated(): boolean {
    return this.date >= 0;
  }

  /** The latest day with data. */
  last(): string | null {
    if (this.lastDay !== undefined) return this.lastDay;
    let last = '';
    for (const r of this.sheet.rows) { const d = this.dayOf(r); if (d && d > last) last = d; }
    return (this.lastDay = last || null);
  }

  /** The year of the latest date, its last day, and whether its month is still running. */
  period(): Period | null {
    const last = this.last();
    return last ? periodOf(last) : null;
  }

  /** Whether any row's date carries its time: what grouping by hour needs. */
  hasHours(): boolean {
    return this.date >= 0 && this.sheet.rows.some((r) => typeof r[this.date] === 'string' && hourOf(r[this.date] as string) !== null);
  }

  /** Where a column is in each row (-1: the rows have none of that name). */
  columnIndex(column: string): number {
    return this.index.get(column) ?? -1;
  }

  /** The values a column takes, sorted as the person reads them: what a filter offers. */
  values(column: string): string[] {
    const i = this.index.get(column);
    if (i === undefined) return [];
    const seen = new Set<string>();
    for (const r of this.sheet.rows) { const v = r[i]; if (v !== null && v !== undefined && v !== '') seen.add(String(v)); }
    return [...seen].sort((a, b) => a.localeCompare(b));
  }

  /** The rows of a span that the columns chosen keep. A filter on a column these rows do not have leaves them whole. */
  rows(choice: Chosen['choice'], span: Span): Cell[][] {
    const picks = Object.entries(choice)
      .filter(([c, v]) => v !== null && this.index.has(c))
      .map(([c, v]) => [this.index.get(c)!, v] as const);
    if (!span) return [];
    const keep = (r: readonly Cell[]) => picks.every(([i, v]) => String(r[i]) === v);
    if (span === 'all') return this.sheet.rows.filter(keep);
    return this.sheet.rows.filter((r) => { const d = this.dayOf(r); return !!d && within(d, span) && keep(r); });
  }

  private keeps(where: readonly Where[] | undefined): (r: readonly Cell[]) => boolean {
    const tests = (where ?? []).map((w) => ({ i: this.index.get(w.column), w }));
    return (r) => tests.every(({ i, w }) => {
      if (i === undefined) return false;
      const v = r[i] === null ? '' : String(r[i]);
      return (w.is === undefined || v === String(w.is)) && (w.not === undefined || v !== String(w.not));
    });
  }

  /** A measure over rows: null when there is nothing to measure (no rows, no numbers). */
  measure(rows: readonly Cell[][], m: Measure): number | null {
    const kept = m.where?.length ? rows.filter(this.keeps(m.where)) : rows;
    // Rows there are, but none that the condition keeps: none overdue is 0 €, not «no data».
    if (!kept.length) return rows.length && m.where?.length && (m.op === 'sum' || m.op === 'count') ? 0 : null;
    if (m.op === 'count') return kept.length;
    const i = m.column === undefined ? undefined : this.index.get(m.column);
    if (i === undefined) return null;
    if (m.op === 'distinct') return new Set(kept.map((r) => r[i]).filter((v) => v !== null && v !== '')).size;
    const w = m.weight === undefined ? undefined : this.index.get(m.weight);
    const pairs = kept
      .map((r) => [r[i], w === undefined ? 1 : r[w]] as const)
      .filter((p): p is readonly [number, number] => typeof p[0] === 'number' && Number.isFinite(p[0]) && typeof p[1] === 'number' && Number.isFinite(p[1]));
    if (!pairs.length) return null;
    const sum = pairs.reduce((s, [v, k]) => s + v * k, 0);
    const out = m.op === 'sum' ? sum : sum / pairs.reduce((s, [, k]) => s + k, 0);
    if (!Number.isFinite(out)) return null;
    const rate = this.rates[m.column!];
    return m.net && rate ? net(out, rate) : out;
  }

  private grouped(rows: readonly Cell[][], key: (r: readonly Cell[]) => string | number | null): Map<string | number, Cell[][]> {
    const by = new Map<string | number, Cell[][]>();
    for (const r of rows) {
      const k = key(r);
      if (k === null) continue;
      const list = by.get(k);
      if (list) list.push(r); else by.set(k, [r]);
    }
    return by;
  }

  /** The measure in each stretch of time, by the first day of each (a stretch with no rows: null). */
  byStretch(rows: readonly Cell[][], m: Measure, grain: TimeGrain, starts: readonly string[]): (number | null)[] {
    const by = this.grouped(rows, (r) => { const d = this.dayOf(r); return d ? bucketOf(d, grain) : null; });
    return starts.map((k) => (by.has(k) ? this.measure(by.get(k)!, m) : null));
  }

  /** The measure by weekday (Monday first) or by hour of the day (0 to 23). */
  byProfile(rows: readonly Cell[][], m: Measure, by: 'weekday' | 'hour'): (number | null)[] {
    const groups = this.grouped(rows, (r) => {
      const d = this.dayOf(r);
      if (!d) return null;
      return by === 'weekday' ? weekdayOf(d) : hourOf(String(r[this.date]));
    });
    return Array.from({ length: by === 'weekday' ? 7 : 24 }, (_, k) => this.measure(groups.get(k) ?? [], m));
  }

  /** The measure by the values of a column, largest first; each group with its earliest day and its place in the rows. */
  byColumn(rows: readonly Cell[][], column: string, m: Measure): Group[] {
    const i = this.index.get(column);
    if (i === undefined) return [];
    // Only the rows its condition keeps make a group: a client with nothing overdue is not in «overdue by client».
    const keep = m.where?.length ? this.keeps(m.where) : () => true;
    const groups = this.grouped(rows.filter(keep), (r) => (r[i] === null || r[i] === '' ? '' : String(r[i])));
    return [...groups.entries()]
      .map(([key, list], at) => ({ key: String(key), value: this.measure(list, m), first: list.reduce<string | null>((f, r) => { const d = this.dayOf(r); return d && (!f || d < f) ? d : f; }, null), at }))
      .filter((g): g is Group => g.value !== null)
      .sort((a, b) => b.value - a.value || a.key.localeCompare(b.key));
  }

  /**
   * The measure by how many days have passed since a date of each row, up to `today`: one group per
   * bucket (1–30, 31–60…) and one past the last. A row not yet past its date is in none.
   */
  byAge(rows: readonly Cell[][], m: Measure, column: string, buckets: readonly number[], today: string): (number | null)[] {
    const i = this.index.get(column);
    const groups: Cell[][][] = Array.from({ length: buckets.length + 1 }, () => []);
    if (i === undefined) return groups.map(() => null);
    for (const r of rows) {
      const d = r[i];
      if (typeof d !== 'string') continue;
      const age = daysBetween(d, today);
      if (age <= 0) continue;
      const at = buckets.findIndex((b) => age <= b);
      groups[at < 0 ? buckets.length : at]!.push(r);
    }
    return groups.map((g) => this.measure(g, m));
  }

  /** The rows a `where` keeps, of a span (the year of the months chosen, when not said): what a list of rows shows. */
  listed(chosen: Chosen, where: readonly Where[] | undefined, span?: Span): Cell[][] {
    const last = this.last();
    const own: Span = !this.dated() ? 'all' : last ? windowOf(chosen.period, { last, today: last, months: chosen }) : null;
    return this.rows(chosen.choice, span === undefined ? own : span).filter(this.keeps(where));
  }
}

/** The change from `before` to `now`, as a share of `before` (0.162 is +16.2 %); none without a base. */
export const change = (now: number | null, before: number | null): number | null =>
  now === null || before === null || before === 0 ? null : (now - before) / Math.abs(before);
