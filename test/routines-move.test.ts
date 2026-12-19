import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Routines } from '../src/core/routines.ts';
import type { CodeView } from '../src/core/routine-code.ts';
import { tempDir } from './helpers.ts';

/**
 * A routine that changes project (spec 6, «Rutinas»): the same routine, with its id and its runs, in
 * another of the person's projects. A script's code is bound again there, as with a new command: the
 * person's save or accepted proposal is the approval. A flow does not move, nor does any routine to a
 * forbidden place.
 */

const at = (s: string) => new Date(s).getTime();

async function setup() {
  const t = await tempDir();
  let now = at('2026-11-01T08:59:00');
  const ran: { name: string; cwd: string }[] = [];
  const code: Record<string, CodeView | { error: string }> = {};
  const r = new Routines({
    home: t.dir, now: () => now, publish: () => {}, send: async () => {},
    runAi: async (x, _runId, cwd) => { ran.push({ name: x.name, cwd: cwd ?? x.projectPath }); return 's'; },
    runScript: async (x, _runId, cwd) => { ran.push({ name: x.name, cwd }); return { exitCode: 0, logPath: '/log', durationMs: 5 }; },
    codeOf: async (_x, cwd) => code[cwd] ?? { print: 'vacío', files: [] },
    placeForbidden: async (p) => p.startsWith('/secret'),
  });
  await r.load();
  return { r, ran, code, set: (s: string) => { now = at(s); }, cleanup: async () => { await r.flush(); await t.cleanup(); } };
}

const script = { name: 'informe', projectPath: '/a', kind: 'script' as const, command: ['node', '/b/tools/x.mjs'], schedule: '0 9 * * *', missed: 'once' as const, notify: 'problems' as const };

test('a script routine moved to another project keeps its id and runs, is bound to its code there, and its next run starts there', async () => {
  const s = await setup();
  try {
    // In A its file is outside the project: the code cannot be watched, and the run fails.
    s.code['/a'] = { error: 'outside-code' };
    s.code['/b'] = { print: 'b1' };
    const made = await s.r.add(script);
    s.set('2026-11-01T09:00:10');
    await s.r.tick(); await s.r.delivered();
    const failed = s.r.view().routines[0]!.runs.at(-1)!;
    assert.deepEqual([failed.status, failed.error], ['failed', 'outside-code']);
    assert.deepEqual(s.ran, []);

    await s.r.update(made.id, { projectPath: '/b' });
    const moved = s.r.view().routines;
    assert.equal(moved.length, 1, 'never a second routine');
    assert.deepEqual([moved[0]!.id, moved[0]!.projectPath, moved[0]!.runs.length], [made.id, '/b', 1], 'the same routine, its history with it');

    s.set('2026-11-02T09:00:10');
    await s.r.tick(); await s.r.delivered();
    assert.deepEqual(s.ran, [{ name: 'informe', cwd: '/b' }], 'bound to its code in B: it runs there');
    assert.equal(s.r.view().routines[0]!.runs.at(-1)!.status, 'ok');
  } finally { await s.cleanup(); }
});

test('moving forgets what a refused worktree run found, and the same project is no move', async () => {
  const s = await setup();
  try {
    s.code['/a'] = { print: 'a1' };
    s.code['/b'] = { print: 'b1' };
    const made = await s.r.add({ ...script, where: 'worktree' as const });
    // What a refused run found in its worktree, kept for the card: it belongs to A's code.
    const kept = (s.r as unknown as { routines: { codeSeen?: unknown }[] }).routines[0]!;
    kept.codeSeen = { print: 'seen' };
    await s.r.update(made.id, { projectPath: '/a' });
    assert.deepEqual(kept.codeSeen, { print: 'seen' }, 'the same project: nothing bound again');
    await s.r.update(made.id, { projectPath: '/b' });
    const now = (s.r as unknown as { routines: { codeSeen?: unknown; code?: { print: string } }[] }).routines[0]!;
    assert.equal(now.codeSeen, undefined);
    assert.equal(now.code?.print, 'b1', 'bound to B\'s code');
  } finally { await s.cleanup(); }
});

test('an AI routine moved: its next run opens in the new project', async () => {
  const s = await setup();
  try {
    const made = await s.r.add({ name: 'resumen', projectPath: '/a', kind: 'ai', prompt: 'resume', schedule: '0 9 * * *', missed: 'once', notify: 'problems' });
    await s.r.update(made.id, { projectPath: '/b' });
    s.set('2026-11-01T09:00:10');
    await s.r.tick(); await s.r.delivered();
    assert.deepEqual(s.ran, [{ name: 'resumen', cwd: '/b' }]);
  } finally { await s.cleanup(); }
});

test('never to a forbidden place, and never a flow', async () => {
  const s = await setup();
  try {
    const made = await s.r.add(script);
    await assert.rejects(s.r.update(made.id, { projectPath: '/secret/x' }), /forbidden/);
    assert.equal(s.r.view().routines[0]!.projectPath, '/a', 'it stays where it was');
    const flow = await s.r.add({ name: 'flujo', projectPath: '/a', kind: 'flow', flow: { name: 'facturas', version: 'a'.repeat(64) }, schedule: '0 9 * * *', missed: 'once', notify: 'problems' });
    await assert.rejects(s.r.update(flow.id, { projectPath: '/b' }), /flow-moves/);
  } finally { await s.cleanup(); }
});

test('«Crear» on a change that names another project moves the routine; one that names its own changes nothing else', async () => {
  const s = await setup();
  try {
    s.code['/a'] = { print: 'a1' };
    s.code['/b'] = { print: 'b1' };
    const made = await s.r.add(script);
    // The session works in A, where the routine is: it proposes the same routine in B.
    const same = await s.r.propose('s1', '/a', { ...script, replaces: made.id, projectPath: '/a' });
    assert.ok(typeof same !== 'string');
    await s.r.accept(same.id);
    assert.equal(s.r.view().routines[0]!.projectPath, '/a');
    const p = await s.r.propose('s1', '/a', { ...script, replaces: made.id, projectPath: '/b' });
    assert.ok(typeof p !== 'string', String(p));
    const r = await s.r.accept(p.id);
    assert.deepEqual([r.id, r.projectPath], [made.id, '/b']);
    assert.equal(s.r.view().routines.length, 1);
    // To a forbidden place: refused when proposed, and a flow never carries one.
    assert.equal(await s.r.propose('s1', '/b', { ...script, replaces: made.id, projectPath: '/secret/x' }), 'forbidden');
    assert.equal(await s.r.checkDraft('/b', { name: 'f', kind: 'flow', flujo: 'facturas', schedule: '0 9 * * *', projectPath: '/a' }), 'invalid');
  } finally { await s.cleanup(); }
});
