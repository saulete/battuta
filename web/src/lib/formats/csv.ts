/**
 * CSV and TSV as a table (spec 6): quotes, doubled quotes and line breaks inside a cell, a BOM,
 * Excel's `sep=;` first line, and the separator found from the file (Spain's Excel writes `;`).
 */
const CANDIDATES = [',', ';', '\t', '|'];

/** Records of `text` split by `sep`, at most `max` of them (`more`: there were others). */
export function parseCsv(text: string, sep: string, max = Infinity): { rows: string[][]; more: boolean } {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;
  let i = text.charCodeAt(0) === 0xfeff ? 1 : 0;
  const n = text.length;
  const endRow = () => { row.push(cell); rows.push(row); row = []; cell = ''; };
  for (; i < n; i++) {
    const c = text[i]!;
    if (quoted) {
      if (c === '"') {
        if (text[i + 1] === '"') { cell += '"'; i++; } else quoted = false;
      } else cell += c;
      continue;
    }
    if (c === '"' && cell === '') quoted = true;
    else if (c === sep) { row.push(cell); cell = ''; }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++;
      endRow();
      if (rows.length >= max) return { rows, more: i + 1 < n };
    } else cell += c;
  }
  if (cell !== '' || row.length) endRow();
  return { rows, more: false };
}

/** The separator: `.tsv` is a tab; otherwise the one that splits the first records most evenly. */
export function detectSeparator(text: string, path: string): { sep: string; skip: number } {
  const hint = /^﻿?sep=(.)\r?\n/.exec(text);
  if (hint) return { sep: hint[1]!, skip: hint[0].length };
  if (/\.tsv$/i.test(path)) return { sep: '\t', skip: 0 };
  const sample = text.slice(0, 64 * 1024);
  let best = { sep: ',', score: 0 };
  for (const sep of CANDIDATES) {
    const { rows } = parseCsv(sample, sep, 30);
    // A cut record at the end of the sample is not counted.
    const counts = rows.slice(0, sample.length < text.length ? -1 : undefined).map((r) => r.length);
    const freq = new Map<number, number>();
    for (const c of counts) freq.set(c, (freq.get(c) ?? 0) + 1);
    let mode = 1; let hits = 0;
    for (const [c, h] of freq) if (h > hits || (h === hits && c > mode)) { mode = c; hits = h; }
    const score = mode > 1 ? hits * mode : 0;
    if (score > best.score) best = { sep, score };
  }
  return { sep: best.sep, skip: 0 };
}

/** A cell that reads as a number, an amount or a percentage (aligned to the right). */
export function isNumeric(cell: string): boolean {
  return /^\s*[-+(]?\s*[€$£]?\s*\d[\d.,\s']*\s*(%|€|\$|£)?\)?\s*$/.test(cell) && cell.trim().length < 40;
}
