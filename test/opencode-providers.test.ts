import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { readFile } from 'node:fs/promises';
import type { Secrets } from '../src/system/secrets.ts';
import { Providers, ProviderError, type Fetch } from '../src/core/providers/index.ts';
import { tempDir } from './helpers.ts';

/**
 * OpenCode's providers: added in Ajustes like any other, the key pasted by hand into the secret
 * store; each one says which assistants it serves; a session gets only its own provider's key, in
 * OpenCode's configuration, with that provider the only one on. Seen only while OpenCode is tried by
 * the person turns it on.
 */
function memorySecrets(): Secrets & { data: Map<string, string> } {
  const data = new Map<string, string>();
  return { kind: 'env', data, get: async (n) => data.get(n) ?? null, set: async (n, v) => { data.set(n, v); }, delete: async (n) => { data.delete(n); }, check: async () => ({ ok: true }) };
}

function net(status = 200) {
  const calls: { url: string; headers: Record<string, string> }[] = [];
  const fetch: Fetch = async (url, init) => {
    calls.push({ url, headers: init?.headers ?? {} });
    const body = url.includes('generativelanguage') ? { models: [{ name: 'models/gemini-3-pro', displayName: 'Gemini 3 Pro', supportedGenerationMethods: ['generateContent'] }] } : { data: [{ id: 'gpt-6' }, { id: 'gpt-6-mini' }] };
    return { ok: status < 400, status, json: async () => body, text: async () => JSON.stringify(body) };
  };
  return { fetch, calls };
}

async function setup(opencode: boolean, status = 200) {
  const { dir, cleanup } = await tempDir();
  const secrets = memorySecrets();
  const n = net(status);
  const p = new Providers({ home: dir, secrets, fetch: n.fetch, opencode: () => opencode });
  await p.load();
  return { dir, secrets, n, p, cleanup };
}

test('without OpenCode on, its own providers are neither offered nor taken; the shared ones say only Claude Code', async () => {
  const s = await setup(false);
  try {
    const ids = s.p.presets().map((x) => x.id);
    for (const only of ['opencode-go', 'openai', 'google', 'groq', 'mistral', 'xai']) assert.ok(!ids.includes(only), only);
    assert.ok(ids.includes('openrouter'));
    assert.ok(s.p.presets().every((x) => x.assistants!.join() === 'claude-code'));
    await assert.rejects(s.p.add({ preset: 'openai', key: 'sk-x' }), (e: unknown) => e instanceof ProviderError && e.code === 'bad-preset');
  } finally { await s.cleanup(); }
});

test('with OpenCode on: its providers offered, each one saying whom it serves; the key in the store, never in the file', async () => {
  const s = await setup(true);
  try {
    const by = Object.fromEntries(s.p.presets().map((x) => [x.id, x.assistants!.join(',')]));
    assert.equal(by['opencode-go'], 'opencode', 'its own subscription');
    assert.equal(by.openai, 'opencode');
    assert.equal(by.google, 'opencode');
    assert.equal(by.openrouter, 'claude-code,opencode', 'one key for both');
    assert.equal(by.deepseek, 'claude-code,opencode');
    assert.equal(by.ollama, 'claude-code', 'Ollama on this machine: Claude Code only, for now');
    const v = await s.p.add({ preset: 'openai', key: ' sk-proj-abcdef123456 ' });
    assert.deepEqual([v.id, v.assistants], ['openai', ['opencode']]);
    assert.equal(s.secrets.data.get('provider.openai'), 'sk-proj-abcdef123456');
    assert.ok(!(await readFile(join(s.dir, 'providers.json'), 'utf8')).includes('sk-proj'));
  } finally { await s.cleanup(); }
});

test('a Claude Code session never takes an OpenCode-only provider', async () => {
  const s = await setup(true);
  try {
    await s.p.add({ preset: 'openai', key: 'sk-x' });
    await s.p.add({ preset: 'opencode-go', key: 'sk-go' });
    await assert.rejects(s.p.launchEnv('openai', 'gpt-6'), (e: unknown) => e instanceof ProviderError && e.code === 'other-assistant');
    await assert.rejects(s.p.launchEnv('opencode-go', 'kimi-k3'), (e: unknown) => e instanceof ProviderError && e.code === 'other-assistant');
  } finally { await s.cleanup(); }
});

test('an OpenCode session gets only its provider\'s key, in OpenCode\'s configuration, that provider the only one on', async () => {
  const s = await setup(true);
  try {
    await s.p.add({ preset: 'openai', key: 'sk-openai' });
    await s.p.add({ preset: 'opencode-go', key: 'sk-go' });
    await s.p.add({ preset: 'openrouter', key: 'sk-or' });
    await s.p.add({ preset: 'kimi', key: 'sk-kimi' });
    await s.p.add({ preset: 'ollama' });
    assert.deepEqual(await s.p.opencodeLaunch('openai'), { provider: 'openai', config: { provider: { openai: { options: { apiKey: 'sk-openai' } } }, enabled_providers: ['openai'] } });
    assert.deepEqual(await s.p.opencodeLaunch('opencode-go'), { provider: 'opencode-go', config: { provider: { 'opencode-go': { options: { apiKey: 'sk-go' } } }, enabled_providers: ['opencode-go'] } }, 'OpenCode\'s own name for it');
    assert.deepEqual(await s.p.opencodeLaunch('openrouter'), { provider: 'openrouter', config: { provider: { openrouter: { options: { apiKey: 'sk-or' } } }, enabled_providers: ['openrouter'] } });
    assert.equal((await s.p.opencodeLaunch('kimi')).provider, 'moonshotai', 'OpenCode\'s own name for it');
    await assert.rejects(s.p.opencodeLaunch('ollama'), (e: unknown) => e instanceof ProviderError && e.code === 'other-assistant');
    await s.p.add({ preset: 'groq' });
    await assert.rejects(s.p.opencodeLaunch('groq'), (e: unknown) => e instanceof ProviderError && e.code === 'no-key');
    // OpenRouter edited to a company gateway: its key is the gateway's, never sent to OpenRouter by OpenCode.
    await s.p.edit('openrouter', { baseUrl: 'https://gw.example.com/anthropic' });
    await assert.rejects(s.p.opencodeLaunch('openrouter'), (e: unknown) => e instanceof ProviderError && e.code === 'other-address');
    assert.equal(s.p.servesClaude('openrouter'), true);
    assert.equal(s.p.servesClaude('openai'), false, 'proposals and menus ask this');
    assert.equal(s.p.servesClaude('nobody'), false);
  } finally { await s.cleanup(); }
});

test('OpenCode-only providers: their models and Estado\'s key check on their own API, with their own way of sending the key', async () => {
  const s = await setup(true);
  try {
    await s.p.add({ preset: 'openai', key: 'sk-openai' });
    await s.p.add({ preset: 'google', key: 'AIza-key' });
    await s.p.add({ preset: 'opencode-go', key: 'sk-go' });
    assert.deepEqual((await s.p.models('openai')).map((m) => m.id), ['gpt-6', 'gpt-6-mini']);
    assert.deepEqual((await s.p.models('google')).map((m) => m.id), ['gemini-3-pro']);
    assert.deepEqual((await s.p.models('opencode-go')).map((m) => m.id), ['gpt-6', 'gpt-6-mini']);
    const openai = s.n.calls.find((c) => c.url === 'https://api.openai.com/v1/models')!;
    assert.equal(openai.headers.authorization, 'Bearer sk-openai');
    assert.equal(openai.headers['x-api-key'], undefined, 'never the Claude API\'s headers');
    const go = s.n.calls.find((c) => c.url === 'https://opencode.ai/inference/go/v1/models')!;
    assert.equal(go.headers.authorization, 'Bearer sk-go', 'its list is under Go\'s own path');
    assert.equal(go.headers['x-api-key'], undefined);
    const google = s.n.calls.find((c) => c.url.startsWith('https://generativelanguage.googleapis.com/'))!;
    assert.equal(google.headers['x-goog-api-key'], 'AIza-key');
    assert.equal(google.headers.authorization, undefined);
    assert.ok(!google.url.includes('AIza'), 'never in the address');
    assert.equal((await s.p.check('openai', { force: true })).state, 'ok');
    assert.equal((await s.p.check('google', { force: true })).state, 'ok');
    assert.equal((await s.p.check('opencode-go', { force: true })).state, 'ok');
  } finally { await s.cleanup(); }
  const bad = await setup(true, 401);
  try {
    await bad.p.add({ preset: 'google', key: 'wrong' });
    assert.equal((await bad.p.check('google', { force: true })).state, 'bad-key');
  } finally { await bad.cleanup(); }
  // Gemini answers a key that is not valid with 400.
  const gemini = await setup(true, 400);
  try {
    await gemini.p.add({ preset: 'google', key: 'wrong' });
    assert.equal((await gemini.p.check('google', { force: true })).state, 'bad-key');
  } finally { await gemini.cleanup(); }
});

test('Uso: a local provider\'s address, and OpenCode\'s name for a provider in Battuta\'s', async () => {
  const s = await setup(true);
  try {
    const local = await s.p.add({ preset: 'custom', name: 'LM Studio', baseUrl: 'http://127.0.0.1:1234', key: 'x' });
    const remote = await s.p.add({ preset: 'custom', name: 'Gateway', baseUrl: 'https://llm.example.com', key: 'x' });
    const kimi = await s.p.add({ preset: 'kimi', key: 'sk-x' });
    assert.equal(s.p.local(local.id), true);
    assert.equal(s.p.local(remote.id), false);
    assert.equal(s.p.local('nobody'), false);
    const docker = await s.p.add({ preset: 'custom', name: 'Host', baseUrl: 'http://host.docker.internal:11434', key: 'x' });
    const lan = await s.p.add({ preset: 'custom', name: 'LAN', baseUrl: 'https://192.168.1.20:8000', key: 'x' });
    assert.equal(s.p.local(docker.id), true, 'from a container, the machine that runs it');
    assert.equal(s.p.local(lan.id), false, 'another machine of the network may charge');
    const named = await s.p.add({ preset: 'custom', name: 'Named', baseUrl: 'https://127.gateway.example.com', key: 'x' });
    assert.equal(s.p.local(named.id), false, 'a public name that starts with 127. is not this machine');
    assert.equal(s.p.idFor('opencode', 'moonshotai'), kimi.id);
    assert.equal(s.p.idFor('opencode', 'opencode'), 'opencode', 'its own provider keeps its name');
    assert.equal(s.p.idFor('claude-code', 'moonshotai'), 'moonshotai', 'Claude Code\'s names are Battuta\'s already');
  } finally { await s.cleanup(); }
});
