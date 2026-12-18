import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { access, mkdir, readFile, writeFile } from 'node:fs/promises';
import { createApp } from '../src/wiring.ts';
import { FakeEngine } from '../src/engine/fake.ts';
import type { Secrets } from '../src/system/secrets.ts';
import type { BinaryRelease } from '../src/system/assistant-binary.ts';
import { zipOf } from './archive-fixtures.ts';
import { tempDir } from './helpers.ts';
import { seedOutsideSession } from './outside-session.ts';
import { until } from './until.ts';

/**
 * Claude Code's switch, the whole Battuta: each person's, never the last assistant on nor off
 * while the other cannot answer; what it cuts counted first; its sessions sleep and come back with their
 * chat when it is on again; on a server, one person's choice is theirs, and a permission taken away
 * never leaves anybody without an assistant.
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
type State = { ready?: string[]; claudeCode?: { on: boolean; chosen: boolean; forced: boolean }; opencode?: { on: boolean; ready?: boolean } };
type View = { claudeCode: { on: boolean; chosen: boolean; forced: boolean }; impact: { working: number; waiting: number; tasks: number; crons: number; routines: number; scheduled?: number }; problem: string | null };

async function start(o: { dir: string; home?: string; env?: Record<string, string> }) {
  const home = o.home ?? join(o.dir, 'home');
  const claude = new FakeEngine();
  const opencode = new FakeEngine();
  const app = await createApp({
    env: { HOME: join(o.dir, 'user'), BATTUTA_HOME: home, CLAUDE_CONFIG_DIR: join(o.dir, 'claude'), PATH: process.env.PATH, LANG: 'en', ...o.env }, port: 0, webRoot: o.dir, engine: claude, secrets,
    opencodeDownload: { release, platform: 'test-os', fetch: async () => new Response(new Uint8Array(zip), { status: 200, headers: { 'content-length': String(zip.length) } }) },
    opencodeEngine: opencode,
  });
  const base = `http://127.0.0.1:${app.port}`;
  const { code } = (await (await fetch(`${base}/api/open-code`, { method: 'POST', headers: { 'x-battuta-token': app.token, 'content-type': 'application/json' }, body: '{}' })).json()) as { code: string };
  const { session } = (await (await fetch(`${base}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code }) })).json()) as { session: string };
  const h = { 'x-battuta-session': session, 'content-type': 'application/json' };
  const post = (p: string, b: unknown = {}) => fetch(`${base}${p}`, { method: 'POST', headers: h, body: JSON.stringify(b) });
  const get = async <T>(p: string) => (await (await fetch(`${base}${p}`, { headers: h })).json()) as T;
  return {
    app, claude, opencode, home, post, get, base, h,
    state: () => get<State>('/api/state'),
    view: () => get<View>('/api/settings/claude-code'),
    turn: (on: boolean) => post('/api/settings/claude-code', { on }),
    stop: () => app.close(),
  };
}
type World = Awaited<ReturnType<typeof start>>;
const error = async (r: Response) => ((await r.json()) as { error: string }).error;
async function opencodeReady(s: World) {
  assert.equal((await s.post('/api/assistants/opencode/try')).status, 202);
  await until(async () => (await s.state()).opencode?.ready === true, 'OpenCode ready');
}

test('whoever uses Claude Code: on, and nothing written after starting and looking around', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const s = await start({ dir });
    try {
      assert.deepEqual((await s.state()).claudeCode, { on: true, chosen: true, forced: false });
      await s.view();
      await s.get('/api/settings/opencode');
      await s.get('/api/sessions');
      await s.get('/api/routines');
    } finally { await s.stop(); }
    await assert.rejects(access(join(dir, 'home', 'assistant-settings.json')), 'no file written');
  } finally { await cleanup(); }
});

test('never the last assistant, nor off while OpenCode cannot answer; then off, and its sessions are OpenCode\'s', async () => {
  const { dir, cleanup } = await tempDir();
  const work = join(dir, 'work');
  await mkdir(work);
  const s = await start({ dir });
  try {
    let r = await s.turn(false);
    assert.equal(r.status, 409);
    assert.equal(await error(r), 'last-assistant', 'OpenCode off');
    assert.equal((await s.view()).problem, 'last-assistant', 'said before trying');
    // OpenCode on, but with nothing to answer with yet (no free models, no provider).
    assert.equal((await s.post('/api/settings/opencode', { on: true })).status, 202);
    await until(async () => (await s.state()).opencode?.on === true, 'OpenCode on');
    r = await s.turn(false);
    assert.equal(r.status, 409);
    assert.equal(await error(r), 'other-not-ready', 'never in silence');
    assert.equal((await s.state()).claudeCode?.on, true);
    // Its free models on: it can answer.
    assert.equal((await s.post('/api/settings/opencode', { freeModels: true })).status, 200);
    await until(async () => (await s.state()).opencode?.ready === true, 'OpenCode ready');
    assert.equal((await s.view()).problem, null);
    assert.equal((await s.turn(false)).status, 200);
    const st = await s.state();
    assert.deepEqual(st.claudeCode, { on: false, chosen: false, forced: false });
    assert.deepEqual(st.ready, ['opencode']);
    const none = await s.post('/api/sessions', { cwd: work, text: 'hola', permissionMode: 'default' });
    const { id } = (await none.json()) as { id: string };
    assert.equal((await s.get<{ summary: Summary }>(`/api/sessions/${id}`)).summary.assistant, 'opencode', 'the first one ready, chosen by the server');
    const named = await s.post('/api/sessions', { cwd: work, text: 'hola', permissionMode: 'default', assistant: 'claude-code' });
    assert.equal(named.status, 409);
    assert.equal(await error(named), 'assistant-unavailable');
    // And OpenCode cannot go now: it is the last one.
    r = await s.post('/api/settings/opencode', { on: false });
    assert.equal(r.status, 409);
    assert.equal(await error(r), 'last-assistant');
  } finally { await s.stop(); await cleanup(); }
});

test('turning it off counts what it cuts; its sessions sleep; on again, one wakes on its next message with its chat', async () => {
  const { dir, cleanup } = await tempDir();
  const work = join(dir, 'work');
  await mkdir(work);
  const s = await start({ dir });
  try {
    await opencodeReady(s);
    const make = async (text: string) => ((await (await s.post('/api/sessions', { cwd: work, text, permissionMode: 'default', assistant: 'claude-code' })).json()) as { id: string }).id;
    const working = await make('hold');
    const asking = await make('ask');
    const idle = await make('hola');
    const summary = async (id: string) => (await s.get<{ summary: Summary }>(`/api/sessions/${id}`)).summary;
    await until(async () => (await summary(working)).state === 'running' && (await summary(asking)).state === 'requires_action' && (await summary(idle)).state === 'idle', 'settled');
    const v = await s.view();
    assert.equal(v.impact.working, 1);
    assert.equal(v.impact.waiting, 1);
    assert.equal((await s.turn(false)).status, 200);
    await until(async () => (await summary(asking)).state === 'dormant' && (await summary(idle)).state === 'dormant', 'waiting and idle let go at once');
    assert.equal((await summary(working)).state, 'running', 'its turn goes on');
    s.claude.sessions.find((x) => x.opts.sessionId === working)!.release();
    await until(async () => (await summary(working)).state === 'dormant', 'and sleeps when it ends');
    // A message to a sleeping one: it does not start while Claude Code is off.
    const before = s.claude.sessions.length;
    const off = await s.post(`/api/sessions/${idle}/messages`, { text: 'otra vez', mode: 'now' });
    assert.equal(off.status, 409, 'refused');
    assert.equal(await error(off), 'assistant-unavailable');
    assert.equal((await summary(idle)).state, 'dormant', 'still asleep, not closed');
    await new Promise((r) => setTimeout(r, 100));
    assert.equal(s.claude.sessions.length, before, 'nothing launched');
    // On again: the next message wakes it, with the chat it had.
    assert.equal((await s.turn(true)).status, 200);
    const sent = await s.post(`/api/sessions/${idle}/messages`, { text: 'y ahora', mode: 'now' });
    assert.ok(sent.status < 300, `sent: ${sent.status}`);
    await until(async () => s.claude.sessions.length > before, 'it starts again');
    const items = JSON.stringify((await s.get<{ items: unknown[] }>(`/api/sessions/${idle}`)).items);
    assert.ok(items.includes('hola'), 'its chat kept');
  } finally { await s.stop(); await cleanup(); }
});

/** Several people through an extension: a server. Each person's data in its own folder. */
async function teamEnv(dir: string, who: string) {
  const file = join(dir, 'extension.mjs');
  await writeFile(file, `export async function createExtension(ctx) {
  const me = { id: ctx.env.EXT_WHO, name: ctx.env.EXT_WHO };
  return {
    tenancy: { identity: { current: () => me }, data: { forPrincipal: () => ctx.env.EXT_HOME }, launcher: { launch: async () => ({ code: 0 }) }, audit: { record: async () => {} } },
    auth: { people: async () => me, onePersonSignIn: true },
  };
}
`);
  return { BATTUTA_EXTENSION: file, EXT_WHO: who, EXT_HOME: join(dir, 'people', who) };
}

test('on a server: one person turns it off, the other keeps it; OpenCode taken away, Claude Code is on again without forgetting the choice', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const home = join(dir, 'server');
    const allow = { BATTUTA_OPENCODE: 'allow', BATTUTA_OPENCODE_FREE_MODELS: 'allow' };
    const ana = await start({ dir, home, env: { ...(await teamEnv(dir, 'ana')), ...allow } });
    try {
      await opencodeReady(ana);
      assert.equal((await ana.turn(false)).status, 200);
    } finally { await ana.stop(); }
    const luis = await start({ dir, home, env: { ...(await teamEnv(dir, 'luis')), ...allow } });
    try {
      assert.deepEqual((await luis.state()).claudeCode, { on: true, chosen: true, forced: false }, 'not his choice');
    } finally { await luis.stop(); }
    // Whoever runs it takes OpenCode away.
    const again = await start({ dir, home, env: await teamEnv(dir, 'ana') });
    try {
      const st = await again.state();
      assert.deepEqual(st.claudeCode, { on: true, chosen: false, forced: true }, 'nobody without an assistant');
      assert.deepEqual(st.ready, ['claude-code']);
      assert.equal(JSON.parse(await readFile(join(dir, 'people', 'ana', 'assistant-settings.json'), 'utf8')).claudeCode.on, false, 'the choice is kept');
    } finally { await again.stop(); }
  } finally { await cleanup(); }
});

test('Claude Code off: the cloud and taking in an outside session answer 409; the calendar and the confirmation say what will not start', async () => {
  const { dir, cleanup } = await tempDir();
  const work = join(dir, 'work');
  await mkdir(work);
  await mkdir(join(dir, 'home'), { recursive: true });
  await writeFile(join(dir, 'home', 'cloud-routines.json'), JSON.stringify({ version: 1, routines: [{ id: 'trig_A1', name: 'Nube', schedule: '0 9 * * *', runOnceAt: null, enabled: true, next: null, ended: null }], at: 1, runs: {} }));
  const outside = '00000000-0000-4000-8000-0000000000e1';
  await seedOutsideSession(join(dir, 'home'), work, outside, { assistant: 'claude-code' });
  const s = await start({ dir });
  try {
    await opencodeReady(s);
    // A routine of Claude Code's (by template-less proposal: an outside session proposes it).
    const id = outside;
    await s.post(`/api/sessions/${id}/messages`, { text: 'hola', mode: 'now' });
    await until(async () => (await s.get<{ summary: Summary }>(`/api/sessions/${id}`)).summary.state === 'idle', 'idle');
    const tool = s.claude.sessions.find((x) => x.opts.sessionId === id)!.opts.tools!.find((t) => t.name === 'propose_routine')!;
    await tool.run({ name: 'Cada día', kind: 'ai', schedule: '0 9 * * *', prompt: 'p' });
    const pid = (await s.get<{ proposals: { id: string }[] }>('/api/routines')).proposals[0]!.id;
    assert.equal((await s.post(`/api/routines/proposals/${pid}/accept`, {})).status, 200);
    assert.equal((await s.view()).impact.scheduled, 1, 'the confirmation counts the routines that will not start');
    assert.equal((await s.turn(false)).status, 200);
    for (const path of ['/api/cloud-routines/refresh', '/api/cloud-routines/trig_A1/run']) {
      const r = await s.post(path, {});
      assert.equal(r.status, 409, path);
      assert.equal(await error(r), 'assistant-unavailable');
    }
    const runs = await fetch(`${s.base}/api/cloud-routines/trig_A1/runs`, { headers: s.h });
    assert.equal(runs.status, 409, 'its runs are not read');
    const enabled = await s.post('/api/cloud-routines/trig_A1/enabled', { enabled: false });
    assert.equal(enabled.status, 409, 'nor paused');
    assert.equal(s.claude.sessions.filter((x) => x.opts.service).length, 0, 'no service session of Claude Code');
    const stop = await s.post('/api/external/00000000-0000-4000-8000-000000000999/stop-and-adopt', { request: 'r2' });
    assert.equal(stop.status, 409, '«Pararla desde aquí» neither');
    const adopt = await s.post('/api/external/00000000-0000-4000-8000-000000000999/adopt', { request: 'r1' });
    assert.equal(adopt.status, 409);
    assert.equal(await error(adopt), 'assistant-unavailable');
    const now = Date.now();
    const cal = await s.get<{ sources: { cls: string; title: string; assistantOff?: boolean }[] }>(`/api/routines/calendar?from=${now}&to=${now + 7 * 86_400_000}&unit=day`);
    assert.equal(cal.sources.find((x) => x.title === 'Cada día')?.assistantOff, true, 'drawn as not starting');
    assert.ok(!cal.sources.some((x) => x.cls === 'cloud'), 'no cloud routines');
  } finally { await s.stop(); await cleanup(); }
});
