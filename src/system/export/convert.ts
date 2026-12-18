import { decodeText } from '../text-encoding.ts';
import { parseCsv, typeCell } from './csv.ts';
import { writeDocx } from './docx-write.ts';
import { EXPORT_LIMITS, ExportError } from './limits.ts';
import { markdownBlocks } from './markdown.ts';
import { writeXlsx, type XCell } from './xlsx-write.ts';
import type { Notes } from './xml-write.ts';
import { exportFormats, exportName, exportSource, type ExportFormat } from '../../shared/export-formats.ts';

/**
 * «Descargar como…» (spec 6): a Markdown document as Word, a CSV as Excel.
 * Everything here works on bytes in memory and writes nothing: the caller reads the file (with
 * Ficheros' checks) and hands it over with the pictures it names. Runs in a worker
 * (`export-worker.ts`), so a big file never holds up the server.
 */
export { EXPORT_LIMITS, ExportError, exportFormats, exportName };
export type { ExportFormat, Notes };

const baseOf = (name: string) => name.split(/[\\/]/).pop() ?? '';

export interface ConvertTask {
  /** The file's name or path (its extension says what it is). */
  name: string;
  bytes: Uint8Array;
  to: ExportFormat;
  /** The pictures it names, by their path relative to the document, as read by the caller. */
  images?: Record<string, Uint8Array>;
  /** The time written in the file's properties (tests). */
  when?: number;
}
export interface Converted { name: string; data: Uint8Array; notes: Notes }

function text(bytes: Uint8Array, max: number): string {
  if (bytes.length > max) throw new ExportError('too-big');
  const got = decodeText(Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength));
  if (!got) throw new ExportError('not-text');
  return got.text;
}

export async function convert(t: ConvertTask): Promise<Converted> {
  const kind = exportSource(t.name);
  if (!kind || !exportFormats(t.name).includes(t.to)) throw new ExportError('unsupported');
  const when = t.when !== undefined ? new Date(t.when) : new Date();
  const title = baseOf(t.name).replace(/\.[^.]*$/, '');
  let out: { data: Buffer; notes: Notes };
  if (kind === 'markdown') {
    const doc = markdownBlocks(text(t.bytes, EXPORT_LIMITS.markdownBytes));
    out = writeDocx(doc.blocks, new Map(Object.entries(t.images ?? {})), { title: doc.title ?? title, when });
  } else {
    const csv = parseCsv(text(t.bytes, EXPORT_LIMITS.csvBytes), /\.tsv$/i.test(t.name) ? { delimiter: '\t' } : {});
    // Only a semicolon file writes decimals with a comma; a tab or a bar does not say so.
    const decimalComma = csv.delimiter === ';';
    const rows: XCell[][] = csv.rows.map((r) => r.map((v) => typeCell(v, decimalComma)));
    // A first row of text over more rows is a header: bold, and it stays in view.
    const header = rows.length > 1 && rows[0]!.length > 0 && rows[0]!.every((c) => typeof c === 'string' || c === null);
    out = writeXlsx([{ name: title, rows, header }], { title, when });
  }
  if (out.data.length > EXPORT_LIMITS.outputBytes) throw new ExportError('too-big');
  return { name: exportName(t.name, t.to), data: new Uint8Array(out.data.buffer, out.data.byteOffset, out.data.byteLength), notes: out.notes };
}
