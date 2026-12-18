import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { createApp } from '../src/wiring.ts';
import { FakeEngine, type FakeScript } from '../src/engine/fake.ts';
import { tempDir } from './helpers.ts';
import { until } from './until.ts';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function start(script: FakeScript | null = null) {
  const { dir, cleanup } = await tempDir();
  const work = join(dir, 'work');
  await mkdir(work);
  const engine = new FakeEngine(script);
  const app = await createApp({ env: { BATTUTA_HOME: join(dir, 'home'), CLAUDE_CONFIG_DIR: join(dir, 'claude'), PATH: process.env.PATH }, port: 0, webRoot: dir, engine });
  const base = `http://127.0.0.1:${app.port}`;
  const master = { 'x-battuta-token': app.token, 'content-type': 'application/json' };
  const { code } = (await (await fetch(`${base}/api/open-code`, { method: 'POST', headers: master, body: '{}' })).json()) as { code: string };
  const { session } = (await (await fetch(`${base}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code }) })).json()) as { session: string };
  const h = { 'x-battuta-session': session, 'content-type': 'application/json' };
  type Work = { waitingFor: { kind: string; id: string }[]; heldUntil: number | null; draining: boolean };
  return {
    app, engine, folder: work,
    post: (path: string, body: unknown = {}, headers: Record<string, string> = h) => fetch(`${base}${path}`, { method: 'POST', headers, body: JSON.stringify(body) }),
    get: async <T>(path: string) => (await (await fetch(`${base}${path}`, { headers: h })).json()) as T,
    work: async () => (await (await fetch(`${base}/api/server/work`, { headers: master })).json()) as Work,
    hold: (seconds: number) => fetch(`${base}/api/server/hold`, { method: 'POST', headers: master, body: JSON.stringify({ seconds }) }),
    workAs: (headers: Record<string, string>) => fetch(`${base}/api/server/work`, { headers }),
    h,
    close: async () => { await app.close(); await cleanup(); },
  };
}

test('wait-free\'s endpoints: only with the master token; a hold only while free, and it keeps anything new from starting', async () => {
  const s = await start();
  try {
    // The page's session is not enough: this is the terminal's (and a deploy's).
    assert.equal((await s.workAs(s.h)).status, 401);
    assert.equal((await s.post('/api/server/hold', { seconds: 60 })).status, 401);
    assert.deepEqual(await s.work(), { waitingFor: [], heldUntil: null, draining: false, preparing: false });

    // A turn that works: not free, and the hold says why.
    const { id } = (await (await s.post('/api/sessions', { cwd: s.folder, text: 'hold on', permissionMode: 'default' })).json()) as { id: string };
    await until(async () => (await s.work()).waitingFor.some((w) => w.kind === 'working' && w.id === id), 'working');
    // Working counts from «starting»; its process is there once the folder was looked at again.
    await until(() => s.engine.sessions.length === 1, 'process started');
    const busy = await s.hold(600);
    assert.equal(busy.status, 409);
    assert.deepEqual(((await busy.json()) as { waitingFor: { id: string }[] }).waitingFor.map((w) => w.id), [id]);
    assert.equal((await s.work()).heldUntil, null);

    s.engine.sessions[0]!.release();
    await until(async () => (await s.work()).waitingFor.length === 0, 'free');
    const held = await s.hold(600);
    assert.equal(held.status, 200);
    const w = (await held.json()) as { heldUntil: number };
    assert.ok(w.heldUntil > Date.now() + 590_000);

    // Held: no new session, no message that starts a turn, no routine run.
    const refused = await s.post('/api/sessions', { cwd: s.folder, text: 'another', permissionMode: 'default' });
    assert.equal(refused.status, 503);
    assert.equal(((await refused.json()) as { error: string }).error, 'stopping');
    assert.equal((await s.post(`/api/sessions/${id}/messages`, { text: 'now please', mode: 'now' })).status, 503);
    const r = await s.app.routines.add({ name: 'Check', kind: 'script', command: [process.execPath, '-e', '1'], schedule: '0 * * * *', projectPath: s.folder, notify: 'problems', missed: 'skip' });
    assert.equal((await s.post(`/api/routines/${r.id}/run`)).status, 503);
    // «Al acabar» waits in the queue instead, and nothing reaches the process.
    const received = s.engine.sessions[0]!.received.length;
    assert.equal((await s.post(`/api/sessions/${id}/messages`, { text: 'when you can', mode: 'after' })).status, 202);
    await sleep(50);
    assert.equal(s.engine.sessions[0]!.received.length, received);
    const v = await s.get<{ summary: { queue: { text: string; held: boolean }[] } }>(`/api/sessions/${id}`);
    assert.deepEqual(v.summary.queue.map((q) => [q.text, q.held]), [['when you can', false]]);

    // Released (a deploy that failed): what waited goes, and new work is accepted again.
    const released = await s.hold(0);
    assert.equal(released.status, 200);
    assert.equal(((await released.json()) as { heldUntil: number | null }).heldUntil, null);
    await until(() => s.engine.sessions.some((x) => x.received.includes('when you can')), 'queued message sent');
    await until(async () => (await s.work()).waitingFor.length === 0, 'free again');
    assert.equal((await s.post(`/api/routines/${r.id}/run`)).status, 200);
    assert.equal((await s.post('/api/sessions', { cwd: s.folder, text: 'another', permissionMode: 'default' })).status, 201);
  } finally { await s.close(); }
});

test('a drain lets a waiting turn be answered and end, refuses new work, and returns when nothing is left', async () => {
  const s = await start();
  try {
    const { id } = (await (await s.post('/api/sessions', { cwd: s.folder, text: 'ask please', permissionMode: 'default' })).json()) as { id: string };
    await until(async () => (await s.get<{ summary: { asks: unknown[] } }>(`/api/sessions/${id}`)).summary.asks.length === 1, 'asking');
    let done: unknown = null;
    const drain = s.app.drain(30_000).then((left) => { done = left; });
    await sleep(50);
    assert.equal(done, null, 'still waiting for the answer');
    assert.equal((await s.work()).draining, true);
    assert.equal((await s.post('/api/sessions', { cwd: s.folder, text: 'another', permissionMode: 'default' })).status, 503);
    // A hold cannot be released into new work while draining.
    await s.hold(0);
    assert.equal((await s.post('/api/sessions', { cwd: s.folder, text: 'another', permissionMode: 'default' })).status, 503);

    const v = await s.get<{ summary: { asks: { id: string }[] } }>(`/api/sessions/${id}`);
    assert.equal((await s.post(`/api/sessions/${id}/asks/${v.summary.asks[0]!.id}`, { kind: 'permission', decision: 'allow' })).status, 200);
    await drain;
    assert.deepEqual(done, []);
  } finally { await s.close(); }
});

test('a drain that runs out of time returns what was still working; closing ends it at once', async () => {
  const s = await start();
  try {
    const { id } = (await (await s.post('/api/sessions', { cwd: s.folder, text: 'hold on', permissionMode: 'default' })).json()) as { id: string };
    await until(async () => (await s.work()).waitingFor.some((w) => w.id === id), 'working');
    const left = await s.app.drain(100);
    assert.deepEqual(left.map((w) => [w.kind, w.id]), [['working', id]]);
    const pending = s.app.drain(60_000);
    const t0 = Date.now();
    await s.app.close();
    assert.equal((await pending).length, 1);
    assert.ok(Date.now() - t0 < 20_000);
  } finally { await s.close().catch(() => {}); }
});

test('while draining: a message into a running turn goes, and a daughter\'s answer waits in her mother\'s queue', async () => {
  const s = await start();
  try {
    const { id: mother } = (await (await s.post('/api/sessions', { cwd: s.folder, text: 'hi', permissionMode: 'default' })).json()) as { id: string };
    type V = { summary: { state: string; queue: { text: string; held: boolean }[] } };
    await until(async () => (await s.get<V>(`/api/sessions/${mother}`)).summary.state === 'idle', 'mother idle');
    const { id: child } = (await (await s.post('/api/sessions', { cwd: s.folder, text: 'hold on', permissionMode: 'default', parentId: mother })).json()) as { id: string };
    await until(async () => (await s.work()).waitingFor.some((w) => w.id === child), 'daughter working');
    await until(() => s.engine.sessions.some((x) => x.received.includes('hold on')), 'daughter\'s process started');
    const drain = s.app.drain(30_000);
    const daughter = s.engine.sessions.find((x) => x.received.includes('hold on'))!;
    assert.equal((await s.post(`/api/sessions/${child}/messages`, { text: 'also this', mode: 'now' })).status, 202, 'into a running turn');
    await until(() => daughter.received.includes('also this'), 'written into the turn');
    assert.equal((await s.post(`/api/sessions/${mother}/messages`, { text: 'new turn', mode: 'now' })).status, 503);
    const before = s.engine.sessions[0]!.received.length;
    daughter.release();
    await until(async () => (await s.get<V>(`/api/sessions/${mother}`)).summary.queue.length === 1, 'answer queued');
    assert.equal((await s.get<V>(`/api/sessions/${mother}`)).summary.queue[0]!.held, false);
    assert.equal(s.engine.sessions[0]!.received.length, before, 'the mother did not start a turn');
    assert.deepEqual(await drain, []);
  } finally { await s.close(); }
});

test('a hold that runs out opens by itself: what waited «Al acabar» goes and new work is accepted', async () => {
  const s = await start();
  try {
    const { id } = (await (await s.post('/api/sessions', { cwd: s.folder, text: 'hi', permissionMode: 'default' })).json()) as { id: string };
    await until(async () => (await s.work()).waitingFor.length === 0 && s.engine.sessions.length === 1, 'idle');
    assert.equal((await s.hold(2)).status, 200);
    assert.equal((await s.post('/api/sessions', { cwd: s.folder, text: 'another', permissionMode: 'default' })).status, 503);
    assert.equal((await s.post(`/api/sessions/${id}/messages`, { text: 'later', mode: 'after' })).status, 202);
    // The page knows (Ajustes › Servidor and the bar at the top).
    const server = await s.get<{ heldUntil: number | null; draining: boolean }>('/api/server');
    assert.ok(server.heldUntil !== null && server.heldUntil > Date.now() && !server.draining);
    assert.ok(((await s.get<{ gate: { heldUntil: number | null } }>('/api/state')).gate.heldUntil ?? 0) > Date.now());
    await until(() => s.engine.sessions[0]!.received.includes('later'), 'sent when the hold ran out');
    assert.equal((await s.work()).heldUntil, null);
    assert.equal((await s.post('/api/sessions', { cwd: s.folder, text: 'another', permissionMode: 'default' })).status, 201);
  } finally { await s.close(); }
});

test('a message just written to an idle session counts as working before its turn shows: no hold', async () => {
  // The turn shows only after a while («Arrancando»): the state still reads idle meanwhile.
  const s = await start({ turns: { 'slow start': [{ delayMs: 600 }, { text: 'done' }] } });
  try {
    const { id } = (await (await s.post('/api/sessions', { cwd: s.folder, text: 'hi', permissionMode: 'default' })).json()) as { id: string };
    await until(async () => (await s.get<{ summary: { state: string } }>(`/api/sessions/${id}`)).summary.state === 'idle' && (await s.work()).waitingFor.length === 0, 'idle with a process');
    assert.equal((await s.post(`/api/sessions/${id}/messages`, { text: 'slow start', mode: 'now' })).status, 202);
    assert.equal((await s.get<{ summary: { state: string } }>(`/api/sessions/${id}`)).summary.state, 'idle', 'not shown yet');
    const r = await s.hold(600);
    assert.equal(r.status, 409);
    assert.deepEqual(((await r.json()) as { waitingFor: { kind: string; id: string }[] }).waitingFor.map((w) => [w.kind, w.id]), [['working', id]]);
    await until(async () => (await s.work()).waitingFor.length === 0, 'turn ended');
    assert.equal((await s.hold(600)).status, 200);
  } finally { await s.close(); }
});

test('held: a daughter\'s answer to a mother that was closed meanwhile is not sent and starts nothing', async () => {
  const s = await start();
  try {
    type V = { summary: { state: string; status: string; queue: { text: string }[] } };
    const { id: mother } = (await (await s.post('/api/sessions', { cwd: s.folder, text: 'hi', permissionMode: 'default' })).json()) as { id: string };
    await until(async () => (await s.get<V>(`/api/sessions/${mother}`)).summary.state === 'idle', 'mother idle');
    const { id: child } = (await (await s.post('/api/sessions', { cwd: s.folder, text: 'hold on', permissionMode: 'default', parentId: mother })).json()) as { id: string };
    await until(async () => (await s.work()).waitingFor.some((w) => w.id === child), 'daughter working');
    await until(() => s.engine.sessions.some((x) => x.received.includes('hold on')), 'daughter\'s process started');
    assert.equal((await s.post(`/api/sessions/${mother}/close`)).status, 204);
    const drain = s.app.drain(30_000);
    const motherProcesses = s.engine.sessions.filter((x) => x.received.includes('hi')).length;
    s.engine.sessions.find((x) => x.received.includes('hold on'))!.release();
    assert.deepEqual(await drain, []);
    // Answers only go to open mothers (spec 6): nothing reopens or starts.
    const v = await s.get<V>(`/api/sessions/${mother}`);
    assert.equal(v.summary.status, 'closed');
    assert.equal(s.engine.sessions.filter((x) => x.received.includes('hi')).length, motherProcesses);
  } finally { await s.close(); }
});
