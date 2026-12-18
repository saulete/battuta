/**
 * «Descargar como…» (spec 6): which files convert to what, by their name. Shared by the server,
 * which converts, and the page, which offers it: a Markdown document as Word, a CSV (or TSV) as Excel.
 */
export type ExportFormat = 'docx' | 'xlsx';
export const EXPORT_FORMATS: readonly ExportFormat[] = ['docx', 'xlsx'];

export type ExportSource = 'markdown' | 'csv';
const SOURCE: Record<string, ExportSource> = { md: 'markdown', markdown: 'markdown', csv: 'csv', tsv: 'csv' };
const TO: Record<ExportSource, readonly ExportFormat[]> = { markdown: ['docx'], csv: ['xlsx'] };

const baseOf = (path: string) => path.split(/[\\/]/).pop() ?? '';
const extOf = (path: string) => /\.([^.]+)$/.exec(baseOf(path))?.[1]?.toLowerCase() ?? '';

/** What a file is for «Descargar como…», or null when it converts to nothing. */
export const exportSource = (path: string): ExportSource | null => SOURCE[extOf(path)] ?? null;

/** The formats a file can be downloaded as. */
export function exportFormats(path: string): ExportFormat[] {
  const s = exportSource(path);
  return s ? [...TO[s]] : [];
}

/** The name of the file converted: the same name with the new extension. */
export function exportName(path: string, to: ExportFormat): string {
  const base = baseOf(path).replace(/\.[^.]*$/, '');
  return `${base || 'document'}.${to}`;
}

/** What a conversion left out or changed, by kind, for the person to be told (never in silence). */
export type ExportNoteCode = 'image-missing' | 'image-remote' | 'image-unsupported' | 'cell-cut';
export const EXPORT_NOTE_CODES: readonly ExportNoteCode[] = ['image-missing', 'image-remote', 'image-unsupported', 'cell-cut'];
export type ExportNotes = Partial<Record<ExportNoteCode, number>>;

/** The notes as the server sends them in a header, `image-missing=2,cell-cut=1`, and read back. */
export const notesHeader = (n: ExportNotes) => Object.entries(n).filter(([, v]) => v).map(([k, v]) => `${k}=${v}`).join(',');
export function parseNotes(header: string | null): ExportNotes {
  const out: ExportNotes = {};
  for (const pair of (header ?? '').split(',')) {
    const [k, v] = pair.split('=');
    if (k && (EXPORT_NOTE_CODES as readonly string[]).includes(k) && /^\d{1,9}$/.test(v ?? '')) out[k as ExportNoteCode] = Number(v);
  }
  return out;
}
