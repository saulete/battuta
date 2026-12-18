import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { readFile, mkdir } from 'node:fs/promises';
import { createApp } from '../src/wiring.ts';
import { FakeEngine } from '../src/engine/fake.ts';
import { tempDir } from './helpers.ts';
import { UNTIL_MS } from './until.ts';

async function start(extraEnv: Record<string, string>, onRestart?: () => void) {
  const { dir, cleanup } = await tempDir();
  const app = await createApp({ env: { BATTUTA_HOME: join(dir, 'home'), CLAUDE_CONFIG_DIR: join(dir, 'claude'), PATH: process.env.PATH, ...extraEnv }, port: 0, webRoot: dir, engine: new FakeEngine(), ...(onRestart ? { onRestart } : {}) });
  const base = `http://127.0.0.1:${app.port}`;
  const { code } = (await (await fetch(`${base}/api/open-code`, { method: 'POST', headers: { 'x-battuta-token': app.token, 'content-type': 'application/json' }, body: '{}' })).json()) as { code: string };
  const { session } = (await (await fetch(`${base}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code }) })).json()) as { session: string };
  const h = { 'x-battuta-session': session, 'content-type': 'application/json' };
  return {
    dir, base,
    post: (path: string, body: unknown = {}, headers: Record<string, string> = h) => fetch(`${base}${path}`, { method: 'POST', headers, body: JSON.stringify(body) }),
    get: (path: string, headers: Record<string, string> = h) => fetch(`${base}${path}`, { headers }),
    close: async () => { await app.close(); await cleanup(); },
  };
}
const anon = { 'content-type': 'application/json' };

test('on the user\'s computer there are no passkeys, no system programs and no restart', async () => {
  const s = await start({});
  try {
    // On this machine it also carries the full sign-in command (its own test).
    const { openCommand, ...available } = await (await s.get('/api/passkeys/available', {})).json() as { openCommand: unknown };
    assert.deepEqual(available, { enabled: false, registered: 0, app: false, signOutAll: true });
    assert.ok(openCommand);
    assert.equal((await s.post('/api/passkeys/login/options', {}, anon)).status, 404);
    assert.equal((await s.post('/api/passkeys/register/options')).status, 404);
    const state = await (await s.get('/api/state')).json() as { capabilities: { server: boolean } };
    assert.equal(state.capabilities.server, false);
    const view = await (await s.get('/api/server')).json() as { container: boolean; publicOrigin: string | null };
    assert.equal(view.container, false);
    assert.equal(view.publicOrigin, null);
    assert.equal((await s.post('/api/server/packages', { packages: ['jq'] })).status, 404);
    assert.equal((await s.post('/api/server/restart')).status, 404);
  } finally { await s.close(); }
});

test('on a server: passkeys at its address, the programs list saved, and «Reiniciar ahora» when idle', async () => {
  let restarted = 0;
  const s = await start({ BATTUTA_PUBLIC_URL: 'https://battuta.example.com', BATTUTA_CONTAINER: '1' }, () => { restarted++; });
  try {
    assert.deepEqual(await (await s.get('/api/passkeys/available', {})).json(), { enabled: true, registered: 0, app: false, openCommand: null, signOutAll: true });
    const login = await s.post('/api/passkeys/login/options', {}, anon);
    assert.equal(login.status, 200);
    assert.equal((await login.json() as { rpId: string }).rpId, 'battuta.example.com');
    // Registering needs a page session.
    assert.equal((await s.post('/api/passkeys/register/options', {}, anon)).status, 401);
    const reg = await s.post('/api/passkeys/register/options');
    assert.equal((await reg.json() as { rp: { id: string } }).rp.id, 'battuta.example.com');
    // A made-up answer is refused without signing the page out (400, not 401).
    const bad = await s.post('/api/passkeys/register/verify', { name: 'x', response: { id: 'a', rawId: 'a', type: 'public-key', response: {}, clientExtensionResults: {} } });
    assert.equal(bad.status, 400);
    assert.equal((await s.post('/api/passkeys/login/verify', { response: { id: 'a', rawId: 'a', type: 'public-key', response: {} } }, anon)).status, 401);

    const state = await (await s.get('/api/state')).json() as { capabilities: { server: boolean } };
    assert.equal(state.capabilities.server, true);
    const view = await (await s.get('/api/server')).json() as { container: boolean; packages: string[]; status: unknown; busy: boolean };
    assert.deepEqual({ container: view.container, packages: view.packages, status: view.status, busy: view.busy }, { container: true, packages: ['jq'], status: null, busy: false });
    const saved = await s.post('/api/server/packages', { packages: ['jq', 'ffmpeg', 'jq'] });
    assert.deepEqual((await saved.json() as { packages: string[] }).packages, ['jq', 'ffmpeg']);
    assert.deepEqual(JSON.parse(await readFile(join(s.dir, 'home', 'settings.json'), 'utf8')).systemPackages, ['jq', 'ffmpeg']);
    assert.equal((await s.post('/api/server/packages', { packages: ['jq; reboot'] })).status, 400);
    assert.equal((await s.post('/api/server/packages', { packages: ['--yes'] })).status, 400);

    assert.equal((await s.post('/api/server/restart')).status, 202);
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(restarted, 1);
  } finally { await s.close(); }
});

test('on a server, an idle session with a /loop cron: «Reiniciar ahora» says what it would cut, and «Reiniciar ya» restarts anyway', async () => {
  let restarted = 0;
  const s = await start({ BATTUTA_CONTAINER: '1' }, () => { restarted++; });
  try {
    const work = join(s.dir, 'work');
    await mkdir(work);
    const created = await s.post('/api/sessions', { cwd: work, text: 'crons', permissionMode: 'default', name: 'Vigilar la cola' });
    const { id } = (await created.json()) as { id: string };
    const until = async () => { for (const end = Date.now() + UNTIL_MS; Date.now() < end;) { const v = await (await s.get('/api/server')).json() as { busy: boolean; waitingFor: { kind: string; id: string }[] }; if (v.waitingFor.some((w) => w.kind === 'crons')) return v; await new Promise((r) => setTimeout(r, 20)); } throw new Error('timed out'); };
    const v = await until();
    assert.equal(v.busy, true);
    assert.deepEqual(v.waitingFor.filter((w) => w.kind === 'crons').map((w) => w.id), [id]);
    assert.equal((await s.post('/api/server/restart')).status, 409);
    assert.equal(restarted, 0);
    assert.equal((await s.post('/api/server/restart', { force: true })).status, 202);
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(restarted, 1);
  } finally { await s.close(); }
});
