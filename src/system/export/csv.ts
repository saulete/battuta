import { EXPORT_LIMITS, ExportError } from './limits.ts';
import type { XCell } from './xlsx-write.ts';

/**
 * A CSV read for «Descargar como Excel» (spec 6): quotes, line breaks inside quotes and any line
 * ending, its delimiter found by itself (comma, semicolon, tab or bar). Each value is then typed
 * the way a person reading it would: numbers as numbers, ISO dates as dates, percentages as
 * percentages; anything else stays text. A text that looks like a formula (`=`, `+`, `-`, `@`)
 * is only ever text: a workbook Battuta writes never holds a formula from a CSV.
 */
export interface CsvOptions { delimiter?: string; maxRows?: number; maxCols?: number; maxCells?: number }

const CANDIDATES = [',', ';', '\t', '|'];

/** The delimiter that splits the first lines the same way most often (quotes respected). */
function sniff(text: string): string {
  const lines: string[] = [];
  let cur = '';
  let quoted = false;
  for (let i = 0; i < text.length && i < 64 * 1024 && lines.length < 20; i++) {
    const ch = text[i]!;
    if (ch === '"') quoted = !quoted;
    if (!quoted && (ch === '\n' || ch === '\r')) { if (cur) lines.push(cur); cur = ''; continue; }
    if (!quoted) cur += ch;
  }
  if (cur && lines.length < 20) lines.push(cur);
  let best = ','; let score = 0;
  for (const d of CANDIDATES) {
    const counts = lines.map((l) => l.split(d).length - 1);
    const first = counts[0] ?? 0;
    if (!first) continue;
    const same = counts.filter((c) => c === first).length;
    if (same > score) { best = d; score = same; }
  }
  return best;
}

export function parseCsv(input: string, o: CsvOptions = {}): { rows: string[][]; delimiter: string } {
  let text = input.charCodeAt(0) === 0xfeff ? input.slice(1) : input;
  // `sep=;` on the first line (as Excel writes it) names the delimiter; it is not a row.
  const sep = /^sep=([^\r\n])(?:\r\n|\r|\n|$)/.exec(text);
  if (sep) text = text.slice(sep[0].length);
  const delimiter = o.delimiter ?? sep?.[1] ?? sniff(text);
  const maxRows = o.maxRows ?? EXPORT_LIMITS.rows;
  const maxCols = o.maxCols ?? EXPORT_LIMITS.cols;
  const maxCells = o.maxCells ?? EXPORT_LIMITS.cells;
  const d = delimiter.charCodeAt(0);
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let cells = 0;
  let i = 0;
  const n = text.length;
  const endField = () => {
    row.push(field);
    field = '';
    if (++cells > maxCells) throw new ExportError('too-many-cells');
    if (row.length > maxCols) throw new ExportError('too-many-columns');
  };
  const endRow = () => {
    endField();
    rows.push(row);
    row = [];
    if (rows.length > maxRows) throw new ExportError('too-many-rows');
  };
  while (i < n) {
    const c = text.charCodeAt(i);
    if (c === 34 && field === '') {
      // A quoted field: up to the quote that is not doubled; what follows it up to the delimiter is kept too.
      i++;
      let start = i;
      for (;;) {
        const q = text.indexOf('"', i);
        if (q < 0) { field += text.slice(start); i = n; break; }
        if (text.charCodeAt(q + 1) === 34) { field += text.slice(start, q + 1); i = q + 2; start = i; continue; }
        field += text.slice(start, q);
        i = q + 1;
        break;
      }
      continue;
    }
    if (c === d) { endField(); i++; continue; }
    if (c === 10 || c === 13) {
      endRow();
      i += c === 13 && text.charCodeAt(i + 1) === 10 ? 2 : 1;
      continue;
    }
    // A plain run up to the next delimiter, quote or line end, taken at once.
    let j = i + 1;
    while (j < n) { const x = text.charCodeAt(j); if (x === d || x === 10 || x === 13 || x === 34) break; j++; }
    field += text.slice(i, j);
    i = j;
  }
  if (field !== '' || row.length) endRow();
  return { rows, delimiter };
}

/** A plain number, no exponent (`1E5` stays text: a code more often than a number). */
const NUM = /^-?(?:0|[1-9]\d*)(?:\.\d+)?$/;
const NUM_COMMA = /^-?(?:0|[1-9]\d*)(?:,\d+)?$/;
/** `1.234,56`: thousands with dots and a decimal comma, only where commas are decimals. */
const NUM_GROUPED = /^-?[1-9]\d{0,2}(?:\.\d{3})+(?:,\d+)?$/;
/** `1.234` where commas are decimals could be either a thousand or one and a bit: left as text. */
const AMBIGUOUS = /^-?[1-9]\d{0,2}\.\d{3}$/;
const DATE = /^(\d{4})-(\d{2})-(\d{2})$/;
const DATETIME = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2}))?$/;
const EPOCH = Date.UTC(1899, 11, 30);
/** Before this, Excel's serial numbers are off by its 1900 leap-year bug: such a date stays text. */
const FIRST_DAY = Date.UTC(1900, 2, 1);

/** At most 15 significant digits: past that a number loses digits (an IBAN, a card), so it stays text. */
const significant = (s: string) => s.replace(/\D/g, '').replace(/^0+/, '').length;

function number(s: string, decimalComma: boolean): number | null {
  if (decimalComma) {
    if (NUM_COMMA.test(s) || NUM_GROUPED.test(s)) {
      if (significant(s) > 15) return null;
      return Number(s.replace(/\./g, '').replace(',', '.'));
    }
    if (AMBIGUOUS.test(s)) return null;
  }
  if (!NUM.test(s) || significant(s) > 15) return null;
  const v = Number(s);
  return Number.isFinite(v) ? v : null;
}

function date(y: string, m: string, d: string, hh = '0', mm = '0', ss = '0'): number | null {
  const [Y, M, D, h, mi, se] = [y, m, d, hh, mm, ss].map(Number) as [number, number, number, number, number, number];
  if (h > 23 || mi > 59 || se > 59) return null;
  const t = Date.UTC(Y, M - 1, D);
  const back = new Date(t);
  if (back.getUTCFullYear() !== Y || back.getUTCMonth() !== M - 1 || back.getUTCDate() !== D || t < FIRST_DAY) return null;
  return (t - EPOCH) / 86_400_000 + (h * 3600 + mi * 60 + se) / 86_400;
}

/** An ISO date (`2026-01-31`) or date and time (`2026-01-31 08:30`, `T` too) as a dated cell; null if it is not one. */
export function isoDate(s: string): XCell | null {
  let m = DATE.exec(s);
  if (m) { const v = date(m[1]!, m[2]!, m[3]!); return v === null ? null : { n: v, fmt: 'date' }; }
  m = DATETIME.exec(s);
  if (m) { const v = date(m[1]!, m[2]!, m[3]!, m[4], m[5], m[6]); return v === null ? null : { n: Number(v.toPrecision(15)), fmt: 'datetime' }; }
  return null;
}

/**
 * A CSV value as a cell. `decimalComma`: the file's delimiter is a semicolon (as in the CSV of
 * spreadsheets in languages that write `12,5`), so `12,5` is a number. With any other delimiter a
 * number never has a comma: `1,234` stays text, never read as 1.234.
 */
export function typeCell(s: string, decimalComma: boolean): XCell {
  if (s === '') return null;
  const n = number(s, decimalComma);
  if (n !== null) return n;
  let m = DATE.exec(s);
  if (m) { const v = date(m[1]!, m[2]!, m[3]!); return v === null ? s : { n: v, fmt: 'date' }; }
  m = DATETIME.exec(s);
  if (m) { const v = date(m[1]!, m[2]!, m[3]!, m[4], m[5], m[6]); return v === null ? s : { n: Number(v.toPrecision(15)), fmt: 'datetime' }; }
  const pct = /^(.+?) ?%$/.exec(s);
  if (pct) {
    const p = number(pct[1]!, decimalComma);
    if (p !== null) return { n: Number((p / 100).toPrecision(15)), fmt: Number.isInteger(p) ? 'percent' : 'percent2' };
  }
  return s;
}
