import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, readFile, realpath, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createApp } from '../src/wiring.ts';
import { FakeEngine } from '../src/engine/fake.ts';
import { RUN_CLOSE, RUN_OPEN, shownUserText } from '../src/shared/builder-text.ts';
import type { FlowProposalView } from '../src/shared/api.ts';
import { tempDir } from './helpers.ts';
import { until } from './until.ts';
import { fakePython } from './support/flows.ts';
import { addInvoices, stateAi, stateScripts, writeStateFlow } from './support/flows-state.ts';

/**
 * «Pasarla a pasos» (plan of Flujos, second part, C5) through Battuta's API: the session it opens in
 * the AI routine's project gets the routine and its latest runs as data and is told to propose the
 * flow with `converts`; propose_routine takes `converts` only for a flow that takes the place of an
 * AI routine of the same project; the card says what that routine measured in its own runs; and only
 * «Crear» pauses it. The routine is never changed before. Python and the model are played.
 */

const MODEL = 'fake/flash';
const flowTest = { coverage: async () => 'full' as const, recentMs: 0, ports: () => ({ python: fakePython(stateScripts), ai: stateAi() }) };
const FLOW = { name: 'Auditoría por pasos', kind: 'flow', flujo: 'facturas', schedule: '0 8 * * *' };

async function setUp(dir: string) {
  const root = join(dir, 'oficina');
  await mkdir(root, { recursive: true });
  await writeStateFlow(root);
  await addInvoices(root, [1, 2, 3]);
  const real = await realpath(root);
  const home = join(dir, 'home');
  await mkdir(home, { recursive: true });
  const ai = { id: 'r-ai', name: 'Auditoría de facturas', kind: 'ai', projectPath: real, prompt: 'Cuadra cada factura de entrada/ con su pedido.', schedule: '0 8 * * 1-5', createdAt: 1, lastCheck: 1 };
  const otherRoot = join(dir, 'otra');
  await mkdir(otherRoot, { recursive: true });
  const elsewhere = { ...ai, id: 'r-ai-otra', name: 'De otro proyecto', projectPath: await realpath(otherRoot) };
  const run = { id: 'run-1', routineId: 'r-ai', at: Date.UTC(2026, 11, 9, 7), status: 'ok', durationMs: 60_000, said: 'Revisé 12 facturas: 3 no cuadran.', files: [{ path: 'informes/2026-12-09.md', at: 2 }] };
  const failed = { id: 'run-0', routineId: 'r-ai', at: Date.UTC(2026, 11, 8, 7), status: 'failed', durationMs: 20_000, error: 'interrupted' };
  await writeFile(join(home, 'routines.json'), JSON.stringify({ version: 1, routines: [ai, elsewhere], runs: [failed, run], proposals: [] }));
  const engine = new FakeEngine();
  const app = await createApp({
    env: { HOME: join(dir, 'user'), BATTUTA_HOME: home, CLAUDE_CONFIG_DIR: join(dir, 'claude'), PATH: process.env.PATH, BATTUTA_SECRETS: 'env', LANG: 'es_ES.UTF-8' },
    port: 0, webRoot: dir, engine, flowTest,
  });
  const base = `http://127.0.0.1:${app.port}`;
  const { code } = (await (await fetch(`${base}/api/open-code`, { method: 'POST', headers: { 'x-battuta-token': app.token, 'content-type': 'application/json' }, body: '{}' })).json()) as { code: string };
  const { session } = (await (await fetch(`${base}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code }) })).json()) as { session: string };
  const h = { 'x-battuta-session': session, 'content-type': 'application/json' };
  const post = (p: string, b: unknown = {}) => fetch(`${base}${p}`, { method: 'POST', headers: h, body: JSON.stringify(b) });
  const get = (p: string) => fetch(`${base}${p}`, { headers: h });
  type Listed = { routines: { id: string; kind: string; paused: boolean; prompt?: string; rev: number }[]; proposals: { id: string; draft: { converts?: string } }[] };
  const routines = async () => (await (await get('/api/routines')).json()) as Listed;
  const received = (id: string) => engine.sessions.find((s) => s.opts.sessionId === id)?.received ?? [];
  return { app, engine, home, root: real, post, get, routines, received };
}

test('«Pasarla a pasos» opens a session in the project with the routine and its runs as data, and changes nothing', async () => {
  const { dir, cleanup } = await tempDir();
  const c = await setUp(dir);
  try {
    const before = (await c.routines()).routines.find((r) => r.id === 'r-ai')!;
    const opened = await c.post('/api/routines/r-ai/session', { purpose: 'steps', text: 'sobre todo las sumas' });
    assert.equal(opened.status, 200, await opened.clone().text());
    const { sessionId } = (await opened.json()) as { sessionId: string };
    await until(() => c.received(sessionId).length > 0, 'the session gets its first message');
    // Opened for a flow it is about to write: it reads and writes that draft without asking.
    await until(async () => {
      const saved = JSON.parse(await readFile(join(c.home, 'sessions.json'), 'utf8').catch(() => '{"sessions":[]}')) as { sessions: { id: string; flowDraft?: { name?: string } }[] };
      return saved.sessions.find((s) => s.id === sessionId)?.flowDraft !== undefined;
    }, 'its record says it is writing a flow');
    const draft = JSON.parse(await readFile(join(c.home, 'sessions.json'), 'utf8')) as { sessions: { id: string; flowDraft?: { name?: string } }[] };
    assert.deepEqual(draft.sessions.find((s) => s.id === sessionId)!.flowDraft, {}, 'the flow does not exist yet: any of the folder');
    const text = String(c.received(sessionId)[0]);
    // What it is asked: the criterion first, then the flow proposed in its place with `converts`.
    assert.match(text, /muchos casos/);
    assert.match(text, /no basta/);
    assert.match(text, /try_flow/);
    assert.match(text, /herramientas de ficheros/);
    assert.match(text, /nunca con órdenes de terminal/);
    assert.match(text, /converts "r-ai"/);
    // The routine and its runs, inside the run block; what the person added, after it, as theirs.
    const block = text.slice(text.indexOf(RUN_OPEN), text.indexOf(RUN_CLOSE));
    assert.ok(block.includes('Cuadra cada factura'), 'its prompt is data');
    assert.ok(block.includes('Revisé 12 facturas'), 'what its runs said is data');
    assert.ok(block.includes('informes/2026-12-09.md'), 'the files its runs left are named');
    assert.ok(block.indexOf('Revisé') < block.indexOf('interrupted'), 'newest run first');
    // The person's words in their own block, the only part the chat shows; Battuta's context and the data after it.
    assert.equal(shownUserText(text), 'sobre todo las sumas', 'the chat shows only the person\'s words');
    assert.ok(text.indexOf(RUN_CLOSE) > text.indexOf('sobre todo las sumas'), 'the data outside their block');
    const view = (await (await c.get('/api/sessions')).json()) as { id: string; projectPath: string }[] | { sessions: { id: string; projectPath: string }[] };
    const list = Array.isArray(view) ? view : view.sessions;
    assert.equal(list.find((s) => s.id === sessionId)?.projectPath, c.root, 'in the routine\'s project');
    // Nothing of the routine changed.
    const after = (await c.routines()).routines.find((r) => r.id === 'r-ai')!;
    assert.deepEqual([after.paused, after.prompt, after.rev], [false, before.prompt, before.rev]);

    // Refusals: another purpose, a routine that is not there.
    assert.equal((await c.post('/api/routines/r-ai/session', { purpose: 'other' })).status, 400);
    assert.equal((await c.post('/api/routines/nope/session', { purpose: 'steps' })).status, 404);
  } finally {
    await c.app.close();
    await cleanup();
  }
});

test('a flow proposed with `converts`: only for an AI routine of the project, the card measures it, and «Crear» pauses it', async () => {
  const { dir, cleanup } = await tempDir();
  const c = await setUp(dir);
  try {
    const made = await c.post('/api/sessions', { cwd: c.root, text: 'hola', permissionMode: 'default' });
    assert.equal(made.status, 201, await made.clone().text());
    const { id } = (await made.json()) as { id: string };
    await until(() => c.engine.sessions.some((s) => s.opts.sessionId === id), 'launch');
    const tool = c.engine.sessions.find((s) => s.opts.sessionId === id)!.opts.tools!.find((x) => x.name === 'propose_routine')!;
    const run = async (input: Record<string, unknown>) => { const r = await tool.run(input); return typeof r === 'string' ? { ok: true, text: r } : { ok: false, text: r.text }; };

    // `converts` only on a flow, only an AI routine of this project, never with `replaces`.
    for (const bad of [
      { name: 'IA', kind: 'ai', prompt: 'hola', schedule: '0 8 * * *', converts: 'r-ai' },
      { ...FLOW, model: MODEL, converts: 'nope' },
      { ...FLOW, model: MODEL, converts: 'r-ai-otra' },
      { ...FLOW, model: MODEL, converts: 'r-ai', replaces: 'r-ai' },
    ]) {
      const said = await run(bad);
      assert.deepEqual([said.ok, /converts/.test(said.text)], [false, true], said.text);
    }
    // A flow never takes an AI routine's place through `replaces`: the session is sent to `converts`.
    const crossed = await run({ ...FLOW, model: MODEL, replaces: 'r-ai' });
    assert.deepEqual([crossed.ok, /converts/.test(crossed.text)], [false, true], crossed.text);
    assert.deepEqual((await c.routines()).proposals, [], 'no card for a refused one');

    const said = await run({ ...FLOW, model: MODEL, converts: 'r-ai' });
    assert.equal(said.ok, true, said.text);
    const [p] = (await c.routines()).proposals;
    assert.equal(p!.draft.converts, 'r-ai');

    // The card: what the AI routine measured in its own finished runs (its session is gone: no cost).
    const card = (await (await c.get(`/api/routines/proposals/${p!.id}/flow`)).json()) as FlowProposalView;
    assert.deepEqual(card.converts, { id: 'r-ai', name: 'Auditoría de facturas', paused: false, runs: 1, costUsd: null, ms: 60_000 });
    assert.equal((await c.routines()).routines.find((r) => r.id === 'r-ai')!.paused, false, 'not paused before «Crear»');

    const created = await c.post(`/api/routines/proposals/${p!.id}/accept`, { flowPrint: card.print, ...(card.examples ? { examplesPrint: card.examples.print } : {}) });
    assert.equal(created.status, 200, await created.clone().text());
    const flow = (await created.json()) as { id: string; kind: string };
    assert.equal(flow.kind, 'flow');
    const now = (await c.routines()).routines;
    assert.equal(now.find((r) => r.id === 'r-ai')?.paused, true, 'the AI routine is paused, not removed');
    assert.equal(now.find((r) => r.id === flow.id)?.kind, 'flow');

    // Nor the other way: an AI or script routine never takes a routine with steps' place through `replaces`.
    for (const bad of [
      { name: 'IA', kind: 'ai', prompt: 'hola', schedule: '0 8 * * *', replaces: flow.id },
      { name: 'Script', kind: 'script', command: ['true'], tested: 'ok', schedule: '0 8 * * *', replaces: flow.id },
    ]) {
      const said = await run(bad);
      assert.deepEqual([said.ok, /routine with steps/.test(said.text)], [false, true], said.text);
    }
    assert.equal((await c.routines()).routines.find((r) => r.id === flow.id)?.kind, 'flow', 'the routine with steps is as it was');

    // A flow routine is not turned into steps again.
    assert.equal((await c.post(`/api/routines/${flow.id}/session`, { purpose: 'steps' })).status, 409);

    // «Cambiar este paso» on a step's card: the session is told only that step, and to read no more.
    const opened = await c.post(`/api/routines/${flow.id}/session`, { purpose: 'edit', step: 'leer', text: 'que no invente el número' });
    assert.equal(opened.status, 200, await opened.clone().text());
    const { sessionId } = (await opened.json()) as { sessionId: string };
    await until(() => c.received(sessionId).length > 0, 'the session gets its first message');
    const asked = String(c.received(sessionId)[0]);
    assert.match(asked, /un solo paso/);
    assert.match(asked, /No leas la guía entera/);
    assert.match(asked, /Toca solo ese paso/);
    assert.match(asked, /herramientas de ficheros/);
    assert.match(asked, /try_flow/);
    assert.match(asked, new RegExp(`replaces "${flow.id}"`));
    assert.ok(asked.includes('"id": "leer"'), 'the step it changes, as data');
    assert.ok(!asked.includes('"id": "comparar"'), 'and not the rest of the flow');
    assert.equal(shownUserText(asked), 'que no invente el número', 'the chat shows only the person\'s words');
    // A step the version that runs does not have: no session; and what to change is still asked for.
    assert.equal((await c.post(`/api/routines/${flow.id}/session`, { purpose: 'edit', step: 'nadie', text: 'algo' })).status, 404);
    assert.equal((await c.post(`/api/routines/${flow.id}/session`, { purpose: 'edit', step: 'leer' })).status, 400);
  } finally {
    await c.app.close();
    await cleanup();
  }
});
