import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Routines, RUNS_KEPT } from '../src/core/routines.ts';
import { tempDir } from './helpers.ts';
import { until } from './until.ts';

/**
 * «Para luego» of a routine's run (spec 6, Te toca): set aside from «Para ver», out of the number, it
 * stays until «Ya está», across a restart. What waits for the person cannot be set aside.
 */

async function setup(home: string) {
  let exit = 0;
  const r = new Routines({
    home, publish: () => {},
    runAi: async () => 's-1',
    runScript: async () => ({ exitCode: exit, logPath: '/log', durationMs: 5 }),
    send: async () => {},
    results: async () => ({ files: [{ path: 'informe-2026-11-13.md', at: Date.now() }], partial: false, said: 'hecho' }),
  });
  await r.load();
  return { r, setExit: (n: number) => { exit = n; } };
}

test('a run that went fine goes to «Para luego» and back out with «Ya está»; it survives a restart', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const s = await setup(dir);
    const x = await s.r.add({ name: 'informe', projectPath: '/w', kind: 'script', command: ['true'], schedule: '0 7 * * *', missed: 'once', notify: 'files' });
    const run = await s.r.runNow(x.id);
    await until(() => s.r.run(run.id)!.said !== undefined);
    assert.deepEqual(s.r.view().attention.map((y) => y.id), [run.id], 'in «Para ver»');
    await s.r.setLater(run.id, true);
    assert.deepEqual(s.r.view().attention, [], 'out of «Para ver» and of the number');
    assert.deepEqual(s.r.view().later.map((y) => y.id), [run.id]);
    await s.r.flush();
    // Battuta restarts: still set aside.
    const again = await setup(dir);
    assert.deepEqual(again.r.view().later.map((y) => y.id), [run.id]);
    assert.equal(again.r.run(run.id)!.later, true);
    // «Ya está»: out of «Para luego», seen, not back in «Para ver».
    await again.r.setLater(run.id, false);
    assert.deepEqual(again.r.view().later, []);
    assert.deepEqual(again.r.view().attention, []);
    assert.equal(again.r.run(run.id)!.seen, true);
    await again.r.flush();
  } finally { await cleanup(); }
});

test('what waits for the person cannot be set aside; an unknown run is not found', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const s = await setup(dir);
    s.setExit(1);
    const x = await s.r.add({ name: 'falla', projectPath: '/w', kind: 'script', command: ['false'], schedule: '0 7 * * *', missed: 'once', notify: 'files' });
    const run = await s.r.runNow(x.id);
    await until(() => s.r.run(run.id)!.said !== undefined);
    assert.equal(s.r.run(run.id)!.status, 'failed');
    await assert.rejects(s.r.setLater(run.id, true), /waits/);
    assert.deepEqual(s.r.view().attention.map((y) => y.id), [run.id], 'still in «Te esperan»');
    await assert.rejects(s.r.setLater('nope', true), /not-found/);
    await s.r.flush();
  } finally { await cleanup(); }
});

test('a run set aside is never cut with the oldest runs of its routine', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const s = await setup(dir);
    const x = await s.r.add({ name: 'informe', projectPath: '/w', kind: 'script', command: ['true'], schedule: '0 7 * * *', missed: 'once', notify: 'files' });
    const first = await s.r.runNow(x.id);
    await until(() => s.r.run(first.id)!.said !== undefined);
    await s.r.setLater(first.id, true);
    for (let i = 0; i < RUNS_KEPT + 2; i++) { const run = await s.r.runNow(x.id); await until(() => s.r.run(run.id)!.said !== undefined); }
    assert.ok(s.r.run(first.id), 'still there');
    assert.deepEqual(s.r.view().later.map((y) => y.id), [first.id]);
    await s.r.flush();
  } finally { await cleanup(); }
});
