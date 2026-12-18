import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { chmod, mkdir, readFile, writeFile } from 'node:fs/promises';
import { createApp } from '../src/wiring.ts';
import { FakeEngine } from '../src/engine/fake.ts';
import { CLAUDE_MIN } from '../src/system/claude-cli.ts';
import type { Secrets } from '../src/system/secrets.ts';
import type { BinaryRelease } from '../src/system/assistant-binary.ts';
import { zipOf } from './archive-fixtures.ts';
import { tempDir } from './helpers.ts';
import { seedOutsideSession } from './outside-session.ts';
import { until } from './until.ts';

/**
 * Routines with OpenCode and its free models, Claude Code not set up (as seen on a server):
 * an OpenCode session is told it can propose one and how; what it proposes is OpenCode's, and is created
 * as OpenCode's without a model (OpenCode picks one of its free models), never as Claude Code's.
 */
const sha = (b: Buffer) => createHash('sha256').update(b).digest('hex');
const exe = Buffer.from('#!/bin/sh\necho opencode 9.9.9\n'.repeat(100));
const zip = zipOf([{ name: 'opencode', data: exe }]);
const release: BinaryRelease = {
  id: 'opencode', version: '9.9.9', base: 'https://github.com/example/opencode/releases/download/v9.9.9',
  assets: { 'test-os': { file: 'opencode-test.zip', size: zip.length, sha256: sha(zip), member: 'opencode', binarySize: exe.length, binarySha256: sha(exe) } },
};
const secrets: Secrets = { kind: 'env', get: async () => null, set: async () => {}, delete: async () => {}, check: async () => ({ ok: true }) };
const loggedOut = `#!/bin/sh
if [ "$1" = "--version" ]; then printf '%s\\n' "${CLAUDE_MIN} (Claude Code)"; exit 0; fi
if [ "$1" = "auth" ]; then printf '%s\\n' '{"loggedIn":false,"authMethod":"none","apiProvider":"firstParty"}'; exit 1; fi
exit 1
`;

type Summary = { id: string; state: string; assistant: string };
type RoutinesView = { routines: { id: string; assistant?: string; model?: string }[]; proposals: { id: string; draft: { assistant?: string; name: string } }[] };

test('an OpenCode session is told about routines, proposes one, and it is created as OpenCode\'s, with no model of Claude Code\'s', async () => {
  const { dir, cleanup } = await tempDir();
  const work = join(dir, 'work');
  await mkdir(work);
  const claude = join(dir, 'claude-cli');
  await writeFile(claude, loggedOut);
  await chmod(claude, 0o755);
  const outside = '00000000-0000-4000-8000-0000000000e3';
  await seedOutsideSession(join(dir, 'home'), work, outside, { assistant: 'opencode' });
  const opencode = new FakeEngine();
  const app = await createApp({
    env: { HOME: join(dir, 'user'), BATTUTA_HOME: join(dir, 'home'), CLAUDE_CONFIG_DIR: join(dir, 'claude'), BATTUTA_CLAUDE_PATH: claude, PATH: process.env.PATH, LANG: 'en' },
    port: 0, webRoot: dir, engine: new FakeEngine(), secrets,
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
    const id = outside;
    await post(`/api/sessions/${id}/messages`, { text: 'cada mañana', mode: 'now' });
    await until(async () => (await get<{ summary: Summary }>(`/api/sessions/${id}`)).summary.state === 'idle', 'idle');
    assert.equal((await get<{ summary: Summary }>(`/api/sessions/${id}`)).summary.assistant, 'opencode');
    const s = opencode.sessions.find((x) => x.received[0] === 'cada mañana')!;

    // 2. What it proposes is OpenCode's, and is created as OpenCode's with no model (it picks a free one).
    const tool = s.opts.tools!.find((t) => t.name === 'propose_routine')!;
    await tool.run({ name: 'Resumen', kind: 'ai', schedule: '0 9 * * *', prompt: 'Resume lo de ayer' });
    const proposal = (await get<RoutinesView>('/api/routines')).proposals[0]!;
    assert.equal(proposal.draft.assistant, 'opencode', 'the proposer\'s assistant');
    const accepted = await post(`/api/routines/proposals/${proposal.id}/accept`, {});
    assert.equal(accepted.status, 200, await accepted.clone().text());
    const routine = (await get<RoutinesView>('/api/routines')).routines[0]!;
    assert.equal(routine.assistant, 'opencode', 'never Claude Code, which is not even set up');
    assert.equal(routine.model, undefined, 'OpenCode picks one of its free models');
    // 1. Told, as Claude Code is: Battuta's context goes in OpenCode's instructions.
    const config = JSON.parse((s.opts as { agentEnv?: Record<string, string> }).agentEnv!.OPENCODE_CONFIG_CONTENT!) as { instructions?: string[] };
    assert.ok(config.instructions?.length, 'instructions given');
    const told = (await Promise.all(config.instructions!.map((f) => readFile(f, 'utf8').catch(() => '')))).join('\n');
    assert.match(told, /propose_routine/, 'it is told to propose a routine with Battuta');

    assert.ok(!/ToolSearch|mcp__battuta__/.test(told), 'none of Claude Code\'s way of loading a tool');

    // 3. A change an OpenCode session proposes to a routine of Claude Code keeps it Claude Code's.
    await tool.run({ name: 'De Claude', kind: 'ai', schedule: '0 10 * * *', prompt: 'p', assistant: 'claude-code' });
    const own = (await get<RoutinesView>('/api/routines')).proposals.find((x) => x.draft.name === 'De Claude')!;
    assert.equal((await post(`/api/routines/proposals/${own.id}/accept`, {})).status, 200);
    const claudeRoutine = (await get<RoutinesView>('/api/routines')).routines.find((r) => r.assistant === undefined)!;
    await tool.run({ name: 'De Claude', kind: 'ai', schedule: '0 11 * * *', prompt: 'p2', replaces: claudeRoutine.id });
    const change = (await get<RoutinesView>('/api/routines')).proposals.find((x) => x.draft.name === 'De Claude')!;
    assert.equal(change.draft.assistant, undefined, 'a change keeps its routine\'s assistant');
  } finally { await app.close(); await cleanup(); }
});
