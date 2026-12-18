import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { writeFile } from 'node:fs/promises';
import { Routines, type RunLookInput } from '../src/core/routines.ts';
import { tempDir } from './helpers.ts';
import { until } from './until.ts';

const at = (s: string) => new Date(s).getTime();
const tick = () => new Promise((r) => setImmediate(r));

/** Routines with a recorded «what it left»; the real look is tested in run-results and over HTTP. */
async function setup() {
  const t = await tempDir();
  let now = at('2026-11-04T06:00:00');
  const looks: RunLookInput[] = [];
  const order: string[] = [];
  let exit = 0;
  const r = new Routines({
    home: t.dir, now: () => now, publish: () => {},
    runAi: async () => 's-1',
    runScript: async () => { now += 12_000; return { exitCode: exit, logPath: '/log', durationMs: 12_000 }; },
    newWorktree: async (_x, runId) => `/w/.claude/worktrees/informe-${runId.slice(0, 8)}`,
    afterWorktree: async () => { order.push('after-worktree'); },
    send: async () => {},
    results: async (x) => {
      looks.push(x);
      order.push('look');
      return { files: [{ path: 'informes/informe-2026-11-04.md', at: now }], partial: false, said: x.message ?? '1204 ficheros\nEscrito informes/informe-2026-11-04.md' };
    },
  });
  await r.load();
  return { ...t, r, looks, order, setExit: (n: number) => { exit = n; }, set: (s: string) => { now = at(s); }, cleanup: async () => { await r.flush(); await t.cleanup(); } };
}

test('a script\'s run keeps what it said and left, looked at in its own window and folder, also when it fails', async () => {
  const s = await setup();
  try {
    const x = await s.r.add({ name: 'informe', projectPath: '/w', kind: 'script', command: ['true'], schedule: '0 6 * * *', missed: 'once', notify: 'problems' });
    const run = await s.r.runNow(x.id);
    await until(() => s.r.run(run.id)!.said !== undefined);
    const done = s.r.run(run.id)!;
    assert.equal(done.status, 'ok');
    assert.deepEqual(done.files, [{ path: 'informes/informe-2026-11-04.md', at: at('2026-11-04T06:00:12') }]);
    assert.equal(done.said, '1204 ficheros\nEscrito informes/informe-2026-11-04.md');
    assert.deepEqual([s.looks[0]!.cwd, s.looks[0]!.start, s.looks[0]!.end, s.looks[0]!.logPath], ['/w', at('2026-11-04T06:00:00'), at('2026-11-04T06:00:12'), '/log']);
    // A failed run is looked at too: «falló · dejó …».
    s.setExit(1);
    const bad = await s.r.runNow(x.id);
    await until(() => s.r.run(bad.id)!.said !== undefined);
    assert.equal(s.r.run(bad.id)!.status, 'failed');
    assert.equal(s.r.run(bad.id)!.files?.length, 1);
  } finally { await s.cleanup(); }
});

test('a run in its own worktree is looked at in that folder, before the worktree\'s rule takes it', async () => {
  const s = await setup();
  try {
    const x = await s.r.add({ name: 'informe', projectPath: '/w', kind: 'script', command: ['true'], schedule: '0 6 * * *', missed: 'once', notify: 'problems', where: 'worktree' });
    const run = await s.r.runNow(x.id);
    await until(() => s.order.length === 2);
    assert.equal(s.looks[0]!.cwd, s.r.run(run.id)!.worktree);
    assert.deepEqual(s.order, ['look', 'after-worktree']);
  } finally { await s.cleanup(); }
});

test('an AI run: its last message is what it said, and it is looked at when its session finishes', async () => {
  const s = await setup();
  try {
    const x = await s.r.add({ name: 'resumen', projectPath: '/w', kind: 'ai', prompt: 'resume', schedule: '0 6 * * *', missed: 'once', notify: 'problems' });
    const run = await s.r.runNow(x.id);
    await s.r.onSession('s-1', { asks: 1, finished: false, ok: null, unseen: true, lastText: '¿Puedo leer el correo?' });
    assert.equal(s.looks.length, 0, 'asking is not the end');
    s.set('2026-11-04T06:03:00');
    await s.r.onSession('s-1', { asks: 0, finished: true, ok: true, unseen: true, lastText: 'Resumen en docs/resumen-2026-11-04.md: 3 correos importantes.' });
    const done = s.r.run(run.id)!;
    assert.equal(done.status, 'ok');
    assert.equal(done.said, 'Resumen en docs/resumen-2026-11-04.md: 3 correos importantes.');
    assert.deepEqual([s.looks[0]!.cwd, s.looks[0]!.start, s.looks[0]!.end, s.looks[0]!.message], ['/w', at('2026-11-04T06:00:00'), at('2026-11-04T06:03:00'), 'Resumen en docs/resumen-2026-11-04.md: 3 correos importantes.']);
    assert.equal(done.files?.[0]?.path, 'informes/informe-2026-11-04.md');
    // Once: later updates of that session do not look again.
    await s.r.onSession('s-1', { asks: 0, finished: true, ok: true, unseen: true, lastText: 'otra cosa' });
    assert.equal(s.looks.length, 1);
  } finally { await s.cleanup(); }
});

test('a session with an older and a newer run: the update goes to the newest one', async () => {
  const s = await setup();
  try {
    const x = await s.r.add({ name: 'resumen', projectPath: '/w', kind: 'ai', prompt: 'resume', schedule: '0 6 * * *', missed: 'once', notify: 'problems' });
    const older = await s.r.runNow(x.id);
    s.set('2026-11-04T07:00:00');
    const newer = await s.r.runNow(x.id, true);
    assert.equal(older.sessionId, newer.sessionId, 'the fake gives both the same session');
    s.set('2026-11-04T07:05:00');
    await s.r.onSession(newer.sessionId!, { asks: 0, finished: true, ok: true, unseen: true, lastText: 'de la segunda' });
    assert.equal(s.r.run(newer.id)!.status, 'ok');
    assert.equal(s.r.run(older.id)!.status, 'running', 'the older one is not the one that finished');
  } finally { await s.cleanup(); }
});

test('runs from before this feature load as they were: no files, nothing said', async () => {
  const t = await tempDir();
  try {
    await writeFile(join(t.dir, 'routines.json'), JSON.stringify({ version: 1, routines: [{ id: 'r1', name: 'copia', projectPath: '/w', kind: 'script', command: ['true'], schedule: '0 6 * * *', missed: 'once', notify: 'problems', paused: false, createdAt: 1, lastCheck: 1 }], runs: [{ id: 'x1', routineId: 'r1', at: 1, status: 'ok', recovered: false, exitCode: 0, durationMs: 5, seen: true }] }));
    const r = new Routines({ home: t.dir, publish: () => {}, runAi: async () => 's', runScript: async () => ({ exitCode: 0, logPath: '/l', durationMs: 1 }), send: async () => {} });
    await r.load();
    const run = r.view().routines[0]!.runs[0]!;
    assert.equal(run.status, 'ok');
    assert.equal(run.files, undefined);
    assert.equal(run.said, undefined);
    await r.flush();
  } finally { await t.cleanup(); }
});

test('a worktree run\'s window starts after its worktree is made, kept with the run (also across a restart)', async () => {
  const t = await tempDir();
  try {
    let now = at('2026-11-04T06:00:00');
    const looks: RunLookInput[] = [];
    const deps = {
      home: t.dir, now: () => now, publish: () => {}, send: async () => {},
      runAi: async () => 's-1',
      runScript: async () => ({ exitCode: 0, logPath: '/log', durationMs: 1 }),
      newWorktree: async () => { now += 3000; return '/w/.claude/worktrees/resumen-1'; },
      results: async (x: RunLookInput) => { looks.push(x); return { files: [], partial: false }; },
    };
    const r = new Routines(deps);
    await r.load();
    const x = await r.add({ name: 'resumen', projectPath: '/w', kind: 'ai', prompt: 'x', schedule: '0 6 * * *', missed: 'once', notify: 'problems', where: 'worktree' });
    const run = await r.runNow(x.id);
    assert.equal(r.run(run.id)!.windowStart, at('2026-11-04T06:00:03'));
    await r.flush();
    // Battuta restarts while the session works; it then finishes.
    const again = new Routines(deps);
    await again.load();
    now = at('2026-11-04T06:05:00');
    await again.onSession('s-1', { asks: 0, finished: true, ok: true, unseen: true, lastText: 'hecho' });
    assert.deepEqual([looks[0]!.start, looks[0]!.end], [at('2026-11-04T06:00:03'), at('2026-11-04T06:05:00')]);
    await again.flush();
  } finally { await t.cleanup(); }
});

test('a script\'s status shows before the look ends; a longer list of files from another version is cut, not set aside', async () => {
  const t = await tempDir();
  try {
    const seen: string[] = [];
    let release!: () => void;
    const r = new Routines({
      home: t.dir, send: async () => {}, runAi: async () => 's',
      publish: (type, data) => { if (type === 'routines') seen.push((data as { routines: { runs: { status: string }[] }[] }).routines[0]?.runs.at(-1)?.status ?? ''); },
      runScript: async () => ({ exitCode: 0, logPath: '/log', durationMs: 1 }),
      results: () => new Promise((ok) => { release = () => ok({ files: [], partial: false, said: 'listo' }); }),
    });
    await r.load();
    const x = await r.add({ name: 'copia', projectPath: '/w', kind: 'script', command: ['true'], schedule: '0 6 * * *', missed: 'once', notify: 'problems' });
    const run = await r.runNow(x.id);
    await until(() => !!release);
    assert.equal(seen.at(-1), 'ok', 'published while the look still runs');
    release();
    await until(() => r.run(run.id)!.said === 'listo');
    await new Promise((ok) => setTimeout(ok, 20));
    await r.flush();
    const files = Array.from({ length: 30 }, (_, i) => ({ path: `f${i}.md`, at: i }));
    await writeFile(join(t.dir, 'routines.json'), JSON.stringify({ version: 1, routines: [], runs: [{ id: 'x1', routineId: 'r1', at: 1, status: 'ok', recovered: false, seen: true, files }] }));
    const r2 = new Routines({ home: t.dir, publish: () => {}, runAi: async () => 's', runScript: async () => ({ exitCode: 0, logPath: '/l', durationMs: 1 }), send: async () => {} });
    await r2.load();
    assert.equal(r2.run('x1')!.files!.length, 20);
    await r2.flush();
  } finally { await t.cleanup(); }
});

test('looked() waits for the look at an AI run\'s end, so a worktree run closes only after it', async () => {
  const t = await tempDir();
  try {
    let release!: () => void;
    const r = new Routines({
      home: t.dir, publish: () => {}, send: async () => {}, runAi: async () => 's-1',
      runScript: async () => ({ exitCode: 0, logPath: '/l', durationMs: 1 }),
      newWorktree: async () => '/w/.claude/worktrees/a',
      results: () => new Promise((ok) => { release = () => ok({ files: [{ path: 'informes/r.md', at: 1 }], partial: false }); }),
    });
    await r.load();
    const x = await r.add({ name: 'resumen', projectPath: '/w', kind: 'ai', prompt: 'x', schedule: '0 6 * * *', missed: 'once', notify: 'problems', where: 'worktree' });
    const run = await r.runNow(x.id);
    void r.onSession('s-1', { asks: 0, finished: true, ok: true, unseen: true, lastText: 'informes/r.md' });
    await until(() => !!release);
    let closed = false;
    const closing = r.looked('s-1').then(() => { closed = true; });
    await new Promise((ok) => setTimeout(ok, 20));
    assert.equal(closed, false, 'still looking');
    release();
    await closing;
    assert.deepEqual(r.run(run.id)!.files?.map((f) => f.path), ['informes/r.md'], 'the look ended before the close');
    await new Promise((ok) => setTimeout(ok, 20));
    await r.flush();
  } finally { await t.cleanup(); }
});
