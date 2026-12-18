import { openPackage, readXlsx } from '../../../shared/office/index.ts';
import { parseCsv } from '../../../system/export/csv.ts';
import type { Cell, SheetData } from '../../../shared/pages/types.ts';
import { SOURCE_LIMITS, typed, type Typed } from '../../../shared/pages/sources/typed.ts';

/**
 * A spreadsheet of the project turned into a panel's data, with Battuta's own readers (nothing
 * installed): an Excel workbook (.xlsx, .xlsm) or a CSV (.csv, .tsv). The first row with something in
 * it names the columns; each column takes the type all its values share — dates, numbers, or text.
 */

export const SHEET_LIMITS = SOURCE_LIMITS;

export type SheetError = 'format' | 'no-sheet' | 'empty' | 'too-big' | 'unreadable';
export type SheetRead = { ok: true; columns: SheetData['columns']; rows: Cell[][]; sheet?: string; dateOrder?: Typed['dateOrder'] } | { ok: false; error: SheetError; sheets?: string[] };

export const sheetFormat = (name: string): 'xlsx' | 'csv' | null =>
  /\.(xlsx|xlsm)$/i.test(name) ? 'xlsx' : /\.(csv|tsv|txt)$/i.test(name) ? 'csv' : null;

/**
 * Reads `bytes` of a file called `name`; `sheet` picks a workbook's sheet by name (the first visible one
 * if absent). `dayFirst`: how a CSV's dates like `05/06/2026` are read when none of them tells (typed.ts).
 */
export async function readSheetData(name: string, bytes: Uint8Array, sheet?: string, o: { dayFirst?: boolean } = {}): Promise<SheetRead> {
  if (bytes.byteLength > SHEET_LIMITS.bytes) return { ok: false, error: 'too-big' };
  const format = sheetFormat(name);
  if (!format) return { ok: false, error: 'format' };
  try {
    if (format === 'csv') {
      const text = new TextDecoder('utf-8', { fatal: false }).decode(bytes).replace(/^﻿/, '');
      const csv = parseCsv(text, { delimiter: /\.tsv$/i.test(name) ? '\t' : undefined, maxRows: SHEET_LIMITS.rows + 2, maxCols: SHEET_LIMITS.cols });
      if (csv.rows.length > SHEET_LIMITS.rows + 1) return { ok: false, error: 'too-big' };
      const t = typed(csv.rows, csv.delimiter === ';', o.dayFirst);
      return t.columns.length ? { ok: true, ...t } : { ok: false, error: 'empty' };
    }
    const book = await readXlsx(openPackage(bytes));
    const visible = book.sheets.map((s, i) => ({ ...s, i })).filter((s) => !s.hidden);
    const pick = sheet === undefined ? visible[0] : book.sheets.map((s, i) => ({ ...s, i })).find((s) => s.name === sheet);
    if (!pick) return { ok: false, error: 'no-sheet', sheets: visible.map((s) => s.name) };
    const page = await book.read(pick.i, SHEET_LIMITS.rows + 1);
    if (page.more || page.cut) return { ok: false, error: 'too-big' };
    // A cell's text as the reader writes it: a date `YYYY-MM-DD[ HH:MM]`, a number plain, a percentage «12 %».
    const raw = page.rows.map((r) => r.cells.map((c) => (c ? c.v : null)));
    const t = typed(raw, false);
    return t.columns.length ? { ok: true, ...t, sheet: pick.name } : { ok: false, error: 'empty' };
  } catch {
    return { ok: false, error: 'unreadable' };
  }
}
