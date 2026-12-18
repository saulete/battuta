import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { mkdir } from 'node:fs/promises';
import { createApp } from '../src/wiring.ts';
import { FakeEngine } from '../src/engine/fake.ts';
import type { Secrets } from '../src/system/secrets.ts';
import type { BinaryRelease } from '../src/system/assistant-binary.ts';
import { zipOf } from './archive-fixtures.ts';
import { tempDir } from './helpers.ts';
import { until } from './until.ts';

/**
 * The whole Battuta: a session of OpenCode proposes one, and «Lanzar» starts it with OpenCode,
 * whatever the card sends (a page from before sends Claude Code's default model). What OpenCode cannot
 * take is refused in words and nothing is made; with OpenCode off, the proposal still waits.
 */
const sha = (b: Buffer) => createHash('sha256').update(b).digest('hex');
const exe = Buffer.from('#!/bin/sh\necho opencode 9.9.9\n'.repeat(100));
const zip = zipOf([{ name: 'opencode', data: exe }]);
const release: BinaryRelease = {
  id: 'opencode', version: '9.9.9', base: 'https://github.com/example/opencode/releases/download/v9.9.9',
  assets: { 'test-os': { file: 'opencode-test.zip', size: zip.length, sha256: sha(zip), member: 'opencode', binarySize: exe.length, binarySha256: sha(exe) } },
};
const secrets: Secrets = { kind: 'env', get: async () => null, set: async () => {}, delete: async () => {}, check: async () => ({ ok: true }) };

type Summary = { id: string; state: string; status: string; assistant: string };

test('a proposal of an OpenCode session launches with OpenCode; what it cannot take is refused; off, it waits', async () => {
  const { dir, cleanup } = await tempDir();
  const work = join(dir, 'work');
  await mkdir(work);
  const claude = new FakeEngine();
  const opencode = new FakeEngine();
  const app = await createApp({
    env: { BATTUTA_HOME: join(dir, 'home'), CLAUDE_CONFIG_DIR: join(dir, 'claude'), PATH: process.env.PATH, LANG: 'en' }, port: 0, webRoot: dir, engine: claude, secrets,
    opencodeDownload: { release, platform: 'test-os', fetch: async () => new Response(new Uint8Array(zip), { status: 200, headers: { 'content-length': String(zip.length) } }) },
    opencodeEngine: opencode,
  });
  const base = `http://127.0.0.1:${app.port}`;
  const { code } = (await (await fetch(`${base}/api/open-code`, { method: 'POST', headers: { 'x-battuta-token': app.token, 'content-type': 'application/json' }, body: '{}' })).json()) as { code: string };
  const { session } = (await (await fetch(`${base}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code }) })).json()) as { session: string };
  const h = { 'x-battuta-session': session, 'content-type': 'application/json' };
  const post = (p: string, b: unknown = {}) => fetch(`${base}${p}`, { method: 'POST', headers: h, body: JSON.stringify(b) });
  const get = async <T>(p: string) => (await (await fetch(`${base}${p}`, { headers: h })).json()) as T;
  const waiting = async () => (await get<{ id: string; draft: { name: string } }[]>('/api/session-proposals'));
  try {
    assert.equal((await post('/api/assistants/opencode/try')).status, 202);
    await until(async () => (await get<{ ready?: string[] }>('/api/state')).ready?.includes('opencode') === true, 'OpenCode ready');
    const { id: coordinator } = (await (await post('/api/sessions', { cwd: work, text: 'coordina', permissionMode: 'default', assistant: 'opencode' })).json()) as { id: string };
    await until(async () => (await get<{ summary: Summary }>(`/api/sessions/${coordinator}`)).summary.state === 'idle', 'coordinator idle');
    const tools = opencode.sessions.find((x) => x.received[0] === 'coordina')!.opts.tools!;
    const propose = (name: string) => tools.find((t) => t.name === 'propose_session')!.run({ prompt: `Haz ${name}`, name });
    await propose('buena');
    await propose('modelo-claude');
    await propose('worktree');
    await propose('apagada');
    const id = async (name: string) => (await waiting()).find((p) => p.draft.name === name)!.id;
    const count = async () => (await get<Summary[]>('/api/sessions')).length;

    // None named (as a card or Te toca of OpenCode sends it): the proposer's assistant, not Claude Code.
    const ok = await post(`/api/session-proposals/${await id('buena')}/accept`, { permissionMode: 'default' });
    assert.equal(ok.status, 201);
    const { sessionId } = (await ok.json()) as { sessionId: string };
    assert.equal((await get<{ summary: Summary }>(`/api/sessions/${sessionId}`)).summary.assistant, 'opencode');

    const refused = async (name: string, body: Record<string, unknown>, status: number, error: string) => {
      const before = await count();
      const r = await post(`/api/session-proposals/${await id(name)}/accept`, { permissionMode: 'default', ...body });
      assert.equal(r.status, status, name);
      assert.equal(((await r.json()) as { error: string }).error, error, name);
      assert.equal(await count(), before, `${name}: nothing made`);
      assert.ok((await waiting()).some((p) => p.draft.name === name), `${name}: it still waits`);
    };
    // A page from before sends Claude Code's default model.
    await refused('modelo-claude', { model: 'claude/opus' }, 409, 'assistant-model');
    // A new worktree Battuta makes for OpenCode, only in a repository: this folder is not one.
    await refused('worktree', { worktree: 'haz-worktree-ab12' }, 400, 'not-a-repo');
    // OpenCode turned off: never launched as Claude Code's.
    assert.equal((await post('/api/settings/opencode', { on: false })).status, 200);
    await refused('apagada', {}, 409, 'assistant-unavailable');
  } finally { await app.close(); await cleanup(); }
});
