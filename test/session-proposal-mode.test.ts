import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { createApp } from '../src/wiring.ts';
import { FakeEngine, type FakeScript } from '../src/engine/fake.ts';
import { SessionProposals, proposeSessionTool } from '../src/core/session-proposals.ts';
import type { ChatInput } from '../src/shared/chat.ts';
import type { SessionProposalView, SessionSummary } from '../src/shared/api.ts';
import { tempDir } from './helpers.ts';
import { until } from './until.ts';

/**
 * propose_session suggests a permission mode (spec 6): the card brings it chosen. A session that is
 * not in «Saltarse los permisos» cannot suggest it, the same rule as create_session's bypass-limit.
 */
const store = () => { let n = 0; return new SessionProposals({ newId: () => `p${++n}`, now: () => 1 }); };
const who = (permissionMode: string) => () => ({ projectPath: '/p', open: true, routine: false, permissionMode });

test('a session in bypass suggests bypass: the draft keeps it and the card is noted', async () => {
  const s = store();
  const notes: ChatInput[] = [];
  const out = await proposeSessionTool(s, 'coord', who('bypassPermissions'), (_id, input) => notes.push(input))
    .run({ prompt: 'Haz las pruebas', permissionMode: 'bypassPermissions' });
  assert.equal(typeof out, 'string', JSON.stringify(out));
  assert.equal(s.list()[0]!.draft.permissionMode, 'bypassPermissions');
  assert.equal(notes.length, 1);
});

test('a session not in bypass cannot suggest it: refused with the reason, no proposal and no card', async () => {
  for (const mode of ['default', 'acceptEdits', 'plan', 'auto']) {
    const s = store();
    const notes: ChatInput[] = [];
    const out = await proposeSessionTool(s, 'coord', who(mode), (_id, input) => notes.push(input))
      .run({ prompt: 'Haz las pruebas', permissionMode: 'bypassPermissions' });
    assert.ok(typeof out !== 'string' && out.isError, `from ${mode}`);
    assert.match((out as { text: string }).text, /not in «Bypass permissions»/);
    assert.equal(s.list().length, 0);
    assert.equal(notes.length, 0);
  }
});

test('a lower mode is suggested from any session; an unknown one is invalid; none leaves the draft without it', async () => {
  const s = store();
  const tool = proposeSessionTool(s, 'coord', who('default'), () => {});
  assert.equal(typeof await tool.run({ prompt: 'Uno', permissionMode: 'acceptEdits' }), 'string');
  assert.equal(s.list()[0]!.draft.permissionMode, 'acceptEdits');
  const bad = await tool.run({ prompt: 'Dos', permissionMode: 'yolo' });
  assert.ok(typeof bad !== 'string' && bad.isError);
  assert.equal(typeof await tool.run({ prompt: 'Tres' }), 'string');
  assert.equal('permissionMode' in s.list()[1]!.draft, false);
});

test('a kept proposal with a mode comes back with it after a restart', () => {
  const s = store();
  assert.equal(s.restore([{ kind: 'session', id: 'k1', sessionId: 'coord', projectPath: '/p', createdAt: 1, draft: { prompt: 'x', permissionMode: 'plan' } }]), 1);
  assert.equal(s.proposal('k1')!.draft.permissionMode, 'plan');
  assert.equal(s.restore([{ kind: 'session', id: 'k2', sessionId: 'coord', projectPath: '/p', createdAt: 1, draft: { prompt: 'x', permissionMode: 'yolo' } as never }]), 0, 'a broken one is left out');
});

test('end to end: a coordinator in bypass suggests bypass, the person launches it, and it is born in bypass', async () => {
  const { dir, cleanup } = await tempDir();
  const project = join(dir, 'proyecto');
  await mkdir(project, { recursive: true });
  const script: FakeScript = { turns: { 'propón una sesión': [{ proposeSession: { prompt: 'Haz las pruebas', name: 'pruebas', permissionMode: 'bypassPermissions' } }, { text: 'Propuesta' }] } };
  const engine = new FakeEngine(script);
  const home = join(dir, 'home');
  const app = await createApp({ env: { HOME: join(dir, 'user'), BATTUTA_HOME: home, CLAUDE_CONFIG_DIR: join(dir, 'claude'), PATH: process.env.PATH, BATTUTA_SECRETS: 'env' }, port: 0, webRoot: dir, engine });
  const base = `http://127.0.0.1:${app.port}`;
  try {
    const { code } = (await (await fetch(`${base}/api/open-code`, { method: 'POST', headers: { 'x-battuta-token': app.token, 'content-type': 'application/json' }, body: '{}' })).json()) as { code: string };
    const { session } = (await (await fetch(`${base}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code }) })).json()) as { session: string };
    const h = { 'x-battuta-session': session, 'content-type': 'application/json' };
    const post = (path: string, body: unknown = {}) => fetch(`${base}${path}`, { method: 'POST', headers: h, body: JSON.stringify(body) });
    const get = async <T>(path: string) => (await (await fetch(`${base}${path}`, { headers: h })).json()) as T;
    assert.equal((await post('/api/defaults', { allowBypass: true })).status, 200);
    await post('/api/projects', { path: project });
    const made = await post('/api/sessions', { cwd: project, text: 'propón una sesión', permissionMode: 'bypassPermissions' });
    assert.equal(made.status, 201, await made.clone().text());
    const { id: coord } = (await made.json()) as { id: string };
    const p = await until(async () => (await get<SessionProposalView[]>('/api/session-proposals')).find((x) => x.sessionId === coord), 'the proposal waits');
    assert.equal(p.draft.permissionMode, 'bypassPermissions', 'the card brings it');
    // The card sends what it shows: the suggested mode, unless the person changed it.
    const accepted = await post(`/api/session-proposals/${p.id}/accept`, { permissionMode: p.draft.permissionMode });
    assert.equal(accepted.status, 201, await accepted.clone().text());
    const child = await until(async () => (await get<SessionSummary[]>('/api/sessions')).find((x) => x.parentId === coord), 'the proposed session is made');
    assert.equal(child.permissionMode, 'bypassPermissions');
  } finally {
    await app.close();
    await cleanup();
  }
});
