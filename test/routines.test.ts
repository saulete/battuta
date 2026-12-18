import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Routines, RunGoing, SEND_TIMEOUT_MS } from '../src/core/routines.ts';
import { tempDir } from './helpers.ts';
import { until } from './until.ts';

const at = (s: string) => new Date(s).getTime();

async function setup(start = at('2026-11-01T08:59:00')) {
  const t = await tempDir();
  let now = start;
  const ai: string[] = [];
  const scripts: string[] = [];
  const sent: [string, string][] = [];
  let failSend: string | null = null;
  /** A send that waits until released: what happens while one is going out. */
  let gate: Promise<void> | null = null;
  const r = new Routines({
    home: t.dir, now: () => now, publish: () => {},
    runAi: async (x) => { ai.push(x.name); return `s-${ai.length}`; },
    runScript: async (x) => { scripts.push(x.name); return { exitCode: x.name.includes('falla') ? 1 : 0, logPath: '/log', durationMs: 5 }; },
    send: async (id, text) => { if (gate) await gate; if (failSend) throw new Error(failSend); sent.push([id, text]); },
  });
  await r.load();
  const hold = () => { let open!: () => void; gate = new Promise<void>((x) => { open = x; }); return () => { gate = null; open(); }; };
  return { ...t, r, ai, scripts, sent, hold, set: (s: string) => { now = at(s); }, failSend: (e: string | null) => { failSend = e; }, cleanup: async () => { await r.flush(); await t.cleanup(); } };
}

test('a routine runs when due; paused does not; a missed run goes once marked recovered, or is skipped', async () => {
  const s = await setup();
  try {
    await s.r.add({ name: 'informe', projectPath: '/w', kind: 'ai', prompt: 'haz el informe', schedule: '0 9 * * *', missed: 'once', notify: 'problems' });
    await s.r.add({ name: 'saltar', projectPath: '/w', kind: 'ai', prompt: 'x', schedule: '0 9 * * *', missed: 'skip', notify: 'problems' });
    s.set('2026-11-01T09:00:20');
    await s.r.tick(); await s.r.delivered();
    assert.deepEqual(s.ai, ['informe', 'saltar']);
    // Both ended (a run still going would make the next one a skipped row).
    for (const sid of ['s-1', 's-2']) await s.r.onSession(sid, { asks: 0, finished: true, ok: true, unseen: false });
    s.set('2026-11-03T12:00:00'); // asleep for two days
    await s.r.tick(); await s.r.delivered();
    assert.deepEqual(s.ai, ['informe', 'saltar', 'informe'], 'missed: once; skip: nothing');
    const runs = s.r.view().routines.find((x) => x.name === 'informe')!.runs;
    assert.equal(runs.at(-1)!.recovered, true);
    const id = s.r.view().routines.find((x) => x.name === 'informe')!.id;
    await s.r.update(id, { paused: true });
    s.set('2026-11-04T09:00:10');
    await s.r.tick(); await s.r.delivered();
    assert.equal(s.ai.filter((x) => x === 'informe').length, 2);
    await s.r.update(id, { paused: false });
    s.set('2026-11-04T09:00:40');
    await s.r.tick(); await s.r.delivered();
    assert.equal(s.ai.filter((x) => x === 'informe').length, 2, 'resuming does not run what was missed while paused');
  } finally { await s.cleanup(); }
});

test('scripts report their result; failures and asks go to Te toca, successes only when asked for', async () => {
  const s = await setup();
  try {
    await s.r.add({ name: 'copia', projectPath: '/w', kind: 'script', command: ['echo', 'ok'], schedule: '* * * * *', missed: 'once', notify: 'problems' });
    await s.r.add({ name: 'falla siempre', projectPath: '/w', kind: 'script', command: ['false'], schedule: '* * * * *', missed: 'once', notify: 'problems' });
    s.set('2026-11-01T09:00:10');
    await s.r.tick(); await s.r.delivered();
    await new Promise((r) => setImmediate(r));
    const v = s.r.view();
    assert.deepEqual(v.attention.map((x) => v.routines.find((r) => r.id === x.routineId)!.name), ['falla siempre']);
    const aiR = await s.r.add({ name: 'pregunta', projectPath: '/w', kind: 'ai', prompt: 'x', schedule: '0 0 1 1 *', missed: 'skip', notify: 'problems' });
    const run = await s.r.runNow(aiR.id);
    await s.r.onSession(run.sessionId!, { asks: 1, finished: false, ok: null, unseen: true });
    assert.ok(s.r.view().attention.some((x) => x.id === run.id && x.status === 'asked'));
    await s.r.onSession(run.sessionId!, { asks: 0, finished: true, ok: true, unseen: true });
    assert.ok(!s.r.view().attention.some((x) => x.id === run.id), 'done fine, «only problems»');
    const failing = await s.r.runNow(aiR.id);
    await s.r.onSession(failing.sessionId!, { asks: 0, finished: true, ok: false, unseen: true });
    assert.ok(s.r.view().attention.some((x) => x.id === failing.id && x.status === 'failed'));
    await s.r.onSession(failing.sessionId!, { asks: 0, finished: true, ok: false, unseen: false });
    assert.ok(!s.r.view().attention.some((x) => x.id === failing.id), 'opening its chat is seeing the run');
    await s.r.markSeen(s.r.view().attention[0]!.id, true);
    assert.equal(s.r.view().attention.length, 0);
  } finally { await s.cleanup(); }
});

test('scheduled messages: sent when due, cancel and undo, dropped with a deleted session, kept for retry otherwise', async () => {
  const s = await setup();
  try {
    const a = await s.r.schedule('ses-1', 'recuérdame la factura', at('2026-11-01T10:00:00'));
    const b = await s.r.schedule('ses-2', 'otro', at('2026-11-01T10:00:00'));
    const c = await s.r.schedule('ses-3', 'tercero', at('2026-11-01T11:00:00'));
    const gone = await s.r.cancelScheduled(c.id);
    await s.r.restoreScheduled(gone!);
    s.set('2026-11-01T10:00:05');
    s.failSend('orphan');
    await s.r.tick(); await s.r.delivered();
    assert.equal(s.r.view().scheduled.length, 3, 'kept to try again');
    s.failSend(null);
    await s.r.tick(); await s.r.delivered();
    assert.deepEqual(s.sent, [['ses-1', 'recuérdame la factura'], ['ses-2', 'otro']]);
    assert.deepEqual(s.r.view().scheduled.map((x) => x.id), [c.id]);
    assert.equal(await s.r.dropForSession('ses-3'), 1);
    void a; void b;
  } finally { await s.cleanup(); }
});

test('a script runs without a shell, its output goes to its log', async () => {
  const { runScript } = await import('../src/system/run-script.ts');
  const { readFile } = await import('node:fs/promises');
  const { join } = await import('node:path');
  const t = await tempDir();
  try {
    const log = join(t.dir, 'runs', 'one.log');
    const r = await runScript([process.execPath, '-e', 'console.log("hola; rm -rf /")'], t.dir, log, process.env);
    assert.equal(r.exitCode, 0);
    assert.equal((await readFile(log, 'utf8')).trim(), 'hola; rm -rf /', 'the text is an argument, never shell code');
    const bad = await runScript(['does-not-exist-xyz'], t.dir, join(t.dir, 'runs', 'two.log'), process.env);
    assert.equal(bad.exitCode, null);
    assert.ok(bad.error);
    // A daemon left behind that keeps our pipes open does not keep the run open.
    const t0 = Date.now();
    const daemon = await runScript([process.execPath, '-e', `require('child_process').spawn(process.execPath, ['-e', 'setTimeout(() => {}, 4000)'], { stdio: 'inherit', detached: true }).unref(); console.log('started')`], t.dir, join(t.dir, 'runs', 'three.log'), process.env);
    assert.equal(daemon.exitCode, 0);
    assert.ok(Date.now() - t0 < 3000, `ended when the program exited (${Date.now() - t0} ms)`);
    const slow = await runScript([process.execPath, '-e', 'setTimeout(() => {}, 10000)'], t.dir, join(t.dir, 'runs', 'four.log'), process.env, 300);
    assert.notEqual(slow.exitCode, 0, 'stopped at the time limit');
  } finally { await t.cleanup(); }
});

test('runs never stay «running»; failed sends give up after three tries; a session changes only its project\'s routines; odd entries are kept', async () => {
  const { writeFile, readFile } = await import('node:fs/promises');
  const { join } = await import('node:path');
  const s = await setup();
  try {
    const ai = await s.r.add({ name: 'ia', projectPath: '/w', kind: 'ai', prompt: 'x', schedule: '0 0 1 1 *', missed: 'skip', notify: 'problems' });
    // Closed without a result (it could not start, or it was closed while asking).
    const r1 = await s.r.runNow(ai.id);
    await s.r.onSession(r1.sessionId!, { asks: 1, finished: false, ok: null, unseen: true });
    await s.r.onSession(r1.sessionId!, { asks: 0, finished: false, ok: null, unseen: true, ended: true });
    assert.equal(s.r.run(r1.id)!.status, 'failed');
    // Deleted while it ran.
    const r2 = await s.r.runNow(ai.id);
    await s.r.dropForSession(r2.sessionId!);
    assert.equal(s.r.run(r2.id)!.status, 'failed');
    // After a restart: an AI run whose session no longer works.
    const r3 = await s.r.runNow(ai.id);
    await s.r.reconcile(() => false);
    assert.equal(s.r.run(r3.id)!.error, 'interrupted');
    // Failed sends.
    const m = await s.r.schedule('ses-x', 'hola', at('2026-11-01T09:00:00'));
    s.set('2026-11-01T09:00:10');
    s.failSend('orphan');
    for (let i = 0; i < 5; i++) await s.r.tick(); await s.r.delivered();
    const left = s.r.view().scheduled.find((x) => x.id === m.id)!;
    assert.equal(left.attempts, 3);
    assert.equal(left.lastError, 'orphan');
    // replaces: same project only.
    assert.equal(await s.r.propose('ses-a', '/other', { name: 'x', kind: 'ai', schedule: '0 9 * * *', prompt: 'p', replaces: ai.id }), 'unknown-routine');
    assert.notEqual(typeof await s.r.propose('ses-a', '/w', { name: 'x', kind: 'ai', schedule: '0 9 * * *', prompt: 'p', replaces: ai.id }), 'string');
    await s.r.flush();
    // A script run cut by a restart; an entry that no longer fits is kept aside.
    const file = join(s.dir, 'routines.json');
    const data = JSON.parse(await readFile(file, 'utf8'));
    data.runs.push({ id: 'cut', routineId: ai.id, at: 1, status: 'running', recovered: false, seen: false });
    data.routines.push({ id: 'odd', name: '' });
    await writeFile(file, JSON.stringify(data));
    const again = new Routines({ home: s.dir, publish: () => {}, runAi: async () => 's', runScript: async () => ({ exitCode: 0, logPath: '', durationMs: 0 }), send: async () => {} });
    await again.load();
    assert.equal(again.run('cut')!.status, 'failed');
    await again.add({ name: 'otra', projectPath: '/w', kind: 'ai', prompt: 'x', schedule: '0 9 * * *', missed: 'skip', notify: 'problems' });
    await again.flush();
    assert.deepEqual(JSON.parse(await readFile(file, 'utf8')).broken, [{ kind: 'routine', entry: { id: 'odd', name: '' } }]);
  } finally { await s.cleanup(); }
});

test('an AI run that cannot start fails with its reason', async () => {
  const t = await tempDir();
  try {
    const r = new Routines({ home: t.dir, publish: () => {}, runAi: async () => { throw new Error('bad-folder'); }, runScript: async () => { throw new Error('x'); }, send: async () => {} });
    await r.load();
    const a = await r.add({ name: 'a', projectPath: '/w', kind: 'ai', prompt: 'x', schedule: '0 9 * * *', missed: 'skip', notify: 'problems' });
    const run = await r.runNow(a.id);
    assert.equal(run.status, 'failed');
    assert.equal(run.error, 'bad-folder');
    const sc = await r.add({ name: 'b', projectPath: '/w', kind: 'script', command: ['x'], schedule: '0 9 * * *', missed: 'skip', notify: 'problems' });
    const srun = await r.runNow(sc.id);
    // Not a fixed time: on a busy machine the failure takes longer to be written.
    await until(() => r.run(srun.id)!.status !== 'running', 'the script run to end');
    assert.equal(r.run(srun.id)!.status, 'failed', 'a runner that throws does not crash Battuta');
    await r.flush();
  } finally { await t.cleanup(); }
});

test('under a plan limit, scheduled messages and AI runs wait; scripts run; after it, the AI run goes once, recovered', async () => {
  const t = await tempDir();
  let now = at('2026-11-01T08:59:00');
  let limited: number | null = at('2026-11-01T10:00:00');
  const ai: string[] = [];
  const scripts: string[] = [];
  const sent: string[] = [];
  const r = new Routines({
    home: t.dir, now: () => now, publish: () => {}, limitedUntil: () => limited,
    runAi: async (x) => { ai.push(x.name); return 's-1'; },
    runScript: async (x) => { scripts.push(x.name); return { exitCode: 0, logPath: '', durationMs: 1 }; },
    send: async (_id, text) => { sent.push(text); },
  });
  try {
    await r.load();
    await r.add({ name: 'ia', projectPath: '/w', kind: 'ai', prompt: 'x', schedule: '0 9 * * *', missed: 'once', notify: 'problems' });
    await r.add({ name: 'sc', projectPath: '/w', kind: 'script', command: ['true'], schedule: '0 9 * * *', missed: 'once', notify: 'problems' });
    await r.schedule('ses', 'hola', at('2026-11-01T09:00:00'));
    now = at('2026-11-01T09:00:20');
    await r.tick(); await r.delivered();
    await new Promise((res) => setImmediate(res));
    assert.deepEqual([ai, scripts, sent], [[], ['sc'], []]);
    now = at('2026-11-01T10:05:00');
    limited = null;
    await r.tick(); await r.delivered();
    assert.deepEqual([ai, sent], [['ia'], ['hola']]);
    assert.equal(r.view().routines.find((x) => x.name === 'ia')!.runs[0]!.recovered, true);
    await r.flush();
  } finally { await t.cleanup(); }
});

test('Claude’s plan holds only its own: an AI run and a scheduled message of another provider go on', async () => {
  const t = await tempDir();
  let now = at('2026-11-01T08:59:00');
  const limited = at('2026-11-01T10:00:00');
  const ai: string[] = [];
  const sent: string[] = [];
  const r = new Routines({
    home: t.dir, now: () => now, publish: () => {}, limitedUntil: () => limited,
    isClaudeSession: (id) => id === 'claude-ses',
    runAi: async (x) => { ai.push(x.name); return 's-1'; },
    runScript: async () => ({ exitCode: 0, logPath: '', durationMs: 1 }),
    send: async (_id, text) => { sent.push(text); },
  });
  try {
    await r.load();
    await r.add({ name: 'ia-claude', projectPath: '/w', kind: 'ai', prompt: 'x', schedule: '0 9 * * *', missed: 'once', notify: 'problems' });
    await r.add({ name: 'ia-otro', projectPath: '/w', kind: 'ai', prompt: 'x', model: 'ollama-cloud/gpt-oss:120b', schedule: '0 9 * * *', missed: 'once', notify: 'problems' });
    await r.schedule('claude-ses', 'para claude', at('2026-11-01T09:00:00'));
    await r.schedule('otro-ses', 'para otro', at('2026-11-01T09:00:00'));
    now = at('2026-11-01T09:00:20');
    await r.tick(); await r.delivered();
    await new Promise((res) => setImmediate(res));
    assert.deepEqual([ai, sent], [['ia-otro'], ['para otro']], 'only Claude’s wait');
  } finally { await r.flush(); await t.cleanup(); }
});

test('routines keep how their runs work (model, effort, permissions, where); old ones load as they ran; no Plan; skipping permissions only when allowed', async () => {
  const { writeFile, readFile } = await import('node:fs/promises');
  const { join } = await import('node:path');
  const t = await tempDir();
  try {
    // An older routine, without the new fields.
    const old = { id: 'old', name: 'vieja', projectPath: '/w', kind: 'ai', prompt: 'x', schedule: '0 9 * * *', missed: 'once', notify: 'problems', paused: false, createdAt: 1, lastCheck: 1 };
    await writeFile(join(t.dir, 'routines.json'), JSON.stringify({ version: 1, routines: [old], runs: [], scheduled: [], proposals: [], broken: [] }));
    const calls: { name: string; cwd: string; mode?: string; model?: string; effort?: string }[] = [];
    let bypass = false;
    const worktrees: string[] = [];
    const after: string[] = [];
    const r = new Routines({
      home: t.dir, publish: () => {},
      runAi: async (x, _id, cwd) => { calls.push({ name: x.name, cwd, mode: x.permissionMode, model: x.model, effort: x.effort }); return `s-${calls.length}`; },
      runScript: async (x, _id, cwd) => { calls.push({ name: x.name, cwd }); return { exitCode: 0, logPath: '/log', durationMs: 1 }; },
      send: async () => {},
      newWorktree: async (x, runId) => { if (x.name === 'sin-git') throw new Error('not-a-repo'); const p = `/w/.claude/worktrees/${runId.slice(0, 4)}`; worktrees.push(p); return p; },
      afterWorktree: async (_x, p) => { after.push(p); },
      defaultMode: (model) => (model === 'claude/haiku' ? 'default' : 'auto'),
      allowBypass: () => bypass,
    });
    await r.load();
    const loaded = r.view().routines[0]!;
    assert.equal(loaded.permissionMode, undefined, 'nothing invented for an old routine');
    assert.equal(loaded.where, undefined);
    await r.runNow('old');
    assert.deepEqual(calls.at(-1), { name: 'vieja', cwd: '/w', mode: undefined, model: undefined, effort: undefined }, 'an old routine runs in main, as before');
    await r.flush();
    assert.deepEqual(JSON.parse(await readFile(join(t.dir, 'routines.json'), 'utf8')).broken, []);

    // Proposals: Plan is not a mode of a routine; skipping permissions needs the setting.
    const base = { name: 'informe', kind: 'ai', schedule: '0 9 * * *', prompt: 'haz el informe' };
    assert.equal(await r.propose('s', '/w', { ...base, permissionMode: 'plan' }), 'invalid');
    assert.equal(await r.propose('s', '/w', { ...base, permissionMode: 'bypassPermissions' }), 'bypass-off');
    // Without a mode: Auto if the model allows it, else Manual.
    const p1 = await r.propose('s', '/w', { ...base, model: 'claude/haiku', why: 'es un resumen corto' });
    assert.ok(typeof p1 !== 'string');
    assert.deepEqual(r.settingsOf(p1), { model: 'claude/haiku', permissionMode: 'default', where: 'main' });
    assert.deepEqual(r.settingsOf(p1, { model: null }), { permissionMode: 'auto', where: 'main' }, 'Claude Code\'s default model allows Auto');
    // «Crear» with what the user changed on the card.
    await assert.rejects(r.accept(p1.id, { permissionMode: 'bypassPermissions' }), /bypass-off/);
    assert.ok(r.proposal(p1.id), 'a refused «Crear» keeps the proposal');
    const made = await r.accept(p1.id, { model: 'claude/opus', effort: 'low', where: 'worktree' });
    assert.deepEqual([made.model, made.effort, made.permissionMode, made.where], ['claude/opus', 'low', 'auto', 'worktree'], 'the default mode follows the model chosen');
    // Each run: a new worktree, the session inside it, with the routine's model, effort and mode.
    const run = await r.runNow(made.id);
    assert.equal(run.worktree, worktrees[0]);
    assert.deepEqual(calls.at(-1), { name: 'informe', cwd: worktrees[0], mode: 'auto', model: 'claude/opus', effort: 'low' });
    // A script only has «where»; its worktree gets the usual rule when it ends.
    const p2 = await r.propose('s', '/w', { name: 'copia', kind: 'script', schedule: '0 9 * * *', command: ['true'], permissionMode: 'auto', where: 'worktree', tested: '3 ficheros copiados' });
    assert.ok(typeof p2 !== 'string');
    const script = await r.accept(p2.id);
    assert.deepEqual([script.permissionMode, script.where], [undefined, 'worktree']);
    const srun = await r.runNow(script.id);
    // The run saves its status before the worktree rule: wait for the disk, not a few ticks.
    await until(() => after.length > 0, 'the worktree rule after the run');
    assert.deepEqual(after, [srun.worktree]);
    assert.equal(calls.at(-1)!.cwd, srun.worktree);
    // No worktree, no run: it fails with its reason and nothing starts.
    const nogit = await r.add({ name: 'sin-git', projectPath: '/w', kind: 'ai', prompt: 'x', schedule: '0 9 * * *', missed: 'once', notify: 'problems', where: 'worktree' });
    const before = calls.length;
    const bad = await r.runNow(nogit.id);
    assert.deepEqual([bad.status, bad.error, calls.length], ['failed', 'not-a-repo', before]);
    // Skipping permissions: allowed now, created; turned off later, the run does not go.
    bypass = true;
    const p3 = await r.propose('s', '/w', { ...base, name: 'sin-permisos', permissionMode: 'bypassPermissions' });
    assert.ok(typeof p3 !== 'string');
    const skip = await r.accept(p3.id);
    assert.equal(skip.permissionMode, 'bypassPermissions');
    bypass = false;
    const off = await r.runNow(skip.id);
    assert.deepEqual([off.status, off.error], ['failed', 'bypass-off']);
    await assert.rejects(r.update(made.id, { permissionMode: 'bypassPermissions' }), /bypass-off/);
    // «Pedir un cambio» changes them too; what the new version leaves out goes back to the default.
    const p4 = await r.propose('s', '/w', { ...base, replaces: made.id, permissionMode: 'acceptEdits' });
    assert.ok(typeof p4 !== 'string');
    const changed = await r.accept(p4.id);
    assert.deepEqual([changed.id, changed.model, changed.effort, changed.permissionMode, changed.where], [made.id, undefined, undefined, 'acceptEdits', 'main']);
    await r.flush();
  } finally { await t.cleanup(); }
});

test('held before a deploy: nothing runs; on reopening, what became due runs as on time, even «skip»', async () => {
  const t = await tempDir();
  let now = at('2026-11-01T08:59:00');
  let closed = false;
  const ai: string[] = [];
  const sent: string[] = [];
  const r = new Routines({
    home: t.dir, now: () => now, publish: () => {}, closedToNew: () => closed,
    runAi: async (x) => { ai.push(x.name); return `s-${ai.length}`; },
    runScript: async () => ({ exitCode: 0, logPath: '/log', durationMs: 1 }),
    send: async (_id, text) => { sent.push(text); },
  });
  try {
    await r.load();
    const skip = await r.add({ name: 'saltar', projectPath: '/w', kind: 'ai', prompt: 'x', schedule: '0 9 * * *', missed: 'skip', notify: 'problems' });
    await r.schedule('s-0', 'luego', at('2026-11-01T09:00:00'));
    await r.tick(); await r.delivered();
    closed = true;
    now = at('2026-11-01T09:00:20');
    await r.tick(); await r.delivered();
    await assert.rejects(r.runNow(skip.id), /stopping/);
    now = at('2026-11-01T09:20:00'); // twenty minutes held: far past the slack of a tick
    await r.tick(); await r.delivered();
    assert.deepEqual([ai, sent], [[], []], 'nothing while held');
    closed = false;
    await r.tick(); await r.delivered();
    assert.deepEqual([ai, sent], [['saltar'], ['luego']]);
    assert.equal(r.view().routines[0]!.runs.at(-1)!.recovered, false);
  } finally { await r.flush(); await t.cleanup(); }
});

test('a scheduled message never goes twice: the clock and «Enviar ahora» at once send one; cancelling or editing it meanwhile is refused', async () => {
  const s = await setup();
  try {
    const x = await s.r.schedule('ses-1', 'recuérdame la factura', at('2026-11-01T10:00:00'));
    s.set('2026-11-01T10:00:05');
    const release = s.hold();
    const tick = s.r.tick();
    // Held by the send: marked once the tick reaches it, however long that takes.
    await until(() => s.r.view().scheduled[0]?.sending === true, 'the message marked as sending');
    await assert.rejects(s.r.sendScheduledNow(x.id), /sending/);
    await assert.rejects(s.r.cancelScheduled(x.id), /sending/);
    await assert.rejects(s.r.editScheduled(x.id, { text: 'otro' }), /sending/);
    // A second tick while it goes (the clock no longer waits for a send): its «sending» mark keeps it from going again.
    await tick;
    await s.r.tick();
    release();
    await s.r.delivered();
    assert.deepEqual(s.sent, [['ses-1', 'recuérdame la factura']]);
    assert.deepEqual(s.r.view().scheduled, []);
    // «Enviar ahora» first, the clock meanwhile.
    const y = await s.r.schedule('ses-1', 'segundo', at('2026-11-01T10:00:00'));
    const release2 = s.hold();
    // Answered once it is going out, not when it arrives.
    await s.r.sendScheduledNow(y.id);
    assert.equal(s.r.view().scheduled[0]!.sending, true);
    await new Promise((r) => setTimeout(r, 20));
    await s.r.tick();
    release2();
    await s.r.delivered();
    assert.deepEqual(s.sent.map((m) => m[1]), ['recuérdame la factura', 'segundo']);
  } finally { await s.cleanup(); }
});

test('a scheduled message that fails comes back with one more attempt; one left «sending» by a stop is tried again', async () => {
  const { readFile, writeFile } = await import('node:fs/promises');
  const { join } = await import('node:path');
  const s = await setup();
  try {
    const x = await s.r.schedule('ses-1', 'hola', at('2026-11-01T10:00:00'));
    s.set('2026-11-01T10:00:05');
    s.failSend('orphan');
    await s.r.tick(); await s.r.delivered();
    const back = s.r.view().scheduled[0]!;
    assert.deepEqual([back.id, back.attempts, back.lastError, back.sending], [x.id, 1, 'orphan', undefined]);
    await s.r.sendScheduledNow(x.id);
    await s.r.delivered();
    assert.deepEqual([s.r.view().scheduled[0]!.attempts, s.r.view().scheduled[0]!.lastError], [2, 'orphan']);
    s.failSend(null);
    // Battuta stopped halfway through a send: on disk it is still «sending».
    await s.r.flush();
    const f = JSON.parse(await readFile(join(s.dir, 'routines.json'), 'utf8'));
    f.scheduled[0].sending = true;
    f.scheduled[0].attempts = 0;
    await writeFile(join(s.dir, 'routines.json'), JSON.stringify(f));
    const again = new Routines({ home: s.dir, now: () => at('2026-11-01T10:01:00'), publish: () => {}, runAi: async () => 's', runScript: async () => ({ exitCode: 0, logPath: '/l', durationMs: 1 }), send: async (id, text) => { s.sent.push([id, text]); } });
    await again.load();
    const left = again.view().scheduled[0]!;
    assert.deepEqual([left.sending, left.attempts], [undefined, 1], 'one more attempt, as a failed send');
    await again.tick(); await again.delivered();
    assert.deepEqual(s.sent, [['ses-1', 'hola']]);
    await again.flush();
  } finally { await s.cleanup(); }
});

test('«Lanzar ahora» with a run still going (running or asking) needs a yes; with it, two runs', async () => {
  const s = await setup();
  try {
    const x = await s.r.add({ name: 'informe', projectPath: '/w', kind: 'ai', prompt: 'haz el informe', schedule: '0 9 * * *', missed: 'once', notify: 'problems' });
    const first = await s.r.runNow(x.id);
    await assert.rejects(s.r.runNow(x.id), (e: unknown) => e instanceof RunGoing && e.run.id === first.id && e.run.at === first.at);
    assert.equal(s.ai.length, 1, 'nothing started');
    // Waiting for an answer is still going.
    await s.r.onSession(first.sessionId!, { asks: 1, finished: false, ok: null, unseen: true });
    await assert.rejects(s.r.runNow(x.id), /running/);
    const second = await s.r.runNow(x.id, true);
    assert.notEqual(second.id, first.id);
    assert.equal(s.ai.length, 2);
    // Once both ended, it launches without asking.
    for (const sid of [first.sessionId!, second.sessionId!]) await s.r.onSession(sid, { asks: 0, finished: true, ok: true, unseen: false });
    await s.r.runNow(x.id);
    assert.equal(s.ai.length, 3);
  } finally { await s.cleanup(); }
});

test('due while the run before still goes: skipped, one row per streak with its counter; when it ends, the next runs', async () => {
  const s = await setup(at('2026-11-01T08:59:30'));
  try {
    const x = await s.r.add({ name: 'cada minuto', projectPath: '/w', kind: 'ai', prompt: 'mira', schedule: '* * * * *', missed: 'once', notify: 'problems' });
    s.set('2026-11-01T09:00:05');
    await s.r.tick(); await s.r.delivered();
    assert.equal(s.ai.length, 1);
    s.set('2026-11-01T09:01:05');
    await s.r.tick(); await s.r.delivered();
    // One card in Te toca for the streak (a run that asked and was set aside blocks it), not one per minute.
    const first = s.r.view().routines[0]!.runs[1]!;
    assert.deepEqual(s.r.view().attention.map((r) => r.id), [first.id], 'one card for the streak');
    await s.r.markSeen(first.id, true);
    for (const t of ['09:02:05', '09:03:05']) { s.set(`2026-11-01T${t}`); await s.r.tick(); await s.r.delivered(); }
    assert.deepEqual(s.r.view().attention, [], 'later skips only count: no card comes back');
    assert.equal(s.ai.length, 1, 'none stacked');
    let runs = s.r.view().routines[0]!.runs;
    assert.deepEqual(runs.map((r) => r.status), ['running', 'skipped']);
    const skip = runs[1]!;
    assert.deepEqual([skip.skipped, skip.skippedFor, skip.skippedSession, skip.lastSkipAt], [3, runs[0]!.id, 's-1', at('2026-11-01T09:03:05')]);
    // It ends: the next due one runs as always; a new streak would get a new row.
    await s.r.onSession('s-1', { asks: 0, finished: true, ok: true, unseen: false });
    s.set('2026-11-01T09:04:05');
    await s.r.tick(); await s.r.delivered();
    assert.equal(s.ai.length, 2);
    s.set('2026-11-01T09:05:05');
    await s.r.tick(); await s.r.delivered();
    runs = s.r.view().routines[0]!.runs;
    assert.deepEqual(runs.map((r) => [r.status, r.skipped ?? null]), [['ok', null], ['skipped', 3], ['running', null], ['skipped', 1]]);
    void x;
  } finally { await s.cleanup(); }
});

test('a scheduled send that hangs never keeps a routine from starting, nor goes twice meanwhile', async () => {
  const s = await setup();
  try {
    await s.r.add({ name: 'informe', projectPath: '/w', kind: 'ai', prompt: 'x', schedule: '0 9 * * *', missed: 'once', notify: 'problems' });
    await s.r.schedule('ses-1', 'recuérdame', at('2026-11-01T09:00:00'));
    s.set('2026-11-01T09:00:05');
    const release = s.hold();
    await s.r.tick();
    assert.deepEqual(s.ai, ['informe'], 'the routine started while the send hangs');
    assert.equal(s.r.view().scheduled[0]!.sending, true);
    s.set('2026-11-01T09:00:35');
    await s.r.tick();
    release();
    await s.r.delivered();
    assert.deepEqual(s.sent, [['ses-1', 'recuérdame']]);
    assert.deepEqual(s.r.view().scheduled, []);
  } finally { await s.cleanup(); }
});

test('a scheduled send that never comes back counts as a failed attempt after its time limit; it is not sent again while the late one is under way', async () => {
  assert.equal(SEND_TIMEOUT_MS, 120_000, 'long enough to resume a closed session');
  const t = await tempDir();
  const now = at('2026-11-01T10:00:05');
  /**
   * The time limit of a send, and of the wait for the late one after it: long enough that the test's
   * own steps between them fit on a busy machine (150 ms did not always).
   */
  const limit = 1500;
  /** Each send, released (or failed) when the test says: one that gets there late. */
  const sends: { text: string; ok: () => void; fail: () => void }[] = [];
  const r = new Routines({
    home: t.dir, now: () => now, publish: () => {}, sendTimeoutMs: limit,
    runAi: async () => 's', runScript: async () => ({ exitCode: 0, logPath: '/log', durationMs: 1 }),
    send: (_, text) => new Promise<void>((ok, no) => { sends.push({ text, ok, fail: () => no(new Error('boom')) }); }),
  });
  const wait = (ms: number) => new Promise((res) => setTimeout(res, ms));
  const row = () => { const x = r.view().scheduled[0]; return x ? [x.sending ?? false, x.attempts, x.lastError ?? null] : null; };
  /** The late sends Routines still waits for: settled ones leave it (waited for, not a fixed pause). */
  const lateLeft = () => (r as unknown as { lateSends: Map<string, unknown> }).lateSends.size;
  try {
    await r.load();
    const x = await r.schedule('ses-1', 'recuérdame', at('2026-11-01T10:00:00'));
    await r.tick();
    assert.equal(r.view().scheduled[0]!.sending, true);
    await r.delivered();
    assert.deepEqual(row(), [false, 1, 'timeout'], 'no longer «sending»: it can be cancelled or edited');
    // The late send is still under way: neither the clock nor «Enviar ahora» sends it again.
    await r.tick(); await r.delivered();
    await assert.rejects(r.sendScheduledNow(x.id), /sending/);
    assert.equal(sends.length, 1, 'never two sends at once');
    // It gets there after all: the message is done, with no duplicate.
    sends[0]!.ok();
    await until(() => lateLeft() === 0 && row() === null, 'the late send settled');
    assert.equal(row(), null);

    // One whose late send fails: tried again once that one has settled.
    await r.schedule('ses-1', 'otra', at('2026-11-01T10:00:00'));
    await r.tick(); await r.delivered();
    sends[1]!.fail();
    await until(() => lateLeft() === 0, 'the late send settled');
    assert.deepEqual(row(), [false, 1, 'timeout']);
    await r.tick(); await r.delivered();
    assert.equal(sends.length, 3, 'tried again');
    assert.deepEqual(row(), [false, 2, 'timeout']);
    // One that never settles is waited for one more time limit, then tried again: never stuck.
    await r.tick(); await r.delivered();
    assert.equal(sends.length, 3);
    await wait(limit * 2);
    await r.tick(); await r.delivered();
    assert.equal(sends.length, 4);
    assert.deepEqual(row(), [false, 3, 'timeout'], 'the third try is the last: it waits in Te toca');
    // Edited meanwhile: a late arrival of the old text does not take the new one away.
    await r.editScheduled(r.view().scheduled[0]!.id, { text: 'cambiado' });
    sends[3]!.ok();
    await until(() => lateLeft() === 0, 'the late send settled');
    assert.equal(r.view().scheduled[0]!.text, 'cambiado');
    // «Enviar ahora» is answered once it is going out; how it ends shows in the row.
    await r.sendScheduledNow(r.view().scheduled[0]!.id);
    assert.equal(r.view().scheduled[0]!.sending, true);
    await r.delivered();
    assert.deepEqual(row(), [false, 1, 'timeout']);
  } finally { await r.flush(); await t.cleanup(); }
});

test('the skipped card goes once the run it waited for ends, or when the routine starts a new run', async () => {
  const s = await setup(at('2026-11-01T08:59:30'));
  try {
    const x = await s.r.add({ name: 'cada minuto', projectPath: '/w', kind: 'ai', prompt: 'mira', schedule: '* * * * *', missed: 'once', notify: 'problems' });
    s.set('2026-11-01T09:00:05');
    await s.r.tick(); await s.r.delivered();
    s.set('2026-11-01T09:01:05');
    await s.r.tick(); await s.r.delivered();
    assert.equal(s.r.view().attention.length, 1, 'the card of the streak');
    // The run it waited for ends: the card goes.
    await s.r.onSession('s-1', { asks: 0, finished: true, ok: true, unseen: false });
    assert.deepEqual(s.r.view().attention, []);
    // A new streak, then «Lanzar otra»: the new run takes the card away too.
    s.set('2026-11-01T09:02:05');
    await s.r.tick(); await s.r.delivered();
    s.set('2026-11-01T09:03:05');
    await s.r.tick(); await s.r.delivered();
    assert.equal(s.r.view().attention.length, 1);
    await s.r.runNow(x.id, true);
    assert.deepEqual(s.r.view().attention, []);
  } finally { await s.cleanup(); }
});

test('the view says, from the server clock, when a paused routine would run and when a proposal first runs', async () => {
  const s = await setup(at('2026-11-02T08:00:00'));
  try {
    const x = await s.r.add({ name: 'pausada', projectPath: '/w', kind: 'ai', prompt: 'p', schedule: '30 9 * * 1,4', missed: 'once', notify: 'problems' });
    await s.r.update(x.id, { paused: true });
    const v = s.r.view().routines.find((r) => r.id === x.id)!;
    assert.equal(v.next, null, 'paused: no next');
    assert.equal(v.upcoming, at('2026-11-02T09:30:00'), 'the hour it would run, worked out here');
    const p = await s.r.propose('ses', '/w', { name: 'nueva', kind: 'ai', schedule: '0 9 * * 4', prompt: 'p' });
    assert.notEqual(typeof p, 'string');
    assert.equal(s.r.view().proposals.find((q) => q.id === (p as { id: string }).id)!.first, at('2026-11-05T09:00:00'));
  } finally { await s.cleanup(); }
});

test('a schedule changed by hand: on time in the usual case; held by the limit or the closing, the new schedule rules when it is let go', async () => {
  const t = await tempDir();
  let now = at('2026-11-01T08:00:00');
  let limited: number | null = null;
  let closed = false;
  const ai: string[] = [];
  const r = new Routines({
    home: t.dir, now: () => now, publish: () => {}, limitedUntil: () => limited, closedToNew: () => closed,
    runAi: async (x) => { ai.push(x.name); return `s-${ai.length}`; },
    runScript: async () => ({ exitCode: 0, logPath: '', durationMs: 1 }),
    send: async () => {},
  });
  try {
    await r.load();
    const once = await r.add({ name: 'una', projectPath: '/w', kind: 'ai', prompt: 'x', schedule: '0 20 * * *', missed: 'once', notify: 'problems' });
    const skip = await r.add({ name: 'salta', projectPath: '/w', kind: 'ai', prompt: 'x', schedule: '0 20 * * *', missed: 'skip', notify: 'problems' });
    await r.tick(); await r.delivered();
    // The usual case: changed to a time that has just passed within the tick's window, it runs on time.
    now = at('2026-11-01T09:00:10');
    await r.update(once.id, { schedule: '0 9 * * *' });
    await r.tick(); await r.delivered();
    assert.deepEqual(ai, ['una']);
    assert.equal(r.view().routines.find((x) => x.id === once.id)!.runs.at(-1)!.recovered, false, 'on time, not «recuperada»');
    await r.onSession('s-1', { asks: 0, finished: true, ok: true, unseen: false });
    // Held by the plan limit for an hour; meanwhile both move to 10:00. When it ends: the new
    // schedule's 10:00 run, «recuperada» for one, skipped for the other, as each says.
    limited = at('2026-11-02T11:00:00');
    now = at('2026-11-02T09:30:00');
    await r.tick(); await r.delivered();
    await r.update(once.id, { schedule: '0 10 * * *' });
    await r.update(skip.id, { schedule: '0 10 * * *' });
    now = at('2026-11-02T11:00:30');
    limited = null;
    await r.tick(); await r.delivered();
    assert.deepEqual(ai, ['una', 'una'], 'the one that skips does not run');
    assert.equal(r.view().routines.find((x) => x.id === once.id)!.runs.at(-1)!.recovered, true);
    await r.onSession('s-2', { asks: 0, finished: true, ok: true, unseen: false });
    // Held by the closing (a deploy); changed to a time inside the hold: on time when it reopens, even «skip».
    await r.tick(); await r.delivered();
    closed = true;
    now = at('2026-11-03T09:00:00');
    await r.tick(); await r.delivered();
    await r.update(skip.id, { schedule: '15 9 * * *' });
    now = at('2026-11-03T09:30:00');
    await r.tick(); await r.delivered();
    closed = false;
    await r.tick(); await r.delivered();
    assert.deepEqual(ai, ['una', 'una', 'salta']);
    assert.equal(r.view().routines.find((x) => x.id === skip.id)!.runs.at(-1)!.recovered, false);
    // The same schedule sent again (a proposal that changes it, or «Deshacer») changes nothing.
    const before = r.view().routines.find((x) => x.id === skip.id)!.lastCheck;
    await r.update(skip.id, { schedule: '15 9 * * *' });
    assert.equal(r.view().routines.find((x) => x.id === skip.id)!.lastCheck, before);
  } finally { await r.flush(); await t.cleanup(); }
});

test('a change whose routine is gone is refused and no new one takes its place', async () => {
  const s = await setup();
  try {
    const made = await s.r.add({ name: 'informe', projectPath: '/w', kind: 'ai', prompt: 'hazlo', schedule: '0 9 * * *', missed: 'once', notify: 'problems' });
    await s.r.remove(made.id);
    const page = {
      id: 'page', sessionId: '', projectPath: '/w', createdAt: 1,
      draft: { name: 'informe', kind: 'ai' as const, schedule: '0 9 * * *', prompt: 'hazlo', replaces: made.id },
    };
    await assert.rejects(() => s.r.acceptDraft(page, {}), /not-found/);
    assert.equal(s.r.view().routines.length, 0, 'nothing was inserted in its place');
  } finally { await s.cleanup(); }
});

test('Claude’s plan holds a routine only when Claude Code runs it with a Claude model: OpenCode, or another provider’s default, goes', async () => {
  const t = await tempDir();
  let now = at('2026-11-01T08:59:00');
  const limited = at('2026-11-01T10:00:00');
  const ai: string[] = [];
  const r = new Routines({
    home: t.dir, now: () => now, publish: () => {}, limitedUntil: () => limited,
    // The default of the moment is another provider's, served by both assistants.
    defaultModel: () => 'ollama-cloud/gpt-oss:120b',
    runAi: async (x) => { ai.push(x.name); return `s-${ai.length}`; },
    runScript: async () => ({ exitCode: 0, logPath: '', durationMs: 1 }),
    send: async () => {},
  });
  try {
    await r.load();
    const base = { projectPath: '/w', kind: 'ai' as const, prompt: 'x', schedule: '0 9 * * *', missed: 'skip' as const, notify: 'problems' as const };
    await r.add({ ...base, name: 'claude-code' });
    await r.add({ ...base, name: 'claude-code-modelo', model: 'sonnet' });
    await r.add({ ...base, name: 'opencode-libre', assistant: 'opencode' });
    await r.add({ ...base, name: 'plantilla-otro', template: 'informe' });
    now = at('2026-11-01T09:00:20');
    await r.tick();
    assert.deepEqual(ai.sort(), ['claude-code', 'opencode-libre', 'plantilla-otro'], 'only Claude Code with a Claude model waits');
  } finally { await r.flush(); await t.cleanup(); }
});

test('a template of Claude Code with no default of another provider runs on Claude: held by the plan limit', async () => {
  const t = await tempDir();
  let now = at('2026-11-01T08:59:00');
  const limited = at('2026-11-01T10:00:00');
  const ai: string[] = [];
  const r = new Routines({
    home: t.dir, now: () => now, publish: () => {}, limitedUntil: () => limited,
    defaultModel: () => undefined,
    runAi: async (x) => { ai.push(x.name); return 's-1'; },
    runScript: async () => ({ exitCode: 0, logPath: '', durationMs: 1 }),
    send: async () => {},
  });
  try {
    await r.load();
    await r.add({ projectPath: '/w', kind: 'ai', prompt: 'x', schedule: '0 9 * * *', missed: 'skip', notify: 'problems', name: 'plantilla', template: 'informe' });
    now = at('2026-11-01T09:00:20');
    await r.tick();
    assert.deepEqual(ai, []);
  } finally { await r.flush(); await t.cleanup(); }
});

test('a slow start (a big worktree) does not make the next routines late: they start at their time, not «recuperada» nor skipped', async () => {
  const t = await tempDir();
  let now = at('2026-11-01T08:59:00');
  const ai: { name: string; at: number }[] = [];
  const worktrees: string[] = [];
  let finish: (p: string) => void = () => {};
  const r = new Routines({
    home: t.dir, now: () => now, publish: () => {},
    runAi: async (x) => { ai.push({ name: x.name, at: now }); return `s-${ai.length}`; },
    runScript: async () => ({ exitCode: 0, logPath: '', durationMs: 1 }),
    newWorktree: (x) => { worktrees.push(x.name); return new Promise<string>((res) => { finish = res; }); },
    send: async () => {},
  });
  try {
    await r.load();
    const base = { projectPath: '/w', kind: 'ai' as const, prompt: 'x', notify: 'problems' as const };
    await r.add({ ...base, name: 'lenta', schedule: '0 9 * * *', missed: 'once', where: 'worktree' });
    await r.add({ ...base, name: 'salta', schedule: '1 9 * * *', missed: 'skip' });
    await r.add({ ...base, name: 'una-vez', schedule: '2 9 * * *', missed: 'once' });
    now = at('2026-11-01T09:00:20');
    const first = r.tick();
    await until(() => worktrees.length > 0, 'its worktree is being made');
    // The tick itself is over (its save written): only the start it launched is still pending.
    await r.flush();
    assert.deepEqual(worktrees, ['lenta'], 'its worktree is being made');
    // The clock's next ticks while that worktree is still being made, more than 90 s later.
    now = at('2026-11-01T09:01:20');
    await r.tick();
    now = at('2026-11-01T09:02:20');
    await r.tick();
    assert.deepEqual(ai, [{ name: 'salta', at: at('2026-11-01T09:01:20') }, { name: 'una-vez', at: at('2026-11-01T09:02:20') }]);
    assert.ok(r.view().routines.flatMap((x) => x.runs).every((y) => !y.recovered), 'none «recuperada»');
    finish('/w/.claude/worktrees/lenta');
    await first;
    assert.deepEqual(ai.map((x) => x.name), ['salta', 'una-vez', 'lenta']);
  } finally { await r.flush(); await t.cleanup(); }
});

test('a tick while a start is still pending never starts that routine again: its next due is a skipped row', async () => {
  const t = await tempDir();
  let now = at('2026-11-01T08:59:00');
  const worktrees: string[] = [];
  let finish: (p: string) => void = () => {};
  const r = new Routines({
    home: t.dir, now: () => now, publish: () => {},
    runAi: async () => 's-1',
    runScript: async () => ({ exitCode: 0, logPath: '', durationMs: 1 }),
    newWorktree: () => { worktrees.push('x'); return new Promise<string>((res) => { finish = res; }); },
    send: async () => {},
  });
  try {
    await r.load();
    await r.add({ projectPath: '/w', kind: 'ai', prompt: 'x', notify: 'problems', name: 'cada-minuto', schedule: '* * * * *', missed: 'once', where: 'worktree' });
    now = at('2026-11-01T09:00:20');
    const first = r.tick();
    await until(() => worktrees.length > 0, 'its worktree is being made');
    // The tick itself is over (its save written): only the start it launched is still pending.
    await r.flush();
    now = at('2026-11-01T09:00:50');
    await r.tick();
    now = at('2026-11-01T09:01:20');
    await r.tick();
    assert.equal(worktrees.length, 1, 'started once');
    assert.deepEqual(r.view().routines[0]!.runs.map((x) => x.status), ['running', 'skipped']);
    finish('/w/.claude/worktrees/x');
    await first;
  } finally { await r.flush(); await t.cleanup(); }
});
