import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, realpath, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createApp } from '../src/wiring.ts';
import { FakeEngine } from '../src/engine/fake.ts';
import { tempDir } from './helpers.ts';
import { until } from './until.ts';

/**
 * Data saved before the assistant was written down (no `assistant` field) is Claude Code's when it
 * reaches the register of the assistants: with Claude Code on, it is never taken for an unknown
 * assistant, which the register keeps off.
 */
async function start(dir: string, seed: { sessions?: unknown[]; routines?: unknown[] }) {
  await mkdir(join(dir, 'shop'), { recursive: true });
  const shop = await realpath(join(dir, 'shop'));
  const home = join(dir, 'home');
  await mkdir(home, { recursive: true });
  const fill = (x: unknown[] | undefined) => (x ?? []).map((r) => JSON.parse(JSON.stringify(r).replaceAll('@SHOP@', JSON.stringify(shop).slice(1, -1))) as unknown);
  if (seed.sessions) await writeFile(join(home, 'sessions.json'), JSON.stringify({ version: 1, sessions: fill(seed.sessions) }));
  if (seed.routines) await writeFile(join(home, 'routines.json'), JSON.stringify({ version: 1, routines: fill(seed.routines), runs: [], scheduled: [], proposals: [], broken: [] }));
  const engine = new FakeEngine();
  const app = await createApp({ env: { HOME: join(dir, 'user'), BATTUTA_HOME: home, CLAUDE_CONFIG_DIR: join(dir, 'claude'), PATH: process.env.PATH, LANG: 'en' }, port: 0, webRoot: dir, engine });
  const base = `http://127.0.0.1:${app.port}`;
  const { code } = (await (await fetch(`${base}/api/open-code`, { method: 'POST', headers: { 'x-battuta-token': app.token, 'content-type': 'application/json' }, body: '{}' })).json()) as { code: string };
  const { session } = (await (await fetch(`${base}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code }) })).json()) as { session: string };
  const h = { 'x-battuta-session': session, 'content-type': 'application/json' };
  const post = (p: string, b: unknown = {}) => fetch(`${base}${p}`, { method: 'POST', headers: h, body: JSON.stringify(b) });
  const get = async <T>(p: string) => (await (await fetch(`${base}${p}`, { headers: h })).json()) as T;
  return { app, engine, shop, post, get };
}

type State = { ready?: string[]; claudeCode?: { on: boolean } };

test('a routine saved without its assistant, with Claude Code on: the calendar draws it as one that starts', async () => {
  const { dir, cleanup } = await tempDir();
  const s = await start(dir, { routines: [{
    id: 'r-old', name: 'Sin asistente', projectPath: '@SHOP@', kind: 'ai', prompt: 'p', schedule: '0 9 * * *', createdAt: 1, lastCheck: 1,
  }] });
  try {
    const state = await s.get<State>('/api/state');
    assert.equal(state.claudeCode?.on, true);
    assert.ok(state.ready?.includes('claude-code'), 'Claude Code ready');
    const saved = (await s.get<{ routines: { id: string; assistant?: string }[] }>('/api/routines')).routines.find((r) => r.id === 'r-old');
    assert.ok(saved, 'loaded, not set aside');
    assert.equal(saved.assistant, undefined, 'still without its assistant');
    const now = Date.now();
    const cal = await s.get<{ sources: { title: string; assistantOff?: boolean }[] }>(`/api/routines/calendar?from=${now}&to=${now + 7 * 86_400_000}&unit=day`);
    const source = cal.sources.find((x) => x.title === 'Sin asistente');
    assert.ok(source, 'on the calendar');
    assert.equal(source.assistantOff, undefined, 'Claude Code\'s, which is on: not drawn as not starting');
  } finally { await s.app.close(); await cleanup(); }
});

test('a session saved without its assistant, with Claude Code on: ready, and it starts through the register', async () => {
  const { dir, cleanup } = await tempDir();
  const id = '00000000-0000-4000-8000-0000000000d1';
  const s = await start(dir, { sessions: [{
    id, projectPath: '@SHOP@', cwd: '@SHOP@', name: 'Antigua', nameSource: 'first-message', permissionMode: 'default',
    status: 'open', origin: 'adopted', totalCostUsd: 0, createdAt: 1, updatedAt: 2,
  }] });
  try {
    await s.post('/api/projects', { path: s.shop });
    const view = await s.get<{ summary: { assistant: string; status: string } }>(`/api/sessions/${id}`);
    assert.equal(view.summary.assistant, 'claude-code', 'read as Claude Code\'s');
    assert.equal(view.summary.status, 'open');
    const sent = await s.post(`/api/sessions/${id}/messages`, { text: 'hola', mode: 'now' });
    assert.ok(sent.ok, await sent.clone().text());
    // Started by Claude Code's engine, which the register says is on: never refused as an assistant that is off.
    await until(() => s.engine.sessions.some((x) => x.opts.sessionId === id && x.received.includes('hola')), 'started with its message');
    await until(async () => (await s.get<{ summary: { state: string } }>(`/api/sessions/${id}`)).summary.state === 'idle', 'its turn ends');
  } finally { await s.app.close(); await cleanup(); }
});
