import type { ExportError, Converted } from '../system/export/convert.ts';
import { notesHeader } from '../shared/export-formats.ts';

/**
 * The HTTP side of a file conversion (spec 6), shared by the panels' «Descargar como…» and a
 * task's «Exportar a Word»: what each conversion failure answers, and the headers a converted
 * file goes out with as a download.
 */
const EXPORT_STATUS: Record<string, number> = {
  unsupported: 415, 'not-text': 415, 'too-big': 413, 'too-many-rows': 413, 'too-many-columns': 413,
  'too-many-cells': 413, 'too-many-blocks': 413, busy: 503, timeout: 503, failed: 500,
};

/** The HTTP status of a refused conversion: its cap or kind, or 500 for anything else. */
export const exportStatusOf = (e: ExportError): number => EXPORT_STATUS[e.message] ?? 500;

/** The headers of a file sent as a download (never rendered by the browser as a page). */
export const attachmentHeaders = (name: string): Record<string, string> => ({
  'content-type': 'application/octet-stream',
  'content-disposition': `attachment; filename*=UTF-8''${encodeURIComponent(name)}`,
  'x-content-type-options': 'nosniff',
  'cache-control': 'no-store',
});

/** The headers of a converted file: its download name, length and what the conversion noted. */
export const exportHeaders = (out: Converted): Record<string, string> => ({
  ...attachmentHeaders(out.name),
  'content-length': String(out.data.byteLength),
  'x-battuta-export-notes': notesHeader(out.notes),
});
