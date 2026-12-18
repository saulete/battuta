import { isMainThread } from 'node:worker_threads';
import { serveWorker } from '../worker-host.ts';
import { convert, ExportError, type ConvertTask, type Converted } from './convert.ts';
import { imageRefs } from './markdown.ts';
import { decodeText } from '../text-encoding.ts';
import { EXPORT_LIMITS, ExportError as Refused } from './limits.ts';
import { writeXlsx, type XSheet } from './xlsx-write.ts';
import { officeDocument } from '../../shared/office/index.ts';
import { pdfText, type PdfText } from './pdf-text.ts';

/**
 * The worker of «Descargar como…» (spec 6): one job at a time, said to the host as one item so the
 * host stops it past its time. `refs`: the pictures a Markdown document names (Battuta reads them
 * with Ficheros' checks before converting); `convert`: the conversion itself; `text`: an office
 * document's or a PDF's text, for read_document (`maxPages`: a PDF's first pages only). A refusal
 * (`ExportError`) comes back as its code.
 */
export type WorkerTask = { kind: 'refs'; bytes: Uint8Array } | { kind: 'convert'; task: ConvertTask } | { kind: 'sheets'; sheets: XSheet[]; title: string } | { kind: 'text'; name: string; bytes: Uint8Array; maxPages?: number };
export type WorkerAnswer = { ok: true; out: Converted } | { ok: true; refs: string[] } | { ok: true; text: string; cutSheets: string[]; pdf?: Omit<PdfText, 'text'> } | { ok: false; error: string };

async function handle(t: WorkerTask): Promise<WorkerAnswer> {
  if (t.kind === 'refs') {
    const got = decodeText(Buffer.from(t.bytes.buffer, t.bytes.byteOffset, t.bytes.byteLength));
    return got ? { ok: true, refs: imageRefs(got.text) } : { ok: false, error: 'not-text' };
  }
  if (t.kind === 'text' && /\.pdf$/i.test(t.name)) {
    // Its refusals (a password, no text, damaged) are ExportErrors: they come back as their code.
    const { text, ...pdf } = await pdfText(t.bytes, t.maxPages ?? Infinity);
    return { ok: true, text, cutSheets: [], pdf };
  }
  if (t.kind === 'text') {
    // A file the readers cannot open (damaged, or not what its name says) is the file's fault: said, not thrown.
    try { return { ok: true, ...(await officeDocument(t.name, t.bytes)) }; } catch { return { ok: false, error: 'unreadable' }; }
  }
  if (t.kind === 'sheets') {
    const out = writeXlsx(t.sheets, { title: t.title });
    if (out.data.length > EXPORT_LIMITS.outputBytes) throw new Refused('too-big');
    return { ok: true, out: { name: `${t.title}.xlsx`, data: new Uint8Array(out.data.buffer, out.data.byteOffset, out.data.byteLength), notes: out.notes } };
  }
  return { ok: true, out: await convert(t.task) };
}

if (!isMainThread) {
  serveWorker<WorkerTask, WorkerAnswer>(async (task, ctx) => {
    ctx.item(task.kind === 'convert' ? task.task.name : task.kind === 'sheets' ? `${task.title}.xlsx` : task.kind === 'text' ? task.name : 'refs');
    try {
      return await handle(task);
    } catch (e) {
      if (e instanceof ExportError) return { ok: false, error: e.message };
      throw e;
    } finally {
      ctx.idle();
    }
  });
}
