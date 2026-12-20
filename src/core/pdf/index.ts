import { boxesOf, type Env } from './blocks.ts';
import { plain, widthOf } from './fonts.ts';
import { drawPages, paginate } from './layout.ts';
import { MUTED } from './text.ts';
import type { PdfDocument, PdfResult } from './types.ts';
import { writeFile, type Op } from './writer.ts';

/**
 * The PDF writer (spec 6, «Aplicaciones», the kit's `pdf`): a document of blocks laid out in pages
 * and written as a PDF file, by Battuta alone, with no browser and no library, the same on a
 * computer, a server or a container. The only door of this folder.
 */
export { PdfError, type PdfBlock, type PdfDocument, type PdfResult, type PdfRun, type PdfShape, type PdfText } from './types.ts';

export interface PdfLimits { pages: number; bytes: number }
export const PDF_LIMITS: PdfLimits = { pages: 3000, bytes: 200 * 1024 * 1024 };

const SIZES = { A4: [595.28, 841.89], letter: [612, 792] } as const;
const MARGIN = { x: 56, top: 66, bottom: 64 };

export function renderPdf(doc: PdfDocument, limits: PdfLimits = PDF_LIMITS): PdfResult {
  const [W, H] = SIZES[doc.size ?? 'A4'];
  const env: Env = { x: MARGIN.x, width: W - MARGIN.x * 2, room: H - MARGIN.top - MARGIN.bottom, family: doc.font ?? 'serif' };
  const boxes = doc.blocks.flatMap((b) => boxesOf(b, env));
  const paged = paginate(boxes, { top: MARGIN.top, bottom: H - MARGIN.bottom }, limits.pages);
  const plainPages = Math.max(0, doc.plain ?? 0);
  const font = { family: 'sans', bold: false, italic: false } as const;
  const size = 7.6;
  const fill = (t: string | undefined, page: number, pages: number) => plain((t ?? '').replace(/\{page\}/g, String(page)).replace(/\{pages\}/g, String(pages))).replace(/\n/g, ' ');
  // What each page carries on top and at the bottom; a cover goes bare.
  const chrome = (ops: Op[], index: number, count: number) => {
    if (index < plainPages) return;
    const row = (o: { left?: string; right?: string } | undefined, y: number) => {
      const left = fill(o?.left, index + 1, count);
      const right = fill(o?.right, index + 1, count);
      if (left) ops.push({ k: 'text', x: MARGIN.x, y, text: left, font, size, color: MUTED });
      if (right) ops.push({ k: 'text', x: W - MARGIN.x - widthOf(right, font, size), y, text: right, font, size, color: MUTED });
    };
    row(doc.header, 38);
    if (doc.footer?.left || doc.footer?.right) {
      ops.push({ k: 'line', x1: MARGIN.x, y1: H - 44, x2: W - MARGIN.x, y2: H - 44, stroke: '#dddddd', width: 0.5 });
      row(doc.footer, H - 32);
    }
  };
  const pages = drawPages(paged, chrome);
  const bytes = writeFile(pages, { width: W, height: H, title: doc.title, lang: doc.lang, anchors: paged.anchors, bookmarks: paged.bookmarks, maxBytes: limits.bytes });
  return { bytes, pages: pages.length };
}
