import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createApp } from '../src/wiring.ts';
import { FakeEngine } from '../src/engine/fake.ts';
import type { Fetch } from '../src/core/providers/index.ts';
import type { Defaults } from '../src/shared/api.ts';
import type { Secrets } from '../src/system/secrets.ts';
import { migrateDefaults } from '../src/core/levels/migrate.ts';
import { CAPABILITIES } from '../src/shared/assistants.ts';
import { opencodeChosen, tempDir } from './helpers.ts';

const secrets: Secrets = { kind: 'env', get: async () => null, set: async () => {}, delete: async () => {}, check: async () => ({ ok: true }) };
const fetch0 = globalThis.fetch;

test('migrateDefaults copies the old default to the assistants that serve it; ultracode follows the table', () => {
  const both = migrateDefaults({ model: 'openrouter/glm-5', effort: 'high', ultracode: true }, () => true);
  assert.deepEqual(both, {
    'claude-code': { model: 'openrouter/glm-5', effort: 'high', ultracode: true },
    opencode: { model: 'openrouter/glm-5', effort: 'high', ultracode: false },
  });
  const flipped = {
    ...CAPABILITIES,
    'claude-code': { ...CAPABILITIES['claude-code'], ultracode: false },
    opencode: { ...CAPABILITIES.opencode, ultracode: true },
  };
  assert.deepEqual(migrateDefaults({ model: 'openrouter/glm-5', ultracode: true }, () => true, flipped), {
    'claude-code': { model: 'openrouter/glm-5', ultracode: false },
    opencode: { model: 'openrouter/glm-5', ultracode: true },
  }, 'the table decides, not the name');
  assert.equal(migrateDefaults({ model: 'claude/opus' }, (_, a) => a === 'claude-code')?.['claude-code']?.model, 'claude/opus');
  assert.equal(migrateDefaults({ byAssistant: { opencode: { model: 'x/y', ultracode: false } }, model: 'claude/opus' }, () => true), null, 'already migrated');
  assert.equal(migrateDefaults({}, () => true), null, 'nothing to copy');
});

test('/api/defaults: the old default is copied to byAssistant once, and byAssistant can be set and cleared', async () => {
  const { dir, cleanup } = await tempDir();
  const home = join(dir, 'home');
  await mkdir(home, { recursive: true });
  await writeFile(join(home, 'settings.json'), JSON.stringify({ version: 1, defaults: { model: 'claude/opus', effort: 'high', ultracode: true } }));
  const app = await createApp({ env: { BATTUTA_HOME: home, CLAUDE_CONFIG_DIR: join(dir, 'claude'), PATH: process.env.PATH }, port: 0, webRoot: dir, engine: new FakeEngine(), secrets });
  const base = `http://127.0.0.1:${app.port}`;
  try {
    const { code } = (await (await fetch(`${base}/api/open-code`, { method: 'POST', headers: { 'x-battuta-token': app.token, 'content-type': 'application/json' }, body: '{}' })).json()) as { code: string };
    const { session } = (await (await fetch(`${base}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code }) })).json()) as { session: string };
    const h = { 'x-battuta-session': session, 'content-type': 'application/json' };
    const get = async (): Promise<Defaults> => (await (await fetch(`${base}/api/defaults`, { headers: h })).json()) as Defaults;
    const post = async (body: unknown): Promise<Defaults> => {
      const r = await fetch(`${base}/api/defaults`, { method: 'POST', headers: h, body: JSON.stringify(body) });
      assert.equal(r.status, 200);
      return (await r.json()) as Defaults;
    };

    const migrated = await get();
    assert.deepEqual(migrated.byAssistant?.['claude-code'], { model: 'claude/opus', effort: 'high', ultracode: true });
    assert.equal(migrated.model, 'claude/opus', 'the old field stays as the fallback');
    const saved = JSON.parse(await readFile(join(home, 'settings.json'), 'utf8')) as { defaults: { byAssistant?: unknown } };
    assert.ok(saved.defaults.byAssistant, 'the migration is written');

    const set = await post({ byAssistant: { opencode: { model: 'opencode/big-pickle', effort: 'medium' } } });
    assert.deepEqual(set.byAssistant?.opencode, { model: 'opencode/big-pickle', effort: 'medium', ultracode: false });

    // The old global fields still come from Ajustes: they touch only the assistants that serve
    // that model. Changing the effort must reach the entry defaultFor reads.
    const effort = await post({ effort: 'low' });
    assert.deepEqual(effort.byAssistant?.['claude-code'], { model: 'claude/opus', effort: 'low', ultracode: true });
    assert.deepEqual(effort.byAssistant?.opencode, { model: 'opencode/big-pickle', effort: 'medium', ultracode: false }, 'another assistant is left as it was');

    const model = await post({ model: 'claude/haiku' });
    assert.equal(model.model, 'claude/haiku');
    assert.equal(model.byAssistant?.['claude-code']?.model, 'claude/haiku');
    assert.deepEqual(model.byAssistant?.opencode, { model: 'opencode/big-pickle', effort: 'medium', ultracode: false }, 'the other assistant is not wiped');

    // The table says OpenCode has no ultracode: its own entry stays off.
    const ultra = await post({ ultracode: true });
    assert.equal(ultra.byAssistant?.['claude-code']?.ultracode, true);
    assert.equal(ultra.byAssistant?.opencode?.ultracode, false);
  } finally { await app.close(); await cleanup(); }
});

test('/api/defaults: changing the effort leaves an assistant whose own default is another model of the same provider', async () => {
  const { dir, cleanup } = await tempDir();
  const home = join(dir, 'home');
  await mkdir(home, { recursive: true });
  // One provider serves both assistants; OpenCode's own default is another of its models.
  await writeFile(join(home, 'settings.json'), JSON.stringify({
    version: 1,
    defaults: {
      model: 'ollama-cloud/glm-5.1', effort: 'high',
      byAssistant: {
        'claude-code': { model: 'ollama-cloud/glm-5.1', effort: 'high' },
        opencode: { model: 'ollama-cloud/qwen3', effort: 'medium' },
      },
    },
  }));
  // OpenCode on: the provider serves both assistants, and the entry below is its own default.
  await opencodeChosen(home);
  const data = new Map<string, string>();
  const secrets: Secrets = { kind: 'env', get: async (n) => data.get(n) ?? null, set: async (n, v) => { data.set(n, v); }, delete: async (n) => { data.delete(n); }, check: async () => ({ ok: true }) };
  const fetch: Fetch = async () => ({ ok: true, status: 200, json: async () => ({ models: [] }), text: async () => '' });
  const app = await createApp({ env: { BATTUTA_HOME: home, CLAUDE_CONFIG_DIR: join(dir, 'claude'), PATH: process.env.PATH }, port: 0, webRoot: dir, engine: new FakeEngine(), secrets, fetch });
  const base = `http://127.0.0.1:${app.port}`;
  try {
    const { code } = (await (await fetch0(`${base}/api/open-code`, { method: 'POST', headers: { 'x-battuta-token': app.token, 'content-type': 'application/json' }, body: '{}' })).json()) as { code: string };
    const { session } = (await (await fetch0(`${base}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code }) })).json()) as { session: string };
    const h = { 'x-battuta-session': session, 'content-type': 'application/json' };
    assert.equal((await fetch0(`${base}/api/providers`, { method: 'POST', headers: h, body: JSON.stringify({ preset: 'ollama-cloud', key: 'test-key-1234' }) })).status, 201);

    // The old global field still comes from Ajustes: it is the effort of the global model, so the
    // entry that starts with another model of the same provider keeps its own.
    const r = await fetch0(`${base}/api/defaults`, { method: 'POST', headers: h, body: JSON.stringify({ effort: 'low' }) });
    assert.equal(r.status, 200);
    const d = (await r.json()) as Defaults;
    assert.deepEqual(d.byAssistant?.['claude-code'], { model: 'ollama-cloud/glm-5.1', effort: 'low', ultracode: false });
    assert.deepEqual(d.byAssistant?.opencode, { model: 'ollama-cloud/qwen3', effort: 'medium', ultracode: false }, 'another model keeps its own effort');
  } finally { await app.close(); await cleanup(); }
});
