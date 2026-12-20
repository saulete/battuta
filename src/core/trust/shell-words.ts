/**
 * The simple commands of a shell line, as «Confiar en lo que hago en mi ordenador» reads them
 * (command.ts): words with their quotes taken away, the files written by `>` and read by `<`, and the line cut at
 * `;`, `&&`, `||`, `|`, `&`, `(`, `)` and line breaks. A here-document's text (and a `<<<` string)
 * is never read as commands: it is kept as the input of the command it feeds (`stdin`), so code given
 * to `python3 -` or `bash` that way can be read too. A word with a variable or an expansion Battuta cannot see (`$HOME`, `~`, `{a,b}`) is
 * marked unknown. What runs a command inside another (`$(…)`, backticks, `<(…)`, `>(…)`), also in
 * the text of a here-document whose tag is not quoted (bash runs it), makes the whole line hidden,
 * except `$(cat <<'EOF' … EOF)` with a quoted tag, the way a commit message is
 * given: its text is the word. Each command says how deep in `( … )` it runs and the cuts around it
 * (`&&`, `|`…), so a `cd` that may not happen is not believed. A heuristic, not a shell parser: what
 * it cannot read is said, never guessed.
 *
 * Two readings (`windows`). Bash's, the default: a backslash escapes. Windows': the same line may run
 * in Git Bash, cmd or PowerShell, and only bash takes a backslash as an escape (`..\$x`, `..\ x`,
 * `a\;b`, `"..\$x"`, a backslash at a line's end): where its words go and where its commands end
 * cannot be told, so a backslash bash would take as an escape makes the whole line hidden, and so
 * does cmd's own escape, a `^` outside quotes (`.^.` is `..` there; PowerShell's backtick is hidden
 * in both readings). A
 * backslash bash keeps (inside single quotes, or before a letter inside double quotes) is the same
 * in every shell.
 */

export interface Word { text: string; unknown: boolean }
/** `before`/`after`: the cut on each side (`;`, `&&`, `||`, `|`, `&`, `(`, `)`, a line break, or '' at an end). */
export interface Segment { words: Word[]; writes: Word[]; reads: Word[]; stdin: string[]; depth: number; before: string; after: string }
export type Parsed = { hidden: false; segments: Segment[] } | { hidden: true };

const SPACE = new Set([' ', '\t']);
const CUTS = new Set([';', '&', '|', '(', ')']);
/** What a backslash escapes inside double quotes; before anything else it stays. */
const QUOTED_ESCAPES = new Set(['$', '`', '"', '\\', '\n']);

/** `$(cat <<'TAG' … TAG)` at `at`, with a quoted tag (nothing in it expands): its text and where it ends. */
function catHeredoc(line: string, at: number): { text: string; end: number } | null {
  const m = /^\$\(\s*cat\s*<<(-?)\s*(['"])([A-Za-z_][A-Za-z0-9_]*)\2[ \t]*\n/.exec(line.slice(at));
  if (!m) return null;
  const trim = (row: string) => (m[1] ? row.replace(/^\t+/, '') : row);
  const body: string[] = [];
  for (let i = at + m[0].length; ;) {
    const end = line.indexOf('\n', i);
    if (end < 0) return null;
    const row = trim(line.slice(i, end));
    if (row === m[3]) {
      const close = /^\s*\)/.exec(line.slice(end + 1));
      return close ? { text: body.join('\n'), end: end + 1 + close[0].length } : null;
    }
    body.push(row);
    i = end + 1;
  }
}

/** `windows`: read the line as a Windows shell may run it (above); bash's reading otherwise. */
export interface Reading { windows?: boolean }

export function shellSegments(line: string, o: Reading = {}): Parsed {
  const segments: Segment[] = [];
  const fresh = (): Segment => ({ words: [], writes: [], reads: [], stdin: [], depth: 0, before: '', after: '' });
  let seg = fresh();
  let depth = 0;
  let before = '';
  let text = '';
  let started = false;
  let unknown = false;
  // A quote or a backslash in the word: a here-document's tag written so keeps its text as it is.
  let quoted = false;
  // What the next word is: a word, a file written by `>` or read by `<`, a here-document's tag or a `<<<` string.
  let next: 'word' | 'write' | 'read' | 'heredoc' | 'herestring' = 'word';
  // Each here-document waiting for its text: its tag, the command it feeds, and whether its text expands.
  const heredocs: { tag: string; seg: Segment; expands: boolean }[] = [];
  const endWord = () => {
    if (!started) return;
    const w: Word = { text, unknown: unknown || /^~/.test(text) || (/\{.*(,|\.\.).*\}/.test(text)) };
    if (next === 'write') seg.writes.push(w);
    else if (next === 'read') seg.reads.push(w);
    else if (next === 'heredoc') heredocs.push({ tag: text, seg, expands: !quoted });
    else if (next === 'herestring') seg.stdin.push(text);
    else if (next === 'word') seg.words.push(w);
    next = 'word';
    text = ''; started = false; unknown = false; quoted = false;
  };
  const endSegment = (cut: string) => {
    endWord();
    if (seg.words.length || seg.writes.length || seg.reads.length || seg.stdin.length) segments.push({ ...seg, depth, before, after: cut });
    seg = fresh();
    before = cut;
  };
  let i = 0;
  while (i < line.length) {
    const c = line[i]!;
    const n = line[i + 1];
    if (c === '`') return { hidden: true };
    if (c === '$' && n === '(') {
      const given = catHeredoc(line, i);
      if (!given) return { hidden: true };
      text += given.text; started = true;
      i = given.end; continue;
    }
    if ((c === '<' || c === '>') && n === '(') return { hidden: true };
    if (c === '^' && o.windows) return { hidden: true };
    if (c === '\\') {
      if (o.windows) return { hidden: true };
      if (n === '\n') { i += 2; continue; }
      if (n !== undefined) { text += n; started = true; quoted = true; }
      i += 2; continue;
    }
    if (c === "'") {
      const end = line.indexOf("'", i + 1);
      if (end < 0) return { hidden: true };
      text += line.slice(i + 1, end); started = true; quoted = true;
      i = end + 1; continue;
    }
    if (c === '"') {
      let j = i + 1;
      started = true; quoted = true;
      for (; j < line.length && line[j] !== '"'; j++) {
        const d = line[j]!;
        if (d === '$' && line[j + 1] === '(') {
          const given = catHeredoc(line, j);
          if (!given) return { hidden: true };
          text += given.text;
          j = given.end - 1; continue;
        }
        if (d === '`') return { hidden: true };
        if (d === '$') unknown = true;
        if (d === '\\' && QUOTED_ESCAPES.has(line[j + 1] ?? '')) {
          if (o.windows) return { hidden: true };
          if (line[j + 1] !== '\n') text += line[j + 1];
          j++; continue;
        }
        text += d;
      }
      if (j >= line.length) return { hidden: true };
      i = j + 1; continue;
    }
    if (c === '$') { unknown = true; text += c; started = true; i++; continue; }
    if (c === '#' && !started) {
      const end = line.indexOf('\n', i);
      i = end < 0 ? line.length : end; continue;
    }
    if (SPACE.has(c)) { endWord(); i++; continue; }
    if (c === '\n') {
      endSegment('\n');
      i++;
      // A here-document's text is not commands: skipped up to its tag, alone on a line.
      while (heredocs.length) {
        const { tag, seg: fed, expands } = heredocs.shift()!;
        const body: string[] = [];
        let end = line.indexOf('\n', i);
        while (i < line.length && line.slice(i, end < 0 ? line.length : end).replace(/^\t+/, '') !== tag) {
          if (end < 0) return { hidden: true };
          body.push(line.slice(i, end));
          i = end + 1;
          end = line.indexOf('\n', i);
        }
        // An unquoted tag's text expands: a command in it (`$(…)`, backticks) runs, so the line is hidden
        // and read apart (command.ts).
        if (expands && body.some((row) => row.includes('$(') || row.includes('`'))) return { hidden: true };
        fed.stdin.push(body.join('\n'));
        i = end < 0 ? line.length : end + 1;
      }
      continue;
    }
    if (c === '>' || c === '<') {
      // `2>` and `&>`: the number (or `&`) belongs to the redirection, not to a word.
      if (started && /^\d+$/.test(text) && !unknown) { text = ''; started = false; }
      endWord();
      if (c === '<' && n === '<') {
        const herestring = line[i + 2] === '<';
        i += herestring ? 3 : 2;
        if (!herestring && line[i] === '-') i++;
        next = herestring ? 'herestring' : 'heredoc';
        continue;
      }
      if (c === '<') { next = 'read'; i++; continue; }
      i += n === '>' || n === '|' ? 2 : 1;
      // `>&2`, `2>&1`: another stream, not a file.
      if (line[i] === '&') {
        i++;
        const m = /^\s*(\d+|-)/.exec(line.slice(i));
        if (m) { i += m[0].length; continue; }
      }
      next = 'write';
      continue;
    }
    if (c === '&' && n === '>') { endWord(); i += line[i + 2] === '>' ? 3 : 2; next = 'write'; continue; }
    if (CUTS.has(c)) {
      const cut = (c === '&' || c === '|' || c === ';') && n === c ? c + c : c;
      endSegment(cut);
      if (c === '(') depth++;
      if (c === ')') depth = Math.max(0, depth - 1);
      i += cut.length; continue;
    }
    text += c; started = true; i++;
  }
  if (heredocs.length) return { hidden: true };
  endSegment('');
  return { hidden: false, segments };
}

/** What stands for a hidden command's output in the line around it: a word with a variable, so unknown. */
const HIDDEN_OUTPUT = '$__battuta_hidden_output';

/** Where the `(` opened just before `from` closes, quotes and nested parentheses followed; -1 if it never does. */
function closing(line: string, from: number): number {
  let depth = 1;
  let quote = '';
  for (let i = from; i < line.length; i++) {
    const c = line[i]!;
    if (quote === "'") { if (c === "'") quote = ''; continue; }
    if (c === '\\') { i++; continue; }
    if (c === '"') { quote = quote ? '' : '"'; continue; }
    if (quote) continue;
    if (c === "'") { quote = "'"; continue; }
    if (c === '(') depth++;
    if (c === ')' && --depth === 0) return i;
  }
  return -1;
}

/**
 * A line hidden by what runs a command inside another (`$(…)`, backticks, `<(…)`, `>(…)`), taken
 * apart: each of those commands as a line of its own (`inner`), and the line around them with an
 * unknown word in each one's place (`outer`). Null when one never closes, a quote is left open, or
 * there is none (the line is hidden for another reason). Single quotes hide nothing.
 */
export function hiddenCommands(line: string): { outer: string; inner: string[] } | null {
  let outer = '';
  const inner: string[] = [];
  let quote = '';
  for (let i = 0; i < line.length; i++) {
    const c = line[i]!;
    if (quote === "'") { outer += c; if (c === "'") quote = ''; continue; }
    if (c === '\\') { outer += line.slice(i, i + 2); i++; continue; }
    if (c === "'" && !quote) { quote = "'"; outer += c; continue; }
    if (c === '"') { quote = quote ? '' : '"'; outer += c; continue; }
    if ((c === '$' || (!quote && (c === '<' || c === '>'))) && line[i + 1] === '(') {
      const end = closing(line, i + 2);
      if (end < 0) return null;
      inner.push(line.slice(i + 2, end));
      outer += c === '$' ? HIDDEN_OUTPUT : ` ${HIDDEN_OUTPUT} `;
      i = end; continue;
    }
    if (c === '`') {
      let end = i + 1;
      while (end < line.length && line[end] !== '`') end += line[end] === '\\' ? 2 : 1;
      if (end >= line.length) return null;
      inner.push(line.slice(i + 1, end).replace(/\\([`$\\])/g, '$1'));
      outer += HIDDEN_OUTPUT;
      i = end; continue;
    }
    outer += c;
  }
  return quote || !inner.length ? null : { outer, inner };
}
