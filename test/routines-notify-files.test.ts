import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { readFile, writeFile } from 'node:fs/promises';
import { Routines } from '../src/core/routines.ts';
import { tempDir } from './helpers.ts';
import { until } from './until.ts';

/**
 * «Al terminar: a Te toca si falla, pregunta o deja algo nuevo» (spec 6): the default of new routines.
 * A run that went fine goes to Te toca only when it left something; a change of the setting holds
 * for the runs that end after it, never for those that already ended.
 */
const at = (s: string) => new Date(s).getTime();

async function setup(dir?: string) {
  const t = dir ? null : await tempDir();
  const home = dir ?? t!.dir;
  let now = at('2026-11-13T07:00:00');
  /** What the next run leaves: nothing, or one dated report. */
  let leaves = true;
  let exit = 0;
  const r = new Routines({
    home, now: () => now, publish: () => {},
    runAi: async () => `s-${now}`,
    runScript: async () => { now += 1000; return { exitCode: exit, logPath: '/log', durationMs: 1000 }; },
    send: async () => {},
    results: async () => ({ files: leaves ? [{ path: 'informe-2026-11-13.md', at: now }] : [], partial: false, said: 'hecho' }),
  });
  await r.load();
  return {
    home, r,
    leaves: (x: boolean) => { leaves = x; }, setExit: (n: number) => { exit = n; }, tick: (ms: number) => { now += ms; },
    cleanup: async () => { await r.flush(); await t?.cleanup(); },
  };
}
type S = Awaited<ReturnType<typeof setup>>;
const finished = async (s: S, routineId: string) => {
  const run = await s.r.runNow(routineId);
  await until(() => s.r.run(run.id)!.said !== undefined);
  return run.id;
};
const inTurn = (s: S, runId: string) => s.r.view().attention.some((x) => x.id === runId);

test('«si deja algo nuevo»: a run that left a file goes to Te toca, one that left nothing does not; a failed one always', async () => {
  const s = await setup();
  try {
    const x = await s.r.add({ name: 'informe', projectPath: '/w', kind: 'script', command: ['true'], schedule: '0 7 * * *', missed: 'once', notify: 'files' });
    const left = await finished(s, x.id);
    assert.equal(s.r.run(left)!.status, 'ok');
    assert.ok(inTurn(s, left), 'it left informe-2026-11-13.md');
    s.leaves(false);
    const nothing = await finished(s, x.id);
    assert.equal(inTurn(s, nothing), false, 'it left nothing new');
    s.setExit(1);
    const failed = await finished(s, x.id);
    assert.ok(inTurn(s, failed), 'a failure goes whatever it left');
    // «Listo» or opening it: seen, out.
    await s.r.markSeen(left, true);
    assert.equal(inTurn(s, left), false);
  } finally { await s.cleanup(); }
});

test('a routine created from a proposal that does not say takes «si deja algo nuevo»; one that says keeps it', async () => {
  const s = await setup();
  try {
    const p = await s.r.propose('ses-1', '/w', { name: 'informe', kind: 'script', schedule: '0 7 * * *', command: ['true'], tested: 'ok' });
    assert.notEqual(typeof p, 'string');
    const made = await s.r.accept((p as { id: string }).id);
    assert.equal(made.notify, 'files');
    const q = await s.r.propose('ses-1', '/w', { name: 'copia', kind: 'script', schedule: '0 7 * * *', command: ['true'], notify: 'problems', tested: 'ok' });
    assert.equal((await s.r.accept((q as { id: string }).id)).notify, 'problems');
    // A new version of an existing routine that does not say keeps what that routine had.
    const r = await s.r.propose('ses-1', '/w', { name: 'copia 2', kind: 'script', schedule: '0 8 * * *', command: ['true'], replaces: (await s.r.view()).routines.find((x) => x.name === 'copia')!.id, tested: 'ok' });
    assert.equal((await s.r.accept((r as { id: string }).id)).notify, 'problems');
  } finally { await s.cleanup(); }
});

test('what the card chose on «Crear» wins over what the session proposed, for a new routine and for a change', async () => {
  const s = await setup();
  try {
    const q = await s.r.propose('ses-1', '/w', { name: 'informes', kind: 'script', schedule: '0 7 * * *', command: ['true'], notify: 'problems', tested: 'ok' });
    const made = await s.r.accept((q as { id: string }).id, { notify: 'files' });
    assert.equal(made.notify, 'files', 'the person put it back to the default');
    const r = await s.r.propose('ses-1', '/w', { name: 'informes 2', kind: 'script', schedule: '0 8 * * *', command: ['true'], replaces: made.id, notify: 'problems', tested: 'ok' });
    assert.equal((await s.r.accept((r as { id: string }).id, { notify: 'always' })).notify, 'always');
    // A value that is not one of the three is refused, and the proposal still waits.
    const x = await s.r.propose('ses-1', '/w', { name: 'otra', kind: 'script', schedule: '0 9 * * *', command: ['true'], tested: 'ok' });
    await assert.rejects(s.r.accept((x as { id: string }).id, { notify: 'nunca' } as never));
    assert.ok(s.r.proposal((x as { id: string }).id));
  } finally { await s.cleanup(); }
});

test('propose_routine says the default notice, and that it changes only when the person asks', async () => {
  const { ROUTINE_NOTIFY_NOTE } = await import('../src/core/routines.ts');
  assert.match(ROUTINE_NOTIFY_NOTE, /`notify`/);
  assert.match(ROUTINE_NOTIFY_NOTE, /"files"/);
  assert.match(ROUTINE_NOTIFY_NOTE, /only if the user asks/i);
});

test('changing the setting holds for runs that end after the change, never for those that already ended', async () => {
  const s = await setup();
  try {
    const x = await s.r.add({ name: 'informe', projectPath: '/w', kind: 'script', command: ['true'], schedule: '0 7 * * *', missed: 'once', notify: 'problems' });
    const before = await finished(s, x.id);
    assert.equal(inTurn(s, before), false, '«solo si falla o pregunta»');
    s.tick(60_000);
    await s.r.update(x.id, { notify: 'always' });
    assert.equal(inTurn(s, before), false, 'it ended under the old setting: it does not come up now');
    s.tick(60_000);
    const after = await finished(s, x.id);
    assert.ok(inTurn(s, after), 'the new one follows the new setting');
    // Back to «solo si falla o pregunta»: what already came up stays until seen.
    await s.r.update(x.id, { notify: 'problems' });
    assert.ok(inTurn(s, after));
    await s.r.update(x.id, { notify: 'files' });
    assert.equal(s.r.view().routines[0]!.notify, 'files');
  } finally { await s.cleanup(); }
});

test('runs saved before the setting was kept with each run take their routine’s setting of then: none comes up on a later change', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const routine = { id: 'r1', name: 'informe', projectPath: '/w', kind: 'script', command: ['true'], schedule: '0 7 * * *', missed: 'once', notify: 'problems', paused: false, createdAt: 1, lastCheck: at('2026-11-13T06:00:00') };
    const runs = [
      { id: 'old-ok', routineId: 'r1', at: at('2026-11-12T07:00:00'), status: 'ok', recovered: false, seen: false, files: [{ path: 'informe-2026-11-12.md', at: at('2026-11-12T07:00:01') }] },
      { id: 'old-failed', routineId: 'r1', at: at('2026-11-11T07:00:00'), status: 'failed', recovered: false, seen: false },
    ];
    await writeFile(join(dir, 'routines.json'), JSON.stringify({ version: 1, routines: [routine], runs }));
    const s = await setup(dir);
    try {
      assert.deepEqual(s.r.view().attention.map((x) => x.id), ['old-failed'], 'as before the update');
      await s.r.update('r1', { notify: 'always' });
      assert.deepEqual(s.r.view().attention.map((x) => x.id), ['old-failed'], 'the old run that went fine does not come up');
    } finally { await s.cleanup(); }
  } finally { await cleanup(); }
});

test('an entry an older version set aside comes back once it fits again; one that still does not stays aside', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const routine = { id: 'r1', name: 'informe', projectPath: '/w', kind: 'script', command: ['true'], schedule: '0 7 * * *', missed: 'once', notify: 'files', paused: false, createdAt: 1, lastCheck: 1 };
    const run = { id: 'run1', routineId: 'r1', at: 5, status: 'ok', recovered: false, seen: false };
    const odd = { kind: 'routine', entry: { id: 'odd', name: '' } };
    // An older version did not know «files»: it kept the routine aside, with its run.
    await writeFile(join(dir, 'routines.json'), JSON.stringify({ version: 1, routines: [], runs: [], broken: [{ kind: 'routine', entry: routine }, { kind: 'run', entry: run }, odd] }));
    const s = await setup(dir);
    try {
      assert.deepEqual(s.r.view().routines.map((x) => [x.id, x.notify]), [['r1', 'files']]);
      assert.ok(s.r.run('run1'));
      await s.r.flush();
      assert.deepEqual(JSON.parse(await readFile(join(dir, 'routines.json'), 'utf8')).broken, [odd]);
    } finally { await s.cleanup(); }
    // One already back (the same id) is not doubled.
    await writeFile(join(dir, 'routines.json'), JSON.stringify({ version: 1, routines: [routine], runs: [], broken: [{ kind: 'routine', entry: { ...routine, name: 'copia vieja' } }] }));
    const again = await setup(dir);
    try {
      assert.deepEqual(again.r.view().routines.map((x) => x.name), ['informe']);
    } finally { await again.cleanup(); }
  } finally { await cleanup(); }
});

test('«si deja algo nuevo» is written so an older version still runs the routine: «solo si falla» plus a mark it ignores', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const s = await setup(dir);
    const x = await s.r.add({ name: 'informe', projectPath: '/w', kind: 'script', command: ['true'], schedule: '0 7 * * *', missed: 'once', notify: 'files' });
    const p = await s.r.propose('ses-1', '/w', { name: 'otra', kind: 'script', schedule: '0 8 * * *', command: ['true'], notify: 'files', tested: 'ok' });
    assert.notEqual(typeof p, 'string');
    await s.r.flush();
    const file = JSON.parse(await readFile(join(dir, 'routines.json'), 'utf8')) as { routines: Record<string, unknown>[]; proposals: { draft: Record<string, unknown> }[] };
    // What an older version reads: values it knows, and a field it drops.
    assert.deepEqual([file.routines[0]!.notify, file.routines[0]!.notifyFiles], ['problems', true]);
    assert.deepEqual([file.proposals[0]!.draft.notify, file.proposals[0]!.draft.notifyFiles], ['problems', true]);
    // Read again by this version: «si deja algo nuevo».
    const again = await setup(dir);
    try {
      assert.equal(again.r.view().routines.find((r) => r.id === x.id)!.notify, 'files');
      assert.equal(again.r.view().proposals[0]!.draft.notify, 'files');
      assert.equal('notifyFiles' in again.r.view().routines[0]!, false, 'the mark stays in the file');
    } finally { await again.cleanup(); }
    // An older version wrote it back without the mark: «solo si falla o pregunta», still running.
    const back = JSON.parse(await readFile(join(dir, 'routines.json'), 'utf8')) as { routines: Record<string, unknown>[] };
    delete back.routines[0]!.notifyFiles;
    await writeFile(join(dir, 'routines.json'), JSON.stringify(back));
    const old = await setup(dir);
    try { assert.equal(old.r.view().routines[0]!.notify, 'problems'); } finally { await old.cleanup(); }
  } finally { await cleanup(); }
});

test('a pending proposal an older version set aside comes back too', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const proposal = { id: 'p1', sessionId: 'ses-1', projectPath: '/w', createdAt: 1, draft: { name: 'informe', kind: 'script', schedule: '0 7 * * *', command: ['true'], notify: 'files' } };
    await writeFile(join(dir, 'routines.json'), JSON.stringify({ version: 1, routines: [], runs: [], proposals: [], broken: [{ kind: 'proposal', entry: proposal }] }));
    const s = await setup(dir);
    try {
      assert.deepEqual(s.r.view().proposals.map((p) => [p.id, p.draft.notify]), [['p1', 'files']]);
      await s.r.flush();
      assert.deepEqual(JSON.parse(await readFile(join(dir, 'routines.json'), 'utf8')).broken, []);
    } finally { await s.cleanup(); }
  } finally { await cleanup(); }
});
