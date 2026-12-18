import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import {
  MemoryFlowState, createAiStep, connectorStep, loadFlow, readCase, runFlow,
  type AiRunner, type ConnectorRunner, type FlowTools,
} from '../src/core/flows/index.ts';
import { ShortQuestions, ShortQuestionError } from '../src/core/short-question.ts';
import { fakeAi, fakePython, invoiceAi, tempProject, writeFiles, writeFlow, type FakeScript } from './support/flows.ts';

/**
 * Tanda 3, los fallos: `si_falla: "seguir"` deja `fallo` y el caso sigue; el fallo que pide el «Sí»
 * de la persona nunca sigue; y un paso que sale fuera reintenta solo por red o servicio caído, nunca
 * una herramienta que cambia algo y se cortó después de enviar (podría hacerlo dos veces).
 */

const RUN = { id: 'v-1', date: '2026-12-11' };
const CASE_FILES = { 'casos/a.txt': 'A' };

async function go(t: Parameters<typeof tempProject>[0], flow: unknown, o: {
  scripts?: Record<string, FakeScript>; ai?: AiRunner; connector?: ConnectorRunner; files?: Record<string, string | Buffer>;
}) {
  const root = await tempProject(t);
  await writeFlow(root, 'f', flow, o.files ?? {});
  await writeFiles(root, CASE_FILES);
  const loaded = await loadFlow(root, 'f', { forbidden: [] });
  assert.ok(loaded.ok, loaded.ok ? '' : JSON.stringify(loaded.errors));
  const cases = [await readCase(join(root, 'casos', 'a.txt'))];
  const state = new MemoryFlowState();
  const waits: number[] = [];
  const report = await runFlow({
    flow: loaded.flow, cases, run: RUN, state,
    python: fakePython(o.scripts ?? {}), ai: o.ai ?? invoiceAi(), model: () => 'fake/flash', readSource: (rel) => join(root, rel),
    wait: async (ms) => { waits.push(ms); }, ...(o.connector ? { connector: o.connector } : {}),
  });
  return { report, state, waits };
}

const caseFlow = (pasos: unknown[], resultado: Record<string, string>) => ({
  version: 1, casos: { carpeta: 'casos', patron: '*.txt', nombre: { uno: 'caso', varios: 'casos' } }, pasos, resultado,
});

test('a step with si_falla "seguir" leaves its fallo and the case goes on; the register says it failed and went on', async (t) => {
  const scripts = {
    revisar: () => { throw new Error('boom'); },
    mirar: ({ entrada }: Parameters<FakeScript>[0]) => ({ vio: entrada.pasos.revisar.fallo }),
  };
  const { report, state, waits } = await go(t, caseFlow([
    { id: 'revisar', tipo: 'python', script: 'revisar.py', explica: 'Revisa.', si_falla: 'seguir' },
    { id: 'mirar', tipo: 'python', script: 'mirar.py', explica: 'Lo mira.', si: 'revisar.fallo != null' },
  ], { fallo: 'revisar.fallo', vio: 'mirar.vio' }), { scripts, files: { 'revisar.py': 'x', 'mirar.py': 'x' } });
  assert.equal(report.cases[0]!.status, 'done', 'the case does not stop');
  assert.deepEqual(report.cases[0]!.result, { fallo: 'boom', vio: 'boom' });
  assert.deepEqual(state.steps().map((s) => [s.step, s.status]), [['revisar', 'failed-continue'], ['mirar', 'ok']]);
  assert.deepEqual(waits, [], 'a deterministic failure is not tried again');
});

test('without si_falla the case stops, and a step that needs the person\'s yes never goes on', async (t) => {
  const stop = await go(t, caseFlow([
    { id: 'revisar', tipo: 'python', script: 'revisar.py', explica: 'Revisa.' },
    { id: 'mirar', tipo: 'python', script: 'mirar.py', explica: 'Lo mira.' },
  ], { vio: 'mirar.vio' }), { scripts: { revisar: () => { throw new Error('boom'); } }, files: { 'revisar.py': 'x', 'mirar.py': 'x' } });
  assert.equal(stop.report.cases[0]!.status, 'failed');
  assert.deepEqual(stop.report.cases[0]!.failure, { step: 'revisar', error: 'boom' });

  const connector: ConnectorRunner = async () => ({ ok: false, error: 'needs-confirmation: odoo__create asks the person before it runs' });
  const { report } = await go(t, caseFlow([
    { id: 'alta', tipo: 'conector', herramienta: 'odoo__create', explica: 'La da de alta.', si_falla: 'seguir' },
    { id: 'mirar', tipo: 'python', script: 'mirar.py', explica: 'Lo mira.' },
  ], { vio: 'mirar.vio' }), { connector, scripts: { mirar: () => ({ vio: false }) }, files: { 'mirar.py': 'x' } });
  assert.equal(report.cases[0]!.status, 'failed', 'the missing yes stops the case');
  assert.equal(report.cases[0]!.failure!.step, 'alta');
  assert.match(report.cases[0]!.failure!.error, /^needs-confirmation/);
});

test('an AI step with tools is tried again on a provider or network failure, with the two waits; a bad answer is not', async (t) => {
  const flow = caseFlow([
    { id: 'leer', tipo: 'ia', instrucciones: 'leer.md', esquema: 'leer.schema.json', documento: true, herramientas: ['leer_web'], explica: 'Lee.' },
  ], { x: 'leer.x' });
  const files = { 'leer.md': 'x', 'leer.schema.json': JSON.stringify({ type: 'object', properties: { x: { type: 'string' } } }) };
  let tries = 0;
  const ai: AiRunner = async (req) => {
    tries++;
    if (tries < 3) return { ok: false, error: 'provider: 503 upstream', code: 'provider', usage: { model: req.model!, costUsd: 0.001 } };
    return { ok: true, output: { x: 'ok' }, usage: { model: req.model!, costUsd: 0.001 } };
  };
  const ok = await go(t, flow, { ai, files });
  assert.equal(tries, 3);
  assert.deepEqual(ok.waits, [1_000, 3_000]);
  assert.equal(ok.report.cases[0]!.status, 'done');
  assert.equal(ok.report.cases[0]!.result!.x, 'ok');
  assert.equal(ok.report.cost.usd, 0.003, 'every try is counted');

  let bad = 0;
  const broken: AiRunner = async () => { bad++; return { ok: false, error: 'bad-answer: not the schema', code: 'bad-answer' }; };
  const no = await go(t, flow, { ai: broken, files });
  assert.equal(bad, 1, 'what is deterministic is not tried again');
  assert.deepEqual(no.waits, []);
});

test('code with red is tried again on a network failure; code without red is not', async (t) => {
  let tries = 0;
  const flaky: FakeScript = () => { tries++; if (tries < 3) throw new Error('exit: HTTP Error 503'); return { x: 1 }; };
  const withRed = await go(t, caseFlow([
    { id: 'bajar', tipo: 'python', script: 'bajar.py', red: 'cualquiera', explica: 'Baja.' },
  ], { x: 'bajar.x' }), { scripts: { bajar: flaky }, files: { 'bajar.py': 'x' } });
  assert.equal(tries, 3);
  assert.deepEqual(withRed.waits, [1_000, 3_000]);
  assert.equal(withRed.report.cases[0]!.status, 'done');

  let plain = 0;
  const noRed = await go(t, caseFlow([
    { id: 'local', tipo: 'python', script: 'local.py', explica: 'Trabaja.' },
  ], { x: 'local.x' }), { scripts: { local: () => { plain++; throw new Error('exit: HTTP Error 503'); } }, files: { 'local.py': 'x' } });
  assert.equal(plain, 1, 'without red, no second try');
  assert.deepEqual(noRed.waits, []);
});

function toolsWith(o: { readOnly: boolean; call: () => Promise<{ ok: true; text: string } | { ok: false; error: string }> }, calls: number[]): FlowTools {
  return {
    describe: async () => ({ readOnly: o.readOnly, decision: 'yes', description: 'x', schema: '{}' }),
    call: async () => { calls.push(1); return o.call(); },
    readWeb: async () => ({ ok: false, error: 'not used' }),
  };
}

test('a connector tool that only reads is tried again; one that changes something and is cut is never repeated', async (t) => {
  const flow = caseFlow([
    { id: 'buscar', tipo: 'conector', herramienta: 'odoo__search_read', explica: 'Busca.' },
  ], { texto: 'buscar.texto' });
  const calls: number[] = [];
  const reads = toolsWith({ readOnly: true, call: async () => (calls.length < 3 ? { ok: false, error: 'fetch failed' } : { ok: true, text: 'hola' }) }, calls);
  const ok = await go(t, flow, { connector: connectorStep(reads), files: {} });
  assert.equal(calls.length, 3);
  assert.deepEqual(ok.waits, [1_000, 3_000]);
  assert.equal(ok.report.cases[0]!.result!.texto, 'hola');

  // What changes Odoo, cut after sending: the case stops, and says to check it before repeating.
  const changing = caseFlow([
    { id: 'alta', tipo: 'conector', herramienta: 'odoo__create', explica: 'La da de alta.', si_falla: 'seguir' },
    { id: 'mirar', tipo: 'python', script: 'mirar.py', explica: 'Lo mira.' },
  ], { vio: 'mirar.vio' });
  const once: number[] = [];
  const writes = toolsWith({ readOnly: false, call: async () => ({ ok: false, error: 'timed out' }) }, once);
  const unsure = await go(t, changing, { connector: connectorStep(writes), scripts: { mirar: () => ({ vio: true }) }, files: { 'mirar.py': 'x' } });
  assert.equal(once.length, 1, 'never repeated');
  assert.deepEqual(unsure.waits, []);
  assert.equal(unsure.report.cases[0]!.status, 'unreviewed', 'not even with si_falla: seguir, and never taken again by a later run');
  assert.deepEqual(unsure.report.cases[0]!.failure, { step: 'alta', error: 'unsure: odoo', code: 'unsure' });
});

test('an AI step that already used a tool that changes something is never tried again whole: the case goes to the person', async (t) => {
  const aiFlow = caseFlow([
    { id: 'alta', tipo: 'ia', instrucciones: 'alta.md', datos: ['caso'], herramientas: ['odoo__create'], explica: 'Crea la ficha.' },
  ], { id: 'alta.id' });
  const toolsCalled: string[] = [];
  const tools: FlowTools = {
    describe: async (connector, tool) => (connector === 'odoo' && tool === 'create' ? { readOnly: false, decision: 'yes', description: 'Crea.', schema: '{}' } : null),
    call: async () => { toolsCalled.push('odoo__create'); return { ok: true, text: '{"id": 9}' }; },
    readWeb: async () => ({ ok: false, error: 'not used' }),
  };
  const rounds = { n: 0 };
  const questions = new ShortQuestions({
    resolve: () => ({ assistant: 'direct', provider: 'barato', model: 'flash' }),
    direct: async (_route, req) => {
      if (!req.system.includes('Before you answer you may use the tools')) {
        // The final answer: the provider fails after the tool already ran. Trying the whole step would create it twice.
        throw new Error('503 upstream');
      }
      rounds.n++;
      if (rounds.n === 1) return {
        text: JSON.stringify({ accion: 'usar', herramienta: 'odoo__create', entrada: '{"name":"Gestoría Pérez"}' }),
        usage: { inputTokens: 100, outputTokens: 10, cacheReadTokens: 0, cacheCreationTokens: 0 }, costUsd: 0.001, costSource: 'provider',
      };
      return {
        text: JSON.stringify({ accion: 'responder', herramienta: null, entrada: null }),
        usage: { inputTokens: 100, outputTokens: 10, cacheReadTokens: 0, cacheCreationTokens: 0 }, costUsd: 0.001, costSource: 'provider',
      };
    },
    sealed: async () => { throw new Error('not used'); },
    usage: { spentSince: () => ({ costUsd: 0, tokens: 0, unpriced: false }), turn: async () => {} },
  });
  const ai = createAiStep({ questions, readDocument: async () => ({ ok: false, code: 'failed' }) as never, tools });
  const { report, state, waits } = await go(t, aiFlow, { ai, files: { 'alta.md': 'Crea la ficha en Odoo.' } });
  assert.deepEqual(toolsCalled, ['odoo__create'], 'the tool ran once');
  assert.deepEqual(waits, [], 'the step is not tried again');
  assert.equal(report.cases[0]!.status, 'unreviewed');
  assert.deepEqual(report.cases[0]!.failure, { step: 'alta', error: 'unsure: odoo', code: 'unsure' });
  assert.deepEqual(state.steps().map((s) => [s.step, s.status, s.error]), [['alta', 'failed', 'unsure: odoo']]);
});

test('an AI step that used a tool that changes something and then hits the day\'s cap goes to the person, not to the next run', async (t) => {
  const aiFlow = caseFlow([
    { id: 'alta', tipo: 'ia', instrucciones: 'alta.md', datos: ['caso'], herramientas: ['odoo__create'], explica: 'Crea la ficha.' },
  ], { id: 'alta.id' });
  let called = 0;
  const tools: FlowTools = {
    describe: async (connector, tool) => (connector === 'odoo' && tool === 'create' ? { readOnly: false, decision: 'yes', description: 'Crea.', schema: '{}' } : null),
    call: async () => { called++; return { ok: true, text: '{"id": 9}' }; },
    readWeb: async () => ({ ok: false, error: 'not used' }),
  };
  const rounds = { n: 0 };
  const questions = new ShortQuestions({
    resolve: () => ({ assistant: 'direct', provider: 'barato', model: 'flash' }),
    direct: async (_route, req) => {
      // The final answer hits the day's cap after the tool already ran: the case must not be deferred.
      if (!req.system.includes('Before you answer you may use the tools')) throw new ShortQuestionError('budget', 'tokens');
      rounds.n++;
      if (rounds.n === 1) return {
        text: JSON.stringify({ accion: 'usar', herramienta: 'odoo__create', entrada: '{"name":"Gestoría Pérez"}' }),
        usage: { inputTokens: 100, outputTokens: 10, cacheReadTokens: 0, cacheCreationTokens: 0 }, costUsd: 0.001, costSource: 'provider',
      };
      return {
        text: JSON.stringify({ accion: 'responder', herramienta: null, entrada: null }),
        usage: { inputTokens: 100, outputTokens: 10, cacheReadTokens: 0, cacheCreationTokens: 0 }, costUsd: 0.001, costSource: 'provider',
      };
    },
    sealed: async () => { throw new Error('not used'); },
    usage: { spentSince: () => ({ costUsd: 0, tokens: 0, unpriced: false }), turn: async () => {} },
  });
  const ai = createAiStep({ questions, readDocument: async () => ({ ok: false, code: 'failed' }) as never, tools });
  const { report, waits } = await go(t, aiFlow, { ai, files: { 'alta.md': 'Crea la ficha en Odoo.' } });
  assert.equal(called, 1, 'the tool ran once');
  assert.deepEqual(waits, []);
  assert.equal(report.stopped, undefined, 'the case is not left to the next run');
  assert.equal(report.cases[0]!.status, 'unreviewed');
  assert.deepEqual(report.cases[0]!.failure, { step: 'alta', error: 'unsure: odoo', code: 'unsure' });
});
