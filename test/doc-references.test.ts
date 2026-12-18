import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';
import { listFiles } from './scan.ts';

/**
 * The guides stay true to the tree: a rule cited as «CONTRIBUTING, «Section»» names a section or a
 * labelled rule that exists, a path written in AGENTS.md or CONTRIBUTING.md exists, and AGENTS.md,
 * which every session loads whole, stays short. Documents go stale silently; this makes them fail
 * the quick check instead (it is one of the tests that always run, scripts/quick-tests.ts).
 *
 * Read from the disk, not from git: the core is also built inside another repository.
 */
const ROOT = resolve(import.meta.dirname, '..');
const rel = (f: string) => relative(ROOT, f).split(sep).join('/');

/** Where rules are cited from: the code, its tests and scripts, the documents and the templates. */
const CITING_DIRS = ['src', 'web/src', 'test', 'scripts', 'docs', '.github'];
const CITING_FILES = ['AGENTS.md', 'README.md', 'README.es.md', 'SECURITY.md'];

/**
 * Citations already out of date, each to be fixed where its file is next touched; the list only
 * shrinks. The design documents keep the names of CONTRIBUTING's old Spanish copy.
 */
const PENDING: readonly string[] = [
  'docs/design/code-sheet.md: «Antes de decidir o cambiar algo»',
  'docs/design/pieces.md: «Esquema de diseño»',
  'docs/design/principles.md: «Esquema de diseño»',
];

/** At most this many lines: AGENTS.md is loaded into every session, and each rule weighs less as it grows. */
const AGENTS_MAX_LINES = 150;

/** Paths in the guides are checked when they start like a path of the repository. */
const PATH_PREFIXES = ['src/', 'web/', 'test/', 'scripts/', 'docs/', '.github/', '.githooks/', '.claude/'];
const ROOT_FILES = ['package.json', 'package-lock.json', '.node-version', 'NOTICE', 'CLA.md', 'SECURITY.md', 'CODE_OF_CONDUCT.md'];

const read = (f: string) => readFileSync(join(ROOT, f), 'utf8');

/** The names a citation may use: CONTRIBUTING's headings and the bold labels of its rules and points. */
export function sectionNames(contributing: string): Set<string> {
  const names = new Set<string>();
  for (const m of contributing.matchAll(/^#{1,6} (.+)$/gm)) names.add(m[1]!.trim());
  for (const m of contributing.matchAll(/^\s*(?:- |\d+\. )\*\*([^*]+)\*\*/gm)) {
    const label = m[1]!.trim().replace(/[:.]$/, '');
    names.add(label);
    names.add(label.replace(/\s*\([^)]*\)$/, ''));
  }
  return names;
}

/** The sections a text cites as «CONTRIBUTING, «X»», across line breaks and comment markers. */
export function citations(text: string): string[] {
  const flat = text.replace(/\n\s*(?:\*(?!\/)|\/\/)?\s*/g, ' ');
  return [...flat.matchAll(/CONTRIBUTING,?\s*\(?«([^»]+)»/g)].map((m) => m[1]!.replace(/\s+/g, ' ').trim());
}

/** The words inside `…` that are paths of the repository. */
export function pathsIn(text: string): string[] {
  const out: string[] = [];
  for (const m of text.matchAll(/`([^`\n]+)`/g)) {
    for (const word of m[1]!.split(/\s+/)) {
      if (/[<>…${}|:'"(),]/.test(word)) continue;
      if (PATH_PREFIXES.some((p) => word.startsWith(p)) || ROOT_FILES.includes(word)) out.push(word);
    }
  }
  return out;
}

function pathExists(p: string, files: readonly string[]): boolean {
  if (!p.includes('*')) {
    const full = join(ROOT, p);
    return existsSync(full) && (!p.endsWith('/') || statSync(full).isDirectory());
  }
  const pattern = new RegExp('^' + p.split('*').map((s) => s.replace(/[.+?^()[\]\\]/g, '\\$&')).join('[^/]*'));
  return files.some((f) => pattern.test(f));
}

test('every «CONTRIBUTING, «Section»» cited names a section or rule that exists', async () => {
  const names = sectionNames(read('CONTRIBUTING.md'));
  const files = [
    ...CITING_FILES.filter((f) => existsSync(join(ROOT, f))),
    ...(await Promise.all(CITING_DIRS.map((d) => listFiles(join(ROOT, d))))).flat().map(rel),
  ].filter((f) => /\.(ts|tsx|md|yml|json)$/.test(f) && f !== 'test/doc-references.test.ts');
  const stale: string[] = [];
  for (const f of files) {
    for (const name of new Set(citations(read(f)))) if (!names.has(name)) stale.push(`${f}: «${name}»`);
  }
  const unlisted = stale.filter((s) => !PENDING.includes(s));
  const fixed = PENDING.filter((s) => !stale.includes(s));
  assert.deepEqual(unlisted, [], `cited sections CONTRIBUTING.md does not have (use the name it gives them now):\n${unlisted.join('\n')}`);
  assert.deepEqual(fixed, [], `fixed, take them off PENDING in test/doc-references.test.ts:\n${fixed.join('\n')}`);
});

test('every path written in AGENTS.md and CONTRIBUTING.md exists', async () => {
  const files = (await Promise.all(['src', 'web', 'test', 'scripts', 'docs'].map((d) => listFiles(join(ROOT, d))))).flat().map(rel);
  const missing: string[] = [];
  for (const doc of ['AGENTS.md', 'CONTRIBUTING.md']) {
    for (const p of new Set(pathsIn(read(doc)))) if (!pathExists(p, files)) missing.push(`${doc}: ${p}`);
  }
  assert.deepEqual(missing, [], `paths that do not exist (correct them, or take them out):\n${missing.join('\n')}`);
});

test(`AGENTS.md stays within ${AGENTS_MAX_LINES} lines`, () => {
  const lines = read('AGENTS.md').trimEnd().split('\n').length;
  assert.ok(lines <= AGENTS_MAX_LINES,
    `AGENTS.md has ${lines} lines (at most ${AGENTS_MAX_LINES}): every session loads it whole. Move the detail to CONTRIBUTING.md and leave here one line that points to it; raising the limit is a change to this test, said in the pull request.`);
});

test('the reference rules catch what they must', () => {
  assert.deepEqual(citations('see CONTRIBUTING, «Design\n * scheme») and CONTRIBUTING («Writing on GitHub»)'), ['Design scheme', 'Writing on GitHub']);
  assert.deepEqual(citations('// CONTRIBUTING «Before you\n// hand in code»'), ['Before you hand in code']);
  const names = sectionNames('## Architecture\n\n- **The CI:** x\n11. **Accessibility (WCAG 2.2 AA):** y\n');
  for (const n of ['Architecture', 'The CI', 'Accessibility', 'Accessibility (WCAG 2.2 AA)']) assert.ok(names.has(n), n);
  assert.deepEqual(pathsIn('run `node scripts/test.ts --only …`, read `src/a.ts:12`, `<folder>` and `package.json`'), ['scripts/test.ts', 'package.json']);
  assert.equal(pathExists('test/doc-*.test.ts', ['test/doc-references.test.ts']), true);
  assert.equal(pathExists('test/nope-*.ts', ['test/doc-references.test.ts']), false);
});
