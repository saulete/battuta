import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createApp } from '../src/wiring.ts';
import { FakeEngine } from '../src/engine/fake.ts';
import { cloudRunRoutes, type CloudRunRouteDeps } from '../src/server/routes/cloud-runs.ts';
import { HttpError } from '../src/server/http.ts';
import { tempDir } from './helpers.ts';
import type { CloudRunView } from '../src/shared/api.ts';

/**
 * The screen of a cloud run (spec 6): its route answers only from the runs Battuta saved the last
 * time list_runs was read. It never starts a service session (fake engine: no session launched), so
 * a page that boots into it from a link spends nothing (spec 4). Made-up routines and runs only.
 */
const RUN: CloudRunView = { id: 'run_1', title: 'Lunes', status: 'completed', at: 1_000, url: 'https://claude.ai/code/session_1', summary: 'Todo bien', durationMs: 60_000, branch: 'claude/x', link: 'https://github.com/example/repo/pull/7' };

test('the route on its own: cached, not cached, not found, and ids checked as parseRuns does', async () => {
  const asked: string[] = [];
  const d: CloudRunRouteDeps = {
    savedRuns: (id) => { asked.push(`list ${id}`); return id === 'trig_A1' ? { at: 5_000, runs: [RUN] } : null; },
    savedRun: (id, runId) => { asked.push(`run ${id} ${runId}`); return id !== 'trig_A1' ? 'not-cached' : runId === 'run_1' ? { routineId: id, routineName: 'Informe', readAt: 5_000, run: RUN } : 'not-found'; },
  };
  const routes = cloudRunRoutes(d);
  const call = async (path: string, params: Record<string, string>) => {
    const r = routes.find((x) => x.path === path)!;
    assert.equal(r.method, 'GET');
    assert.equal(r.access, 'session');
    let out: { status: number; body: unknown } | null = null;
    const res = { writeHead: (status: number) => { out = { status, body: null }; }, setHeader() {}, end: (b: string) => { out!.body = JSON.parse(b); } };
    try { await r.handler({ res, params } as never); } catch (e) { if (e instanceof HttpError) return { status: e.status, body: { error: e.message } }; throw e; }
    return out!;
  };
  const RUN_PATH = '/api/cloud-routines/:id/runs/:runId';
  assert.deepEqual(await call(RUN_PATH, { id: 'trig_A1', runId: 'run_1' }), { status: 200, body: { routineId: 'trig_A1', routineName: 'Informe', readAt: 5_000, run: RUN } });
  assert.deepEqual(await call(RUN_PATH, { id: 'trig_B2', runId: 'run_1' }), { status: 404, body: { error: 'not-cached' } });
  assert.deepEqual(await call(RUN_PATH, { id: 'trig_A1', runId: 'run_9' }), { status: 404, body: { error: 'not-found' } });
  const before = asked.length;
  for (const [id, runId] of [['../x', 'run_1'], ['trig_A1', 'a.b'], ['x'.repeat(101), 'run_1'], ['trig_A1', '']]) {
    assert.deepEqual(await call(RUN_PATH, { id: id!, runId: runId! }), { status: 400, body: { error: 'invalid' } }, `${id} ${runId}`);
  }
  assert.equal(asked.length, before, 'a bad id never reaches the core');
  const LIST = '/api/cloud-routines/:id/saved-runs';
  assert.deepEqual(await call(LIST, { id: 'trig_A1' }), { status: 200, body: { at: 5_000, runs: [RUN] } });
  assert.deepEqual(await call(LIST, { id: 'trig_B2' }), { status: 404, body: { error: 'not-cached' } });
  assert.deepEqual(await call(LIST, { id: 'bad id' }), { status: 400, body: { error: 'invalid' } });
});

async function open(dir: string, engine: FakeEngine) {
  const app = await createApp({ env: { BATTUTA_HOME: join(dir, 'home'), CLAUDE_CONFIG_DIR: join(dir, 'claude'), PATH: process.env.PATH }, port: 0, webRoot: dir, engine });
  const base = `http://127.0.0.1:${app.port}`;
  const { code } = (await (await fetch(`${base}/api/open-code`, { method: 'POST', headers: { 'x-battuta-token': app.token, 'content-type': 'application/json' }, body: '{}' })).json()) as { code: string };
  const { session } = (await (await fetch(`${base}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code }) })).json()) as { session: string };
  const h = { 'x-battuta-session': session, 'content-type': 'application/json' };
  return {
    app, base,
    get: (path: string) => fetch(`${base}${path}`, { headers: h }),
    post: (path: string, body: unknown = {}) => fetch(`${base}${path}`, { method: 'POST', headers: h, body: JSON.stringify(body) }),
  };
}

test('over HTTP: the saved run is served from cloud-routines.json, never with a service session; gated with Rutinas', async () => {
  const { dir, cleanup } = await tempDir();
  const home = join(dir, 'home');
  await mkdir(home, { recursive: true });
  // A made-up cache: one routine whose runs were read, one whose runs never were.
  await writeFile(join(home, 'cloud-routines.json'), JSON.stringify({
    version: 1, at: 1_000,
    routines: [
      { id: 'trig_A1', name: 'Informe', schedule: '0 9 * * 1', runOnceAt: null, enabled: true, next: null, ended: null },
      { id: 'trig_B2', name: 'Otra', schedule: null, runOnceAt: null, enabled: true, next: null, ended: null },
    ],
    runs: { trig_A1: { at: 5_000, runs: [RUN] } },
  }));
  // A profile from before (no first-start question), with every module of Desarrollo.
  await writeFile(join(home, 'settings.json'), JSON.stringify({ version: 1, modules: { profile: 'development', overrides: {} } }));
  const engine = new FakeEngine();
  const c = await open(dir, engine);
  try {
    assert.equal((await fetch(`${c.base}/api/cloud-routines/trig_A1/runs/run_1`)).status, 401, 'a page session first');
    const ok = await c.get('/api/cloud-routines/trig_A1/runs/run_1');
    assert.equal(ok.status, 200);
    assert.deepEqual(await ok.json(), { routineId: 'trig_A1', routineName: 'Informe', readAt: 5_000, run: RUN });
    const notCached = await c.get('/api/cloud-routines/trig_B2/runs/run_1');
    assert.deepEqual([notCached.status, await notCached.json()], [404, { error: 'not-cached' }]);
    const notFound = await c.get('/api/cloud-routines/trig_A1/runs/run_9');
    assert.deepEqual([notFound.status, await notFound.json()], [404, { error: 'not-found' }]);
    // The router already refuses a path segment that is not an id.
    assert.equal((await c.get('/api/cloud-routines/trig_A1/runs/a.b')).status, 404);
    assert.equal((await c.get('/api/cloud-routines/trig_A1/saved-runs')).status, 200);
    assert.equal((await c.get('/api/cloud-routines/trig_B2/saved-runs')).status, 404);
    assert.equal((await c.post('/api/cloud-routines/trig_A1/runs/run_1')).status, 405, 'read only');
    assert.equal(engine.sessions.length, 0, 'no service session was started');

    // Rutinas off: these answer as every route of its module does.
    assert.equal((await c.post('/api/modules', { id: 'routines', on: false })).status, 200);
    const off = await c.get('/api/cloud-routines/trig_A1/runs/run_1');
    assert.equal(off.status, 404);
    assert.equal(((await off.json()) as { error: string }).error, 'module_disabled');
    assert.equal(((await (await c.get('/api/cloud-routines/trig_A1/saved-runs')).json()) as { error: string }).error, 'module_disabled');
    assert.equal(engine.sessions.length, 0);
  } finally {
    await c.app.close();
    await cleanup();
  }
});

test('«Actualizar» of the cloud list: the page\'s own says `auto`, and one that has to wait is 429 `backoff`, not a failure to show', async () => {
  const { searchRoutes } = await import('../src/server/routes/search.ts');
  const asked: { auto?: boolean }[] = [];
  let wait = false;
  const cloud = {
    view: () => ({ routines: [], at: null, busy: false, incomplete: false }),
    refresh: async (o: { auto?: boolean } = {}) => { asked.push(o); if (wait && o.auto) throw new Error('backoff'); },
    run: async () => {}, setEnabled: async () => {}, runs: async () => [],
  };
  const route = searchRoutes({ cloud } as never).find((x) => x.method === 'POST' && x.path === '/api/cloud-routines/refresh')!;
  const call = async (body: unknown) => {
    let out: { status: number; body: unknown } | null = null;
    const res = { writeHead: (status: number) => { out = { status, body: null }; }, setHeader() {}, end: (b: string) => { out!.body = b ? JSON.parse(b) : null; } };
    try { await route.handler({ res, body: async (s: { safeParse: (x: unknown) => { success: boolean; data?: unknown } }) => { const r = s.safeParse(body); if (!r.success) throw new HttpError(400, 'invalid'); return r.data; } } as never); } catch (e) { if (e instanceof HttpError) return { status: e.status, body: { error: e.message } }; throw e; }
    return out!;
  };
  assert.equal((await call({})).status, 200);
  assert.equal((await call({ auto: true })).status, 200);
  assert.deepEqual(asked, [{ auto: false }, { auto: true }], 'by hand, and the page\'s own');
  wait = true;
  assert.deepEqual(await call({ auto: true }), { status: 429, body: { error: 'backoff' } });
  assert.equal((await call({})).status, 200, 'by hand it still asks');
  assert.equal((await call({ auto: 'yes' })).status, 400, 'a wrong value is refused');
});
