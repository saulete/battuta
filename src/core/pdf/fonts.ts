import { FONT_METRICS } from './font-widths.ts';

/**
 * The PDF's standard fonts as Battuta uses them: never embedded (every reader has them), so the text
 * is written in WinAnsiEncoding, the one those fonts read. A character outside it is written as its
 * letter without accents, a near one, or `?`; a full block (U+2588, what covers an erased name) is a
 * solid box the layout draws, never a character.
 */

export type Family = 'serif' | 'sans' | 'mono';
export interface FontStyle { family: Family; bold: boolean; italic: boolean }

const NAMES: Record<Family, [string, string, string, string]> = {
  serif: ['Times-Roman', 'Times-Bold', 'Times-Italic', 'Times-BoldItalic'],
  sans: ['Helvetica', 'Helvetica-Bold', 'Helvetica-Oblique', 'Helvetica-BoldOblique'],
  mono: ['Courier', 'Courier-Bold', 'Courier-Oblique', 'Courier-BoldOblique'],
};

/** The font's PostScript name. */
export function fontName(s: FontStyle): string {
  return NAMES[s.family][(s.bold ? 1 : 0) + (s.italic ? 2 : 0)]!;
}

/** Widths of a font: every Courier has the same, and so does each Helvetica's oblique with its upright. */
function metricsOf(name: string) {
  if (name.startsWith('Courier')) return FONT_METRICS.Courier!;
  return FONT_METRICS[name] ?? FONT_METRICS[name.replace('Oblique', '').replace(/-$/, '')]!;
}

/** The character a full block stands for in encoded text: the layout draws it as a box. */
export const BLOCK = '█';
/** A full block's width, in thousandths of the size. */
export const BLOCK_WIDTH = 600;

/** Unicode → WinAnsi for the codes 128 to 159, where the encoding differs from Latin-1. */
const HIGH: Record<string, number> = {
  '€': 128, '‚': 130, 'ƒ': 131, '„': 132, '…': 133, '†': 134, '‡': 135, 'ˆ': 136, '‰': 137,
  'Š': 138, '‹': 139, 'Œ': 140, 'Ž': 142, '‘': 145, '’': 146, '“': 147, '”': 148, '•': 149,
  '–': 150, '—': 151, '˜': 152, '™': 153, 'š': 154, '›': 155, 'œ': 156, 'ž': 158, 'Ÿ': 159,
};

/** Near characters for some that have no code and no letter under their accents. */
const NEAR: Record<string, string> = {
  'Ł': 'L', 'ł': 'l', 'Đ': 'D', 'đ': 'd', 'ı': 'i', '‐': '-', '‑': '-', '‒': '-', '―': '—', '−': '-',
  '′': "'", '″': '"', ' ': ' ', ' ': ' ', ' ': ' ', ' ': ' ', ' ': ' ', ' ': ' ', ' ': ' ',
  '←': '<-', '→': '->', '↔': '<->', '⇒': '=>', '≤': '<=', '≥': '>=', '≠': '!=', '≈': '~',
  '✓': 'v', '✔': 'v', '✕': 'x', '✗': 'x', '●': '•', '◦': '•', '⁃': '-', '­': '',
  '‛': "'", '‟': '"', '‧': '·', '∙': '·', '⋅': '·',
};

/** Zero-width characters, written as nothing. */
const INVISIBLE = /[​-‍⁠﻿️]/g;

function codeOf(ch: string): number | null {
  const c = ch.codePointAt(0)!;
  if (c === 0x09) return 32;
  if ((c >= 32 && c <= 126) || (c >= 160 && c <= 255)) return c;
  return HIGH[ch] ?? null;
}

/**
 * A text as the standard fonts can write it: each character that has a WinAnsi code kept, the rest
 * replaced; full blocks kept as they are for the layout to draw. The result has only characters
 * whose code is below 256 (plus blocks), so `bytesOf` can write it.
 */
export function plain(text: string): string {
  let out = '';
  // Accents written apart (as some systems store them) joined to their letter first.
  for (const ch of text.normalize('NFC').replace(INVISIBLE, '').replace(/\r\n?/g, '\n').replace(/\t/g, ' ')) {
    if (ch === '\n' || ch === BLOCK || codeOf(ch) !== null) { out += ch; continue; }
    if (ch in NEAR) { out += NEAR[ch]; continue; }
    const bare = ch.normalize('NFKD').replace(/[̀-ͯ]/g, '');
    if (bare && bare !== ch && [...bare].every((b) => codeOf(b) !== null)) { out += bare; continue; }
    out += '?';
  }
  return out;
}

/** The bytes a plain text (no blocks, no line breaks) is written with in a PDF string. */
export function bytesOf(text: string): number[] {
  const out: number[] = [];
  for (const ch of text) out.push(codeOf(ch) ?? 63);
  return out;
}

/** A plain text's width at `size` points. */
export function widthOf(text: string, s: FontStyle, size: number): number {
  const w = metricsOf(fontName(s)).widths;
  let total = 0;
  for (const ch of text) {
    if (ch === BLOCK) { total += BLOCK_WIDTH; continue; }
    const code = codeOf(ch);
    total += code === null ? 0 : w[code - 32] ?? 0;
  }
  return (total * size) / 1000;
}

/** How far the font reaches above and below its baseline, at `size` points (descent negative). */
export function extentOf(s: FontStyle, size: number): { ascent: number; descent: number } {
  const m = metricsOf(fontName(s));
  return { ascent: (m.ascent * size) / 1000, descent: (m.descent * size) / 1000 };
}
