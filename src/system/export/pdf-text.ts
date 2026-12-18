import { ExportError } from './limits.ts';

/**
 * A PDF's text, for read_document: page by page, each one after a `[page N]` line, with
 * nothing installed (pdf.js, as `unpdf` bundles it for servers). Runs only in the export worker, with
 * its time and size limits; the library is loaded the first time a PDF is read.
 *
 * - Encrypted with only an owner password (it opens without one): read, as any viewer does. One that
 *   needs a password to open: refused (`encrypted`), never guessed.
 * - A page that draws no text (a scan, pictures) is `empty`; one that draws text pdf.js cannot turn
 *   into characters (a font without its character map, as some Chinese, Japanese or Korean PDFs
 *   have) is `undecoded`. Neither on any page: refused (`no-text`, or `undecoded` when some page drew
 *   text). Some of them: read, and those pages named. A page with both readable and undecodable text
 *   is not told apart: its readable part comes.
 * - More pages than `maxPages`: the first ones are read, and how many there were is said.
 * - Anything else that fails (damaged, not a PDF): `unreadable`.
 */
export interface PdfText { text: string; pages: number; read: number; empty: number[]; undecoded: number[] }

export async function pdfText(bytes: Uint8Array, maxPages: number): Promise<PdfText> {
  const { getResolvedPDFJS } = await import('unpdf');
  const { getDocument, OPS } = await getResolvedPDFJS();
  const drawsText = new Set([OPS.showText, OPS.showSpacedText, OPS.nextLineShowText, OPS.nextLineSetSpacingShowText]);
  // A copy: pdf.js takes the buffer over. No code from the file is ever evaluated, pdf.js's warnings
  // stay out of the worker's output, and no font file is looked for (only the text is wanted).
  const task = getDocument({ data: new Uint8Array(bytes), isEvalSupported: false, verbosity: 0, useSystemFonts: true, useWasm: false } as Parameters<typeof getDocument>[0]);
  let doc: Awaited<typeof task.promise>;
  try {
    doc = await task.promise;
  } catch (e) {
    // Given up: the worker lives on, so what pdf.js started for it ends here.
    await task.destroy().catch(() => {});
    if (e instanceof Error && e.name === 'PasswordException') throw new ExportError('encrypted');
    throw new ExportError('unreadable');
  }
  try {
    const pages = doc.numPages;
    const read = Math.min(pages, maxPages);
    const parts: string[] = [];
    const empty: number[] = [];
    const undecoded: number[] = [];
    for (let n = 1; n <= read; n++) {
      const page = await doc.getPage(n);
      const content = await page.getTextContent();
      const text = content.items.map((x) => ('str' in x ? x.str + (x.hasEOL ? '\n' : '') : '')).join('').replace(/[ \t]+\n/g, '\n').trim();
      if (!text) {
        const ops = await page.getOperatorList();
        (ops.fnArray.some((f) => drawsText.has(f)) ? undecoded : empty).push(n);
      }
      parts.push(`[page ${n}]\n${text}`);
    }
    if (empty.length + undecoded.length === read) throw new ExportError(undecoded.length ? 'undecoded' : 'no-text');
    return { text: parts.join('\n\n'), pages, read, empty, undecoded };
  } catch (e) {
    if (e instanceof ExportError) throw e;
    throw new ExportError('unreadable');
  } finally {
    await task.destroy().catch(() => {});
  }
}
