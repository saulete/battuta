import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { createApp } from '../src/wiring.ts';
import { FakeEngine } from '../src/engine/fake.ts';
import { tempDir } from './helpers.ts';
import { until } from './until.ts';

test('a closed session takes a new model, also from another provider, and reopens with it', async () => {
  const { dir, cleanup } = await tempDir();
  const work = join(dir, 'work');
  await mkdir(work);
  const engine = new FakeEngine();
  const app = await createApp({ env: { BATTUTA_HOME: join(dir, 'home'), CLAUDE_CONFIG_DIR: join(dir, 'claude'), PATH: process.env.PATH }, port: 0, webRoot: dir, engine });
  const base = `http://127.0.0.1:${app.port}`;
  try {
    const { code } = (await (await fetch(`${base}/api/open-code`, { method: 'POST', headers: { 'x-battuta-token': app.token, 'content-type': 'application/json' }, body: '{}' })).json()) as { code: string };
    const { session } = (await (await fetch(`${base}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code }) })).json()) as { session: string };
    const h = { 'x-battuta-session': session, 'content-type': 'application/json' };
    const post = (path: string, body: unknown = {}) => fetch(`${base}${path}`, { method: 'POST', headers: h, body: JSON.stringify(body) });
    const summary = async (id: string) => ((await (await fetch(`${base}/api/sessions/${id}`, { headers: h })).json()) as { summary: { status: string; modelRef: string | null } }).summary;

    assert.equal((await post('/api/providers', { preset: 'ollama-cloud', key: 'test-key-1234' })).status, 201);
    const { id } = (await (await post('/api/sessions', { cwd: work, text: 'hola', permissionMode: 'default', model: 'claude/haiku' })).json()) as { id: string };
    await until(async () => (await summary(id)).status === 'open', 'the session');
    assert.equal((await post(`/api/sessions/${id}/close`)).status, 204);
    assert.equal((await summary(id)).status, 'closed');

    // No process: the new model is kept in the record, for whichever provider.
    assert.equal((await post(`/api/sessions/${id}/model`, { model: 'ollama-cloud/gpt-oss:120b' })).status, 204);
    const closed = await summary(id);
    assert.equal(closed.status, 'closed');
    assert.equal(closed.modelRef, 'ollama-cloud/gpt-oss:120b');

    assert.equal((await post(`/api/sessions/${id}/reopen`)).status, 204);
    assert.equal((await summary(id)).modelRef, 'ollama-cloud/gpt-oss:120b');
    const before = engine.sessions.length;
    assert.equal((await post(`/api/sessions/${id}/messages`, { text: 'sigue', mode: 'now' })).status, 202);
    await until(() => engine.sessions.length > before, 'the process starts with the new model');
    assert.match(String(engine.sessions.at(-1)!.opts.model), /gpt-oss:120b/);
  } finally { await app.close(); await cleanup(); }
});
