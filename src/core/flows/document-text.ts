import { extname } from 'node:path';
import { readBytesUpTo } from '../../system/flow-files.ts';
import { ExportError } from '../../system/export/limits.ts';
import type { Exporter } from '../../system/export/exporter.ts';
import { officeFormat } from '../../shared/office/formats.ts';

/**
 * The text of a case's document for a `leer` step (spec 6, «Los pasos de IA»), with Battuta's own
 * readers: pdf.js for a PDF and the readers of `read_document` for office documents, in the export
 * worker with its limits; plain text as it is. Nothing is installed and no assistant reads it.
 *
 * What comes back is the whole text or a reason; never part of it. A PDF with no text at all (a
 * scan) is an empty text, so the step answers its `si_vacio`; one with some pages unread, or a sheet
 * cut short, is `partial-text`, because a total is often on the page that is missing.
 *
 * `unreadable` is the document's own fault, as its reader says it (damaged, not what its name says,
 * a text that is not UTF-8). A read that failed for any other reason (the file could not be opened,
 * the reader died, Battuta is closing) is `failed`: the document may be fine, so it is tried again.
 */

export type DocumentCode = 'unreadable' | 'failed' | 'encrypted' | 'too-big' | 'unsupported-file' | 'partial-text' | 'busy' | 'timeout';
export type DocumentText = { ok: true; text: string } | { ok: false; code: DocumentCode };
export type DocumentReader = (path: string, name: string) => Promise<DocumentText>;

/** As read_document: a document bigger than this is not read. */
export const DOCUMENT_MAX_BYTES = 20 * 1024 * 1024;
/** More pages than a short question could take anyway; the text cap says the rest. */
const MAX_PAGES = 50;
const PLAIN = new Set(['.txt', '.md', '.csv']);

const EXPORT_CODES: Record<string, DocumentCode> = {
  'too-big': 'too-big', encrypted: 'encrypted', busy: 'busy', timeout: 'timeout', unsupported: 'unsupported-file', unreadable: 'unreadable',
};

/**
 * The reader a flow's AI step uses, over the export worker Battuta already runs. `bytesOf` gives the
 * bytes already read (a trial's examples, read once without following links), so the file is not
 * opened a second time; without it, the file is read from the disk.
 */
export function documentReader(exporter: Pick<Exporter, 'textOf'>, bytesOf?: (path: string) => Buffer | undefined): DocumentReader {
  return async (path, name) => {
    let bytes: Buffer | null;
    if (bytesOf) {
      const held = bytesOf(path);
      if (!held) return { ok: false, code: 'failed' };
      bytes = held.length > DOCUMENT_MAX_BYTES ? null : held;
    } else {
      try { bytes = await readBytesUpTo(path, DOCUMENT_MAX_BYTES); } catch { return { ok: false, code: 'failed' }; }
    }
    if (!bytes) return { ok: false, code: 'too-big' };
    const ext = extname(name).toLowerCase();
    if (PLAIN.has(ext)) {
      try { return { ok: true, text: new TextDecoder('utf-8', { fatal: true }).decode(bytes) }; } catch { return { ok: false, code: 'unreadable' }; }
    }
    if (ext !== '.pdf' && !officeFormat(name)) return { ok: false, code: 'unsupported-file' };
    try {
      const got = await exporter.textOf(name, bytes, MAX_PAGES);
      if (got.cutSheets.length) return { ok: false, code: 'partial-text' };
      if (got.pdf && (got.pdf.read < got.pdf.pages || got.pdf.empty.length || got.pdf.undecoded.length)) return { ok: false, code: 'partial-text' };
      return { ok: true, text: got.text };
    } catch (e) {
      // A PDF with no text on any page, or only in a font that cannot be read: nothing to ask about.
      if (e instanceof ExportError && (e.message === 'no-text' || e.message === 'undecoded')) return { ok: true, text: '' };
      return { ok: false, code: (e instanceof ExportError && EXPORT_CODES[e.message]) || 'failed' };
    }
  };
}
