import { test } from 'node:test';
import assert from 'node:assert/strict';
import { deletableState, stoppedState } from '../src/core/adopt.ts';

const run = (readings: ({ alive: boolean; status: string } | undefined)[], mtimeAgo: number) => {
  let i = 0;
  return stoppedState({ read: async () => readings[Math.min(i++, readings.length - 1)], transcriptMtime: async () => 100_000 - mtimeAgo, sleep: async () => {}, now: () => 100_000 });
};

test('«parada» means idle twice and a quiet transcript; gone means no process at all', async () => {
  assert.equal(await run([undefined], 0), 'gone');
  assert.equal(await run([{ alive: false, status: 'idle' }], 0), 'gone');
  assert.equal(await run([{ alive: true, status: 'busy' }], 60_000), 'busy');
  assert.equal(await run([{ alive: true, status: 'waiting' }], 60_000), 'busy');
  assert.equal(await run([{ alive: true, status: 'idle' }, { alive: true, status: 'busy' }], 60_000), 'busy');
  assert.equal(await run([{ alive: true, status: 'idle' }, { alive: true, status: 'idle' }], 1000), 'busy', 'transcript still moving');
  assert.equal(await run([{ alive: true, status: 'idle' }, { alive: true, status: 'idle' }], 6000), 'stopped');
  assert.equal(await run([{ alive: true, status: 'idle' }, undefined], 6000), 'gone');
});

const del = (readings: ({ alive: boolean; status: string } | undefined)[], mtimeAgo: number, slept: number[] = []) => {
  let i = 0;
  return deletableState({ read: async () => readings[Math.min(i++, readings.length - 1)], transcriptMtime: async () => 100_000 - mtimeAgo, sleep: async (ms) => { slept.push(ms); }, now: () => 100_000 });
};

test('«Borrar…» on an outside session: no process in two readings 3 s apart and a quiet transcript', async () => {
  const slept: number[] = [];
  assert.equal(await del([undefined, undefined], 6000, slept), 'ok');
  assert.deepEqual(slept, [3000], 'the same gap as «Seguir en Battuta»');
  assert.equal(await del([{ alive: false, status: 'idle' }, undefined], 6000), 'ok', 'a dead pid is no process');
  assert.equal(await del([{ alive: true, status: 'idle' }], 60_000), 'live', 'an idle process still counts: never a live one');
  assert.equal(await del([{ alive: true, status: 'busy' }], 60_000), 'live');
  assert.equal(await del([undefined, { alive: true, status: 'idle' }], 60_000), 'live', 'a process that appears between the readings');
  assert.equal(await del([undefined, undefined], 1000), 'writing', 'transcript written a moment ago');
});
