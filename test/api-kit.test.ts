import { test } from 'node:test';
import assert from 'node:assert/strict';
import { access, mkdir, realpath } from 'node:fs/promises';
import { join } from 'node:path';
import { createApp } from '../src/wiring.ts';
import { FakeEngine } from '../src/engine/fake.ts';
import { tempDir } from './helpers.ts';
import { until } from './until.ts';

type Recipe = { layer: string; name: string; title: string; canLaunch: boolean; layerKind: string; fields: { id: string; options?: string[]; optionLabels?: string[] }[] };

async function start(dir: string, engine: FakeEngine) {
  const home = join(dir, 'home');
  const app = await createApp({ env: { BATTUTA_HOME: home, CLAUDE_CONFIG_DIR: join(dir, 'claude'), PATH: process.env.PATH, LANG: 'es_ES.UTF-8' }, port: 0, webRoot: dir, engine });
  const base = `http://127.0.0.1:${app.port}`;
  const { code } = (await (await fetch(`${base}/api/open-code`, { method: 'POST', headers: { 'x-battuta-token': app.token, 'content-type': 'application/json' }, body: '{}' })).json()) as { code: string };
  const { session } = (await (await fetch(`${base}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code }) })).json()) as { session: string };
  const h = { 'x-battuta-session': session, 'content-type': 'application/json' };
  const post = (path: string, body: unknown = {}) => fetch(`${base}${path}`, { method: 'POST', headers: h, body: JSON.stringify(body) });
  const get = async <T>(path: string) => (await (await fetch(`${base}${path}`, { headers: h })).json()) as T;
  return { app, home, post, get };
}

test('the kit over HTTP: in Recetas in the language of the interface, launched as /battuta:<name> with the label, copied into «Tuya», gone with Recetas off', async () => {
  const { dir, cleanup } = await tempDir();
  await mkdir(join(dir, 'shop'), { recursive: true });
  const shop = await realpath(join(dir, 'shop'));
  const engine = new FakeEngine();
  const c = await start(dir, engine);
  try {
    await c.post('/api/projects', { path: shop });
    const kit = async () => (await c.get<{ recipes: Recipe[] }>('/api/recipes')).recipes.filter((r) => r.layer === 'battuta-kit');
    const es = await kit();
    assert.equal(es.length, 12);
    assert.ok(es.every((r) => r.canLaunch && r.layerKind === 'builtin'));
    const email = es.find((r) => r.name === 'kit-write-email')!;
    assert.equal(email.title, 'Redactar un correo');
    // Launched like any recipe: the stable value goes as the label of the recipe that runs.
    const launch = await c.post('/api/recipes/launch', { layer: 'battuta-kit', name: 'kit-write-email', projectPath: shop, permissionMode: 'default', values: { to: 'Ana, una clienta', message: 'que el pedido llega el lunes', tone: 'friendly' } });
    assert.equal(launch.status, 201, await launch.clone().text());
    await until(() => engine.sessions.length === 1);
    await until(() => engine.sessions[0]!.received.length > 0);
    assert.match(engine.sessions[0]!.received[0]!, /^\/battuta:kit-write-email Para quién: Ana, una clienta\nQué quieres decir: que el pedido llega el lunes\nTono: Cercano\n\nEscribe todo en español, desde la primera frase\.$/);

    // The interface in English: the kit follows.
    assert.ok((await c.post('/api/settings/general', { language: 'en' })).ok);
    const en = await kit();
    assert.equal(en.find((r) => r.name === 'kit-write-email')!.title, 'Write an email');
    assert.deepEqual(en.find((r) => r.name === 'kit-write-email')!.fields.find((f) => f.id === 'tone')?.optionLabels, ['Formal', 'Friendly', 'Direct']);

    // «Hacer mi copia»: into «Tuya», in English now.
    assert.ok((await c.post('/api/recipes/copy', { layer: 'battuta-kit', name: 'kit-quote' })).ok);
    await access(join(c.home, 'library', 'user-local', 'skills', 'kit-quote', 'SKILL.md'));
    const after = await c.get<{ recipes: (Recipe & { replaced?: string })[] }>('/api/recipes');
    assert.equal(after.recipes.find((r) => r.layer === 'battuta-kit' && r.name === 'kit-quote')!.replaced, 'copy');
    assert.equal(after.recipes.find((r) => r.layer === 'user-local' && r.name === 'kit-quote')!.title, 'Quote');

    // Recetas off: the kit is not in the Library.
    assert.ok((await c.post('/api/modules', { id: 'recipes', on: false })).ok);
    const lib = await c.get<{ layers: { id: string }[] }>('/api/library');
    assert.equal(lib.layers.some((l) => l.id === 'battuta-kit'), false);
  } finally {
    await c.app.close();
    await cleanup();
  }
});
