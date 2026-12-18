import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createApp } from '../src/wiring.ts';
import { FakeEngine } from '../src/engine/fake.ts';
import type { Secrets } from '../src/system/secrets.ts';
import type { BinaryRelease } from '../src/system/assistant-binary.ts';
import { zipOf } from './archive-fixtures.ts';
import { tempDir } from './helpers.ts';
import { until } from './until.ts';

/**
 * A builder's session in OpenCode is told less too (spec 6): its context file names propose_routine
 * and the tools that read and hand over files, never the ones that launch or coordinate sessions or
 * create skills and recipes. The context is written per session, so the builder's gets its own.
 */
const sha = (b: Buffer) => createHash('sha256').update(b).digest('hex');
const exe = Buffer.from('#!/bin/sh\necho opencode 9.9.9\n'.repeat(100));
const zip = zipOf([{ name: 'opencode', data: exe }]);
const release: BinaryRelease = {
  id: 'opencode', version: '9.9.9', base: 'https://github.com/example/opencode/releases/download/v9.9.9',
  assets: { 'test-os': { file: 'opencode-test.zip', size: zip.length, sha256: sha(zip), member: 'opencode', binarySize: exe.length, binarySha256: sha(exe) } },
};
const secrets: Secrets = { kind: 'env', get: async () => null, set: async () => {}, delete: async () => {}, check: async () => ({ ok: true }) };

test('OpenCode: a chat with a draft gets the same notes as a normal session', async () => {
  const { dir, cleanup } = await tempDir();
  const work = join(dir, 'work');
  await mkdir(work);
  const id = '00000000-0000-4000-8000-000000000060';
  const home = join(dir, 'home');
  await mkdir(home, { recursive: true });
  await writeFile(join(home, 'sessions.json'), JSON.stringify({ version: 1, sessions: [{
    id, projectPath: work, cwd: work, name: 'Constructor', nameSource: 'first-message', assistant: 'opencode', permissionMode: 'default',
    status: 'closed', origin: 'battuta', totalCostUsd: 0, createdAt: 1, updatedAt: 2,
  }] }));
  await writeFile(join(home, 'builders.json'), JSON.stringify({ version: 2, sessions: [{ sessionId: id, projectPath: work, createdAt: 1, updatedAt: 1, draft: {
    key: 'd-00000000-0000-4000-8000-000000000061', kind: 'routine', projectPath: work, sessionId: id, createdAt: 1, messages: 1, trials: [],
  }, creations: [] }], legacy: [], broken: [] }));
  const opencode = new FakeEngine();
  const app = await createApp({
    env: { BATTUTA_HOME: home, CLAUDE_CONFIG_DIR: join(dir, 'claude'), PATH: process.env.PATH, LANG: 'es' }, port: 0, webRoot: dir, engine: new FakeEngine(), secrets,
    opencodeDownload: { release, platform: 'test-os', fetch: async () => new Response(new Uint8Array(zip), { status: 200, headers: { 'content-length': String(zip.length) } }) },
    opencodeEngine: opencode,
  });
  const base = `http://127.0.0.1:${app.port}`;
  try {
    const { code } = (await (await fetch(`${base}/api/open-code`, { method: 'POST', headers: { 'x-battuta-token': app.token, 'content-type': 'application/json' }, body: '{}' })).json()) as { code: string };
    const { session } = (await (await fetch(`${base}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code }) })).json()) as { session: string };
    const h = { 'x-battuta-session': session, 'content-type': 'application/json' };
    const post = (p: string, b: unknown = {}) => fetch(`${base}${p}`, { method: 'POST', headers: h, body: JSON.stringify(b) });
    const get = async <T>(p: string) => (await (await fetch(`${base}${p}`, { headers: h })).json()) as T;
    assert.equal((await post('/api/assistants/opencode/try')).status, 202);
    await until(async () => (await get<{ ready?: string[] }>('/api/state')).ready?.includes('opencode') === true, 'OpenCode ready');
    assert.equal((await post(`/api/sessions/${id}/messages`, { text: 'sigue', mode: 'now' })).status, 202);
    await until(() => opencode.sessions.some((s) => s.opts.sessionId === id), 'its launch');
    const file = join(home, 'run', 'opencode-context', `${id}.md`);
    const context = await readFile(file, 'utf8');
    for (const told of ['propose_routine', 'propose_session', 'send_to_session', 'propose_skill', 'propose_recipe']) {
      assert.match(context, new RegExp(told), `the context names ${told}`);
    }
  } finally { await app.close(); await cleanup(); }
});
