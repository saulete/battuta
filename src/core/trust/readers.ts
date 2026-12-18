import type { Word } from './shell-words.ts';
import { inside, isOption, type At } from './at.ts';

/**
 * The programs that read files, as «Confiar en lo que hago en mi ordenador» reads them (command.ts): each
 * file they name, or the folder they run in, must be inside the places it works in; and sed, which
 * reads and may also run or write.
 */

/** Programs that read the files they name, or list them: each must be inside the places it works in. */
export const FILE_READERS = new Set([
  'cat', 'ls', 'grep', 'egrep', 'fgrep', 'rg', 'ag', 'head', 'tail', 'wc', 'sort', 'uniq', 'jq', 'diff', 'stat', 'file', 'less', 'more', 'cut', 'column', 'type',
  'base64', 'base32', 'basenc', 'xxd', 'od', 'hexdump', 'strings', 'nl', 'tac', 'rev', 'fold', 'paste', 'cmp', 'comm', 'join', 'awk', 'gawk', 'mawk', 'bat', 'batcat',
  'zcat', 'gzcat', 'bzcat', 'xzcat', 'zless', 'zmore', 'md5sum', 'sha1sum', 'sha224sum', 'sha256sum', 'sha384sum', 'sha512sum', 'shasum', 'md5', 'cksum', 'b2sum',
  'iconv', 'fmt', 'expand', 'unexpand', 'pr', 'tree', 'du', 'get-content', 'gc',
]);
/** Readers whose first word is a pattern or a program, unless one of these options gives it (also attached: `-eTODO`, `-fFILE`). */
const GREP_GIVEN = /^-[a-zA-Z]*[ef]|^--(regexp|file)(=|$)/;
const AWK_GIVEN = /^-f|^--file(=|$)/;
const PATTERN_GIVEN: Record<string, RegExp> = {
  grep: GREP_GIVEN, egrep: GREP_GIVEN, fgrep: GREP_GIVEN, ag: GREP_GIVEN, rg: /^-[a-zA-Z]*[ef]|^--(regexp|file|files|type-list)(=|$)/,
  jq: /^(-f|--from-file)(=|$)/, awk: AWK_GIVEN, gawk: AWK_GIVEN, mawk: AWK_GIVEN,
};
/** A file read through an option with its value attached (`grep -f/etc/x`, `awk -fprog.awk`). */
const GREP_FILE = /^-[a-zA-Z]*f(.+)$/;
const ATTACHED_FILE: Record<string, RegExp> = { grep: GREP_FILE, egrep: GREP_FILE, fgrep: GREP_FILE, rg: GREP_FILE, awk: /^-f(.+)$/, gawk: /^-f(.+)$/, mawk: /^-f(.+)$/ };
/** A reader's options whose values are not files (a pattern, a separator, a glob), with how many words they take. */
const GREP_VALUES = { '-e': 1, '--regexp': 1 };
const AWK_VALUES = { '-F': 1, '-v': 1 };
const NOT_FILES: Record<string, Record<string, number>> = {
  grep: GREP_VALUES, egrep: GREP_VALUES, fgrep: GREP_VALUES, ag: { ...GREP_VALUES, '-G': 1, '--file-search-regex': 1 },
  rg: { ...GREP_VALUES, '-g': 1, '--glob': 1, '--iglob': 1, '-t': 1, '--type': 1, '-T': 1, '--type-not': 1, '-r': 1, '--replace': 1 },
  jq: { '--arg': 2, '--argjson': 2 }, awk: AWK_VALUES, gawk: AWK_VALUES, mawk: AWK_VALUES, cut: { '-d': 1, '--delimiter': 1 },
  sort: { '-t': 1, '--field-separator': 1 }, paste: { '-d': 1, '--delimiters': 1 }, join: { '-t': 1 }, tree: { '-I': 1, '-P': 1 },
  column: { '-s': 1, '--separator': 1, '-o': 1, '--output-separator': 1 },
};

/**
 * Whether a program that reads files reads one outside the places it works in: each file it names, and
 * where it runs when it names none. Its pattern or program (`grep x`, `jq .a`, `awk '{…}'`) and the
 * values that are not files (`-e`, `-d /`) are left aside.
 */
export function readsOutside(name: string, args: Word[], at: At): boolean {
  const notFiles = NOT_FILES[name] ?? {};
  const given = PATTERN_GIVEN[name];
  let pattern = !!given && !args.some((w) => given.test(w.text));
  let options = true;
  let named = false;
  for (let i = 0; i < args.length; i++) {
    const w = args[i]!;
    if (options && w.text === '--') { options = false; continue; }
    if (options && isOption(w)) {
      const attached = ATTACHED_FILE[name]?.exec(w.text);
      if (attached && !w.text.startsWith('--') && !inside({ text: attached[1]!, unknown: w.unknown }, at, 'read')) return true;
      const eq = w.text.indexOf('=');
      const skip = notFiles[eq > 0 ? w.text.slice(0, eq) : w.text];
      if (skip) { if (eq < 0) i += skip; continue; }
      if (eq > 0 && /[\\/~]/.test(w.text.slice(eq + 1)) && !inside({ text: w.text.slice(eq + 1), unknown: w.unknown }, at, 'read')) return true;
      continue;
    }
    if (pattern) { pattern = false; continue; }
    named = true;
    if (!inside(w, at, 'read')) return true;
  }
  return !named && !inside({ text: '.', unknown: false }, at, 'read');
}

/**
 * GNU sed: its `e` command or the `e` flag of `s` runs a shell, `w`/`W` write a file, a script from a
 * file cannot be read; it reads the files it names, and with `-i` changes them: inside either way.
 */
export function sedAsks(args: Word[], at: At): boolean {
  const scripts: Word[] = [];
  const files: Word[] = [];
  let given = false;
  for (let i = 0; i < args.length; i++) {
    const t = args[i]!.text;
    if (t === '-e' || t === '--expression') { scripts.push(args[i + 1] ?? { text: '', unknown: true }); given = true; i++; continue; }
    if (t.startsWith('--expression=')) { scripts.push({ text: t.slice(13), unknown: args[i]!.unknown }); given = true; continue; }
    if (t === '-f' || t.startsWith('--file') || /^-[a-zA-Z]*f/.test(t)) return true;
    if (t === '-l' || t === '--line-length') { i++; continue; }
    if (isOption(args[i]!)) continue;
    if (!given) { scripts.push(args[i]!); given = true; } else files.push(args[i]!);
  }
  const runs = scripts.some((w) => w.unknown
    || /(^|[;\n{}/\d$!])\s*e(\s|;|$)/.test(w.text)
    || /s(.)(?:\\.|(?!\1).)*\1(?:\\.|(?!\1).)*\1[a-zA-Z0-9]*e/.test(w.text)
    || /(^|[;\n{}]|\d)\s*[wW]\s+\S/.test(w.text) || /s(.)(?:\\.|(?!\1).)*\1(?:\\.|(?!\1).)*\1[a-zA-Z0-9]*w\s*\S/.test(w.text));
  if (runs) return true;
  const inPlace = args.some((w) => /^-[a-zA-Z]*i/.test(w.text) || w.text.startsWith('--in-place'));
  return !files.every((w) => inside(w, at, inPlace ? 'write' : 'read'));
}
