import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createApp } from '../src/wiring.ts';
import { FakeEngine } from '../src/engine/fake.ts';
import type { FakeScript } from '../src/engine/fake.ts';
import { tempDir } from './helpers.ts';
import { until } from './until.ts';
import { runModel } from '../src/core/routines.ts';
import { SessionProposals, proposeSessionTool } from '../src/core/session-proposals.ts';

/**
 * A launch asks the levels for its model (spec 6, phase 2): the level's variant, its reserves, and
 * the chain kept in the session so a restart does not resolve it again. The card may name a model;
 * then that one is the piece's concrete model.
 */
async function appWith(levels: unknown) {
  const { dir, cleanup } = await tempDir();
  const home = join(dir, 'home');
  const work = join(dir, 'work');
  await mkdir(home, { recursive: true });
  await mkdir(work);
  await writeFile(join(home, 'settings.json'), JSON.stringify({ version: 1, defaults: { byAssistant: { 'claude-code': { model: 'claude/sonnet', effort: 'high', ultracode: false } } }, levels }));
  const engine = new FakeEngine();
  const app = await createApp({ env: { BATTUTA_HOME: home, CLAUDE_CONFIG_DIR: join(dir, 'claude'), PATH: process.env.PATH }, port: 0, webRoot: dir, engine });
  const base = `http://127.0.0.1:${app.port}`;
  const { code } = (await (await fetch(`${base}/api/open-code`, { method: 'POST', headers: { 'x-battuta-token': app.token, 'content-type': 'application/json' }, body: '{}' })).json()) as { code: string };
  const { session } = (await (await fetch(`${base}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code }) })).json()) as { session: string };
  const h = { 'x-battuta-session': session, 'content-type': 'application/json' };
  const post = (path: string, body: unknown) => fetch(`${base}${path}`, { method: 'POST', headers: h, body: JSON.stringify(body) });
  const summary = async (id: string) => ((await (await fetch(`${base}/api/sessions/${id}`, { headers: h })).json()) as { summary: { modelRef: string | null; level?: string; modelChain?: string[] } }).summary;
  const items = async (id: string) => ((await (await fetch(`${base}/api/sessions/${id}`, { headers: h })).json()) as { items: { kind: string; text?: string }[] }).items;
  return { dir, work, engine, app, post, summary, items, cleanup: async () => { await app.close(); await cleanup(); } };
}

test('a session launched with a level takes its variant, and keeps the level', async () => {
  const a = await appWith({ advanced: { 'claude-code': { model: 'claude/opus', effort: 'high', ultracode: false } } });
  try {
    const r = await a.post('/api/sessions', { cwd: a.work, text: 'hola', permissionMode: 'default', level: 'advanced' });
    assert.equal(r.status, 201);
    const { id } = (await r.json()) as { id: string };
    await until(async () => (await a.summary(id)).level === 'advanced' && a.engine.sessions.length > 0, 'the session');
    const s = await a.summary(id);
    assert.equal(s.modelRef, 'claude/opus');
    assert.equal(s.level, 'advanced');
    assert.equal(a.engine.sessions[0]?.opts.model, 'opus');
  } finally { await a.cleanup(); }
});

test('a level whose model is gone uses its first reserve and says it in the chat', async () => {
  const a = await appWith({ advanced: { 'claude-code': { model: 'missing/nowhere', effort: 'high', ultracode: false, reservations: [{ model: 'claude/haiku' }] } } });
  try {
    const r = await a.post('/api/sessions', { cwd: a.work, text: 'hola', permissionMode: 'default', level: 'advanced' });
    const { id } = (await r.json()) as { id: string };
    await until(async () => (await a.summary(id)).modelRef === 'claude/haiku' && a.engine.sessions.length > 0, 'the reserve');
    const s = await a.summary(id);
    assert.equal(s.modelChain, undefined, 'nothing behind the last entry');
    assert.ok(a.engine.sessions[0]?.opts.model === 'haiku');
    assert.ok((await a.items(id)).some((i) => i.kind === 'notice' && i.text?.includes('claude/haiku')), 'the reserve is said');
  } finally { await a.cleanup(); }
});

test('a level with nothing served refuses the launch; a type with no model lets the assistant choose', async () => {
  const a = await appWith({ fast: { 'claude-code': { model: 'missing/nowhere', effort: 'low', ultracode: false } } });
  try {
    const refused = await a.post('/api/sessions', { cwd: a.work, text: 'hola', permissionMode: 'default', level: 'fast' });
    assert.equal(refused.status, 409);
    assert.equal(((await refused.json()) as { error?: string }).error, 'model-unavailable');
    const plain = await a.post('/api/sessions', { cwd: a.work, text: 'hola', permissionMode: 'default' });
    assert.equal(plain.status, 201);
    const { id } = (await plain.json()) as { id: string };
    await until(async () => (await a.summary(id)).modelRef === 'claude/sonnet', 'the default level');
  } finally { await a.cleanup(); }
});

test('a `/battuta:` line from the box is a session for the levels, with the recipe only as a mark', async () => {
  const a = await appWith({
    types: { session: 'normal', recipe: 'fast' },
    fast: { 'claude-code': { model: 'claude/haiku', effort: 'low', ultracode: false } },
    normal: { 'claude-code': { model: 'claude/sonnet', effort: 'high', ultracode: false } },
  });
  try {
    const r = await a.post('/api/sessions', { cwd: a.work, text: '/battuta:receta', permissionMode: 'default', recipe: { name: 'receta', layer: 'user-local' } });
    assert.equal(r.status, 201);
    const { id } = (await r.json()) as { id: string };
    await until(async () => (await a.summary(id)).level === 'normal' && a.engine.sessions.length > 0, 'the session');
    const s = await a.summary(id);
    assert.equal(s.level, 'normal', 'the session level, not the recipe one');
    assert.equal(s.modelRef, 'claude/sonnet');
    assert.equal(a.engine.sessions[0]?.opts.model, 'sonnet');
  } finally { await a.cleanup(); }
});

test('runModel: a routine with no model takes its level, its type\'s level, or Normal', () => {
  const resolve = (assistant: string, level?: string) => (assistant === 'claude-code' ? (level === 'advanced' ? 'claude/opus' : 'claude/sonnet') : undefined);
  assert.equal(runModel({ assistant: 'claude-code', template: 'x' }, resolve as never), 'claude/sonnet');
  assert.equal(runModel({ assistant: 'claude-code', level: 'advanced' }, resolve as never), 'claude/opus');
  assert.equal(runModel({ assistant: 'claude-code', model: 'claude/haiku', level: 'advanced' }, resolve as never), 'claude/haiku');
});

test('propose_session may suggest a level, and the card keeps it', async () => {
  const proposals = new SessionProposals({ newId: (() => { let n = 0; return () => `p${++n}`; })() });
  const tool = proposeSessionTool(proposals, 'coord', () => ({ projectPath: '/p', open: true, routine: false, assistant: 'claude-code' }), () => {});
  await tool.run({ prompt: 'Haz esto', level: 'advanced' });
  assert.equal(proposals.list()[0]?.draft.level, 'advanced');
  await tool.run({ prompt: 'Haz esto', level: 'superior' });
  assert.equal(proposals.list()[1]?.draft.level, 'superior');
});

test('a failed turn with no effects is retried with the next entry of the level, and goes on', async () => {
  const a = await appWith({ advanced: { 'claude-code': { model: 'claude/opus', effort: 'high', ultracode: false, reservations: [{ model: 'claude/haiku' }] } } });
  try {
    const r = await a.post('/api/sessions', { cwd: a.work, text: 'fail now', permissionMode: 'default', level: 'advanced' });
    const { id } = (await r.json()) as { id: string };
    await until(async () => (await a.summary(id)).modelRef === 'claude/haiku', 'the reserve');
    await until(async () => (await a.summary(id) as { lastTurnOk?: boolean }).lastTurnOk === true, 'the retried turn');
    assert.ok(a.engine.sessions[0]?.received.includes('Reintentando tras un error') || a.engine.sessions[0]!.received.length === 2);
    assert.ok((await a.items(id)).some((i) => i.kind === 'notice' && i.text?.includes('claude/haiku')), 'the retry is said');
  } finally { await a.cleanup(); }
});

test('a turn that already wrote something is not repeated: the next entry waits for the person', async () => {
  const { dir, cleanup } = await tempDir();
  const home = join(dir, 'home');
  const work = join(dir, 'work');
  await mkdir(home, { recursive: true });
  await mkdir(work);
  await writeFile(join(home, 'settings.json'), JSON.stringify({ version: 1, defaults: { byAssistant: { 'claude-code': { model: 'claude/sonnet', effort: 'high', ultracode: false } } }, levels: { advanced: { 'claude-code': { model: 'claude/opus', effort: 'high', ultracode: false, reservations: [{ model: 'claude/haiku' }] } } } }));
  const script: FakeScript = { turns: { 'work then fail': [
    { event: { type: 'assistant', messageId: 'm1', parentToolUseId: null, blocks: [{ kind: 'tool_use', id: 'w1', name: 'Write', input: { file_path: join(work, 'a.txt'), content: 'x' } }] } },
    { event: { type: 'tool-result', toolUseId: 'w1', text: 'ok', isError: false } },
    { fail: true },
  ] } };
  const app = await createApp({ env: { BATTUTA_HOME: home, CLAUDE_CONFIG_DIR: join(dir, 'claude'), PATH: process.env.PATH, LANG: 'es_ES.UTF-8' }, port: 0, webRoot: dir, engine: new FakeEngine(script) });
  try {
    const base = `http://127.0.0.1:${app.port}`;
    const { code } = (await (await fetch(`${base}/api/open-code`, { method: 'POST', headers: { 'x-battuta-token': app.token, 'content-type': 'application/json' }, body: '{}' })).json()) as { code: string };
    const { session } = (await (await fetch(`${base}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code }) })).json()) as { session: string };
    const h = { 'x-battuta-session': session, 'content-type': 'application/json' };
    const { id } = (await (await fetch(`${base}/api/sessions`, { method: 'POST', headers: h, body: JSON.stringify({ cwd: work, text: 'work then fail', permissionMode: 'default', level: 'advanced' }) })).json()) as { id: string };
    const summary = async () => ((await (await fetch(`${base}/api/sessions/${id}`, { headers: h })).json()) as { summary: { modelRef: string | null; lastTurnOk?: boolean; modelChain?: string[] }; items: { kind: string; text?: string }[] });
    await until(async () => (await summary()).summary.lastTurnOk === false, 'the cut turn');
    await until(async () => { const x = await summary(); return x.summary.modelRef === 'claude/haiku' && x.summary.modelChain === undefined; }, 'the next entry');
    await until(async () => (await summary()).items.some((i) => i.kind === 'notice' && /no se repite/.test(i.text ?? '')), 'the notice');
    const cut = await summary();
    assert.equal(cut.summary.modelRef, 'claude/haiku', 'the next entry is ready');
    assert.equal(cut.summary.modelChain, undefined);
    await fetch(`${base}/api/sessions/${id}/messages`, { method: 'POST', headers: h, body: JSON.stringify({ text: 'sigue', mode: 'now' }) });
    await until(async () => (await summary()).summary.lastTurnOk === true, 'the next turn');
  } finally { await app.close(); await cleanup(); }
});
