import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { createApp } from '../src/wiring.ts';
import { FakeEngine } from '../src/engine/fake.ts';
import { tempDir } from './helpers.ts';
import { until } from './until.ts';
import type { ChatItem } from '../src/shared/chat.ts';

/** «Cancelar» on a message on its way, over HTTP: 204 withdrawn, 409 once taken, 404 for anything else. */
test('cancelling a message on its way over HTTP', async () => {
  const { dir, cleanup } = await tempDir();
  const work = join(dir, 'work');
  await mkdir(work);
  const engine = new FakeEngine();
  const app = await createApp({ env: { BATTUTA_HOME: join(dir, 'home'), CLAUDE_CONFIG_DIR: join(dir, 'claude'), PATH: '' }, port: 0, webRoot: dir, engine });
  const base = `http://127.0.0.1:${app.port}`;
  try {
    const { code } = (await (await fetch(`${base}/api/open-code`, { method: 'POST', headers: { 'x-battuta-token': app.token, 'content-type': 'application/json' }, body: '{}' })).json()) as { code: string };
    const { session } = (await (await fetch(`${base}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code }) })).json()) as { session: string };
    const h = { 'x-battuta-session': session, 'content-type': 'application/json' };
    const post = (path: string, body: unknown = {}) => fetch(`${base}${path}`, { method: 'POST', headers: h, body: JSON.stringify(body) });
    const { id } = (await (await post('/api/sessions', { cwd: work, text: 'hold', permissionMode: 'default' })).json()) as { id: string };
    await until(() => engine.sessions.length === 1);
    const items = async () => ((await (await fetch(`${base}/api/sessions/${id}`, { headers: h })).json()) as { items: ChatItem[] }).items;
    const mine = async (text: string) => (await items()).find((i) => i.kind === 'user' && i.text === text);

    assert.equal((await post(`/api/sessions/${id}/messages`, { text: 'sobra', mode: 'now' })).status, 202);
    let one: ChatItem | undefined;
    await until(async () => (one = await mine('sobra')));
    assert.equal((await post(`/api/sessions/${id}/messages/${one!.id}/cancel`)).status, 204);
    assert.equal(await mine('sobra'), undefined);

    await post(`/api/sessions/${id}/messages`, { text: 'tarde', mode: 'now' });
    let two: ChatItem | undefined;
    await until(async () => (two = await mine('tarde')));
    engine.sessions[0]!.take();
    const r = await post(`/api/sessions/${id}/messages/${two!.id}/cancel`);
    assert.equal(r.status, 409);
    assert.equal(((await r.json()) as { error: string }).error, 'already-taken');

    const first = (await mine('hold'))!;
    assert.equal((await post(`/api/sessions/${id}/messages/${first.id}/cancel`)).status, 404, 'one already delivered');
    assert.equal((await post(`/api/sessions/${id}/messages/bad id/cancel`)).status, 404);
    engine.sessions[0]!.release();
  } finally { await app.close(); await cleanup(); }
});
