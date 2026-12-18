import { test } from 'node:test';
import assert from 'node:assert/strict';
import { access, mkdir, readFile, realpath } from 'node:fs/promises';
import { join } from 'node:path';
import { createApp } from '../src/wiring.ts';
import { FakeEngine } from '../src/engine/fake.ts';
import type { Fetch } from '../src/core/providers/index.ts';
import type { Secrets } from '../src/system/secrets.ts';
import type { RoutinesView, RoutineView, SessionSummary } from '../src/shared/api.ts';
import { tempDir } from './helpers.ts';
import { until } from './until.ts';

/**
 * «Incluidas en Battuta» over HTTP: the templates in GET /api/routines, a routine only
 * with «Crear», its runs launching the kit recipe in the language of the interface with the default
 * model of the moment, and nothing with Recetas or Rutinas off.
 */

async function start(dir: string, engine: FakeEngine, o: { secrets?: Secrets; fetch?: Fetch } = {}) {
  const home = join(dir, 'home');
  const app = await createApp({ env: { BATTUTA_HOME: home, CLAUDE_CONFIG_DIR: join(dir, 'claude'), PATH: process.env.PATH, LANG: 'es_ES.UTF-8' }, port: 0, webRoot: dir, engine, ...o });
  const base = `http://127.0.0.1:${app.port}`;
  const { code } = (await (await fetch(`${base}/api/open-code`, { method: 'POST', headers: { 'x-battuta-token': app.token, 'content-type': 'application/json' }, body: '{}' })).json()) as { code: string };
  const { session } = (await (await fetch(`${base}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code }) })).json()) as { session: string };
  const h = { 'x-battuta-session': session, 'content-type': 'application/json' };
  const post = (path: string, body: unknown = {}) => fetch(`${base}${path}`, { method: 'POST', headers: h, body: JSON.stringify(body) });
  const get = async <T>(path: string) => (await (await fetch(`${base}${path}`, { headers: h })).json()) as T;
  return { app, home, post, get };
}

async function shopIn(dir: string) {
  await mkdir(join(dir, 'shop'), { recursive: true });
  return realpath(join(dir, 'shop'));
}

test('the templates over HTTP: listed, nothing made until «Crear», then a routine whose run launches the kit recipe in Spanish and in English', async () => {
  const { dir, cleanup } = await tempDir();
  const shop = await shopIn(dir);
  const engine = new FakeEngine();
  const c = await start(dir, engine);
  try {
    await c.post('/api/projects', { path: shop });
    const v = await c.get<RoutinesView>('/api/routines');
    assert.deepEqual(v.templates?.map((x) => x.id), ['morning-summary', 'weekly-report', 'due-dates', 'new-documents']);
    assert.deepEqual(v.routines, [], 'listing makes nothing');

    const made = await c.post('/api/routines/templates/morning-summary/use', { projectPath: shop, time: '07:30', values: { focus: 'los pedidos' } });
    assert.equal(made.status, 201, await made.clone().text());
    const { routine, reused } = (await made.json()) as { routine: RoutineView; reused: boolean };
    assert.equal(reused, false);
    assert.deepEqual([routine.name, routine.schedule, routine.projectPath, routine.model, routine.permissionMode], ['Resumen de la mañana', '30 7 * * *', shop, undefined, 'acceptEdits']);
    const file = JSON.parse(await readFile(join(c.home, 'routines.json'), 'utf8')) as { routines: Record<string, unknown>[] };
    assert.equal('model' in file.routines[0]!, false);
    assert.notEqual(file.routines[0]!.permissionMode, 'auto');

    assert.equal((await c.post(`/api/routines/${routine.id}/run`)).status, 200);
    await until(() => engine.sessions.length === 1 && engine.sessions[0]!.received.length > 0);
    assert.equal(engine.sessions[0]!.received[0], '/battuta:kit-morning-summary En qué fijarte: los pedidos\n\nEscribe todo en español, desde la primera frase.');

    // The interface in English: the same routine launches the English recipe.
    assert.ok((await c.post('/api/settings/general', { language: 'en' })).ok);
    assert.equal((await c.post(`/api/routines/${routine.id}/run`, { force: true })).status, 200);
    await until(() => engine.sessions.length === 2 && engine.sessions[1]!.received.length > 0);
    assert.equal(engine.sessions[1]!.received[0], '/battuta:kit-morning-summary What to look at: los pedidos\n\nWrite everything in English, from the first line.');
    // A new one in English takes its English name.
    const en = (await (await c.post('/api/routines/templates/due-dates/use', { projectPath: shop, time: '08:30' })).json()) as { routine: RoutineView };
    assert.deepEqual([en.routine.name, en.routine.schedule], ['Due this week', '30 8 * * 1']);
  } finally {
    await c.app.close();
    await cleanup();
  }
});

test('a template refuses a forbidden place and a folder that is not a project; «Hacer mi copia» copies into «Tuya» once and reuses it', async () => {
  const { dir, cleanup } = await tempDir();
  const shop = await shopIn(dir);
  const c = await start(dir, new FakeEngine());
  try {
    await c.post('/api/projects', { path: shop });
    const forbidden = await c.post('/api/routines/templates/weekly-report/use', { projectPath: join(dir, 'claude', 'projects'), time: '09:00' });
    assert.equal(forbidden.status, 400);
    assert.equal(((await forbidden.json()) as { error: string }).error, 'forbidden');
    const stranger = await c.post('/api/routines/templates/weekly-report/use', { projectPath: join(dir, 'elsewhere'), time: '09:00' });
    assert.equal(((await stranger.json()) as { error: string }).error, 'not-a-project');
    assert.equal((await c.post('/api/routines/templates/weekly-report/use', { projectPath: shop, time: '9' })).status, 400);
    assert.equal((await c.post('/api/routines/templates/nope/use', { projectPath: shop, time: '09:00' })).status, 404);
    assert.deepEqual((await c.get<RoutinesView>('/api/routines')).routines, []);

    const a = (await (await c.post('/api/routines/templates/weekly-report/use', { projectPath: shop, time: '09:00', own: true })).json()) as { routine: RoutineView; reused: boolean };
    assert.equal(a.reused, false);
    assert.deepEqual(a.routine.recipe, { layer: 'user-local', name: 'kit-weekly-report' });
    await access(join(c.home, 'library', 'user-local', 'skills', 'kit-weekly-report', 'SKILL.md'));
    const b = (await (await c.post('/api/routines/templates/weekly-report/use', { projectPath: shop, time: '10:00', own: true })).json()) as { routine: RoutineView; reused: boolean };
    assert.equal(b.reused, true);
  } finally {
    await c.app.close();
    await cleanup();
  }
});

test('with Recetas or Rutinas off the templates are not listed and their route answers module_disabled', async () => {
  const { dir, cleanup } = await tempDir();
  const shop = await shopIn(dir);
  const c = await start(dir, new FakeEngine());
  try {
    await c.post('/api/projects', { path: shop });
    assert.ok((await c.post('/api/modules', { id: 'recipes', on: false })).ok);
    assert.deepEqual((await c.get<RoutinesView>('/api/routines')).templates, []);
    const r = await c.post('/api/routines/templates/morning-summary/use', { projectPath: shop, time: '08:00' });
    assert.equal(r.status, 404);
    assert.deepEqual(await r.json(), { error: 'module_disabled', module: 'recipes' });
    assert.ok((await c.post('/api/modules', { id: 'recipes', on: true })).ok);
    assert.ok((await c.post('/api/modules', { id: 'routines', on: false })).ok);
    assert.deepEqual((await c.get<RoutinesView>('/api/routines')).templates, []);
    const r2 = await c.post('/api/routines/templates/morning-summary/use', { projectPath: shop, time: '08:00' });
    assert.equal(((await r2.json()) as { error: string }).error, 'module_disabled');
    assert.deepEqual((await c.get<RoutinesView>('/api/routines')).routines, []);
  } finally {
    await c.app.close();
    await cleanup();
  }
});

test('with a default model of another provider, a template\'s routine is made and each run uses that default, never a model of its own', async () => {
  const { dir, cleanup } = await tempDir();
  const shop = await shopIn(dir);
  const data = new Map<string, string>();
  const secrets: Secrets = { kind: 'env', get: async (n) => data.get(n) ?? null, set: async (n, v) => { data.set(n, v); }, delete: async (n) => { data.delete(n); }, check: async () => ({ ok: true }) };
  const fetch: Fetch = async (url) => ({ ok: true, status: 200, json: async () => (url.endsWith('/api/tags') ? { models: [{ name: 'gpt-oss:120b' }] } : { capabilities: ['tools'] }), text: async () => '' });
  const engine = new FakeEngine();
  const c = await start(dir, engine, { secrets, fetch });
  try {
    await c.post('/api/projects', { path: shop });
    assert.equal((await c.post('/api/providers', { preset: 'ollama-cloud', key: 'k-123456789' })).status, 201);
    assert.ok((await c.post('/api/defaults', { model: 'ollama-cloud/gpt-oss:120b' })).ok);
    const { routine } = (await (await c.post('/api/routines/templates/new-documents/use', { projectPath: shop, time: '09:00', values: { folder: 'inbox' } })).json()) as { routine: RoutineView };
    assert.equal(routine.model, undefined, 'saved without a model');
    assert.equal((await c.post(`/api/routines/${routine.id}/run`)).status, 200);
    await until(() => engine.sessions.length === 1);
    const s = (await c.get<SessionSummary[]>('/api/sessions'))[0]!;
    assert.deepEqual([s.modelRef, s.provider], ['ollama-cloud/gpt-oss:120b', 'ollama-cloud']);
  } finally {
    await c.app.close();
    await cleanup();
  }
});
