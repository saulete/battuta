import { addDays, addMonths, lengthOf, type Window } from './period.ts';

/**
 * How a chart groups its rows in time: by calendar stretches (day, ISO week from Monday, month,
 * quarter, year), each named by its first day, or by a profile that repeats (the weekday, the hour).
 */

export const TIME_GRAINS = ['day', 'week', 'month', 'quarter', 'year'] as const;
export type TimeGrain = typeof TIME_GRAINS[number];
export const PROFILES = ['weekday', 'hour'] as const;
export type Profile = typeof PROFILES[number];
export const isGrain = (by: unknown): by is TimeGrain => (TIME_GRAINS as readonly unknown[]).includes(by);

/** The weekday of a calendar date, Monday 0. */
export const weekdayOf = (day: string): number => (new Date(`${day.slice(0, 10)}T00:00:00Z`).getUTCDay() + 6) % 7;

/** The first day of the stretch a day is in. */
export function bucketOf(day: string, grain: TimeGrain): string {
  if (grain === 'day') return day.slice(0, 10);
  if (grain === 'week') return addDays(day.slice(0, 10), -weekdayOf(day));
  const y = day.slice(0, 4);
  if (grain === 'year') return `${y}-01-01`;
  const m = Number(day.slice(5, 7));
  return `${y}-${String(grain === 'month' ? m : m - ((m - 1) % 3)).padStart(2, '0')}-01`;
}

/** The first day of the stretch after one. */
export function nextBucket(start: string, grain: TimeGrain): string {
  if (grain === 'day') return addDays(start, 1);
  if (grain === 'week') return addDays(start, 7);
  return addMonths(start, grain === 'month' ? 1 : grain === 'quarter' ? 3 : 12);
}

/** The last day of a stretch. */
export const bucketEnd = (start: string, grain: TimeGrain): string => addDays(nextBucket(start, grain), -1);

/** Every stretch a window touches, in order: by day up to its last day, the others up to its axis. */
export function bucketsOf(w: Window, grain: TimeGrain): string[] {
  const end = grain === 'day' ? w.to : w.axisTo ?? w.to;
  const out: string[] = [];
  for (let at = bucketOf(w.from, grain); at <= end && out.length < 5000; at = nextBucket(at, grain)) out.push(at);
  return out;
}

/** The ISO week number of a day (its week's Thursday decides the year). */
export function weekNumber(day: string): number {
  const thursday = addDays(bucketOf(day, 'week'), 3);
  const jan1 = `${thursday.slice(0, 4)}-01-01`;
  return Math.floor((lengthOf({ from: jan1, to: thursday }) - 1) / 7) + 1;
}

/**
 * A stretch's key as a chart's time axis reads it: «2026-11-15», «2026-W46» (by the ISO year its
 * Thursday is in, so the week of 29 December 2025 is «2026-W01» and no key is there twice),
 * «2026-11», «2026-Q4», «2026».
 */
export function periodKey(start: string, grain: TimeGrain): string {
  if (grain === 'day') return start;
  if (grain === 'week') return `${addDays(bucketOf(start, 'week'), 3).slice(0, 4)}-W${String(weekNumber(start)).padStart(2, '0')}`;
  if (grain === 'month') return start.slice(0, 7);
  if (grain === 'quarter') return `${start.slice(0, 4)}-Q${Math.ceil(Number(start.slice(5, 7)) / 3)}`;
  return start.slice(0, 4);
}

/** The hour of a date written with its time (`2026-12-14T09:30`), or null without one. */
export const hourOf = (cell: string): number | null => (/^\d{4}-\d{2}-\d{2}[T ](\d{2})/.exec(cell) ? Number(cell.slice(11, 13)) : null);

/** The stretch a small line under a figure is drawn by: days for a short period, weeks for a long one, months beyond two years. */
export const sparkGrain = (w: Window): TimeGrain => (lengthOf(w) <= 92 ? 'day' : lengthOf(w) <= 731 ? 'week' : 'month');
