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
import { seedOutsideSession } from './outside-session.ts';
import { until } from './until.ts';

/**
 * «Convertir en rutina» and «Convertir en receta» from an OpenCode session: the same message
 * to the session as with Claude Code, naming none of Claude Code's tools; what it proposes runs with
 * OpenCode while OpenCode is on, with no model fixed when the session uses its free models.
 */
const sha = (b: Buffer) => createHash('sha256').update(b).digest('hex');
const exe = Buffer.from('#!/bin/sh\necho opencode 9.9.9\n'.repeat(100));
const zip = zipOf([{ name: 'opencode', data: exe }]);
const release: BinaryRelease = {
  id: 'opencode', version: '9.9.9', base: 'https://github.com/example/opencode/releases/download/v9.9.9',
  assets: { 'test-os': { file: 'opencode-test.zip', size: zip.length, sha256: sha(zip), member: 'opencode', binarySize: exe.length, binarySha256: sha(exe) } },
};
const secrets: Secrets = { kind: 'env', get: async () => null, set: async () => {}, delete: async () => {}, check: async () => ({ ok: true }) };

type Summary = { id: string; state: string; assistant: string };
type RoutinesView = { routines: { id: string; assistant?: string; model?: string }[]; proposals: { id: string; draft: { assistant?: string; model?: string; name: string } }[] };

test('«Convertir en rutina» with an OpenCode session: its message, no Claude Code tool named; the routine is OpenCode\'s, no model fixed', async () => {
  const { dir, cleanup } = await tempDir();
  const work = join(dir, 'work');
  await mkdir(work);
  const outside = '00000000-0000-4000-8000-0000000000e2';
  await seedOutsideSession(join(dir, 'home'), work, outside, { assistant: 'opencode' });
  const opencode = new FakeEngine();
  const app = await createApp({
    env: { BATTUTA_HOME: join(dir, 'home'), CLAUDE_CONFIG_DIR: join(dir, 'claude'), PATH: process.env.PATH, LANG: 'es' }, port: 0, webRoot: dir, engine: new FakeEngine(), secrets,
    opencodeDownload: { release, platform: 'test-os', fetch: async () => new Response(new Uint8Array(zip), { status: 200, headers: { 'content-length': String(zip.length) } }) },
    opencodeEngine: opencode,
  });
  const base = `http://127.0.0.1:${app.port}`;
  const { code } = (await (await fetch(`${base}/api/open-code`, { method: 'POST', headers: { 'x-battuta-token': app.token, 'content-type': 'application/json' }, body: '{}' })).json()) as { code: string };
  const { session } = (await (await fetch(`${base}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code }) })).json()) as { session: string };
  const h = { 'x-battuta-session': session, 'content-type': 'application/json' };
  const post = (p: string, b: unknown = {}) => fetch(`${base}${p}`, { method: 'POST', headers: h, body: JSON.stringify(b) });
  const get = async <T>(p: string) => (await (await fetch(`${base}${p}`, { headers: h })).json()) as T;
  try {
    assert.equal((await post('/api/assistants/opencode/try')).status, 202);
    await until(async () => (await get<{ ready?: string[] }>('/api/state')).ready?.includes('opencode') === true, 'OpenCode ready');
    // A session of OpenCode's, brought from elsewhere, with one of its free models (none chosen).
    const id = outside;
    await post(`/api/sessions/${id}/messages`, { text: 'hola', mode: 'now' });
    const idle = () => until(async () => (await get<{ summary: Summary }>(`/api/sessions/${id}`)).summary.state === 'idle', 'idle');
    await idle();
    const s = opencode.sessions.find((x) => x.received[0] === 'hola')!;

    for (const path of ['/api/routines/from-session']) {
      const before = s.received.length;
      assert.equal((await post(path, { sessionId: id })).status, 200, path);
      await until(async () => s.received.length > before, `${path}: the message reached the session`);
      const sent = s.received.at(-1)!;
      assert.match(sent, path.includes('routines') ? /propose_routine/ : /propose_recipe/);
      assert.doesNotMatch(sent, /AskUserQuestion/, 'no tool of Claude Code\'s named');
      await idle();
    }

    const tool = s.opts.tools!.find((t) => t.name === 'propose_routine')!;
    await tool.run({ name: 'Resumen', kind: 'ai', schedule: '0 9 * * *', prompt: 'Resume lo de ayer' });
    const proposal = (await get<RoutinesView>('/api/routines')).proposals[0]!;
    assert.equal(proposal.draft.assistant, 'opencode', 'the session\'s assistant');
    assert.equal(proposal.draft.model, undefined, 'no model fixed: it uses OpenCode\'s free models');

    // OpenCode turned off: what is proposed then is not made OpenCode's.
    assert.equal((await post('/api/settings/opencode', { on: false })).status, 200);
    await tool.run({ name: 'Después', kind: 'ai', schedule: '0 10 * * *', prompt: 'p' });
    const later = (await get<RoutinesView>('/api/routines')).proposals.find((x) => x.draft.name === 'Después')!;
    assert.equal(later.draft.assistant, undefined, 'not given an assistant that is off');
    // The first one, OpenCode's, created now that OpenCode is off: refused in words, nothing made.
    const refused = await post(`/api/routines/proposals/${proposal.id}/accept`, {});
    assert.equal(refused.status, 409);
    assert.equal(((await refused.json()) as { error: string }).error, 'assistant-off');
    assert.equal((await get<RoutinesView>('/api/routines')).routines.length, 0);
  } finally { await app.close(); await cleanup(); }
});
