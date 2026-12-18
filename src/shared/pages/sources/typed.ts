import type { Cell, ColumnType } from '../types.ts';

/**
 * Rows of text turned into typed columns, the same for every source a page reads: a spreadsheet, a
 * CSV a script prints, a JSON answer. A column is a date or a number only if all its values are one;
 * dates are kept as `YYYY-MM-DD` (or with `THH:MM`), a clock time of the place, never moved by a zone.
 * A date written `17/10/2026`, `17-10-2026` or `17/10/26` is one too: a day above 12 tells the order;
 * a column where none does is read day first or month first as the caller says, and says which.
 */

/** The most a page keeps of one source: what a phone can still draw. */
export const SOURCE_LIMITS = { bytes: 20 * 1024 * 1024, rows: 50_000, cols: 100 } as const;

const ISO = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::\d{2}(?:\.\d+)?)?)?$/;
/** A date as written, `YYYY-MM-DD` or `YYYY-MM-DDTHH:MM`, when it is a real calendar date. */
export function isoDate(s: string): string | null {
  const m = ISO.exec(s.trim());
  if (!m) return null;
  return realDay(Number(m[1]), Number(m[2]), Number(m[3])) ? (m[4] ? `${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}` : `${m[1]}-${m[2]}-${m[3]}`) : null;
}

/** Whether year, month and day name a day the calendar has. */
export function realDay(y: number, mo: number, d: number): boolean {
  const t = new Date(Date.UTC(y, mo - 1, d));
  return t.getUTCFullYear() === y && t.getUTCMonth() === mo - 1 && t.getUTCDate() === d;
}

/** Day first (`17/10/2026`) or month first (`10/17/2026`). */
export type DateOrder = 'dmy' | 'mdy';

const NUMERIC = /^(\d{1,2})([/.-])(\d{1,2})\2(\d{4}|\d{2})(?:[ T](\d{1,2}):(\d{2})(?::\d{2})?)?$/;
const pad = (n: number) => String(n).padStart(2, '0');

/** A date written with slashes, dashes or dots in `order`, when it is a real day; a two-digit year as Excel reads it (00–29 is 2000–2029). */
export function numericDate(s: string, order: DateOrder): string | null {
  const m = NUMERIC.exec(s.trim());
  if (!m) return null;
  const [d, mo] = order === 'dmy' ? [Number(m[1]), Number(m[3])] : [Number(m[3]), Number(m[1])];
  const y = m[4]!.length === 2 ? Number(m[4]) + (Number(m[4]) < 30 ? 2000 : 1900) : Number(m[4]);
  if (!realDay(y, mo, d)) return null;
  const day = `${y}-${pad(mo)}-${pad(d)}`;
  if (m[5] === undefined) return day;
  return Number(m[5]) < 24 && Number(m[6]) < 60 ? `${day}T${pad(Number(m[5]))}:${m[6]}` : null;
}

/** Whether an undecided `05/06/2026` is the 5th of June: Battuta in Spanish, or a zone in Europe. */
export const dayFirstFor = (lang: string | undefined, zone: string | undefined): boolean =>
  lang === 'es' || /^(Europe\/|Atlantic\/(Canary|Madeira|Azores|Faroe|Reykjavik)$)/.test(zone ?? '');

/** A number as a CSV or a cell writes it: `1234.5`, `1234,5` (with `;` between values), `12 %`. */
export function numberOf(s: string, decimalComma: boolean): number | null {
  let t = s.trim().replace(/\u00a0/g, ' ');
  const pct = t.endsWith('%');
  if (pct) t = t.slice(0, -1).trim();
  if (decimalComma) t = t.replace(/\.(?=\d{3}(\D|$))/g, '').replace(',', '.');
  if (!/^-?(?:\d+)(?:\.\d+)?$/.test(t)) return null;
  const n = Number(t);
  return Number.isFinite(n) ? (pct ? Number((n / 100).toPrecision(15)) : n) : null;
}

export interface Typed {
  columns: { name: string; type: ColumnType }[];
  rows: Cell[][];
  /** The columns of dates whose order nothing in them told: the order they were read in. */
  dateOrder?: { column: string; order: DateOrder }[];
}

/**
 * Header and rows of strings typed column by column: the first row with something in it names the
 * columns. `dayFirst`: how a column of dates that never says its order is read.
 */
export function typed(raw: (string | null)[][], decimalComma: boolean, dayFirst = true): Typed {
  const at = raw.findIndex((r) => r.some((v) => v !== null && v.trim() !== ''));
  const header = at < 0 ? [] : raw[at]!;
  const body = at < 0 ? [] : raw.slice(at + 1).filter((r) => r.some((v) => v !== null && v.trim() !== ''));
  const width = Math.min(SOURCE_LIMITS.cols, Math.max(header.length, ...body.map((r) => r.length)));
  const names: string[] = [];
  for (let i = 0; i < width; i++) {
    const base = (header[i] ?? '').trim() || `${i + 1}`;
    let name = base;
    for (let k = 2; names.includes(name); k++) name = `${base} (${k})`;
    names.push(name);
  }
  const orders: (DateOrder | null)[] = names.map(() => null);
  const dateOrder: NonNullable<Typed['dateOrder']> = [];
  const types: ColumnType[] = names.map((name, i) => {
    const vals = body.map((r) => (r[i] ?? '').trim()).filter(Boolean);
    if (!vals.length) return 'text';
    if (vals.every((v) => isoDate(v) !== null)) return 'date';
    const dmy = vals.every((v) => numericDate(v, 'dmy') !== null);
    const mdy = vals.every((v) => numericDate(v, 'mdy') !== null);
    if (dmy || mdy) {
      const order: DateOrder = dmy && mdy ? (dayFirst ? 'dmy' : 'mdy') : dmy ? 'dmy' : 'mdy';
      if (dmy && mdy) dateOrder.push({ column: name, order });
      orders[i] = order;
      return 'date';
    }
    if (vals.every((v) => numberOf(v, decimalComma) !== null)) return 'number';
    return 'text';
  });
  const rows = body.map((r) => names.map((_, i): Cell => {
    const v = (r[i] ?? '').trim();
    if (!v) return null;
    if (types[i] === 'date') return orders[i] ? numericDate(v, orders[i]!) : isoDate(v);
    return types[i] === 'number' ? numberOf(v, decimalComma) : v;
  }));
  return { columns: names.map((name, i) => ({ name, type: types[i]! })), rows, ...(dateOrder.length ? { dateOrder } : {}) };
}
