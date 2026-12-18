import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { mkdir } from 'node:fs/promises';
import { createApp } from '../src/wiring.ts';
import { FakeEngine } from '../src/engine/fake.ts';
import type { Secrets } from '../src/system/secrets.ts';
import { tempDir } from './helpers.ts';
import { until } from './until.ts';

/**
 * A default model of OpenCode's never blocks Claude Code nor reaches its sessions: its
 * start-up is ready, and a template routine of Claude Code's runs with Claude Code's own default.
 */
const secrets: Secrets = { kind: 'env', get: async () => null, set: async () => {}, delete: async () => {}, check: async () => ({ ok: true }) };

test('an OpenCode default model: Claude Code ready, its template routines with its own default', async () => {
  const { dir, cleanup } = await tempDir();
  const work = join(dir, 'work');
  await mkdir(work);
  const engine = new FakeEngine();
  const app = await createApp({ env: { BATTUTA_HOME: join(dir, 'home'), CLAUDE_CONFIG_DIR: join(dir, 'claude'), PATH: process.env.PATH, LANG: 'es' }, port: 0, webRoot: dir, engine, secrets });
  const base = `http://127.0.0.1:${app.port}`;
  const { code } = (await (await fetch(`${base}/api/open-code`, { method: 'POST', headers: { 'x-battuta-token': app.token, 'content-type': 'application/json' }, body: '{}' })).json()) as { code: string };
  const { session } = (await (await fetch(`${base}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code }) })).json()) as { session: string };
  const h = { 'x-battuta-session': session, 'content-type': 'application/json' };
  const post = (p: string, b: unknown = {}) => fetch(`${base}${p}`, { method: 'POST', headers: h, body: JSON.stringify(b) });
  const get = async <T>(p: string) => (await (await fetch(`${base}${p}`, { headers: h })).json()) as T;
  try {
    assert.equal((await post('/api/defaults', { model: 'opencode/big-pickle' })).status, 200);
    await until(async () => (await get<{ startup?: { code: string } }>('/api/state')).startup?.code !== undefined, 'start-up known');
    const st = await get<{ startup?: { code: string; block: boolean } }>('/api/state');
    assert.notEqual(st.startup?.code, 'model-unavailable', 'never blocked by a model it does not use');
    assert.equal(st.startup?.block, false);
    assert.equal((await get<{ model: string | null }>('/api/defaults')).model, 'opencode/big-pickle', 'kept, not deleted');
    // A default of a provider that is gone: not used, and Claude Code is not blocked by it.
    assert.equal((await post('/api/defaults', { model: 'borrado/x' })).status, 200);
    await until(async () => (await get<{ startup?: { block: boolean } }>('/api/state')).startup?.block === false, 'not blocked');
    assert.equal((await post('/api/defaults', { model: 'opencode/big-pickle' })).status, 200);

    // A template routine of Claude Code's: no model of OpenCode's reaches its run.
    await post('/api/projects', { path: work });
    const templates = (await get<{ templates?: { id: string }[] }>('/api/routines')).templates ?? [];
    assert.ok(templates.length > 0, 'templates offered');
    {
      const made = await post(`/api/routines/templates/${templates[0]!.id}/use`, { projectPath: work, time: '09:00' });
      assert.equal(made.status, 201, await made.clone().text());
      const { routine } = (await made.json()) as { routine: { id: string } };
      const before = engine.sessions.length;
      await post(`/api/routines/${routine.id}/run`, {});
      await until(async () => engine.sessions.length > before, 'its run started');
      assert.equal(engine.sessions.at(-1)!.opts.model, undefined, 'Claude Code with its own default');
    }
  } finally { await app.close(); await cleanup(); }
});
