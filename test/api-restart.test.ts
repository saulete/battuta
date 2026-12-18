import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createApp } from '../src/wiring.ts';
import { FakeEngine } from '../src/engine/fake.ts';
import type { RestartPrepView } from '../src/shared/api.ts';
import { tempDir } from './helpers.ts';
import { until } from './until.ts';

/**
 * The prepared restart over HTTP: only signed in, one at a time, and «No esperar» only on a
 * line of the person's own sessions, whatever the page shows.
 */


/** One person's Battuta behind an extension whose sign-in says the request comes from `who`. */
const moduleFor = (who: string) => `
export async function createExtension(ctx) {
  const me = { id: 'p1', name: 'Ana' };
  return {
    tenancy: {
      identity: { current: () => me },
      data: { forPrincipal: () => ctx.env.EXT_HOME },
      launcher: { launch: async () => ({ code: 0 }) },
      audit: { record: async () => {} },
    },
    // Its own person administers this server (contract 7): a restart stops it for everyone.
    auth: { people: async () => ({ id: '${who}' === 'switch' ? (globalThis.battutaWho ?? 'p1') : '${who}', name: 'Quien entra' }), onePersonSignIn: true, administers: async (p) => p.id === 'p1' },
  };
}
`;

async function start(o: { container?: boolean; who?: string; env?: Record<string, string>; before?: (home: string, work: string) => Promise<void> } = {}) {
  const { dir, cleanup } = await tempDir();
  let restarted = 0;
  const env: Record<string, string | undefined> = { HOME: join(dir, 'user'), BATTUTA_HOME: join(dir, 'home'), CLAUDE_CONFIG_DIR: join(dir, 'claude'), PATH: process.env.PATH, ...(o.container ? { BATTUTA_CONTAINER: '1' } : {}) };
  if (o.who) {
    const file = join(dir, 'extension.mjs');
    await writeFile(file, moduleFor(o.who));
    Object.assign(env, { BATTUTA_EXTENSION: file, EXT_HOME: join(dir, 'people', 'p1') });
  }
  Object.assign(env, o.env ?? {});
  const work = join(dir, 'work');
  await mkdir(work, { recursive: true });
  await mkdir(join(dir, 'home'), { recursive: true });
  await o.before?.(join(dir, 'home'), work);
  const app = await createApp({ env, port: 0, webRoot: dir, engine: new FakeEngine(), onRestart: () => { restarted++; } });
  const base = `http://127.0.0.1:${app.port}`;
  const { code } = (await (await fetch(`${base}/api/open-code`, { method: 'POST', headers: { 'x-battuta-token': app.token, 'content-type': 'application/json' }, body: '{}' })).json()) as { code: string };
  const { session } = (await (await fetch(`${base}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code }) })).json()) as { session: string };
  const h = { 'x-battuta-session': session, 'content-type': 'application/json' };
  return {
    work, app, home: join(dir, 'home'),
    post: (path: string, body: unknown = {}, headers: Record<string, string> = h) => fetch(`${base}${path}`, { method: 'POST', headers, body: JSON.stringify(body) }),
    running: async (id: string) => ((await (await fetch(`${base}/api/sessions/${id}`, { headers: h })).json()) as { summary: { state: string } }).summary.state === 'running',
    state: () => fetch(`${base}/api/state`, { headers: h }),
    view: async () => (await (await fetch(`${base}/api/restart`, { headers: h })).json()) as RestartPrepView,
    get: async <T>(path: string) => (await (await fetch(`${base}${path}`, { headers: h })).json()) as T,
    restarted: () => restarted,
    close: async () => { await app.close(); await cleanup(); },
  };
}

test('a server: preparing needs a session, is one at a time, tells the session working and lets go only what is listed', async () => {
  const s = await start({ container: true });
  try {
    assert.equal((await s.post('/api/restart/prepare', { kind: 'server-restart' }, { 'content-type': 'application/json' })).status, 401);
    assert.equal((await s.post('/api/restart/prepare', { kind: 'relaunch' })).status, 404, 'a relaunch is the desktop’s');
    const created = (await (await s.post('/api/sessions', { cwd: s.work, text: 'hold on', permissionMode: 'default', name: 'Larga' })).json()) as { id: string };
    await until(() => s.running(created.id));
    assert.equal((await s.post('/api/restart/prepare', { kind: 'server-restart' })).status, 202);
    assert.equal((await s.post('/api/restart/prepare', { kind: 'server-restart' })).status, 409);
    const v = await s.view();
    assert.equal(v.phase, 'waiting');
    // A tab that reloads finds it in the state.
    const state = (await (await s.state()).json()) as { restartPrep: RestartPrepView | null; gate: { preparing: boolean } };
    assert.equal(state.restartPrep?.phase, 'waiting');
    assert.equal(state.gate.preparing, true);
    assert.deepEqual(v.rows.map((r) => [r.id, r.state]), [[created.id, 'working']]);
    assert.equal((await s.post('/api/restart/skip', { id: 'otra' })).status, 404);
    assert.equal(s.restarted(), 0);
    assert.equal((await s.post('/api/restart/skip', { id: created.id })).status, 200);
    await until(() => s.restarted() === 1);
  } finally { await s.close(); }
});

test('«Cancelar» opens again; with nothing working, preparing restarts at once', async () => {
  const s = await start({ container: true });
  try {
    const created = (await (await s.post('/api/sessions', { cwd: s.work, text: 'hold on', permissionMode: 'default' })).json()) as { id: string };
    await until(() => s.running(created.id));
    assert.equal((await s.post('/api/restart/prepare', { kind: 'server-restart' })).status, 202);
    assert.equal((await s.view()).phase, 'waiting');
    assert.equal((await s.post('/api/restart/cancel')).status, 200);
    assert.equal((await s.view()).phase, 'idle');
    assert.equal((await s.post('/api/restart/cancel')).status, 409);
    assert.equal(s.restarted(), 0);
  } finally { await s.close(); }
  const t = await start({ container: true });
  try {
    assert.equal((await t.post('/api/restart/prepare', { kind: 'server-restart' })).status, 202);
    await until(() => t.restarted() === 1);
  } finally { await t.close(); }
});

test('with a multi-user extension, only its own person acts on the restart: another gets 404 on every action, also on a listed line', async () => {
  const s = await start({ container: true, who: 'switch' });
  const g = globalThis as { battutaWho?: string };
  try {
    g.battutaWho = 'p1';
    const created = (await (await s.post('/api/sessions', { cwd: s.work, text: 'hold on', permissionMode: 'default' })).json()) as { id: string };
    await until(() => s.running(created.id));
    g.battutaWho = 'p2';
    assert.equal((await s.post('/api/restart/prepare', { kind: 'server-restart' })).status, 404);
    g.battutaWho = 'p1';
    assert.equal((await s.post('/api/restart/prepare', { kind: 'server-restart' })).status, 202);
    assert.equal((await s.view()).rows.length, 1);
    g.battutaWho = 'p2';
    assert.equal((await s.post('/api/restart/skip', { id: created.id })).status, 404, 'a line of the list, from another person');
    for (const path of ['/api/restart/now', '/api/restart/cancel', '/api/restart/wait-more']) assert.equal((await s.post(path)).status, 404, path);
    assert.equal(s.restarted(), 0);
    g.battutaWho = 'p1';
    assert.equal((await s.view()).phase, 'waiting', 'nothing of it was touched');
    assert.equal((await s.post('/api/restart/skip', { id: created.id })).status, 200);
    await until(() => s.restarted() === 1);
  } finally { delete g.battutaWho; await s.close(); }
});

test('with the proposals written to disk, a restart loses none, and GET /api/restart names none', async () => {
  const s = await start({ container: true, who: 'switch' });
  const g = globalThis as { battutaWho?: string };
  try {
    g.battutaWho = 'p1';
    await s.post('/api/sessions', { cwd: s.work, text: 'proposesession', permissionMode: 'default', name: 'Coordina' });
    await until(async () => (await s.get<unknown[]>('/api/session-proposals')).length === 1, 'the proposal');
    // (While proposals.json cannot be written they are named again, to their own person only: proposal-accept.)
    assert.deepEqual((await s.view()).proposals, []);
  } finally { delete g.battutaWho; await s.close(); }
});

test('an update that is not waiting cannot be prepared', async () => {
  const s = await start();
  try {
    assert.equal((await s.post('/api/restart/prepare', { kind: 'update' })).status, 404);
  } finally { await s.close(); }
});

test('a deploy (drain): the session working is told, the restart is written at the end of the wait, and marked to resume', async () => {
  const s = await start({ container: true });
  try {
    const created = (await (await s.post('/api/sessions', { cwd: s.work, text: 'hold on', permissionMode: 'default' })).json()) as { id: string };
    await until(() => s.running(created.id));
    const left = await s.app.drain(300);
    assert.deepEqual(left.map((w) => w.id), [created.id], 'still working when the wait ran out: it is cut');
    await s.app.close();
    const saved = JSON.parse(await readFile(join(s.home, 'sessions.json'), 'utf8')) as { restartDone?: { id: string }; sessions: { id: string; resumeAfterRestart?: { id: string } }[] };
    assert.ok(saved.restartDone);
    assert.equal(saved.sessions.find((r) => r.id === created.id)?.resumeAfterRestart?.id, saved.restartDone.id);
  } finally { await s.close().catch(() => {}); }
});

test('a deploy with BATTUTA_RESUME_AFTER_DEPLOY=0 drains as before: no notice, no mark', async () => {
  const s = await start({ container: true, env: { BATTUTA_RESUME_AFTER_DEPLOY: '0' } });
  try {
    const created = (await (await s.post('/api/sessions', { cwd: s.work, text: 'hold on', permissionMode: 'default' })).json()) as { id: string };
    await until(() => s.running(created.id));
    await s.app.drain(200);
    await s.app.close();
    const saved = JSON.parse(await readFile(join(s.home, 'sessions.json'), 'utf8')) as { restartDone?: unknown; sessions: { resumeAfterRestart?: unknown }[] };
    assert.equal(saved.restartDone, undefined);
    assert.ok(saved.sessions.every((r) => r.resumeAfterRestart === undefined));
  } finally { await s.close().catch(() => {}); }
});

test('after a prepared restart the person is told once what was resumed, with their sessions', async () => {
  const id = '00000000-0000-4000-8000-0000000000aa';
  const s = await start({
    before: async (home, work) => {
      const now = Date.now();
      await writeFile(join(home, 'sessions.json'), JSON.stringify({
        version: 1, queues: {}, restartDone: { id: 'r1', at: now - 60_000 },
        sessions: [{ id, projectPath: work, cwd: work, name: 'Informe', nameSource: 'user', permissionMode: 'default', status: 'open', origin: 'battuta', totalCostUsd: 0, createdAt: now, updatedAt: now, interruptedByRestart: true, stoppedForRestart: true, resumeAfterRestart: { id: 'r1' } }],
      }));
    },
  });
  try {
    type State = { restartResumed: { sessions: { id: string; name: string }[] } | null };
    const state = async () => (await (await s.state()).json()) as State;
    await until(async () => (await state()).restartResumed !== null);
    assert.deepEqual((await state()).restartResumed?.sessions, [{ id, name: 'Informe' }]);
    assert.equal((await s.post('/api/restart/resumed/seen')).status, 204);
    assert.equal((await state()).restartResumed, null);
  } finally { await s.close(); }
});

test('a deploy’s wait cannot be cancelled, cut or shortened from the page; closing Battuta ends it', async () => {
  const s = await start({ container: true });
  try {
    const created = (await (await s.post('/api/sessions', { cwd: s.work, text: 'hold on', permissionMode: 'default' })).json()) as { id: string };
    await until(() => s.running(created.id));
    const draining = s.app.drain(60_000);
    await until(async () => (await s.view()).kind === 'drain');
    for (const [path, body] of [['/api/restart/cancel', {}], ['/api/restart/now', {}], ['/api/restart/wait-more', {}], ['/api/restart/skip', { id: created.id }]] as const) {
      assert.equal((await s.post(path, body)).status, 409, path);
    }
    const t0 = Date.now();
    await s.app.close();
    await draining;
    assert.ok(Date.now() - t0 < 20_000, 'it does not wait out the deploy');
  } finally { await s.close().catch(() => {}); }
});

test('a deploy while a restart is being prepared takes it over: it goes ahead and is written', async () => {
  const s = await start({ container: true });
  try {
    const created = (await (await s.post('/api/sessions', { cwd: s.work, text: 'hold on', permissionMode: 'default' })).json()) as { id: string };
    await until(() => s.running(created.id));
    assert.equal((await s.post('/api/restart/prepare', { kind: 'server-restart' })).status, 202);
    await s.app.drain(200);
    assert.equal(s.restarted(), 0, 'the deploy’s run, not the server restart');
    await s.app.close();
    const saved = JSON.parse(await readFile(join(s.home, 'sessions.json'), 'utf8')) as { restartDone?: { id: string }; sessions: { id: string; resumeAfterRestart?: { id: string } }[] };
    assert.ok(saved.restartDone);
    assert.equal(saved.sessions.find((r) => r.id === created.id)?.resumeAfterRestart?.id, saved.restartDone.id);
  } finally { await s.close().catch(() => {}); }
});
