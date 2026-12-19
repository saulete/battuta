import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { createApp } from '../src/wiring.ts';
import { FakeEngine } from '../src/engine/fake.ts';
import { SYSTEM_DIR, tempDir } from './helpers.ts';

/** The chat's own offer never adds a system or personal folder; by hand, the dialog may. */
test('POST /api/projects: only the chat refuses a root, a system folder or a personal one', async () => {
  const { dir, cleanup } = await tempDir();
  const home = join(dir, 'user');
  const app = await createApp({ env: { HOME: home, BATTUTA_HOME: join(dir, 'home'), CLAUDE_CONFIG_DIR: join(dir, 'claude'), PATH: process.env.PATH, LANG: 'es_ES.UTF-8' }, port: 0, webRoot: dir, engine: new FakeEngine() });
  try {
    await mkdir(join(home, '.ssh'), { recursive: true });
    await mkdir(join(home, 'Documents'), { recursive: true });
    await mkdir(join(home, 'proyectos', 'tienda'), { recursive: true });
    const base = `http://127.0.0.1:${app.port}`;
    const { code } = (await (await fetch(`${base}/api/open-code`, { method: 'POST', headers: { 'x-battuta-token': app.token, 'content-type': 'application/json' }, body: '{}' })).json()) as { code: string };
    const { session } = (await (await fetch(`${base}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code }) })).json()) as { session: string };
    const post = (path: string, origin?: 'chat') => fetch(`${base}/api/projects`, { method: 'POST', headers: { 'x-battuta-session': session, 'content-type': 'application/json' }, body: JSON.stringify({ path, ...(origin ? { origin } : {}) }) });
    // By hand: the dialog adds the home folder and a personal one, as it always could.
    assert.equal((await post(home)).status, 201, 'the home folder, by hand');
    assert.equal((await post(join(home, 'Documents'))).status, 201, 'Documents, by hand');
    // From the chat's offer: never a root, a system folder or a personal one, and it says which.
    for (const path of ['/', SYSTEM_DIR, home, join(home, 'Documents')]) {
      const r = await post(path, 'chat');
      assert.equal(r.status, 400, path);
      assert.equal(((await r.json()) as { error?: string }).error, 'system-folder', path);
    }
    // A forbidden place asks the same either way.
    assert.equal((await post(join(home, '.ssh'), 'chat')).status, 400, 'a forbidden place');
    assert.equal((await post(join(home, '.ssh'))).status, 400, 'a forbidden place, by hand');
    // Another folder from the chat is a project.
    assert.equal((await post(join(home, 'proyectos', 'tienda'), 'chat')).status, 201);
  } finally {
    await app.close();
    await cleanup();
  }
});
