import { test } from 'node:test';
import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { Routines } from '../src/core/routines.ts';
import { tempDir } from './helpers.ts';

/**
 * «Arreglarla» on a run: the run remembers the session that looks at it, on disk, and comes back
 * after a restart. The old mark of issue 64 is not shown any more, but it stays written: a fix never
 * takes it out, and neither does a restart.
 */
const routine = {
  id: 'r1', name: 'Informe', projectPath: '/w', kind: 'script', command: ['true'], schedule: '0 9 * * *',
  missed: 'once', notify: 'problems', paused: false, createdAt: 1, lastCheck: 1,
};
async function setup(dir: string, now = () => 2_000) {
  return new Routines({
    home: dir, now, publish: () => {},
    runAi: async () => 's', runScript: async () => ({ exitCode: 0, logPath: '/log', durationMs: 1 }), send: async () => {},
  });
}
async function seeded(dir: string) {
  await writeFile(join(dir, 'routines.json'), JSON.stringify({
    version: 1, routines: [routine],
    runs: [
      { id: 'run1', routineId: 'r1', at: 1, status: 'ok', recovered: false, seen: false },
      { id: 'run2', routineId: 'r1', at: 2, status: 'failed', recovered: false, seen: false, mark: { verdict: 'bad', note: 'Falta el adjunto', at: 2 } },
      { id: 'run4', routineId: 'r1', at: 4, status: 'skipped', recovered: false, seen: false },
    ],
    scheduled: [], proposals: [], broken: [],
  }));
  const r = await setup(dir);
  await r.load();
  return r;
}
const runOf = (r: Routines, id: string) => r.view().routines[0]!.runs.find((x) => x.id === id)!;

test('only a run that ended can be fixed; a skipped or running one has no fix', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const r = await seeded(dir);
    await assert.rejects(r.fixRun('nope', 's1'), /not-found/);
    await assert.rejects(r.fixRun('run4', 's1'), /not-fixable/, 'a skipped run');
    const ai = await r.add({ name: 'otra', projectPath: '/w', kind: 'ai', prompt: 'x', schedule: '0 10 * * *', missed: 'once', notify: 'problems' });
    const going = await r.runNow(ai.id);
    assert.equal(going.status, 'running');
    await assert.rejects(r.fixRun(going.id, 's1'), /not-fixable/, 'a run still going');
  } finally { await cleanup(); }
});

test('a fix remembers its session, can be changed, and survives a restart with the old mark intact', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const r = await seeded(dir);
    await r.fixRun('run1', 's1');
    assert.deepEqual(runOf(r, 'run1').fix, { sessionId: 's1', at: 2_000 });
    await r.fixRun('run1', 's2');
    assert.deepEqual(runOf(r, 'run1').fix, { sessionId: 's2', at: 2_000 });
    await r.fixRun('run2', 's3');
    assert.deepEqual(runOf(r, 'run2').mark, { verdict: 'bad', note: 'Falta el adjunto', at: 2 }, 'the old mark stays');
    await r.flush();
    const again = await setup(dir, () => 3_000);
    await again.load();
    assert.deepEqual(runOf(again, 'run1').fix, { sessionId: 's2', at: 2_000 });
    assert.deepEqual(runOf(again, 'run2').fix, { sessionId: 's3', at: 2_000 });
    assert.deepEqual(runOf(again, 'run2').mark, { verdict: 'bad', note: 'Falta el adjunto', at: 2 }, 'the old mark comes back too');
    assert.equal(runOf(again, 'run1').mark, undefined);
  } finally { await cleanup(); }
});
