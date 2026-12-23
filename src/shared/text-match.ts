/** Text as searched: no accents, no capitals. The palette and the rail's filter read it the same. */
export const norm = (s: string): string => s.normalize('NFD').replace(/\p{Diacritic}/gu, '').toLowerCase();

/** The words of a search, each to be found on its own. */
const wordsOf = (q: string): string[] => norm(q).split(/\s+/).filter(Boolean);

/** Whether a thing is named so: every word of the search is in its name, in any order. */
export function matchesName(name: string, q: string): boolean {
  const words = wordsOf(q);
  if (!words.length) return false;
  const text = norm(name);
  return words.every((w) => text.includes(w));
}

/** Which of two names found goes first: the one that starts with what was typed. */
export const nameRank = (name: string, q: string): number => (norm(name).startsWith(norm(q.trim())) ? 0 : 1);
