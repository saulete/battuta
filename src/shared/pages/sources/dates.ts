/**
 * The dates a source's call may carry, filled when Battuta reads it (spec 6, «Páginas»): `{{today}}`,
 * `{{month_start}}` and `{{year_start}}`, moved by days, months or years (`{{today-90d}}`,
 * `{{year_start-1y}}`) and written as `iso` (2026-12-15, the default), `yyyymmdd` or `unix` (seconds at
 * midnight UTC of that day, as a number when it is the whole value). Days are the page's zone's.
 * Nothing else is filled: a call is never a template of anything but these dates.
 */

const ONE = /\{\{\s*([a-z_]+)\s*(?:([+-])\s*(\d{1,4})\s*([a-z]))?\s*(?:\|\s*([a-z_]+)\s*)?\}\}/g;
const BASES = ['today', 'month_start', 'year_start'] as const;
const UNITS = ['d', 'm', 'y'] as const;
const FORMATS = ['iso', 'yyyymmdd', 'unix'] as const;

/** The placeholders of a text that are not of these dates, as written («{{ayer}}»). */
export function badPlaceholders(text: string): string[] {
  const bad: string[] = [];
  for (const m of text.matchAll(ONE)) {
    const [whole, base, , , unit, format] = m;
    if (!(BASES as readonly string[]).includes(base!) || (unit && !(UNITS as readonly string[]).includes(unit)) || (format && !(FORMATS as readonly string[]).includes(format))) bad.push(whole);
  }
  // A «{{» that is no placeholder at all («{{ hoy menos uno }}») is as wrong.
  const rest = text.replace(ONE, '');
  if (rest.includes('{{')) bad.push(rest.slice(rest.indexOf('{{'), rest.indexOf('{{') + 40));
  return bad;
}

/** A day's parts in `zone` (UTC without one). */
function dayIn(now: number, zone?: string): [number, number, number] {
  let parts: string;
  try {
    parts = new Intl.DateTimeFormat('en-CA', { timeZone: zone ?? 'UTC', year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
  } catch {
    parts = new Date(now).toISOString().slice(0, 10);
  }
  const [y, m, d] = parts.split('-').map(Number) as [number, number, number];
  return [y, m, d];
}

/** Whether two instants are the same calendar day in `zone` (UTC without one); an instant that is none is no day. */
export const sameDay = (a: number, b: number, zone?: string): boolean =>
  Number.isFinite(a) && Number.isFinite(b) && dayIn(a, zone).join() === dayIn(b, zone).join();

const lastDay = (y: number, m: number) => new Date(Date.UTC(y, m, 0)).getUTCDate();

function moved([y, m, d]: [number, number, number], sign: string | undefined, n: number, unit: string | undefined): [number, number, number] {
  if (!sign || !unit) return [y, m, d];
  const k = sign === '-' ? -n : n;
  if (unit === 'd') {
    const t = new Date(Date.UTC(y, m - 1, d + k));
    return [t.getUTCFullYear(), t.getUTCMonth() + 1, t.getUTCDate()];
  }
  // A month or a year from the 31st lands on the last day there is.
  const months = unit === 'm' ? k : 12 * k;
  const total = y * 12 + (m - 1) + months;
  const ny = Math.floor(total / 12);
  const nm = total - ny * 12 + 1;
  return [ny, nm, Math.min(d, lastDay(ny, nm))];
}

const pad = (n: number, w = 2) => String(n).padStart(w, '0');

function one(base: string, sign: string | undefined, n: string | undefined, unit: string | undefined, format: string | undefined, now: number, zone?: string): string | number {
  const [y, m, d] = dayIn(now, zone);
  const start: [number, number, number] = base === 'year_start' ? [y, 1, 1] : base === 'month_start' ? [y, m, 1] : [y, m, d];
  const [a, b, c] = moved(start, sign, Number(n ?? 0), unit);
  if (format === 'unix') return Date.UTC(a, b - 1, c) / 1000;
  if (format === 'yyyymmdd') return `${pad(a, 4)}${pad(b)}${pad(c)}`;
  return `${pad(a, 4)}-${pad(b)}-${pad(c)}`;
}

/** `v` with its dates filled, at any depth; what is not a known placeholder stays as written. */
export function fillDates(v: unknown, now: number, zone?: string, depth = 0): unknown {
  if (depth > 12) return v;
  if (typeof v === 'string') {
    if (!v.includes('{{')) return v;
    const whole = new RegExp(`^${ONE.source}$`).exec(v.trim());
    if (whole && (BASES as readonly string[]).includes(whole[1]!) && whole[5] === 'unix') return one(whole[1]!, whole[2], whole[3], whole[4], 'unix', now, zone);
    return v.replace(ONE, (all, base: string, sign?: string, n?: string, unit?: string, format?: string) =>
      (BASES as readonly string[]).includes(base) && (!unit || (UNITS as readonly string[]).includes(unit)) && (!format || (FORMATS as readonly string[]).includes(format))
        ? String(one(base, sign, n, unit, format, now, zone)) : all);
  }
  if (Array.isArray(v)) return v.map((x) => fillDates(x, now, zone, depth + 1));
  if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, fillDates(x, now, zone, depth + 1)]));
  return v;
}
