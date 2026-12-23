/**
 * The stretch of days a panel's figures are taken over (its `period`), and the one they are compared
 * with. A period is relative to the data (the last 30 days up to the last day a source has, or up to
 * the day it was read), fixed, or named; `year` (the calendar year of each source's last date, by the
 * months the person chooses) is what a panel without one has always shown. Pure: days are calendar
 * days as the sources write them (`YYYY-MM-DD`), each in its source's own zone, never moved.
 */

export const NAMED_PERIODS = ['today', 'yesterday', 'year', 'ytd', 'this_month', 'last_month', 'this_quarter'] as const;
export type NamedPeriod = typeof NAMED_PERIODS[number];
export const PERIOD_ENDS = ['latest', 'today', 'yesterday'] as const;
export type PeriodEnd = typeof PERIOD_ENDS[number];
/** `{ last: "30d" }`: the last 30 days (`d`), weeks (`w`), months (`m`) or years (`y`), up to `to` (the last day with data unless said). */
export interface RelativePeriod { last: string; to?: PeriodEnd }
export interface FixedPeriod { from: string; to: string }
export type PeriodSpec = NamedPeriod | RelativePeriod | FixedPeriod;
export const COMPARES = ['year', 'previous'] as const;
/** What a figure is compared with: the same days a year before, or the stretch of the same length just before. */
export type CompareKind = typeof COMPARES[number];

/** A number and a unit of time: `30d`, `12w`, `6m`, `1y`. */
export const AMOUNT = /^([1-9]\d{0,3})([dwmy])$/;
/** A move of a measure's period: `-30d`, `-1m`, `-1y`. */
export const SHIFT = /^-([1-9]\d{0,3})([dwmy])$/;
export const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Days from `from` to `to`, both included. `axisTo`, later than `to`, is where a chart by month of
 * the year goes on drawing months with nothing yet («Hasta: diciembre» with data up to October).
 */
export interface Window { from: string; to: string; axisTo?: string }

/** What a period is counted from: the last day with data, the day the data was read, and the months chosen in a year. */
export interface PeriodRef { last: string; today: string; months?: { from: number; to: number } }

const pad = (n: number, w = 2) => String(n).padStart(w, '0');
const parts = (iso: string): [number, number, number] => [Number(iso.slice(0, 4)), Number(iso.slice(5, 7)), Number(iso.slice(8, 10))];
const iso = (y: number, m: number, d: number) => `${pad(y, 4)}-${pad(m)}-${pad(d)}`;
export const daysInMonth = (y: number, m: number) => new Date(Date.UTC(y, m, 0)).getUTCDate();
export const monthEnd = (day: string) => { const [y, m] = parts(day); return iso(y, m, daysInMonth(y, m)); };

export function addDays(day: string, n: number): string {
  const [y, m, d] = parts(day);
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
}

/** A month or a year from the 31st lands on the last day there is. */
export function addMonths(day: string, n: number): string {
  const [y, m, d] = parts(day);
  const total = y * 12 + (m - 1) + n;
  const ny = Math.floor(total / 12);
  const nm = total - ny * 12 + 1;
  return iso(ny, nm, Math.min(d, daysInMonth(ny, nm)));
}

/** A day moved by an amount (`-30d`, `-1m`, `2w`). */
export function moveBy(day: string, n: number, unit: string): string {
  if (unit === 'd') return addDays(day, n);
  if (unit === 'w') return addDays(day, 7 * n);
  return addMonths(day, unit === 'y' ? 12 * n : n);
}

/**
 * A day moved by months or years keeps being the last of its month: 28 February a month back is 31
 * January, and a year back from a 28 February before a leap year is the 29th. Any other day lands on
 * the same day, or the last there is.
 */
export function moveDay(day: string, n: number, unit: string): string {
  const to = moveBy(day, n, unit);
  return (unit === 'm' || unit === 'y') && day === monthEnd(day) ? monthEnd(to) : to;
}

/** Days in a window, both ends included (0 when it ends before it starts). */
export const lengthOf = (w: Window): number =>
  Math.max(0, Math.round((Date.parse(`${w.to}T00:00:00Z`) - Date.parse(`${w.from}T00:00:00Z`)) / 86_400_000) + 1);

export const isRelative = (p: unknown): p is RelativePeriod => !!p && typeof p === 'object' && typeof (p as RelativePeriod).last === 'string';
export const isFixed = (p: unknown): p is FixedPeriod => !!p && typeof p === 'object' && typeof (p as FixedPeriod).from === 'string';
/** Whether a period is the calendar year of the data, by months: what the months filter chooses in. */
export const isYear = (p: PeriodSpec | undefined): boolean => p === undefined || p === 'year';

/**
 * The window of a period, counted from its sources' last day and the day they were read. The year
 * by months is the year of the last day, as always; the other named periods are of today's calendar
 * (on 1 December «this month» is December, empty until it has data, and the month before November),
 * up to the last day with data. `today` and `yesterday` are that one day, even when a source has
 * nothing for it yet: its last day is never shown under their name.
 */
export function windowOf(p: PeriodSpec | undefined, ref: PeriodRef): Window {
  if (isYear(p)) {
    const y = parts(ref.last)[0];
    const months = ref.months ?? { from: 1, to: 12 };
    const end = iso(y, months.to, daysInMonth(y, months.to));
    return { from: iso(y, months.from, 1), to: ref.last < end ? ref.last : end, axisTo: end };
  }
  if (p === 'today') return { from: ref.today, to: ref.today };
  if (p === 'yesterday') { const day = addDays(ref.today, -1); return { from: day, to: day }; }
  const [y, m] = parts(ref.today);
  const upTo = ref.last < ref.today ? ref.last : ref.today;
  if (p === 'ytd') return { from: iso(y, 1, 1), to: upTo };
  if (p === 'this_month') return { from: iso(y, m, 1), to: upTo };
  if (p === 'this_quarter') return { from: iso(y, m - ((m - 1) % 3), 1), to: upTo };
  if (p === 'last_month') { const start = addMonths(iso(y, m, 1), -1); return { from: start, to: monthEnd(start) }; }
  if (isFixed(p)) return { from: p.from, to: p.to };
  const rel = p as RelativePeriod;
  const end = rel.to === 'today' ? ref.today : rel.to === 'yesterday' ? addDays(ref.today, -1) : ref.last;
  const a = AMOUNT.exec(rel.last);
  if (!a) return { from: end, to: end };
  return { from: addDays(moveBy(end, -Number(a[1]), a[2]!), 1), to: end };
}

/** A year before a day: 29 February goes to the 28th, and the last day of a month to the last of that month. */
export const yearBefore = (day: string) => moveDay(day, -1, 'y');

/** What a comparison is over a period: the period before a year by months is the year before it, month by month. */
export const kindFor = (p: PeriodSpec | undefined, kind: CompareKind): CompareKind => (kind === 'previous' && isYear(p) ? 'year' : kind);

/**
 * The window a period is compared with. A year before: the same period counted a year earlier, so a
 * month still running is compared up to the same day. The previous: as many days, just before; of a
 * year by months, the year before, so each month is compared with the same month.
 */
export function previousOf(p: PeriodSpec | undefined, ref: PeriodRef, kind: CompareKind): Window {
  const now = windowOf(p, ref);
  if (kindFor(p, kind) === 'previous') {
    const n = lengthOf(now);
    return { from: addDays(now.from, -n), to: addDays(now.from, -1) };
  }
  if (isFixed(p)) return { from: yearBefore(now.from), to: yearBefore(now.to) };
  return windowOf(p, { ...ref, last: yearBefore(ref.last), today: yearBefore(ref.today) });
}

/** A window moved by a measure's `shift` (`-30d`, `-1m`, `-1y`). */
export function shifted(w: Window, shift: string | undefined): Window {
  const s = shift ? SHIFT.exec(shift) : null;
  if (!s) return w;
  const [n, unit] = [-Number(s[1]), s[2]!];
  return { from: moveDay(w.from, n, unit), to: moveDay(w.to, n, unit), ...(w.axisTo ? { axisTo: moveDay(w.axisTo, n, unit) } : {}) };
}

/** A day as a `shift` moves it (`-1m`: 31 March to 28 February, 28 February to 31 January). */
export function shiftDay(day: string, shift: string): string {
  const s = SHIFT.exec(shift);
  return s ? moveDay(day, -Number(s[1]), s[2]!) : day;
}

/** Whether a day is in a window. */
export const within = (day: string, w: Window): boolean => day >= w.from && day <= w.to;
