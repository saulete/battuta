import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { request as httpRequest } from 'node:http';
import { createApp } from '../src/wiring.ts';
import { closeRun } from '../src/core/restart-prep.ts';
import { FakeEngine } from '../src/engine/fake.ts';
import type { RestartPrepView } from '../src/shared/api.ts';
import { tempDir } from './helpers.ts';
import { until } from './until.ts';

/**
 * «Cerrar Battuta»: the prepared restart without the start at the end. Only from this machine
 * (the rule of «Mostrar en el Finder»): never in a container, with a public address, through a
 * tunnel nor with an extension. After a close the sessions wait for the person: «Retomar».
 */


const extensionModule = `
export async function createExtension(ctx) {
  const me = { id: 'p1', name: 'Ana' };
  return {
    tenancy: {
      identity: { current: () => me },
      data: { forPrincipal: () => ctx.env.EXT_HOME },
      launcher: { launch: async () => ({ code: 0 }) },
      audit: { record: async () => {} },
    },
    auth: { people: async () => ({ id: 'p1', name: 'Ana' }), onePersonSignIn: true },
  };
}
`;

interface Opts { container?: boolean; extension?: boolean; env?: Record<string, string>; before?: (home: string, work: string) => Promise<void>; dir?: string; engine?: FakeEngine; keep?: boolean }

async function start(o: Opts = {}) {
  const made = o.dir ? { dir: o.dir, cleanup: async () => {} } : await tempDir();
  const { dir } = made;
  let restarted = 0;
  let shutdowns = 0;
  // The language fixed: its texts are compared in Spanish, whatever the machine's LANG.
  const env: Record<string, string | undefined> = { HOME: join(dir, 'user'), BATTUTA_HOME: join(dir, 'home'), CLAUDE_CONFIG_DIR: join(dir, 'claude'), PATH: process.env.PATH, LANG: 'es_ES.UTF-8', ...(o.container ? { BATTUTA_CONTAINER: '1' } : {}) };
  if (o.extension) {
    const file = join(dir, 'extension.mjs');
    await writeFile(file, extensionModule);
    Object.assign(env, { BATTUTA_EXTENSION: file, EXT_HOME: join(dir, 'people', 'p1') });
  }
  Object.assign(env, o.env ?? {});
  const work = join(dir, 'work');
  await mkdir(work, { recursive: true });
  await mkdir(join(dir, 'home'), { recursive: true });
  await o.before?.(join(dir, 'home'), work);
  const app = await createApp({ env, port: 0, webRoot: dir, engine: o.engine ?? new FakeEngine(), onRestart: () => { restarted++; }, onShutdown: () => { shutdowns++; } });
  const base = `http://127.0.0.1:${app.port}`;
  const { code } = (await (await fetch(`${base}/api/open-code`, { method: 'POST', headers: { 'x-battuta-token': app.token, 'content-type': 'application/json' }, body: '{}' })).json()) as { code: string };
  const { session } = (await (await fetch(`${base}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code }) })).json()) as { session: string };
  const h = { 'x-battuta-session': session, 'content-type': 'application/json' };
  const master = { 'x-battuta-token': app.token, 'content-type': 'application/json' };
  return {
    dir, work, app, home: join(dir, 'home'),
    post: (path: string, body: unknown = {}, headers: Record<string, string> = h) => fetch(`${base}${path}`, { method: 'POST', headers, body: JSON.stringify(body) }),
    master: (path: string) => fetch(`${base}${path}`, { method: 'POST', headers: master, body: '{}' }),
    get: (path: string) => fetch(`${base}${path}`, { headers: h }),
    running: async (id: string) => ((await (await fetch(`${base}/api/sessions/${id}`, { headers: h })).json()) as { summary: { state: string } }).summary.state === 'running',
    state: async () => (await (await fetch(`${base}/api/state`, { headers: h })).json()) as CloseState,
    view: async () => (await (await fetch(`${base}/api/restart`, { headers: h })).json()) as RestartPrepView,
    /** The same request as from the page, but through a tunnel: an allowed origin, not this machine. */
    viaTunnel: (method: string, path: string, body?: string) => new Promise<{ status: number; body: string }>((resolve, reject) => {
      const r = httpRequest(`${base}${path}`, { method, headers: { ...h, host: 'tunnel.example', origin: 'https://tunnel.example' } }, (res) => {
        let b = '';
        res.on('data', (c) => { b += c; });
        res.on('end', () => resolve({ status: res.statusCode ?? 0, body: b }));
      });
      r.on('error', reject);
      r.end(body);
    }),
    restarted: () => restarted,
    shutdowns: () => shutdowns,
    close: async () => { await app.close(); if (!o.keep) await made.cleanup(); },
  };
}

type CloseState = { capabilities: { close?: boolean }; closeResume: { at: number; sessions: { id: string; name: string }[] } | null };
/** The text a session resumed after a close gets: it says a close, not a restart. */
const RESUMED = /Battuta se cerró/;
const noticed = (engine: FakeEngine, id: string) => engine.sessions.some((f) => f.opts.sessionId === id && f.received.some((x) => /Battuta va a cerrarse/.test(x)));
const resumedIn = (engine: FakeEngine, id: string) => engine.sessions.some((f) => f.opts.sessionId === id && f.received.some((x) => RESUMED.test(x)));

async function withClose(at: number, before?: (home: string, work: string) => Promise<void>) {
  const id = '00000000-0000-4000-8000-0000000000ab';
  const engine = new FakeEngine();
  const s = await start({
    engine,
    before: async (home, work) => {
      const now = Date.now();
      await writeFile(join(home, 'sessions.json'), JSON.stringify({
        version: 1, queues: {}, restartDone: { id: 'c1', at, kind: 'close' },
        sessions: [{ id, projectPath: work, cwd: work, name: 'Informe', nameSource: 'user', permissionMode: 'default', status: 'open', origin: 'battuta', totalCostUsd: 0, createdAt: now, updatedAt: now, interruptedByRestart: true, stoppedForRestart: true, stoppedBy: 'close', resumeAfterRestart: { id: 'c1' } }],
      }));
      await before?.(home, work);
    },
  });
  return { s, id, engine };
}

test('closing with three sessions working: they stop, Battuta stops, and on reopening they wait for «Retomar», then go on with nothing lost', async () => {
  const engine1 = new FakeEngine();
  const s = await start({ keep: true, engine: engine1 });
  const ids: string[] = [];
  try {
    assert.equal((await s.state()).capabilities.close, true, 'this machine: it can close');
    for (const name of ['Uno', 'Dos', 'Tres']) {
      const created = (await (await s.post('/api/sessions', { cwd: s.work, text: 'hold on', permissionMode: 'default', name })).json()) as { id: string };
      ids.push(created.id);
    }
    for (const id of ids) await until(() => s.running(id));
    assert.equal((await s.post('/api/restart/prepare', { kind: 'close' })).status, 202);
    // Told it is a close, not a restart: whoever reads it understands what happened.
    await until(() => ids.every((id) => noticed(engine1, id)));
    // An update asked meanwhile is refused: it would stop halfway or start Battuta again behind the close.
    const apply = await s.post('/api/self-update/apply', { sha: 'a'.repeat(40) });
    assert.equal(apply.status, 409);
    assert.match(await apply.text(), /closing/);
    assert.equal((await s.post('/api/self-update/relaunch', { force: true })).status, 409);
    const v = await s.view();
    assert.deepEqual([v.kind, v.phase, v.rows.length], ['close', 'waiting', 3]);
    assert.equal(s.shutdowns(), 0, 'it waits for them first');
    assert.equal((await s.post('/api/restart/now')).status, 202);
    await until(() => s.shutdowns() === 1);
    assert.equal(s.restarted(), 0, 'a close is not a restart');
    await s.app.close();
    const saved = JSON.parse(await readFile(join(s.home, 'sessions.json'), 'utf8')) as { restartDone?: { id: string; kind?: string }; sessions: { id: string; resumeAfterRestart?: { id: string } }[] };
    assert.equal(saved.restartDone?.kind, 'close');
    for (const id of ids) assert.equal(saved.sessions.find((r) => r.id === id)?.resumeAfterRestart?.id, saved.restartDone?.id);
  } finally { await s.close().catch(() => {}); }
  // Opened again (at login, or from the icon): nothing goes by itself.
  const engine = new FakeEngine();
  const t = await start({ dir: s.dir, engine });
  try {
    assert.deepEqual((await t.state()).closeResume?.sessions.map((x) => x.name).sort(), ['Dos', 'Tres', 'Uno']);
    const card = ((await (await t.get(`/api/sessions/${ids[0]}`)).json()) as { summary: { cutBy?: string } }).summary.cutBy;
    assert.equal(card, 'closed', 'the card says «Detenida por un cierre»');
    await new Promise((r) => setTimeout(r, 300));
    assert.ok(!ids.some((id) => resumedIn(engine, id)), 'not resumed before the person says so');
    assert.equal((await t.post('/api/restart/after-close', { resume: true })).status, 204);
    await until(() => ids.every((id) => resumedIn(engine, id)));
    assert.equal((await t.state()).closeResume, null);
    assert.equal((await t.post('/api/restart/after-close', { resume: true })).status, 409, 'only once');
  } finally { await t.close(); }
});

test('after a close, «Dejarlas» resumes nothing and the session keeps its «Seguir» card', async () => {
  const { s, id, engine } = await withClose(Date.now() - 60_000);
  try {
    assert.deepEqual((await s.state()).closeResume?.sessions, [{ id, name: 'Informe' }]);
    assert.equal((await s.post('/api/restart/after-close', { resume: false })).status, 204);
    assert.equal((await s.state()).closeResume, null);
    await new Promise((r) => setTimeout(r, 200));
    assert.ok(!resumedIn(engine, id), 'nothing was resumed');
    const saved = JSON.parse(await readFile(join(s.home, 'sessions.json'), 'utf8')) as { restartDone?: unknown; sessions: { id: string; stoppedForRestart?: boolean; resumeAfterRestart?: unknown }[] };
    assert.equal(saved.restartDone, undefined);
    const row = saved.sessions.find((r) => r.id === id)!;
    assert.equal(row.stoppedForRestart, true, 'the card stays');
    assert.equal(row.resumeAfterRestart, undefined);
  } finally { await s.close(); }
});

test('closed on Friday, opened on Monday (more than 12 h): nothing is offered nor resumed; the card stays', async () => {
  const { s, id, engine } = await withClose(Date.now() - 70 * 3_600_000);
  try {
    assert.equal((await s.state()).closeResume, null);
    assert.equal((await s.post('/api/restart/after-close', { resume: true })).status, 409);
    await new Promise((r) => setTimeout(r, 200));
    assert.ok(!resumedIn(engine, id));
    const saved = JSON.parse(await readFile(join(s.home, 'sessions.json'), 'utf8')) as { restartDone?: unknown; sessions: { id: string; stoppedForRestart?: boolean }[] };
    assert.equal(saved.restartDone, undefined);
    assert.equal(saved.sessions.find((r) => r.id === id)?.stoppedForRestart, true);
  } finally { await s.close(); }
});

test('through a tunnel (an allowed origin) closing is not offered and both routes refuse; from this machine it works', async () => {
  const s = await start({ before: async (home) => { await writeFile(join(home, 'settings.json'), JSON.stringify({ version: 1, allowedOrigins: ['https://tunnel.example'] })); } });
  try {
    assert.equal(JSON.parse((await s.viaTunnel('GET', '/api/state')).body).capabilities.close, false);
    const prep = await s.viaTunnel('POST', '/api/restart/prepare', JSON.stringify({ kind: 'close' }));
    assert.equal(prep.status, 403);
    assert.match(prep.body, /not-local/);
    const shut = await s.viaTunnel('POST', '/api/shutdown', '{}');
    assert.equal(shut.status, 403);
    assert.match(shut.body, /not-local/);
    assert.equal(s.shutdowns(), 0);
    assert.equal((await s.view()).phase, 'idle');
    // `battuta stop` in the terminal (the master token) stops at once, as before.
    assert.equal((await s.master('/api/shutdown')).status, 202);
    await until(() => s.shutdowns() === 1);
    // From this machine, signed in: the page's close goes (nothing working: at once).
    assert.equal((await s.post('/api/restart/prepare', { kind: 'close' })).status, 202);
    await until(() => s.shutdowns() === 2);
  } finally { await s.close(); }
});

test('in a container closing is not offered: the page’s close and a signed-in /api/shutdown are refused; the master token still stops', async () => {
  const s = await start({ container: true });
  try {
    assert.equal((await s.state()).capabilities.close, false);
    assert.equal((await s.post('/api/restart/prepare', { kind: 'close' })).status, 403);
    assert.equal((await s.post('/api/shutdown')).status, 403);
    assert.equal(s.shutdowns(), 0);
    assert.equal((await s.master('/api/shutdown')).status, 202);
    await until(() => s.shutdowns() === 1);
  } finally { await s.close(); }
});

test('with a public address or an extension of several people, closing is not offered either', async () => {
  const pub = await start({ env: { BATTUTA_PUBLIC_URL: 'https://battuta.example' } });
  try {
    assert.equal((await pub.state()).capabilities.close, false);
    assert.equal((await pub.post('/api/restart/prepare', { kind: 'close' })).status, 403);
    assert.equal((await pub.post('/api/shutdown')).status, 403);
    assert.equal(pub.shutdowns(), 0);
  } finally { await pub.close(); }
  const ext = await start({ extension: true });
  try {
    assert.equal((await ext.state()).capabilities.close, false);
    assert.equal((await ext.post('/api/restart/prepare', { kind: 'close' })).status, 403);
    assert.equal((await ext.post('/api/shutdown')).status, 403);
    assert.equal(ext.shutdowns(), 0);
  } finally { await ext.close(); }
});

test('one at a time: a close while another is being prepared is busy, and «Retomar» waits for no restart being prepared', async () => {
  const { s, id, engine } = await withClose(Date.now() - 60_000);
  try {
    const created = (await (await s.post('/api/sessions', { cwd: s.work, text: 'hold on', permissionMode: 'default', name: 'Otra' })).json()) as { id: string };
    await until(() => s.running(created.id));
    assert.equal((await s.post('/api/restart/prepare', { kind: 'close' })).status, 202);
    assert.equal((await s.post('/api/restart/prepare', { kind: 'close' })).status, 409);
    assert.equal((await s.post('/api/restart/after-close', { resume: true })).status, 409, 'not while preparing');
    assert.ok(!resumedIn(engine, id));
    assert.equal((await s.post('/api/restart/cancel')).status, 200);
    assert.equal((await s.post('/api/restart/after-close', { resume: true })).status, 204);
    await until(() => resumedIn(engine, id));
  } finally { await s.close(); }
});

test('the «Retomar» bar keeps itself right: a session followed by hand («Seguir») leaves it', async () => {
  const other = '00000000-0000-4000-8000-0000000000ad';
  const { s, id } = await withClose(Date.now() - 60_000, async (home, work) => {
    const file = join(home, 'sessions.json');
    const f = JSON.parse(await readFile(file, 'utf8')) as { sessions: Record<string, unknown>[] };
    f.sessions.push({ ...f.sessions[0], id: other, name: 'Otra' });
    await writeFile(file, JSON.stringify(f));
  });
  try {
    assert.deepEqual((await s.state()).closeResume?.sessions.map((x) => x.name).sort(), ['Informe', 'Otra']);
    assert.equal((await s.post(`/api/sessions/${other}/interrupted`, { send: false })).status < 300, true);
    await until(async () => (await s.state()).closeResume?.sessions.length === 1);
    assert.deepEqual((await s.state()).closeResume?.sessions, [{ id, name: 'Informe' }]);
  } finally { await s.close(); }
});

test('whoami gives no page proof for a session that is not valid: another signature, a changed time, an old one', async () => {
  const s = await start();
  try {
    const base = `http://127.0.0.1:${s.app.port}`;
    const nonce = 'n'.repeat(24);
    const page = async (q: string) => ((await (await fetch(`${base}/api/whoami?nonce=${nonce}&${q}`)).json()) as { page?: string }).page;
    assert.equal(await page('sid=abc&issued=1'), undefined, 'issued long ago: expired');
    assert.equal(await page(`sid=abc&issued=${Date.now() + 3_600_000}`), undefined, 'from the future');
    assert.equal(await page('sid=abc&issued=x'), undefined);
  } finally { await s.close(); }
});

test('whoami proves to the page it is the same Battuta: a proof keyed by the page’s session, which a stranger cannot make', async () => {
  const s = await start();
  try {
    const { pageProof } = await import('../src/server/auth.ts');
    const base = `http://127.0.0.1:${s.app.port}`;
    const { code } = (await (await fetch(`${base}/api/open-code`, { method: 'POST', headers: { 'x-battuta-token': s.app.token, 'content-type': 'application/json' }, body: '{}' })).json()) as { code: string };
    const { session } = (await (await fetch(`${base}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code }) })).json()) as { session: string };
    const [sid, issued, sig] = session.split('.') as [string, string, string];
    const nonce = 'n'.repeat(24);
    const r = (await (await fetch(`${base}/api/whoami?nonce=${nonce}&sid=${sid}&issued=${issued}`)).json()) as { page?: string };
    assert.equal(r.page, pageProof(sig, nonce));
    assert.notEqual(r.page, pageProof('another', nonce));
    // Without the session's parts: as before, no page proof.
    assert.equal(((await (await fetch(`${base}/api/whoami?nonce=${nonce}`)).json()) as { page?: string }).page, undefined);
  } finally { await s.close(); }
});

test('no close in the middle of an update (applying, or waiting to apply) nor in a container; otherwise the orderly stop, a moment later', async () => {
  let stopped = 0;
  const shutdown = () => { stopped++; };
  assert.equal(closeRun({ container: false, updatePhase: 'applying', shutdown }), null);
  assert.equal(closeRun({ container: false, updatePhase: 'waiting', shutdown }), null);
  assert.equal(closeRun({ container: true, updatePhase: 'idle', shutdown }), null);
  const run = closeRun({ container: false, updatePhase: 'idle', shutdown, delayMs: 10 });
  assert.ok(run);
  run();
  assert.equal(stopped, 0, 'not at once: the answer and the last event reach the page first');
  await until(() => stopped === 1);
});
