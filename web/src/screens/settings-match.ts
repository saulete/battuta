import { norm } from '../text-match.ts';

/**
 * Whether an option of Ajustes has to do with what was typed, and how closely. Whole words or the
 * beginning of one, in any order, without accents, capitals or plurals.
 */

/** What an option says of itself, from what names it to what is only around it. */
export interface Said {
  name: string;
  /** What it can be set to, and other words people use for it. */
  words: string;
  /** Its description. */
  about: string;
  /** Its page's name. */
  page: string;
  /** A section answers to its page's name alone; an option of it does not. */
  own: boolean;
}

/** Words that say nothing of what is looked for («cuenta de correo»), in both languages. */
const SMALL = new Set('de del la el las los un una y a al que en mi mis the an of to my for and'.split(' '));
/** A word without its plural: «claves» and «clave», «notificaciones» and «notificación», «apps» and «app». */
const stem = (w: string): string => (w.length > 3 ? w.replace(/s$/, '').replace(/e$/, '') : w);
const wordsOf = (s: string): string[] => norm(s).split(/[^\p{L}\p{N}]+/u).filter(Boolean).map(stem);

/** How near one word typed is to a text: 0 as a whole word, 1 as the beginning of one, null when it is not there. */
const nearness = (typed: string, words: readonly string[]): 0 | 1 | null =>
  (words.includes(typed) ? 0 : words.some((w) => w.startsWith(typed)) ? 1 : null);

/** Beginnings of one or two letters are looked for in the name only: they are in almost any description. */
const ENOUGH = 3;
const PAGE = 6;

/** How closely it answers, the lowest first; null when some word typed is nowhere in it. */
export function rankOf(said: Said, query: string): number | null {
  const all = wordsOf(query);
  const small = all.filter((w) => !SMALL.has(w));
  const typed = small.length ? small : all;
  if (!typed.length) return null;
  const name = norm(said.name);
  const fields = [[wordsOf(said.name), 0], [wordsOf(said.words), 1], [wordsOf(said.about), 4], [wordsOf(said.page), PAGE]] as const;
  let rank = 0;
  let closest = PAGE;
  for (const w of typed) {
    const found = fields.flatMap(([words, far], i) => {
      const n = nearness(w, words);
      return n === null || (n === 1 && i > 0 && w.length < ENOUGH) ? [] : [far + n];
    });
    if (!found.length && w.length >= ENOUGH && name.includes(w)) found.push(3);
    if (!found.length) return null;
    const best = Math.min(...found);
    rank += best;
    closest = Math.min(closest, best);
  }
  if (closest >= PAGE && !said.own) return null;
  // What is named exactly so, then what starts so.
  const asked = norm(query.trim());
  return rank - (name === asked ? 200 : name.startsWith(asked) ? 100 : 0);
}
