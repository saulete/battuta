import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { sep } from 'node:path';
import { codeOf } from './assistant-boundary.ts';
import { listFiles } from './scan.ts';

/**
 * Test hygiene: the two failures that do not show up as a red test. A `test.only` hides every
 * other test of its file, and an assertion that is always true never fails. Both are cheap to
 * catch here; neither replaces a test that really exercises the behaviour.
 */

/** The assertions that cannot fail, in the shapes the code has used. */
export function alwaysTrue(text: string): string[] {
  const found: string[] = [];
  for (const m of text.matchAll(/assert\.ok\(\s*true\s*\)/g)) found.push(m[0]);
  // The two sides are the same simple expression, so no value can make it fail.
  for (const m of text.matchAll(/assert\.(?:equal|strictEqual|deepEqual|deepStrictEqual)\(\s*([A-Za-z_$][\w$.]*)\s*,\s*\1\s*[,)]/g)) found.push(m[0]);
  // `x || true` as the whole assertion: the shape the code had once.
  for (const m of text.matchAll(/assert\.ok\([^\n]*\|\|\s*true\s*\)\s*;/g)) found.push(m[0]);
  return found;
}

/** The files that run tests, without this one: its examples are strings, not assertions. */
const testFiles = async () => (await listFiles('test'))
  .filter((f) => f.endsWith('.test.ts') && !f.endsWith(`${sep}test-hygiene.test.ts`));

test('the scan catches an assertion that cannot fail, and not a real one', () => {
  assert.deepEqual(alwaysTrue('assert.ok(true);'), ['assert.ok(true)']);
  assert.deepEqual(alwaysTrue('assert.equal(a, a);'), ['assert.equal(a, a)']);
  assert.deepEqual(alwaysTrue('assert.deepEqual(a.b, a.b);'), ['assert.deepEqual(a.b, a.b)']);
  assert.deepEqual(alwaysTrue('assert.ok((await stat(p).catch(() => null)) === null || true);'), ['assert.ok((await stat(p).catch(() => null)) === null || true);']);
  assert.deepEqual(alwaysTrue('assert.ok(value); assert.equal(a, b); assert.ok(a || b);'), []);
  assert.deepEqual(alwaysTrue('assert.ok(check(a || true));'), []);
});

test('no test.only: a forgotten one would hide the rest of the suite', async () => {
  const files = await testFiles();
  assert.ok(files.length > 700, `the scan saw ${files.length} test files: it has stopped seeing them`);
  const found: string[] = [];
  for (const f of files) {
    const code = codeOf(await readFile(f, 'utf8'));
    for (const m of code.matchAll(/^\s*(?:test|it|describe)\.only\s*\(/gm)) found.push(`${f.split(sep).join('/')}: ${m[0].trim()}`);
  }
  assert.deepEqual(found, []);
});

test('no assertion that cannot fail', async () => {
  const found: string[] = [];
  for (const f of await testFiles()) {
    const code = codeOf(await readFile(f, 'utf8'));
    for (const shape of alwaysTrue(code)) found.push(`${f.split(sep).join('/')}: ${shape}`);
  }
  assert.deepEqual(found, []);
});
