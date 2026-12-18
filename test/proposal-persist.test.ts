import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { createApp } from '../src/wiring.ts';
import { FakeEngine } from '../src/engine/fake.ts';
import type { ChatItem } from '../src/shared/chat.ts';
import { tempDir } from './helpers.ts';
import { until } from './until.ts';
import { seedOutsideSession } from './outside-session.ts';

/**
 * End to end: a proposal of a session and one of a skill wait for an answer; Battuta
 * stops and starts again on the same data folder; both are there, with their ids (their cards in the
 * chat find them by it: web-proposals-restart), and the session one launches the session that answers to the one that proposed it. Another person's Battuta (its
 * own data folder) never sees them.
 */

type App = Awaited<ReturnType<typeof createApp>>;

async function open(dir: string, home: string) {
  const engine = new FakeEngine();
  const app: App = await createApp({ env: { BATTUTA_HOME: home, CLAUDE_CONFIG_DIR: join(dir, 'claude'), PATH: process.env.PATH }, port: 0, webRoot: dir, engine });
  const base = `http://127.0.0.1:${app.port}`;
  const master = { 'x-battuta-token': app.token, 'content-type': 'application/json' };
  const { code } = (await (await fetch(`${base}/api/open-code`, { method: 'POST', headers: master, body: '{}' })).json()) as { code: string };
  const { session } = (await (await fetch(`${base}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code }) })).json()) as { session: string };
  const h = { 'x-battuta-session': session, 'content-type': 'application/json' };
  return {
    app, engine,
    post: (path: string, body: unknown) => fetch(`${base}${path}`, { method: 'POST', headers: h, body: JSON.stringify(body) }),
    get: async <T>(path: string) => (await (await fetch(`${base}${path}`, { headers: h })).json()) as T,
  };
}

type View = { summary: { state: string; parentId: string | null; name: string }; items: ChatItem[] };

test('proposals waiting for an answer come back after a restart, with their cards, and launch as before', async () => {
  const { dir, cleanup } = await tempDir();
  const work = join(dir, 'work');
  await mkdir(work);
  const home = join(dir, 'home');
  // A session brought in from outside has no «Automatizar» tab: its skill proposal waits for a yes (a
  // session of Battuta's own sends it to its draft).
  const outside = await seedOutsideSession(home, work, '00000000-0000-4000-8000-0000000000f3');
  let one: Awaited<ReturnType<typeof open>> | null = await open(dir, home);
  let two: Awaited<ReturnType<typeof open>> | null = null;
  let other: Awaited<ReturnType<typeof open>> | null = null;
  try {
    const { id: coord } = (await (await one.post('/api/sessions', { cwd: work, text: 'coordina', permissionMode: 'default', name: 'Coordina' })).json()) as { id: string };
    await until(async () => (await one!.get<View>(`/api/sessions/${coord}`)).summary.state === 'idle', 'coordinator idle');
    const tools = one.engine.sessions.find((x) => x.received[0] === 'coordina')!.opts.tools!;
    await tools.find((t) => t.name === 'propose_session')!.run({ prompt: 'Escribe las pruebas del carrito', name: 'pruebas-carrito' });
    await one.post(`/api/sessions/${outside}/messages`, { text: 'hola', mode: 'now' });
    await until(() => one!.engine.sessions.some((x) => x.opts.sessionId === outside), 'the outside session');
    const outsideTools = one.engine.sessions.find((x) => x.opts.sessionId === outside)!.opts.tools!;
    await outsideTools.find((t) => t.name === 'propose_skill')!.run({ name: 'resumen', description: 'Resume un texto', instructions: '# Resume' });
    const [sp] = await one.get<{ id: string }[]>('/api/session-proposals');
    const [kp] = (await one.get<{ proposals: { id: string }[] }>('/api/library')).proposals;
    assert.ok(sp && kp);
    if (process.platform !== 'win32') assert.equal((await stat(join(home, 'proposals.json'))).mode & 0o777, 0o600);

    await one.app.close();
    one = null;
    two = await open(dir, home);
    assert.deepEqual((await two.get<{ id: string; sessionId: string }[]>('/api/session-proposals')).map((p) => [p.id, p.sessionId]), [[sp.id, coord]]);
    assert.deepEqual((await two.get<{ proposals: { id: string; sessionId: string }[] }>('/api/library')).proposals.map((p) => [p.id, p.sessionId]), [[kp.id, outside]]);
    // Te toca reads them alone, without the Library's view.
    assert.deepEqual((await two.get<{ proposals: { id: string }[] }>('/api/library/proposals')).proposals.map((p) => p.id), [kp.id]);

    // «Lanzar» after the restart: the same checks and the same session as before it.
    const r = await two.post(`/api/session-proposals/${sp.id}/accept`, { permissionMode: 'default' });
    assert.equal(r.status, 201);
    const { sessionId } = (await r.json()) as { sessionId: string };
    const made = (await two.get<View>(`/api/sessions/${sessionId}`)).summary;
    assert.deepEqual([made.parentId, made.name], [coord, 'pruebas-carrito']);
    assert.deepEqual(await two.get('/api/session-proposals'), []);
    assert.equal((await two.post(`/api/library/proposals/${kp.id}/accept`, {})).status < 300, true);

    // Another person's Battuta, with its own data folder, sees none of them.
    other = await open(dir, join(dir, 'home-otra'));
    assert.deepEqual(await other.get('/api/session-proposals'), []);
  } finally {
    await one?.app.close();
    await two?.app.close();
    await other?.app.close();
    await cleanup();
  }
});

test('the proposals of a session deleted meanwhile do not come back', async () => {
  const { dir, cleanup } = await tempDir();
  const work = join(dir, 'work');
  await mkdir(work);
  // Claude Code's registry of live processes is there: «Borrar» can tell nothing else runs it.
  await mkdir(join(dir, 'claude', 'sessions'), { recursive: true });
  const home = join(dir, 'home');
  let one: Awaited<ReturnType<typeof open>> | null = await open(dir, home);
  let two: Awaited<ReturnType<typeof open>> | null = null;
  try {
    const { id: coord } = (await (await one.post('/api/sessions', { cwd: work, text: 'coordina', permissionMode: 'default' })).json()) as { id: string };
    await until(async () => (await one!.get<View>(`/api/sessions/${coord}`)).summary.state === 'idle', 'coordinator idle');
    const tools = one.engine.sessions.find((x) => x.received[0] === 'coordina')!.opts.tools!;
    await tools.find((t) => t.name === 'propose_session')!.run({ prompt: 'Otra' });
    await tools.find((t) => t.name === 'propose_skill')!.run({ name: 'resumen', description: 'Resume', instructions: '# R' });
    assert.equal((await one.post(`/api/sessions/${coord}/close`, {})).status, 204);
    const del = await one.post(`/api/sessions/${coord}/remove`, {});
    assert.equal(del.status, 204, `deleted: ${await del.text()}`);
    await until(async () => (await one!.get<unknown[]>('/api/session-proposals')).length === 0, 'its proposals went');
    assert.deepEqual((await one.get<{ proposals: unknown[] }>('/api/library')).proposals, []);
    await one.app.close();
    one = null;
    two = await open(dir, home);
    assert.deepEqual(await two.get('/api/session-proposals'), []);
    assert.deepEqual((await two.get<{ proposals: unknown[] }>('/api/library')).proposals, []);
  } finally {
    await one?.app.close();
    await two?.app.close();
    await cleanup();
  }
});
