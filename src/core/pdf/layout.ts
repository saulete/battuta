import { PdfError } from './types.ts';
import type { LaidPage, Op } from './writer.ts';

/**
 * Pages from boxes. Every block becomes boxes of a known height (a line of text, a table's row, a
 * picture); boxes go down the page, and one that does not fit starts the next. A box tied to the next
 * one (a heading, the first line of a paragraph) moves with it when both do not fit; a table's row
 * that starts a page brings the table's header first. Boxes are drawn once every page is known, so the
 * contents can say on which page each anchor landed.
 */

export interface Draw {
  ops: Op[];
  /** The page (from 0) an anchor landed on; null when it is not in the document. */
  pageOf(anchor: string): number | null;
}

export interface Box {
  h: number;
  /** Space above it, dropped at the top of a page. */
  before: number;
  /** It goes on the same page as the next box when they fit together. */
  keepNext?: boolean;
  /** It starts a page of its own unless it is already at the top of one (a chapter). */
  newPage?: boolean;
  /** It ends the page: the next box starts another (nothing is drawn). */
  pageBreak?: boolean;
  /** Drawn first when this box starts a page (a table's header over its row). */
  header?: Box;
  anchor?: string;
  bookmark?: { title: string; level: 1 | 2 };
  draw(d: Draw, y: number): void;
}

export interface Frame { top: number; bottom: number }

export interface Placed { box: Box; y: number }

export interface Paged {
  pages: Placed[][];
  anchors: Map<string, { page: number; y: number }>;
  bookmarks: { title: string; level: 1 | 2; page: number; y: number }[];
}

/** How tall the run of boxes tied together from `i` is, with the space between them. */
function chainHeight(boxes: Box[], i: number): number {
  let h = boxes[i]!.h;
  let j = i;
  while (boxes[j]!.keepNext && j + 1 < boxes.length && !boxes[j + 1]!.pageBreak && !boxes[j + 1]!.newPage) {
    j++;
    h += boxes[j]!.before + boxes[j]!.h;
  }
  return h;
}

export function paginate(boxes: Box[], f: Frame, maxPages: number): Paged {
  const pages: Placed[][] = [[]];
  const anchors = new Map<string, { page: number; y: number }>();
  const bookmarks: Paged['bookmarks'] = [];
  const room = f.bottom - f.top;
  let y = f.top;
  const page = () => pages[pages.length - 1]!;
  const fresh = () => {
    pages.push([]);
    if (pages.length > maxPages) throw new PdfError('pages', `more than ${maxPages}`);
    y = f.top;
  };
  const place = (b: Box, before: number) => {
    y += before;
    page().push({ box: b, y });
    if (b.anchor && !anchors.has(b.anchor)) anchors.set(b.anchor, { page: pages.length - 1, y });
    if (b.bookmark) bookmarks.push({ ...b.bookmark, page: pages.length - 1, y });
    y += b.h;
  };
  for (let i = 0; i < boxes.length; i++) {
    const b = boxes[i]!;
    if (b.pageBreak) { if (page().length) fresh(); continue; }
    if (b.newPage && page().length) fresh();
    let empty = page().length === 0;
    const before = empty ? 0 : b.before;
    const chain = chainHeight(boxes, i);
    if (!empty && ((y + before + chain > f.bottom && chain <= room) || y + before + b.h > f.bottom)) {
      fresh();
      empty = true;
    }
    if (empty && b.header) place(b.header, 0);
    place(b, empty ? 0 : before);
  }
  if (pages.length > 1 && !page().length) pages.pop();
  return { pages, anchors, bookmarks };
}

/** Draws every placed box, then what each page carries on top and below. */
export function drawPages(p: Paged, chrome: (ops: Op[], index: number, count: number) => void): LaidPage[] {
  const pageOf = (a: string) => p.anchors.get(a)?.page ?? null;
  return p.pages.map((placed, index) => {
    const ops: Op[] = [];
    for (const { box, y } of placed) box.draw({ ops, pageOf }, y);
    chrome(ops, index, p.pages.length);
    return { ops };
  });
}
