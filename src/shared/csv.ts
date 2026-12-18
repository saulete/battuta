/**
 * CSV a spreadsheet opens as it is: UTF-8 with a BOM, and every cell taken as text, never as a
 * formula (a value starting with `=`, `+`, `-`, `@`, a tab or a return gets a `'` before it).
 */

/** A cell a spreadsheet takes as text, never as a formula. */
export const csvCell = (value: string, quote = '"'): string => {
  let text = value;
  if (/^\s*[=+\-@\t\r]/.test(text)) text = `'${text}`;
  return `${quote}${text.replaceAll(quote, quote + quote)}${quote}`;
};

/** Rows of text as a whole CSV file: the BOM, the delimiter given, lines ended `\r\n`. */
export const csvText = (rows: readonly (readonly string[])[], sep: string): string =>
  `﻿${rows.map((row) => row.map((value) => csvCell(value)).join(sep)).join('\r\n')}\r\n`;
