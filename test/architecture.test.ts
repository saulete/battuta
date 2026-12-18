import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { sep } from 'node:path';
import { listFiles } from './scan.ts';

/**
 * CONTRIBUTING, «Architecture»: 600 lines of code per file at most, in the code of the repository
 * (`.ts` and `.tsx` under src, web/src and scripts; type declarations and the tests are outside the
 * rule). A file already above it is frozen at its exact size: to add, take out as much first, and
 * when it shrinks the ceiling goes down with it.
 *
 * A line of code is counted with a heuristic: blank lines and the lines that, with their leading
 * spaces removed, start with `//`, `/*` or a star (the block comment's lines, its last one too) do
 * not count. A block comment whose lines do not start with a star, or a string that begins a line
 * with one of those, is counted the wrong way; it is a line count that any person can repeat by
 * hand, not a parser.
 */

/** The most lines of code a file may have. */
export const SIZE_LIMIT = 600;
/** The code the rule watches, from the top. */
export const SIZE_ROOTS = ['src', 'web/src', 'scripts'];

/**
 * The files above the limit, each with its ceiling: exactly its lines of code, with no margin. It
 * cannot grow; when it shrinks, its ceiling goes down to the new size in the same change, so what
 * was taken out cannot come back. A file taken out or split leaves the list when it is under the limit.
 */
export const FROZEN: Readonly<Record<string, number>> = {
  'scripts/demo.ts': 1041,
  'src/core/activity.ts': 912,
  'src/core/builders.ts': 674,
  'src/core/connectors.ts': 1244,
  'src/core/deliverables.ts': 1580,
  'src/core/library.ts': 620,
  'src/core/mail/imap.ts': 608,
  'src/system/files.ts': 647,
  'src/system/history.ts': 601,
  'web/src/inbox/YourTurnDetail.tsx': 671,
  'web/src/panels/FilesPanel.tsx': 980,
  'web/src/screens/ProjectHome.tsx': 853,
  'web/src/screens/SettingsMail.tsx': 654,
  'web/src/shell/Topbar.tsx': 620,
};

/** The lines of code of a file's text: neither blank nor a comment, by the heuristic above. */
export function codeLines(text: string): number {
  return text.split(/\r?\n/).filter((line) => {
    const start = line.trimStart();
    return start.trim() !== '' && !start.startsWith('//') && !start.startsWith('/*') && !start.startsWith('*') && !start.startsWith('*/');
  }).length;
}

/** Whether the rule watches a file: TypeScript or TSX, and not a type declaration. */
export const watched = (path: string) => /\.tsx?$/.test(path) && !path.endsWith('.d.ts');

/** A file with too many lines, and what to do about it. */
function problem(file: string, lines: number, ceiling: number | undefined): string | null {
  const again = '(CONTRIBUTING, «Architecture»)';
  if (ceiling === undefined) {
    return lines > SIZE_LIMIT ? `${file} has ${lines} lines of code, more than the ${SIZE_LIMIT} allowed: take something out to a module of its own before adding ${again}` : null;
  }
  if (lines > ceiling) return `${file} has ${lines} lines of code, its ceiling is ${ceiling}: take something out to a module of its own before adding ${again}`;
  if (lines < SIZE_LIMIT) return `${file} has ${lines} lines of code, under the ${SIZE_LIMIT} limit: take it out of the frozen list ${again}`;
  if (lines < ceiling) return `${file} has ${lines} lines of code, its ceiling is ${ceiling}: lower the ceiling to ${lines} in test/architecture.test.ts, so what was taken out cannot come back ${again}`;
  return null;
}

test('the count of lines of code: comments and blank lines do not count, an inline comment does', () => {
  const sample = [
    '// a comment of its own',
    '/*',
    ' * a block comment',
    ' * another line of it',
    ' */',
    '',
    '   ',
    'export const a = 1;',
    'export const b = 2; // an inline comment: the line is code',
    '  // an indented comment',
    '/* a block comment in one line */',
  ].join('\n');
  assert.equal(codeLines(sample), 2);
  assert.equal(codeLines(''), 0);
  assert.equal(codeLines('const a = 1;\n'), 1, 'the line break at the end does not add a line');
  assert.equal(codeLines('const a = 1;\r\n// a comment\r\nconst b = 2;\r\n'), 2, 'with Windows line breaks too');
});

test('every watched file stays under its limit: 600 lines of code, or the ceiling of a frozen one', async () => {
  const files = (await Promise.all(SIZE_ROOTS.map((root) => listFiles(root)))).flat().filter(watched);
  const problems: string[] = [];
  const watchedNow = new Set<string>();
  for (const file of files) {
    const path = file.split(sep).join('/');
    watchedNow.add(path);
    const lines = codeLines(await readFile(file, 'utf8'));
    const found = problem(path, lines, FROZEN[path]);
    if (found) problems.push(found);
  }
  for (const path of Object.keys(FROZEN)) {
    if (!watchedNow.has(path)) problems.push(`${path} is on the frozen list and is not a watched file: take it off the list (CONTRIBUTING, «Architecture»)`);
  }
  assert.deepEqual(problems.sort(), []);
});
