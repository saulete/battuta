import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { createApp } from '../src/wiring.ts';
import { FakeEngine } from '../src/engine/fake.ts';
import type { Secrets } from '../src/system/secrets.ts';
import type { BinaryRelease } from '../src/system/assistant-binary.ts';
import { zipOf } from './archive-fixtures.ts';
import { tempDir, opencodeChosen } from './helpers.ts';
import { until } from './until.ts';

/**
 * The free models' names from the first moment: once its program is downloaded, and when the
 * free models are turned on, Battuta asks OpenCode for them (`opencode models --standalone`) and keeps
 * them; the page reads them. Only with the free models on. A list that cannot be read is no list.
 */
const posix = process.platform !== 'win32';
const sha = (b: Buffer) => createHash('sha256').update(b).digest('hex');
// A made-up OpenCode: it answers «models --standalone» with two free models and another provider's.
const exe = Buffer.from(`#!/bin/sh\n[ "$1" = models ] || exit 2\necho opencode/fake-one-free\necho opencode/fake-two-free\necho openrouter/qwen/qwen3\n# ${'x'.repeat(200)}\n`);
const zip = zipOf([{ name: 'opencode', data: exe }]);
const release: BinaryRelease = {
  id: 'opencode', version: '9.9.9', base: 'https://github.com/example/opencode/releases/download/v9.9.9',
  assets: { 'test-os': { file: 'opencode-test.zip', size: zip.length, sha256: sha(zip), member: 'opencode', binarySize: exe.length, binarySha256: sha(exe) } },
};
const secrets: Secrets = { kind: 'env', get: async () => null, set: async () => {}, delete: async () => {}, check: async () => ({ ok: true }) };
const net = async () => new Response(new Uint8Array(zip), { status: 200, headers: { 'content-length': String(zip.length) } });

async function start(home: string, dir: string) {
  const app = await createApp({ env: { BATTUTA_HOME: home, CLAUDE_CONFIG_DIR: join(dir, 'claude'), PATH: process.env.PATH }, port: 0, webRoot: dir, engine: new FakeEngine(), secrets, opencodeDownload: { release, platform: 'test-os', fetch: net } });
  const base = `http://127.0.0.1:${app.port}`;
  const { code } = (await (await fetch(`${base}/api/open-code`, { method: 'POST', headers: { 'x-battuta-token': app.token, 'content-type': 'application/json' }, body: '{}' })).json()) as { code: string };
  const { session } = (await (await fetch(`${base}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code }) })).json()) as { session: string };
  const h = { 'x-battuta-session': session, 'content-type': 'application/json' };
  const get = async <T>(p: string) => (await fetch(`${base}${p}`, { headers: h })).json() as Promise<T>;
  return { app, get, post: (p: string, b: unknown) => fetch(`${base}${p}`, { method: 'POST', headers: h, body: JSON.stringify(b) }) };
}
type List = { list: { at: number; models: { value: string; name: string }[] } | null };

test('turned on with the free models on: once downloaded, their names are asked for and kept', { skip: !posix }, async () => {
  const { dir, cleanup } = await tempDir();
  const home = join(dir, 'home');
  await mkdir(home, { recursive: true });
  await writeFile(join(home, 'assistant-settings.json'), JSON.stringify({ version: 1, opencode: { freeModels: true } }));
  const s = await start(home, dir);
  try {
    assert.equal((await s.get<List>('/api/assistants/opencode/models')).list, null, 'none before');
    await s.post('/api/settings/opencode', { on: true });
    await until(async () => (await s.get<List>('/api/assistants/opencode/models')).list !== null, 'the names');
    const l = (await s.get<List>('/api/assistants/opencode/models')).list!;
    assert.deepEqual(l.models.map((m) => m.value), ['opencode/fake-one-free', 'opencode/fake-two-free'], 'OpenCode\'s own only');
    assert.ok(Date.now() - l.at < 60_000, 'with its date');
  } finally { await s.app.close(); await cleanup(); }
});

test('free models off: nothing is asked; turned on afterwards, they are', { skip: !posix }, async () => {
  const { dir, cleanup } = await tempDir();
  const home = join(dir, 'home');
  const s = await start(home, dir);
  try {
    await s.post('/api/settings/opencode', { on: true });
    await until(async () => (await s.get<{ program: { state: string } }>('/api/settings/opencode')).program.state === 'ready', 'downloaded');
    await new Promise((r) => setTimeout(r, 200));
    assert.equal((await s.get<List>('/api/assistants/opencode/models')).list, null, 'not with the free models off');
    await s.post('/api/settings/opencode', { freeModels: true });
    await until(async () => (await s.get<List>('/api/assistants/opencode/models')).list !== null, 'asked once they are on');
  } finally { await s.app.close(); await cleanup(); }
});

test('a list that cannot be read: no list, and the file is set aside', async () => {
  const { dir, cleanup } = await tempDir();
  const home = join(dir, 'home');
  await opencodeChosen(home);
  await mkdir(join(home, 'assistants', 'opencode'), { recursive: true });
  await writeFile(join(home, 'assistants', 'opencode', 'models.json'), 'not json');
  const s = await start(home, dir);
  try {
    assert.equal((await s.get<List>('/api/assistants/opencode/models')).list, null);
    await assert.rejects(readFile(join(home, 'assistants', 'opencode', 'models.json')));
  } finally { await s.app.close(); await cleanup(); }
});
