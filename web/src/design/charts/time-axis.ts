/**
 * The axis of a chart whose categories are periods (hours, days, weeks, months, quarters, years):
 * each period's label in the reader's language, short under the axis («15 nov», «sem 46», «T4 26»)
 * and whole in the tip and the table, and which of them are written when they do not all fit, on
 * round places (Mondays, the 1st of a month, January). Pure, and never by the machine's clock or zone:
 * a key names a period of the page's calendar, read as written.
 */
import { textWidth } from './scale.ts';

export type TimeGrain = 'hour' | 'day' | 'week' | 'month' | 'quarter' | 'year';

/**
 * The words of the axis, as `pages.chart.*` keeps them in each language: month names without a
 * dot, and the pattern of each grain, short and long, with `{d}`, `{month}`, `{monthLong}`, `{year}`,
 * `{yy}`, `{n}` (the week), `{q}`, `{h}` and `{hh}` (the hour, plain and with two digits).
 */
export const TIME_WORD_KEYS = [
  'months', 'monthsLong', 'day', 'dayLong', 'week', 'weekLong', 'month', 'monthLong', 'quarter', 'quarterLong', 'hour', 'hourLong',
] as const;
export type TimeWordKey = (typeof TIME_WORD_KEYS)[number];
export type TimeWords = { months: readonly string[]; monthsLong: readonly string[] } & Record<Exclude<TimeWordKey, 'months' | 'monthsLong'>, string>;

/** The words from where the texts live: `get('day')` is `pages.chart.day` in the reader's language. */
export function timeWords(get: (key: TimeWordKey) => string): TimeWords {
  const out = Object.fromEntries(TIME_WORD_KEYS.map((k) => [k, get(k)])) as Record<TimeWordKey, string>;
  return { ...out, months: out.months.split(','), monthsLong: out.monthsLong.split(',') };
}

/** A period as its key says it; `wd` is the weekday of a day, Monday 1, Sunday 0. */
interface When { y: number; mo: number; d: number; h: number; n: number; q: number; wd: number; serial: number }

const KEYS: Record<TimeGrain, RegExp> = {
  hour: /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2})(?::00)?$/,
  day: /^(\d{4})-(\d{2})-(\d{2})$/,
  week: /^(\d{4})-W(\d{2})$/,
  month: /^(\d{4})-(\d{2})$/,
  quarter: /^(\d{4})-Q([1-4])$/,
  year: /^(\d{4})$/,
};

/** A key read as its grain writes it: «2026-11-15T14», «2026-11-15», «2026-W46», «2026-11», «2026-Q4», «2026». */
function read(key: string, grain: TimeGrain): When | null {
  const m = KEYS[grain].exec(key);
  if (!m) return null;
  const y = Number(m[1]);
  const base = { y, mo: 1, d: 1, h: 0, n: 0, q: 0, wd: 0, serial: y };
  if (grain === 'year') return base;
  if (grain === 'quarter') return { ...base, q: Number(m[2]), mo: (Number(m[2]) - 1) * 3 + 1, serial: y * 4 + Number(m[2]) };
  if (grain === 'week') {
    const n = Number(m[2]);
    return n >= 1 && n <= 53 ? { ...base, n, serial: y * 53 + n } : null;
  }
  const mo = Number(m[2]);
  if (mo < 1 || mo > 12) return null;
  if (grain === 'month') return { ...base, mo, serial: y * 12 + mo };
  const d = Number(m[3]);
  const t = Date.UTC(y, mo - 1, d);
  if (d < 1 || new Date(t).getUTCDate() !== d) return null;
  const day = { ...base, mo, d, wd: new Date(t).getUTCDay(), serial: t / 864e5 };
  if (grain === 'day') return day;
  const h = Number(m[4]);
  return h <= 23 ? { ...day, h, serial: day.serial * 24 + h } : null;
}

const fill = (pattern: string, vars: Record<string, string | number>) =>
  pattern.replace(/\{(\w+)\}/g, (m, name: string) => (name in vars ? String(vars[name]) : m));

function vars(w: When, words: TimeWords): Record<string, string | number> {
  return {
    d: w.d, month: words.months[w.mo - 1] ?? '', monthLong: words.monthsLong[w.mo - 1] ?? '', year: w.y,
    yy: String(w.y % 100).padStart(2, '0'), n: w.n, q: w.q, h: w.h, hh: String(w.h).padStart(2, '0'),
  };
}

/** How a period is written at `as`: its own grain, or the larger one a round tick opens (a day's month). */
function write(w: When, as: TimeGrain, words: TimeWords, long: boolean): string {
  if (as === 'year') return String(w.y);
  const key = (long ? `${as}Long` : as) as Exclude<TimeWordKey, 'months' | 'monthsLong'>;
  return fill(words[key], vars(w, words));
}

/** A period's label: short for the axis, whole (`long`) for the tip and the table. A key it cannot read, as it came. */
export function periodLabel(key: string, grain: TimeGrain, words: TimeWords, long = false): string {
  const w = read(key, grain);
  return w ? write(w, grain, words, long) : key;
}

/** One way of thinning an axis: which periods it writes, and as what. */
interface Level { keep: (w: When, i: number) => boolean; as?: TimeGrain }

const every = (n: number): Level => ({ keep: (_w, i) => i % n === 0 });
const bySerial = (n: number): Level => ({ keep: (w) => w.serial % n === 0 });
const monthsEvery = (n: number): Level => ({ keep: (w) => w.d === 1 && (w.mo - 1) % n === 0, as: 'month' });

/** From the finest to the coarsest, each on round places of its grain. */
const LEVELS: Record<TimeGrain, Level[]> = {
  hour: [
    ...[1, 2, 3, 6, 12].map((n): Level => ({ keep: (w) => w.h % n === 0 })),
    { keep: (w) => w.h === 0, as: 'day' },
    { keep: (w) => w.h === 0 && w.wd === 1, as: 'day' },
    { keep: (w) => w.h === 0 && w.d === 1, as: 'month' },
  ],
  day: [
    every(1), bySerial(2),
    { keep: (w) => w.wd === 1 },
    { keep: (w) => w.d === 1 || w.d === 15 },
    ...[1, 2, 3, 6, 12].map(monthsEvery),
  ],
  week: [1, 2, 4, 8, 13, 26, 52].map(every),
  month: [1, 2, 3, 6, 12].map((n): Level => ({ keep: (w) => (w.mo - 1) % n === 0 })),
  quarter: [every(1), { keep: (w) => w.q % 2 === 1 }, { keep: (w) => w.q === 1 }],
  year: [1, 2, 5, 10, 20, 50, 100].map((n): Level => ({ keep: (w) => w.y % n === 0 })),
};

/** Strides for keys it cannot read: by place alone. */
const BY_PLACE: Level[] = [1, 2, 3, 4, 5, 10, 20, 50, 100, 200, 500].map(every);

/** A level whose labels have that many or more is round enough: a coarser one is preferred to a finer. */
const ENOUGH = 8;
/** The least room between two labels written, in px. */
const GAP = 8;

/** Whether labels at these places fit side by side in a plot `width` wide: never touching. */
function fits(at: readonly number[], labels: readonly string[], count: number, width: number): boolean {
  const slot = width / Math.max(1, count);
  for (let k = 1; k < at.length; k++) {
    if ((at[k]! - at[k - 1]!) * slot < (textWidth(labels[k]!) + textWidth(labels[k - 1]!)) / 2 + GAP) return false;
  }
  return true;
}

/**
 * Which periods an axis `width` px wide writes, and their labels. Of the levels that fit, the
 * coarsest that still writes eight or more (a year by its months, not by its 1st and 15th); when
 * none writes that many, the finest that fits (a week on a phone by every other day).
 */
export function periodTicks(keys: readonly string[], grain: TimeGrain, words: TimeWords, width: number): { at: number[]; labels: string[] } {
  if (!keys.length) return { at: [], labels: [] };
  const read_ = keys.map((k) => read(k, grain));
  const known = read_.every((w): w is When => w !== null);
  const levels = known ? LEVELS[grain] : BY_PLACE;
  const fitting: { at: number[]; labels: string[] }[] = [];
  for (const level of levels) {
    const at = keys.map((_, i) => i).filter((i) => (known ? level.keep(read_[i]!, i) : level.keep({} as When, i)));
    if (!at.length) continue;
    const labels = at.map((i) => (known ? write(read_[i]!, level.as ?? grain, words, false) : keys[i]!));
    if (fits(at, labels, keys.length, width)) fitting.push({ at, labels });
  }
  const rich = fitting.filter((f) => f.at.length >= ENOUGH);
  if (rich.length) return rich[rich.length - 1]!;
  if (fitting.length) return fitting[0]!;
  // Not even the coarsest fits (a long span on a tiny chart): its first label alone.
  return { at: [0], labels: [known ? write(read_[0]!, grain, words, false) : keys[0]!] };
}
