import { readDocx } from './docx.ts';
import { chapterText, MAX_CHAPTER, readEpub } from './epub.ts';
import { blocksText } from './model.ts';
import { readOdp, readOds, readOdt } from './odf.ts';
import { openPackage, type Package } from './package.ts';
import { readPptx } from './pptx.ts';
import { readRtf } from './rtf.ts';
import { readXlsx } from './xlsx.ts';
import { officeFormat } from './formats.ts';

/**
 * Office documents, epub and RTF read with Battuta's own readers (spec 6): no
 * library, no DOM. The page paints what they give; `officeText` turns a file into plain text, so
 * the server can index it the same way later.
 */
export { TEXT_ROWS };
export { SHAPE, officeFormat, type OfficeFormat, type OfficeShape } from './formats.ts';

export { openPackage, readDocx, readOdt, readOdp, readOds, readPptx, readRtf, readXlsx, readEpub, chapterText };
export type { Package };

/** Rows of each sheet read for the text (the index needs words, not whole databases). */
const TEXT_ROWS = 5000;

/** A file's text: paragraphs, cells with tabs, a slide or chapter after another. */
export async function officeText(name: string, bytes: Uint8Array): Promise<string> {
  return (await officeDocument(name, bytes)).text;
}

/**
 * The text and what was left out of it: `cutSheets`, the sheets with more rows than were read
 * (`TEXT_ROWS`). read_document says so, so a session never takes a part for the whole.
 */
export async function officeDocument(name: string, bytes: Uint8Array): Promise<{ text: string; cutSheets: string[] }> {
  const cutSheets: string[] = [];
  return { text: await textOf(name, bytes, cutSheets), cutSheets };
}

async function textOf(name: string, bytes: Uint8Array, cutSheets: string[]): Promise<string> {
  const format = officeFormat(name);
  if (!format) throw new Error('not-office');
  if (format === 'rtf') return blocksText(readRtf(new TextDecoder('latin1').decode(bytes)).blocks);
  const pkg = openPackage(bytes);
  switch (format) {
    case 'docx': return blocksText((await readDocx(pkg)).blocks);
    case 'odt': return blocksText((await readOdt(pkg)).blocks);
    case 'pptx': case 'odp': {
      const deck = format === 'pptx' ? await readPptx(pkg) : await readOdp(pkg);
      return deck.slides.map((s) => [s.title, blocksText(s.blocks)].filter(Boolean).join('\n')).join('\n\n');
    }
    case 'xlsx': case 'ods': {
      const wb = format === 'xlsx' ? await readXlsx(pkg) : await readOds(pkg);
      const out: string[] = [];
      for (let i = 0; i < wb.sheets.length; i++) {
        const page = await wb.read(i, TEXT_ROWS);
        if (page.more) cutSheets.push(wb.sheets[i]!.name);
        out.push([wb.sheets[i]!.name, ...page.rows.map((r) => r.cells.map((c) => c?.v ?? '').join('\t').trimEnd())].join('\n'));
      }
      return out.join('\n\n');
    }
    case 'epub': {
      const book = await readEpub(pkg);
      const out: string[] = book.title ? [book.title] : [];
      for (const ch of book.chapters) {
        const got = await pkg.text(ch.path, { max: MAX_CHAPTER }).catch(() => null);
        if (got) out.push(chapterText(got.text));
      }
      return out.join('\n\n');
    }
  }
}
