import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { readFile, writeFile } from 'node:fs/promises';
import { AssistantSettings, freeModelsEnv, freeModelsView } from '../src/core/assistant-settings.ts';
import { createApp } from '../src/wiring.ts';
import { FakeEngine } from '../src/engine/fake.ts';
import type { Secrets } from '../src/system/secrets.ts';
import { tempDir } from './helpers.ts';

/**
 * OpenCode's free models: off unless the person turns them on, after a warning of where the
 * text goes; on a server, only when whoever runs it allows them (BATTUTA_OPENCODE_FREE_MODELS=allow),
 * and then each person for themselves. Off means OPENCODE_DISABLE_FREE_MODELS=1 for the process.
 */
test('who may turn them on, and what the process gets', () => {
  const desk = freeModelsView({ server: false, env: {}, chosen: false });
  assert.deepEqual(desk, { on: false, allowed: true, why: 'allowed' });
  assert.deepEqual(freeModelsEnv(desk), { OPENCODE_DISABLE_FREE_MODELS: '1' }, 'off by default');
  const on = freeModelsView({ server: false, env: {}, chosen: true });
  assert.deepEqual(on, { on: true, allowed: true, why: 'allowed' });
  assert.deepEqual(freeModelsEnv(on), {}, 'on: nothing is added');
  // A server: only with the administrator's permission; chosen without it is still off.
  assert.deepEqual(freeModelsView({ server: true, env: {}, chosen: true }), { on: false, allowed: false, why: 'server' });
  assert.deepEqual(freeModelsView({ server: true, env: { BATTUTA_OPENCODE_FREE_MODELS: 'yes' } , chosen: true }), { on: false, allowed: false, why: 'server' }, 'only «allow» allows');
  assert.deepEqual(freeModelsView({ server: true, env: { BATTUTA_OPENCODE_FREE_MODELS: 'allow' }, chosen: true }), { on: true, allowed: true, why: 'allowed' });
  // The machine already turns them off (its own OpenCode variable): Battuta never turns them on over it.
  for (const v of ['1', 'true']) assert.deepEqual(freeModelsView({ server: false, env: { OPENCODE_DISABLE_FREE_MODELS: v }, chosen: true }), { on: false, allowed: false, why: 'machine' });
});

test('the choice is each person\'s, in their own data folder', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const a = new AssistantSettings(join(dir, 'assistant-settings.json'));
    await a.load();
    assert.equal(a.freeModels, false);
    await a.setFreeModels(true);
    const b = new AssistantSettings(join(dir, 'assistant-settings.json'));
    await b.load();
    assert.equal(b.freeModels, true);
    assert.deepEqual(JSON.parse(await readFile(join(dir, 'assistant-settings.json'), 'utf8')), { version: 1, opencode: { freeModels: true } });
  } finally { await cleanup(); }
});

test('Ajustes: read and changed by the page; refused when not allowed', async () => {
  const secrets: Secrets = { kind: 'env', get: async () => null, set: async () => {}, delete: async () => {}, check: async () => ({ ok: true }) };
  const start = async (more: Record<string, string>) => {
    const { dir, cleanup } = await tempDir();
    const app = await createApp({ env: { HOME: join(dir, 'user'), BATTUTA_HOME: join(dir, 'home'), CLAUDE_CONFIG_DIR: join(dir, 'claude'), PATH: process.env.PATH, ...more }, port: 0, webRoot: dir, engine: new FakeEngine(), secrets });
    const base = `http://127.0.0.1:${app.port}`;
    const { code } = (await (await fetch(`${base}/api/open-code`, { method: 'POST', headers: { 'x-battuta-token': app.token, 'content-type': 'application/json' }, body: '{}' })).json()) as { code: string };
    const { session } = (await (await fetch(`${base}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code }) })).json()) as { session: string };
    const h = { 'x-battuta-session': session, 'content-type': 'application/json' };
    return {
      dir, get: (p: string) => fetch(`${base}${p}`, { headers: h }), post: (p: string, b: unknown) => fetch(`${base}${p}`, { method: 'POST', headers: h, body: JSON.stringify(b) }),
      stop: async () => { await app.close(); await cleanup(); },
    };
  };
  const desk = await start({});
  try {
    const first = await (await desk.get('/api/settings/opencode')).json() as { freeModels: unknown; opencode: { on: boolean } };
    assert.deepEqual(first.freeModels, { on: false, allowed: true, why: 'allowed' });
    assert.equal(first.opencode.on, false, 'OpenCode itself off until the person turns it on');
    assert.equal((await desk.post('/api/settings/opencode', { freeModels: true })).status, 200);
    assert.deepEqual(((await (await desk.get('/api/settings/opencode')).json()) as { freeModels: unknown }).freeModels, { on: true, allowed: true, why: 'allowed' });
    assert.equal((await desk.post('/api/settings/opencode', { freeModels: 'yes' })).status, 400);
    // Estado: OpenCode's program, not downloaded yet (nothing is downloaded until asked or used); never its path.
    const program = await (await desk.get('/api/assistants/opencode/program')).json() as Record<string, unknown>;
    assert.ok(['absent', 'unsupported'].includes(String(program.state)));
    assert.equal(program.version, '2.3.0');
    assert.equal(JSON.stringify(program).includes(desk.dir), false);
  } finally { await desk.stop(); }
  const machine = await start({ OPENCODE_DISABLE_FREE_MODELS: '1' });
  try {
    const r = await machine.post('/api/settings/opencode', { freeModels: true });
    assert.equal(r.status, 403);
    assert.deepEqual(await r.json(), { error: 'free-models-not-allowed' });
    assert.equal((await machine.post('/api/settings/opencode', { freeModels: false })).status, 200, 'turning them off is always allowed');
  } finally { await machine.stop(); }
  // Several people through an extension, on no public address and in no container: a server too.
  const { dir: extDir, cleanup: extCleanup } = await tempDir();
  const file = join(extDir, 'extension.mjs');
  await writeFile(file, `export async function createExtension(ctx) {
  const me = { id: 'p1', name: 'Ana' };
  return {
    tenancy: { identity: { current: () => me }, data: { forPrincipal: () => ctx.env.EXT_HOME }, launcher: { launch: async () => ({ code: 0 }) }, audit: { record: async () => {} } },
    auth: { people: async () => ({ id: 'p1', name: 'Ana' }), onePersonSignIn: true },
  };
}
`);
  const team = await start({ BATTUTA_EXTENSION: file, EXT_HOME: join(extDir, 'people', 'p1') });
  try {
    assert.deepEqual(((await (await team.get('/api/settings/opencode')).json()) as { freeModels: unknown }).freeModels, { on: false, allowed: false, why: 'server' });
    assert.equal((await team.post('/api/settings/opencode', { freeModels: true })).status, 403);
  } finally { await team.stop(); await extCleanup(); }
});
