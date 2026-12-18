import assert from 'node:assert/strict';
import test from 'node:test';
import { stat } from 'node:fs/promises';
import { join } from 'node:path';
import { createApp } from '../src/wiring.ts';
import { FakeEngine } from '../src/engine/fake.ts';
import { tempDir } from './helpers.ts';

test('a single-person Battuta opens no store, and makes no file, until a module asks', async () => {
  const { dir, cleanup } = await tempDir();
  const env = {
    HOME: join(dir, 'user'), BATTUTA_HOME: join(dir, 'home'), CLAUDE_CONFIG_DIR: join(dir, 'claude'),
    PATH: process.env.PATH, BATTUTA_SECRETS: 'env',
  };
  const app = await createApp({ env, port: 0, webRoot: dir, engine: new FakeEngine() });
  try {
    await assert.rejects(stat(join(env.BATTUTA_HOME, 'store.sqlite')), /ENOENT/);
  } finally {
    await app.close();
    await cleanup();
  }
});

test('the drafts route without accounts opens no store either', async () => {
  const { dir, cleanup } = await tempDir();
  const env = {
    HOME: join(dir, 'user'), BATTUTA_HOME: join(dir, 'home'), CLAUDE_CONFIG_DIR: join(dir, 'claude'),
    PATH: process.env.PATH, BATTUTA_SECRETS: 'env',
  };
  const app = await createApp({ env, port: 0, webRoot: dir, engine: new FakeEngine() });
  try {
    const base = `http://127.0.0.1:${app.port}`;
    const { code } = (await (await fetch(`${base}/api/open-code`, { method: 'POST', headers: { 'x-battuta-token': app.token, 'content-type': 'application/json' }, body: '{}' })).json()) as { code: string };
    const { session } = (await (await fetch(`${base}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code }) })).json()) as { session: string };
    const res = await fetch(`${base}/api/mail/drafts`, { headers: { 'x-battuta-session': session } });
    assert.equal(res.status, 200);
    await assert.rejects(stat(join(env.BATTUTA_HOME, 'store.sqlite')), /ENOENT/);
  } finally {
    await app.close();
    await cleanup();
  }
});
