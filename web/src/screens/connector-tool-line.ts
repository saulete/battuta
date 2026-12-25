import { cutWords, inWords } from '../components/chat/map-marks.ts';

/** About one line of the table on a desktop. */
const LINE = 90;

/** The end of a sentence: its stop, then a capital or the end; «e.g. notes» and «v2.1» go on. */
const SENTENCE = /^.*?[.!?](?=\s+[\p{Lu}¿¡«"“`*[(]|$)/u;

/** A Markdown link: its address is not in the line. */
const LINK = /\]\([^)\s]+[^)]*\)/;

/**
 * What a connector's tool does, on one line: the first sentence of its description, in words. The
 * connector writes it for the assistant, often as a whole manual; `more` says there is more to unfold:
 * more words, or the address of a link the line shows as words alone.
 */
export function toolLine(description: string): { line: string; more: boolean } {
  const whole = description.trim();
  if (!whole) return { line: '', more: false };
  const first = inWords(whole.split(/\n\s*\n/)[0]!).replace(/\s+/g, ' ').trim();
  const line = cutWords(SENTENCE.exec(first)?.[0] ?? first, LINE);
  return { line, more: LINK.test(whole) || line !== inWords(whole).replace(/\s+/g, ' ').trim() };
}
