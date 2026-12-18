import { test } from 'node:test';
import assert from 'node:assert/strict';
import { describeWork, parseDuration, waitFree, type WaitFreeIo } from '../src/system/wait-free.ts';
import { makeT } from '../src/shared/i18n/t.ts';
import type { SelfUpdateWait } from '../src/shared/api.ts';

const w = (id: string, kind: SelfUpdateWait['kind'] = 'working', n = 1): SelfUpdateWait => ({ kind, id, name: id, n });

/** A fake running Battuta: one answer per look, in order (the last one repeats); time moves with sleep. */
function fake(looks: (SelfUpdateWait[] | null)[], holds: ({ ok: boolean; waitingFor: SelfUpdateWait[] } | null)[] = []) {
  let now = 0;
  let i = 0;
  const said: string[][] = [];
  const held: number[] = [];
  const io: WaitFreeIo = {
    look: async () => looks[Math.min(i++, looks.length - 1)]!,
    hold: async (ms) => { held.push(ms); return holds.shift() ?? { ok: true, waitingFor: [] }; },
    say: (list) => said.push(list.map((x) => x.id)),
    now: () => now,
    sleep: async (ms) => { now += ms; },
  };
  return { io, said, held, now: () => now };
}

test('durations: seconds by default, and ms, s, m, h', () => {
  assert.equal(parseDuration('90'), 90_000);
  assert.equal(parseDuration('90s'), 90_000);
  assert.equal(parseDuration('10m'), 600_000);
  assert.equal(parseDuration('2h'), 7_200_000);
  assert.equal(parseDuration('1.5h'), 5_400_000);
  assert.equal(parseDuration('250ms'), 250);
  assert.equal(parseDuration('0'), 0);
  for (const bad of ['', 'soon', '-5s', '5d', undefined]) assert.equal(parseDuration(bad), null, String(bad));
});

test('what it waits for, one line each, with the words of «Actualizar Battuta»', () => {
  assert.deepEqual(describeWork(makeT('es'), [w('Informe'), w('Cola', 'crons', 2), w('Copia diaria', 'routine')]), [
    '«Informe»: trabajando',
    '«Cola»: tareas programadas: 2',
    'Rutina «Copia diaria»: en marcha',
  ]);
});

test('free right away: it still waits until it has been free for the quiet time', async () => {
  const f = fake([[]]);
  assert.equal(await waitFree(f.io, { timeoutMs: 60_000, quietMs: 6_000, holdMs: 0, pollMs: 2_000 }), 'free');
  assert.equal(f.now(), 6_000);
  assert.deepEqual(f.said, [[]]);
});

test('waits while something works, says what changes, and a gap shorter than the quiet time does not count', async () => {
  const f = fake([[w('a')], [w('a'), w('r', 'routine')], [], [w('r', 'routine')], [], [], [], []]);
  assert.equal(await waitFree(f.io, { timeoutMs: 600_000, quietMs: 4_000, holdMs: 0, pollMs: 2_000 }), 'free');
  assert.deepEqual(f.said, [['a'], ['a', 'r'], [], ['r'], []]);
  // Free from the 5th look (t = 8 s), held for 4 s.
  assert.equal(f.now(), 12_000);
});

test('with a hold: asked once free; if something started meanwhile it goes back to waiting', async () => {
  const f = fake([[], [], [], []], [{ ok: false, waitingFor: [w('late')] }, { ok: true, waitingFor: [] }]);
  assert.equal(await waitFree(f.io, { timeoutMs: 60_000, quietMs: 0, holdMs: 1_200_000, pollMs: 2_000 }), 'free');
  assert.deepEqual(f.held, [1_200_000, 1_200_000]);
  assert.deepEqual(f.said, [[], ['late'], []]);
});

test('gives up after the timeout, and when Battuta stops answering three times in a row', async () => {
  const busy = fake([[w('a')]]);
  assert.equal(await waitFree(busy.io, { timeoutMs: 10_000, quietMs: 0, holdMs: 0, pollMs: 3_000 }), 'timeout');
  assert.equal(busy.now(), 10_000);
  const flaky = fake([null, null, [w('a')], null, null, null]);
  assert.equal(await waitFree(flaky.io, { timeoutMs: 60_000, quietMs: 0, holdMs: 0, pollMs: 1_000 }), 'gone');
  assert.deepEqual(flaky.said, [['a']]);
});
