import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createApp } from '../src/wiring.ts';
import { FakeEngine } from '../src/engine/fake.ts';
import { tempDir } from './helpers.ts';
import { until } from './until.ts';
import type { SessionSummary } from '../src/shared/api.ts';
import type { InactiveArchiveResult, InactivePlanView, InactiveUndoResult } from '../src/shared/session-archive.ts';

/** The batch of inactive sessions through the page's routes, with the fake engine (issue 282). */
async function world(prep?: (home: string, work: string) => Promise<void>) {
  const { dir, cleanup } = await tempDir();
  const home = join(dir, 'home'); const work = join(dir, 'work');
  await mkdir(home, { recursive: true }); await mkdir(work);
  await prep?.(home, work);
  const app = await createApp({ env: { BATTUTA_HOME: home, CLAUDE_CONFIG_DIR: join(dir, 'claude'), PATH: process.env.PATH }, port: 0, webRoot: dir, engine: new FakeEngine({ turns: {
    quieta: [{ text: 'hecho' }],
    pregunta: [{ permission: { toolName: 'Bash', input: { command: 'sleep 60' } } }],
    trabaja: [{ hold: true }],
    cola: [{ hold: true }],
  } }) });
  const base = `http://127.0.0.1:${app.port}`;
  const { code } = (await (await fetch(`${base}/api/open-code`, { method: 'POST', headers: { 'x-battuta-token': app.token, 'content-type': 'application/json' }, body: '{}' })).json()) as { code: string };
  const { session } = (await (await fetch(`${base}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code }) })).json()) as { session: string };
  const h = { 'x-battuta-session': session, 'content-type': 'application/json' };
  const get = async <T>(p: string) => (await (await fetch(`${base}${p}`, { headers: h })).json()) as T;
  const post = (p: string, body: unknown = {}) => fetch(`${base}${p}`, { method: 'POST', headers: h, body: JSON.stringify(body) });
  const make = async (text: string) => { const r = await post('/api/sessions', { cwd: work, text, permissionMode: 'default' }); assert.equal(r.status, 201); return ((await r.json()) as { id: string }).id; };
  const summary = async (id: string) => (await get<{ summary: SessionSummary }>(`/api/sessions/${id}`)).summary;
  return { app, post, get, make, summary, cleanup: async () => { await app.close(); await cleanup(); } };
}

test('archiving inactive sessions skips the one with a pending request, the one running and the one with a message queued; Deshacer brings the archived one back', async () => {
  const w = await world();
  try {
    const quiet = await w.make('quieta');
    const asking = await w.make('pregunta');
    const running = await w.make('trabaja');
    const queued = await w.make('cola');
    await until(async () => (await w.summary(quiet)).state === 'idle', 'the quiet one idle');
    // Its result seen: an unseen one waits in «Te toca» and is not inactive (a test of the rule covers it).
    assert.equal((await w.post(`/api/sessions/${quiet}/seen`, {})).status, 200);
    await until(async () => !(await w.summary(quiet)).unseen, 'the quiet one seen');
    await until(async () => (await w.summary(asking)).asks.length > 0, 'the request pending');
    await until(async () => (await w.summary(running)).state === 'running', 'the running turn');
    await until(async () => (await w.summary(queued)).state === 'running', 'the turn that holds the queue');
    assert.equal((await w.post(`/api/sessions/${queued}/messages`, { text: 'después', mode: 'after' })).status, 202);
    await until(async () => (await w.summary(queued)).queue.length > 0, 'the queued message');

    // All four are old enough for the shortest wait; the three waits still keep their sessions out.
    // The fake engine has just created them, so the list the page reads is aged here.
    const list = w.app.sessions.list.bind(w.app.sessions);
    const old = Date.now() - 8 * 86_400_000;
    w.app.sessions.list = () => list().map((s) => ({ ...s, createdAt: old, lastTurnAt: old }));
    const plan = (await (await w.post('/api/sessions/inactive/plan', { days: 7 })).json()) as InactivePlanView;
    assert.deepEqual(plan.sessions.map((s) => s.id), [quiet]);
    const r = await w.post('/api/sessions/inactive/archive', { days: 7, ids: [quiet, asking, running, queued] });
    assert.equal(r.status, 200);
    const done = (await r.json()) as InactiveArchiveResult;
    assert.deepEqual(done.archived, [quiet]);
    assert.equal(done.skipped, 3);
    assert.equal((await w.summary(quiet)).status, 'archived');
    assert.equal((await w.summary(asking)).status, 'open', 'a pending request is never archived in a batch');
    assert.equal((await w.summary(running)).status, 'open', 'a turn running is never archived in a batch');
    assert.equal((await w.summary(queued)).status, 'open', 'a queued message is never archived in a batch');

    const back = await w.post('/api/sessions/inactive/undo', { ids: done.archived });
    assert.equal(back.status, 200);
    assert.deepEqual(((await back.json()) as InactiveUndoResult).unarchived, [quiet]);
    assert.equal((await w.summary(quiet)).status, 'open', 'Deshacer is the one of a single archive');
  } finally { await w.cleanup(); }
});

test('the server accepts only the waits the dialog offers: 7, 14 and 30 days', async () => {
  const w = await world();
  try {
    for (const days of [0, 6, 8, 15, 31, 365]) {
      const r = await w.post('/api/sessions/inactive/plan', { days });
      assert.equal(r.status, 400, `days ${days} is refused`);
    }
    for (const days of [7, 14, 30]) {
      const r = await w.post('/api/sessions/inactive/plan', { days });
      assert.equal(r.status, 200, `days ${days} is accepted`);
      await r.json();
    }
  } finally { await w.cleanup(); }
});

test('a batch cut by a restart is resumed at the next start, before the page lists the sessions', async () => {
  const id = '00000000-0000-4000-8000-000000000282';
  const now = Date.now();
  const w = await world(async (home, work) => {
    const at = now - 8 * 86_400_000;
    await writeFile(join(home, 'sessions.json'), JSON.stringify({
      version: 1,
      sessions: [{
        id, projectPath: work, cwd: work, name: 'Quieta antes del reinicio', nameSource: 'user', permissionMode: 'default',
        status: 'open', origin: 'battuta', totalCostUsd: 0, createdAt: at - 10 * 86_400_000, updatedAt: at,
        lastTurnAt: at,
      }],
      queues: {}, handedOut: {}, outsideArchived: {}, broken: [],
    }, null, 2));
    await writeFile(join(home, 'seen.json'), JSON.stringify({ version: 1, seen: { [id]: now }, unanswered: {}, unansweredKept: true }, null, 2));
    await writeFile(join(home, 'session-archive.json'), JSON.stringify({ version: 1, at, days: 7, entries: [{ id, attempts: 0 }] }, null, 2));
  });
  try {
    await until(async () => (await w.summary(id)).status === 'archived', 'the batch was resumed at the start');
    await until(async () => (await readFile(join(w.app.paths.battutaHome, 'session-archive.json'), 'utf8').then(() => true, () => false)) === false, 'its journal is gone');
  } finally { await w.cleanup(); }
});
