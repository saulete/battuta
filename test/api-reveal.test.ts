import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, realpath, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createApp } from '../src/wiring.ts';
import { FakeEngine } from '../src/engine/fake.ts';
import { tempDir } from './helpers.ts';

/** «Mostrar en el Finder / Explorador» for a path outside every project. */
async function start(dir: string, o: { container?: boolean; reveal?: (abs: string) => Promise<void> } = {}) {
  const app = await createApp({
    env: { BATTUTA_HOME: join(dir, 'home'), CLAUDE_CONFIG_DIR: join(dir, 'claude'), PATH: process.env.PATH, LANG: 'en_US.UTF-8', ...(o.container ? { BATTUTA_CONTAINER: '1' } : {}) },
    port: 0, webRoot: dir, engine: new FakeEngine(), ...(o.reveal ? { reveal: o.reveal } : {}),
  });
  const base = `http://127.0.0.1:${app.port}`;
  const { code } = (await (await fetch(`${base}/api/open-code`, { method: 'POST', headers: { 'x-battuta-token': app.token, 'content-type': 'application/json' }, body: '{}' })).json()) as { code: string };
  const { session } = (await (await fetch(`${base}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code }) })).json()) as { session: string };
  const post = (path: string, body: unknown = {}, withSession = true) => fetch(`${base}${path}`, { method: 'POST', headers: { ...(withSession ? { 'x-battuta-session': session } : {}), 'content-type': 'application/json' }, body: JSON.stringify(body) });
  return { app, post };
}

test('reveals an absolute path that exists, only from this machine and never on a server', async () => {
  const { dir, cleanup } = await tempDir();
  const shown: string[] = [];
  const s = await start(dir, { reveal: async (abs) => { shown.push(abs); } });
  try {
    const file = join(dir, 'fuera', 'notas.md');
    await mkdir(join(dir, 'fuera'), { recursive: true });
    await writeFile(file, 'x\n');
    const abs = await realpath(file);
    assert.equal((await s.post('/api/files/reveal', { path: abs }, false)).status, 401, 'the same authentication as the rest');
    assert.equal((await s.post('/api/files/reveal', { path: abs })).status, 204);
    assert.deepEqual(shown, [abs]);
    assert.equal((await s.post('/api/files/reveal', { path: 'fuera/notas.md' })).status, 400, 'not absolute');
    assert.equal((await s.post('/api/files/reveal', { path: '\\\\servidor\\share\\notas.md' })).status, 400, 'a UNC share');
    assert.equal((await s.post('/api/files/reveal', { path: '//servidor/share/notas.md' })).status, 400, 'a UNC share, the other spelling');
    assert.equal((await s.post('/api/files/reveal', { path: join(dir, 'no-existe.md') })).status, 404, 'not there');
    assert.equal((await s.post('/api/files/reveal', { path: join(dir, 'fuera') })).status, 204, 'a folder too');
  } finally {
    await s.app.close();
    await cleanup();
  }
});

test('in a container the route answers 404 and nothing is shown', async () => {
  const { dir, cleanup } = await tempDir();
  const shown: string[] = [];
  const s = await start(dir, { container: true, reveal: async (abs) => { shown.push(abs); } });
  try {
    const file = join(dir, 'notas.md');
    await writeFile(file, 'x\n');
    assert.equal((await s.post('/api/files/reveal', { path: await realpath(file) })).status, 404);
    assert.deepEqual(shown, []);
  } finally {
    await s.app.close();
    await cleanup();
  }
});
