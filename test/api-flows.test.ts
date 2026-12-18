import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, readFile, rm, utimes, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { createApp } from '../src/wiring.ts';
import { FakeEngine } from '../src/engine/fake.ts';
import { HttpError } from '../src/server/http.ts';
import { flowRoutes } from '../src/server/routes/flows.ts';
import { FlowCards, FlowRecords, type CardView } from '../src/core/flows/index.ts';
import { SqliteDataStore } from '../src/system/data-store-sqlite.ts';
import { GuardedDataStore } from '../src/core/data-store.ts';
import { tempDir } from './helpers.ts';
import { SCOPE, addInvoices, flowsOn, routineAt, versionOf, writeStateFlow } from './support/flows-state.ts';

/**
 * The routes of flow cards (spec 6, «El estado guardado de un flujo»): read the waiting ones, answer
 * one, change a decision, the 409s the page puts in words, the Rutinas module and the owner. The
 * cards are made by a run over the same store file the app uses, as its person (`local`).
 */

async function open(dir: string) {
  const home = join(dir, 'home');
  const project = join(dir, 'oficina');
  await mkdir(home, { recursive: true });
  // A routine with the id of the flow's: its name and project are what «Te toca» shows and where the
  // card's document is read from.
  await writeFile(join(home, 'routines.json'), JSON.stringify({
    version: 1, runs: [],
    routines: [{
      id: 'r-facturas', name: 'Auditoría de facturas', projectPath: project, kind: 'script', command: ['true'],
      schedule: '0 8 * * *', missed: 'once', notify: 'files', paused: false, createdAt: 1, lastCheck: 1,
    }],
  }));
  const app = await createApp({ env: { HOME: join(dir, 'user'), BATTUTA_HOME: home, CLAUDE_CONFIG_DIR: join(dir, 'claude'), PATH: process.env.PATH, BATTUTA_SECRETS: 'env', LANG: 'es_ES.UTF-8' }, port: 0, webRoot: dir, engine: new FakeEngine() });
  const base = `http://127.0.0.1:${app.port}`;
  const { code } = (await (await fetch(`${base}/api/open-code`, { method: 'POST', headers: { 'x-battuta-token': app.token, 'content-type': 'application/json' }, body: '{}' })).json()) as { code: string };
  const { session } = (await (await fetch(`${base}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code }) })).json()) as { session: string };
  const h = { 'x-battuta-session': session, 'content-type': 'application/json' };
  const post = (path: string, body: unknown = {}) => fetch(`${base}${path}`, { method: 'POST', headers: h, body: JSON.stringify(body) });
  const get = (path: string) => fetch(`${base}${path}`, { headers: h });
  return { app, home, post, get };
}

test('flow cards by the API: read, answer once, change with the one seen, and the module switch', async () => {
  const { dir, cleanup } = await tempDir();
  const c = await open(dir);
  const raw = new SqliteDataStore({ file: join(c.home, 'store.sqlite'), idleMs: 1_000 });
  try {
    const project = join(dir, 'oficina');
    await writeStateFlow(project);
    await addInvoices(project, [1, 2, 4]);
    // f-002 is a PDF as it came (the fake reader still finds its lines); f-004 stays plain text.
    const pdf002 = join(project, 'entrada', 'f-002.txt');
    await writeFile(pdf002, `%PDF-1.4\n${await readFile(pdf002, 'utf8')}`);
    await utimes(pdf002, new Date(Date.now() - 3_600_000), new Date(Date.now() - 3_600_000));
    const store = new GuardedDataStore(raw, { id: 'local', name: 'local' });
    const version = await versionOf(project);
    await new FlowRecords(store, { id: 'local', name: 'local' }).saveVersion(version, SCOPE);
    await flowsOn(store, { person: { id: 'local', name: 'local' } }).runner.start(routineAt(project), { version: version.fingerprint, trigger: 'test' });

    const list = (await (await c.get('/api/flows/cards')).json()) as { cards: CardView[]; total: number };
    assert.equal(list.total, 2);
    assert.deepEqual(list.cards.map((x) => x.name), ['f-002.txt', 'f-004.txt']);
    assert.deepEqual(list.cards[0]!.noun, { one: 'factura', many: 'facturas' });
    assert.equal(list.cards[0]!.routineName, 'Auditoría de facturas');
    assert.equal(list.cards[0]!.projectPath, project);
    assert.equal(((await (await c.get(`/api/flows/cards?routine=${list.cards[0]!.routine}`)).json()) as { total: number }).total, 2);
    const [a, b] = list.cards;
    const one = (await (await c.get(`/api/flows/cards/${a!.id}`)).json()) as CardView & { decisions: unknown[] };
    assert.deepEqual([one.status, one.decisions], ['waiting', []]);
    assert.deepEqual(one.fields[0], { nombre: 'Diferencia', valor: 12 });

    // The document as it was reviewed: its bytes, and never a file that changed since then.
    const before = await readFile(join(project, 'entrada', 'f-002.txt'));
    const file = await c.get(`/api/flows/cards/${a!.id}/file`);
    assert.equal(file.status, 200);
    assert.equal(file.headers.get('content-type'), 'application/pdf');
    assert.deepEqual(Buffer.from(await file.arrayBuffer()), before);
    assert.equal(file.headers.get('x-content-type-options'), 'nosniff');
    // Bytes that are not a PDF never go out as one: a page or a Word file would not be the proof.
    const notPdf = await c.get(`/api/flows/cards/${b!.id}/file`);
    assert.equal(notPdf.status, 415);
    assert.deepEqual(await notPdf.json(), { error: 'file-not-pdf' });
    await writeFile(join(project, 'entrada', 'f-002.txt'), 'Factura 2\nBase: 999\nPedido: 102\n');
    const changedFile = await c.get(`/api/flows/cards/${a!.id}/file`);
    assert.equal(changedFile.status, 409);
    assert.deepEqual(await changedFile.json(), { error: 'file-changed' });
    await rm(join(project, 'entrada', 'f-002.txt'));
    const gone = await c.get(`/api/flows/cards/${a!.id}/file`);
    assert.equal(gone.status, 404);
    assert.deepEqual(await gone.json(), { error: 'file-missing' });

    assert.equal((await c.post(`/api/flows/cards/${a!.id}/answer`, { salida: 'no-es-una-salida' })).status, 400);
    const ok = await c.post(`/api/flows/cards/${a!.id}/answer`, { salida: 'aceptar', comment: 'conforme' });
    assert.equal(ok.status, 200);
    const answered = (await ok.json()) as CardView;
    assert.equal(answered.decision?.salida, 'aceptar');
    const again = await c.post(`/api/flows/cards/${a!.id}/answer`, { salida: 'pedir_correccion' });
    assert.equal(again.status, 409);
    assert.equal(((await again.json()) as { error: string }).error, 'already-decided');

    const changed = await c.post(`/api/flows/cards/${a!.id}/change`, { salida: 'pedir_correccion', replaces: answered.decision!.id });
    assert.equal(changed.status, 200);
    const stale = await c.post(`/api/flows/cards/${a!.id}/change`, { salida: 'aceptar', replaces: answered.decision!.id });
    assert.equal(stale.status, 409);
    assert.equal(((await stale.json()) as { error: string }).error, 'changed-elsewhere');
    assert.equal(((await (await c.get(`/api/flows/cards/${a!.id}`)).json()) as { decisions: unknown[] }).decisions.length, 2);

    assert.equal((await c.get('/api/flows/cards/knot-a-card')).status, 404);
    assert.equal((await c.get(`/api/flows/cards/k${'0'.repeat(40)}`)).status, 404);
    assert.equal((await c.post(`/api/flows/cards/${b!.id}/answer`, { salida: 'aceptar', extra: 1 })).status, 400);

    assert.equal((await c.post('/api/modules', { id: 'routines', on: false })).status, 200);
    const off = await c.post(`/api/flows/cards/${b!.id}/answer`, { salida: 'aceptar' });
    assert.equal(off.status, 404);
    assert.deepEqual(await off.json(), { error: 'module_disabled', module: 'routines' });
    assert.equal((await c.post('/api/modules', { id: 'routines', on: true })).status, 200);
    assert.equal((await c.post(`/api/flows/cards/${b!.id}/answer`, { salida: 'aceptar' })).status, 200);
  } finally {
    await raw.close();
    await c.app.close();
    await cleanup();
  }
});

test('the routes of flow cards: a request of another person finds none and answers none; without a store, 503', async () => {
  const call = async (routes: ReturnType<typeof flowRoutes>, method: string, path: string, params: Record<string, string> = {}, body: unknown = {}) => {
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
  const card = `k${'a'.repeat(40)}`;
  const nobody = flowRoutes({ cards: new FlowCards({ records: null }), owns: async () => false });
  assert.deepEqual(await call(nobody, 'GET', '/api/flows/cards'), { status: 200, body: { cards: [], total: 0 } });
  assert.equal((await call(nobody, 'GET', '/api/flows/cards/:id', { id: card })).status, 404);
  assert.equal((await call(nobody, 'POST', '/api/flows/cards/:id/answer', { id: card }, { salida: 'aceptar' })).status, 404);
  assert.equal((await call(nobody, 'POST', '/api/flows/cards/:id/change', { id: card }, { salida: 'aceptar', replaces: `${card}.1` })).status, 404);
  assert.equal((await call(nobody, 'GET', '/api/flows/cards/:id/file', { id: card })).status, 404);
  const noStore = flowRoutes({ cards: new FlowCards({ records: null }), owns: async () => true });
  assert.deepEqual(await call(noStore, 'GET', '/api/flows/cards'), { status: 503, body: { error: 'no-store' } });
  assert.deepEqual(await call(noStore, 'POST', '/api/flows/cards/:id/answer', { id: card }, { salida: 'aceptar' }), { status: 503, body: { error: 'no-store' } });
  assert.deepEqual(await call(noStore, 'GET', '/api/flows/cards/:id/file', { id: card }), { status: 503, body: { error: 'no-store' } });
});
