import { api, ApiError } from './api.ts';
import { t } from './store.ts';
import { saveAs } from './panels/FileViews.tsx';
import { hideToast, showToast } from './toast.ts';
import { EXPORT_NOTE_CODES, exportFormats, exportName, type ExportFormat, type ExportNotes } from '../../src/shared/export-formats.ts';
import type { Key } from '../../src/shared/i18n/t.ts';

/**
 * «Descargar como Word / Excel» (spec 6), the same from Ficheros, the viewer of
 * a kept copy and Entregables: the server converts the file, the page saves it with its new name
 * and says what the conversion left out (pictures not in the folder, cells cut), never in silence.
 */
const LABEL: Record<ExportFormat, { text: Key; aria: Key }> = {
  docx: { text: 'export.asWord', aria: 'export.asWordLabel' },
  xlsx: { text: 'export.asExcel', aria: 'export.asExcelLabel' },
};
const ERRORS = new Set(['too-big', 'too-many-rows', 'too-many-columns', 'too-many-cells', 'too-many-blocks', 'not-text', 'unsupported', 'busy', 'timeout']);

/** «Descargar como …» for each format the file converts to: its text and its label for screen readers. */
export function exportChoices(path: string, shownAs = path): { to: ExportFormat; label: string; aria: string }[] {
  const tr = t.value;
  const name = shownAs.split('/').pop() ?? shownAs;
  return exportFormats(path).map((to) => ({ to, label: tr(LABEL[to].text), aria: tr(LABEL[to].aria, { name }) }));
}

/** What the conversion left out, in a sentence per kind. */
export function notesText(notes: ExportNotes): string {
  const tr = t.value;
  return EXPORT_NOTE_CODES.filter((c) => notes[c]).map((c) => tr(`export.note.${c}` as Key, { n: notes[c]! })).join(' ');
}

/** `shownAs`: the name the person knows the file by (a kept copy's is dated), for the new file's name. True once it is saved. */
export async function downloadAs(kind: string, id: string, path: string, to: ExportFormat, shownAs = path): Promise<boolean> {
  const tr = t.value;
  const name = exportName(shownAs, to);
  const working = showToast(tr('export.working', { name }));
  try {
    const { blob, notes } = await api.panel.exportAs(kind, id, path, to);
    saveAs(blob, name);
    hideToast(working);
    const said = notesText(notes);
    showToast(said ? tr('export.doneNotes', { name, notes: said }) : tr('export.done', { name }));
    return true;
  } catch (e) {
    hideToast(working);
    const code = e instanceof ApiError ? e.message : '';
    showToast(ERRORS.has(code) ? tr(`export.error.${code}` as Key) : tr('export.error.failed', { detail: code }));
    return false;
  }
}
