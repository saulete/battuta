/**
 * A document Battuta writes as PDF (spec 6, «Aplicaciones», the kit's `pdf`): blocks that flow into
 * pages, laid out and written by Battuta itself, with no browser and no library, so the same document
 * gives the same file on a computer, in a container without Chrome and on a server. The text uses the
 * PDF's own standard fonts (a serif, a sans and a mono, never embedded): it reads Western European
 * languages; a character those fonts lack is written as the nearest one, or `?`.
 *
 * Lengths are points (1/72 inch); colours, `#rrggbb`. A block or a run says what it is, never where it
 * goes: the layout decides the pages, and the table of contents gets their numbers.
 */

/** A piece of text with its look. */
export interface PdfRun {
  /** A `\n` in it is a line break in the same block (a paragraph, a list item, a cell, a value); a tab, a space. */
  text: string;
  bold?: boolean;
  italic?: boolean;
  /** The document's other family: `sans` in a serif document, and the other way round; `mono` for codes and fingerprints. */
  font?: 'serif' | 'sans' | 'mono';
  /** Smaller and raised: a citation's number. */
  sup?: boolean;
  /** `muted`: grey, for what is said about the text; `mark`: the accent, for a mark that must be seen. */
  tone?: 'muted' | 'mark';
  /** An address it opens (`https:` or `http:` only; any other is written as text). */
  link?: string;
}

/** A text: plain, or runs with their look; in both, `\n` breaks the line and a tab is a space. */
export type PdfText = string | PdfRun[];

export type PdfBlock =
  /** The document's title, big, as on a cover. */
  | { type: 'title'; text: string; size?: 'large' | 'medium' }
  /** A heading; `anchor` lets the contents and the bookmarks point at it; `level` 1 starts high on its page. */
  | { type: 'heading'; level: 1 | 2 | 3; text: string; anchor?: string; number?: string; bookmark?: boolean }
  | { type: 'paragraph'; text: PdfText; size?: 'small' | 'normal' | 'large'; italic?: boolean; align?: 'left' | 'center' | 'right'; tone?: 'muted' }
  /** A paragraph inside a thin frame: a notice that must be read (a legal warning). */
  | { type: 'notice'; text: PdfText }
  | { type: 'list'; ordered?: boolean; items: PdfText[]; size?: 'small' | 'normal' }
  /** Label and value in two columns (a cover's data, a file's key data). */
  | { type: 'fields'; rows: { label: string; value: PdfText }[]; size?: 'small' | 'normal' }
  /**
   * A table: `columns` give each one's share of the width (weights) and its alignment; the header is
   * repeated on every page it crosses, and a row never splits unless it is taller than a page.
   */
  | { type: 'table'; columns: { weight: number; align?: 'left' | 'right' }[]; header?: PdfText[]; rows: PdfText[][]; size?: 'small' | 'normal' }
  /** A JPEG or a PNG (with or without transparency), at most `width` points wide and never wider than the text. */
  | { type: 'image'; data: Uint8Array; width?: number; caption?: PdfText }
  /** A drawing in its own box, `width`×`height` points, scaled down to the text's width if wider; never split. */
  | { type: 'drawing'; width: number; height: number; shapes: PdfShape[]; caption?: PdfText }
  /** The contents: each entry with the number of the page its anchor lands on, and a link to it. */
  | { type: 'contents'; entries: { anchor: string; text: string; level: 1 | 2; note?: string }[] }
  | { type: 'space'; size: number }
  | { type: 'rule' }
  | { type: 'pageBreak' }
  /** Blocks that go together on one page when they fit (a heading with what follows it). */
  | { type: 'keep'; blocks: PdfBlock[] };

/** What a drawing is made of, in its own box: x to the right, y down, from its top left corner. */
export type PdfShape =
  | { kind: 'line'; x1: number; y1: number; x2: number; y2: number; stroke?: string; width?: number; dash?: number[] }
  | { kind: 'rect'; x: number; y: number; w: number; h: number; fill?: string; stroke?: string; width?: number; radius?: number }
  | { kind: 'circle'; x: number; y: number; r: number; fill?: string; stroke?: string; width?: number }
  /** A line through points; `close` joins the last to the first (an area). */
  | { kind: 'path'; points: [number, number][]; close?: boolean; fill?: string; stroke?: string; width?: number; dash?: number[]; opacity?: number }
  | { kind: 'text'; x: number; y: number; text: string; size?: number; bold?: boolean; fill?: string; align?: 'left' | 'center' | 'right'; font?: 'serif' | 'sans' | 'mono' }
  /** A JPEG or PNG filling its box; anything outside the drawing's box is cut (a map's tiles). */
  | { kind: 'image'; x: number; y: number; w: number; h: number; data: Uint8Array };

export interface PdfDocument {
  /** Its title in the file's properties. */
  title: string;
  /** Its language (`es`, `en`), in the file's properties. */
  lang?: string;
  /** `serif` (default) or `sans`: the family of its text. */
  font?: 'serif' | 'sans';
  size?: 'A4' | 'letter';
  /**
   * What every page carries on top and at the bottom, except the first `plain` pages (a cover):
   * `{page}` is the page's number and `{pages}` how many there are.
   */
  header?: { left?: string; right?: string };
  footer?: { left?: string; right?: string };
  plain?: number;
  blocks: PdfBlock[];
}

export interface PdfResult {
  bytes: Uint8Array;
  pages: number;
}

/** Why a document was not written: too big (`pages`, `bytes`) or a picture it cannot read (`image`). */
export class PdfError extends Error {
  readonly code: 'pages' | 'bytes' | 'image';
  constructor(code: 'pages' | 'bytes' | 'image', detail = '') {
    super(`pdf: ${code}${detail ? ` (${detail})` : ''}`);
    this.code = code;
  }
}
