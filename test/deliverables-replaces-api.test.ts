import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, realpath } from 'node:fs/promises';
import { join } from 'node:path';
import { createApp } from '../src/wiring.ts';
import { FakeEngine } from '../src/engine/fake.ts';
import { fakeDisk } from './fake-disk.ts';
import type { DeliverablesView } from '../src/shared/api.ts';
import { tempDir } from './helpers.ts';
import { until } from './until.ts';

/**
 * «Sustituye a» over HTTP: a session shows a document that replaces another; the
 * screen lists it under «Superados» (`superseded=1`) and «Recuperar» brings it back.
 */

test('a session\'s `replaces` sends the earlier document to «Superados»; «Recuperar» brings it back', async () => {
  const { dir, cleanup } = await tempDir();
  const work = await realpath(await mkdir(join(dir, 'informes'), { recursive: true }).then(() => join(dir, 'informes')));
  const first = 'haz el análisis';
  const second = 'haz la decisión';
  const engine = new FakeEngine({ turns: {
    [first]: [{ files: { 'analisis.md': Buffer.from('el análisis').toString('base64') } }, { show: { path: 'analisis.md', caption: 'El análisis' } }, { text: 'Listo.' }],
    [second]: [{ files: { 'decision.md': Buffer.from('la decisión').toString('base64') } }, { show: { path: 'decision.md', caption: 'La decisión', replaces: 'analisis.md' } }, { text: 'Listo.' }],
  } }, fakeDisk);
  await mkdir(join(dir, 'claude', 'sessions'), { recursive: true });
  const a = await createApp({ env: { BATTUTA_HOME: join(dir, 'home'), CLAUDE_CONFIG_DIR: join(dir, 'claude'), PATH: process.env.PATH, LANG: 'es_ES.UTF-8' }, port: 0, webRoot: dir, engine });
  const base = `http://127.0.0.1:${a.port}`;
  try {
    const { code } = (await (await fetch(`${base}/api/open-code`, { method: 'POST', headers: { 'x-battuta-token': a.token, 'content-type': 'application/json' }, body: '{}' })).json()) as { code: string };
    const { session } = (await (await fetch(`${base}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code }) })).json()) as { session: string };
    const h = { 'x-battuta-session': session, 'content-type': 'application/json' };
    const post = (path: string, body: unknown = {}) => fetch(`${base}${path}`, { method: 'POST', headers: h, body: JSON.stringify(body) });
    const list = async (q = '') => (await (await fetch(`${base}/api/deliverables?group=1${q}`, { headers: h })).json()) as DeliverablesView;
    await post('/api/projects', { path: work });
    const { id } = (await (await post('/api/sessions', { cwd: work, text: first, permissionMode: 'default' })).json()) as { id: string };
    await until(async () => (await list()).delivered.length === 1 && a.sessions.view(id)?.summary.state === 'idle');
    await post(`/api/sessions/${id}/messages`, { text: second, mode: 'now' });
    await until(async () => (await list()).supersededTotal === 1);
    assert.deepEqual((await list()).delivered.map((r) => r.rel), ['decision.md']);
    const old = (await list('&superseded=1')).delivered;
    assert.deepEqual(old.map((r) => [r.rel, r.supersededBy]), [['analisis.md', join(work, 'decision.md')]]);
    assert.equal((await post('/api/deliverables/recover', { id: old[0]!.id })).status, 204);
    assert.equal((await list()).supersededTotal, 0);
    assert.equal((await post('/api/deliverables/recover', { id: old[0]!.id })).status, 404, 'no longer superseded');
  } finally { await a.close(); await cleanup(); }
});
