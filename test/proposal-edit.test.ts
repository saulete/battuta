import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { Routines } from '../src/core/routines.ts';
import { createApp } from '../src/wiring.ts';
import { FakeEngine } from '../src/engine/fake.ts';
import { tempDir } from './helpers.ts';
import { seedOutsideSession } from './outside-session.ts';
import { until } from './until.ts';

/**
 * A routine proposal's card (spec 6): when it runs, what it does and its name, changed by the person
 * before «Crear» or «Probar ahora una vez». The proposal itself stays as the session wrote it until
 * it is created; a schedule that is not one, or a text where there can be none, is refused.
 */
async function routines() {
  const t = await tempDir();
  const r = new Routines({ home: t.dir, now: () => Date.now(), publish: () => {}, runAi: async () => 's', runScript: async () => ({ exitCode: 0, logPath: '', durationMs: 0 }), send: async () => {} });
  await r.load();
  return { r, cleanup: async () => { await r.flush(); await t.cleanup(); } };
}

test('«Crear» with the card\'s schedule, text and name: a new routine, and one that changes another', async () => {
  const { r, cleanup } = await routines();
  try {
    const p = await r.propose('ses', '/w', { name: 'informe', kind: 'ai', schedule: '0 9 * * *', prompt: 'haz el informe' }) as { id: string };
    const made = await r.accept(p.id, { schedule: '30 8 * * 1,4', prompt: 'haz el informe de la semana', name: 'informe semanal' });
    assert.deepEqual([made.name, made.schedule, made.prompt], ['informe semanal', '30 8 * * 1,4', 'haz el informe de la semana']);
    // A proposal that changes it: the card's values win over the proposal's.
    const q = await r.propose('ses', '/w', { name: 'informe', kind: 'ai', schedule: '0 10 * * *', prompt: 'otro texto', replaces: made.id }) as { id: string };
    await r.accept(q.id, { schedule: '0 7 * * *' });
    const now = r.view().routines.find((x) => x.id === made.id)!;
    assert.deepEqual([now.schedule, now.prompt, now.name], ['0 7 * * *', 'otro texto', 'informe']);
  } finally { await cleanup(); }
});

test('a schedule that is not one, an empty text, or a text for a script or a recipe: refused, and the proposal stays', async () => {
  const { r, cleanup } = await routines();
  try {
    const ai = await r.propose('ses', '/w', { name: 'a', kind: 'ai', schedule: '0 9 * * *', prompt: 'p' }) as { id: string };
    await assert.rejects(r.accept(ai.id, { schedule: 'cada día' }));
    await assert.rejects(r.accept(ai.id, { prompt: '   ' }), /empty-prompt/);
    await assert.rejects(r.accept(ai.id, { name: '  ' }));
    const script = await r.propose('ses', '/w', { name: 's', kind: 'script', schedule: '0 9 * * *', command: ['true'] }) as { id: string };
    await assert.rejects(r.accept(script.id, { prompt: 'haz algo' }), /no-prompt/);
    const recipe = await r.propose('ses', '/w', { name: 'c', kind: 'ai', schedule: '0 9 * * *', recipe: { name: 'revisar-contrato' } }) as { id: string };
    await assert.rejects(r.accept(recipe.id, { prompt: 'haz algo' }), /no-prompt/);
    assert.deepEqual(r.view().proposals.map((x) => x.id).sort(), [ai.id, script.id, recipe.id].sort(), 'all still waiting');
    assert.equal(r.view().routines.length, 0);
  } finally { await cleanup(); }
});

test('«Probar ahora una vez» over HTTP: a refused edit is a 400; from a session without «Automatizar», no loose trial', async () => {
  const { dir, cleanup } = await tempDir();
  const work = join(dir, 'work');
  await mkdir(work);
  const sid = '00000000-0000-4000-8000-0000000000d4';
  await seedOutsideSession(join(dir, 'home'), work, sid);
  const engine = new FakeEngine();
  const app = await createApp({ env: { BATTUTA_HOME: join(dir, 'home'), CLAUDE_CONFIG_DIR: join(dir, 'claude'), PATH: process.env.PATH }, port: 0, webRoot: dir, engine });
  const base = `http://127.0.0.1:${app.port}`;
  try {
    const { code } = (await (await fetch(`${base}/api/open-code`, { method: 'POST', headers: { 'x-battuta-token': app.token, 'content-type': 'application/json' }, body: '{}' })).json()) as { code: string };
    const { session } = (await (await fetch(`${base}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code }) })).json()) as { session: string };
    const h = { 'x-battuta-session': session, 'content-type': 'application/json' };
    const post = (path: string, body: unknown = {}) => fetch(`${base}${path}`, { method: 'POST', headers: h, body: JSON.stringify(body) });
    const get = async <T>(path: string) => (await (await fetch(`${base}${path}`, { headers: h })).json()) as T;
    await post(`/api/sessions/${sid}/messages`, { text: 'propose one', mode: 'now' });
    await until(async () => (await get<{ proposals: unknown[] }>('/api/routines')).proposals.length === 1);
    const pid = (await get<{ proposals: { id: string }[] }>('/api/routines')).proposals[0]!.id;
    assert.equal((await post(`/api/routines/proposals/${pid}/try`, { prompt: ' ' })).status, 400);
    assert.equal((await post(`/api/routines/proposals/${pid}/accept`, { schedule: 'nunca' })).status, 400);
    // A session brought in from outside has no «Automatizar»: its proposal is tried after «Crear».
    const sessionsBefore = engine.sessions.length;
    const tried = await post(`/api/routines/proposals/${pid}/try`, { prompt: 'Resume solo lo de ayer', name: 'resumen corto' });
    assert.equal(tried.status, 409);
    assert.equal(((await tried.json()) as { error: string }).error, 'automation-unavailable');
    assert.equal(engine.sessions.length, sessionsBefore, 'no loose session');
    assert.equal((await get<{ proposals: unknown[] }>('/api/routines')).proposals.length, 1, 'trying creates nothing');
  } finally {
    await app.close();
    await cleanup();
  }
});
