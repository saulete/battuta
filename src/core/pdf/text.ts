import { BLOCK, BLOCK_WIDTH, plain, widthOf, type Family, type FontStyle } from './fonts.ts';
import type { PdfText } from './types.ts';
import type { Op } from './writer.ts';

/**
 * Text that flows: runs cut into words, laid in lines no wider than the space, a word longer than a
 * line cut where it must. A citation's number (`sup`) goes smaller and raised without making its line
 * taller; a link is its words plus a place in the page that opens it.
 */

export const INK = '#1a1a1a';
export const MUTED = '#666666';
const MARK = '#9a3412';
const LINK = '#1f4e8c';

export interface Look extends FontStyle { size: number; color: string; sup: boolean; link?: string | undefined }

interface Piece { text: string; look: Look; w: number }
export interface Line { pieces: (Piece & { x: number })[]; w: number; height: number; base: number }

/** Only the addresses a reader opens on the web. */
const webLink = (s: string | undefined) => (s && /^https?:\/\/[^\s]+$/i.test(s) ? s : undefined);

/** A text's runs, each with its full look, from the block's own. */
export function looksOf(t: PdfText, base: Omit<Look, 'sup'>): { text: string; look: Look }[] {
  if (typeof t === 'string') return [{ text: plain(t), look: { ...base, sup: false } }];
  return t.map((r) => {
    const family: Family = r.font ?? base.family;
    const color = r.tone === 'muted' ? MUTED : r.tone === 'mark' ? MARK : webLink(r.link) ? LINK : base.color;
    return { text: plain(r.text), look: { family, bold: r.bold ?? base.bold, italic: r.italic ?? base.italic, size: base.size, color, sup: r.sup === true, link: webLink(r.link) } };
  });
}

const SUP = 0.68;
const shown = (l: Look) => (l.sup ? l.size * SUP : l.size);
const measure = (text: string, l: Look) => widthOf(text, l, shown(l));

/** Lines no wider than `width`, `lead` times the size apart. */
export function wrap(runs: { text: string; look: Look }[], width: number, lead = 1.38): Line[] {
  type Tok = { kind: 'word' | 'space' | 'nl'; text: string; look: Look };
  const toks: Tok[] = [];
  for (const r of runs) {
    for (const m of r.text.matchAll(/\n| +|[^ \n]+/g)) toks.push({ kind: m[0] === '\n' ? 'nl' : m[0][0] === ' ' ? 'space' : 'word', text: m[0], look: r.look });
  }
  const size = Math.max(...runs.map((r) => r.look.size), 1);
  const lines: Line[] = [];
  let cur: (Piece & { x: number })[] = [];
  let x = 0;
  let space: Tok | null = null;
  const end = () => {
    lines.push(line(cur, size, lead));
    cur = []; x = 0; space = null;
  };
  const put = (text: string, look: Look) => { const w = measure(text, look); cur.push({ text, look, w, x }); x += w; };
  let i = 0;
  while (i < toks.length) {
    const t = toks[i]!;
    if (t.kind === 'nl') { end(); i++; continue; }
    if (t.kind === 'space') { if (cur.length) space = t; i++; continue; }
    // A chunk: words with no space between them (a word and its citation) go together.
    const chunk: Tok[] = [];
    while (i < toks.length && toks[i]!.kind === 'word') chunk.push(toks[i++]!);
    const w = chunk.reduce((n, c) => n + measure(c.text, c.look), 0);
    const sw = space ? measure(' ', (space as Tok).look) : 0;
    if (cur.length && x + sw + w > width) end();
    else if (space) put(' ', (space as Tok).look);
    space = null;
    if (w <= width - x) { for (const c of chunk) put(c.text, c.look); continue; }
    // Longer than a line: cut it, character by character.
    for (const c of chunk) {
      let part = '';
      for (const ch of c.text) {
        if (x + measure(part + ch, c.look) > width && (part || cur.length)) {
          if (part) put(part, c.look);
          end();
          part = '';
        }
        part += ch;
      }
      if (part) put(part, c.look);
    }
  }
  if (cur.length || !lines.length) end();
  return lines;
}

function line(pieces: (Piece & { x: number })[], size: number, lead: number): Line {
  const main = pieces.filter((p) => !p.look.sup);
  const s = main.length ? Math.max(...main.map((p) => p.look.size)) : size;
  const height = s * lead;
  return { pieces, w: pieces.reduce((n, p) => n + p.w, 0), height, base: (height - s) / 2 + s * 0.8 };
}

export const heightOf = (lines: Line[]) => lines.reduce((n, l) => n + l.height, 0);

/** One run on one line from its baseline: text and covered names in order, a block a box as wide as its advance. */
export function drawRun(ops: Op[], text: string, font: FontStyle, size: number, color: string, x: number, y: number): void {
  let at = x;
  for (const seg of text.split(new RegExp(`(${BLOCK}+)`))) {
    if (!seg) continue;
    if (seg[0] === BLOCK) {
      const w = (seg.length * BLOCK_WIDTH * size) / 1000;
      ops.push({ k: 'rect', x: at, y: y - size * 0.74, w, h: size * 0.94, fill: color });
      at += w;
    } else {
      if (seg.trim()) ops.push({ k: 'text', x: at, y, text: seg, font, size, color });
      at += widthOf(seg, font, size);
    }
  }
}

/** Draws lines from `y` (the top of the first): the text, the blocks that cover names, the links' places. */
export function drawLines(ops: Op[], lines: Line[], x: number, y: number, width: number, align: 'left' | 'center' | 'right' = 'left'): void {
  let top = y;
  for (const l of lines) {
    const dx = align === 'center' ? (width - l.w) / 2 : align === 'right' ? width - l.w : 0;
    const baseline = top + l.base;
    for (const p of l.pieces) {
      const size = shown(p.look);
      const px = x + dx + p.x;
      const py = p.look.sup ? baseline - p.look.size * 0.36 : baseline;
      drawRun(ops, p.text, p.look, size, p.look.color, px, py);
      if (p.look.link && p.text.trim()) ops.push({ k: 'link', x: px, y: py - size * 0.85, w: p.w, h: size * 1.1, uri: p.look.link });
    }
    top += l.height;
  }
}
