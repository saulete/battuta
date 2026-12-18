import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { readFile } from 'node:fs/promises';
import { CUSTOM, OPENAI_CUSTOM, Providers, ProviderError, openAiAddress, opencodeProviderName, type Fetch } from '../src/core/providers/index.ts';
import type { Secrets } from '../src/system/secrets.ts';
import { tempDir } from './helpers.ts';

/**
 * «Otro compatible con OpenAI» (spec 6): a service added by hand that speaks OpenAI's API, for
 * OpenCode only. Its base URL is the one the service documents (usually ending in /v1); its key is
 * optional; its models come from <base>/models or are typed by hand; the short question goes to
 * <base>/chat/completions. OpenCode knows it under a prefixed id, which never reaches the page.
 */
function memorySecrets(): Secrets & { data: Map<string, string> } {
  const data = new Map<string, string>();
  return { kind: 'env', data, get: async (n) => data.get(n) ?? null, set: async (n, v) => { data.set(n, v); }, delete: async (n) => { data.delete(n); }, check: async () => ({ ok: true }) };
}

type Call = { url: string; method: string; headers: Record<string, string>; body?: string };

function net(o: { models?: boolean; chatStatus?: number; modelsStatus?: number } = {}) {
  const calls: Call[] = [];
  const fetch: Fetch = async (url, init) => {
    calls.push({ url, method: init?.method ?? 'GET', headers: init?.headers ?? {}, ...(init?.body !== undefined ? { body: init.body } : {}) });
    const path = new URL(url).pathname;
    const json = (body: unknown, status = 200) => ({ ok: status < 400, status, json: async () => body, text: async () => JSON.stringify(body) });
    if (path.endsWith('/models')) {
      if (o.models === false) throw Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNREFUSED' } });
      return json({ data: [{ id: 'qwen2.5' }, { id: 'llama3' }] }, o.modelsStatus ?? 200);
    }
    if (path.endsWith('/chat/completions')) {
      if ((o.chatStatus ?? 200) >= 400) return json({ error: { message: 'no' } }, o.chatStatus);
      return json({ choices: [{ message: { content: 'hola desde el servicio' } }], usage: { prompt_tokens: 3, completion_tokens: 2 } });
    }
    return json({ error: 'no' }, 404);
  };
  return { fetch, calls };
}

async function setup(opencode = true, o: Parameters<typeof net>[0] = {}) {
  const { dir, cleanup } = await tempDir();
  const secrets = memorySecrets();
  const n = net(o);
  const p = new Providers({ home: dir, secrets, fetch: n.fetch, opencode: () => opencode });
  await p.load();
  return { dir, secrets, n, p, cleanup };
}

const LOCAL = { preset: OPENAI_CUSTOM, name: 'LM Studio', baseUrl: 'http://localhost:1234' };

test('without OpenCode on, it is neither offered nor taken; with it off later, it serves nobody', async () => {
  const off = await setup(false);
  try {
    await assert.rejects(off.p.add(LOCAL), (e: unknown) => e instanceof ProviderError && e.code === 'bad-preset');
    assert.deepEqual(off.p.views(), []);
  } finally { await off.cleanup(); }

  const on = await setup(true);
  try {
    const v = await on.p.add(LOCAL);
    assert.deepEqual(v.assistants, ['opencode']);
    const later = new Providers({ home: on.dir, secrets: on.secrets, fetch: on.n.fetch, opencode: () => false });
    await later.load();
    const seen = later.views()[0]!;
    assert.deepEqual(seen.assistants, []);
    assert.equal(later.serves(v.id, 'opencode'), false);
    await assert.rejects(later.opencodeLaunch(v.id, 'qwen2.5'), (e: unknown) => e instanceof ProviderError && e.code === 'other-assistant');
  } finally { await on.cleanup(); }
});

test('«custom-openai» is never offered as a preset: it is added by hand, many times, under a name', async () => {
  const s = await setup();
  try {
    assert.ok(!s.p.presets().some((p) => p.id === OPENAI_CUSTOM));
    assert.ok(s.p.presets().some((p) => p.id === 'openai'), 'the prepared ones are still offered');
  } finally { await s.cleanup(); }
});

test('with OpenCode on, the server says both «Otro» kinds can be added now', async () => {
  const s = await setup(true);
  try {
    assert.deepEqual(s.p.byHandPresets(), [CUSTOM, OPENAI_CUSTOM]);
  } finally { await s.cleanup(); }
});

test('with OpenCode off, the server says only «Otro compatible con Claude» can be added now', async () => {
  const s = await setup(false);
  try {
    assert.deepEqual(s.p.byHandPresets(), [CUSTOM]);
  } finally { await s.cleanup(); }
});

test('added with and without a key, edited, and removed: the key stays with its origin and never in the file', async () => {
  const s = await setup();
  try {
    const plain = await s.p.add(LOCAL);
    assert.deepEqual([plain.id, plain.baseUrl, plain.needsKey, plain.keyOptional, plain.keySource], ['lm-studio', 'http://localhost:1234/v1', false, true, null]);
    assert.deepEqual(plain.assistants, ['opencode']);

    const withKey = await s.p.add({ preset: OPENAI_CUSTOM, name: 'Casa', baseUrl: 'https://192.168.1.20:8000/v1', key: ' casa-key-9f3a ' });
    assert.equal(withKey.keySource, 'saved');
    assert.equal(withKey.keyHint, '9f3a');
    assert.equal(s.secrets.data.get(`provider.${withKey.id}`), 'casa-key-9f3a');
    assert.ok(!(await readFile(join(s.dir, 'providers.json'), 'utf8')).includes('casa-key-9f3a'));

    await assert.rejects(s.p.add(LOCAL), (e: unknown) => e instanceof ProviderError && e.code === 'exists');
    await assert.rejects(s.p.add({ preset: OPENAI_CUSTOM, name: 'OpenAI', baseUrl: 'http://localhost:1236' }), (e: unknown) => e instanceof ProviderError && e.code === 'bad-name');

    // The name and the address can change; a new path on the same origin keeps the key.
    const renamed = await s.p.edit(withKey.id, { name: 'Casa de la oficina', baseUrl: 'https://192.168.1.20:8000/v2' });
    assert.deepEqual([renamed.name, renamed.baseUrl, renamed.keySource], ['Casa de la oficina', 'https://192.168.1.20:8000/v2', 'saved']);
    // Another origin drops the key: OpenCode would never send it there.
    const moved = await s.p.edit(withKey.id, { baseUrl: 'https://192.168.1.21:8000/v1' });
    assert.deepEqual([moved.baseUrl, moved.keySource, moved.keyHint], ['https://192.168.1.21:8000/v1', null, null]);
    assert.equal(s.secrets.data.has(`provider.${withKey.id}`), false);
    assert.equal((await s.p.edit(withKey.id, { key: 'new-key-7c2d' })).keySource, 'saved');

    await s.p.remove(plain.id);
    assert.equal(s.p.views().some((v) => v.id === plain.id), false);
    assert.equal(s.secrets.data.has(`provider.${plain.id}`), false);
  } finally { await s.cleanup(); }
});

test('it never serves Claude Code: no launch environment, and its short call is Chat Completions', async () => {
  const s = await setup();
  try {
    const v = await s.p.add(LOCAL);
    assert.equal(s.p.servesClaude(v.id), false);
    assert.equal(s.p.serves(v.id, 'claude-code'), false);
    assert.equal(s.p.serves(v.id, 'opencode'), true);
    assert.equal(s.p.apiOf(v.id), 'chat');
    await assert.rejects(s.p.launchEnv(v.id, 'qwen2.5'), (e: unknown) => e instanceof ProviderError && e.code === 'other-assistant');
  } finally { await s.cleanup(); }
});

test('its OpenCode configuration: OpenAI-compatible, its base URL, its key only if there is one, its models', async () => {
  const s = await setup();
  try {
    const plain = await s.p.add(LOCAL);
    const config = await s.p.opencodeLaunch(plain.id, 'qwen2.5');
    assert.deepEqual(config, {
      provider: 'battuta-lm-studio',
      config: {
        provider: {
          'battuta-lm-studio': {
            npm: '@ai-sdk/openai-compatible',
            name: 'LM Studio',
            options: { baseURL: 'http://localhost:1234/v1' },
            models: { 'qwen2.5': { name: 'qwen2.5' } },
          },
        },
        enabled_providers: ['battuta-lm-studio'],
      },
    });
    assert.equal(s.p.idFor('opencode', config.provider), plain.id);
    assert.equal(s.p.views()[0]!.name, 'LM Studio');
    assert.ok(!JSON.stringify(s.p.views()).includes('battuta-'), 'the page never sees the OpenCode name');

    const withKey = await s.p.add({ preset: OPENAI_CUSTOM, name: 'Casa', baseUrl: 'https://192.168.1.20:8000', key: 'sk-casa' });
    const keyed = await s.p.opencodeLaunch(withKey.id, 'qwen2.5');
    const block = keyed.config.provider['battuta-casa'] as { options: { baseURL: string; apiKey?: string } };
    assert.deepEqual(block.options, { baseURL: 'https://192.168.1.20:8000/v1', apiKey: 'sk-casa' });
    assert.deepEqual(keyed.config.enabled_providers, ['battuta-casa'], 'only that provider is on');
  } finally { await s.cleanup(); }
});

test('an already started session opens again with its model after a restart: the chosen one goes in, no cache needed', async () => {
  const s = await setup();
  try {
    const v = await s.p.add({ preset: OPENAI_CUSTOM, name: 'LM Studio', baseUrl: 'http://localhost:1234' });
    await s.p.models(v.id);
    // A restart: same providers.json, a fresh instance with no list in memory.
    const restarted = new Providers({ home: s.dir, secrets: s.secrets, fetch: s.n.fetch, opencode: () => true });
    await restarted.load();
    const config = await restarted.opencodeLaunch(v.id, 'qwen2.5');
    const block = config.config.provider[opencodeProviderName(v.id)] as { models: Record<string, unknown> };
    assert.ok(block.models['qwen2.5'], 'the chosen model is in the configuration');
    assert.equal(restarted.idFor('opencode', config.provider), v.id, 'and it maps back to the person’s provider');
  } finally { await s.cleanup(); }
});

test('an address with a user and a password is refused: it would be kept in clear and fetch would reject it', async () => {
  const s = await setup();
  try {
    await assert.rejects(
      s.p.add({ preset: OPENAI_CUSTOM, name: 'Credenciales', baseUrl: 'https://usuario:secreto@llm.example.com/v1' }),
      (e: unknown) => e instanceof ProviderError && e.code === 'bad-address',
    );
    assert.deepEqual(s.p.views(), [], 'nothing saved');
  } finally { await s.cleanup(); }
});

test('the address with and without /v1, and a path of its own, decide where the models and the short call live', async () => {
  assert.deepEqual(openAiAddress('http://localhost:1234'), { baseUrl: 'http://localhost:1234/v1', addedV1: true });
  assert.deepEqual(openAiAddress('http://localhost:1234/v1/'), { baseUrl: 'http://localhost:1234/v1', addedV1: false });
  assert.deepEqual(openAiAddress('https://llm.example.com/openai/v1/'), { baseUrl: 'https://llm.example.com/openai/v1', addedV1: false });
  const s = await setup();
  try {
    assert.equal((await s.p.add({ preset: OPENAI_CUSTOM, name: 'Sin ruta', baseUrl: 'http://localhost:1236' })).addedV1, true);
    const v = await s.p.add({ preset: OPENAI_CUSTOM, name: 'Puerta', baseUrl: 'https://llm.example.com/openai/v1/' });
    assert.equal(v.baseUrl, 'https://llm.example.com/openai/v1');
    assert.equal(v.addedV1, undefined, 'a path already there is not announced');
    await s.p.models(v.id);
    assert.equal(s.n.calls.find((c) => c.method === 'GET')!.url, 'https://llm.example.com/openai/v1/models');
    await s.p.complete(v.id, 'qwen2.5', { user: 'hola', maxTokens: 8 });
    assert.equal(s.n.calls.at(-1)!.url, 'https://llm.example.com/openai/v1/chat/completions');
  } finally { await s.cleanup(); }
});

test('models read from /models and written by hand; a service that does not list them still keeps the hand-typed ones', async () => {
  const s = await setup();
  try {
    const v = await s.p.add(LOCAL);
    assert.deepEqual((await s.p.models(v.id)).map((m) => m.id), ['qwen2.5', 'llama3']);
    const edited = await s.p.edit(v.id, { models: ['mi-modelo'] });
    assert.deepEqual(edited.models, ['mi-modelo']);
    assert.deepEqual((await s.p.models(v.id)).map((m) => m.id), ['mi-modelo', 'qwen2.5', 'llama3']);
  } finally { await s.cleanup(); }

  const silent = await setup(true, { models: false });
  try {
    const v = await silent.p.add(LOCAL);
    await silent.p.edit(v.id, { models: ['a-mano'] });
    assert.deepEqual((await silent.p.models(v.id)).map((m) => m.id), ['a-mano']);
  } finally { await silent.cleanup(); }
});

test('the short question against a fake service: Chat Completions, optional key, and 0 for a local one only', async () => {
  const s = await setup();
  try {
    const local = await s.p.add(LOCAL);
    const answer = await s.p.complete(local.id, 'qwen2.5', { user: 'hola', maxTokens: 8 });
    assert.equal(answer.text, 'hola desde el servicio');
    assert.deepEqual([answer.costUsd, answer.costSource], [0, 'plan']);
    assert.equal(s.n.calls.at(-1)!.headers.authorization, undefined, 'no key, no header');
    assert.deepEqual(JSON.parse(s.n.calls.at(-1)!.body!), { model: 'qwen2.5', max_tokens: 8, temperature: 0, messages: [{ role: 'user', content: 'hola' }] });
  } finally { await s.cleanup(); }

  const remote = await setup(true, { chatStatus: 200 });
  try {
    const v = await remote.p.add({ preset: OPENAI_CUSTOM, name: 'Fuera', baseUrl: 'https://llm.example.com/v1', key: 'sk-fuera' });
    const answer = await remote.p.complete(v.id, 'qwen2.5', { user: 'hola', maxTokens: 8 });
    assert.deepEqual([answer.costUsd, answer.costSource], [null, 'none'], 'not local: no price is invented');
    assert.equal(remote.n.calls.at(-1)!.headers.authorization, 'Bearer sk-fuera');
  } finally { await remote.cleanup(); }
});

test('«Probar» and Estado read <base>/models: 200, 401, 403 and 302, with the key as a Bearer and no Claude header', async () => {
  for (const [status, test, health] of [
    [200, { ok: true }, 'ok'],
    [401, { ok: false, error: 'no-key' }, 'no-key'],
    [403, { ok: false, error: 'rejected' }, 'rejected'],
    [302, { ok: false, error: 'redirect' }, 'unreachable'],
  ] as const) {
    const s = await setup(true, { modelsStatus: status });
    try {
      const v = await s.p.add(LOCAL);
      s.n.calls.length = 0;
      assert.deepEqual(await s.p.test(v.id), test, `status ${status}: Probar`);
      assert.equal((await s.p.check(v.id, { force: true })).state, health, `status ${status}: Estado`);
      const call = s.n.calls.find((c) => c.url.endsWith('/models'))!;
      assert.equal(call.url, 'http://localhost:1234/v1/models');
      assert.equal(call.headers.authorization, undefined, 'no key, no header');
      assert.equal(call.headers['anthropic-version'], undefined, 'never the Claude API of a chat provider');
    } finally { await s.cleanup(); }
  }

  const keyed = await setup(true, { modelsStatus: 401 });
  try {
    const v = await keyed.p.add({ ...LOCAL, key: 'sk-local' });
    keyed.n.calls.length = 0;
    assert.deepEqual(await keyed.p.test(v.id), { ok: false, error: 'bad-key' });
    const call = keyed.n.calls.find((c) => c.url.endsWith('/models'))!;
    assert.equal(call.headers.authorization, 'Bearer sk-local');
    assert.equal(call.headers['anthropic-version'], undefined);
  } finally { await keyed.cleanup(); }
});

test('editing the address normalises it too: without a path, /v1 is added; with one, it is kept', async () => {
  const s = await setup();
  try {
    const v = await s.p.add(LOCAL);
    const added = await s.p.edit(v.id, { baseUrl: 'http://localhost:1234' });
    assert.deepEqual([added.baseUrl, added.addedV1], ['http://localhost:1234/v1', true]);
    const kept = await s.p.edit(v.id, { baseUrl: 'http://localhost:1234/otra/' });
    assert.deepEqual([kept.baseUrl, kept.addedV1], ['http://localhost:1234/otra', undefined]);
  } finally { await s.cleanup(); }
});

test('the «Otro compatible con Claude» of today is untouched', async () => {
  const s = await setup();
  try {
    const v = await s.p.add({ preset: 'custom', name: 'Mi pasarela', baseUrl: 'https://gw.example.com/anthropic', key: 'gw-key' });
    assert.deepEqual([v.baseUrl, v.assistants, v.keyOptional], ['https://gw.example.com/anthropic', ['claude-code'], undefined]);
    assert.equal(s.p.apiOf(v.id), 'messages');
    assert.equal(s.p.servesClaude(v.id), true);
    assert.equal((await s.p.launchEnv(v.id, 'm')).ANTHROPIC_BASE_URL, 'https://gw.example.com/anthropic');
    await assert.rejects(s.p.opencodeLaunch(v.id), (e: unknown) => e instanceof ProviderError && e.code === 'other-assistant');
  } finally { await s.cleanup(); }
});
