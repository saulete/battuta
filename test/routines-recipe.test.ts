import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { Routines, routineRecipe, type Routine } from '../src/core/routines.ts';
import { tempDir } from './helpers.ts';

const at = (s: string) => new Date(s).getTime();

/** Routines with the recipe check of wiring as a stub: what it says for each routine. */
async function setup(check: (r: Routine) => { error: string; missing?: string[] } | null, file?: unknown) {
  const t = await tempDir();
  if (file) await writeFile(join(t.dir, 'routines.json'), JSON.stringify(file));
  let now = at('2026-11-02T08:59:00');
  const ai: { name: string; recipe: unknown }[] = [];
  const worktrees: string[] = [];
  const r = new Routines({
    home: t.dir, now: () => now, publish: () => {},
    runAi: async (x) => { ai.push({ name: x.name, recipe: x.recipe }); return `s-${ai.length}`; },
    runScript: async () => ({ exitCode: 0, logPath: '/log', durationMs: 1 }),
    newWorktree: async (x) => { worktrees.push(x.name); return '/w/wt'; },
    send: async () => {},
    check: async (x) => check(x),
  });
  await r.load();
  return { ...t, r, ai, worktrees, set: (s: string) => { now = at(s); }, cleanup: async () => { await r.flush(); await t.cleanup(); } };
}

test('a routine with a recipe runs as any other while its values fit the form', async () => {
  const s = await setup(() => null);
  try {
    await s.r.add({ name: 'informe', projectPath: '/w', kind: 'ai', schedule: '0 9 * * *', missed: 'once', notify: 'problems', recipe: { name: 'informe-semanal', values: { equipo: 'Ventas' }, attachments: ['ventas'], indications: 'corto' } });
    s.set('2026-11-02T09:00:20');
    await s.r.tick();
    assert.deepEqual(s.ai, [{ name: 'informe', recipe: { name: 'informe-semanal', values: { equipo: 'Ventas' }, attachments: ['ventas'], indications: 'corto' } }]);
    assert.equal(s.r.view().routines[0]!.runs[0]!.status, 'running');
  } finally { await s.cleanup(); }
});

test('a required field missing at run time: the run does not start (no session, no worktree) and waits in Te toca saying which', async () => {
  const s = await setup((r) => (routineRecipe(r) ? { error: 'recipe-missing', missing: ['Cliente'] } : null));
  try {
    const x = await s.r.add({ name: 'contratos', projectPath: '/w', kind: 'ai', schedule: '0 9 * * *', missed: 'once', notify: 'problems', where: 'worktree', recipe: { name: 'revisar-contrato', values: {} } });
    s.set('2026-11-02T09:00:20');
    await s.r.tick();
    assert.deepEqual(s.ai, []);
    assert.deepEqual(s.worktrees, [], 'checked before the worktree is made');
    const run = s.r.view().routines[0]!.runs[0]!;
    assert.deepEqual([run.status, run.error, run.missing, run.sessionId], ['failed', 'recipe-missing', ['Cliente'], undefined]);
    assert.ok(s.r.view().attention.some((a) => a.id === run.id), 'in Te toca');
    // «Lanzar ahora» says the same.
    const now = await s.r.runNow(x.id);
    assert.equal(now.error, 'recipe-missing');
    // A routine without a recipe is not asked about.
    await s.r.add({ name: 'normal', projectPath: '/w', kind: 'ai', prompt: 'x', schedule: '0 10 * * *', missed: 'once', notify: 'problems' });
    s.set('2026-11-02T10:00:20');
    await s.r.tick();
    assert.deepEqual((s.ai as { name: string }[]).map((a) => a.name), ['normal']);
  } finally { await s.cleanup(); }
});

test('an old routines.json loads unchanged, and a recipe ref this version cannot read never fails the load', async () => {
  const old = {
    version: 1,
    routines: [
      { id: 'r1', name: 'de antes', projectPath: '/w', kind: 'ai', prompt: 'haz algo', schedule: '0 9 * * *', missed: 'once', notify: 'problems', paused: false, createdAt: 1, lastCheck: 1 },
      { id: 'r2', name: 'rara', projectPath: '/w', kind: 'ai', schedule: '0 9 * * *', missed: 'once', notify: 'problems', paused: false, createdAt: 1, lastCheck: 1, recipe: { from: 'a newer Battuta', name: 7 } },
    ],
    runs: [], scheduled: [], proposals: [], broken: [],
  };
  const s = await setup((r) => (r.recipe !== undefined && !routineRecipe(r) ? { error: 'recipe-unknown' } : null), old);
  try {
    const v = s.r.view().routines;
    assert.deepEqual(v.map((r) => r.id), ['r1', 'r2'], 'both kept: nothing set aside as broken');
    assert.equal(v[0]!.recipe, undefined);
    assert.deepEqual(v[1]!.recipe, { from: 'a newer Battuta', name: 7 }, 'kept as written');
    assert.equal(routineRecipe(v[1] as Routine), null);
    s.set('2026-11-02T09:00:20');
    await s.r.tick();
    assert.deepEqual(s.ai.map((a: { name: string }) => a.name), ['de antes']);
    const failed = s.r.view().routines[1]!.runs[0]!;
    assert.deepEqual([failed.status, failed.error], ['failed', 'recipe-unknown']);
    await s.r.flush();
    const saved = JSON.parse(await readFile(join(s.dir, 'routines.json'), 'utf8'));
    assert.deepEqual(saved.routines[1].recipe, { from: 'a newer Battuta', name: 7 }, 'written back untouched');
    assert.deepEqual(saved.broken, []);
  } finally { await s.cleanup(); }
});

test('what a run lacks is kept within the run\'s limits, so the run survives a restart', async () => {
  const long = `carpeta/${'x'.repeat(400)}`;
  const s = await setup(() => ({ error: 'recipe-missing', missing: [long, ...Array.from({ length: 60 }, (_, i) => `f${i}`)] }));
  try {
    await s.r.add({ name: 'larga', projectPath: '/w', kind: 'ai', schedule: '0 9 * * *', missed: 'once', notify: 'problems', recipe: { name: 'r', attachments: [{ path: long, folder: true }] } });
    const run = await s.r.runNow(s.r.view().routines[0]!.id);
    assert.equal(run.missing!.length, 50);
    assert.equal(run.missing![0]!.length, 200);
    await s.r.flush();
    const again = new Routines({ home: s.dir, publish: () => {}, runAi: async () => 's', runScript: async () => ({ exitCode: 0, logPath: '/l', durationMs: 1 }), send: async () => {} });
    await again.load();
    assert.deepEqual(again.view().routines[0]!.runs.map((x) => x.error), ['recipe-missing'], 'the run is still there after a restart');
    await again.flush();
    assert.deepEqual(JSON.parse(await readFile(join(s.dir, 'routines.json'), 'utf8')).broken, []);
  } finally { await s.cleanup(); }
});

test('propose_routine with a recipe needs no prompt; «Crear» keeps the values filled on the card', async () => {
  const s = await setup(() => null);
  try {
    assert.equal(await s.r.propose('s1', '/w', { name: 'x', kind: 'ai', schedule: '0 9 * * 1' }), 'needs-prompt');
    assert.equal(await s.r.propose('s1', '/w', { name: 'x', kind: 'script', schedule: '0 9 * * 1', command: ['ls'], recipe: { name: 'informe' } }), 'invalid');
    const p = await s.r.propose('s1', '/w', { name: 'Informe del lunes', kind: 'ai', schedule: '0 9 * * 1', recipe: { name: 'informe-semanal', values: { equipo: 'Ventas' } } });
    assert.ok(typeof p !== 'string');
    const r = await s.r.accept(p.id, { recipe: { values: { equipo: 'Compras' }, attachments: ['ventas/2026'], indications: 'Solo lo nuevo' } });
    assert.deepEqual(r.recipe, { name: 'informe-semanal', values: { equipo: 'Compras' }, attachments: ['ventas/2026'], indications: 'Solo lo nuevo' });
    assert.equal(r.prompt, undefined);
  } finally { await s.cleanup(); }
});
