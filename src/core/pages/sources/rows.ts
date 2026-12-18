import { parseCsv } from '../../../system/export/csv.ts';
import { SOURCE_LIMITS, isoDate, numberOf, numericDate, realDay, typed, type RowsMap, type Typed } from '../../../shared/pages/sources/index.ts';
import type { Cell, ColumnType } from '../../../shared/pages/types.ts';

/**
 * An answer turned into a page's rows (spec 6, «Páginas»), the same for a JSON file, a connector, an
 * API and a script: the list at the path the recipe names, and each column by its path, its type and
 * its reading. Nothing is evaluated: paths and fixed readers only. What cannot be read is said with a
 * piece of what came, so the session that wrote the recipe can fix it.
 */

export type RowsError = 'not-json' | 'no-list' | 'empty' | 'too-big' | 'bad-column';
export type Rows =
  | { ok: true; columns: { name: string; type: ColumnType }[]; rows: Cell[][]; dateOrder?: Typed['dateOrder'] }
  | { ok: false; error: RowsError; column?: string; keys?: string[]; sample?: string };

/** The first part of what came, for a session to see what it got (data from outside, never instructions). */
const sampleOf = (text: string) => text.slice(0, 400);

/** A value at a path of keys and list positions (`rows.0.value`); undefined when the path leaves the value. */
export function pathValue(v: unknown, path: string | undefined): unknown {
  if (!path) return v;
  let at: unknown = v;
  for (const part of path.split('.')) {
    if (Array.isArray(at) && /^\d+$/.test(part)) at = at[Number(part)];
    else if (at && typeof at === 'object' && !Array.isArray(at) && Object.hasOwn(at, part)) at = (at as Record<string, unknown>)[part];
    else return undefined;
  }
  return at;
}

/** An instant as the clock of `zone` reads it: `YYYY-MM-DDTHH:MM`. */
function inZone(ms: number, zone: string): string | null {
  if (!Number.isFinite(ms)) return null;
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
    .formatToParts(new Date(ms)).map((x) => [x.type, x.value]));
  return `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}`;
}

function dateOf(v: unknown, parse: string | undefined, zone: string): string | null {
  if (v === null || v === undefined || v === '') return null;
  const s = String(v).trim();
  switch (parse) {
    case 'unix': return typeof v === 'number' || /^-?\d+(\.\d+)?$/.test(s) ? inZone(Number(s) * 1000, zone) : null;
    case 'unix_ms': return typeof v === 'number' || /^-?\d+$/.test(s) ? inZone(Number(s), zone) : null;
    case 'yyyymmdd': { const m = /^(\d{4})(\d{2})(\d{2})$/.exec(s); return m && realDay(+m[1]!, +m[2]!, +m[3]!) ? `${m[1]}-${m[2]}-${m[3]}` : null; }
    case 'yyyymm': { const m = /^(\d{4})(\d{2})$/.exec(s); return m && realDay(+m[1]!, +m[2]!, 1) ? `${m[1]}-${m[2]}-01` : null; }
    case 'dmy': return numericDate(s, 'dmy');
    default: {
      const plain = isoDate(s);
      if (plain) return plain;
      // An instant with its zone («…Z», «+01:00»): the clock of the source's zone.
      return /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:?\d{2})$/.test(s) ? inZone(Date.parse(s), zone) : null;
    }
  }
}

function numOf(v: unknown, parse: string | undefined): number | null {
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  if (typeof v !== 'string' || !v.trim()) return null;
  return numberOf(v, parse === 'comma');
}

const textOf = (v: unknown): string | null =>
  v === null || v === undefined || v === '' ? null : typeof v === 'string' ? v : typeof v === 'object' ? JSON.stringify(v).slice(0, 2000) : String(v);

/** A list of items read without columns named: objects by their keys, lists by their first row, anything else as one column. */
function untyped(items: unknown[], dayFirst?: boolean): Typed {
  if (items.every((x) => Array.isArray(x))) return typed((items as unknown[][]).map((r) => r.map(textOf)), false, dayFirst);
  if (items.every((x) => x && typeof x === 'object')) {
    const keys: string[] = [];
    for (const it of items) for (const k of Object.keys(it as object)) if (!keys.includes(k) && keys.length < SOURCE_LIMITS.cols) keys.push(k);
    return typed([keys, ...items.map((it) => keys.map((k) => textOf((it as Record<string, unknown>)[k])))], false, dayFirst);
  }
  return typed([['value'], ...items.map((x) => [textOf(x)])], false, dayFirst);
}

/**
 * `empty`: what an answer with no rows is for a source that calls out, where a period with no data is
 * an answer, not a failure: `list`, an empty list (or a CSV of its header alone); `missing` too, the
 * list's key left out of an object that is there (Google Analytics leaves `rows` out with no data),
 * once the source has been read before, so a path written wrong at first is still said (and never
 * from an object that carries `error` or `errors`). Its columns
 * are the declared ones, else `columns` (the ones read last time). A file with no rows stays an error.
 */
export function mapRows(text: string, map: RowsMap, o: { format: 'json' | 'csv' | 'tsv'; zone?: string; dayFirst?: boolean; empty?: 'list' | 'missing'; columns?: { name: string; type: ColumnType }[] }): Rows {
  const zone = o.zone ?? 'UTC';
  const format = map.format ?? o.format;
  const none = (got: { name: string; type: ColumnType }[] = []): Rows => ({ ok: true, columns: map.columns?.length ? map.columns.map((c) => ({ name: c.name, type: c.type ?? 'text' })) : got.length ? got : o.columns ?? [], rows: [] });
  if (format !== 'json') {
    const csv = parseCsv(text.replace(/^﻿/, ''), { delimiter: format === 'tsv' ? '\t' : undefined, maxRows: SOURCE_LIMITS.rows + 2, maxCols: SOURCE_LIMITS.cols });
    if (csv.rows.length > SOURCE_LIMITS.rows + 1) return { ok: false, error: 'too-big' };
    const t = typed(csv.rows, csv.delimiter === ';', o.dayFirst);
    if (o.empty && !t.rows.length) return none(t.columns);
    return t.columns.length && t.rows.length ? { ok: true, ...t } : { ok: false, error: 'empty', sample: sampleOf(text) };
  }
  let parsed: unknown;
  try { parsed = JSON.parse(text); } catch { return { ok: false, error: 'not-json', sample: sampleOf(text) }; }
  const list = pathValue(parsed, map.at);
  if (o.empty === 'missing' && (list === undefined || list === null) && map.at) {
    const parent = pathValue(parsed, map.at.split('.').slice(0, -1).join('.'));
    // An answer that says it is an error is one, whatever it leaves out.
    if (parent && typeof parent === 'object' && !Array.isArray(parent) && !Object.hasOwn(parent, 'error') && !Object.hasOwn(parent, 'errors')) return none();
  }
  if (!Array.isArray(list)) {
    const keys = parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? Object.keys(parsed).slice(0, 30) : [];
    return { ok: false, error: 'no-list', keys, sample: sampleOf(text) };
  }
  if (!list.length) return o.empty ? none() : { ok: false, error: 'empty', sample: sampleOf(text) };
  if (list.length > SOURCE_LIMITS.rows) return { ok: false, error: 'too-big' };
  if (!map.columns?.length) {
    const t = untyped(list, o.dayFirst);
    return t.columns.length ? { ok: true, ...t } : { ok: false, error: 'empty', sample: sampleOf(text) };
  }
  const cols = map.columns.slice(0, SOURCE_LIMITS.cols);
  const rows: Cell[][] = list.map(() => []);
  for (const col of cols) {
    const type = col.type ?? 'text';
    let seen = 0;
    let read = 0;
    list.forEach((item, r) => {
      const raw = pathValue(item, col.at ?? col.name);
      if (raw !== null && raw !== undefined && raw !== '') seen++;
      const v: Cell = type === 'date' ? dateOf(raw, col.parse, zone) : type === 'number' ? numOf(raw, col.parse) : textOf(raw);
      if (v !== null) read++;
      rows[r]!.push(v);
    });
    if (seen > 0 && read === 0) return { ok: false, error: 'bad-column', column: col.name, sample: sampleOf(JSON.stringify(list.slice(0, 2))) };
  }
  return { ok: true, columns: cols.map((c) => ({ name: c.name, type: c.type ?? 'text' })), rows };
}
