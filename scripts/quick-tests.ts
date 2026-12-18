import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, join, normalize, sep } from 'node:path';

/**
 * Which test files the pre-push hook's quick check runs (scripts/check.ts): the ones that always
 * run, plus those that changed and those that import a changed file themselves (their relative
 * `import`, `export … from` and `import()` lines). Only the direct ones: through the shared helpers
 * nearly every test reaches nearly every file, which is the whole suite, the whole check's job. What changed
 * is everything since the point where this branch left origin/main, committed or not, as the checks
 * see the working tree. When that cannot be told (no origin/main, no common commit), or more test
 * files would run than a quick check takes, the changed piece's own tests run when they fit, and
 * otherwise only the ones that always run: the whole check runs the whole suite.
 */

/**
 * More test files than this and the quick check runs the changed piece's tests when they fit, or
 * only the ones that always run (a change that most of the suite imports).
 */
export const QUICK_TESTS_MAX = 25;
/**
 * The Tareas views' fast tests: a screen, its CSS or its menu selects them as one piece. The e2e
 * and a11y cases go with the pull request, not the quick check.
 */
const WEB_TAREAS_TESTS = [
  'test/task-board.test.ts',
  'test/task-table.test.ts',
  'test/web-task-panel.test.ts',
  'test/web-tasks-table.test.ts',
  'test/web-tasks.test.ts',
] as const;

/**
 * The design pieces' tests: they render the primitives but import the facade (`primitives.tsx`),
 * so a change in one piece file (`buttons.tsx`, `column.tsx`…) selects them even though none of
 * them imports it directly.
 */
const WEB_DESIGN_TESTS = [
  'test/web-canvas-bar.test.ts',
  'test/web-design-layout.test.ts',
  'test/web-floating.test.ts',
  'test/web-group-head.test.ts',
  'test/web-list-column.test.ts',
  'test/web-menu-rule.test.ts',
  'test/web-rail-groups.test.ts',
  'test/web-settings-skin.test.ts',
] as const;

/**
 * The language chunks: the tests that read the texts they hold (the rules over every text, the
 * routine templates' words). A chunk is not imported by them, so they are its net.
 */
const I18N_TESTS = [
  'test/i18n.test.ts',
  'test/i18n-skills-name.test.ts',
  'test/routine-templates.test.ts',
  'test/web-claude-code-hidden.test.ts',
] as const;

/**
 * A piece's own folder and the tests that are its net, even when no test imports the changed file
 * itself (a store reached only through its facade). The tests of Tareas run for any file of
 * `src/core/tasks/`, so a change in `store.ts` selects the model, the API and the page. The views
 * of Tareas are the same: a screen or its CSS selects its tests without following the shared
 * design and a11y helpers, which would bring most of the suite. The design pieces are reached
 * through their facade, so all of them select the same net.
 */
const PIECE_TESTS: readonly { prefix: string; tests: readonly string[] }[] = [
  { prefix: 'src/core/tasks/', tests: ['test/tasks.test.ts', 'test/tasks-slices.test.ts', 'test/tasks-worktree.test.ts', 'test/tasks-opencode.test.ts', 'test/api-tasks.test.ts', 'test/web-tasks.test.ts'] },
  { prefix: 'web/src/screens/Task', tests: WEB_TAREAS_TESTS },
  { prefix: 'web/src/screens/task', tests: WEB_TAREAS_TESTS },
  { prefix: 'web/src/components/Task', tests: WEB_TAREAS_TESTS },
  { prefix: 'web/src/design/', tests: WEB_DESIGN_TESTS },
  { prefix: 'src/shared/i18n/messages/', tests: I18N_TESTS },
];
/**
 * The tests the quick check runs whatever changed: they watch the whole tree (the size of every
 * file, the assistants' boundary, the design brake on every stylesheet, the guides' references), so
 * a change anywhere can break them, and no import leads to them (a stylesheet or a document imports
 * nothing a test follows).
 */
export const ALWAYS_TESTS = [
  'test/architecture.test.ts', 'test/boundaries.test.ts', 'test/check-design.test.ts', 'test/doc-references.test.ts',
] as const;
/** What a test file is: what `npm test` runs (scripts/test.ts, `test/**\/*.test.ts`). */
export const isTestFile = (path: string) => path.startsWith('test/') && path.endsWith('.test.ts');
/** The files followed: code of the repository and the JSON it imports, never node_modules. */
const CODE = /\.(?:ts|mts|cts|js|mjs|cjs|json)$/;
const ROOTS = ['src', 'scripts', 'test'];
const IMPORT = /(?:^|[\s;}])(?:import|export)\s[^'"`;]*?from\s*['"]([^'"]+)['"]|(?:^|[\s;}])import\s*['"]([^'"]+)['"]|\bimport\(\s*['"]([^'"]+)['"]\s*\)/g;

const git = (root: string, env: NodeJS.ProcessEnv, args: string[]) =>
  execFileSync('git', args, { cwd: root, env, encoding: 'utf8', maxBuffer: 1 << 28, stdio: ['ignore', 'pipe', 'ignore'] });

/**
 * What changed since this branch left origin/main, committed, staged, unstaged or new (paths from
 * the top, with «/»), or why it cannot be told.
 */
export function changedFiles(root: string, env: NodeJS.ProcessEnv): { files: string[] } | { why: string } {
  let base: string;
  try { base = git(root, env, ['merge-base', 'HEAD', 'refs/remotes/origin/main']).trim(); } catch {
    return { why: 'there is no origin/main to compare with, or no commit in common with it' };
  }
  try {
    const diff = git(root, env, ['--no-optional-locks', 'diff', '--name-only', '--no-renames', '-z', base]);
    const added = git(root, env, ['--no-optional-locks', 'ls-files', '--others', '--exclude-standard', '-z']);
    return { files: [...new Set([...diff.split('\0'), ...added.split('\0')].filter(Boolean))].sort() };
  } catch (e) {
    return { why: `git could not say what changed (${e instanceof Error ? e.message.split('\n')[0] : String(e)})` };
  }
}

/** The relative files a source imports, as paths from the top; what it cannot resolve, left out. */
export function importsOf(path: string, text: string, exists: (p: string) => boolean): string[] {
  const out = new Set<string>();
  for (const m of text.matchAll(IMPORT)) {
    const spec = m[1] ?? m[2] ?? m[3];
    if (!spec || !spec.startsWith('.')) continue;
    const target = normalize(join(dirname(path), spec)).split(sep).join('/');
    if (target.startsWith('..')) continue;
    if (exists(target)) out.add(target);
  }
  return [...out];
}

/** Every code file under src, scripts and test, from the top. */
function codeFiles(root: string): string[] {
  const out: string[] = [];
  const walk = (dir: string) => {
    let entries;
    try { entries = readdirSync(join(root, dir), { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      if (e.name === 'node_modules' || e.name.startsWith('.')) continue;
      const p = `${dir}/${e.name}`;
      if (e.isDirectory()) walk(p);
      else if (CODE.test(e.name)) out.push(p);
    }
  };
  for (const r of ROOTS) walk(r);
  return out;
}

/**
 * Tests that read a part of the tree from the disk instead of importing it: a rule over every file
 * of the page (the focus trap, the texts, the navigation doors) or of the code (no user paths). No
 * import leads to them, so a change under the prefix runs them; each takes a second or less.
 */
const TREE_WATCHERS: readonly { prefix: string; tests: readonly string[] }[] = [
  { prefix: 'web/src/', tests: ['test/focus-trap.test.ts', 'test/file-tabs.test.ts', 'test/navigation-doors.test.ts', 'test/i18n.test.ts', 'test/no-user-paths.test.ts', 'test/web-design-layout.test.ts'] },
  { prefix: 'src/', tests: ['test/i18n.test.ts', 'test/no-user-paths.test.ts', 'test/conversation-reader.test.ts'] },
  { prefix: 'scripts/', tests: ['test/i18n.test.ts', 'test/no-user-paths.test.ts'] },
];

/**
 * A script or a hook that tests run as a child process (`scripts/check.ts`, `.githooks/pre-push`)
 * is reached by no import: the tests that name its file in quotes (`'check.ts'`, `'pre-push'`) run
 * when it changes, or when a file it imports itself changes (`quick-tests.ts`, which `check.ts`
 * runs).
 */
const RUN_AS_PROCESS = ['scripts/', '.githooks/'];
const namedBy = (changed: string, text: string): boolean => {
  const name = changed.slice(changed.lastIndexOf('/') + 1);
  return text.includes(`'${name}'`) || text.includes(`"${name}"`);
};

/** The tests a change selects as part of a piece, before following the files it imports. */
export function pieceTests(changed: readonly string[], known: ReadonlySet<string>): string[] {
  const tests = new Set<string>();
  for (const c of changed) for (const p of PIECE_TESTS) if (c.startsWith(p.prefix)) {
    for (const t of p.tests) if (known.has(t)) tests.add(t);
  }
  return [...tests].sort();
}

export interface Selection {
  /** The test files to run, sorted. */
  tests: string[];
  /** Changed files under src, scripts or test that no test imports and no piece covers. */
  unreached: string[];
}

/**
 * The tests that changed or reach a changed file through their imports. `read` gives a file's text
 * (null when it is not there), `all` every code file to follow.
 */
export function selectTests(changed: readonly string[], all: readonly string[], read: (p: string) => string | null): Selection {
  const known = new Set(all);
  const exists = (p: string) => known.has(p) || read(p) !== null;
  // Which tests import each file themselves.
  const importers = new Map<string, string[]>();
  for (const t of all.filter(isTestFile)) for (const d of importsOf(t, read(t) ?? '', exists)) importers.set(d, [...(importers.get(d) ?? []), t]);
  // Which scripts run as a process import each file themselves.
  const runners = new Map<string, string[]>();
  for (const r of all.filter((f) => !isTestFile(f) && RUN_AS_PROCESS.some((p) => f.startsWith(p)))) {
    for (const d of importsOf(r, read(r) ?? '', exists)) runners.set(d, [...(runners.get(d) ?? []), r]);
  }
  const tests = new Set<string>(pieceTests(changed, known));
  const unreached: string[] = [];
  for (const c of changed) {
    if (isTestFile(c)) { if (known.has(c)) tests.add(c); continue; }
    for (const w of TREE_WATCHERS) if (c.startsWith(w.prefix)) for (const t of w.tests) if (known.has(t)) tests.add(t);
    const run = [c, ...(runners.get(c) ?? [])].filter((f) => RUN_AS_PROCESS.some((r) => f.startsWith(r)));
    const named = run.length ? all.filter((t) => isTestFile(t) && run.some((f) => namedBy(f, read(t) ?? ''))) : [];
    const by = [...(importers.get(c) ?? []), ...named];
    for (const t of by) tests.add(t);
    if (!by.length && !pieceTests([c], known).length && ROOTS.some((r) => c.startsWith(`${r}/`))) unreached.push(c);
  }
  return { tests: [...tests].sort(), unreached };
}

export interface QuickSelection {
  /** The test files to run: those that always run and those of what changed, sorted. */
  tests: string[];
  /** Changed files under src, scripts or test that no test imports and no piece covers. */
  unreached: string[];
  /** How many files changed; 0 when that cannot be told. */
  changed: number;
  /** Why the tests of what changed could not be told, when they could not. */
  why?: string;
}

/**
 * The quick check's tests for this checkout: the ones that always run, plus those that changed or
 * import a changed file. When what changed cannot be told, only the ones that always run. When the
 * full selection is too large, the changed piece's own tests run if they fit; otherwise only the
 * ones that always run.
 */
export function quickTests(root: string, env: NodeJS.ProcessEnv, max = QUICK_TESTS_MAX): QuickSelection {
  const always = [...ALWAYS_TESTS];
  const c = changedFiles(root, env);
  if ('why' in c) return { tests: always, unreached: [], changed: 0, why: c.why };
  const read = (p: string) => { try { return readFileSync(join(root, p), 'utf8'); } catch { return null; } };
  const all = codeFiles(root);
  const sel = selectTests(c.files, all, read);
  const ofChange = sel.tests.filter((t) => existsSync(join(root, t)));
  const tests = [...new Set([...always, ...ofChange])].sort();
  if (tests.length > max) {
    const pieces = pieceTests(c.files, new Set(all)).filter((t) => existsSync(join(root, t)));
    const fallback = [...new Set([...always, ...pieces])].sort();
    if (pieces.length && fallback.length <= max) return { tests: fallback, unreached: sel.unreached, changed: c.files.length, why: `${tests.length} test files would run, more than the ${max} of a quick check; the changed piece's tests go instead` };
    return { tests: always, unreached: sel.unreached, changed: c.files.length, why: `${tests.length} test files would run, more than the ${max} of a quick check` };
  }
  return { tests, unreached: sel.unreached, changed: c.files.length };
}

/** For messages: a short list. */
export const few = (list: readonly string[], n = 5) => `${list.slice(0, n).join(', ')}${list.length > n ? ` and ${list.length - n} more` : ''}`;
