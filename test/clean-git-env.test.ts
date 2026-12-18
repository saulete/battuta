import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { LOCAL_GIT_ENV } from '../scripts/git-local-env.ts';
import { testArgs } from '../scripts/test.ts';

/**
 * The test run never inherits the repository a git hook hands down (test/clean-git-env.ts, with the
 * list in scripts/git-local-env.ts that scripts/check.ts uses too).
 */
const ROOT = resolve(import.meta.dirname, '..');

test('git’s repository variables never reach the tests, so their throwaway repositories stay theirs', () => {
  const probe = "console.log(JSON.stringify([process.env.GIT_DIR ?? null, process.env.GIT_INDEX_FILE ?? null, process.env.GIT_CONFIG_KEY_0 ?? null]))";
  // A module specifier is a URL: a bare `D:\…` is not one the ESM loader takes on Windows.
  const r = spawnSync(process.execPath, ['--import', pathToFileURL(resolve(ROOT, 'test', 'clean-git-env.ts')).href, '-e', probe], {
    env: { ...process.env, GIT_DIR: '/somewhere/.git', GIT_INDEX_FILE: '/somewhere/.git/index', GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'core.bare', GIT_CONFIG_VALUE_0: 'true' },
    encoding: 'utf8',
  });
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(JSON.parse(r.stdout), [null, null, null]);
});

test('the list matches what git itself calls its local variables', (t) => {
  let listed: string[];
  try { listed = execFileSync('git', ['rev-parse', '--local-env-vars'], { encoding: 'utf8' }).split('\n').filter(Boolean); } catch { t.skip('no git'); return; }
  for (const name of listed) assert.ok(LOCAL_GIT_ENV.includes(name), `${name} is cleared`);
});

test('the test script loads it before every test file', () => {
  const pkg = JSON.parse(execFileSync(process.execPath, ['-e', "process.stdout.write(require('fs').readFileSync(process.argv[1], 'utf8'))", resolve(ROOT, 'package.json')], { encoding: 'utf8' })) as { scripts: Record<string, string> };
  // npm test is scripts/test.ts, which hands the runner the import whatever it is given.
  assert.equal(pkg.scripts.test, 'node scripts/test.ts');
  for (const extra of [[], ['--test-name-pattern=x']]) assert.match(testArgs(extra, null).join(' '), /--import \.\/test\/clean-git-env\.ts/);
});
