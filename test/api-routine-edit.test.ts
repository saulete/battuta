import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createApp } from '../src/wiring.ts';
import { FakeEngine } from '../src/engine/fake.ts';
import { nextRun } from '../src/shared/cron.ts';
import { tempDir } from './helpers.ts';

/**
 * Retouching a routine by hand (spec 6): the schedule's preview, worked out on the server's clock;
 * name, schedule and an AI routine's text changed over the API; a script's command only through a
 * proposal the person accepts, never here.
 */
test('routine edits over HTTP: preview, what may change and what may not', async () => {
  const { dir, cleanup } = await tempDir();
  const work = join(dir, 'work');
  await mkdir(work);
  const app = await createApp({ env: { BATTUTA_HOME: join(dir, 'home'), CLAUDE_CONFIG_DIR: join(dir, 'claude'), PATH: process.env.PATH }, port: 0, webRoot: dir, engine: new FakeEngine() });
  const base = `http://127.0.0.1:${app.port}`;
  try {
    const { code } = (await (await fetch(`${base}/api/open-code`, { method: 'POST', headers: { 'x-battuta-token': app.token, 'content-type': 'application/json' }, body: '{}' })).json()) as { code: string };
    const { session } = (await (await fetch(`${base}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code }) })).json()) as { session: string };
    const h = { 'x-battuta-session': session, 'content-type': 'application/json' };
    const post = (path: string, body: unknown = {}) => fetch(`${base}${path}`, { method: 'POST', headers: h, body: JSON.stringify(body) });
    const get = (path: string) => fetch(`${base}${path}`, { headers: h });
    type R = { id: string; name: string; prompt?: string; command?: string[]; schedule: string; rev?: number; editing?: { sessionId: string } | null };
    const routine = async (id: string) => ((await (await get('/api/routines')).json()) as { routines: R[] }).routines.find((r) => r.id === id)!;

    // The preview: valid or not, and the next three runs on the server's clock.
    assert.equal((await fetch(`${base}/api/routines/preview?schedule=${encodeURIComponent('0 9 * * *')}`)).status, 401);
    const before = Date.now();
    const p = (await (await get(`/api/routines/preview?schedule=${encodeURIComponent('0 9 * * 1,4')}`)).json()) as { valid: boolean; next: number[] };
    assert.equal(p.valid, true);
    assert.equal(p.next.length, 3);
    const first = nextRun('0 9 * * 1,4', before)!;
    assert.ok(p.next[0] === first || p.next[0] === nextRun('0 9 * * 1,4', first), 'the server\'s next run');
    assert.ok(p.next[0]! < p.next[1]! && p.next[1]! < p.next[2]!);
    assert.deepEqual(await (await get(`/api/routines/preview?schedule=${encodeURIComponent('every day')}`)).json(), { valid: false, next: [] });
    assert.equal((await get('/api/routines/preview')).status, 400, 'no schedule');

    const ai = await app.routines.add({ name: 'Informe', kind: 'ai', prompt: 'haz el informe', schedule: '0 9 * * *', projectPath: work, notify: 'files', missed: 'once' });
    const script = await app.routines.add({ name: 'Copia', kind: 'script', command: ['true'], schedule: '0 2 * * *', projectPath: work, notify: 'problems', missed: 'skip' });
    const recipe = await app.routines.add({ name: 'Contratos', kind: 'ai', recipe: { name: 'revisar-contrato', values: {} }, schedule: '0 9 * * 1', projectPath: work, notify: 'files', missed: 'once' });

    // Name, schedule and an AI routine's text: by hand.
    assert.equal((await post(`/api/routines/${ai.id}`, { name: 'Informe semanal', schedule: '30 8 * * 1,4', prompt: 'haz el informe de la semana' })).status, 204);
    assert.deepEqual(await routine(ai.id).then((r) => [r.name, r.schedule, r.prompt]), ['Informe semanal', '30 8 * * 1,4', 'haz el informe de la semana']);
    // The text: never empty or only spaces, and only for an AI routine without a recipe.
    assert.equal((await post(`/api/routines/${ai.id}`, { prompt: '   ' })).status, 400);
    assert.equal((await post(`/api/routines/${script.id}`, { prompt: 'haz algo' })).status, 400);
    assert.equal((await post(`/api/routines/${recipe.id}`, { prompt: 'haz algo' })).status, 400);
    assert.equal((await routine(script.id)).prompt, undefined);
    // A script's command is never changed here: refused, and it stays as it was.
    const refused = await post(`/api/routines/${script.id}`, { command: ['rm', '-rf', '/tmp/x'] });
    assert.equal(refused.status, 400);
    assert.deepEqual((await routine(script.id)).command, ['true']);
    assert.equal((await post(`/api/routines/${script.id}`, { command: null })).status, 400, 'nor a null one');
    // A name: not empty, kept without outer spaces.
    assert.equal((await post(`/api/routines/${ai.id}`, { name: '  ' })).status, 400);
    assert.equal((await post(`/api/routines/${ai.id}`, { name: '  Informe  ' })).status, 204);
    assert.equal((await routine(ai.id)).name, 'Informe');
    // «En un worktree» in a folder without git: refused, as «Crear» refuses it; it stays in the folder.
    const moved = await post(`/api/routines/${ai.id}`, { where: 'worktree' });
    assert.equal(moved.status, 400);
    assert.equal(((await moved.json()) as { error: string }).error, 'not-a-repo');
    assert.equal((await post(`/api/routines/${ai.id}`, { where: 'main' })).status, 204);
    // With Worktrees off: refused as the module's, whatever the folder.
    assert.equal((await post('/api/modules', { id: 'worktrees', on: false })).status < 300, true);
    const off = await post(`/api/routines/${ai.id}`, { where: 'worktree' });
    assert.equal(((await off.json()) as { error: string }).error, 'module_disabled');
    await post('/api/modules', { id: 'worktrees', on: true });
    // An unknown routine: 404 before anything else.
    assert.equal((await post('/api/routines/nope', { name: '  ' })).status, 404);
    assert.equal((await post('/api/routines/nope', { prompt: 'x' })).status, 404);

    // Its version: one more at every change; a save that read an older one is refused with the
    // routine as it is, so it never writes over a change made meanwhile.
    const rev = (await routine(ai.id)).rev ?? 0;
    const saved = await post(`/api/routines/${ai.id}`, { rev, name: 'Informe del día' });
    assert.equal(saved.status, 200);
    assert.deepEqual(await saved.json(), { rev: rev + 1 });
    const stale = await post(`/api/routines/${ai.id}`, { rev, name: 'Otra cosa' });
    assert.equal(stale.status, 409);
    const changed = (await stale.json()) as { error: string; routine: R };
    assert.equal(changed.error, 'changed');
    assert.equal(changed.routine.name, 'Informe del día', 'the routine as it is now');
    assert.equal(changed.routine.rev, rev + 1);
    assert.equal((await routine(ai.id)).name, 'Informe del día', 'nothing was written over it');
    // Two saves in flight with the same version: the check is made where the write is (after the
    // effort is fitted), so only one of them wins and the other is refused with the routine as it is.
    const inFlight = await Promise.all([
      post(`/api/routines/${ai.id}`, { rev: rev + 1, name: 'Primera', effort: 'low' }),
      post(`/api/routines/${ai.id}`, { rev: rev + 1, name: 'Segunda', effort: 'high' }),
    ]);
    assert.deepEqual(inFlight.map((r) => r.status).sort(), [200, 409]);
    const loser = inFlight.find((r) => r.status === 409)!;
    const lost = (await loser.json()) as { error: string; routine: R };
    assert.equal(lost.error, 'changed');
    assert.equal(lost.routine.rev, rev + 2, 'the winner\'s version');
    assert.ok(['Primera', 'Segunda'].includes((await routine(ai.id)).name), 'one of them, whole');
    // Without a version, as before: the small settings and a proposal's save keep working.
    assert.equal((await post(`/api/routines/${ai.id}`, { notify: 'always' })).status, 204);
  } finally {
    await app.close();
    await cleanup();
  }
});

test('a routine written before versions reads as 0, and says which session is editing it', async () => {
  const { dir, cleanup } = await tempDir();
  const work = join(dir, 'work');
  await mkdir(work);
  const home = join(dir, 'home');
  await mkdir(home, { recursive: true });
  // As an older Battuta wrote it: without `rev`.
  const old = { name: 'Vieja', projectPath: work, kind: 'ai', prompt: 'haz algo', schedule: '0 9 * * *', missed: 'once', notify: 'problems', paused: false, createdAt: 1, lastCheck: 1 };
  await writeFile(join(home, 'routines.json'), JSON.stringify({ version: 1, routines: [{ ...old, id: 'old' }], runs: [], scheduled: [], proposals: [], broken: [] }));
  const app = await createApp({ env: { BATTUTA_HOME: home, CLAUDE_CONFIG_DIR: join(dir, 'claude'), PATH: process.env.PATH }, port: 0, webRoot: dir, engine: new FakeEngine() });
  const base = `http://127.0.0.1:${app.port}`;
  try {
    const { code } = (await (await fetch(`${base}/api/open-code`, { method: 'POST', headers: { 'x-battuta-token': app.token, 'content-type': 'application/json' }, body: '{}' })).json()) as { code: string };
    const { session } = (await (await fetch(`${base}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code }) })).json()) as { session: string };
    const h = { 'x-battuta-session': session, 'content-type': 'application/json' };
    const post = (path: string, body: unknown = {}) => fetch(`${base}${path}`, { method: 'POST', headers: h, body: JSON.stringify(body) });
    const get = async <T>(path: string) => (await (await fetch(`${base}${path}`, { headers: h })).json()) as T;
    type R = { id: string; name: string; rev?: number; paused?: boolean; editing?: { sessionId: string } | null };
    const routines = async () => (await get<{ routines: R[] }>('/api/routines')).routines;
    assert.equal((await routines()).find((r) => r.id === 'old')!.rev, 0, 'no rev on disk: the first version');

    // «Editar» opens a session that waits with the routine's draft: its view says so.
    const made = (await (await post('/api/routines/old/change', {})).json()) as { sessionId: string };
    assert.ok(made.sessionId);
    assert.deepEqual((await routines()).find((r) => r.id === 'old')!.editing, { sessionId: made.sessionId });
    // A save by hand that sends the version it read waits while that change is open: the screen's
    // fields wait, and an older tab cannot write over the change behind them.
    const blocked = await post('/api/routines/old', { rev: 0, name: 'Mientras la IA' });
    assert.equal(blocked.status, 409);
    assert.equal(((await blocked.json()) as { error: string }).error, 'editing');
    assert.equal((await routines()).find((r) => r.id === 'old')!.name, 'Vieja', 'nothing was written');
    // Without a version too: what the change with AI can change waits, whoever sends it.
    for (const change of [{ name: 'Sin versión' }, { prompt: 'otra orden' }, { schedule: '0 10 * * *' }, { notify: 'always' }, { missed: 'skip' }, { where: 'worktree' }, { paused: true, name: 'Colado' }]) {
      const r = await post('/api/routines/old', change);
      assert.equal(r.status, 409, JSON.stringify(change));
      assert.equal(((await r.json()) as { error: string }).error, 'editing');
    }
    const after = (await routines()).find((r) => r.id === 'old')!;
    assert.equal(after.name, 'Vieja', 'nothing was written');
    assert.equal(after.paused, false, 'not even the pause that came with a name');
    // A small setting with no version (pause) is not the change's: it still goes.
    assert.equal((await post('/api/routines/old', { paused: true })).status, 204);
    // Nor is «Usar OpenCode» (assistant, model and effort, and its «Deshacer»).
    const oc = await post('/api/routines/old', { assistant: 'opencode', model: 'opencode/big-pickle', effort: null }); assert.equal(oc.status, 204, await oc.text());
    assert.equal((await post('/api/routines/old', { assistant: null, model: null, effort: null })).status, 204);
    // Closed, it is no longer editing it.
    assert.ok((await post(`/api/sessions/${made.sessionId}/close`, {})).status < 300);
    assert.equal((await routines()).find((r) => r.id === 'old')!.editing, null);
    // And the first change by hand goes over the version the routine has.
    const rev = (await routines()).find((r) => r.id === 'old')!.rev ?? 0;
    const first = await post('/api/routines/old', { rev, name: 'Vieja y nueva' });
    assert.equal(first.status, 200);
    assert.deepEqual(await first.json(), { rev: rev + 1 });
    assert.equal((await routines()).find((r) => r.id === 'old')!.paused, true);
  } finally {
    await app.close();
    await cleanup();
  }
});

test('a text saved over the value it was written over: another field changed meanwhile does not refuse it, the same field does', async () => {
  const { dir, cleanup } = await tempDir();
  const work = join(dir, 'work');
  await mkdir(work);
  const app = await createApp({ env: { BATTUTA_HOME: join(dir, 'home'), CLAUDE_CONFIG_DIR: join(dir, 'claude'), PATH: process.env.PATH }, port: 0, webRoot: dir, engine: new FakeEngine() });
  const base = `http://127.0.0.1:${app.port}`;
  try {
    const { code } = (await (await fetch(`${base}/api/open-code`, { method: 'POST', headers: { 'x-battuta-token': app.token, 'content-type': 'application/json' }, body: '{}' })).json()) as { code: string };
    const { session } = (await (await fetch(`${base}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code }) })).json()) as { session: string };
    const h = { 'x-battuta-session': session, 'content-type': 'application/json' };
    const post = (path: string, body: unknown = {}) => fetch(`${base}${path}`, { method: 'POST', headers: h, body: JSON.stringify(body) });
    type R = { id: string; name: string; prompt?: string; notify: string; rev?: number };
    const routine = async (id: string) => ((await (await fetch(`${base}/api/routines`, { headers: h })).json()) as { routines: R[] }).routines.find((r) => r.id === id)!;
    const ai = await app.routines.add({ name: 'Informe', kind: 'ai', prompt: 'haz el informe', schedule: '0 9 * * *', projectPath: work, notify: 'files', missed: 'once' });
    const rev = (await routine(ai.id)).rev ?? 0;

    // A selector saved first (the page's save still waiting for its answer), then the text, sent as
    // the page goes away with the version read before the selector: the text is kept, not refused.
    assert.equal((await post(`/api/routines/${ai.id}`, { rev, notify: 'always' })).status, 200);
    const text = await post(`/api/routines/${ai.id}`, { rev, prompt: 'haz el informe largo', over: { prompt: 'haz el informe' } });
    assert.equal(text.status, 200);
    assert.deepEqual(await text.json(), { rev: rev + 2 });
    assert.deepEqual(await routine(ai.id).then((r) => [r.prompt, r.notify]), ['haz el informe largo', 'always'], 'both changes kept');

    // The same field changed meanwhile (another tab): refused with the routine as it is, never
    // written over, whatever version goes with it, the newest one included.
    assert.equal((await post(`/api/routines/${ai.id}`, { name: 'La otra pestaña' })).status, 204);
    const now = (await routine(ai.id)).rev ?? 0;
    for (const v of [rev, now]) {
      const clash = await post(`/api/routines/${ai.id}`, { rev: v, name: 'Lo que escribí', over: { name: 'Informe' } });
      assert.equal(clash.status, 409);
      const body = (await clash.json()) as { error: string; routine: R };
      assert.equal(body.error, 'changed');
      assert.equal(body.routine.name, 'La otra pestaña');
    }
    assert.equal((await routine(ai.id)).name, 'La otra pestaña', 'the other change stays');

    // A value for only some of the fields it changes: the version decides, as before.
    const partly = await post(`/api/routines/${ai.id}`, { rev, name: 'Otro', notify: 'files', over: { name: 'La otra pestaña' } });
    assert.equal(partly.status, 409);
    assert.equal((await routine(ai.id)).notify, 'always');
    // Only the text fields take it.
    assert.equal((await post(`/api/routines/${ai.id}`, { rev: now, notify: 'files', over: { notify: 'always' } })).status, 400);
  } finally {
    await app.close();
    await cleanup();
  }
});
