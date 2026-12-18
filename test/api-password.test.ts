import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { createApp } from '../src/wiring.ts';
import { FakeEngine } from '../src/engine/fake.ts';
import { setPassword } from '../src/core/password.ts';
import { tempDir } from './helpers.ts';

const GOOD = 'correct horse battery staple';

async function start(withPassword: boolean) {
  const { dir, cleanup } = await tempDir();
  const home = join(dir, 'home');
  if (withPassword) await setPassword(home, GOOD);
  const app = await createApp({
    env: { BATTUTA_HOME: home, CLAUDE_CONFIG_DIR: join(dir, 'claude'), PATH: process.env.PATH },
    port: 0, webRoot: dir, engine: new FakeEngine(),
  });
  const base = `http://127.0.0.1:${app.port}`;
  const post = (path: string, body: unknown = {}, headers: Record<string, string> = { 'content-type': 'application/json' }) =>
    fetch(`${base}${path}`, { method: 'POST', headers, body: JSON.stringify(body) });
  return {
    dir, home, base, app,
    post,
    get: (path: string, headers: Record<string, string> = {}) => fetch(`${base}${path}`, { headers }),
    close: async () => { await app.close(); await cleanup(); },
  };
}

test('the lock screen asks whether this installation has a password; without one it is not offered', async () => {
  const s = await start(false);
  try {
    assert.deepEqual(await (await s.get('/api/password/available')).json(), { configured: false });
    assert.equal((await s.post('/api/login/password', { password: GOOD })).status, 404);
  } finally { await s.close(); }
});

test('the right password gives the same session as the one-time code; a wrong one is 401', async () => {
  const s = await start(true);
  try {
    assert.deepEqual(await (await s.get('/api/password/available')).json(), { configured: true });
    const wrong = await s.post('/api/login/password', { password: 'not it' });
    assert.equal(wrong.status, 401);
    assert.deepEqual(await wrong.json(), { error: 'wrong-password' });

    const ok = await s.post('/api/login/password', { password: GOOD });
    assert.equal(ok.status, 200);
    const { session } = (await ok.json()) as { session: string };
    assert.ok(session);
    assert.equal((await s.get('/api/state', { 'x-battuta-session': session })).status, 200);
  } finally { await s.close(); }
});

test('five wrong attempts in ten minutes answer 429, and the right one waits too', async () => {
  const s = await start(true);
  try {
    for (let i = 0; i < 5; i++) {
      assert.equal((await s.post('/api/login/password', { password: `wrong-${i}` })).status, 401);
    }
    const blocked = await s.post('/api/login/password', { password: GOOD });
    assert.equal(blocked.status, 429);
    assert.deepEqual(await blocked.json(), { error: 'too-many' });
  } finally { await s.close(); }
});

test('the one-time code of battuta open still signs in beside the password', async () => {
  const s = await start(true);
  try {
    const opened = await s.post('/api/open-code', {}, { 'content-type': 'application/json', 'x-battuta-token': s.app.token });
    const { code } = (await opened.json()) as { code: string };
    const login = await s.post('/api/login', { code });
    assert.equal(login.status, 200);
    const { session } = (await login.json()) as { session: string };
    assert.equal((await s.get('/api/state', { 'x-battuta-session': session })).status, 200);
  } finally { await s.close(); }
});

test('the password body is exact: missing or extra fields are 400, never an attempt', async () => {
  const s = await start(true);
  try {
    assert.equal((await s.post('/api/login/password', {})).status, 400);
    assert.equal((await s.post('/api/login/password', { password: GOOD, extra: 1 })).status, 400);
  } finally { await s.close(); }
});
