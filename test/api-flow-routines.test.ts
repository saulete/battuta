import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, readFile, realpath, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';
import { createApp } from '../src/wiring.ts';
import { FakeEngine } from '../src/engine/fake.ts';
import { RoutineSchema } from '../src/core/routine-schema.ts';
import { readDraft, type PythonRunner, type RunPorts } from '../src/core/flows/index.ts';
import type { FlowProposalView, FlowRoutineView, StepCoverage } from '../src/shared/api.ts';
import { tempDir } from './helpers.ts';
import { until } from './until.ts';
import { fakePython } from './support/flows.ts';
import { addInvoices, stateAi, stateScripts, writeStateFlow } from './support/flows-state.ts';

/**
 * A routine of type `flow` through Battuta's API (plan of Flujos, P8a): the card the server builds,
 * «Crear» refused with another fingerprint or without the box where the steps are not fully enclosed,
 * «Lanzar ahora» over the stored copy, a version accepted with more enclosure than the computer has
 * now, deleting with cards waiting, the Rutinas module, a Battuta from before, a project with no git
 * and one brought from elsewhere. Python and the model are played (`flowTest`); the store is real.
 */

const MODEL = 'fake/flash';
const ALL = [1, 2, 3, 4, 5, 6];

async function project(dir: string, name = 'oficina'): Promise<string> {
  const root = join(dir, name);
  await mkdir(root, { recursive: true });
  await writeStateFlow(root);
  await addInvoices(root, ALL);
  return realpath(root);
}

/** A Battuta over `home`, with a proposal of the flow of `root` waiting, as propose_routine leaves it. */
async function open(dir: string, root: string, o: { coverage: { now: StepCoverage }; ports?: (p: RunPorts) => { python: PythonRunner; ai: ReturnType<typeof stateAi> }; routines?: unknown; keep?: boolean } ) {
  const home = join(dir, 'home');
  await mkdir(home, { recursive: true });
  if (!o.keep) {
    const read = await readDraft(root, 'facturas', MODEL, []);
    assert.ok(read.ok);
    await writeFile(join(home, 'routines.json'), JSON.stringify(o.routines ?? {
      version: 1, routines: [], runs: [],
      proposals: [{ id: 'p-flow', sessionId: 's-proposer', projectPath: root, createdAt: 1, flowPrint: read.draft.print, draft: { name: 'Auditoría de facturas', kind: 'flow', flujo: 'facturas', schedule: '0 8 * * *', model: MODEL } }],
    }));
  }
  const app = await createApp({
    env: { HOME: join(dir, 'user'), BATTUTA_HOME: home, CLAUDE_CONFIG_DIR: join(dir, 'claude'), PATH: process.env.PATH, BATTUTA_SECRETS: 'env', LANG: 'es_ES.UTF-8' },
    port: 0, webRoot: dir, engine: new FakeEngine(),
    flowTest: { coverage: async () => o.coverage.now, recentMs: 0, ports: o.ports ?? (() => ({ python: fakePython(stateScripts), ai: stateAi() })) },
  });
  const base = `http://127.0.0.1:${app.port}`;
  const { code } = (await (await fetch(`${base}/api/open-code`, { method: 'POST', headers: { 'x-battuta-token': app.token, 'content-type': 'application/json' }, body: '{}' })).json()) as { code: string };
  const { session } = (await (await fetch(`${base}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code }) })).json()) as { session: string };
  const h = { 'x-battuta-session': session, 'content-type': 'application/json' };
  const post = (path: string, body: unknown = {}) => fetch(`${base}${path}`, { method: 'POST', headers: h, body: JSON.stringify(body) });
  const get = (path: string) => fetch(`${base}${path}`, { headers: h });
  const routines = async () => (await (await get('/api/routines')).json()) as { routines: { id: string; kind: string; flow?: { name: string; version: string }; runs: { id: string; status: string; error?: string }[] }[]; proposals: { id: string }[] };
  return { app, home, post, get, routines };
}

const lastRun = async (c: Awaited<ReturnType<typeof open>>, id: string) => {
  await until(async () => (await c.routines()).routines.find((r) => r.id === id)?.runs.at(-1)?.status !== 'running', 'the run ends');
  return (await c.routines()).routines.find((r) => r.id === id)!.runs.at(-1)!;
};

test('a flow routine by the API, in a project without git: the card, «Crear» only with the print shown and the box, «Lanzar ahora», the enclosure lost', async () => {
  const { dir, cleanup } = await tempDir();
  const coverage = { now: 'partial' as StepCoverage };
  const root = await project(dir);
  assert.equal(existsSync(join(root, '.git')), false, 'no git: the draft is a folder of the project');
  const c = await open(dir, root, { coverage });
  try {
    // The card, as the server builds it.
    const card = (await (await c.get('/api/routines/proposals/p-flow/flow')).json()) as FlowProposalView;
    assert.equal(card.flow, 'facturas');
    assert.deepEqual(card.steps.map((s) => s.kind), ['ai', 'code', 'ai', 'approval', 'code']);
    assert.equal(card.steps[0]!.ai?.model, MODEL);
    assert.deepEqual([card.enclosure.coverage, card.enclosure.needsConfirmation, card.enclosure.shared], ['partial', true, undefined]);
    assert.equal(card.changedSinceProposed, false);
    assert.equal(card.examples, null, 'no examples: the card says it');
    assert.ok(card.examplesProblem);

    // «Probar» runs in the proposal's session: with it closed or gone the card is told so, not left waiting for a trial that never comes.
    const tried = await c.post('/api/routines/proposals/p-flow/flow/try');
    assert.deepEqual([tried.status, ((await tried.json()) as { error: string }).error], [409, 'session-closed']);

    // Another fingerprint: refused with the card as it is now.
    const wrong = await c.post('/api/routines/proposals/p-flow/accept', { flowPrint: 'a'.repeat(64), confirm: true });
    assert.equal(wrong.status, 409);
    const refused = (await wrong.json()) as { error: string; card: FlowProposalView };
    assert.equal(refused.error, 'flow-changed');
    assert.equal(refused.card.print, card.print);
    // The fingerprint of the examples too: this card showed none, so one sent is not what it showed.
    assert.equal((await c.post('/api/routines/proposals/p-flow/accept', { flowPrint: card.print, examplesPrint: 'e'.repeat(64), confirm: true })).status, 409);
    // No print at all, or no box where the steps are enclosed only in part: refused by the server.
    assert.equal((await c.post('/api/routines/proposals/p-flow/accept', {})).status, 400);
    const unboxed = await c.post('/api/routines/proposals/p-flow/accept', { flowPrint: card.print });
    assert.equal(unboxed.status, 400);
    assert.equal(((await unboxed.json()) as { error: string }).error, 'needs-confirmation');
    assert.equal((await c.routines()).routines.length, 0, 'nothing created');
    assert.equal((await c.routines()).proposals.length, 1, 'the proposal still waits on its card');

    // With the box: a routine of type flow, its version kept as accepted in part.
    const made = await c.post('/api/routines/proposals/p-flow/accept', { flowPrint: card.print, confirm: true, notify: 'files' });
    assert.equal(made.status, 200, await made.clone().text());
    const r = (await made.json()) as { id: string; kind: string; flow: { name: string; version: string } };
    assert.equal(r.kind, 'flow');
    assert.deepEqual(r.flow, { name: 'facturas', version: card.print });
    const view = (await (await c.get(`/api/routines/${r.id}/flow`)).json()) as FlowRoutineView;
    assert.deepEqual([view.acceptance, view.runs, view.draftChanged], ['partial', 'ok', false]);
    assert.equal(view.steps.length, 5);

    // «Memoria del flujo»: empty until a round ends well; «Empezar de cero» keeps a version, and «Volver» has nothing before the first.
    const memoryOf = async () => (await (await c.get(`/api/routines/${r.id}/flow/memory`)).json()) as { estado: object; at: number | null; canGoBack: boolean };
    assert.deepEqual(await memoryOf(), { estado: {}, at: null, canGoBack: false });
    const reset = await c.post(`/api/routines/${r.id}/flow/memory/reset`);
    assert.equal(reset.status, 200);
    const afterReset = (await reset.json()) as { estado: object; at: number | null; canGoBack: boolean };
    assert.deepEqual([afterReset.estado, typeof afterReset.at, afterReset.canGoBack], [{}, 'number', false]);
    assert.equal((await c.post(`/api/routines/${r.id}/flow/memory/back`)).status, 409, 'nothing before the first version');

    // «Lanzar ahora»: the run of the stored copy, with its cards in Te toca.
    assert.equal((await c.post(`/api/routines/${r.id}/run`)).status, 200);
    const run = await lastRun(c, r.id);
    assert.equal(run.status, 'ok', run.error);
    const cards = (await (await c.get(`/api/flows/cards?routine=${r.id}`)).json()) as { total: number };
    assert.equal(cards.total, 3, 'the three invoices that do not fit (2, 4 and 5) wait for a click');

    // The draft changes in the project: the routine keeps running its copy, and its sheet says so.
    await writeFile(join(root, '.battuta-project', 'flujos', 'facturas', 'comparar.py'), 'print("otra")\n');
    assert.equal(((await (await c.get(`/api/routines/${r.id}/flow`)).json()) as FlowRoutineView).draftChanged, true, '«hay cambios sin publicar»');

    // This computer encloses less now: the run does not start, and the box is asked again for it.
    coverage.now = 'none';
    assert.equal(((await (await c.get(`/api/routines/${r.id}/flow`)).json()) as FlowRoutineView).runs, 'needs-confirmation');
    assert.equal((await c.post(`/api/routines/${r.id}/run`)).status, 200);
    const lost = await lastRun(c, r.id);
    assert.deepEqual([lost.status, lost.error], ['failed', 'enclosure-lost']);
    assert.equal((await c.post(`/api/routines/${r.id}/flow/confirm`, { print: 'b'.repeat(64), confirm: true })).status, 409, 'only for the version it names');
    assert.equal((await c.post(`/api/routines/${r.id}/flow/confirm`, { print: card.print, confirm: true })).status, 204);
    const confirmed = (await (await c.get(`/api/routines/${r.id}/flow`)).json()) as FlowRoutineView;
    assert.deepEqual([confirmed.acceptance, confirmed.runs], ['confirmed', 'ok']);
    assert.equal((await c.post(`/api/routines/${r.id}/run`)).status, 200);
    assert.equal((await lastRun(c, r.id)).status, 'ok');

    // Deleting it with invoices waiting: said first, then its cards close; «Deshacer» opens them again.
    const asked = await c.post(`/api/routines/${r.id}/remove`);
    assert.equal(asked.status, 409);
    assert.deepEqual(await asked.json(), { error: 'cards-waiting', waiting: 3 });
    const removed = await c.post(`/api/routines/${r.id}/remove`, { waiting: 3 });
    assert.equal(removed.status, 200);
    assert.deepEqual(await removed.json(), { closed: 3 });
    assert.equal(((await (await c.get('/api/flows/cards')).json()) as { total: number }).total, 0);
    assert.equal((await c.post(`/api/routines/${r.id}/restore`)).status, 204);
    assert.equal(((await (await c.get('/api/flows/cards')).json()) as { total: number }).total, 3, 'the cases are not left without anyone looking');
  } finally {
    await c.app.close();
    await cleanup();
  }
});

test('Battuta closing in the middle of a run: the next start takes it up and ends it, with no case twice', async () => {
  const { dir, cleanup } = await tempDir();
  const coverage = { now: 'full' as StepCoverage };
  const root = await project(dir);
  // The first Battuta's comparar waits on the fourth invoice until Battuta closes (its run's signal).
  const base = fakePython(stateScripts);
  let reached = false;
  const slow = (p: RunPorts) => ({
    ai: stateAi(),
    python: (async (req) => {
      if (req.step.id === 'comparar' && (req.input.entrada.caso as { nombre?: string } | undefined)?.nombre === 'f-004.txt') {
        reached = true;
        await new Promise<void>((resolve) => { if (p.signal.aborted) resolve(); else p.signal.addEventListener('abort', () => resolve(), { once: true }); });
        return { ok: false, error: 'cancelled: the step was stopped' };
      }
      return base(req);
    }) as PythonRunner,
  });
  let c = await open(dir, root, { coverage, ports: slow });
  let id = '';
  try {
    const card = (await (await c.get('/api/routines/proposals/p-flow/flow')).json()) as FlowProposalView;
    id = ((await (await c.post('/api/routines/proposals/p-flow/accept', { flowPrint: card.print })).json()) as { id: string }).id;
    assert.equal((await c.post(`/api/routines/${id}/run`)).status, 200);
    await until(() => reached, 'the run reaches the fourth invoice');
  } finally {
    await c.app.close();
  }
  const saved = JSON.parse(await readFile(join(c.home, 'routines.json'), 'utf8')) as { runs: { routineId: string; status: string }[] };
  assert.deepEqual(saved.runs.filter((r) => r.routineId === id).map((r) => r.status), ['running'], 'left open by the close');
  c = await open(dir, root, { coverage, keep: true });
  try {
    const run = await lastRun(c, id);
    assert.equal(run.status, 'ok', `taken up at start, not at the clock: ${run.error ?? ''}`);
    const cards = (await (await c.get(`/api/flows/cards?routine=${id}`)).json()) as { total: number };
    assert.equal(cards.total, 3, 'no card twice');
  } finally {
    await c.app.close();
    await cleanup();
  }
});

test('two runs of a flow routine at once are impossible: «Lanzar ahora» while one goes asks first, and insisting fails as busy', async () => {
  const { dir, cleanup } = await tempDir();
  const root = await project(dir);
  // The first run's comparar waits on the first invoice until the test lets it go.
  const base = fakePython(stateScripts);
  let reached = false;
  let release = () => {};
  const gate = new Promise<void>((resolve) => { release = resolve; });
  const slow = () => ({
    ai: stateAi(),
    python: (async (req) => {
      if (req.step.id === 'comparar' && !reached) { reached = true; await gate; }
      return base(req);
    }) as PythonRunner,
  });
  const c = await open(dir, root, { coverage: { now: 'full' }, ports: slow });
  try {
    const card = (await (await c.get('/api/routines/proposals/p-flow/flow')).json()) as FlowProposalView;
    const id = ((await (await c.post('/api/routines/proposals/p-flow/accept', { flowPrint: card.print })).json()) as { id: string }).id;
    assert.equal((await c.post(`/api/routines/${id}/run`)).status, 200);
    await until(() => reached, 'the first run is in its first invoice');
    const first = (await c.routines()).routines.find((r) => r.id === id)!.runs.at(-1)!;
    // Again, as another tab or the clock would: asked first.
    const again = await c.post(`/api/routines/${id}/run`);
    assert.deepEqual([again.status, ((await again.json()) as { error: string }).error], [409, 'running']);
    // Insisting («¿Lanzar otra a la vez?»): its row fails as busy, and nothing of it runs.
    assert.equal((await c.post(`/api/routines/${id}/run`, { force: true })).status, 200);
    await until(async () => (await c.routines()).routines.find((r) => r.id === id)!.runs.at(-1)!.status !== 'running', 'the second row ends');
    const second = (await c.routines()).routines.find((r) => r.id === id)!.runs.at(-1)!;
    assert.notEqual(second.id, first.id);
    assert.deepEqual([second.status, second.error], ['failed', 'busy']);
    release();
    await until(async () => (await c.routines()).routines.find((r) => r.id === id)!.runs.find((r) => r.id === first.id)!.status === 'ok', 'the first run ends well');
    const kept = (await (await c.get(`/api/flows/routines/${id}/runs`)).json()) as { runs: { id: string }[] };
    assert.deepEqual(kept.runs.map((r) => r.id), [first.id], 'one run in the store, the first');
    assert.equal(((await (await c.get(`/api/flows/cards?routine=${id}`)).json()) as { total: number }).total, 3, 'no card twice');
  } finally {
    release();
    await c.app.close();
    await cleanup();
  }
});

test('the Rutinas module off: no card, no «Crear», no run, and nothing taken up at start', async () => {
  const { dir, cleanup } = await tempDir();
  const root = await project(dir);
  const c = await open(dir, root, { coverage: { now: 'full' } });
  try {
    const card = (await (await c.get('/api/routines/proposals/p-flow/flow')).json()) as FlowProposalView;
    const id = ((await (await c.post('/api/routines/proposals/p-flow/accept', { flowPrint: card.print })).json()) as { id: string }).id;
    assert.equal((await c.post('/api/modules', { id: 'routines', on: false })).status, 200);
    for (const res of [await c.get(`/api/routines/${id}/flow`), await c.post(`/api/routines/${id}/run`), await c.get('/api/routines/proposals/p-flow/flow')]) {
      assert.ok([403, 404].includes(res.status), `module off: ${res.status}`);
    }
    assert.deepEqual((await c.routines()).routines.flatMap((r) => r.runs), []);
  } finally {
    await c.app.close();
    await cleanup();
  }
});

test('a Battuta from before sets a flow routine aside without losing it, and this one brings it back with its version', async () => {
  const { dir, cleanup } = await tempDir();
  const root = await project(dir);
  const routine = { id: 'r-old', name: 'Auditoría de facturas', projectPath: root, kind: 'flow', flow: { name: 'facturas', version: 'c'.repeat(64) }, schedule: '0 8 * * *', missed: 'once', notify: 'files', paused: false, createdAt: 1, lastCheck: 1 };
  // What a Battuta that knows only `ai` and `script` does with it: it does not fit, so it is kept aside.
  const older = RoutineSchema.extend({ kind: z.enum(['ai', 'script']) });
  assert.equal(older.safeParse(routine).success, false);
  const c = await open(dir, root, { coverage: { now: 'full' }, routines: { version: 1, routines: [], runs: [], proposals: [], broken: [{ kind: 'routine', entry: routine }] } });
  try {
    const back = (await c.routines()).routines.find((r) => r.id === 'r-old');
    assert.ok(back, 'back on updating');
    assert.deepEqual([back.kind, back.flow?.name], ['flow', 'facturas']);
  } finally {
    await c.app.close();
    await cleanup();
  }
});

test('a project brought from elsewhere with a flow in it: drafts only, never a routine on, and nothing runs at start or on the clock', async () => {
  const { dir, cleanup } = await tempDir();
  const root = await project(dir, 'traido');
  const c = await open(dir, root, { coverage: { now: 'full' }, routines: { version: 1, routines: [], runs: [], proposals: [] } });
  try {
    await c.app.routines.tick();
    assert.deepEqual((await c.routines()).routines, []);
    assert.equal(((await (await c.get('/api/flows/cards')).json()) as { total: number }).total, 0);
    assert.ok(existsSync(join(root, '.battuta-project', 'flujos', 'facturas', 'flujo.json')), 'the draft is there, untouched');
  } finally {
    await c.app.close();
    await cleanup();
  }
});

test('a run that leaves cases waiting says so: «Te toca» learns of them without a reload', async () => {
  const { dir, cleanup } = await tempDir();
  const root = await project(dir);
  const c = await open(dir, root, { coverage: { now: 'full' } });
  const announced: unknown[] = [];
  const off = c.app.hub.subscribe((e) => { if (e.type === 'flow-cards') announced.push(e.data); });
  try {
    const card = (await (await c.get('/api/routines/proposals/p-flow/flow')).json()) as FlowProposalView;
    const id = ((await (await c.post('/api/routines/proposals/p-flow/accept', { flowPrint: card.print })).json()) as { id: string }).id;
    assert.deepEqual(announced, [], 'nothing waits yet');
    assert.equal((await c.post(`/api/routines/${id}/run`)).status, 200);
    await lastRun(c, id);
    assert.ok(announced.length > 0, 'the cards the run left waiting are announced');
    assert.ok(announced.every((data) => JSON.stringify(data) === '{}'), 'no payload: the page reads the cards');
    const cards = (await (await c.get(`/api/flows/cards?routine=${id}`)).json()) as { total: number };
    assert.equal(cards.total, 3, 'what «Te toca» reads when the event arrives');
  } finally {
    off();
    await c.app.close();
    await cleanup();
  }
});
