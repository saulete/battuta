import { test } from 'node:test';
import assert from 'node:assert/strict';
import { closeThenRelease } from '../src/system/shutdown.ts';

test('a close that fails still releases what the start took, and its error is the one that goes out', async () => {
  const calls: string[] = [];
  await assert.rejects(closeThenRelease(async () => { calls.push('close'); throw new Error('close failed'); }, async () => { calls.push('release'); }), /close failed/);
  assert.deepEqual(calls, ['close', 'release']);
});

test('a release that fails is not hidden: it goes out after a good close', async () => {
  await assert.rejects(closeThenRelease(async () => {}, async () => { throw new Error('release failed'); }), /release failed/);
});
