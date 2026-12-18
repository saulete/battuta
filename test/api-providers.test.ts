import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { readFile } from 'node:fs/promises';
import { createApp } from '../src/wiring.ts';
import { FakeEngine } from '../src/engine/fake.ts';
import type { Fetch } from '../src/core/providers/index.ts';
import { createSecrets, type Secrets } from '../src/system/secrets.ts';
import { tempDir } from './helpers.ts';
import { UNTIL_MS } from './until.ts';

const KEY = 'ollama-cloud-key-9f3a';

test('Ajustes › Proveedores, Modelos y Permisos: the key goes in and never comes out; defaults and favourites persist', async () => {
  const { dir, cleanup } = await tempDir();
  const data = new Map<string, string>();
  const secrets: Secrets = { kind: 'env', get: async (n) => data.get(n) ?? null, set: async (n, v) => { data.set(n, v); }, delete: async (n) => { data.delete(n); }, check: async () => ({ ok: true }) };
  const fetch: Fetch = async (url) => ({ ok: true, status: 200, json: async () => (url.endsWith('/api/tags') ? { models: [{ name: 'gpt-oss:120b' }] } : { capabilities: ['tools', 'thinking'], thinking: { values: ['low', 'high'] } }), text: async () => '' });
  const app = await createApp({ env: { BATTUTA_HOME: join(dir, 'home'), CLAUDE_CONFIG_DIR: join(dir, 'claude'), PATH: process.env.PATH }, port: 0, webRoot: dir, engine: new FakeEngine(), secrets, fetch });
  const base = `http://127.0.0.1:${app.port}`;
  try {
    const { code } = (await (await fetch0(`${base}/api/open-code`, { method: 'POST', headers: { 'x-battuta-token': app.token, 'content-type': 'application/json' }, body: '{}' })).json()) as { code: string };
    const { session } = (await (await fetch0(`${base}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code }) })).json()) as { session: string };
    const h = { 'x-battuta-session': session, 'content-type': 'application/json' };
    const post = (path: string, body: unknown = {}) => fetch0(`${base}${path}`, { method: 'POST', headers: h, body: JSON.stringify(body) });
    const get = async <T>(path: string) => (await (await fetch0(`${base}${path}`, { headers: h })).json()) as T;

    // Without a session, nothing.
    assert.equal((await fetch0(`${base}/api/providers`)).status, 401);
    const empty = await get<{ providers: unknown[]; presets: { id: string }[] }>('/api/providers');
    assert.deepEqual(empty.providers, []);
    assert.ok(empty.presets.some((p) => p.id === 'ollama-cloud'));

    const added = await post('/api/providers', { preset: 'ollama-cloud', key: KEY });
    assert.equal(added.status, 201);
    const body = await added.text();
    assert.ok(!body.includes(KEY), 'the key never comes back');
    assert.match(body, /"keyHint":"9f3a"/);
    assert.ok(!(await get<unknown>('/api/providers') as { providers: unknown[] }).providers.some((p) => JSON.stringify(p).includes(KEY)));
    assert.ok(!(await readFile(join(dir, 'home', 'providers.json'), 'utf8')).includes(KEY));
    assert.equal(data.get('provider.ollama-cloud'), KEY);
    assert.equal((await post('/api/providers', { preset: 'ollama-cloud' })).status, 409);
    const models = await get<{ id: string; efforts: string[] }[]>('/api/providers/ollama-cloud/models');
    assert.deepEqual(models, [{ id: 'gpt-oss:120b', name: 'gpt-oss:120b', efforts: ['low', 'high'], effortsKnown: true }]);
    assert.equal((await post('/api/providers/ollama-cloud', { fastModel: 'gpt-oss:20b' })).status, 200);
    assert.equal((await get<{ providers: { fastModel: string }[] }>('/api/providers')).providers[0]!.fastModel, 'gpt-oss:20b');
    assert.equal((await get<unknown>('/api/providers/nope/models') as { error: string }).error, 'not-found');

    // Defaults: bypass cannot be the starting mode unless it is allowed.
    const d0 = await get<{ permissionMode: string; allowBypass: boolean; favorites: string[] }>('/api/defaults');
    assert.deepEqual([d0.permissionMode, d0.allowBypass, d0.favorites], ['default', false, []]);
    const d1 = await (await post('/api/defaults', { permissionMode: 'bypassPermissions' })).json() as { permissionMode: string };
    assert.equal(d1.permissionMode, 'default');
    const d2 = await (await post('/api/defaults', { allowBypass: true, permissionMode: 'bypassPermissions', model: 'ollama-cloud/gpt-oss:120b', effort: 'high', favorites: ['claude/opus', 'ollama-cloud/gpt-oss:120b', 'claude/opus'] })).json() as { permissionMode: string; model: string; favorites: string[] };
    assert.deepEqual([d2.permissionMode, d2.model, d2.favorites], ['bypassPermissions', 'ollama-cloud/gpt-oss:120b', ['claude/opus', 'ollama-cloud/gpt-oss:120b']]);
    const off = await (await post('/api/defaults', { allowBypass: false, model: null })).json() as { permissionMode: string; model: string | null };
    assert.deepEqual([off.permissionMode, off.model], ['default', null]);
    assert.equal((await post('/api/defaults', { permissionMode: 'everything' })).status, 400);

    assert.equal((await post('/api/providers/ollama-cloud/remove')).status, 204);
    assert.equal(data.has('provider.ollama-cloud'), false);
  } finally {
    await app.close();
    await cleanup();
  }
});

/** The real network client for talking to the test server (the fake one is only for providers). */
const fetch0 = globalThis.fetch;

test('keys from BATTUTA_SECRET_* (a container): a session of that provider gets only its key, no session gets the variables', async () => {
  const { dir, cleanup } = await tempDir();
  const engine = new FakeEngine();
  const env = {
    BATTUTA_HOME: join(dir, 'home'), CLAUDE_CONFIG_DIR: join(dir, 'claude'), PATH: process.env.PATH,
    BATTUTA_SECRET_PROVIDER_OLLAMA_CLOUD: KEY, BATTUTA_SECRET_PROVIDER_OPENROUTER: 'openrouter-key-71c2',
  };
  // The environment-only store, as in a container: never the keychain of this machine.
  const secrets = createSecrets({ home: env.BATTUTA_HOME, env, platform: 'aix' });
  const fetch: Fetch = async (url) => ({ ok: true, status: 200, json: async () => (url.endsWith('/api/tags') ? { models: [{ name: 'gpt-oss:120b' }] } : { capabilities: ['tools'] }), text: async () => '' });
  const app = await createApp({ env, port: 0, webRoot: dir, engine, secrets, fetch });
  const base = `http://127.0.0.1:${app.port}`;
  try {
    const { code } = (await (await fetch0(`${base}/api/open-code`, { method: 'POST', headers: { 'x-battuta-token': app.token, 'content-type': 'application/json' }, body: '{}' })).json()) as { code: string };
    const { session } = (await (await fetch0(`${base}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code }) })).json()) as { session: string };
    const h = { 'x-battuta-session': session, 'content-type': 'application/json' };
    const post = (path: string, body: unknown = {}) => fetch0(`${base}${path}`, { method: 'POST', headers: h, body: JSON.stringify(body) });
    assert.equal((await post('/api/providers', { preset: 'ollama-cloud' })).status, 201);
    assert.equal((await post('/api/sessions', { cwd: dir, text: 'hola', permissionMode: 'default', model: 'ollama-cloud/gpt-oss:120b' })).status, 201);
    assert.equal((await post('/api/sessions', { cwd: dir, text: 'hola', permissionMode: 'default', model: 'claude/haiku' })).status, 201);
    for (const end = Date.now() + UNTIL_MS; engine.sessions.length < 2 && Date.now() < end;) await new Promise((r) => setTimeout(r, 20));
    // The two start at once: told apart by their model, not by which one started first.
    const other = engine.sessions.find((x) => x.opts.model?.includes('gpt-oss'));
    const claude = engine.sessions.find((x) => x !== other);
    assert.equal(other!.opts.env.ANTHROPIC_AUTH_TOKEN, KEY, 'its own key, from Providers.launchEnv');
    assert.equal(other!.opts.env.BATTUTA_HOME, env.BATTUTA_HOME, 'Battuta’s settings still go');
    for (const s of [other!, claude!]) assert.deepEqual(Object.keys(s.opts.env).filter((k) => k.startsWith('BATTUTA_SECRET_')), []);
    assert.ok(!JSON.stringify(claude!.opts.env).includes(KEY));
  } finally {
    await app.close();
    await cleanup();
  }
});

test('Estado checks the providers: a refused key shows, a new key is checked at once, and no key ever comes back', async () => {
  const { dir, cleanup } = await tempDir();
  const data = new Map<string, string>();
  const secrets: Secrets = { kind: 'env', get: async (n) => data.get(n) ?? null, set: async (n, v) => { data.set(n, v); }, delete: async (n) => { data.delete(n); }, check: async () => ({ ok: true }) };
  let status = 401;
  const urls: string[] = [];
  const fetch: Fetch = async (url) => { urls.push(url); return { ok: status < 400, status, json: async () => ({}), text: async () => '' }; };
  const app = await createApp({ env: { BATTUTA_HOME: join(dir, 'home'), CLAUDE_CONFIG_DIR: join(dir, 'claude'), PATH: process.env.PATH }, port: 0, webRoot: dir, engine: new FakeEngine(), secrets, fetch });
  const base = `http://127.0.0.1:${app.port}`;
  try {
    const { code } = (await (await fetch0(`${base}/api/open-code`, { method: 'POST', headers: { 'x-battuta-token': app.token, 'content-type': 'application/json' }, body: '{}' })).json()) as { code: string };
    const { session } = (await (await fetch0(`${base}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code }) })).json()) as { session: string };
    const h = { 'x-battuta-session': session, 'content-type': 'application/json' };
    const post = (path: string, body: unknown = {}) => fetch0(`${base}${path}`, { method: 'POST', headers: h, body: JSON.stringify(body) });
    type Views = { providers: { id: string; health?: { state: string; counts: boolean } | null }[] };

    const KEY1 = 'made-up-openrouter-key-1';
    assert.equal((await post('/api/providers', { preset: 'openrouter', key: KEY1 })).status, 201);
    // A new provider is checked at once; opening Estado then finds that result.
    for (const end = Date.now() + UNTIL_MS; !urls.length && Date.now() < end;) await new Promise((res) => setTimeout(res, 20));
    const r = await post('/api/provider-checks', {});
    assert.equal(r.status, 200);
    const text = await r.text();
    assert.ok(!text.includes(KEY1), 'the key never comes back');
    assert.equal((JSON.parse(text) as Views).providers[0]!.health?.state, 'bad-key');
    assert.deepEqual(urls, ['https://openrouter.ai/api/v1/key']);
    // Kept: opening Estado again does not call the provider again; «Comprobar ahora» does.
    await post('/api/provider-checks', {});
    assert.equal(urls.length, 1);
    status = 200;
    const forced = (await (await post('/api/provider-checks', { force: true })).json()) as Views;
    assert.equal(forced.providers[0]!.health?.state, 'ok');
    // A new key is checked at once, without opening Estado.
    status = 401;
    assert.equal((await post('/api/providers/openrouter', { key: 'made-up-openrouter-key-2' })).status, 200);
    let state = '';
    for (const end = Date.now() + UNTIL_MS; state !== 'bad-key' && Date.now() < end;) {
      await new Promise((res) => setTimeout(res, 20));
      state = ((await (await fetch0(`${base}/api/providers`, { headers: h })).json()) as Views).providers[0]!.health?.state ?? '';
    }
    assert.equal(state, 'bad-key');
  } finally {
    await app.close();
    await cleanup();
  }
});

test('a custom provider called «Check» is still a provider: its edit is not taken for Estado\'s check', async () => {
  const { dir, cleanup } = await tempDir();
  const data = new Map<string, string>();
  const secrets: Secrets = { kind: 'env', get: async (n) => data.get(n) ?? null, set: async (n, v) => { data.set(n, v); }, delete: async (n) => { data.delete(n); }, check: async () => ({ ok: true }) };
  const fetch: Fetch = async () => ({ ok: false, status: 404, json: async () => ({}), text: async () => '' });
  const app = await createApp({ env: { BATTUTA_HOME: join(dir, 'home'), CLAUDE_CONFIG_DIR: join(dir, 'claude'), PATH: process.env.PATH }, port: 0, webRoot: dir, engine: new FakeEngine(), secrets, fetch });
  const base = `http://127.0.0.1:${app.port}`;
  try {
    const { code } = (await (await fetch0(`${base}/api/open-code`, { method: 'POST', headers: { 'x-battuta-token': app.token, 'content-type': 'application/json' }, body: '{}' })).json()) as { code: string };
    const { session } = (await (await fetch0(`${base}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code }) })).json()) as { session: string };
    const h = { 'x-battuta-session': session, 'content-type': 'application/json' };
    const post = (path: string, body: unknown = {}) => fetch0(`${base}${path}`, { method: 'POST', headers: h, body: JSON.stringify(body) });
    assert.equal((await post('/api/providers', { preset: 'custom', name: 'Check', baseUrl: 'https://gateway.example' })).status, 201);
    const edited = (await (await post('/api/providers/check', { baseUrl: 'https://other.example' })).json()) as { id: string; baseUrl: string };
    assert.deepEqual([edited.id, edited.baseUrl], ['check', 'https://other.example']);
  } finally {
    await app.close();
    await cleanup();
  }
});

test('in a container with no variables, a key typed in Ajustes is saved encrypted on the volume and only its own session gets it', async () => {
  const { dir, cleanup } = await tempDir();
  const engine = new FakeEngine();
  // No secrets store given: the one a container picks by itself, never this machine's keychain.
  const env = { BATTUTA_HOME: join(dir, 'home'), CLAUDE_CONFIG_DIR: join(dir, 'claude'), PATH: process.env.PATH, BATTUTA_CONTAINER: '1' };
  const fetch: Fetch = async (url) => ({ ok: true, status: 200, json: async () => (url.endsWith('/api/tags') ? { models: [{ name: 'gpt-oss:120b' }] } : { capabilities: ['tools'] }), text: async () => '' });
  const app = await createApp({ env, port: 0, webRoot: dir, engine, fetch });
  const base = `http://127.0.0.1:${app.port}`;
  try {
    const { code } = (await (await fetch0(`${base}/api/open-code`, { method: 'POST', headers: { 'x-battuta-token': app.token, 'content-type': 'application/json' }, body: '{}' })).json()) as { code: string };
    const { session } = (await (await fetch0(`${base}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code }) })).json()) as { session: string };
    const h = { 'x-battuta-session': session, 'content-type': 'application/json' };
    const post = (path: string, body: unknown = {}) => fetch0(`${base}${path}`, { method: 'POST', headers: h, body: JSON.stringify(body) });
    const added = await post('/api/providers', { preset: 'ollama-cloud', key: KEY });
    const text = await added.text();
    assert.equal(added.status, 201, text);
    assert.ok(!text.includes(KEY));
    const list = await (await fetch0(`${base}/api/providers`, { headers: h })).text();
    assert.ok(!list.includes(KEY) && list.includes(KEY.slice(-4)), 'only its last characters');
    const stored = await readFile(join(env.BATTUTA_HOME, 'secrets.enc.json'), 'utf8');
    assert.ok(!stored.includes(KEY));
    assert.equal(added.status, 201);
    assert.equal((await post('/api/sessions', { cwd: dir, text: 'hola', permissionMode: 'default', model: 'ollama-cloud/gpt-oss:120b' })).status, 201);
    assert.equal((await post('/api/sessions', { cwd: dir, text: 'hola', permissionMode: 'default', model: 'claude/haiku' })).status, 201);
    for (const end = Date.now() + UNTIL_MS; engine.sessions.length < 2 && Date.now() < end;) await new Promise((r) => setTimeout(r, 20));
    const other = engine.sessions.find((x) => x.opts.model?.includes('gpt-oss'));
    const claude = engine.sessions.find((x) => x !== other);
    assert.equal(other!.opts.env.ANTHROPIC_AUTH_TOKEN, KEY);
    for (const s of [other!, claude!]) {
      assert.equal(s.opts.env.BATTUTA_SECRETS_KEY, undefined);
      assert.ok(!JSON.stringify(s.opts.env).includes(await readFile(join(env.BATTUTA_HOME, 'secrets.key'), 'utf8').then((k) => k.trim())));
    }
    assert.ok(!JSON.stringify(claude!.opts.env).includes(KEY));
  } finally {
    await app.close();
    await cleanup();
  }
});
