import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, writeFile, realpath } from 'node:fs/promises';
import { join } from 'node:path';
import { createApp } from '../src/wiring.ts';
import { FakeEngine } from '../src/engine/fake.ts';
import { tempDir } from './helpers.ts';
import { until } from './until.ts';

test('«Saltarse los permisos» off is refused by the server on every path that takes a mode, allowed once on, and off again moves the sessions in it to Manual', async () => {
  const { dir, cleanup } = await tempDir();
  await mkdir(join(dir, 'shop'), { recursive: true });
  const shop = await realpath(join(dir, 'shop'));
  const engine = new FakeEngine();
  const home = join(dir, 'home');
  await mkdir(home, { recursive: true });
  // A session brought from elsewhere keeps its routine proposal among the pending ones; a normal
  // session keeps it in its own draft now.
  const s1 = '00000000-0000-4000-8000-0000000000b1';
  await writeFile(join(home, 'sessions.json'), JSON.stringify({ version: 1, sessions: [{
    id: s1, projectPath: shop, cwd: shop, name: 'Fuera', nameSource: 'first-message', assistant: 'claude-code', permissionMode: 'default',
    status: 'open', origin: 'adopted', totalCostUsd: 0, createdAt: 1, updatedAt: 2,
  }] }));
  const app = await createApp({ env: { BATTUTA_HOME: home, CLAUDE_CONFIG_DIR: join(dir, 'claude'), PATH: process.env.PATH }, port: 0, webRoot: dir, engine });
  const base = `http://127.0.0.1:${app.port}`;
  try {
    const { code } = (await (await fetch(`${base}/api/open-code`, { method: 'POST', headers: { 'x-battuta-token': app.token, 'content-type': 'application/json' }, body: '{}' })).json()) as { code: string };
    const { session } = (await (await fetch(`${base}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code }) })).json()) as { session: string };
    const h = { 'x-battuta-session': session, 'content-type': 'application/json' };
    const post = (path: string, body: unknown = {}) => fetch(`${base}${path}`, { method: 'POST', headers: h, body: JSON.stringify(body) });
    const get = async <T>(path: string) => (await (await fetch(`${base}${path}`, { headers: h })).json()) as T;
    const refused = async (r: Promise<Response>, what: string) => { const x = await r; assert.equal(x.status, 409, what); assert.deepEqual(((await x.json()) as { error: string }).error, 'bypass-off', what); };
    await post('/api/projects', { path: shop });
    // A one-click recipe, a session that proposes a routine and one that proposes a session.
    const own = join(home, 'library', 'user-local', 'skills', 'informe');
    await mkdir(own, { recursive: true });
    await writeFile(join(own, 'SKILL.md'), '---\nname: informe\ndescription: "Report"\nmetadata:\n  battuta-kind: "recipe"\n---\n\nWrite it.\n');
    await get('/api/library');
    await post(`/api/sessions/${s1}/messages`, { text: 'propose', mode: 'now' });
    const s2Res = await post('/api/sessions', { cwd: shop, text: 'proposesession', permissionMode: 'default' });
    assert.equal(s2Res.status, 201, await s2Res.clone().text());
    const { id: s2 } = (await s2Res.json()) as { id: string };
    await until(async () => (await get<{ proposals: unknown[] }>('/api/routines')).proposals.length === 1 && (await get<unknown[]>('/api/session-proposals')).length === 1);
    const rp = (await get<{ proposals: { id: string }[] }>('/api/routines')).proposals[0]!.id;
    const sp = (await get<{ id: string }[]>('/api/session-proposals'))[0]!.id;
    const bypass = { permissionMode: 'bypassPermissions' };
    const sessionsBefore = engine.sessions.length;

    // Off (the default): each path answers 409 bypass-off, and nothing starts or changes.
    await refused(post('/api/sessions', { cwd: shop, text: 'hello', ...bypass }), 'new session');
    await refused(post(`/api/sessions/${s1}/mode`, { mode: 'bypassPermissions' }), 'a live session\'s mode');
    await refused(post('/api/recipes/launch', { layer: 'user-local', name: 'informe', projectPath: shop, ...bypass }), 'recipe launch');
    await refused(post(`/api/routines/proposals/${rp}/accept`, bypass), 'routine accept');
    await refused(post(`/api/routines/proposals/${rp}/try`, bypass), 'routine try once');
    await refused(post(`/api/session-proposals/${sp}/accept`, bypass), 'proposed session launch');
    assert.equal(engine.sessions.length, sessionsBefore, 'no session started');
    // A routine changed to skip permissions (the one created without it).
    const accepted = await post(`/api/routines/proposals/${rp}/accept`, { permissionMode: 'default' });
    assert.equal(accepted.status, 200, await accepted.clone().text());
    assert.equal(((await get<{ proposals: unknown[] }>('/api/routines')).proposals.length), 0, 'accepted and gone');
    const made = (await accepted.json()) as { id: string };
    await refused(post(`/api/routines/${made.id}`, bypass), 'routine update');

    // On: the same requests go.
    assert.equal((await post('/api/defaults', { allowBypass: true })).status, 200);
    assert.equal((await post('/api/sessions', { cwd: shop, text: 'hello', ...bypass })).status, 201);
    assert.equal((await post(`/api/sessions/${s1}/mode`, { mode: 'bypassPermissions' })).status, 204);
    assert.equal((await post('/api/recipes/launch', { layer: 'user-local', name: 'informe', projectPath: shop, ...bypass })).status, 201);
    assert.equal((await post(`/api/routines/${made.id}`, bypass)).status, 204);
    assert.equal((await post(`/api/session-proposals/${sp}/accept`, bypass)).status, 201);
    // A new routine proposal for the accept and try paths.
    await post(`/api/sessions/${s1}/messages`, { text: 'propose', mode: 'now' });
    await until(async () => (await get<{ proposals: unknown[] }>('/api/routines')).proposals.length === 1);
    const rp2 = (await get<{ proposals: { id: string }[] }>('/api/routines')).proposals[0]!.id;
    // Its try is no longer refused for the mode; a session from outside has no «Automatizar» to try it in.
    const tried = await post(`/api/routines/proposals/${rp2}/try`, bypass);
    assert.equal(tried.status, 409);
    assert.equal(((await tried.json()) as { error: string }).error, 'automation-unavailable');
    const afterTry = await get<{ proposals: { id: string }[] }>('/api/routines');
    assert.equal(afterTry.proposals.some((p) => p.id === rp2), true, JSON.stringify(afterTry.proposals));
    assert.equal((await post(`/api/routines/proposals/${rp2}/accept`, bypass)).status, 200);
    void s2;

    // Off again: every session in it goes to Manual now, a live process too.
    const inBypass = app.sessions.list().filter((x) => x.permissionMode === 'bypassPermissions').map((x) => x.id);
    assert.ok(inBypass.includes(s1) && inBypass.length >= 3, 'several sessions skip permissions');
    await until(() => !!engine.sessions.find((x) => x.opts.sessionId === s1)?.handle.alive);
    assert.equal((await post('/api/defaults', { allowBypass: false })).status, 200);
    assert.deepEqual(inBypass.map((id) => app.sessions.view(id)!.summary.permissionMode), inBypass.map(() => 'default'));
    assert.equal(engine.sessions.filter((x) => x.opts.sessionId === s1).at(-1)!.calls.at(-1), 'mode:default', 'in the live process');
    assert.equal(app.sessions.list().some((x) => x.permissionMode === 'bypassPermissions'), false);
  } finally {
    await app.close();
    await cleanup();
  }
});
