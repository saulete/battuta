/**
 * Dates of the charts that draw time (the timeline, the periods): a date as written by a page
 * («2024», «2024-03», «2024-03-12», «2024-03-12T12:30», «…T11:30:00Z»), its precision, and the
 * round ticks of an axis. Every hour is read and written in the zone the page gives, never in the
 * zone of the machine that draws it: nothing here uses `Date`'s local methods. Pure, tested alone.
 */

export type Precision = 'year' | 'month' | 'day' | 'minute' | 'second';

/** A date as a span of time, `[start, end)` in ms since the epoch: a year is the whole year. */
export interface Moment {
  start: number;
  end: number;
  precision: Precision;
  /** It says an hour (a day, a month or a year does not). */
  hasTime: boolean;
}

/** The wall clock of a zone at an instant. `mo` from 1; `wd` Monday 0. */
export interface WallParts {
  y: number;
  mo: number;
  d: number;
  h: number;
  mi: number;
  s: number;
  wd: number;
}

const partsCache = new Map<string, Intl.DateTimeFormat>();
function partsFormat(tz: string): Intl.DateTimeFormat {
  let f = partsCache.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', {
      timeZone: tz, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric',
      hour: 'numeric', minute: 'numeric', second: 'numeric', weekday: 'short',
    });
    partsCache.set(tz, f);
  }
  return f;
}

/** Whether `Intl` knows the zone. One it does not is drawn in UTC, and the chart says so. */
export function zoneOk(tz: string): boolean {
  if (!tz) return false;
  try { partsFormat(tz); return true; } catch { return false; }
}

const WEEKDAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

/** The zone's clock at instant `t`. */
export function partsIn(t: number, tz: string): WallParts {
  const out: Record<string, number> = {};
  let wd = 0;
  for (const p of partsFormat(tz).formatToParts(t)) {
    if (p.type === 'weekday') wd = WEEKDAYS.indexOf(p.value);
    else if (p.type !== 'literal') out[p.type] = Number(p.value);
  }
  return { y: out.year!, mo: out.month!, d: out.day!, h: out.hour! % 24, mi: out.minute!, s: out.second!, wd };
}

/** How far the zone's clock is ahead of UTC at instant `t`, in ms. */
function offsetAt(t: number, tz: string): number {
  const p = partsIn(t, tz);
  return Date.UTC(p.y, p.mo - 1, p.d, p.h, p.mi, p.s) - Math.floor(t / 1000) * 1000;
}

/**
 * The instant at which the zone's clock reads this. An hour that does not exist (the clock jumps
 * forward) is taken as just after the jump; one that happens twice, as the first. Overflowing
 * fields roll over (month 13 is January of the next year), so a caller may add to them.
 */
export function wallToUtc(y: number, mo: number, d: number, h: number, mi: number, s: number, tz: string): number {
  const wall = Date.UTC(y, mo - 1, d, h, mi, s);
  // The offsets a few hours either side: the instant reading `wall` uses one of them.
  const before = offsetAt(wall - 864e5 / 2, tz);
  const after = offsetAt(wall + 864e5 / 2, tz);
  for (const t of [wall - before, wall - after].sort((x, z) => x - z)) {
    if (offsetAt(t, tz) === wall - t) return t;
  }
  // No instant reads `wall` (the clock jumps forward over it): read with the offset before the jump,
  // it lands just after it (02:30 on the night of the change is 03:30).
  return wall - before;
}

const WHEN = /^(\d{4})(?:-(\d{2})(?:-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?(Z|[+-]\d{2}:?\d{2})?)?)?)?$/;

/** A date as a page writes it, read as a span of the zone `tz`; `null` if it is not one. */
export function parseWhen(text: string, tz: string): Moment | null {
  const m = WHEN.exec(text.trim());
  if (!m) return null;
  const y = Number(m[1]);
  const mo = m[2] ? Number(m[2]) : null;
  const d = m[3] ? Number(m[3]) : null;
  if (mo !== null && (mo < 1 || mo > 12)) return null;
  if (d !== null && (d < 1 || d > new Date(Date.UTC(y, mo!, 0)).getUTCDate())) return null;
  if (m[4] === undefined) {
    if (mo === null) return { start: wallToUtc(y, 1, 1, 0, 0, 0, tz), end: wallToUtc(y + 1, 1, 1, 0, 0, 0, tz), precision: 'year', hasTime: false };
    if (d === null) return { start: wallToUtc(y, mo, 1, 0, 0, 0, tz), end: wallToUtc(y, mo + 1, 1, 0, 0, 0, tz), precision: 'month', hasTime: false };
    return { start: wallToUtc(y, mo, d, 0, 0, 0, tz), end: wallToUtc(y, mo, d + 1, 0, 0, 0, tz), precision: 'day', hasTime: false };
  }
  const h = Number(m[4]);
  const mi = Number(m[5]);
  const s = m[6] ? Number(m[6]) : 0;
  if (h > 23 || mi > 59 || s > 59) return null;
  const precision: Precision = m[6] ? 'second' : 'minute';
  const span = precision === 'second' ? 1000 : 60_000;
  let start: number;
  if (m[7] === 'Z') start = Date.UTC(y, mo! - 1, d!, h, mi, s);
  else if (m[7]) {
    const sign = m[7][0] === '-' ? -1 : 1;
    const digits = m[7].slice(1).replace(':', '');
    const off = sign * (Number(digits.slice(0, 2)) * 60 + Number(digits.slice(2))) * 60_000;
    start = Date.UTC(y, mo! - 1, d!, h, mi, s) - off;
  } else start = wallToUtc(y, mo!, d!, h, mi, s, tz);
  return { start, end: start + span, precision, hasTime: true };
}

export type TickUnit = 'year' | 'month' | 'day' | 'hour' | 'minute';

export interface Tick {
  t: number;
  unit: TickUnit;
  /** It opens a larger unit (a year over months, a day over hours): written in the row above. */
  major: boolean;
}

/** The steps an axis may take, from the finest: minutes, hours, days, months, years. */
const STEPS: { unit: TickUnit; n: number; ms: number }[] = [
  ...[1, 5, 10, 15, 30].map((n) => ({ unit: 'minute' as const, n, ms: n * 60_000 })),
  ...[1, 3, 6, 12].map((n) => ({ unit: 'hour' as const, n, ms: n * 3_600_000 })),
  ...[1, 2, 7, 14].map((n) => ({ unit: 'day' as const, n, ms: n * 86_400_000 })),
  ...[1, 3, 6].map((n) => ({ unit: 'month' as const, n, ms: n * 30.44 * 86_400_000 })),
  ...[1, 2, 5, 10, 20, 50, 100].map((n) => ({ unit: 'year' as const, n, ms: n * 365.25 * 86_400_000 })),
];

/** The wall clock of `p` floored to a step: 12:21 to 12:15 on a 15-minute step, 2017 to 2015 on five years. */
function floorWall(p: WallParts, unit: TickUnit, n: number): Wall {
  if (unit === 'year') return [Math.floor(p.y / n) * n, 1, 1, 0, 0];
  if (unit === 'month') return [p.y, Math.floor((p.mo - 1) / n) * n + 1, 1, 0, 0];
  if (unit === 'day') return n === 7 || n === 14 ? normal([p.y, p.mo, p.d - p.wd, 0, 0]) : [p.y, p.mo, p.d, 0, 0];
  if (unit === 'hour') return [p.y, p.mo, p.d, Math.floor(p.h / n) * n, 0];
  return [p.y, p.mo, p.d, p.h, Math.floor(p.mi / n) * n];
}

type Wall = [number, number, number, number, number];

/** A wall clock with its fields rolled over (minute 75 is the next hour, day 0 the last of the month). */
function normal([y, mo, d, h, mi]: Wall): Wall {
  const t = new Date(Date.UTC(y, mo - 1, d, h, mi));
  return [t.getUTCFullYear(), t.getUTCMonth() + 1, t.getUTCDate(), t.getUTCHours(), t.getUTCMinutes()];
}

function addWall(w: Wall, unit: TickUnit, n: number): Wall {
  const [y, mo, d, h, mi] = w;
  if (unit === 'year') return [y + n, mo, d, h, mi];
  if (unit === 'month') return normal([y, mo + n, d, h, mi]);
  if (unit === 'day') return normal([y, mo, d + n, h, mi]);
  if (unit === 'hour') return normal([y, mo, d, h + n, mi]);
  return normal([y, mo, d, h, mi + n]);
}

/** Whether `p` opens a larger unit than `unit`: the year of a month, the day of an hour. */
function opens(p: WallParts, unit: TickUnit): boolean {
  if (unit === 'year') return p.y % 10 === 0;
  if (unit === 'month') return p.mo === 1;
  if (unit === 'day') return p.d === 1;
  return p.h === 0 && p.mi === 0;
}

/** The units from the finest: a step of a unit before `finest` is not taken. */
const UNITS: readonly TickUnit[] = ['minute', 'hour', 'day', 'month', 'year'];

/**
 * Round ticks from `t0` to `t1` in the zone, about `count` of them: the finest step that does not
 * give more, and never finer than `finest` (a timeline by months has no ticks of days). Each falls
 * on the zone's clock (12:15, 12:30…; 1 Jan.), so a change of time never shifts them; an hour that
 * does not exist that night is not written.
 */
export function timeTicks(t0: number, t1: number, tz: string, count: number, finest: TickUnit = 'minute'): { unit: TickUnit; step: number; ticks: Tick[] } {
  const span = Math.max(1, t1 - t0);
  const steps = STEPS.filter((s) => UNITS.indexOf(s.unit) >= UNITS.indexOf(finest));
  const pick = steps.find((s) => span / s.ms <= Math.max(1, count)) ?? steps[steps.length - 1]!;
  const ticks: Tick[] = [];
  let wall = floorWall(partsIn(t0, tz), pick.unit, pick.n);
  let lastStart = -Infinity;
  for (let guard = 0; guard < 2000; guard++) {
    const t = wallToUtc(wall[0], wall[1], wall[2], wall[3], wall[4], 0, tz);
    if (t > t1) break;
    const p = partsIn(t, tz);
    // A tick whose hour the clock skipped lands on another: it is not written, nor twice.
    const onStep = (pick.unit !== 'hour' && pick.unit !== 'minute') || (p.h === wall[3] && p.mi === wall[4]);
    if (t >= t0 && t > lastStart && onStep) {
      ticks.push({ t, unit: pick.unit, major: ticks.length === 0 || opens(p, pick.unit) });
      lastStart = t;
    }
    wall = addWall(wall, pick.unit, pick.n);
  }
  return { unit: pick.unit, step: pick.ms, ticks };
}

type Lang = string;
const fmtCache = new Map<string, Intl.DateTimeFormat>();
function fmt(lang: Lang, tz: string, opts: Intl.DateTimeFormatOptions): Intl.DateTimeFormat {
  const key = `${lang}|${tz}|${JSON.stringify(opts)}`;
  let f = fmtCache.get(key);
  if (!f) { f = new Intl.DateTimeFormat(lang, { ...opts, timeZone: tz }); fmtCache.set(key, f); }
  return f;
}

/** A date at its precision, in the zone and language given: «2024», «mar 2024», «14 dic 2024, 12:30». */
export function formatWhen(m: Moment, tz: string, lang: Lang): string {
  if (m.precision === 'year') return fmt(lang, tz, { year: 'numeric' }).format(m.start);
  if (m.precision === 'month') return fmt(lang, tz, { month: 'short', year: 'numeric' }).format(m.start);
  if (m.precision === 'day') return fmt(lang, tz, { day: 'numeric', month: 'short', year: 'numeric' }).format(m.start);
  return fmt(lang, tz, {
    day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit',
    // Seconds only when they say something: «12:28:20», but «12:30» for «…T12:30:00».
    ...(m.precision === 'second' && partsIn(m.start, tz).s !== 0 ? { second: '2-digit' } : {}),
  }).format(m.start);
}

/** The day of an instant, for a list that groups by date: «14 dic 2024», or «mar 2024», «2024». */
export function formatDay(m: Moment, tz: string, lang: Lang): string {
  return formatWhen({ ...m, precision: m.precision === 'minute' || m.precision === 'second' ? 'day' : m.precision }, tz, lang);
}

/** The hour of an instant («12:30»), for a list grouped by day. */
export function formatHour(t: number, tz: string, lang: Lang): string {
  return fmt(lang, tz, { hour: 'numeric', minute: '2-digit' }).format(t);
}

/** A tick's label: the minor row (the month, the day, the hour) and the major one above it. */
export function tickLabels(k: Tick, tz: string, lang: Lang): { minor: string; major: string } {
  const at = k.t;
  switch (k.unit) {
    case 'year': return { minor: fmt(lang, tz, { year: 'numeric' }).format(at), major: '' };
    case 'month': return { minor: fmt(lang, tz, { month: 'short' }).format(at), major: fmt(lang, tz, { year: 'numeric' }).format(at) };
    case 'day': return { minor: fmt(lang, tz, { day: 'numeric' }).format(at), major: fmt(lang, tz, { month: 'short', year: 'numeric' }).format(at) };
    default: return { minor: formatHour(at, tz, lang), major: fmt(lang, tz, { day: 'numeric', month: 'short', year: 'numeric' }).format(at) };
  }
}
