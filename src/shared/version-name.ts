/**
 * Loose version copies (options B and C): what a file's name is without its
 * version tails (`v2`, `final`, `copia`, a date, `(1)`…), and when two files are versions of one
 * another. Only a guess by the name, so its uses are mild: a word to the session that showed it, and a
 * family in Entregables' view that «Separar» undoes. Pure: the same on every system.
 */

/** Tails taken off the end, one at a time, after a separator (or a space before a parenthesis). */
const TAILS: RegExp[] = [
  /[-_. ]+(?:v|ver|version|rev)[-_. ]?\d{1,4}$/,
  /[-_. ]+(?:final|definitivo|definitiva|ultimo|ultima|nuevo|nueva|copia|copy|borrador|draft)$/,
  // The short ones never after a dot: `index.def.ts` and `script.new.ts` are names of their own.
  /[-_ ]+(?:def|new)$/,
  /[-_. ]+\d{4}-\d{2}-\d{2}$/,
  /[-_. ]+(?:19|20)\d{2}(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01])$/,
  / ?\(\d{1,4}\)$/,
];
/** Prefixes taken off the start. */
const PREFIXES = /^(?:copia de|copy of)[-_. ]+/;
/** A date in a name: `AAAA-MM-DD`, or eight digits that read as one (`20261115`, never any number). */
const DATE = /(?:^|[^0-9])(\d{4}-\d{2}-\d{2}|(?:19|20)\d{2}(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01]))(?=[^0-9]|$)/g;

/** The name as compared: lower case, no accents, its extension apart. */
function parts(name: string): { base: string; ext: string } {
  const plain = name.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().trim();
  const dot = plain.lastIndexOf('.');
  return dot > 0 ? { base: plain.slice(0, dot), ext: plain.slice(dot + 1) } : { base: plain, ext: '' };
}

/**
 * A name without its version tails: `decision-v2.md` and `copia de decision final.md` are both
 * `decision`. `tagged`: something was taken off. A name that would be left empty keeps itself.
 */
export function versionStem(name: string): { stem: string; ext: string; tagged: boolean } {
  const { base, ext } = parts(name);
  let stem = base.replace(PREFIXES, '');
  for (let changed = true; changed;) {
    changed = false;
    for (const t of TAILS) {
      const next = stem.replace(t, '');
      if (next !== stem && next.trim()) { stem = next; changed = true; }
    }
  }
  stem = stem.trim();
  return stem ? { stem, ext, tagged: stem !== base } : { stem: base, ext, tagged: false };
}

const dir = (p: string) => p.replace(/[\\/][^\\/]*$/, '');
const leaf = (p: string) => p.split(/[\\/]/).pop() ?? p;
/** The dates in a name, each as `AAAA-MM-DD`: `20261101` and `2026-11-01` are one day. */
const datesOf = (name: string) => [...parts(name).base.matchAll(DATE)].map((m) => (m[1]!.length === 8 ? `${m[1]!.slice(0, 4)}-${m[1]!.slice(4, 6)}-${m[1]!.slice(6)}` : m[1]!));

/**
 * What a family by name is made of, for one path: its folder, extension and stem (`key`: the paths
 * that may be versions of one another share it), whether it has a tail, and the dates it carries
 * (two sets whose dates differ are a series, never one family).
 */
export function versionKey(path: string): { key: string; tagged: boolean; dates: string } {
  const v = versionStem(leaf(path));
  return { key: `${dir(path)}\u0000${v.ext}\u0000${v.stem}`, tagged: v.tagged, dates: datesOf(leaf(path)).join() };
}

/**
 * Two files that are versions of one another, by their paths: the same folder, the same extension,
 * the same stem, and a tail on at least one. Not when each carries a date and the dates differ: a
 * series (one report a day) is not a document's versions.
 */
export function isVersionOf(a: string, b: string): boolean {
  if (a === b || dir(a) !== dir(b)) return false;
  const x = versionStem(leaf(a));
  const y = versionStem(leaf(b));
  if (x.ext !== y.ext || x.stem !== y.stem || (!x.tagged && !y.tagged)) return false;
  const [dx, dy] = [datesOf(leaf(a)), datesOf(leaf(b))];
  return !(dx.length && dy.length && dx.join() !== dy.join());
}

/**
 * The undated documents among `paths` that have siblings (the same folder, extension and stem) of two
 * or more different dates: those siblings are a series, not their versions, so such a
 * document is never joined with a dated one, nor said to look like one (or one like it); with its
 * undated versions (`informe-final.md`) it still is. With one date only, nothing changes. The one rule
 * for the family in Entregables and for the word of option B.
 */
export function seriesBases(paths: readonly string[]): Set<string> {
  const buckets = new Map<string, { undated: string[]; dates: Set<string> }>();
  for (const p of paths) {
    const k = versionKey(p);
    const b = buckets.get(k.key) ?? { undated: [], dates: new Set<string>() };
    if (k.dates) b.dates.add(k.dates); else b.undated.push(p);
    buckets.set(k.key, b);
  }
  return new Set([...buckets.values()].flatMap((b) => (b.dates.size >= 2 ? b.undated : [])));
}

/**
 * A name said back to a session (the hint of option B), as `read_document` says names: no control
 * characters, no line or direction marks (they would add a line or turn text around), no tag. The
 * set is built from code points, so this file holds no invisible character.
 */
const MARK_RANGES: [number, number][] = [[0x00, 0x1f], [0x7f, 0x9f], [0x2028, 0x2029], [0x200e, 0x200f], [0x202a, 0x202e], [0x2066, 0x2069]];
const code = (n: number) => `\\u${n.toString(16).padStart(4, '0')}`;
const MARKS = new RegExp(`[${MARK_RANGES.map(([a, b]) => `${code(a)}-${code(b)}`).join('')}]`, 'g');
export const plainName = (s: string) => s.replace(MARKS, '')
  .replace(/<(\/?)(document)/gi, (_m, slash: string, word: string) => `<${slash ? '\\/' : '\\'}${word}`);
