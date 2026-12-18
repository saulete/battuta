import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, readFile, realpath } from 'node:fs/promises';
import { join } from 'node:path';
import { createApp } from '../src/wiring.ts';
import { FakeEngine } from '../src/engine/fake.ts';
import { tempDir } from './helpers.ts';

/** The session's switch «read and search without asking inside this folder», by its own route. */
test('the reads switch goes with the session and its person, and is saved apart from the rules', async () => {
  const { dir, cleanup } = await tempDir();
  const home = join(dir, 'home');
  await mkdir(join(dir, 'shop'), { recursive: true });
  const shop = await realpath(join(dir, 'shop'));
  const app = await createApp({ env: { BATTUTA_HOME: home, CLAUDE_CONFIG_DIR: join(dir, 'claude'), PATH: process.env.PATH, LANG: 'en_US.UTF-8' }, port: 0, webRoot: dir, engine: new FakeEngine() });
  try {
    const base = `http://127.0.0.1:${app.port}`;
    const { code } = (await (await fetch(`${base}/api/open-code`, { method: 'POST', headers: { 'x-battuta-token': app.token, 'content-type': 'application/json' }, body: '{}' })).json()) as { code: string };
    const { session } = (await (await fetch(`${base}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code }) })).json()) as { session: string };
    const h = { 'x-battuta-session': session, 'content-type': 'application/json' };
    const get = async (path: string) => (await (await fetch(`${base}${path}`, { headers: h })).json()) as { on?: boolean };
    const post = (path: string, body: unknown = {}) => fetch(`${base}${path}`, { method: 'POST', headers: h, body: JSON.stringify(body) });
    await post('/api/projects', { path: shop });
    const { id } = (await (await post('/api/sessions', { cwd: shop, text: 'mira', permissionMode: 'default' })).json()) as { id: string };
    assert.equal((await get(`/api/sessions/${id}/reads`)).on, false, 'off by default');
    assert.equal((await post(`/api/sessions/${id}/reads`, { on: true })).status, 204);
    assert.equal((await get(`/api/sessions/${id}/reads`)).on, true);
    assert.equal((await post(`/api/sessions/${id}/reads`, { on: false })).status, 204);
    assert.equal((await get(`/api/sessions/${id}/reads`)).on, false);
    await post(`/api/sessions/${id}/reads`, { on: true });
    const saved = JSON.parse(await readFile(join(home, 'session-reads.json'), 'utf8')) as { sessions: string[] };
    assert.deepEqual(saved.sessions, [id], 'its own file, that session only');
    assert.equal((await post(`/api/sessions/${id}/reads`, { on: 'yes' })).status, 400, 'a boolean, not text');
    assert.equal((await post(`/api/sessions/no-such/reads`, { on: true })).status, 204, 'a stale id is harmless: no session reads it');
  } finally {
    await app.close();
    await cleanup();
  }
});
