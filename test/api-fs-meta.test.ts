import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { mkdir, writeFile } from 'node:fs/promises';
import { createApp } from '../src/wiring.ts';
import { FakeEngine } from '../src/engine/fake.ts';
import { tempDir } from './helpers.ts';

test('coming back to Ficheros: one request says which remembered tabs are gone', async () => {
  const { dir, cleanup } = await tempDir();
  const work = join(dir, 'work');
  await mkdir(join(work, 'sub'), { recursive: true });
  await writeFile(join(work, 'a.txt'), 'a\n');
  await writeFile(join(work, 'sub', 'b.txt'), 'b\n');
  const app = await createApp({ env: { BATTUTA_HOME: join(dir, 'home'), CLAUDE_CONFIG_DIR: join(dir, 'claude'), PATH: process.env.PATH }, port: 0, webRoot: dir, engine: new FakeEngine() });
  const base = `http://127.0.0.1:${app.port}`;
  try {
    const { code } = (await (await fetch(`${base}/api/open-code`, { method: 'POST', headers: { 'x-battuta-token': app.token, 'content-type': 'application/json' }, body: '{}' })).json()) as { code: string };
    const { session } = (await (await fetch(`${base}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code }) })).json()) as { session: string };
    const h = { 'x-battuta-session': session, 'content-type': 'application/json' };
    const post = (path: string, body: unknown) => fetch(`${base}${path}`, { method: 'POST', headers: h, body: JSON.stringify(body) });
    const p = (await (await post('/api/projects', { path: work })).json()) as { id: string };
    const panel = `/api/panel/project/${p.id}`;

    const answer = await post(`${panel}/fs/meta`, { paths: ['a.txt', 'sub/b.txt', 'gone.txt'] });
    assert.equal(answer.status, 200);
    assert.deepEqual((await answer.json()) as { gone: string[] }, { gone: ['gone.txt'] }, 'only the tab that is gone');
    // A path that leaves the folder is refused path by path, never read.
    assert.deepEqual((await (await post(`${panel}/fs/meta`, { paths: ['../outside.txt'] })).json()) as { gone: string[] }, { gone: ['../outside.txt'] });
    assert.equal((await post(`${panel}/fs/meta`, { paths: [] })).status, 400, 'nothing to ask about');
  } finally {
    await app.close();
    await cleanup();
  }
});
