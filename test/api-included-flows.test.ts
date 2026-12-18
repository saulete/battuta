import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { cp, mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createApp } from '../src/wiring.ts';
import { FakeEngine } from '../src/engine/fake.ts';
import { HttpError } from '../src/server/http.ts';
import { includedFlowRoutes } from '../src/server/routes/included-flows.ts';
import type { FlowProposalView, IncludedFlowView } from '../src/shared/api.ts';
import { tempDir } from './helpers.ts';
import { until } from './until.ts';
import { fakeAi, fakePython } from './support/flows.ts';

/**
 * «Incluidos en Battuta» as the page uses it (plan of Flujos, C4): the ready flow, the card built
 * with the person's places, «Crear» through the same publishing as any flow's card, the real demo
 * and its removal. Python and the model are played: the demo really runs the engine and leaves its
 * cards.
 */

const FIXTURE = join(import.meta.dirname, 'fixtures', 'flows', 'facturas');
const BAD = new Set(['9002', '9003', '9004', '9006']);

/** The invoice's number, from the example's file name (the real step reads the PDF). */
const number = (name: string): string => (/gen-(\d+)\.pdf/.exec(name) ?? [])[1] ?? '9001';

const calls: { step: string; entrada: unknown }[] = [];
const python = fakePython({
  repartir: ({ entrada }) => {
    const chosen = (entrada as { entrada?: { entradas?: { id: string; ficheros?: { nombre: string; fichero: string }[] }[] } }).entrada;
    const invoices = (chosen?.entradas ?? []).find((e) => e.id === 'facturas');
    return { casos: (invoices?.ficheros ?? []).map((f) => ({ nombre: f.nombre, fichero: f.fichero })) };
  },
  comparar: ({ entrada }) => {
    const n = String((entrada as { pasos?: { leer?: { numero?: unknown } } }).pasos?.leer?.numero ?? '');
    const bad = BAD.has(n);
    return { numero: n, proveedor: 'Proveedor', base: 10, esperado: 8, diferencia: bad ? 2 : 0, estado: bad ? 'diferencia' : 'correcta', hechos_nota: { numero: n } };
  },
  exportar: () => ({ ok: true }),
}, calls);
const ai = fakeAi((req) => req.step.modo === 'leer' ? { numero: number(req.caseFile.name) } : { texto: 'Una nota para el proveedor.' });

async function login(app: { port: number; token: string }) {
  const base = `http://127.0.0.1:${app.port}`;
  const { code } = (await (await fetch(`${base}/api/open-code`, { method: 'POST', headers: { 'x-battuta-token': app.token, 'content-type': 'application/json' }, body: '{}' })).json()) as { code: string };
  const { session } = (await (await fetch(`${base}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code }) })).json()) as { session: string };
  const h = { 'x-battuta-session': session, 'content-type': 'application/json' };
  return {
    post: (p: string, b: unknown = {}) => fetch(`${base}${p}`, { method: 'POST', headers: h, body: JSON.stringify(b) }),
    get: (p: string) => fetch(`${base}${p}`, { headers: h }),
  };
}
type Client = Awaited<ReturnType<typeof login>>;

/** A project with an invoice folder and its orders file, as the pickers would leave it. */
async function project(dir: string): Promise<string> {
  const root = join(dir, 'oficina');
  await mkdir(join(root, 'facturas'), { recursive: true });
  await cp(join(FIXTURE, 'ejemplos', 'casos', 'gen-9001.pdf'), join(root, 'facturas', 'gen-9001.pdf'));
  await cp(join(FIXTURE, 'ejemplos', 'datos', 'pedidos.csv'), join(root, 'pedidos.csv'));
  await mkdir(join(root, 'salida'), { recursive: true });
  return root;
}
const placesOf = (root: string) => ({ inputs: { facturas: join(root, 'facturas'), pedidos: join(root, 'pedidos.csv') }, output: join(root, 'salida') });

const flowTest = { coverage: async () => 'full' as const, recentMs: 0 as number | undefined, ports: () => ({ python, ai }) };

async function appIn(dir: string, over: { assistant?: 'claude-code' | null; model?: string | null; flowTest?: typeof flowTest } = {}) {
  await mkdir(join(dir, 'home'), { recursive: true });
  return createApp({
    env: { HOME: join(dir, 'user'), BATTUTA_HOME: join(dir, 'home'), CLAUDE_CONFIG_DIR: join(dir, 'claude'), PATH: process.env.PATH, BATTUTA_SECRETS: 'env', LANG: 'en_US.UTF-8' },
    port: 0, webRoot: dir, engine: new FakeEngine(), flowTest: over.flowTest ?? flowTest, osTrash: null,
    includedFlowTest: { assistant: 'assistant' in over ? over.assistant! : 'claude-code', model: 'model' in over ? over.model! : 'fake/flash' },
  });
}

const flows = async (c: Client): Promise<IncludedFlowView[]> => ((await (await c.get('/api/flows/included')).json()) as { flows: IncludedFlowView[] }).flows;
const routines = async (c: Client) => ((await (await c.get('/api/routines')).json()) as { routines: { id: string; kind: string; name: string; projectPath: string; flow?: { name: string; version: string; inputs?: Record<string, { path: string }>; output?: { path: string } }; paused: boolean; runs: { id: string; status: string; error?: string }[] }[] }).routines;
const cards = async (c: Client) => ((await (await c.get('/api/flows/cards')).json()) as { total: number }).total;

test('the included flow: its card with the places, «Crear» through the flow\'s own publishing, and the real demo', async () => {
  const { dir, cleanup } = await tempDir('battuta-included-api-');
  const app = await appIn(dir);
  try {
    const c = await login(app);
    const root = await project(dir);
    await c.post('/api/projects', { path: root });

    const listed = await flows(c);
    assert.equal(listed.length, 1);
    assert.deepEqual([listed[0]!.id, listed[0]!.name, listed[0]!.time, listed[0]!.demo, listed[0]!.enclosure.coverage], ['invoices', 'facturas-pedidos', '08:00', null, 'full']);

    const choice = { projectPath: root, ...placesOf(root) };
    const cardRes = await c.post('/api/flows/included/invoices/card', choice);
    assert.equal(cardRes.status, 200, await cardRes.clone().text());
    const card = (await cardRes.json()) as { card: FlowProposalView };
    assert.match(card.card.print, /^[0-9a-f]{64}$/);
    assert.deepEqual(card.card.inputs?.map((i) => [i.id, i.kind, i.accept]), [['facturas', 'folder', undefined], ['pedidos', 'file', ['.csv']]]);
    assert.ok(card.card.output?.explica);
    assert.deepEqual([card.card.cases.folder, card.card.reads, card.card.writes], ['', [], []]);
    assert.equal(card.card.examples, null, 'the person\'s flow has no examples of its own');
    assert.equal(card.card.steps.find((s) => s.id === 'leer')?.ai?.model, 'fake/flash');

    // «Crear» with a fingerprint that is not the card's: refused with the card as it is now.
    const stale = await c.post('/api/flows/included/invoices/use', { ...choice, time: '08:00', flowPrint: 'a'.repeat(64) });
    assert.equal(stale.status, 409);
    assert.equal(((await stale.json()) as { error: string }).error, 'flow-changed');

    const made = await c.post('/api/flows/included/invoices/use', { ...choice, time: '08:00', flowPrint: card.card.print });
    assert.equal(made.status, 201, await made.clone().text());
    const { routineId } = (await made.json()) as { routineId: string };
    const r = (await routines(c)).find((x) => x.id === routineId)!;
    assert.deepEqual([r.kind, r.name, r.projectPath, r.flow?.name, r.flow?.version, r.paused], ['flow', 'Review invoices against orders', root, 'facturas-pedidos', card.card.print, false]);
    assert.deepEqual(r.flow?.inputs, { facturas: { path: join(root, 'facturas') }, pedidos: { path: join(root, 'pedidos.csv') } });
    assert.deepEqual(r.flow?.output, { path: join(root, 'salida') });
    const written = JSON.parse(await (await import('node:fs/promises')).readFile(join(root, '.battuta-project', 'flujos', 'facturas-pedidos', 'flujo.json'), 'utf8')) as { entradas: { id: string }[] };
    assert.deepEqual(written.entradas.map((e) => e.id), ['facturas', 'pedidos']);

    // «Qué hace» finds the version kept, and «Ejecutar ahora» takes it to its cases: both by the id
    // the version was published under, the routine's own.
    const opened = await c.get(`/api/routines/${routineId}/flow`);
    assert.equal(opened.status, 200, await opened.clone().text());
    await cp(join(FIXTURE, 'ejemplos', 'casos', 'gen-9002.pdf'), join(root, 'facturas', 'gen-9002.pdf'));
    const started = await c.post(`/api/routines/${routineId}/run`, {});
    assert.equal(started.status, 200, await started.clone().text());
    const run = (await started.json()) as { id: string };
    await until(async () => {
      const mine = (await routines(c)).find((x) => x.id === routineId)?.runs.find((x) => x.id === run.id);
      if (mine && mine.status !== 'running') { assert.equal(mine.status, 'ok', mine.error ?? ''); return true; }
      return false;
    }, 'the person\'s run ends', 60_000);
    assert.ok((await cards(c)) >= 1, 'the invoice that does not match waits in «Te toca»');

    // A file that is not one the flow takes (the orders are a CSV): the server refuses it, as the picker filters it.
    const bad = await c.post('/api/flows/included/invoices/use', { projectPath: root, inputs: { facturas: join(root, 'facturas'), pedidos: join(root, 'facturas', 'gen-9001.pdf') }, output: join(root, 'salida'), time: '08:00', flowPrint: card.card.print });
    assert.equal(bad.status, 400);
    assert.deepEqual(((await bad.json()) as { error: string; reason?: string; entry?: string }), { error: 'flow-input', reason: 'not-accepted', entry: 'pedidos' });

    // The same project again: never writing over that draft.
    const twice = await c.post('/api/flows/included/invoices/use', { ...choice, time: '08:00', flowPrint: card.card.print });
    assert.equal(twice.status, 409);
    assert.equal(((await twice.json()) as { error: string }).error, 'exists');

    // «Ver cómo funciona»: a project of Battuta's own, its invented cases and a real run; the four that
    // do not match wait for the person in «Te toca».
    const demo = await c.post('/api/flows/included/invoices/demo', { confirm: false });
    assert.equal(demo.status, 200, await demo.clone().text());
    const shown = (await demo.json()) as { routineId: string; projectId: string; runId: string };
    const dr = (await routines(c)).find((x) => x.id === shown.routineId)!;
    assert.deepEqual([dr.kind, dr.paused, dr.projectPath.endsWith('ejemplo-facturas')], ['flow', true, true]);
    assert.ok(existsSync(join(dr.projectPath, 'facturas', 'gen-9002.pdf')));
    assert.ok(existsSync(join(dr.projectPath, 'pedidos', 'pedidos.csv')));
    assert.ok(existsSync(join(dr.projectPath, 'salida')));
    await until(async () => {
      if ((await cards(c)) >= 4) return true;
      const all = (await (await c.get('/api/routines')).json()) as { routines: { id: string; runs: { id: string; status: string; error?: string }[] }[] };
      const run = all.routines.find((x) => x.id === shown.routineId)?.runs.find((x) => x.id === shown.runId);
      if (run && run.status !== 'running') throw new Error(`the demo run ended as ${run.status}: ${run.error ?? ''}`);
      return false;
    }, 'the demo\'s four cards', 60_000);
    assert.equal((await flows(c))[0]!.demo?.routineId, shown.routineId);

    // «Borrar el ejemplo»: its routine and its folder, as a project, out of the way.
    const removed = await c.post('/api/flows/included/invoices/demo/remove', {});
    assert.equal(removed.status, 204, await removed.clone().text());
    assert.equal((await routines(c)).some((x) => x.id === shown.routineId), false);
    assert.equal(existsSync(dr.projectPath), false);
  } finally {
    await app.close();
    await cleanup();
  }
});

test('«Ver cómo funciona» shows its cases with the usual wait: its own files are taken now, not left for the next run', async () => {
  const { dir, cleanup } = await tempDir('battuta-included-demo-recent-');
  // The usual minute, not zero: the demo writes its invoices and its orders a moment before the run.
  const app = await appIn(dir, { flowTest: { ...flowTest, recentMs: undefined } });
  try {
    const c = await login(app);
    const demo = await c.post('/api/flows/included/invoices/demo', { confirm: false });
    assert.equal(demo.status, 200, await demo.clone().text());
    await until(async () => (await cards(c)) >= 4, 'the demo\'s four cards with the usual wait', 60_000);
  } finally {
    await app.close();
    await cleanup();
  }
});

test('a project of the person\'s with the demo mark is not the demo: its run still waits the last minute', async () => {
  const { dir, cleanup } = await tempDir('battuta-included-mark-run-');
  const app = await appIn(dir, { flowTest: { ...flowTest, recentMs: undefined } });
  try {
    const c = await login(app);
    const root = await project(dir);
    await cp(join(FIXTURE, 'ejemplos', 'casos', 'gen-9002.pdf'), join(root, 'facturas', 'gen-9002.pdf'));
    // The mark of the demo on a project of the person's: it is still theirs, not the fixed demo folder.
    await writeFile(join(root, '.battuta-flow-demo'), '{"version":1}\n');
    await c.post('/api/projects', { path: root });
    const choice = { projectPath: root, ...placesOf(root) };
    const card = (await (await c.post('/api/flows/included/invoices/card', choice)).json()) as { card: FlowProposalView };
    const made = await c.post('/api/flows/included/invoices/use', { ...choice, time: '08:00', flowPrint: card.card.print });
    assert.equal(made.status, 201, await made.clone().text());
    const { routineId } = (await made.json()) as { routineId: string };
    const started = await c.post(`/api/routines/${routineId}/run`, {});
    assert.equal(started.status, 200, await started.clone().text());
    const run = (await started.json()) as { id: string };
    await until(async () => {
      const mine = (await routines(c)).find((x) => x.id === routineId)?.runs.find((x) => x.id === run.id);
      if (mine && mine.status !== 'running') { assert.equal(mine.status, 'ok', mine.error ?? ''); return true; }
      return false;
    }, 'the person\'s run ends', 60_000);
    // The invoices and the orders were written a moment ago: with the wait there is no case, and no card.
    assert.equal(await cards(c), 0, 'the files wait for the next run, as in any project of the person\'s');
  } finally {
    await app.close();
    await cleanup();
  }
});

test('another person: the included flow is not theirs to create, run or remove, and the list hides the demo', async () => {
  const flows: IncludedFlowView[] = [{
    id: 'invoices', name: 'facturas-pedidos', time: '08:00', demo: { routineId: 'r-demo', projectId: 'p-demo' },
    enclosure: { hasCode: true, coverage: 'full', needsConfirmation: false },
  }];
  const called: string[] = [];
  let mine = false;
  const routes = includedFlowRoutes({
    owns: async () => mine,
    list: async () => flows,
    card: async () => { called.push('card'); throw new Error('not theirs'); },
    use: async () => { called.push('use'); throw new Error('not theirs'); },
    demo: async () => { called.push('demo'); throw new Error('not theirs'); },
    removeDemo: async () => { called.push('remove'); throw new Error('not theirs'); },
  });
  const call = async (method: string, path: string, params: Record<string, string> = {}, body: unknown = {}) => {
    const route = routes.find((r) => r.method === method && r.path === path)!;
    let sent: { status: number; body: unknown } | null = null;
    const res = { headersSent: false, writeHead(status: number) { sent = { status, body: null }; return this; }, setHeader() {}, end(text?: string) { if (sent) sent.body = text ? JSON.parse(text) : null; } } as unknown as ServerResponse;
    try {
      await route.handler({ req: {} as IncomingMessage, res, url: new URL(`http://x${path}`), params, body: async (s) => s.parse(body), raw: async () => Buffer.alloc(0) });
    } catch (e) {
      if (e instanceof HttpError) return { status: e.status, body: { error: e.message } };
      throw e;
    }
    return sent!;
  };
  // Another person: none of the four is theirs, as on the other routes that create or run a routine.
  assert.deepEqual(await call('GET', '/api/flows/included'), { status: 200, body: { flows: [{ ...flows[0], demo: null }] } });
  const choice = { projectPath: '/proyecto', inputs: { facturas: '/facturas', pedidos: '/pedidos.csv' }, output: '/salida' };
  assert.equal((await call('POST', '/api/flows/included/:id/card', { id: 'invoices' }, choice)).status, 404);
  assert.equal((await call('POST', '/api/flows/included/:id/use', { id: 'invoices' }, { ...choice, time: '08:00', flowPrint: 'a'.repeat(64) })).status, 404);
  assert.equal((await call('POST', '/api/flows/included/:id/demo', { id: 'invoices' })).status, 404);
  assert.equal((await call('POST', '/api/flows/included/:id/demo/remove', { id: 'invoices' })).status, 404);
  assert.deepEqual(called, [], 'nothing of the person\'s is touched');
  // The person whose Battuta this is: the flow and its demo.
  mine = true;
  assert.deepEqual(await call('GET', '/api/flows/included'), { status: 200, body: { flows } });
});

test('without an assistant ready, the demo says so and nothing runs; the list still shows the flow', async () => {
  const { dir, cleanup } = await tempDir('battuta-included-noai-');
  const app = await appIn(dir, { assistant: null, model: null });
  try {
    const c = await login(app);
    assert.equal((await flows(c)).length, 1);
    const demo = await c.post('/api/flows/included/invoices/demo', {});
    assert.equal(demo.status, 409);
    assert.equal(((await demo.json()) as { error: string }).error, 'no-assistant');
  } finally {
    await app.close();
    await cleanup();
  }
});
