import { isoDate } from './csv.ts';
import { parseFormula } from './formula.ts';
import { EXPORT_LIMITS } from './limits.ts';
import { sheetName, colName, type XCell, type XSheet } from './xlsx-write.ts';

/**
 * The sheets a session gives `export_file` for a workbook (spec 6), checked and made ready to
 * write: each value as it was given (a number is a number, a text is text, never a formula,
 * whatever it starts with), dates as `{ date }`, formulas only as `{ formula }` and only what
 * `parseFormula` takes, referring to sheets of this workbook by the names given. Past a cap, or
 * with a formula refused, nothing is written: the session is told what to change.
 */
export type ToolCell = string | number | boolean | null | { formula: string } | { date: string };
export interface ToolSheet { name: string; rows: ToolCell[][]; header?: boolean }

export const SHEET_LIMITS = {
  /** Sheets of one workbook. */
  sheets: 50,
  /**
   * Cells given for all the sheets of one call. A call to Battuta's tools carries at most 1 MB
   * (the gateway's cap): with typical values (texts, numbers, dates, a formula a row) some 80 000
   * cells fit, so 50 000 is reachable and leaves room for longer texts.
   */
  cells: 50_000,
  /** Problems listed back at most. */
  problems: 8,
} as const;

export function toolSheets(given: ToolSheet[]): { ok: true; sheets: XSheet[]; formulas: number } | { ok: false; error: string } {
  if (!given.length) return { ok: false, error: 'Give at least one sheet.' };
  if (given.length > SHEET_LIMITS.sheets) return { ok: false, error: `At most ${SHEET_LIMITS.sheets} sheets in one workbook.` };
  let cells = 0;
  for (const s of given) {
    if (s.rows.length > EXPORT_LIMITS.rows) return { ok: false, error: `Sheet «${s.name}» has more rows than Excel holds (${EXPORT_LIMITS.rows}).` };
    for (const r of s.rows) {
      if (r.length > EXPORT_LIMITS.cols) return { ok: false, error: `Sheet «${s.name}» has more columns than Excel holds (${EXPORT_LIMITS.cols}).` };
      cells += r.length;
    }
  }
  if (cells > SHEET_LIMITS.cells) return { ok: false, error: `Too many cells for one call (${cells}; at most ${SHEET_LIMITS.cells}, what fits in one call). Write the data as a CSV file in the folder and convert it with \`source\` instead.` };
  // Two sheets with the same name: a formula could not say which one it means.
  const seen = new Set<string>();
  for (const s of given) {
    const key = s.name.trim().toLowerCase();
    if (seen.has(key)) return { ok: false, error: `Two sheets are called «${s.name}»: give each sheet its own name.` };
    seen.add(key);
  }
  // The names the sheets will have, and how formulas may call them: by the name given or the one written.
  const taken = new Set<string>();
  const names = given.map((s) => sheetName(s.name, taken));
  const byName = new Map<string, string>();
  // By the name written, and then by the name given, which wins: a formula means the sheet it was told.
  names.forEach((n) => byName.set(n.toLowerCase(), n));
  given.forEach((s, i) => byName.set(s.name.trim().toLowerCase(), names[i]!));
  const problems: string[] = [];
  let formulas = 0;
  const sheets: XSheet[] = given.map((s, i) => {
    const rows: XCell[][] = s.rows.map((row, r) => row.map((v, c): XCell => {
      if (v === null || typeof v === 'string' || typeof v === 'boolean') return v;
      if (typeof v === 'number') {
        if (Number.isFinite(v)) return v;
        problems.push(`«${names[i]}»!${colName(c)}${r + 1}: not a finite number`);
        return null;
      }
      if ('formula' in v) {
        const got = parseFormula(v.formula, byName);
        if (got.ok) { formulas++; return { f: got.text }; }
        problems.push(`«${names[i]}»!${colName(c)}${r + 1}: ${got.error}`);
        return null;
      }
      const d = isoDate(v.date);
      if (d) return d;
      problems.push(`«${names[i]}»!${colName(c)}${r + 1}: «${v.date}» is not a date as YYYY-MM-DD or YYYY-MM-DD HH:MM`);
      return null;
    }));
    // A header when said; otherwise a first row of text over more rows is one, as for a CSV.
    const header = s.header ?? (rows.length > 1 && rows[0]!.length > 0 && rows[0]!.every((x) => typeof x === 'string' || x === null));
    return { name: names[i]!, rows, header };
  });
  if (problems.length) {
    const more = problems.length > SHEET_LIMITS.problems ? ` (and ${problems.length - SHEET_LIMITS.problems} more)` : '';
    return { ok: false, error: `Nothing was written. Fix these cells: ${problems.slice(0, SHEET_LIMITS.problems).join('; ')}${more}.` };
  }
  return { ok: true, sheets, formulas };
}
