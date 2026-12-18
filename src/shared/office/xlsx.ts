import type { SheetCell, SheetPage, SheetRow, Workbook } from './model.ts';
import type { Package } from './package.ts';
import { clip, mainPart, relOfType, relsOf, xmlPart } from './ooxml.ts';
import { kid, kidsOf, scanXml } from './xml.ts';

/**
 * Excel workbooks (xlsx, xlsm, xltx, xltm): each sheet as a table of its stored values (spec 6),
 * read as far as the rows asked for and then stopped. Formulas are not recalculated:
 * the last value Excel saved is shown. Dates (by their number format) as dates, percentages as
 * percentages; other numbers as stored.
 */
export const MAX_COLS = 100;

/** Built-in number formats that are dates or times (ECMA-376, 18.8.30). */
const DATE_IDS = new Set([14, 15, 16, 17, 18, 19, 20, 21, 22, 27, 30, 36, 45, 46, 47, 50, 57]);
const TIME_ONLY = new Set([18, 19, 20, 21, 45, 46, 47]);

function isDateCode(code: string): boolean {
  // Quoted text, escapes and [colour]/[locale] parts say nothing; what is left needs d, m, y, h or s.
  const bare = code.replace(/"[^"]*"|\\.|\[[^\]]*\]/g, '');
  return /[dmyhs]/i.test(bare) && !/[#0?]/.test(bare.replace(/s+\.0+/gi, ''));
}

const colIndex = (ref: string) => { let n = 0; for (const ch of ref) { const c = ch.charCodeAt(0); if (c < 65 || c > 90) break; n = n * 26 + (c - 64); } return n - 1; };

/** A stored number as people read it: no float noise (0.1 + 0.2 shows 0.3). */
export function cleanNumber(v: string): string {
  const n = Number(v);
  if (!Number.isFinite(n) || v.trim() === '') return v;
  return String(Number(n.toPrecision(15)));
}

/**
 * A duration in days, counted in the unit between brackets (`[h]:mm:ss`, `[mm]:ss`, `[ss]`):
 * 1.5 is 36:00:00 in hours, 0.01 is 14:24 in minutes.
 */
export function elapsed(days: number, unit: 'h' | 'm' | 's' = 'h'): string {
  const total = Math.round(Math.abs(days) * 86_400);
  const p = (x: number) => String(x).padStart(2, '0');
  const sign = days < 0 ? '-' : '';
  if (unit === 's') return `${sign}${total}`;
  if (unit === 'm') return `${sign}${Math.floor(total / 60)}:${p(total % 60)}`;
  return `${sign}${Math.floor(total / 3600)}:${p(Math.floor(total / 60) % 60)}:${p(total % 60)}`;
}

function serialDate(v: number, date1904: boolean, kind: 'date' | 'time' | 'both'): string {
  const epoch = date1904 ? Date.UTC(1904, 0, 1) : Date.UTC(1899, 11, 30);
  const d = new Date(epoch + Math.round(v * 86_400_000));
  if (Number.isNaN(d.getTime())) return String(v);
  const iso = d.toISOString();
  const time = iso.slice(11, iso.endsWith(':00.000Z') ? 16 : 19);
  if (kind === 'time') return time;
  return kind === 'both' || v % 1 !== 0 ? `${iso.slice(0, 10)} ${time}` : iso.slice(0, 10);
}

type Elapsed = 'elapsed-h' | 'elapsed-m' | 'elapsed-s';
interface Styles { kinds: ('date' | 'time' | 'both' | Elapsed | 'percent' | null)[] }

async function readStyles(pkg: Package, path: string | null): Promise<Styles> {
  const xml = path ? await xmlPart(pkg, path, 8 * 1024 * 1024) : null;
  if (!xml) return { kinds: [] };
  const codes = new Map<number, string>();
  for (const f of kidsOf(kid(xml, 'x:numFmts'), 'x:numFmt')) codes.set(Number(f.attrs.numFmtId), f.attrs.formatCode ?? '');
  const kinds = kidsOf(kid(xml, 'x:cellXfs'), 'x:xf').map((xf) => {
    const id = Number(xf.attrs.numFmtId ?? 0);
    const code = codes.get(id);
    if (code !== undefined) {
      // `[h]:mm:ss`: a duration, whose hours go past 24 (also `[mm]:ss`).
      const unit = /\[(h+|m+|s+)\]/i.exec(code)?.[1]?.[0]?.toLowerCase();
      if (unit) return `elapsed-${unit}` as Elapsed;
      if (isDateCode(code)) return /[dy]/i.test(code.replace(/"[^"]*"|\[[^\]]*\]/g, '')) ? (/[hs]/i.test(code) ? 'both' : 'date') : 'time';
      return code.includes('%') ? 'percent' : null;
    }
    if (id === 46) return 'elapsed-h';
    if (DATE_IDS.has(id)) return TIME_ONLY.has(id) ? 'time' : id === 22 ? 'both' : 'date';
    return id === 9 || id === 10 ? 'percent' : null;
  });
  return { kinds };
}

/** Shared strings, read by scanning (a big table is not built as a tree). Phonetic runs left out. */
async function readStrings(pkg: Package, path: string | null): Promise<string[]> {
  const got = path ? await pkg.text(path) : null;
  if (!got) return [];
  const out: string[] = [];
  let cur: string | null = null;
  let inT = false;
  let phonetic = 0;
  scanXml(got.text, {
    open(name) {
      if (name === 'x:si') cur = '';
      else if (name === 'x:rPh') phonetic++;
      else if (name === 'x:t') inT = true;
    },
    close(name) {
      if (name === 'x:si') { out.push(cur ?? ''); cur = null; } else if (name === 'x:rPh') phonetic--;
      else if (name === 'x:t') inT = false;
    },
    text(t) { if (inT && !phonetic && cur !== null) cur += t; },
  });
  return out;
}

export async function readXlsx(pkg: Package): Promise<Workbook> {
  const main = await mainPart(pkg, 'xl/workbook.xml');
  const rels = await relsOf(pkg, main);
  const wb = await xmlPart(pkg, main, 8 * 1024 * 1024);
  const date1904 = ['1', 'true'].includes(kid(wb ?? undefined, 'x:workbookPr')?.attrs.date1904 ?? '');
  const sheets = kidsOf(kid(wb ?? undefined, 'x:sheets'), 'x:sheet').map((s) => ({
    name: s.attrs.name ?? '',
    hidden: s.attrs.state === 'hidden' || s.attrs.state === 'veryHidden',
    path: rels.get(s.attrs['r:id'] ?? '')?.target ?? null,
  })).filter((s) => s.path && pkg.has(s.path));
  let strings: Promise<string[]> | null = null;
  let styles: Promise<Styles> | null = null;
  // The last sheet read stays: «Ver más filas» reads it further without inflating it again.
  let last: { index: number; got: Promise<{ text: string; cut: boolean } | null> } | null = null;
  return {
    sheets: sheets.map((s) => (s.hidden ? { name: s.name, hidden: true as const } : { name: s.name })),
    async read(index, maxRows) {
      const sheet = sheets[index];
      if (!sheet) throw new Error('not-found');
      strings ??= readStrings(pkg, relOfType(rels, '/sharedStrings'));
      styles ??= readStyles(pkg, relOfType(rels, '/styles'));
      const [ss, st] = await Promise.all([strings, styles]);
      // A budget of its own per sheet: switching sheets does not use up the document's.
      if (last?.index !== index) last = { index, got: pkg.fresh().text(sheet.path!, { partial: true }) };
      const got = await last.got;
      return readSheet(got?.text ?? '', !!got?.cut, maxRows, ss, st, date1904);
    },
  };
}

function readSheet(xml: string, cut: boolean, maxRows: number, ss: string[], st: Styles, date1904: boolean): SheetPage {
  const rows: SheetRow[] = [];
  let total: number | null = null;
  let more = false;
  let wide = false;
  let cols = 0;
  let row: SheetRow | null = null;
  let nextRow = 1;
  let cell: { col: number; t: string; s: number } | null = null;
  let nextCol = 0;
  let value = '';
  let inline = '';
  let formula = '';
  let where: 'v' | 't' | 'f' | null = null;
  scanXml(xml, {
    open(name, a) {
      switch (name) {
        case 'x:dimension': {
          const m = /:?[A-Z]+(\d+)$/.exec(a.ref ?? '');
          if (m) total = Number(m[1]);
          break;
        }
        case 'x:row': {
          if (rows.length >= maxRows) { more = true; return false; }
          const n = Number(a.r) || nextRow;
          nextRow = n + 1;
          row = { n, cells: [] };
          nextCol = 0;
          break;
        }
        case 'x:c': {
          const col = a.r ? colIndex(a.r) : nextCol;
          nextCol = col + 1;
          cell = { col, t: a.t ?? 'n', s: Number(a.s ?? 0) || 0 };
          value = ''; inline = ''; formula = '';
          break;
        }
        case 'x:v': where = 'v'; break;
        case 'x:f': if (cell) where = 'f'; break;
        case 'x:t': if (cell) where = 't'; break;
        default: break;
      }
    },
    close(name) {
      if (name === 'x:v' || name === 'x:t' || name === 'x:f') where = null;
      else if (name === 'x:c' && cell && row) {
        // A formula saved without its value (to be calculated on opening): shown as the formula.
        const c = toCell(cell.t, value, inline, cell.s, ss, st, date1904) ?? (formula && !value ? { v: clip(`=${formula}`) } : null);
        if (c && cell.col >= 0) {
          if (cell.col >= MAX_COLS) wide = true;
          else { row.cells[cell.col] = c; cols = Math.max(cols, cell.col + 1); }
        }
        cell = null;
      } else if (name === 'x:row' && row) {
        for (let i = 0; i < row.cells.length; i++) row.cells[i] ??= null;
        rows.push(row);
        row = null;
      }
    },
    text(t) { if (where === 'v') value += t; else if (where === 't') inline += t; else if (where === 'f') formula += t; },
  });
  // A row cut by the cap is not shown half read.
  return { rows, more: more || cut, cols, wide, total, cut };
}

function toCell(t: string, v: string, inline: string, s: number, ss: string[], st: Styles, date1904: boolean): SheetCell | null {
  switch (t) {
    case 's': { const str = ss[Number(v)]; return str ? { v: clip(str) } : null; }
    case 'inlineStr': return inline ? { v: clip(inline) } : null;
    case 'str': return v ? { v: clip(v) } : null;
    case 'b': return { v: v === '1' ? 'TRUE' : 'FALSE', bool: true };
    case 'e': return { v };
    default: {
      if (v === '') return null;
      const kind = st.kinds[s];
      const n = Number(v);
      if (kind?.startsWith('elapsed-') && Number.isFinite(n)) return { v: elapsed(n, kind.slice(8) as 'h' | 'm' | 's'), num: true };
      if ((kind === 'date' || kind === 'time' || kind === 'both') && Number.isFinite(n)) return { v: serialDate(n, date1904, kind), num: true };
      if (kind === 'percent' && Number.isFinite(n)) return { v: `${cleanNumber(String(n * 100))} %`, num: true };
      return { v: cleanNumber(v), num: true };
    }
  }
}
