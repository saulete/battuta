import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { checkEnv } from '../scripts/check-lib.ts';
import { ALWAYS_TESTS, QUICK_TESTS_MAX, changedFiles, importsOf, quickTests, selectTests } from '../scripts/quick-tests.ts';
import { tempDir } from './helpers.ts';

/** The pre-push hook's quick check picks its tests (scripts/quick-tests.ts): the ones that always run, what changed and the tests that import it. */

const env = checkEnv({ ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.invalid', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.invalid' });
const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });

test('the import lines read: import, export from, a bare import and import(); only relative files that are there', () => {
  const files = new Set(['src/a.ts', 'src/b.ts', 'src/c.ts', 'src/d.ts', 'src/shared/i18n/messages/es/sessions.json', 'scripts/e.ts']);
  const text = [
    "import { a } from '../src/a.ts';",
    "import type { B } from \"../src/b.ts\";",
    "export { c } from '../src/c.ts';",
    "import '../src/d.ts';",
    "const es = await import('../src/shared/i18n/messages/es/sessions.json', { with: { type: 'json' } });",
    "const e = await import('../scripts/e.ts');",
    "import { test } from 'node:test';",
    "import x from '../src/missing.ts';",
    "import y from '../../outside.ts';",
    "// a word like important('x') is not an import",
  ].join('\n');
  assert.deepEqual(importsOf('test/x.test.ts', text, (p) => files.has(p)).sort(), ['scripts/e.ts', 'src/a.ts', 'src/b.ts', 'src/c.ts', 'src/d.ts']);
  assert.deepEqual(importsOf('test/x.test.ts', "import {\n  a,\n  b,\n} from '../src/a.ts';\n", (p) => files.has(p)), ['src/a.ts'], 'an import over several lines');
});

test('the tests chosen: the changed ones and those that import a changed file themselves; a file no test imports is said', () => {
  const texts: Record<string, string> = {
    'src/a.ts': "import { b } from './b.ts';\n",
    'src/b.ts': '',
    'src/lonely.ts': '',
    'test/helpers.ts': "import '../src/b.ts';\n",
    'test/a.test.ts': "import { a } from '../src/a.ts';\n",
    'test/b.test.ts': "import { b } from '../src/b.ts';\nimport { h } from './helpers.ts';\n",
    'test/other.test.ts': "import { h } from './helpers.ts';\n",
  };
  const all = Object.keys(texts);
  const read = (p: string) => texts[p] ?? null;
  assert.deepEqual(selectTests(['src/a.ts'], all, read), { tests: ['test/a.test.ts'], unreached: [] });
  // Only the direct importers: test/other.test.ts reaches b through the helpers, and is left to the CI.
  assert.deepEqual(selectTests(['src/b.ts'], all, read), { tests: ['test/b.test.ts'], unreached: [] });
  assert.deepEqual(selectTests(['test/other.test.ts', 'docs/guide.md'], all, read), { tests: ['test/other.test.ts'], unreached: [] }, 'a changed test runs; a document needs none');
  assert.deepEqual(selectTests(['src/lonely.ts', 'src/web/style.css'], all, read), { tests: [], unreached: ['src/lonely.ts', 'src/web/style.css'] });
  assert.deepEqual(selectTests(['test/gone.test.ts'], all, read).tests, [], 'a test file removed is not run');
  assert.deepEqual(selectTests(['test/helpers.ts'], all, read).tests, ['test/b.test.ts', 'test/other.test.ts']);
});

test('a test that reads the tree from the disk, or runs a script as a process, is chosen without an import', () => {
  const texts: Record<string, string> = {
    'scripts/check.ts': "import { quickTests } from './quick-tests.ts';\n",
    'scripts/quick-tests.ts': '',
    'scripts/check-secrets.ts': '',
    'scripts/lonely.ts': '',
    'test/check-script.test.ts': "const CHECK = resolve(import.meta.dirname, '..', 'scripts', 'check.ts');\n",
    'test/checkers.test.ts': "const HOOK = resolve(import.meta.dirname, '..', '.githooks', 'pre-commit');\ncopyFile(join(SCRIPTS, 'check-secrets.ts'));\n",
    'test/focus-trap.test.ts': "const root = join(import.meta.dirname, '..', 'web', 'src');\n",
    'test/no-user-paths.test.ts': "const SHIPPED = ['src', 'web/src', 'scripts'];\n",
  };
  const all = Object.keys(texts);
  const read = (f: string) => texts[f] ?? null;
  assert.deepEqual(selectTests(['web/src/screens/TaskTable.tsx'], all, read).tests, ['test/focus-trap.test.ts', 'test/no-user-paths.test.ts'], 'a page file runs the tests that scan the page');
  assert.deepEqual(selectTests(['scripts/check.ts'], all, read), { tests: ['test/check-script.test.ts', 'test/no-user-paths.test.ts'], unreached: [] }, 'the test that runs the script names it, and the script is reached');
  assert.deepEqual(selectTests(['scripts/quick-tests.ts'], all, read).tests, ['test/check-script.test.ts', 'test/no-user-paths.test.ts'], 'a file the script imports runs the test that runs the script');
  assert.deepEqual(selectTests(['.githooks/pre-commit'], all, read).tests, ['test/checkers.test.ts']);
  assert.deepEqual(selectTests(['scripts/check-secrets.ts'], all, read).tests, ['test/checkers.test.ts', 'test/no-user-paths.test.ts']);
  assert.deepEqual(selectTests(['scripts/lonely.ts'], all, read), { tests: ['test/no-user-paths.test.ts'], unreached: ['scripts/lonely.ts'] }, 'a rule over the tree does not count as reaching a file');
  assert.deepEqual(selectTests(['src/core/x.ts'], ['src/core/x.ts'], read), { tests: [], unreached: ['src/core/x.ts'] }, 'a watcher that is not in the tree is not chosen');
});

test('the Tareas views choose their own tests as a piece', () => {
  const texts: Record<string, string> = {
    'web/src/screens/TaskCard.tsx': '',
    'web/src/components/TaskMarkdown.tsx': '',
    'test/web-tasks.test.ts': '',
    'test/web-tasks-table.test.ts': '',
    'test/web-task-panel.test.ts': '',
    'test/task-table.test.ts': '',
    'test/task-board.test.ts': '',
    'test/e2e-tasks-board.test.ts': '',
    'test/e2e-tasks-loop.test.ts': '',
    'test/e2e-tasks-table.test.ts': '',
    'test/design.test.ts': "import '../web/src/design/primitives.tsx';\n",
  };
  const all = Object.keys(texts);
  const read = (p: string) => texts[p] ?? null;
  assert.deepEqual(selectTests(['web/src/screens/TaskCard.tsx'], all, read).tests, [
    'test/task-board.test.ts',
    'test/task-table.test.ts',
    'test/web-task-panel.test.ts',
    'test/web-tasks-table.test.ts',
    'test/web-tasks.test.ts',
  ]);
});

test('the design pieces choose their own tests as a piece, though they import the facade', () => {
  const texts: Record<string, string> = {
    'web/src/design/buttons.tsx': '',
    'web/src/design/column.tsx': '',
    'test/web-canvas-bar.test.ts': '',
    'test/web-design-layout.test.ts': '',
    'test/web-floating.test.ts': '',
    'test/web-group-head.test.ts': '',
    'test/web-list-column.test.ts': '',
    'test/web-menu-rule.test.ts': '',
    'test/web-rail-groups.test.ts': '',
    'test/web-settings-skin.test.ts': '',
    'test/other.test.ts': '',
  };
  const all = Object.keys(texts);
  const read = (p: string) => texts[p] ?? null;
  const pieces = [
    'test/web-canvas-bar.test.ts',
    'test/web-design-layout.test.ts',
    'test/web-floating.test.ts',
    'test/web-group-head.test.ts',
    'test/web-list-column.test.ts',
    'test/web-menu-rule.test.ts',
    'test/web-rail-groups.test.ts',
    'test/web-settings-skin.test.ts',
  ];
  assert.deepEqual(selectTests(['web/src/design/buttons.tsx'], all, read).tests, pieces);
  assert.deepEqual(selectTests(['web/src/design/column.tsx'], all, read).tests, pieces, 'one piece file selects the same net');
});

test('a language chunk chooses the text tests as a piece, and counts as reached', () => {
  const texts: Record<string, string> = {
    'src/shared/i18n/messages/es/tasks.json': '',
    'test/i18n.test.ts': '',
    'test/i18n-skills-name.test.ts': '',
    'test/routine-templates.test.ts': '',
    'test/web-claude-code-hidden.test.ts': '',
    'test/other.test.ts': '',
  };
  const all = Object.keys(texts);
  const read = (p: string) => texts[p] ?? null;
  assert.deepEqual(selectTests(['src/shared/i18n/messages/es/tasks.json'], all, read), {
    tests: ['test/i18n-skills-name.test.ts', 'test/i18n.test.ts', 'test/routine-templates.test.ts', 'test/web-claude-code-hidden.test.ts'],
    unreached: [],
  });
});

async function repo(dir: string) {
  const root = join(dir, 'repo');
  await mkdir(join(root, 'src'), { recursive: true });
  await mkdir(join(root, 'test'), { recursive: true });
  git(root, 'init', '-q', '-b', 'main');
  await writeFile(join(root, 'src', 'a.ts'), 'export const a = 1;\n');
  await writeFile(join(root, 'src', 'b.ts'), 'export const b = 1;\n');
  await writeFile(join(root, 'test', 'a.test.ts'), "import { a } from '../src/a.ts';\n");
  await writeFile(join(root, 'test', 'b.test.ts'), "import { b } from '../src/b.ts';\n");
  git(root, 'add', '-A');
  git(root, 'commit', '-q', '-m', 'one');
  return root;
}

test('what changed: since the branch left origin/main, committed, staged, unstaged and new; nothing told without origin/main', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const root = await repo(dir);
    assert.match((changedFiles(root, env) as { why: string }).why, /no origin\/main/);
    const untold = quickTests(root, env);
    assert.deepEqual(untold.tests, [...ALWAYS_TESTS], 'the tests that always run, though what changed cannot be told');
    assert.match(untold.why!, /no origin\/main/);
    assert.deepEqual({ unreached: untold.unreached, changed: untold.changed }, { unreached: [], changed: 0 });
    git(root, 'update-ref', 'refs/remotes/origin/main', 'HEAD');
    assert.deepEqual(changedFiles(root, env), { files: [] });
    assert.deepEqual(quickTests(root, env), { tests: [...ALWAYS_TESTS], unreached: [], changed: 0 }, 'nothing changed: only the tests that always run');
    git(root, 'checkout', '-q', '-b', 'feature');
    await writeFile(join(root, 'src', 'a.ts'), 'export const a = 2;\n');
    git(root, 'commit', '-q', '-am', 'two');
    // main moved on meanwhile: what it got is not this branch's change.
    git(root, 'checkout', '-q', 'main');
    await writeFile(join(root, 'README.md'), 'x\n');
    git(root, 'add', '-A');
    git(root, 'commit', '-q', '-m', 'on main');
    git(root, 'update-ref', 'refs/remotes/origin/main', 'HEAD');
    git(root, 'checkout', '-q', 'feature');
    await writeFile(join(root, 'src', 'b.ts'), 'export const b = 2;\n');
    await writeFile(join(root, 'src', 'new.ts'), 'export const n = 1;\n');
    assert.deepEqual(changedFiles(root, env), { files: ['src/a.ts', 'src/b.ts', 'src/new.ts'] });
    const chosen = ['test/a.test.ts', 'test/architecture.test.ts', 'test/b.test.ts', 'test/boundaries.test.ts', 'test/check-design.test.ts', 'test/doc-references.test.ts'];
    assert.deepEqual(quickTests(root, env), { tests: chosen, unreached: ['src/new.ts'], changed: 3 });
    // One that always runs and that also imports what changed goes once.
    await writeFile(join(root, 'test', 'architecture.test.ts'), "import { a } from '../src/a.ts';\n");
    assert.deepEqual(quickTests(root, env).tests, chosen);
    // More test files than a quick check takes: only the ones that always run, and why.
    const many = quickTests(root, env, 1);
    assert.match(many.why!, /6 test files would run, more than the 1 of a quick check/);
    assert.deepEqual(many.tests, [...ALWAYS_TESTS]);
    assert.ok(QUICK_TESTS_MAX >= 10);
  } finally { await cleanup(); }
});

test('a Tareas view over the quick check cap runs its piece tests instead of only the always ones', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const root = join(dir, 'repo');
    await mkdir(root, { recursive: true });
    git(root, 'init', '-q', '-b', 'main');
    await mkdir(join(root, 'web/src/screens'), { recursive: true });
    await mkdir(join(root, 'web/src/design'), { recursive: true });
    await mkdir(join(root, 'test'), { recursive: true });
    const tests = [
      'test/architecture.test.ts', 'test/boundaries.test.ts',
      'test/task-board.test.ts', 'test/task-table.test.ts', 'test/web-task-panel.test.ts',
      'test/web-tasks-table.test.ts', 'test/web-tasks.test.ts',
      'test/design.test.ts',
    ];
    for (const t of tests) await writeFile(join(root, t), '');
    await writeFile(join(root, 'test/design.test.ts'), "import '../web/src/design/primitives.tsx';\n");
    await writeFile(join(root, 'web/src/screens/TaskCard.tsx'), 'export const x = 1;\n');
    await writeFile(join(root, 'web/src/design/primitives.tsx'), 'export const y = 1;\n');
    git(root, 'add', '-A');
    git(root, 'commit', '-q', '-m', 'one');
    git(root, 'update-ref', 'refs/remotes/origin/main', 'HEAD');
    git(root, 'checkout', '-q', '-b', 'feature');
    await writeFile(join(root, 'web/src/screens/TaskCard.tsx'), 'export const x = 2;\n');
    await writeFile(join(root, 'web/src/design/primitives.tsx'), 'export const y = 2;\n');

    // The cap fits the five Tareas tests and the ones that always run, not the broad design test.
    const cap = 5 + ALWAYS_TESTS.length;
    const q = quickTests(root, env, cap);
    assert.equal(q.tests.length, cap, q.why ?? '');
    assert.ok(q.tests.includes('test/web-tasks.test.ts'), q.why ?? '');
    assert.ok(!q.tests.includes('test/design.test.ts'), 'the broad design test gives way to the piece net');
    assert.match(q.why!, new RegExp(`${cap + 1} test files would run, more than the ${cap} of a quick check; the changed piece's tests go instead`));
  } finally { await cleanup(); }
});
