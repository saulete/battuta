import { test } from 'node:test';
import assert from 'node:assert/strict';
import { until } from './until.ts';

/**
 * Waiting is the condition itself: `until` gives the first value the condition returns,
 * so a test never waits a fixed time and then asks again. The cap only turns a condition that never
 * comes into a failure with its own words.
 */
test('until returns the value of the condition and fails with its own words', async () => {
  let n = 0;
  assert.equal(await until(() => (++n === 3 ? 'ready' : null), 'ready'), 'ready');
  assert.equal(n, 3, 'it stops when the condition holds, not after a fixed number of turns');
  assert.equal(await until(async () => 'async', 'async'), 'async');
  await assert.rejects(until(() => false, 'never', 30), /timed out after 30 ms waiting for never/);
});
