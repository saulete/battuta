import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cp, mkdir, readFile, realpath, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createApp } from '../src/wiring.ts';
import { FakeEngine } from '../src/engine/fake.ts';
import { readDraft } from '../src/core/flows/index.ts';
import type { FlowProposalView, FlowRoutineView } from '../src/shared/api.ts';
import { tempDir } from './helpers.ts';
import { until } from './until.ts';
import { fakeAi, fakePython, writeFlow } from './support/flows.ts';
import { stateAi } from './support/flows-state.ts';

/**
 * The model of an AI step, chosen on its card (plan of Flujos, tanda 3), by the API: `modelo` written
 * on that step of the version that runs and taken out with «Por defecto»; another version of the same
 * flow, with the same acceptance and the places and brakes the person chose, kept whole or not at all.
 * A reference that is not a model's, a step that is not there or not AI, and another person change
 * nothing; «Por defecto» leaves the step with the routine's model, which is what its run reads.
 */

const FIXTURE = fileURLToPath(new URL('./fixtures/flows/escaneados/', import.meta.url));
const MODEL = 'fake/flash';
/** The routine's own model, another one: «Por defecto» on a step is this one. */
const ROUTINE_MODEL = 'fake/routine';

type App = Awaited<ReturnType<typeof createApp>>;

/** A project with the scanned-documents flow, a proposal of it, and the routine accepted with its places and one brake off. */
async function setUp() {
  const { dir, cleanup } = await tempDir();
  const root = join(dir, 'oficina');
  await cp(FIXTURE, join(root, '.battuta-project', 'flujos', 'escaneados'), { recursive: true });
  const real = await realpath(root);
  const chosen = join(await realpath(dir), 'elegidas');
  for (const f of ['escaner', 'ordenados']) await mkdir(join(chosen, f), { recursive: true });
  const home = join(dir, 'home');
  await mkdir(home, { recursive: true });
  const read = await readDraft(real, 'escaneados', MODEL, []);
  assert.ok(read.ok, read.ok ? '' : JSON.stringify(read.errors));
  await writeFile(join(home, 'routines.json'), JSON.stringify({
    version: 1, runs: [], routines: [],
    proposals: [{ id: 'p-esc', sessionId: 's-proposer', projectPath: real, createdAt: 1, flowPrint: read.draft.print, draft: { name: 'Ordenar escaneados', kind: 'flow', flujo: 'escaneados', schedule: '0 8 * * 1', model: MODEL } }],
  }));
  const app = await createApp({
    env: { HOME: join(dir, 'user'), BATTUTA_HOME: home, CLAUDE_CONFIG_DIR: join(dir, 'claude'), PATH: process.env.PATH, BATTUTA_SECRETS: 'env', LANG: 'es_ES.UTF-8' },
    port: 0, webRoot: dir, engine: new FakeEngine(),
    flowTest: { coverage: async () => 'full', recentMs: 0, ports: () => ({ python: fakePython({}), ai: stateAi() }) },
  });
  const base = `http://127.0.0.1:${app.port}`;
  const { code } = (await (await fetch(`${base}/api/open-code`, { method: 'POST', headers: { 'x-battuta-token': app.token, 'content-type': 'application/json' }, body: '{}' })).json()) as { code: string };
  const { session } = (await (await fetch(`${base}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code }) })).json()) as { session: string };
  const h = { 'x-battuta-session': session, 'content-type': 'application/json' };
  const post = (path: string, body: unknown = {}) => fetch(`${base}${path}`, { method: 'POST', headers: h, body: JSON.stringify(body) });
  const get = (path: string) => fetch(`${base}${path}`, { headers: h });

  const card = (await (await get('/api/routines/proposals/p-esc/flow')).json()) as FlowProposalView;
  const made = await post('/api/routines/proposals/p-esc/accept', {
    flowPrint: card.print, examplesPrint: card.examples!.print,
    flowInputs: { entrada: join(chosen, 'escaner') }, flowOutput: join(chosen, 'ordenados'), flowAllow: { noTops: true },
  });
  assert.equal(made.status, 200, await made.clone().text());
  const { id } = (await made.json()) as { id: string };
  const before = (await (await get(`/api/routines/${id}/flow`)).json()) as FlowRoutineView;
  const setModel = (model: string | null, stepId = 'clasificar', routine = id) => post(`/api/routines/${routine}/flow/steps/${stepId}/model`, { model });
  const flow = async () => (await (await get(`/api/routines/${id}/flow`)).json()) as FlowRoutineView;
  return { app, cleanup, home, post, get, id, before, setModel, flow };
}

/** The routine's saved record, as `routines.json` keeps it. */
async function keptRoutine(home: string, id: string): Promise<{ model?: string; flow?: { version: string; inputs?: Record<string, { path: string }>; output?: { path: string }; allow?: unknown } }> {
  const kept = JSON.parse(await readFile(join(home, 'routines.json'), 'utf8')) as { routines: { id: string; model?: string; flow?: { version: string; inputs?: Record<string, { path: string }>; output?: { path: string }; allow?: unknown } }[] };
  return kept.routines.find((r) => r.id === id)!;
}

test('the model of an AI step: another version of the same flow, checked whole, with the places and brakes still the person\'s', async () => {
  const c = await setUp();
  try {
    const step = c.before.steps.find((s) => s.id === 'clasificar')!;
    assert.equal(step.kind, 'ai');
    assert.equal(step.ai?.own ?? null, null, 'the step says no model of its own');
    assert.equal(step.ai?.model, MODEL, 'it runs the model of the version that was accepted');
    assert.equal(c.before.chosen?.allow?.noTops, true, 'the routine leaves files without tops, as the person chose');

    // A reference that is not a model's: nothing kept, the same version.
    assert.equal((await c.setModel('no-model-ref')).status, 400);
    assert.equal((await c.flow()).print, c.before.print, 'a refused model keeps nothing');
    // A step that is not AI, and one the flow does not have: not found, and nothing changes.
    assert.equal((await c.setModel('deepseek/deepseek-chat', 'guardar')).status, 404, 'leaving the case has no model');
    assert.equal((await c.setModel('deepseek/deepseek-chat', 'nadie')).status, 404);
    assert.equal((await c.setModel('deepseek/deepseek-chat', 'clasificar', 'nadie')).status, 404, 'no routine');

    const changed = await c.setModel('deepseek/deepseek-chat');
    assert.equal(changed.status, 200, await changed.clone().text());
    const view = (await changed.json()) as FlowRoutineView;
    const own = view.steps.find((s) => s.id === 'clasificar')!;
    assert.equal(own.ai?.own, 'deepseek/deepseek-chat', 'the step says its own model now');
    assert.equal(own.ai?.model, 'deepseek/deepseek-chat');
    assert.equal(own.ai?.service?.name, 'deepseek', 'and where the text goes, as the card says');
    assert.notEqual(view.print, c.before.print, 'another version');
    assert.equal(view.acceptance, c.before.acceptance, 'with the same acceptance');
    assert.equal(view.enclosure.hasCode, true, 'the code steps are still the same ones');
    // The places and the brakes the person chose stay: update writes the whole flow, so they go back whole.
    assert.deepEqual(view.chosen?.inputs, c.before.chosen?.inputs, 'what it reads stays');
    assert.equal(view.chosen?.output, c.before.chosen?.output, 'where it leaves files stays');
    assert.equal(view.chosen?.allow?.noTops, true, 'and the brake the person turned off stays off');
    // Read again, and the routine names the new version: it is what its next run reads.
    assert.equal((await c.flow()).print, view.print);
    const kept = await keptRoutine(c.home, c.id);
    assert.equal(kept.flow!.version, view.print);
    assert.deepEqual(kept.flow!.inputs, { entrada: { path: c.before.chosen!.inputs![0]!.path } }, 'the routine keeps what it reads');
    assert.equal(kept.flow!.output?.path, view.chosen?.output, 'and where it leaves files');
    assert.deepEqual(kept.flow!.allow, { noTops: true }, 'and its brakes');
  } finally {
    await c.app.close();
    await c.cleanup();
  }
});

test('«Por defecto» takes modelo out: the step runs the routine\'s model, and the places stay', async () => {
  const c = await setUp();
  try {
    // The routine's own model, which a step that says none runs.
    const set = await c.post(`/api/routines/${c.id}`, { model: ROUTINE_MODEL });
    assert.equal(set.status, 204, await set.clone().text());
    const picked = await c.setModel('deepseek/deepseek-chat');
    assert.equal(picked.status, 200, await picked.clone().text());
    const view = (await picked.json()) as FlowRoutineView;
    assert.equal(view.defaultModel, ROUTINE_MODEL, 'the routine says which model «Por defecto» is');

    const cleared = await c.setModel(null);
    assert.equal(cleared.status, 200, await cleared.clone().text());
    const back = (await cleared.json()) as FlowRoutineView;
    const plain = back.steps.find((s) => s.id === 'clasificar')!;
    assert.equal(plain.ai?.own ?? null, null, '«Por defecto» takes modelo out');
    assert.equal(plain.ai?.model, ROUTINE_MODEL, 'and the step runs the routine\'s model again, as the run reads it');
    assert.notEqual(back.print, view.print, 'the step\'s file changed, so it is another version');
    assert.equal(back.enclosure.hasCode, true, 'nothing of the flow changed but that step');
    // The places and brakes are still the person's, through both versions.
    assert.deepEqual(back.chosen?.inputs, c.before.chosen?.inputs);
    assert.equal(back.chosen?.output, c.before.chosen?.output);
    assert.equal(back.chosen?.allow?.noTops, true);
    const kept = await keptRoutine(c.home, c.id);
    assert.equal(kept.model, ROUTINE_MODEL);
    assert.deepEqual(kept.flow!.inputs, { entrada: { path: c.before.chosen!.inputs![0]!.path } });
    assert.equal(kept.flow!.output?.path, c.before.chosen?.output);
    assert.deepEqual(kept.flow!.allow, { noTops: true });
  } finally {
    await c.app.close();
    await c.cleanup();
  }
});

test('a model of another assistant, on a routine of Claude Code: kept, not moving its assistant, and the run asks with it', async () => {
  const { dir, cleanup } = await tempDir();
  const root = join(dir, 'oficina');
  await mkdir(join(root, 'entrada'), { recursive: true });
  await writeFile(join(root, 'entrada', 'nota.txt'), 'hola\n');
  const real = await realpath(root);
  const definition = {
    version: 1,
    casos: { carpeta: 'entrada', patron: '*.txt', nombre: { uno: 'nota', varios: 'notas' } },
    pasos: [{ id: 'leer', tipo: 'ia', modo: 'leer', instrucciones: 'leer.md', esquema: 'leer.schema.json', explica: 'Lee la nota.' }],
    resultado: { texto: 'leer.texto' },
  };
  await writeFlow(real, 'notas', definition, {
    'leer.md': 'Devuelve el texto de la nota.\n',
    'leer.schema.json': JSON.stringify({ type: 'object', properties: { texto: { type: 'string' } }, required: ['texto'], additionalProperties: false }),
  });
  const read = await readDraft(real, 'notas', MODEL, []);
  assert.ok(read.ok, read.ok ? '' : JSON.stringify(read.errors));
  const home = join(dir, 'home');
  await mkdir(home, { recursive: true });
  await writeFile(join(home, 'routines.json'), JSON.stringify({
    version: 1, runs: [], routines: [],
    proposals: [{ id: 'p-notas', sessionId: 's-proposer', projectPath: real, createdAt: 1, flowPrint: read.draft.print, draft: { name: 'Leer notas', kind: 'flow', flujo: 'notas', schedule: '0 8 * * 1', model: MODEL } }],
  }));
  /** What each AI step was asked with: the short question's own model, from the version that runs. */
  const seen: (string | null)[] = [];
  const app: App = await createApp({
    env: { HOME: join(dir, 'user'), BATTUTA_HOME: home, CLAUDE_CONFIG_DIR: join(dir, 'claude'), PATH: process.env.PATH, BATTUTA_SECRETS: 'env', LANG: 'es_ES.UTF-8' },
    port: 0, webRoot: dir, engine: new FakeEngine(),
    flowTest: {
      coverage: async () => 'full', recentMs: 0,
      ports: () => ({ python: fakePython({}), ai: fakeAi((req) => { seen.push(req.model); return { texto: 'hola' }; }) }),
    },
  });
  const base = `http://127.0.0.1:${app.port}`;
  try {
    const { code } = (await (await fetch(`${base}/api/open-code`, { method: 'POST', headers: { 'x-battuta-token': app.token, 'content-type': 'application/json' }, body: '{}' })).json()) as { code: string };
    const { session } = (await (await fetch(`${base}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code }) })).json()) as { session: string };
    const h = { 'x-battuta-session': session, 'content-type': 'application/json' };
    const post = (path: string, body: unknown = {}) => fetch(`${base}${path}`, { method: 'POST', headers: h, body: JSON.stringify(body) });
    const get = (path: string) => fetch(`${base}${path}`, { headers: h });
    const card = (await (await get('/api/routines/proposals/p-notas/flow')).json()) as FlowProposalView;
    const made = await post('/api/routines/proposals/p-notas/accept', { flowPrint: card.print });
    assert.equal(made.status, 200, await made.clone().text());
    const { id } = (await made.json()) as { id: string };
    // A routine of Claude Code, as the person set it in Ajustes.
    assert.equal((await post(`/api/routines/${id}`, { assistant: 'claude-code' })).status, 204);
    type Listed = { routines: { id: string; assistant?: string; runs: { status: string }[] }[] };
    const routines = async () => (await (await get('/api/routines')).json()) as Listed;
    // Claude Code is saved as no assistant, as the rest of the records from before: it is Claude Code's.
    const assistantOf = async () => (await routines()).routines.find((r) => r.id === id)?.assistant ?? 'claude-code';
    assert.equal(await assistantOf(), 'claude-code');

    // A model that only OpenCode serves, chosen on the step of a Claude Code routine.
    const picked = await post(`/api/routines/${id}/flow/steps/leer/model`, { model: 'opencode/big-pickle' });
    assert.equal(picked.status, 200, await picked.clone().text());
    const view = (await picked.json()) as FlowRoutineView;
    const step = view.steps.find((s) => s.id === 'leer')!;
    assert.equal(step.ai?.own, 'opencode/big-pickle');
    assert.equal(step.ai?.model, 'opencode/big-pickle');
    assert.equal(await assistantOf(), 'claude-code', 'choosing the model does not move the routine\'s assistant');

    // The run reads the version's models for the short question: the one chosen, whatever the assistant.
    assert.equal((await post(`/api/routines/${id}/run`)).status, 200);
    await until(async () => (await routines()).routines.find((r) => r.id === id)!.runs.at(-1)?.status !== 'running', 'the run ends');
    assert.equal((await routines()).routines.find((r) => r.id === id)!.runs.at(-1)?.status, 'ok');
    assert.deepEqual(seen, ['opencode/big-pickle']);
  } finally {
    await app.close();
    await cleanup();
  }
});
