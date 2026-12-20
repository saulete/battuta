import { test } from 'node:test';
import assert from 'node:assert/strict';
import { failedRunNotices, runFailureNotices } from '../src/core/routine-notices.ts';
import { Routines } from '../src/core/routines.ts';
import { tempDir } from './helpers.ts';
import type { RoutineView, RunView } from '../src/shared/api.ts';

/**
 * A run of a routine that the clock started and that failed, or was refused before it started
 * (`code-changed` among them), is told once (spec 6, «Rutinas»): by the same notice as a
 * permission's wait. Never a run started by hand, one that went well, one the person already saw,
 * nor one that ended before this Battuta started.
 */

const texts = { failed: 'Ha fallado', code: 'Espera tu permiso para su código' };
const run = (o: Partial<RunView>): RunView => ({ id: 'x', routineId: 'r1', at: 1000, status: 'failed', recovered: false, seen: false, byClock: true, ...o });
const routine = (runs: RunView[], name = 'Informe') => ({ id: 'r1', name, runs }) as unknown as RoutineView;

test('a failed run the clock started is told once, with the routine\'s name and what it waits for', () => {
  const told = new Set<string>();
  const view = { routines: [routine([run({ id: 'a', error: 'exit' }), run({ id: 'b', error: 'code-changed' }), run({ id: 'c', error: 'code-unapproved', sessionId: 's1' })])] };
  assert.deepEqual(failedRunNotices(view, told, 500, texts), [
    { sessionId: '', askId: 'routine-a', title: 'Informe', body: 'Ha fallado', routineId: 'r1', runId: 'a' },
    { sessionId: '', askId: 'routine-b', title: 'Informe', body: 'Espera tu permiso para su código', routineId: 'r1', runId: 'b' },
    { sessionId: 's1', askId: 'routine-c', title: 'Informe', body: 'Espera tu permiso para su código', routineId: 'r1', runId: 'c' },
  ]);
  assert.deepEqual(failedRunNotices(view, told, 500, texts), [], 'the next event of the routines, or a retry, tells nothing again');
});

test('never a run by hand, one that went well or still goes, one seen, skipped, or from before this start', () => {
  const view = { routines: [routine([
    run({ id: 'hand', byClock: undefined }),
    run({ id: 'ok', status: 'ok' }),
    run({ id: 'going', status: 'running' }),
    run({ id: 'asked', status: 'asked' }),
    run({ id: 'skipped', status: 'skipped' }),
    run({ id: 'seen', seen: true }),
    run({ id: 'old', at: 100 }),
  ])] };
  assert.deepEqual(failedRunNotices(view, new Set(), 500, texts), []);
});

test('the watcher tells each failure once, also after its routine left the list and came back («Eliminar», «Deshacer»)', () => {
  const sent: string[] = [];
  const watch = runFailureNotices({ since: 500, notice: (n) => sent.push(n.askId), texts: () => texts });
  watch({ routines: [routine([run({ id: 'a' })])] });
  watch({ routines: [routine([run({ id: 'a' }), run({ id: 'b' })])] });
  watch({ routines: [] });
  watch({ routines: [routine([run({ id: 'a' }), run({ id: 'b' })])] });
  assert.deepEqual(sent, ['routine-a', 'routine-b'], 'removed and brought back: nothing told again');
});

test('an AI run whose session\'s turn failed is not told again here; one that failed without a turn is', () => {
  const view = { routines: [routine([
    run({ id: 'turn', sessionId: 's1' }),
    run({ id: 'ended', sessionId: 's2', error: 'ended' }),
    run({ id: 'gone', sessionId: 's3', error: 'model-gone' }),
    run({ id: 'refused', error: 'assistant-off' }),
  ])] };
  assert.deepEqual(failedRunNotices(view, new Set(), 500, texts).map((n) => n.runId), ['ended', 'gone', 'refused']);
});

test('a run the clock starts is marked so; «Lanzar ahora» is not', async () => {
  const t = await tempDir();
  let now = new Date('2026-11-01T08:59:00').getTime();
  const r = new Routines({
    home: t.dir, now: () => now, publish: () => {}, send: async () => {},
    runAi: async () => 's',
    runScript: async () => ({ exitCode: 1, logPath: '/log', durationMs: 5 }),
  });
  await r.load();
  try {
    const made = await r.add({ name: 'informe', projectPath: '/a', kind: 'ai', prompt: 'resume', schedule: '0 9 * * *', missed: 'once', notify: 'problems' });
    now = new Date('2026-11-01T09:00:10').getTime();
    await r.tick(); await r.delivered();
    const byHand = await r.runNow(made.id, true);
    await r.flush();
    const runs = r.view().routines[0]!.runs;
    assert.equal(runs.length, 2);
    assert.equal(runs[0]!.byClock, true, 'started by the clock');
    assert.equal(runs.find((x) => x.id === byHand.id)!.byClock, undefined, 'started by hand');
  } finally { await r.flush(); await t.cleanup(); }
});
