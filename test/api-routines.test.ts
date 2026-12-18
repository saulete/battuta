import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createApp } from '../src/wiring.ts';
import { FakeEngine } from '../src/engine/fake.ts';
import { tempDir } from './helpers.ts';
import { until } from './until.ts';

const settle = async (n = 20) => { for (let i = 0; i < n; i++) await new Promise((r) => setImmediate(r)); };
/** A session brought from elsewhere: its routine proposal waits as a pending one, not in a draft. */
const seedAdopted = async (home: string, cwd: string, id: string): Promise<void> => {
  await mkdir(home, { recursive: true });
  await writeFile(join(home, 'sessions.json'), JSON.stringify({ version: 1, sessions: [{
    id, projectPath: cwd, cwd, name: 'Fuera', nameSource: 'first-message', assistant: 'claude-code', permissionMode: 'default',
    status: 'open', origin: 'adopted', totalCostUsd: 0, createdAt: 1, updatedAt: 2,
  }] }));
};

test('routines over HTTP: a session proposes, the user creates, it runs as a routine session; scripts; scheduled messages; in-session tasks', async () => {
  const { dir, cleanup } = await tempDir();
  const work = join(dir, 'work');
  await mkdir(work);
  const s1 = '00000000-0000-4000-8000-0000000000c1';
  await seedAdopted(join(dir, 'home'), work, s1);
  const engine = new FakeEngine();
  const app = await createApp({ env: { BATTUTA_HOME: join(dir, 'home'), CLAUDE_CONFIG_DIR: join(dir, 'claude'), PATH: process.env.PATH }, port: 0, webRoot: dir, engine });
  const base = `http://127.0.0.1:${app.port}`;
  try {
    const { code } = (await (await fetch(`${base}/api/open-code`, { method: 'POST', headers: { 'x-battuta-token': app.token, 'content-type': 'application/json' }, body: '{}' })).json()) as { code: string };
    const { session } = (await (await fetch(`${base}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code }) })).json()) as { session: string };
    const h = { 'x-battuta-session': session, 'content-type': 'application/json' };
    const post = (path: string, body: unknown = {}) => fetch(`${base}${path}`, { method: 'POST', headers: h, body: JSON.stringify(body) });
    const get = async <T>(path: string) => (await (await fetch(`${base}${path}`, { headers: h })).json()) as T;
    type View = { routines: { id: string; kind: string; projectPath: string; next: number | null; runs: { id: string; status: string; sessionId?: string; fix?: { sessionId: string } }[] }[]; scheduled: { id: string }[]; proposals: { id: string; draft: { name: string } }[]; attention: { id: string }[] };

    assert.equal((await fetch(`${base}/api/routines`)).status, 401);
    // 1. A session brought from elsewhere proposes with Battuta's tool; nothing is created yet.
    await post(`/api/sessions/${s1}/messages`, { text: 'propose one', mode: 'now' });
    await until(async () => (await get<{ items: { kind: string }[] }>(`/api/sessions/${s1}`)).items.some((i) => i.kind === 'proposal'));
    assert.ok(engine.sessions[0]!.opts.tools?.some((t) => t.name === 'propose_routine'));
    let v = await get<View>('/api/routines');
    assert.equal(v.routines.length, 0);
    assert.deepEqual(v.proposals.map((p) => p.draft.name), ['Daily summary']);
    const chat = await get<{ items: { kind: string; status?: string }[] }>(`/api/sessions/${s1}`);
    assert.equal(chat.items.find((i) => i.kind === 'proposal')?.status, 'waiting', JSON.stringify(chat.items));

    // 2. «Crear»: a routine of that session's project.
    const created = (await (await post(`/api/routines/proposals/${v.proposals[0]!.id}/accept`)).json()) as { id: string; projectPath: string; notify: string; missed: string };
    assert.equal(created.notify, 'files', 'a new routine: «si falla, pregunta o deja algo nuevo»');
    assert.equal(created.missed, 'once');
    assert.equal((await post(`/api/routines/proposals/${v.proposals[0]!.id}/accept`)).status, 404, 'only once');
    assert.equal((await get<{ items: { kind: string; status?: string }[] }>(`/api/sessions/${s1}`)).items.find((i) => i.kind === 'proposal')?.status, 'created');
    v = await get<View>('/api/routines');
    assert.equal(v.routines.length, 1);
    assert.ok(v.routines[0]!.next! > Date.now());
    assert.equal((await post(`/api/routines/${created.id}`, { schedule: 'every day' })).status, 400);
    assert.equal((await post(`/api/routines/${created.id}`, { paused: true })).status, 204);
    assert.equal((await get<View>('/api/routines')).routines[0]!.next, null, 'paused: no next run');
    await post(`/api/routines/${created.id}`, { paused: false });

    // 3. «Lanzar»: a session hung from its routine; fine and «solo si falla o pregunta» → not in Te toca.
    const run = (await (await post(`/api/routines/${created.id}/run`)).json()) as { id: string; sessionId: string };
    assert.ok(run.sessionId);
    await until(async () => (await get<View>('/api/routines')).routines[0]!.runs[0]!.status === 'ok');
    const rs = engine.sessions.find((x) => x.opts.sessionId === run.sessionId)!;
    assert.equal(rs.opts.scheduledRun, true);
    assert.deepEqual(rs.received, ['Summarise what changed yesterday']);
    const mine = await get<{ id: string; origin: string; routineId: string | null; unseen: boolean }[]>('/api/sessions');
    const runSession = mine.find((s) => s.id === run.sessionId)!;
    assert.equal(runSession.origin, 'routine');
    assert.equal(runSession.routineId, created.id);
    await until(async () => !(await get<{ id: string; unseen: boolean }[]>('/api/sessions')).find((s) => s.id === run.sessionId)!.unseen);
    assert.equal((await get<View>('/api/routines')).attention.length, 0);

    // 4. A script that fails goes to Te toca, with its log; «Listo» takes it out.
    const script = await app.routines.add({ name: 'Check', kind: 'script', command: [process.execPath, '-e', 'console.log("out"); process.exit(3)'], schedule: '0 * * * *', projectPath: work, notify: 'problems', missed: 'skip' });
    const srun = (await (await post(`/api/routines/${script.id}/run`)).json()) as { id: string };
    await until(async () => (await get<View>('/api/routines')).attention.some((a) => a.id === srun.id));
    // «Arreglarla» names a session with the shape every session route takes: nothing else is kept.
    for (const sessionId of ['../../fuera', 'a/b', '/', 'con espacio', '', 'x'.repeat(81)]) {
      assert.equal((await post(`/api/runs/${srun.id}/fix`, { sessionId })).status, 400, JSON.stringify(sessionId));
    }
    assert.equal((await get<View>('/api/routines')).routines.find((r) => r.id === script.id)!.runs.find((x) => x.id === srun.id)!.fix, undefined, 'nothing kept');
    assert.equal((await post(`/api/runs/${srun.id}/fix`, { sessionId: 's1' })).status, 204);
    assert.equal((await get<View>('/api/routines')).routines.find((r) => r.id === script.id)!.runs.find((x) => x.id === srun.id)!.fix?.sessionId, 's1');
    assert.equal((await post(`/api/runs/${srun.id}/seen`, { seen: true })).status, 204);
    assert.equal((await get<View>('/api/routines')).attention.length, 0);

    // 5. Scheduled messages: to a session that exists; sent when due; cancel with undo.
    assert.equal((await post('/api/scheduled', { sessionId: '00000000-0000-4000-8000-000000000000', text: 'x', at: Date.now() })).status, 404);
    const sch = (await (await post('/api/scheduled', { sessionId: s1, text: 'later please', at: Date.now() + 3_600_000 })).json()) as { id: string };
    assert.equal((await post(`/api/scheduled/${sch.id}/cancel`)).status, 204);
    assert.equal((await get<View>('/api/routines')).scheduled.length, 0);
    assert.equal((await post(`/api/scheduled/${sch.id}/restore`)).status, 204);
    // «Deshacer» once: two at the same time, one restores and the other has nothing left.
    const sch2 = (await (await post('/api/scheduled', { sessionId: s1, text: 'otra', at: Date.now() + 7_200_000 })).json()) as { id: string };
    assert.equal((await post(`/api/scheduled/${sch2.id}/cancel`)).status, 204);
    const schRestores = await Promise.all([post(`/api/scheduled/${sch2.id}/restore`), post(`/api/scheduled/${sch2.id}/restore`)]);
    assert.deepEqual(schRestores.map((r) => r.status).sort(), [204, 404]);
    assert.equal((await post(`/api/scheduled/${sch2.id}/cancel`)).status, 204);
    assert.equal((await post(`/api/scheduled/${sch.id}`, { at: Date.now() - 1 })).status, 204);
    await app.routines.tick();
    await until(async () => engine.sessions[0]!.received.includes('later please'));
    assert.equal((await get<View>('/api/routines')).scheduled.length, 0);

    // 6. Remove with undo.
    assert.equal((await post(`/api/routines/${script.id}/remove`)).status, 204);
    assert.equal((await get<View>('/api/routines')).routines.length, 1);
    assert.equal((await post(`/api/routines/${script.id}/restore`)).status, 204);
    assert.equal((await get<View>('/api/routines')).routines.length, 2);
    // Two «Deshacer» at once: only one finds what was removed.
    assert.equal((await post(`/api/routines/${script.id}/remove`)).status, 204);
    const restores = await Promise.all([post(`/api/routines/${script.id}/restore`), post(`/api/routines/${script.id}/restore`)]);
    assert.deepEqual(restores.map((r) => r.status).sort(), [204, 404]);

    // 7. In-session tasks (CronCreate, /loop) read from the Stop hook; such a session does not hibernate.
    await post(`/api/sessions/${s1}/messages`, { text: 'crons now', mode: 'now' });
    await until(async () => (await get<{ id: string; crons: unknown[] }[]>('/api/sessions')).find((s) => s.id === s1)!.crons.length === 1);
    // Its next run comes on the server's clock, as a routine's: the page never works it out in its own zone.
    const before = Date.now();
    const cron = (await get<{ id: string; crons: { schedule: string; next?: number | null }[] }[]>('/api/sessions')).find((s) => s.id === s1)!.crons[0]!;
    const { nextRun } = await import('../src/shared/cron.ts');
    assert.equal(typeof cron.next, 'number');
    assert.ok(cron.next! > before - 60_000 && cron.next! <= nextRun(cron.schedule, Date.now())!, 'the next run on the server\'s clock');

    // 7b. Only Battuta's own tools pass without asking, by exact name.
    await post(`/api/sessions/${s1}/messages`, { text: 'mcpask', mode: 'now' });
    await until(async () => (await get<{ id: string; asks: { toolName: string }[] }[]>('/api/sessions')).find((s) => s.id === s1)!.asks.length === 1);
    assert.deepEqual(engine.sessions[0]!.answers.at(-1), { behavior: 'allow' }, 'propose_routine passed by itself');
    const ask = (await get<{ id: string; asks: { id: string; toolName: string }[] }[]>('/api/sessions')).find((s) => s.id === s1)!.asks[0]!;
    assert.equal(ask.toolName, 'mcp__battuta__delete_everything');
    await post(`/api/sessions/${s1}/asks/${ask.id}`, { kind: 'permission', decision: 'deny' });

    // 8. Discarding a proposal.
    await post(`/api/sessions/${s1}/messages`, { text: 'propose again', mode: 'now' });
    await until(async () => (await get<View>('/api/routines')).proposals.length === 1);
    const pid = (await get<View>('/api/routines')).proposals[0]!.id;
    assert.equal((await post(`/api/routines/proposals/${pid}/discard`)).status, 204);
    assert.equal((await get<View>('/api/routines')).proposals.length, 0);
  } finally {
    await app.close();
    await cleanup();
  }
});

test('«Lanzar ahora» over HTTP with a run still going: 409 with since when and its session; with force, a second one', async () => {
  const { dir, cleanup } = await tempDir();
  const work = join(dir, 'work');
  await mkdir(work);
  const engine = new FakeEngine();
  const app = await createApp({ env: { BATTUTA_HOME: join(dir, 'home'), CLAUDE_CONFIG_DIR: join(dir, 'claude'), PATH: process.env.PATH }, port: 0, webRoot: dir, engine });
  const base = `http://127.0.0.1:${app.port}`;
  try {
    const { code } = (await (await fetch(`${base}/api/open-code`, { method: 'POST', headers: { 'x-battuta-token': app.token, 'content-type': 'application/json' }, body: '{}' })).json()) as { code: string };
    const { session } = (await (await fetch(`${base}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code }) })).json()) as { session: string };
    const post = (path: string, body: unknown = {}) => fetch(`${base}${path}`, { method: 'POST', headers: { 'x-battuta-session': session, 'content-type': 'application/json' }, body: JSON.stringify(body) });
    const r = await app.routines.add({ name: 'Larga', kind: 'ai', prompt: 'hold the long one', schedule: '0 9 * * *', projectPath: work, notify: 'problems', missed: 'skip' });
    const first = (await (await post(`/api/routines/${r.id}/run`)).json()) as { id: string; at: number; sessionId: string };
    await until(async () => engine.sessions.length === 1);
    const again = await post(`/api/routines/${r.id}/run`);
    assert.equal(again.status, 409);
    assert.deepEqual(await again.json(), { error: 'running', runId: first.id, at: first.at, sessionId: first.sessionId });
    assert.equal((await post(`/api/routines/${r.id}/run`, { force: true })).status, 200);
    await until(async () => engine.sessions.length === 2);
    for (const f of engine.sessions) f.release();
    await settle();
  } finally {
    await app.close();
    await cleanup();
  }
});

test('a change whose routine was removed is 409 unknown-routine, and the proposal stays pending', async () => {
  const { dir, cleanup } = await tempDir();
  const work = join(dir, 'work');
  await mkdir(work);
  const sid = '00000000-0000-4000-8000-0000000000c2';
  await seedAdopted(join(dir, 'home'), work, sid);
  const engine = new FakeEngine();
  const app = await createApp({ env: { BATTUTA_HOME: join(dir, 'home'), CLAUDE_CONFIG_DIR: join(dir, 'claude'), PATH: process.env.PATH }, port: 0, webRoot: dir, engine });
  const base = `http://127.0.0.1:${app.port}`;
  try {
    const { code } = (await (await fetch(`${base}/api/open-code`, { method: 'POST', headers: { 'x-battuta-token': app.token, 'content-type': 'application/json' }, body: '{}' })).json()) as { code: string };
    const { session } = (await (await fetch(`${base}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code }) })).json()) as { session: string };
    const h = { 'x-battuta-session': session, 'content-type': 'application/json' };
    const post = (path: string, body: unknown = {}) => fetch(`${base}${path}`, { method: 'POST', headers: h, body: JSON.stringify(body) });
    const get = async <T>(path: string) => (await (await fetch(`${base}${path}`, { headers: h })).json()) as T;
    await post('/api/projects', { path: work });
    const made = (await (await post('/api/routines', { draft: { projectPath: work, name: 'origen', schedule: '0 9 * * *', prompt: 'x' }, choice: {} })).json()) as { id: string };
    await post(`/api/sessions/${sid}/messages`, { text: 'hola', mode: 'now' });
    await until(() => engine.sessions.some((s) => s.opts.sessionId === sid));
    const tool = engine.sessions.find((s) => s.opts.sessionId === sid)!.opts.tools!.find((x) => x.name === 'propose_routine')!;
    await tool.run({ name: 'cambiada', kind: 'ai', schedule: '0 8 * * *', prompt: 'y', replaces: made.id });
    const pending = await get<{ proposals: { id: string }[] }>('/api/routines');
    assert.equal(pending.proposals.length, 1);
    assert.equal((await post(`/api/routines/${made.id}/remove`)).status, 204);
    const accepted = await post(`/api/routines/proposals/${pending.proposals[0]!.id}/accept`);
    assert.equal(accepted.status, 409, 'not «the proposal is gone»');
    assert.deepEqual(await accepted.json(), { error: 'unknown-routine' });
    const after = await get<{ routines: unknown[]; proposals: { id: string }[] }>('/api/routines');
    assert.equal(after.proposals.length, 1, 'the proposal stays pending');
    assert.equal(after.routines.length, 0, 'and nothing took its place');
  } finally {
    await app.close();
    await cleanup();
  }
});
