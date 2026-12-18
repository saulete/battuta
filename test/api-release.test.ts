import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createApp } from '../src/wiring.ts';
import { FakeEngine } from '../src/engine/fake.ts';
import type { GitRun } from '../src/system/self-update.ts';
import type { ReleaseView } from '../src/shared/api.ts';
import type { ReleaseLook } from '../src/core/release-check.ts';
import { PACKAGE_FILE, LAYOUT, versionsDirOf } from '../src/system/packaged.ts';
import type { InstalledCheck } from '../src/system/release-install.ts';
import type { SwitchPlan } from '../src/system/release-switch.ts';
import { tempDir } from './helpers.ts';
import { until } from './until.ts';

/**
 * Published versions, seen from the page: the app and a container look for the latest release;
 * a checkout with git does not. The look itself is replaced here (releases.test.ts tests the real one).
 */
const NEWER: ReleaseLook = {
  kind: 'newer',
  manifest: {
    product: 'battuta', format: 1, layout: LAYOUT, version: '1.5.0', date: '2026-11-14T10:00:00.000Z', commit: 'a'.repeat(40),
    notes: { es: '## Novedades', en: '## What is new' },
    packages: [{ platform: 'darwin', arch: 'arm64', file: 'battuta-1.5.0-darwin-arm64.tar.gz', size: 10, sha256: 'b'.repeat(64), tree: 'd'.repeat(64), unpacked: { bytes: 2000, entries: 10 }, npm: [] }],
  },
  bytes: Buffer.from('the signed manifest'),
  sig: Buffer.from('its signature'),
};

async function start(dir: string, o: { kind: 'app' | 'source' | 'container'; signed?: boolean; extraEnv?: Record<string, string>; code?: string; version?: string; verify?: () => Promise<InstalledCheck> }) {
  const code = o.code ?? join(dir, 'code');
  await mkdir(code, { recursive: true });
  if (o.kind === 'app') await writeFile(join(code, PACKAGE_FILE), JSON.stringify({ version: o.version ?? '1.4.0', commit: 'abc', platform: 'darwin', arch: 'arm64', layout: LAYOUT }));
  const git: GitRun = async () => ({ ok: false, out: '', err: 'not-a-repo' });
  let looks = 0;
  const installs: string[][] = [];
  const handOvers: { from: string; to: string }[] = [];
  const home = join(dir, 'home');
  const app = await createApp({
    env: { BATTUTA_HOME: home, CLAUDE_CONFIG_DIR: join(dir, 'claude'), PATH: process.env.PATH, LANG: 'es_ES.UTF-8', ...(o.kind === 'container' ? { BATTUTA_CONTAINER: '1' } : {}), ...o.extraEnv },
    port: 0, webRoot: dir, engine: new FakeEngine(),
    selfUpdate: { checkout: code, git, handOver: async () => ({ ok: true, detail: '' }) },
    release: {
      look: async () => { looks++; return NEWER; }, ...(o.signed === undefined ? {} : { signed: o.signed }), ...(o.verify ? { verifyRunning: o.verify, verifyAfterMs: 20 } : {}),
      install: async (bytes, sig) => { installs.push([bytes.toString(), sig.toString()]); return { version: '1.5.0', path: '/v/1.5.0' }; },
      handOver: async (h) => { handOvers.push(h); return { ok: true, detail: '' }; },
    },
  });
  const base = `http://127.0.0.1:${app.port}`;
  const { code: c } = (await (await fetch(`${base}/api/open-code`, { method: 'POST', headers: { 'x-battuta-token': app.token, 'content-type': 'application/json' }, body: '{}' })).json()) as { code: string };
  const { session } = (await (await fetch(`${base}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code: c }) })).json()) as { session: string };
  const call = async <T>(method: string, path: string, body?: unknown, auth = true) => {
    const res = await fetch(`${base}${path}`, { method, headers: { ...(auth ? { 'x-battuta-session': session } : {}), 'content-type': 'application/json' }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    return { status: res.status, body: (res.status === 204 ? null : await res.json()) as T };
  };
  return { app, home, call, looks: () => looks, installs, handOvers };
}

test('the app: «Buscar ahora» finds the newer release, with what to do and where its notes are', async () => {
  const { dir, cleanup } = await tempDir();
  const s = await start(dir, { kind: 'app' });
  try {
    const before = (await s.call<ReleaseView>('GET', '/api/release')).body;
    assert.equal(before.mode, 'app');
    assert.equal(before.running, '1.4.0');
    assert.equal(before.enabled, true);
    const r = (await s.call<ReleaseView>('POST', '/api/release/check')).body;
    assert.equal(r.available?.version, '1.5.0');
    assert.equal(r.available?.action, 'update');
    assert.equal(s.looks(), 1);
    // Only a signed-in page asks.
    assert.equal((await s.call('GET', '/api/release', undefined, false)).status, 401);
  } finally { await s.app.close(); await cleanup(); }
});

test('«Ocultar» in Te toca hides that version for this person only: kept in their data, until a newer one; a container too', async () => {
  for (const kind of ['app', 'container'] as const) {
    const { dir, cleanup } = await tempDir();
    let s = await start(dir, { kind });
    try {
      assert.equal((await s.call<ReleaseView>('POST', '/api/release/check')).body.dismissed, null);
      // Only the version shown, in the right form.
      assert.equal((await s.call('POST', '/api/release/dismiss', { version: '1.4.9' })).status, 409);
      assert.equal((await s.call('POST', '/api/release/dismiss', { version: 'latest' })).status, 400);
      assert.equal((await s.call('POST', '/api/release/dismiss', { version: '1.5.0' }, false)).status, 401);
      const r = (await s.call<ReleaseView>('POST', '/api/release/dismiss', { version: '1.5.0' })).body;
      assert.equal(r.dismissed, '1.5.0');
      assert.equal(r.available?.version, '1.5.0', 'Ajustes still shows it');
      assert.deepEqual(JSON.parse(await readFile(join(s.home, 'release-seen.json'), 'utf8')), { dismissed: '1.5.0' });
      // Kept after a restart.
      await s.app.close();
      s = await start(dir, { kind });
      assert.equal((await s.call<ReleaseView>('GET', '/api/release')).body.dismissed, '1.5.0');
    } finally { await s.app.close(); await cleanup(); }
  }
});

test('the app: the switch in Ajustes turns the look off, and it is kept', async () => {
  const { dir, cleanup } = await tempDir();
  const s = await start(dir, { kind: 'app' });
  try {
    await s.call('POST', '/api/release/check');
    const off = (await s.call<ReleaseView>('POST', '/api/release/setting', { on: false })).body;
    assert.equal(off.enabled, false);
    assert.equal(off.off, 'setting');
    assert.equal(off.available, null);
    assert.equal(JSON.parse(await readFile(join(s.home, 'settings.json'), 'utf8')).updateCheck, false);
    await s.call('POST', '/api/release/check');
    assert.equal(s.looks(), 1, 'off: it does not look');
    assert.equal((await s.call<ReleaseView>('POST', '/api/release/setting', { on: true })).body.enabled, true);
    assert.equal((await s.call('POST', '/api/release/setting', { on: 'yes' })).status, 400);
  } finally { await s.app.close(); await cleanup(); }
});

test('a container only tells, and the switch is not its: whoever runs it uses BATTUTA_UPDATE_CHECK', async () => {
  const { dir, cleanup } = await tempDir();
  const s = await start(dir, { kind: 'container' });
  try {
    const r = (await s.call<ReleaseView>('POST', '/api/release/check')).body;
    assert.equal(r.mode, 'container');
    assert.equal(r.available?.action, 'notify');
    assert.equal((await s.call('POST', '/api/release/setting', { on: false })).status, 404);
  } finally { await s.app.close(); await cleanup(); }
  const t = await tempDir();
  const off = await start(t.dir, { kind: 'container', extraEnv: { BATTUTA_UPDATE_CHECK: '0' } });
  try {
    const r = (await off.call<ReleaseView>('POST', '/api/release/check')).body;
    assert.equal(r.enabled, false);
    assert.equal(r.off, 'env');
    assert.equal(off.looks(), 0);
  } finally { await off.app.close(); await t.cleanup(); }
});

test('without trusted keys in the code a container and the app never look, and say so instead of failing', async () => {
  for (const kind of ['container', 'app'] as const) {
    const { dir, cleanup } = await tempDir();
    const s = await start(dir, { kind, signed: false });
    try {
      const r = (await s.call<ReleaseView>('POST', '/api/release/check')).body;
      assert.equal(r.mode, kind);
      assert.equal(r.enabled, false);
      assert.equal(r.off, 'unsigned');
      assert.equal(r.result, null);
      assert.equal(r.canSwitch, false);
      assert.equal(s.looks(), 0, kind);
      assert.equal((await s.call('POST', '/api/release/setting', { on: true })).status, 404);
    } finally { await s.app.close(); await cleanup(); }
  }
});

test('a checkout with git never looks for releases: it follows main as before', async () => {
  const { dir, cleanup } = await tempDir();
  const s = await start(dir, { kind: 'source' });
  try {
    const r = (await s.call<ReleaseView>('POST', '/api/release/check')).body;
    assert.equal(r.mode, null);
    assert.equal(r.enabled, false);
    assert.equal(s.looks(), 0);
  } finally { await s.app.close(); await cleanup(); }
});

test('the app served to others (a public address): nobody signed in can turn the look off for everybody', async () => {
  const { dir, cleanup } = await tempDir();
  const s = await start(dir, { kind: 'app', extraEnv: { BATTUTA_PUBLIC_URL: 'https://battuta.example.com' } });
  try {
    assert.equal((await s.call<ReleaseView>('GET', '/api/release')).body.canSwitch, false);
    assert.equal((await s.call('POST', '/api/release/setting', { on: false })).status, 404);
  } finally { await s.app.close(); await cleanup(); }
});

test('a downloaded version that runs is checked again after the start, twice; changed, Ajustes says so and remembers it', { skip: process.platform === 'win32' ? 'downloaded versions under the app folder exist on macOS only' : false }, async () => {
  const { dir, cleanup } = await tempDir();
  const userHome = join(dir, 'user');
  const versions = versionsDirOf(userHome);
  const code = join(versions, '1.4.0', 'app');
  let verified = 0;
  const s = await start(dir, { kind: 'app', code, extraEnv: { HOME: userHome }, verify: async () => { verified++; return { ok: false, reason: 'tree' }; } });
  try {
    // Until it says so (on a busy machine the second check and what follows take a while).
    await until(async () => (await s.call<ReleaseView>('GET', '/api/release')).body.damaged === '1.4.0', 'Ajustes to say the version changed');
    assert.equal(verified, 2, 'once, and once more before saying anything');
    assert.equal(await readFile(join(versions, 'damaged'), 'utf8'), '1.4.0\n');
    // It keeps running: an older copy could meet data it already wrote. Not marked as failed either.
    await assert.rejects(readFile(join(versions, '1.4.0', 'LAYOUT'), 'utf8'));
    await assert.rejects(readFile(join(versions, 'failed'), 'utf8'));
  } finally { await s.app.close(); await cleanup(); }
  // The next start says it again at once, from what was remembered.
  const t = await tempDir();
  try {
    const home2 = join(t.dir, 'user');
    const v2 = versionsDirOf(home2);
    await mkdir(v2, { recursive: true });
    await writeFile(join(v2, 'damaged'), '1.4.0\n');
    const s2 = await start(t.dir, { kind: 'app', code: join(v2, '1.4.0', 'app'), extraEnv: { HOME: home2 }, verify: async () => ({ ok: false, reason: 'error' }) });
    try {
      await until(async () => (await s2.call<ReleaseView>('GET', '/api/release')).body.damaged, 'the damaged notice');
      assert.equal((await s2.call<ReleaseView>('GET', '/api/release')).body.damaged, '1.4.0');
    } finally { await s2.app.close(); }
  } finally { await t.cleanup(); }
});

test('a check that could not read is no answer: nothing is said', async () => {
  const { dir, cleanup } = await tempDir();
  const userHome = join(dir, 'user');
  let verified = 0;
  const s = await start(dir, { kind: 'app', code: join(versionsDirOf(userHome), '1.4.0', 'app'), extraEnv: { HOME: userHome }, verify: async () => { verified++; return { ok: false, reason: 'error' }; } });
  try {
    await until(() => verified > 0, 'the check');
    // Long enough for a second check or a notice to show, if there were one.
    await new Promise((r) => setTimeout(r, 100));
    assert.equal(verified, 1);
    assert.equal((await s.call<ReleaseView>('GET', '/api/release')).body.damaged, null);
  } finally { await s.app.close(); await cleanup(); }
});

test('the app run from its own copy (not a download) is not checked that way', async () => {
  const { dir, cleanup } = await tempDir();
  let verified = 0;
  const s = await start(dir, { kind: 'app', extraEnv: { HOME: join(dir, 'user') }, verify: async () => { verified++; return { ok: true }; } });
  try {
    await new Promise((r) => setTimeout(r, 200));
    assert.equal(verified, 0);
    assert.equal((await s.call<ReleaseView>('GET', '/api/release')).body.damaged, null);
  } finally { await s.app.close(); await cleanup(); }
});

test('a check that finds the version whole again takes the notice away', { skip: process.platform === 'win32' ? 'downloaded versions under the app folder exist on macOS only' : false }, async () => {
  const { dir, cleanup } = await tempDir();
  const userHome = join(dir, 'user');
  const versions = versionsDirOf(userHome);
  await mkdir(versions, { recursive: true, mode: 0o700 });
  await writeFile(join(versions, 'damaged'), '1.4.0\n');
  let verified = 0;
  const s = await start(dir, { kind: 'app', code: join(versions, '1.4.0', 'app'), extraEnv: { HOME: userHome }, verify: async () => { verified++; return { ok: true }; } });
  try {
    // Its effect, waited for (a check and a write take longer than a fixed pause on a busy machine).
    // The file is emptied a moment before the view says so: both waited for.
    await until(async () => (await readFile(join(versions, 'damaged'), 'utf8').catch(() => null)) === '' && (await s.call<ReleaseView>('GET', '/api/release')).body.damaged === null, 'the notice taken away');
    assert.equal((await s.call<ReleaseView>('GET', '/api/release')).body.damaged, null);
    assert.equal(await readFile(join(versions, 'damaged'), 'utf8'), '');
  } finally { await s.app.close(); await cleanup(); }
});

test('«Actualizar» in the app: the signed manifest found goes to the install, then the hand-over; nothing else may be asked', async () => {
  const { dir, cleanup } = await tempDir();
  const s = await start(dir, { kind: 'app' });
  try {
    await s.call('POST', '/api/release/check');
    assert.equal((await s.call('POST', '/api/release/apply', { version: '9.9.9' })).status, 409, 'not the version found');
    assert.equal((await s.call('POST', '/api/release/apply', { version: '../x' })).status, 400);
    const r = await s.call<ReleaseView>('POST', '/api/release/apply', { version: '1.5.0' });
    assert.equal(r.status, 202);
    await until(() => s.handOvers.length > 0, 'the hand-over');
    assert.deepEqual(s.installs, [['the signed manifest', 'its signature']]);
    assert.deepEqual(s.handOvers, [{ from: '1.4.0', to: '1.5.0' }]);
    assert.equal((await s.call<ReleaseView>('GET', '/api/release')).body.update?.phase, 'restarting');
    // Only a signed-in page.
    assert.equal((await s.call('POST', '/api/release/apply', { version: '1.5.0' }, false)).status, 401);
  } finally { await s.app.close(); await cleanup(); }
});

test('no «Actualizar» where Battuta does not update itself: a container, an app served to others, a checkout', async () => {
  for (const o of [{ kind: 'container' as const }, { kind: 'app' as const, extraEnv: { BATTUTA_PUBLIC_URL: 'https://battuta.example.com' } }, { kind: 'source' as const }]) {
    const { dir, cleanup } = await tempDir();
    const s = await start(dir, o);
    try {
      await s.call('POST', '/api/release/check');
      assert.equal((await s.call('POST', '/api/release/apply', { version: '1.5.0' })).status, 404, JSON.stringify(o));
      assert.equal((await s.call<ReleaseView>('GET', '/api/release')).body.update, undefined);
      assert.deepEqual(s.handOvers, []);
    } finally { await s.app.close(); await cleanup(); }
  }
});

test('how the last switch ended is shown after the start, until «Entendido»', async () => {
  const { dir, cleanup } = await tempDir();
  await mkdir(join(dir, 'home'), { recursive: true });
  await writeFile(join(dir, 'home', 'release-result.json'), JSON.stringify({ ok: false, from: '1.4.0', to: '1.5.0', at: 1, seen: false, reason: 'no-answer' }));
  const s = await start(dir, { kind: 'app' });
  try {
    const v = (await s.call<ReleaseView>('GET', '/api/release')).body;
    assert.deepEqual([v.update?.last?.ok, v.update?.last?.to, v.update?.last?.seen], [false, '1.5.0', false]);
    assert.equal((await s.call<ReleaseView>('POST', '/api/release/seen')).body.update?.last?.seen, true);
  } finally { await s.app.close(); await cleanup(); }
});

test('the hand-over in the app: the helper gets the switch plan, and Battuta stops with 0 (never the restart code launchd would act on)', async () => {
  const { dir, cleanup } = await tempDir();
  const code = join(dir, 'code');
  await mkdir(code, { recursive: true });
  await writeFile(join(code, PACKAGE_FILE), JSON.stringify({ version: '1.4.0', commit: 'abc', platform: 'darwin', arch: 'arm64', layout: LAYOUT }));
  const plans: SwitchPlan[] = [];
  let shutdowns = 0;
  let restarts = 0;
  const userHome = join(dir, 'user');
  const app = await createApp({
    env: { BATTUTA_HOME: join(dir, 'home'), HOME: userHome, BATTUTA_APP: '/Applications/Battuta.app', CLAUDE_CONFIG_DIR: join(dir, 'claude'), PATH: process.env.PATH, LANG: 'es_ES.UTF-8' },
    port: 0, webRoot: dir, engine: new FakeEngine(),
    selfUpdate: { checkout: code, git: async () => ({ ok: false, out: '', err: 'not-a-repo' }), handOver: async () => ({ ok: true, detail: '' }) },
    release: { look: async () => NEWER, install: async () => ({ version: '1.5.0', path: '/v/1.5.0' }), launchHelper: async (p) => { plans.push(p); return { ok: true, pid: 1 }; } },
    onShutdown: () => { shutdowns++; },
    onRestart: () => { restarts++; },
  });
  try {
    const base = `http://127.0.0.1:${app.port}`;
    const { code: c } = (await (await fetch(`${base}/api/open-code`, { method: 'POST', headers: { 'x-battuta-token': app.token, 'content-type': 'application/json' }, body: '{}' })).json()) as { code: string };
    const { session } = (await (await fetch(`${base}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code: c }) })).json()) as { session: string };
    const post = (path: string, body?: unknown) => fetch(`${base}${path}`, { method: 'POST', headers: { 'x-battuta-session': session, 'content-type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}) });
    await post('/api/release/check');
    assert.equal((await post('/api/release/apply', { version: '1.5.0' })).status, 202);
    await until(() => shutdowns > 0, 'the hand-over');
    assert.equal(shutdowns, 1);
    assert.equal(restarts, 0);
    const p = plans[0]!;
    assert.equal(p.mode, 'switch');
    assert.deepEqual([p.from, p.to, p.oldPid, p.supervised], ['1.4.0', '1.5.0', process.pid, false]);
    assert.deepEqual(p.start, ['/Applications/Battuta.app/Contents/Resources/bin/battuta', 'start', '--background']);
    assert.equal(p.versionsDir, versionsDirOf(userHome));
    assert.equal(p.backup, join(dir, 'home', 'update-backup', '1.4.0-1.5.0'));
    assert.equal(p.launchctl, null);
  } finally { await app.close(); await cleanup(); }
});
