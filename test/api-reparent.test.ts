import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { createApp } from '../src/wiring.ts';
import { FakeEngine } from '../src/engine/fake.ts';
import { tempDir } from './helpers.ts';
import { until } from './until.ts';

/** POST /api/sessions/:id/parent: «Responde a» after the launch (spec 6). */
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

test('the page hooks a session to a coordinator, refuses a cycle and a bad body, and lets it go', async () => {
  const { dir, cleanup } = await tempDir();
  const work = join(dir, 'work');
  await mkdir(work);
  const app = await createApp({ env: { BATTUTA_HOME: join(dir, 'home'), CLAUDE_CONFIG_DIR: join(dir, 'claude'), PATH: process.env.PATH }, port: 0, webRoot: dir, engine: new FakeEngine() });
  try {
    const base = `http://127.0.0.1:${app.port}`;
    const master = { 'x-battuta-token': app.token, 'content-type': 'application/json' };
    const { code } = (await (await fetch(`${base}/api/open-code`, { method: 'POST', headers: master, body: '{}' })).json()) as { code: string };
    const { session } = (await (await fetch(`${base}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code }) })).json()) as { session: string };
    const h = { 'x-battuta-session': session, 'content-type': 'application/json' };
    const post = (path: string, body: unknown, headers: Record<string, string> = h) => fetch(`${base}${path}`, { method: 'POST', headers, body: JSON.stringify(body) });
    type V = { summary: { state: string; parentId: string | null } };
    const get = async (id: string) => (await (await fetch(`${base}/api/sessions/${id}`, { headers: h })).json()) as V;
    const open = async (text: string) => {
      const { id } = (await (await post('/api/sessions', { cwd: work, text, permissionMode: 'default' })).json()) as { id: string };
      await until(async () => (await get(id)).summary.state === 'idle', `${text} idle`);
      return id;
    };
    const coord = await open('coordina');
    const worker = await open('trabaja');
    assert.equal((await post(`/api/sessions/${worker}/parent`, { parentId: coord })).status, 204);
    assert.equal((await get(worker)).summary.parentId, coord);
    const cycle = await post(`/api/sessions/${coord}/parent`, { parentId: worker });
    assert.equal(cycle.status, 409);
    assert.deepEqual(await cycle.json(), { error: 'cycle' });
    assert.equal((await post(`/api/sessions/${worker}/parent`, { parentId: '../x' })).status, 400);
    assert.equal((await post(`/api/sessions/${worker}/parent`, {})).status, 400);
    // Only the page: the CLI's master token does not reach it.
    assert.equal((await post(`/api/sessions/${worker}/parent`, { parentId: null }, master)).status >= 400, true);
    assert.equal((await post(`/api/sessions/${worker}/parent`, { parentId: null })).status, 204);
    assert.equal((await get(worker)).summary.parentId, null);
  } finally { await app.close(); await cleanup(); }
});
