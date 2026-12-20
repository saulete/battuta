import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Routines } from '../src/core/routines.ts';
import type { CodeView } from '../src/core/routine-code.ts';
import { tempDir } from './helpers.ts';

/**
 * A routine that changes project (spec 6, «Rutinas»): the same routine, with its id and its runs, in
 * another of the person's projects. A script's code is bound there only by an accepted proposal whose
 * card said «Pasa al proyecto …»; moved by hand (Ajustes, «Deshacer», a save without a proposal), it
 * binds nothing and its first run there asks for the card. A flow does not move, nor does any routine
 * to a forbidden place.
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

test('a script routine moved by hand keeps its id and runs, binds nothing, and its first run there asks for the card', async () => {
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
    assert.deepEqual(s.ran, [], 'nothing approved in B');
    assert.equal(s.r.view().routines[0]!.runs.at(-1)!.error, 'code-unapproved');
    const card = await s.r.codeCard(made.id);
    assert.ok('print' in card && card.print === 'b1', 'the card shows B\'s code');
    await s.r.approveCode(made.id, card.print);
    s.set('2026-11-03T09:00:10');
    await s.r.tick(); await s.r.delivered();
    assert.deepEqual(s.ran, [{ name: 'informe', cwd: '/b' }], 'after «Permitir» it runs there');
    assert.equal(s.r.view().routines[0]!.runs.at(-1)!.status, 'ok');
  } finally { await s.cleanup(); }
});

test('moving by hand forgets the approval and what a refused worktree run found, and the same project is no move', async () => {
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
    assert.equal(now.code, undefined, 'nothing bound by a move by hand');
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
    const inner = (s.r as unknown as { routines: { code?: { print: string } }[] }).routines[0]!;
    assert.equal(inner.code?.print, 'b1', 'the accepted card is the approval: bound to B\'s code');
    assert.equal(s.r.view().routines.length, 1);
    // To a forbidden place: refused when proposed, and a flow never carries one.
    assert.equal(await s.r.propose('s1', '/b', { ...script, replaces: made.id, projectPath: '/secret/x' }), 'forbidden');
    assert.equal(await s.r.checkDraft('/b', { name: 'f', kind: 'flow', flujo: 'facturas', schedule: '0 9 * * *', projectPath: '/a' }), 'invalid');
  } finally { await s.cleanup(); }
});

test('moved by hand and back (A→B→A): a changed code waiting in Te toca is never approved by the moves', async () => {
  const s = await setup();
  try {
    s.code['/a'] = { print: 'a1' };
    s.code['/b'] = { print: 'b1' };
    const made = await s.r.add({ ...script, command: ['node', 'x.mjs'] });
    s.code['/a'] = { print: 'a2-changed' };
    s.set('2026-11-01T09:00:10');
    await s.r.tick(); await s.r.delivered();
    assert.equal(s.r.view().routines[0]!.runs.at(-1)!.error, 'code-changed');
    // Ajustes › Proyecto to B, then «Deshacer»: two moves by hand, no card seen.
    await s.r.update(made.id, { projectPath: '/b' });
    await s.r.update(made.id, { projectPath: '/a' });
    s.set('2026-11-02T09:00:10');
    await s.r.tick(); await s.r.delivered();
    const run = s.r.view().routines[0]!.runs.at(-1)!;
    assert.deepEqual([run.status, run.error], ['failed', 'code-unapproved'], 'it asks for the card');
    assert.deepEqual(s.ran, [], 'the changed code never ran');
    // «Permitir» on the card binds it, and the next run goes.
    const card = await s.r.codeCard(made.id);
    assert.ok('print' in card);
    await s.r.approveCode(made.id, card.print);
    s.set('2026-11-03T09:00:10');
    await s.r.tick(); await s.r.delivered();
    assert.deepEqual(s.ran, [{ name: 'informe', cwd: '/a' }]);
  } finally { await s.cleanup(); }
});

test('a run keeps the project it ran in: an AI run that ends after a move looks for what it left there', async () => {
  const t = await tempDir();
  let now = at('2026-11-01T08:59:00');
  const looked: string[] = [];
  const r = new Routines({
    home: t.dir, now: () => now, publish: () => {}, send: async () => {},
    runAi: async () => 's1',
    runScript: async () => ({ exitCode: 0, logPath: '/log', durationMs: 5 }),
    results: async (x) => { looked.push(x.cwd); return { files: [], partial: false }; },
  });
  await r.load();
  try {
    const made = await r.add({ name: 'resumen', projectPath: '/a', kind: 'ai', prompt: 'resume', schedule: '0 9 * * *', missed: 'once', notify: 'problems' });
    now = at('2026-11-01T09:00:10');
    await r.tick(); await r.delivered();
    assert.equal(r.view().routines[0]!.runs.at(-1)!.projectPath, '/a', 'kept with the run');
    await r.update(made.id, { projectPath: '/b' });
    await r.onSession('s1', { asks: 0, finished: true, ok: true, unseen: false, ended: false });
    await r.looked('s1');
    assert.deepEqual(looked, ['/a']);
    assert.equal(r.view().routines[0]!.runs.at(-1)!.projectPath, '/a', 'still A after the move');
  } finally { await r.flush(); await t.cleanup(); }
});

test('a move only as a change of a routine: the core refuses projectPath without replaces, and a stored proposal like that makes nothing', async () => {
  const s = await setup();
  try {
    const made = await s.r.add(script);
    assert.equal(await s.r.checkDraft('/a', { ...script, projectPath: '/b' }), 'move-needs-routine');
    assert.equal(await s.r.propose('s1', '/a', { ...script, projectPath: '/b' }), 'move-needs-routine');
    // One written by a version from before the check: «Crear» refuses it, never a new routine in A.
    const inner = s.r as unknown as { proposals: unknown[] };
    inner.proposals.push({ id: 'old', sessionId: 's1', projectPath: '/a', createdAt: 0, draft: { ...script, name: 'otra', projectPath: '/b' } });
    await assert.rejects(s.r.accept('old'), /not-found/);
    assert.deepEqual(s.r.view().routines.map((x) => [x.id, x.projectPath]), [[made.id, '/a']]);
  } finally { await s.cleanup(); }
});
