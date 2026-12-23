/**
 * Characters that do not show, in one place: a text a third party writes for the assistant loses them
 * (src/mcp/tool-text.ts), and what a permission asks to run says where they are (the page).
 */

/**
 * Removed without a trace: soft hyphen, combining grapheme joiner, Arabic letter mark, the Hangul
 * fillers, Mongolian vowel separator, zero width and direction marks, embeddings and overrides,
 * invisible operators and isolates, the byte order mark, interlinear annotation marks, shorthand
 * format controls, musical formatting marks, tags and the variation selectors supplement (which
 * can hide bytes behind an emoji). U+FE00–FE0F stay: emoji use them to choose how they look.
 */
const INVISIBLE = /[\u00AD\u034F\u061C\u115F\u1160\u180E\u200B-\u200F\u202A-\u202E\u2060-\u206F\u3164\uFEFF\uFFA0\uFFF9-\uFFFB\u{1BCA0}-\u{1BCA3}\u{1D173}-\u{1D17A}\u{E0000}-\u{E007F}\u{E0100}-\u{E01EF}]/gu;
/** C0 and C1 controls, except the newline, the tab and the carriage return a description lays itself out with. */
const CONTROL = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F]/g;
const SEPARATOR = /[\u2028\u2029]/g;

export function cleanToolText(text: string): string {
  // First: a lone surrogate (JSON allows `\uDB40`) would join its other half, and make a tag, once
  // what stood between them is removed.
  return text.toWellFormed().replace(INVISIBLE, '').replace(CONTROL, ' ').replace(SEPARATOR, '\n');
}

/** Whether cleaning would change it. */
export const hasHiddenText = (text: string): boolean => cleanToolText(text) !== text;

/**
 * The same text with each of them written in its place, as «⟨U+202E⟩»: what is approved is read as it
 * is, never as it looks. A carriage return alone counts too: a terminal would write over the line.
 */
export const markHidden = (text: string): string =>
  text.toWellFormed().replace(INVISIBLE, codePoint).replace(CONTROL, codePoint).replace(SEPARATOR, codePoint).replace(/\r(?!\n)/g, codePoint);

const codePoint = (c: string): string => `⟨U+${c.codePointAt(0)!.toString(16).toUpperCase().padStart(4, '0')}⟩`;
