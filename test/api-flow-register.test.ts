import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { createApp } from '../src/wiring.ts';
import { FakeEngine } from '../src/engine/fake.ts';
import { HttpError } from '../src/server/http.ts';
import { flowRegisterRoutes } from '../src/server/routes/flow-register.ts';
import { FlowRegister } from '../src/core/flows/index.ts';
import type { FlowRegisterRunDetail, FlowRegisterRuns } from '../src/shared/api.ts';
import { SqliteDataStore } from '../src/system/data-store-sqlite.ts';
import { GuardedDataStore } from '../src/core/data-store.ts';
import { tempDir } from './helpers.ts';
import { SCOPE, addInvoices, flowsOn, routineAt, versionOf, writeStateFlow } from './support/flows-state.ts';
import { fakeAi } from './support/flows.ts';

/**
 * The read routes of the register (P9b): the runs of a routine, one run with its cases and steps,
 * and «Descargar la hoja». Behind the owner check of the cards' routes: another person finds none
 * and downloads nothing; without a store, 503; Rutinas off, 404. The runs are made by the real
 * runner over the same store file the app uses, as its person (`local`).
 */

async function open(dir: string) {
  const home = join(dir, 'home');
  const app = await createApp({ env: { HOME: join(dir, 'user'), BATTUTA_HOME: home, CLAUDE_CONFIG_DIR: join(dir, 'claude'), PATH: process.env.PATH, BATTUTA_SECRETS: 'env', LANG: 'es_ES.UTF-8' }, port: 0, webRoot: dir, engine: new FakeEngine() });
  const base = `http://127.0.0.1:${app.port}`;
  const { code } = (await (await fetch(`${base}/api/open-code`, { method: 'POST', headers: { 'x-battuta-token': app.token, 'content-type': 'application/json' }, body: '{}' })).json()) as { code: string };
  const { session } = (await (await fetch(`${base}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code }) })).json()) as { session: string };
  const h = { 'x-battuta-session': session, 'content-type': 'application/json' };
  const post = (path: string, body: unknown = {}) => fetch(`${base}${path}`, { method: 'POST', headers: h, body: JSON.stringify(body) });
  const get = (path: string) => fetch(`${base}${path}`, { headers: h });
  return { app, home, post, get };
}

test('the register by the API: a page of runs, one run, the CSV, the owner, the module and the store', async () => {
  const { dir, cleanup } = await tempDir();
  const c = await open(dir);
  const raw = new SqliteDataStore({ file: join(c.home, 'store.sqlite'), idleMs: 1_000 });
  try {
    const project = join(dir, 'oficina');
    await writeStateFlow(project);
    await addInvoices(project, [1, 2, 4, 5]);
    const store = new GuardedDataStore(raw, { id: 'local', name: 'local' });
    const version = await versionOf(project);
    const flows = flowsOn(store, {
      person: { id: 'local', name: 'local' },
      ai: fakeAi((req, text) => {
        if (text.includes('Factura 2')) throw new Error('El proveedor no contestó.');
        if (req.step.modo === 'redactar') return { texto: 'Nota' };
        return { numero: text.match(/Factura (\d+)/)?.[1] ?? null, base: Number(text.match(/Base: (.*)/)?.[1]), pedido: Number(text.match(/Pedido: (.*)/)?.[1]) };
      }, 0.002),
    });
    await flows.records!.saveVersion(version, SCOPE);
    const summary = await flows.runner.start(routineAt(project), { version: version.fingerprint, trigger: 'test' });

    const page = (await (await c.get('/api/flows/routines/r-facturas/runs')).json()) as FlowRegisterRuns;
    assert.equal(page.total, 1);
    assert.equal(page.runs[0]!.id, summary.runId);
    assert.deepEqual([page.runs[0]!.counts.done, page.runs[0]!.counts.waiting, page.runs[0]!.counts.failed], [1, 2, 1]);
    assert.equal(((await (await c.get('/api/flows/routines/r-facturas/runs?limit=1')).json()) as FlowRegisterRuns).runs.length, 1);

    const one = (await (await c.get(`/api/flows/routines/r-facturas/runs/${summary.runId}`)).json()) as FlowRegisterRunDetail;
    assert.equal(one.id, summary.runId);
    assert.equal(one.cases.length, 4);
    assert.equal(one.cases.filter((x) => x.card?.status === 'waiting').length, 2);
    assert.equal(one.steps.length, 1, 'the export step of the run');
    assert.equal(one.cases.find((x) => x.name === 'f-002.txt')!.steps.find((s) => s.step === 'leer')!.model, 'fake/flash');

    const waitingCase = one.cases.find((x) => x.card?.status === 'waiting')!;
    await flows.cards.answer(waitingCase.card!.id, { salida: 'pedir_correccion', comment: '=SUM(1,2)' });
    const after = (await (await c.get(`/api/flows/routines/r-facturas/runs/${summary.runId}`)).json()) as FlowRegisterRunDetail;
    assert.equal(after.cases.find((x) => x.name === waitingCase.name)!.card?.status, 'decided');
    assert.equal(after.counts.waiting, 1);

    const csv = await c.get('/api/flows/routines/r-facturas/decisions.csv');
    assert.equal(csv.status, 200);
    assert.match(csv.headers.get('content-type') ?? '', /^text\/csv/);
    assert.match(csv.headers.get('content-disposition') ?? '', /attachment; filename\*=UTF-8''decisiones-\d{4}-\d{2}-\d{2}\.csv/);
    const bytes = new Uint8Array(await csv.arrayBuffer());
    assert.deepEqual([...bytes.slice(0, 3)], [0xef, 0xbb, 0xbf], 'a BOM, so a spreadsheet reads the accents');
    const text = new TextDecoder('utf-8', { ignoreBOM: true }).decode(bytes);
    assert.match(text, /^\ufeff"Ejecución";"Factura";"Qué pasaba";"Decisión";"Comentario";"Quién";"Cuándo";"Corrige a"/);
    assert.match(text, /"'=SUM\(1,2\)"/, 'a comment that looks like a formula stays text');

    assert.equal((await c.get('/api/flows/routines/otra/runs')).status, 200);
    assert.deepEqual(await (await c.get('/api/flows/routines/otra/runs')).json(), { runs: [], total: 0 });
    assert.equal((await c.get(`/api/flows/routines/otra/runs/${summary.runId}`)).status, 404);
    assert.equal((await c.get('/api/flows/routines/r-facturas/runs/no-es-una-vuelta')).status, 404);
    assert.equal((await c.get('/api/flows/routines/r-facturas/decisions.csv')).status, 200);

    assert.equal((await c.post('/api/modules', { id: 'routines', on: false })).status, 200);
    assert.equal((await c.get('/api/flows/routines/r-facturas/runs')).status, 404);
    assert.equal((await c.post('/api/modules', { id: 'routines', on: true })).status, 200);
    assert.equal((await c.get('/api/flows/routines/r-facturas/runs')).status, 200);
  } finally {
    await raw.close();
    await c.app.close();
    await cleanup();
  }
});

test('the register routes: another person finds none and touches nothing; without a store, 503', async () => {
  const call = async (routes: ReturnType<typeof flowRegisterRoutes>, method: string, path: string, params: Record<string, string> = {}) => {
    const route = routes.find((r) => r.method === method && r.path === path)!;
    let sent: { status: number; body: unknown } | null = null;
    const res = { headersSent: false, writeHead(status: number) { sent = { status, body: null }; return this; }, setHeader() {}, end(text?: string) { if (sent) sent.body = text ? JSON.parse(text) : null; } } as unknown as ServerResponse;
    try {
      await route.handler({ req: {} as IncomingMessage, res, url: new URL(`http://x${path}`), params, body: async (s) => s.parse({}), raw: async () => Buffer.alloc(0) });
    } catch (e) {
      if (e instanceof HttpError) return { status: e.status, body: { error: e.message } };
      throw e;
    }
    return sent!;
  };
  const touched: string[] = [];
  const spy = new Proxy({} as FlowRegister, { get: (_t, key) => { touched.push(String(key)); return () => { touched.push(String(key)); return []; }; } });
  const nobody = flowRegisterRoutes({ register: spy, owns: async () => false, lang: () => 'es' });
  assert.deepEqual(await call(nobody, 'GET', '/api/flows/routines/:routine/runs', { routine: 'r1' }), { status: 200, body: { runs: [], total: 0 } });
  assert.equal((await call(nobody, 'GET', '/api/flows/routines/:routine/runs/:run', { routine: 'r1', run: 'x' })).status, 404);
  assert.equal((await call(nobody, 'GET', '/api/flows/routines/:routine/decisions.csv', { routine: 'r1' })).status, 404);
  assert.deepEqual(touched, [], 'another person reads nothing');
  const noStore = flowRegisterRoutes({ register: null, owns: async () => true, lang: () => 'es' });
  assert.deepEqual(await call(noStore, 'GET', '/api/flows/routines/:routine/runs', { routine: 'r1' }), { status: 503, body: { error: 'no-store' } });
  assert.deepEqual(await call(noStore, 'GET', '/api/flows/routines/:routine/runs/:run', { routine: 'r1', run: 'x' }), { status: 503, body: { error: 'no-store' } });
  assert.deepEqual(await call(noStore, 'GET', '/api/flows/routines/:routine/decisions.csv', { routine: 'r1' }), { status: 503, body: { error: 'no-store' } });
});
