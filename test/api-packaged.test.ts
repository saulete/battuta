import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createApp } from '../src/wiring.ts';
import { FakeEngine } from '../src/engine/fake.ts';
import type { GitRun } from '../src/system/self-update.ts';
import type { AppState, SelfUpdateView } from '../src/shared/api.ts';
import { PACKAGE_FILE } from '../src/system/packaged.ts';
import { tempDir } from './helpers.ts';

/**
 * The packaged app: packaged.json next to the code. It is not a checkout, so nothing runs git
 * on its own folder at start, «Actualizar Battuta» is off, and the page knows it is the app.
 */
async function start(dir: string, o: { packaged: boolean; extraEnv?: Record<string, string> }) {
  const code = join(dir, 'code');
  await mkdir(code, { recursive: true });
  if (o.packaged) await writeFile(join(code, PACKAGE_FILE), JSON.stringify({ version: '1.4.0', commit: 'abc', platform: 'darwin', arch: 'arm64' }));
  const ran: string[][] = [];
  const git: GitRun = async (_cwd, args) => { ran.push(args); return { ok: false, out: '', err: 'not-a-repo' }; };
  const app = await createApp({
    env: { BATTUTA_HOME: join(dir, 'home'), CLAUDE_CONFIG_DIR: join(dir, 'claude'), PATH: process.env.PATH, LANG: 'es_ES.UTF-8', ...o.extraEnv },
    port: 0, webRoot: dir, engine: new FakeEngine(),
    selfUpdate: { checkout: code, git, handOver: async () => ({ ok: true, detail: '' }) },
  });
  const base = `http://127.0.0.1:${app.port}`;
  const { code: c } = (await (await fetch(`${base}/api/open-code`, { method: 'POST', headers: { 'x-battuta-token': app.token, 'content-type': 'application/json' }, body: '{}' })).json()) as { code: string };
  const { session } = (await (await fetch(`${base}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code: c }) })).json()) as { session: string };
  const get = async <T>(path: string, auth = true) => (await (await fetch(`${base}${path}`, { headers: auth ? { 'x-battuta-session': session } : {} })).json()) as T;
  return { app, ran, get };
}

test('the app: no git on its own folder at start, «Actualizar» off, and its version for the page', async () => {
  const { dir, cleanup } = await tempDir();
  const s = await start(dir, { packaged: true });
  try {
    assert.deepEqual(s.ran, [], 'startState never asked git');
    assert.equal((await s.get<SelfUpdateView>('/api/self-update')).enabled, false);
    const st = await s.get<AppState>('/api/state');
    assert.equal(st.capabilities?.install, 'app');
    assert.equal(st.capabilities?.appVersion, '1.4.0');
    // Public, before signing in: the sign-in page says «open it from its icon».
    assert.equal((await s.get<{ app: boolean }>('/api/passkeys/available', false)).app, true);
  } finally { await s.app.close(); await cleanup(); }
});

test('a checkout is as before: its start state from git, «Actualizar» on, no app mark', async () => {
  const { dir, cleanup } = await tempDir();
  const s = await start(dir, { packaged: false });
  try {
    assert.ok(s.ran.length > 0, 'startState asked git');
    assert.equal((await s.get<SelfUpdateView>('/api/self-update')).enabled, true);
    const st = await s.get<AppState>('/api/state');
    assert.equal(st.capabilities?.install, 'source');
    assert.equal(st.capabilities?.appVersion, null);
    assert.equal((await s.get<{ app: boolean }>('/api/passkeys/available', false)).app, false);
  } finally { await s.app.close(); await cleanup(); }
});

test('Estado\'s autostart in the app: its stable entry from Applications; refused off its place, with the reason', { skip: process.platform === 'win32' ? 'the packaged app and its autostart exist on macOS only' : false }, async () => {
  const { dir, cleanup } = await tempDir();
  const bundle = join(dir, 'Applications', 'Battuta.app');
  await mkdir(bundle, { recursive: true });
  const ok = await start(dir, { packaged: true, extraEnv: { BATTUTA_APP: bundle } });
  try {
    const g = await ok.get<{ autostartCommand: string | null; autostartBlocked: string | null }>('/api/settings/general');
    assert.equal(g.autostartBlocked, null);
    assert.ok(g.autostartCommand?.includes(join(bundle, 'Contents', 'Resources', 'bin', 'battuta')), g.autostartCommand ?? '');
    assert.ok(!g.autostartCommand?.includes('main.ts'));
  } finally { await ok.app.close(); }
  const off = await start(join(dir), { packaged: true, extraEnv: { BATTUTA_APP: '/private/var/folders/xy/T/AppTranslocation/1F2E/d/Battuta.app' } });
  try {
    const g = await off.get<{ autostartCommand: string | null; autostartBlocked: string | null }>('/api/settings/general');
    assert.equal(g.autostartBlocked, 'move-app');
    assert.equal(g.autostartCommand, null);
  } finally { await off.app.close(); }
  // Started without its scripts (no BATTUTA_APP): open it from its icon, not «move it».
  const bare = await start(dir, { packaged: true });
  try {
    const g = await bare.get<{ autostartCommand: string | null; autostartBlocked: string | null }>('/api/settings/general');
    assert.equal(g.autostartBlocked, 'open-from-icon');
    assert.equal(g.autostartCommand, null);
  } finally { await bare.app.close(); await cleanup(); }
});
