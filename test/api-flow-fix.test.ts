import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, readFile, realpath, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createApp } from '../src/wiring.ts';
import { FakeEngine } from '../src/engine/fake.ts';
import { readDraft } from '../src/core/flows/index.ts';
import { RUN_CLOSE, RUN_OPEN, shownUserText } from '../src/shared/builder-text.ts';
import type { FlowProposalView } from '../src/shared/api.ts';
import { tempDir } from './helpers.ts';
import { until } from './until.ts';
import { fakePython, type FakeScript } from './support/flows.ts';
import { addInvoices, stateAi, stateScripts, writeStateFlow } from './support/flows-state.ts';

/**
 * «Arreglarla», «Editar con IA» and «Buscar mejoras» on a routine with steps (plan of Flujos, second
 * part, C6), through Battuta's API: each opens a session in the project with the flow's context (the
 * version that runs, its flujo.json, the run, its failed cases and their step) and asks for the new
 * version with `replaces`; the run remembers the session that fixes it; the same step failing the
 * same way in two runs is said; and the change of an AI routine never opens for a flow. Python and the
 * model are played: invoice 2 always fails in «comparar».
 */

const MODEL = 'fake/flash';
const FAIL = 'leyó «1.284,10 €» como 1,28 €';
const scripts: Record<string, FakeScript> = {
  ...stateScripts,
  comparar: (x) => {
    if ((x.entrada as { pasos: { leer: { numero: string } } }).pasos.leer.numero === '2') throw new Error(FAIL);
    return stateScripts.comparar!(x);
  },
};

async function setUp(dir: string) {
  const root = join(dir, 'oficina');
  await mkdir(root, { recursive: true });
  await writeStateFlow(root);
  await addInvoices(root, [1, 2, 3]);
  const real = await realpath(root);
  const read = await readDraft(real, 'facturas', MODEL, []);
  assert.ok(read.ok);
  const home = join(dir, 'home');
  await mkdir(home, { recursive: true });
  const ai = { id: 'r-ai', name: 'Informe', kind: 'ai', projectPath: real, prompt: 'Resume.', schedule: '0 8 * * *', createdAt: 1, lastCheck: 1 };
  await writeFile(join(home, 'routines.json'), JSON.stringify({
    version: 1, routines: [ai], runs: [],
    proposals: [{ id: 'p-flow', sessionId: 's-proposer', projectPath: real, createdAt: 1, flowPrint: read.draft.print, draft: { name: 'Auditoría de facturas', kind: 'flow', flujo: 'facturas', schedule: '0 8 * * *', model: MODEL } }],
  }));
  const engine = new FakeEngine();
  const app = await createApp({
    env: { HOME: join(dir, 'user'), BATTUTA_HOME: home, CLAUDE_CONFIG_DIR: join(dir, 'claude'), PATH: process.env.PATH, BATTUTA_SECRETS: 'env', LANG: 'es_ES.UTF-8' },
    port: 0, webRoot: dir, engine,
    flowTest: { coverage: async () => 'full', recentMs: 0, ports: () => ({ python: fakePython(scripts), ai: stateAi() }) },
  });
  const base = `http://127.0.0.1:${app.port}`;
  const { code } = (await (await fetch(`${base}/api/open-code`, { method: 'POST', headers: { 'x-battuta-token': app.token, 'content-type': 'application/json' }, body: '{}' })).json()) as { code: string };
  const { session } = (await (await fetch(`${base}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code }) })).json()) as { session: string };
  const h = { 'x-battuta-session': session, 'content-type': 'application/json' };
  const post = (p: string, b: unknown = {}) => fetch(`${base}${p}`, { method: 'POST', headers: h, body: JSON.stringify(b) });
  const get = (p: string) => fetch(`${base}${p}`, { headers: h });
  type Listed = { routines: { id: string; kind: string; runs: { id: string; status: string; fix?: { sessionId: string } }[] }[] };
  const routines = async () => (await (await get('/api/routines')).json()) as Listed;
  const received = async (id: string) => {
    await until(() => (engine.sessions.find((s) => s.opts.sessionId === id)?.received.length ?? 0) > 0, `the first message of ${id}`);
    return String(engine.sessions.find((s) => s.opts.sessionId === id)!.received[0]);
  };
  // The flow routine, created from its card, and two runs that both fail invoice 2 in the same step.
  const card = (await (await get('/api/routines/proposals/p-flow/flow')).json()) as FlowProposalView;
  const made = await post('/api/routines/proposals/p-flow/accept', { flowPrint: card.print, ...(card.examples ? { examplesPrint: card.examples.print } : {}) });
  assert.equal(made.status, 200, await made.clone().text());
  const flow = (await made.json()) as { id: string };
  const runOnce = async () => {
    assert.equal((await post(`/api/routines/${flow.id}/run`)).status, 200);
    await until(async () => (await routines()).routines.find((r) => r.id === flow.id)!.runs.at(-1)?.status !== 'running', 'the run ends');
    return (await routines()).routines.find((r) => r.id === flow.id)!.runs.at(-1)!;
  };
  const tool = (sessionId: string) => engine.sessions.find((s) => s.opts.sessionId === sessionId)!.opts.tools!.find((x) => x.name === 'propose_routine')!;
  return { app, root: real, home, post, get, routines, received, flow, runOnce, tool, engine };
}

test('a routine with steps: «Arreglarla» hands over the run, its failed case and its step; the runs show a repeated failure', async () => {
  const { dir, cleanup } = await tempDir();
  const c = await setUp(dir);
  try {
    const first = await c.runOnce();
    // One run: nothing repeated yet.
    assert.deepEqual(await (await c.get(`/api/routines/${c.flow.id}/flow/hint`)).json(), { hint: null });
    const second = await c.runOnce();
    const { hint } = (await (await c.get(`/api/routines/${c.flow.id}/flow/hint`)).json()) as { hint: { step: string; label: string; error: string; runs: number; run: string } };
    assert.deepEqual([hint.step, hint.label, hint.runs, hint.run], ['comparar', 'La compara con su pedido.', 2, second.id]);
    assert.match(hint.error, /1\.284,10/);
    assert.notEqual(first.id, second.id);

    const opened = await c.post(`/api/routines/${c.flow.id}/session`, { purpose: 'fix', run: second.id, text: 'tenía que leer el punto de miles' });
    assert.equal(opened.status, 200, await opened.clone().text());
    const { sessionId } = (await opened.json()) as { sessionId: string };
    const text = await c.received(sessionId);
    assert.match(text, new RegExp(`replaces "${c.flow.id}"`), 'the new version replaces this routine');
    assert.match(text, /flujo "facturas"/);
    assert.match(text, /try_flow/);
    assert.match(text, /herramientas de ficheros/, 'write the flow with file tools, not a shell');
    assert.match(text, /nunca con órdenes de terminal/);
    const block = text.slice(text.indexOf(RUN_OPEN), text.indexOf(RUN_CLOSE));
    assert.ok(block.includes('"comparar.py"') || block.includes('comparar.py'), 'the flujo.json of the version that runs');
    assert.match(block, /f-002\.txt: falló en el paso «La compara con su pedido\.»/, 'the case and the step it failed in, in its words');
    assert.match(block, /1\.284,10/, 'why');
    assert.match(block, /lo que recibió el paso/, 'what the step got');
    // What was expected is the person's own block, all the chat shows; the run is Battuta's context after it.
    assert.match(shownUserText(text), /tenía que leer el punto de miles/, 'what was expected, as theirs');
    assert.ok(!shownUserText(text).includes(RUN_OPEN) && !shownUserText(text).includes('try_flow'), 'none of Battuta\'s context in it');
    const row = (await c.routines()).routines.find((r) => r.id === c.flow.id)!.runs.find((x) => x.id === second.id)!;
    assert.equal(row.fix?.sessionId, sessionId, 'the run remembers the session that fixes it');
    // It may write in its flow's folder without asking: its record names the flow, not its flujo.json.
    const flowDraftOf = async () => ((JSON.parse(await readFile(join(c.home, 'sessions.json'), 'utf8').catch(() => '{"sessions":[]}')) as { sessions: { id: string; flowDraft?: { name?: string } }[] }).sessions.find((s) => s.id === sessionId)?.flowDraft);
    await until(async () => (await flowDraftOf()) !== undefined, 'its record says which flow it writes');
    assert.deepEqual(await flowDraftOf(), { name: 'facturas' });

    // The fix applied (a new version, proposed with `replaces` and accepted): the runs of the version
    // before no longer say anything, so the hint goes until this one fails the same way twice.
    await writeFile(join(c.root, '.battuta-project', 'flujos', 'facturas', 'comparar.py'), 'print("the fix")\n');
    const tool = c.tool(sessionId);
    const proposed = await tool.run({ name: 'Auditoría de facturas', kind: 'flow', flujo: 'facturas', schedule: '0 8 * * *', model: MODEL, replaces: c.flow.id });
    assert.equal(typeof proposed, 'string', JSON.stringify(proposed));
    const proposal = (await (await c.get('/api/routines')).json() as { proposals: { id: string }[] }).proposals.at(-1)!;
    const next = (await (await c.get(`/api/routines/proposals/${proposal.id}/flow`)).json()) as FlowProposalView;
    const applied = await c.post(`/api/routines/proposals/${proposal.id}/accept`, { flowPrint: next.print, confirm: true, ...(next.examples ? { examplesPrint: next.examples.print } : {}) });
    assert.equal(applied.status, 200, await applied.clone().text());
    assert.deepEqual(await (await c.get(`/api/routines/${c.flow.id}/flow/hint`)).json(), { hint: null }, 'no hint from the version before');
    await c.runOnce();
    assert.deepEqual(await (await c.get(`/api/routines/${c.flow.id}/flow/hint`)).json(), { hint: null }, 'one run of this version: not yet');
    await c.runOnce();
    const again = (await (await c.get(`/api/routines/${c.flow.id}/flow/hint`)).json()) as { hint: { runs: number } | null };
    assert.equal(again.hint?.runs, 2, 'two runs of this version failing the same way: said again');
  } finally {
    await c.app.close();
    await cleanup();
  }
});

test('a routine with steps: «Editar con IA» needs what to change, «Buscar mejoras» reads the runs, and the change of an AI routine is refused', async () => {
  const { dir, cleanup } = await tempDir();
  const c = await setUp(dir);
  try {
    await c.runOnce();
    assert.equal((await c.post(`/api/routines/${c.flow.id}/session`, { purpose: 'edit' })).status, 400, 'nothing to change: refused');
    const edit = (await (await c.post(`/api/routines/${c.flow.id}/session`, { purpose: 'edit', text: 'que deje también las que cuadran' })).json()) as { sessionId: string };
    const editText = await c.received(edit.sessionId);
    assert.match(editText, new RegExp(`replaces "${c.flow.id}"`));
    assert.match(editText, /herramientas de ficheros/, 'the change is written with file tools, not a shell');
    assert.equal(shownUserText(editText), 'que deje también las que cuadran', 'the chat shows only what the person asked');
    assert.ok(editText.indexOf(RUN_CLOSE) > editText.indexOf('que deje también las que cuadran'));

    const improve = (await (await c.post(`/api/routines/${c.flow.id}/session`, { purpose: 'improve' })).json()) as { sessionId: string };
    const improveText = await c.received(improve.sessionId);
    assert.match(improveText, /solo lo que esas ejecuciones dejan ver claro/);
    assert.match(improveText, /Nunca se aplica sola/);
    assert.match(improveText, /falló en «La compara con su pedido\.» \(1\)/, 'the runs\' failures, by step');

    // The doors that do not fit: an AI routine is not fixed this way, and the change of an AI routine never opens for a flow.
    assert.equal((await c.post('/api/routines/r-ai/session', { purpose: 'fix' })).status, 409);
    const change = await c.post(`/api/routines/${c.flow.id}/change`, {});
    assert.deepEqual([change.status, ((await change.json()) as { error: string }).error], [409, 'flow-change']);
  } finally {
    await c.app.close();
    await cleanup();
  }
});

test('a session whose assistant does not start (no model, a provider without its key): it opens, and its first message, with the flow\'s context, waits in its box', async () => {
  const { dir, cleanup } = await tempDir();
  const c = await setUp(dir);
  try {
    c.engine.launchFails = true;
    const opened = await c.post(`/api/routines/${c.flow.id}/session`, { purpose: 'edit', text: 'que deje también las que cuadran' });
    assert.equal(opened.status, 200, await opened.clone().text());
    const { sessionId } = (await opened.json()) as { sessionId: string };
    const drafts = async () => ((await (await c.get('/api/drafts')).json()) as Record<string, string>)[sessionId] ?? '';
    await until(async () => (await drafts()).length > 0, 'the message back in its box');
    const kept = await drafts();
    assert.equal(shownUserText(kept), 'que deje también las que cuadran', 'what the person asked');
    assert.match(kept, new RegExp(`replaces "${c.flow.id}"`), 'and Battuta\'s context with it: a retry sends the whole message');
    assert.match(kept, /flujo "facturas"/);
  } finally {
    await c.app.close();
    await cleanup();
  }
});
