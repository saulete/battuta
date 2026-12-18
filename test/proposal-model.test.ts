import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { SessionProposals, proposeSessionTool, modelServedBy } from '../src/core/session-proposals.ts';
import { validModelRef } from '../src/shared/models.ts';
import { createApp } from '../src/wiring.ts';
import { FakeEngine } from '../src/engine/fake.ts';
import { tempDir, opencodeChosen } from './helpers.ts';
import { until } from './until.ts';

/**
 * The model a coordinator suggests for a proposed session: kept on the proposal when it is
 * written well; refused when not. «Lanzar» checks on the server that the chosen model exists for
 * the person launching it.
 */

test('a model reference is short and plain: provider/model, nothing else', () => {
  for (const ok of ['claude/haiku', 'claude/claude-fable-5-1[1m]', 'ollama-cloud/glm-5.1:cloud', 'openrouter/anthropic/claude-sonnet-4.5', 'claude/opus@20251001']) assert.equal(validModelRef(ok), true, ok);
  assert.equal(validModelRef(`${'p'.repeat(40)}/${'m'.repeat(119)}`), true, '160 characters');
  for (const bad of ['haiku', '/haiku', 'claude/', 'Claude/haiku', 'claude/ha iku', 'claude/<b>x</b>', 'claude/x\ny', `${'p'.repeat(40)}/${'m'.repeat(120)}`, 'claude/«x»']) assert.equal(validModelRef(bad), false, bad);
});

test('propose_session keeps a suggested model and refuses one badly written', async () => {
  const s = new SessionProposals({ newId: (() => { let n = 0; return () => `p${++n}`; })() });
  const tool = proposeSessionTool(s, 'coord', () => ({ projectPath: '/p', open: true, routine: false }), () => {});
  assert.equal(typeof (await tool.run({ prompt: 'Haz esto', model: 'claude/haiku', why: 'Es pequeño' })), 'string');
  assert.equal(s.list()[0]!.draft.model, 'claude/haiku');
  const bad = (await tool.run({ prompt: 'Haz esto', model: 'claude/<script>' })) as { text: string; isError: boolean };
  assert.equal(bad.isError, true);
  assert.match(bad.text, /`model`/);
  assert.equal(s.list().length, 1);
  assert.equal(typeof (await tool.run({ prompt: 'Sin modelo' })), 'string');
  assert.equal(s.list()[1]!.draft.model, undefined);
  assert.equal(typeof (await tool.run({ prompt: 'Con asistente', assistant: 'opencode' })), 'string');
  assert.equal(s.list()[2]!.draft.assistant, 'opencode');
});

test('the server takes the models as the menus offer them', async () => {
  // A catalog with a variant but not its alias: the menus offer the alias.
  const claudeModels = [{ value: 'default' }, { value: 'claude-fable-5-1[1m]' }, { value: 'haiku' }];
  const d = { defaultModel: 'ollama/glm-5.1', claudeModels, providerModels: async (id: string) => (id === 'ollama' ? ['glm-5.1', 'qwen 3+fast'] : null) };
  for (const ok of ['claude/default', 'claude/haiku', 'claude/fable', 'claude/claude-fable-5-1[1m]', 'ollama/glm-5.1', 'ollama/qwen 3+fast']) assert.equal(await modelServedBy(ok, d), true, ok);
  for (const bad of ['claude/opus-9', 'ollama/llama3', 'openrouter/x']) assert.equal(await modelServedBy(bad, d), false, bad);
  assert.equal(await modelServedBy('claude/anything', { ...d, claudeModels: [] }), true, 'no catalog yet: Claude decides');
});

test('a card drawn again from the transcript keeps a suggested model only when written well', async () => {
  const { restoreProposalCards, proposalMark } = await import('../src/shared/proposal-cards.ts');
  const call = (id: string, model: string) => ({ kind: 'tool' as const, id, name: 'mcp__battuta__propose_session', input: { prompt: 'x', model }, running: false, result: { text: `ok ${proposalMark(`p-${id}`)}`, isError: false } });
  const items = restoreProposalCards([call('a', 'claude/haiku'), call('b', 'claude/<b>')], []);
  const drafts = items.filter((i) => i.kind === 'session-proposal').map((i) => (i as { draft: { model?: string } }).draft.model ?? null);
  assert.deepEqual(drafts, ['claude/haiku', null]);
  const withAssistant = { ...call('c', 'claude/haiku'), input: { prompt: 'x', assistant: 'opencode' } };
  const restored = restoreProposalCards([withAssistant], []).find((i) => i.kind === 'session-proposal') as { draft: { assistant?: string } } | undefined;
  assert.equal(restored?.draft.assistant, 'opencode');
});

test('«Lanzar» with a model that does not exist for the person is refused; one that exists goes', async () => {
  const { dir, cleanup } = await tempDir();
  const work = join(dir, 'work');
  await mkdir(work);
  const engine = new FakeEngine();
  const app = await createApp({ env: { BATTUTA_HOME: join(dir, 'home'), CLAUDE_CONFIG_DIR: join(dir, 'claude'), PATH: process.env.PATH }, port: 0, webRoot: dir, engine });
  try {
    const base = `http://127.0.0.1:${app.port}`;
    const { code } = (await (await fetch(`${base}/api/open-code`, { method: 'POST', headers: { 'x-battuta-token': app.token, 'content-type': 'application/json' }, body: '{}' })).json()) as { code: string };
    const { session } = (await (await fetch(`${base}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code }) })).json()) as { session: string };
    const h = { 'x-battuta-session': session, 'content-type': 'application/json' };
    const post = (path: string, body: unknown) => fetch(`${base}${path}`, { method: 'POST', headers: h, body: JSON.stringify(body) });
    const list = async () => (await (await fetch(`${base}/api/session-proposals`, { headers: h })).json()) as { id: string }[];
    const { id: coord } = (await (await post('/api/sessions', { cwd: work, text: 'coordina', permissionMode: 'default' })).json()) as { id: string };
    // Claude's catalog is known once a session has started.
    await until(async () => ((await (await fetch(`${base}/api/catalog`, { headers: h })).json()) as { models: unknown[] }).models.length > 0, 'catalog');
    const tool = engine.sessions.find((x) => x.received[0] === 'coordina')!.opts.tools!.find((t) => t.name === 'propose_session')!;
    await tool.run({ prompt: 'Haz las pruebas', model: 'claude/haiku' });
    const [p] = await list();
    for (const model of ['claude/no-such-model', 'ollama/llama3']) {
      const r = await post(`/api/session-proposals/${p!.id}/accept`, { permissionMode: 'default', model });
      assert.deepEqual([r.status, ((await r.json()) as { error: string }).error], [409, 'model-unavailable'], model);
    }
    assert.equal((await list()).length, 1, 'still waiting');
    const r = await post(`/api/session-proposals/${p!.id}/accept`, { permissionMode: 'default', model: 'claude/haiku' });
    assert.equal(r.status, 201);
  } finally {
    await app.close();
    await cleanup();
  }
});

test('«Lanzar» never takes a model of a provider only OpenCode uses', async () => {
  const { dir, cleanup } = await tempDir();
  const work = join(dir, 'work');
  await mkdir(work);
  const engine = new FakeEngine();
  const data = new Map<string, string>();
  const secrets = { kind: 'env' as const, get: async (n: string) => data.get(n) ?? null, set: async (n: string, v: string) => { data.set(n, v); }, delete: async (n: string) => { data.delete(n); }, check: async () => ({ ok: true as const }) };
  const fetchModels = async () => ({ ok: true, status: 200, json: async () => ({ data: [{ id: 'gpt-6' }] }), text: async () => '' });
  await opencodeChosen(join(dir, 'home'));
  const app = await createApp({ env: { BATTUTA_HOME: join(dir, 'home'), CLAUDE_CONFIG_DIR: join(dir, 'claude'), PATH: process.env.PATH }, port: 0, webRoot: dir, engine, secrets, fetch: fetchModels });
  try {
    const base = `http://127.0.0.1:${app.port}`;
    const { code } = (await (await fetch(`${base}/api/open-code`, { method: 'POST', headers: { 'x-battuta-token': app.token, 'content-type': 'application/json' }, body: '{}' })).json()) as { code: string };
    const { session } = (await (await fetch(`${base}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code }) })).json()) as { session: string };
    const h = { 'x-battuta-session': session, 'content-type': 'application/json' };
    const post = (path: string, body: unknown) => fetch(`${base}${path}`, { method: 'POST', headers: h, body: JSON.stringify(body) });
    assert.equal((await post('/api/providers', { preset: 'openai', key: 'sk-test' })).status, 201);
    // The provider lists the model: only whom it serves keeps it out.
    assert.deepEqual(((await (await fetch(`${base}/api/providers/openai/models`, { headers: h })).json()) as { id: string }[]).map((m) => m.id), ['gpt-6']);
    await post('/api/sessions', { cwd: work, text: 'coordina', permissionMode: 'default' });
    await until(async () => ((await (await fetch(`${base}/api/catalog`, { headers: h })).json()) as { models: unknown[] }).models.length > 0, 'catalog');
    const tool = engine.sessions.find((x) => x.received[0] === 'coordina')!.opts.tools!.find((t) => t.name === 'propose_session')!;
    await tool.run({ prompt: 'Haz las pruebas' });
    const [p] = (await (await fetch(`${base}/api/session-proposals`, { headers: h })).json()) as { id: string }[];
    const r = await post(`/api/session-proposals/${p!.id}/accept`, { permissionMode: 'default', model: 'openai/gpt-6' });
    assert.deepEqual([r.status, ((await r.json()) as { error: string }).error], [409, 'model-unavailable']);
  } finally {
    await app.close();
    await cleanup();
  }
});
