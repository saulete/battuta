import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile, realpath } from 'node:fs/promises';
import { join } from 'node:path';
import { createApp } from '../src/wiring.ts';
import { FakeEngine } from '../src/engine/fake.ts';
import { tempDir } from './helpers.ts';
import { until } from './until.ts';

/** «Tamaño máximo de conversación» saved from Ajustes › Modelos into the person's own settings (spec 6). */
test('Ajustes saves one of the sizes in the person\'s settings, null takes it off, and anything else is refused', async () => {
  const { dir, cleanup } = await tempDir();
  const home = join(dir, 'home');
  await mkdir(home, { recursive: true });
  const app = await createApp({ env: { BATTUTA_HOME: home, CLAUDE_CONFIG_DIR: join(dir, 'claude'), PATH: process.env.PATH }, port: 0, webRoot: dir, engine: new FakeEngine() });
  const base = `http://127.0.0.1:${app.port}`;
  try {
    const { code } = (await (await fetch(`${base}/api/open-code`, { method: 'POST', headers: { 'x-battuta-token': app.token, 'content-type': 'application/json' }, body: '{}' })).json()) as { code: string };
    const { session } = (await (await fetch(`${base}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code }) })).json()) as { session: string };
    const post = (body: unknown) => fetch(`${base}/api/defaults`, { method: 'POST', headers: { 'x-battuta-session': session, 'content-type': 'application/json' }, body: JSON.stringify(body) });
    const saved = async () => (JSON.parse(await readFile(join(home, 'settings.json'), 'utf8')) as { defaults: { contextLimit?: number | null } }).defaults.contextLimit;

    assert.equal((await post({ contextLimit: 500_000 })).status, 200);
    assert.equal(await saved(), 500_000);
    assert.equal((await post({ permissionMode: 'default' })).status, 200);
    assert.equal(await saved(), 500_000, 'another change leaves it as it was');
    assert.equal((await post({ contextLimit: 300_000 })).status, 400);
    assert.equal(await saved(), 500_000, 'a refused size changes nothing');
    assert.equal((await post({ contextLimit: null })).status, 200);
    assert.equal(await saved() ?? null, null, 'no limit');
  } finally {
    await app.close();
    await cleanup();
  }
});

/** One person's Battuta: its own data folder and settings, a project, and a way to start a session. */
async function person(dir: string, name: string, contextLimit: number | null) {
  const home = join(dir, name, 'home');
  await mkdir(join(dir, name, 'shop'), { recursive: true });
  const shop = await realpath(join(dir, name, 'shop'));
  await mkdir(home, { recursive: true });
  await writeFile(join(home, 'settings.json'), JSON.stringify({ version: 1, defaults: { contextLimit } }));
  const engine = new FakeEngine();
  // The first turn leaves 110K: over the 80 % of 128K (102.4K).
  engine.context = { ...engine.context, start: 100_000, perTurn: 10_000 };
  const app = await createApp({ env: { BATTUTA_HOME: home, CLAUDE_CONFIG_DIR: join(dir, name, 'claude'), PATH: process.env.PATH }, port: 0, webRoot: dir, engine });
  const base = `http://127.0.0.1:${app.port}`;
  const { code } = (await (await fetch(`${base}/api/open-code`, { method: 'POST', headers: { 'x-battuta-token': app.token, 'content-type': 'application/json' }, body: '{}' })).json()) as { code: string };
  const { session } = (await (await fetch(`${base}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code }) })).json()) as { session: string };
  const post = (path: string, body: unknown) => fetch(`${base}${path}`, { method: 'POST', headers: { 'x-battuta-session': session, 'content-type': 'application/json' }, body: JSON.stringify(body) });
  await post('/api/projects', { path: shop });
  const start = async (text: string) => {
    const r = await post('/api/sessions', { cwd: shop, text, permissionMode: 'default' });
    assert.equal(r.status, 201, await r.clone().text());
    return ((await r.json()) as { id: string }).id;
  };
  return { app, engine, start };
}

test('two people, each with their own data folder: each one\'s sessions follow their own size', async () => {
  const { dir, cleanup } = await tempDir();
  const ana = await person(dir, 'ana', 128_000);
  const bea = await person(dir, 'bea', null);
  try {
    await ana.start('hola');
    await bea.start('hola');
    await until(() => ana.engine.sessions[0]?.received.includes('/compact') ?? false, 'Ana\'s session summarised');
    await until(() => bea.engine.sessions[0]?.received.length === 1, 'Bea\'s turn');
    await until(() => ana.engine.sessions[0]!.received.length === 2, 'Ana\'s summary went');
    assert.deepEqual(ana.engine.sessions[0]!.received, ['hola', '/compact']);
    assert.deepEqual(bea.engine.sessions[0]!.received, ['hola'], 'no limit: as before');
  } finally {
    await ana.app.close();
    await bea.app.close();
    await cleanup();
  }
});
