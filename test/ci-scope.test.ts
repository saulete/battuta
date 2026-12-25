import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { docsOnly, systemFiles } from '../scripts/ci-scope.ts';

/** What a pull request needs from the CI (scripts/ci-scope.ts, .github/workflows/ci.yml). */

test('the files of a change that depend on the system, and none for the rest', () => {
  const texts: Record<string, string> = {
    'src/core/plain.ts': 'export const x = 1;\n',
    'src/core/branches.ts': "if (process.platform === 'win32') {}\n",
    'src/core/eol.ts': "import os from 'node:os';\nconst nl = os.EOL;\n",
    'src/core/sep.ts': "import path from 'node:path';\npath.win32.join('a');\n",
    'src/core/named.ts': "import { platform } from 'node:os';\nplatform();\n",
    'docs/guide.md': 'process.platform in a document is no code\n',
  };
  const read = (p: string) => texts[p] ?? null;
  assert.deepEqual(systemFiles(['src/core/plain.ts', 'docs/guide.md', 'src/web/style.css', 'test/a.test.ts', 'src/shared/i18n/messages/es/sessions.json'], read), []);
  for (const f of ['src/core/branches.ts', 'src/core/eol.ts', 'src/core/sep.ts', 'src/core/named.ts']) assert.deepEqual(systemFiles([f], read), [f], f);
  for (const f of ['src/system/autostart.ts', 'src/launcher.ts', 'src/container-setup.ts', 'scripts/check.ts', '.githooks/pre-push', '.github/workflows/ci.yml', 'package.json', 'package-lock.json', '.node-version']) {
    assert.deepEqual(systemFiles([f], read), [f], f);
  }
  assert.deepEqual(systemFiles(['src/systemic.ts', 'package.json.bak'], read), [], 'only those paths, not names that start the same');
  assert.deepEqual(systemFiles(['src/system/gone.ts'], read), ['src/system/gone.ts'], 'a removed file of the system counts too');
});

test('documentation only (docs/ and Markdown) needs no code check; anything else does', () => {
  assert.equal(docsOnly(['docs/guide.md', 'README.md', 'CONTRIBUTING.md', 'docs/images/a.png']), true);
  assert.equal(docsOnly(['docs/guide.md', 'src/core/a.ts']), false);
  assert.equal(docsOnly(['src/shared/i18n/messages/es/sessions.json']), false);
  assert.equal(docsOnly(['.github/workflows/ci.yml']), false);
});

test('the workflow: «quick» on every pull request is the check before a push, passed by documentation only; nothing on a merge to main; the whole suite and the matrix nightly or by the full-ci label', async () => {
  // A Windows checkout may bring it with CRLF.
  const yml = (await readFile(resolve(import.meta.dirname, '..', '.github', 'workflows', 'ci.yml'), 'utf8')).replace(/\r\n/g, '\n');
  // «quick», the check main requires, always reports: green with its check green, or for documentation only.
  assert.match(yml, /\n  quick:\n    needs: \[scope, check\]\n    if: always\(\) && github\.event_name == 'pull_request'\n/);
  // A merge to main runs nothing more: the pull request's «quick» checked it, and the nightly matrix runs on main.
  assert.doesNotMatch(yml.slice(0, yml.indexOf('\njobs:')), /\n  push:/);
  assert.match(yml, /cron: '0 3 \* \* \*'/);
  assert.match(yml, /if \[ "\$CODE" != true \]; then echo "Documentation only: no code check\."; exit 0; fi/);
  assert.match(yml, /\[ "\$CHECK" = success \] \|\|/);
  // What a pull request waits for is what the pre-push hook runs, with main at hand to tell what changed.
  const check = yml.slice(yml.indexOf('\n  check:'), yml.indexOf('\n  # The whole suite'));
  assert.match(check, /fetch-depth: 0\n/);
  assert.match(check, /run: npm run check -- --pre-push\n/);
  // The whole suite never on a pull request by itself.
  const suite = yml.slice(yml.indexOf('\n  tests:'), yml.indexOf('\n  inventory:'));
  assert.match(suite, /github\.event_name == 'schedule'/);
  assert.match(suite, /needs\.scope\.outputs\.full == 'true'/);
  // The suite in parts, every one run (1 to n, and each says it is of n); nothing left out.
  const parts = /shard: \[([\d, ]+)\]/.exec(yml)?.[1]?.split(',').map(Number) ?? [];
  assert.ok(parts.length > 1, 'the suite in parts');
  assert.deepEqual(parts, parts.map((_, i) => i + 1));
  assert.match(yml, new RegExp(`BATTUTA_TEST_SHARD: \\$\\{\\{ matrix\\.shard \\}\\}/${parts.length}\\n`));
  // Each part keeps its record, and the inventory job checks them together (scripts/test-baselines.ts).
  assert.match(yml, /BATTUTA_TEST_RECORD: test-record-\$\{\{ matrix\.shard \}\}\.jsonl/);
  assert.match(yml, /\n  inventory:\n    needs: \[tests\]\n/);
  assert.match(yml, /run: node scripts\/test-baselines\.ts check records\/\*\.jsonl/);
  // The test database's data in memory.
  assert.match(yml, /--tmpfs \/var\/lib\/postgresql\/data/);
  assert.equal((yml.match(/cache: npm/g) ?? []).length, 3, 'npm\'s cache in check, tests and the matrix');
  // Pull requests are never filtered by path: the required check must always report.
  assert.doesNotMatch(yml.slice(yml.indexOf('  pull_request:'), yml.indexOf('  schedule:')), /paths/);
  assert.match(yml, /types: \[opened, synchronize, reopened, labeled\]/);
  assert.match(yml, /run: node scripts\/ci-scope\.ts/);
  // The matrix on a pull request only by its label: by itself it took the runners every quick check needs.
  assert.match(yml, /full: \$\{\{ contains\(github\.event\.pull_request\.labels\.\*\.name, 'full-ci'\) \}\}/);
  assert.match(yml, /needs\.scope\.outputs\.full == 'true'/);
  assert.match(yml, /github\.event_name == 'schedule' \|\| github\.event_name == 'workflow_dispatch'/);
  assert.match(yml, /!cancelled\(\)/, 'a cancelled run does not start the matrix');
  // On a pull request the matrix waits for «quick»: its long jobs do not take the runners the quick parts need.
  const full = yml.slice(yml.indexOf('\n  full:'));
  assert.match(full, /needs: \[scope, quick\]/);
  assert.match(full, /needs\.quick\.result == 'success'/);
  // The matrix in six parts too, Node 26 on Linux only, and red when any system fails: no job of it is let off.
  assert.match(full, /part: \$\{\{ fromJSON\(github\.event\.inputs\.files && '\[1\]' \|\| '\[1,2,3,4,5,6\]'\) \}\}/);
  assert.match(full, /BATTUTA_TEST_SHARD: \$\{\{ !github\.event\.inputs\.files && format\('\{0\}\/6', matrix\.part\) \|\| '' \}\}/);
  assert.match(full, /exclude:\n {10}- os: macos-latest\n {12}node: 26\n {10}- os: windows-latest\n {12}node: 26\n/);
  assert.doesNotMatch(yml, /continue-on-error/);
});

test('the workflow runs what it names by its commit or digest: each action at a SHA with its tag beside it, the service image by digest', async () => {
  const yml = (await readFile(resolve(import.meta.dirname, '..', '.github', 'workflows', 'ci.yml'), 'utf8')).replace(/\r\n/g, '\n');
  const uses = [...yml.matchAll(/^\s*(?:- )?uses: (.+)$/gm)].map((m) => m[1]!);
  assert.ok(uses.length >= 6);
  // A moved tag cannot change what runs; Dependabot (github-actions) bumps the SHA and its comment.
  for (const u of uses) assert.match(u, /^[\w.-]+\/[\w.-]+@[0-9a-f]{40} # v\d+(\.\d+){0,2}$/, u);
  const images = [...yml.matchAll(/^\s*image: (.+)$/gm)].map((m) => m[1]!);
  assert.ok(images.length >= 1);
  for (const i of images) assert.match(i, /^[\w./-]+:[\w.-]+@sha256:[0-9a-f]{64}$/, i);
});
