import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { createApp } from '../src/wiring.ts';
import { FakeEngine } from '../src/engine/fake.ts';
import type { Secrets } from '../src/system/secrets.ts';
import type { BinaryRelease } from '../src/system/assistant-binary.ts';
import { zipOf } from './archive-fixtures.ts';
import { tempDir } from './helpers.ts';
import { until } from './until.ts';

/**
 * Turning OpenCode on from Ajustes, the whole Battuta: on once its program is downloaded
 * and checked; a download that fails or is stopped leaves it off and says why; on a server only where
 * allowed; a permission taken away turns it off without forgetting the choice; a restart mid-download
 * never leaves «downloading» forever. A made-up release, served by a fake network.
 */
const sha = (b: Buffer) => createHash('sha256').update(b).digest('hex');
const exe = Buffer.from('#!/bin/sh\necho opencode 9.9.9\n'.repeat(100));
const zip = zipOf([{ name: 'opencode', data: exe }]);
const release: BinaryRelease = {
  id: 'opencode', version: '9.9.9', base: 'https://github.com/example/opencode/releases/download/v9.9.9',
  assets: { 'test-os': { file: 'opencode-test.zip', size: zip.length, sha256: sha(zip), member: 'opencode', binarySize: exe.length, binarySha256: sha(exe) } },
};
const secrets: Secrets = { kind: 'env', get: async () => null, set: async () => {}, delete: async () => {}, check: async () => ({ ok: true }) };

type Net = { mode: 'ok' | 'fail' | 'hang'; asked: number };
function network(net: Net) {
  return async (_url: string, init?: RequestInit): Promise<Response> => {
    net.asked++;
    if (net.mode === 'fail') return new Response('no', { status: 500 });
    // As a real fetch: a signal already stopped rejects at once.
    if (net.mode === 'hang') await new Promise((_, j) => { if (init?.signal?.aborted) j(new Error('aborted')); init?.signal?.addEventListener('abort', () => j(new Error('aborted'))); });
    return new Response(new Uint8Array(zip), { status: 200, headers: { 'content-length': String(zip.length) } });
  };
}

async function start(o: { home?: string; env?: Record<string, string>; net?: Net } = {}) {
  const { dir, cleanup } = await tempDir();
  const home = o.home ?? join(dir, 'home');
  const net = o.net ?? { mode: 'ok', asked: 0 };
  const app = await createApp({
    env: { HOME: join(dir, 'user'), BATTUTA_HOME: home, CLAUDE_CONFIG_DIR: join(dir, 'claude'), PATH: process.env.PATH, ...o.env }, port: 0, webRoot: dir, engine: new FakeEngine(), secrets,
    opencodeDownload: { release, platform: 'test-os', fetch: network(net) },
  });
  const base = `http://127.0.0.1:${app.port}`;
  const { code } = (await (await fetch(`${base}/api/open-code`, { method: 'POST', headers: { 'x-battuta-token': app.token, 'content-type': 'application/json' }, body: '{}' })).json()) as { code: string };
  const { session } = (await (await fetch(`${base}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code }) })).json()) as { session: string };
  const h = { 'x-battuta-session': session, 'content-type': 'application/json' };
  const get = async <T>(p: string) => (await fetch(`${base}${p}`, { headers: h })).json() as Promise<T>;
  return {
    dir, home, net, get, post: (p: string, b: unknown) => fetch(`${base}${p}`, { method: 'POST', headers: h, body: JSON.stringify(b) }),
    view: () => get<{ opencode: { on: boolean; allowed: boolean; why: string }; program: { state: string; reason?: string } | null; running: number }>('/api/settings/opencode'),
    state: () => get<{ opencode?: { on: boolean } }>('/api/state'),
    stop: async (keep = false) => { await app.close(); if (!keep) await cleanup(); },
    cleanup,
  };
}

test('on a desktop: off at first; turned on once its program is checked, everywhere at once', async () => {
  const s = await start();
  try {
    const v = await s.view();
    assert.deepEqual(v.opencode, { on: false, allowed: true, why: 'allowed' });
    assert.equal(v.program?.state, 'absent');
    assert.equal((await s.state()).opencode?.on, false);
    const presets = async () => (await s.get<{ presets: { id: string }[] }>('/api/providers')).presets.map((p) => p.id);
    assert.ok(!(await presets()).includes('openai'), 'OpenCode\'s own providers hidden while off');
    assert.ok(!(await presets()).includes('opencode-go'), 'its own subscription too');
    assert.equal((await s.post('/api/settings/opencode', { on: true })).status, 202);
    await until(async () => (await s.view()).opencode.on, 'on once downloaded');
    assert.equal((await s.view()).program?.state, 'ready');
    assert.equal((await s.state()).opencode?.on, true);
    assert.ok((await presets()).includes('openai'));
    assert.ok((await presets()).includes('opencode-go'));
    assert.equal(JSON.parse(await readFile(join(s.home, 'assistant-settings.json'), 'utf8')).opencode.on, true, 'kept, the person\'s');
    assert.equal(s.net.asked, 1);
    assert.equal((await s.post('/api/settings/opencode', { on: false })).status, 200);
    assert.equal((await s.view()).opencode.on, false);
    assert.equal((await s.view()).program?.state, 'ready', 'its program stays: on again at once');
    assert.equal((await s.post('/api/settings/opencode', { on: true })).status, 200);
    assert.equal((await s.view()).opencode.on, true);
    assert.equal(s.net.asked, 1);
  } finally { await s.stop(); }
});

test('a download that fails leaves it off and says why; trying again works', async () => {
  const net: Net = { mode: 'fail', asked: 0 };
  const s = await start({ net });
  try {
    await s.post('/api/settings/opencode', { on: true });
    await until(async () => (await s.view()).program?.state === 'failed', 'failed');
    assert.equal((await s.view()).program?.reason, 'network');
    assert.equal((await s.view()).opencode.on, false);
    net.mode = 'ok';
    await s.post('/api/settings/opencode', { on: true });
    await until(async () => (await s.view()).opencode.on, 'on after trying again');
  } finally { await s.stop(); }
});

test('turned off while it downloads: the download stops and it stays off', async () => {
  const net: Net = { mode: 'hang', asked: 0 };
  const s = await start({ net });
  try {
    await s.post('/api/settings/opencode', { on: true });
    await until(async () => (await s.view()).program?.state === 'downloading', 'downloading');
    assert.equal((await s.post('/api/settings/opencode', { on: false })).status, 200);
    await until(async () => (await s.view()).program?.state === 'absent', 'stopped');
    assert.equal((await s.view()).opencode.on, false);
  } finally { await s.stop(); }
});

test('a restart in the middle of a download never leaves it «downloading»', async () => {
  const net: Net = { mode: 'hang', asked: 0 };
  const s = await start({ net });
  await s.post('/api/settings/opencode', { on: true });
  await until(async () => (await s.view()).program?.state === 'downloading', 'downloading');
  await s.stop(true);
  const again = await start({ home: s.home });
  try {
    const v = await again.view();
    assert.notEqual(v.program?.state, 'downloading');
    assert.equal(v.opencode.on, false, 'never on without its program');
  } finally { await again.stop(); await s.cleanup(); }
});

/** Several people through an extension, on no public address: a server. */
async function teamEnv(dir: string) {
  const file = join(dir, 'extension.mjs');
  await writeFile(file, `export async function createExtension(ctx) {
  const me = { id: 'p1', name: 'Ana' };
  return {
    tenancy: { identity: { current: () => me }, data: { forPrincipal: () => ctx.env.EXT_HOME }, launcher: { launch: async () => ({ code: 0 }) }, audit: { record: async () => {} } },
    auth: { people: async () => ({ id: 'p1', name: 'Ana' }), onePersonSignIn: true },
  };
}
`);
  return { BATTUTA_EXTENSION: file, EXT_HOME: join(dir, 'people', 'p1') };
}

test('on a server: only where whoever runs it allows it; a permission taken away turns it off without forgetting the choice', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const env = await teamEnv(dir);
    const home = join(dir, 'server');
    const denied = await start({ home, env });
    try {
      assert.deepEqual((await denied.view()).opencode, { on: false, allowed: false, why: 'server' });
      const r = await denied.post('/api/settings/opencode', { on: true });
      assert.equal(r.status, 403);
      assert.deepEqual(await r.json(), { error: 'opencode-not-allowed' });
    } finally { await denied.stop(); }
    const allowed = await start({ home, env: { ...env, BATTUTA_OPENCODE: 'allow' } });
    try {
      await allowed.post('/api/settings/opencode', { on: true });
      await until(async () => (await allowed.view()).opencode.on, 'on');
    } finally { await allowed.stop(); }
    // Whoever runs it takes the permission away: off for everyone, each person's choice kept.
    const taken = await start({ home, env });
    try {
      assert.deepEqual((await taken.view()).opencode, { on: false, allowed: false, why: 'server' });
      assert.equal((await taken.state()).opencode?.on, false);
      const created = await taken.post('/api/sessions', { cwd: dir, text: 'hola', permissionMode: 'default', assistant: 'opencode' });
      assert.equal(created.status, 409, 'no new OpenCode session');
      assert.equal(JSON.parse(await readFile(join(env.EXT_HOME, 'assistant-settings.json'), 'utf8')).opencode.on, true, 'the choice is not forgotten');
    } finally { await taken.stop(); }
  } finally { await cleanup(); }
});

test('the variable of the trials turns nothing on any more', async () => {
  const s = await start({ env: { BATTUTA_EXPERIMENTAL_OPENCODE: '1' } });
  try {
    assert.equal((await s.view()).opencode.on, false);
    assert.equal((await s.state()).opencode?.on, false);
  } finally { await s.stop(); }
});

test('turning it on answers «downloading» at once, so the page follows it', async () => {
  const net: Net = { mode: 'hang', asked: 0 };
  const s = await start({ net });
  try {
    const r = await s.post('/api/settings/opencode', { on: true });
    assert.equal(r.status, 202);
    assert.equal(((await r.json()) as { program: { state: string } }).program.state, 'downloading');
    await s.post('/api/settings/opencode', { on: false });
  } finally { await s.stop(); }
});

test('on, off and on again in a row: it ends on, with one download that completes', async () => {
  const net: Net = { mode: 'hang', asked: 0 };
  const s = await start({ net });
  try {
    await s.post('/api/settings/opencode', { on: true });
    await s.post('/api/settings/opencode', { on: false });
    net.mode = 'ok';
    await s.post('/api/settings/opencode', { on: true });
    await until(async () => (await s.view()).opencode.on, 'the last «on» wins');
    assert.equal((await s.view()).program?.state, 'ready');
  } finally { await s.stop(); }
});

test('Estado cannot download its program while OpenCode is off: only the switch, which asks first, does', async () => {
  const s = await start();
  try {
    assert.equal((await s.post('/api/assistants/opencode/program', {})).status, 409);
    assert.equal(s.net.asked, 0);
  } finally { await s.stop(); }
});

void mkdir;
