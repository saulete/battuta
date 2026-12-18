/**
 * The matcher of «Buscar en el proyecto» (spec 6): one per search, the same for
 * finding and for replacing, so «Reemplazar» changes exactly what the list showed. Matches never
 * cross a line (as in the editors people know), are never empty, and their places are in UTF-16
 * units of the line, as the page's editor counts them.
 *
 * A regular expression is JavaScript's, which can take exponential time on some patterns
 * (`(a+)+$`): it is only ever run against text inside the search's worker thread, which the server
 * stops at its time limits (project-search.ts). The server's own thread does call `compile`, to
 * refuse a pattern that is not valid before any worker starts; that is harmless, as V8 only parses
 * the pattern then (its matching code is made lazily, at the first match), and parsing takes time
 * in proportion to the pattern's length (at most MAX_QUERY), never to any text.
 */
import { MAX_QUERY, MAX_REPLACEMENT } from '../shared/project-search.ts';

/** What a query may hold: one line, not too long (the page's fields have the same limits). */
export { MAX_QUERY, MAX_REPLACEMENT };

export interface SearchOptions { matchCase: boolean; wholeWord: boolean; regex: boolean }
/** One match: its line (from 1), where it starts in the line (from 0) and how long it is. */
export interface Spot { line: number; col: number; len: number }

export class QueryError extends Error {}

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/** A letter, a digit or `_` in any script: what «palabra completa» does not cut through. */
const WORD = '[\\p{L}\\p{N}\\p{M}_]';

/**
 * The expression for a query: the text as it is (escaped) or the person's pattern, with Unicode on
 * (`u`), ignoring case unless asked (`i`), and for a whole word, nothing of a word right before or
 * after. Throws QueryError for an empty query, one with a line break, or a pattern that is not valid.
 */
export function compile(query: string, o: SearchOptions): RegExp {
  if (!query || query.length > MAX_QUERY || /[\r\n]/.test(query)) throw new QueryError('bad-query');
  const body = o.regex ? query : escape(query);
  const source = o.wholeWord ? `(?<!${WORD})(?:${body})(?!${WORD})` : body;
  try {
    return new RegExp(source, `gu${o.matchCase ? '' : 'i'}`);
  } catch {
    throw new QueryError('bad-regex');
  }
}

/** Each line of `text`: where it starts and its content without the line break (`\n`, `\r\n`). */
function* lines(text: string): Generator<{ n: number; from: number; content: string }> {
  let from = 0;
  for (let n = 1; ; n++) {
    const nl = text.indexOf('\n', from);
    const end = nl < 0 ? text.length : nl;
    const content = text.slice(from, end > from && text[end - 1] === '\r' ? end - 1 : end);
    yield { n, from, content };
    if (nl < 0) return;
    from = nl + 1;
  }
}

/** The matches of `re` in one line, empty ones left out (and stepped over by a whole character). */
function* inLine(re: RegExp, content: string): Generator<RegExpExecArray> {
  re.lastIndex = 0;
  for (;;) {
    const m = re.exec(content);
    if (!m) return;
    if (m[0].length === 0) {
      const cp = content.codePointAt(re.lastIndex);
      re.lastIndex += cp !== undefined && cp > 0xffff ? 2 : 1;
      if (re.lastIndex > content.length) return;
      continue;
    }
    yield m;
  }
}

/** Every match of `re` in `text`, line by line; `onLine` gets each line that has some (for its preview). */
export function findAll(text: string, re: RegExp, onLine?: (line: number, content: string) => void): Spot[] {
  const out: Spot[] = [];
  for (const l of lines(text)) {
    let any = false;
    for (const m of inLine(re, l.content)) { out.push({ line: l.n, col: m.index, len: m[0].length }); any = true; }
    if (any) onLine?.(l.n, l.content);
  }
  return out;
}

/**
 * The replacement for one match. Literal search: the text as typed. Regular expression: `$&` (the
 * match), `$1`…`$99` (its groups), `$<name>` and `$$`, as JavaScript's own `replace`; a group that
 * does not exist stays as written.
 */
export function expand(replacement: string, m: RegExpExecArray, regex: boolean): string {
  if (!regex) return replacement;
  return replacement.replace(/\$(\$|&|<([^>]*)>|(\d{1,2}))/g, (whole, what: string, name: string | undefined, num: string | undefined) => {
    if (what === '$') return '$';
    if (what === '&') return m[0];
    if (name !== undefined) return m.groups && name in m.groups ? m.groups[name] ?? '' : whole;
    // `$12` is group 12 if there is one, else group 1 followed by «2».
    const n = Number(num);
    if (n >= 1 && n < m.length) return m[n] ?? '';
    if (num!.length === 2 && Number(num![0]) >= 1 && Number(num![0]) < m.length) return (m[Number(num![0])] ?? '') + num![1];
    return whole;
  });
}

/**
 * `text` with its matches replaced: all of them, or only the one at `only` (none if it is not one
 * of them any more). Returns the new text, how many were replaced and where all the matches were.
 */
export function replaceAll(text: string, re: RegExp, replacement: string, regex: boolean, only?: Spot): { text: string; replaced: number; spots: Spot[] } {
  const spots: Spot[] = [];
  const parts: string[] = [];
  let last = 0;
  let replaced = 0;
  for (const l of lines(text)) {
    for (const m of inLine(re, l.content)) {
      const spot = { line: l.n, col: m.index, len: m[0].length };
      spots.push(spot);
      if (only && (only.line !== spot.line || only.col !== spot.col || only.len !== spot.len)) continue;
      const at = l.from + m.index;
      parts.push(text.slice(last, at), expand(replacement, m, regex));
      last = at + m[0].length;
      replaced++;
    }
  }
  parts.push(text.slice(last));
  return { text: replaced ? parts.join('') : text, replaced, spots };
}

/** A long line cut around its match for the list: at most `max` characters, never inside a surrogate pair. */
export function preview(content: string, col: number, len: number, max: number): { text: string; at: number; cutStart: boolean; cutEnd: boolean } {
  if (content.length <= max) return { text: content, at: col, cutStart: false, cutEnd: false };
  const before = Math.min(col, Math.max(20, Math.floor((max - Math.min(len, max)) / 3)));
  let from = col - before;
  let to = Math.min(content.length, from + max);
  if (from > 0 && /[\udc00-\udfff]/.test(content[from] ?? '')) from--;
  if (to < content.length && /[\ud800-\udbff]/.test(content[to - 1] ?? '')) to--;
  return { text: content.slice(from, to), at: col - from, cutStart: from > 0, cutEnd: to < content.length };
}
