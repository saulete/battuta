import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { noSignals } from './helpers.ts';

test('the SIGTERM tests skip on Windows, with the reason, and run where signals arrive', async () => {
  assert.equal(noSignals('win32'), 'Windows has no SIGTERM: the process ends at once, with no drain to wait for');
  assert.equal(noSignals('darwin'), false);
  assert.equal(noSignals('linux'), false);
  // Both tests that send SIGTERM to a started Battuta carry the skip, so none is left to fail there.
  const source = await readFile('test/cli.test.ts', 'utf8');
  assert.match(source, /test\('wait-free[^']*SIGTERM[^']*', \{ skip: noSignals\(\) \}/);
  assert.match(source, /test\('SIGTERM with BATTUTA_DRAIN_SECONDS waits[^']*', \{ skip: noSignals\(\) \}/);
});
