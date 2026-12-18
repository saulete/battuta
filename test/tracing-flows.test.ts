import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createAiStep, MemoryFlowState, parseDefinition, runFlow, type FlowCase, type LoadedFlow, type PythonRunner } from '../src/core/flows/index.ts';
import { ShortQuestions } from '../src/core/short-question.ts';
import { FlowTraceBuilder, type FlowTrace, type FlowTraceOptions } from '../src/core/tracing/flows.ts';
import { questionSpan, questionTrace, type QuestionEnd, type QuestionSpan, type QuestionStart, type QuestionTracer } from '../src/core/tracing/questions.ts';
import type { Trace } from '../src/core/tracing/spans.ts';

/**
 * A flow's run becomes a tree (spec 5, «Trazas»): `invoke_agent flow` → one span per case → one per
 * step, with the AI step's `chat` inside it, and the person's wait told apart from the work. The
 * engine runs with fake ports; the tracer is the real one, so the shape is the one that leaves.
 */

const FILES = new Map<string, string>([
  ['leer.md', 'Read the amount.'],
  ['esquema.json', JSON.stringify({ type: 'object', properties: { valor: { type: 'number' } }, required: ['valor'], additionalProperties: false })],
  ['comparar.py', ''],
  ['exportar.py', ''],
]);

const DEFINITION = {
  version: 1,
  casos: { carpeta: 'facturas', nombre: { uno: 'factura', varios: 'facturas' }, patron: '*.txt' },
  pasos: [
    { id: 'comparar', tipo: 'python', explica: 'Compare the order.', script: 'comparar.py' },
    { id: 'leer', tipo: 'ia', explica: 'Read the amount.', instrucciones: 'leer.md', esquema: 'esquema.json', datos: ['caso'] },
    { id: 'revisar', tipo: 'visto_bueno', explica: 'Review it.', campos: [{ nombre: 'Valor', campo: 'leer.valor' }], salidas: [{ id: 'aceptar', texto: 'Aceptar' }] },
    { id: 'exportar', tipo: 'python', explica: 'Export the case.', script: 'exportar.py' },
  ],
  resultado: { estado: 'comparar.estado' },
};

function flow(): LoadedFlow {
  const parsed = parseDefinition(JSON.stringify(DEFINITION), FILES);
  assert.ok(parsed.ok, parsed.ok ? '' : JSON.stringify(parsed.errors));
  return { name: 'facturas', projectRoot: '/proyecto', dir: '/proyecto/.battuta-project/flujos/facturas', definition: parsed.definition, files: FILES };
}

const c = (name: string): FlowCase => ({ name, key: `key-${name}`, path: `/proyecto/facturas/${name}`, datos: { nombre: name, importe: 24 } });

/** The real `chat` span builder, as the tracer uses it; it records the parent it was given. */
function tracer(traces: Trace[]) {
  let n = 0;
  const id = (bytes: 8 | 16) => (++n).toString(16).padStart(bytes * 2, '0');
  const question = (o: QuestionStart): QuestionSpan => ({
    end: (e: QuestionEnd) => {
      const span = questionSpan(o, e, { traceId: o.parent?.traceId ?? id(16), spanId: id(8) });
      if (o.parent) o.parent.add(span);
      else traces.push(questionTrace({ version: '9.9.9', traceId: span.traceId, spanId: span.spanId, start: o, end: e }));
    },
  });
  return {
    id,
    question,
    flow: (o: FlowTraceOptions): FlowTrace => new FlowTraceBuilder({ ...o, text: true, app: '9.9.9', id, add: (t) => traces.push(t) }),
  };
}

const python = (calls: string[]): PythonRunner => async (req) => {
  calls.push(`${req.step.id}:${req.caseKey ?? ''}`);
  if (req.step.id === 'comparar') return { ok: true, salida: JSON.stringify({ estado: 'ok', importe: 24 }) };
  return { ok: true, salida: '{}' };
};

function questions(trace?: QuestionTracer): ShortQuestions {
  return new ShortQuestions({
    resolve: () => ({ assistant: 'direct', provider: 'p', model: 'm' }),
    direct: async () => ({ text: JSON.stringify({ valor: 24 }), usage: { inputTokens: 30, outputTokens: 4, cacheReadTokens: 2, cacheCreationTokens: 1 }, costUsd: 0.0007, costSource: 'provider' }),
    sealed: async () => { throw new Error('not sealed'); },
    usage: { spentSince: () => ({ costUsd: 0, tokens: 0, unpriced: false }), turn: async () => {} },
    now: () => 1_000,
    ...(trace ? { trace } : {}),
  });
}

function ai(traces: Trace[], traced = true, document = '') {
  const tr = tracer(traces);
  // The tracer the short questions use: the one that hangs the chat from the step's span.
  return createAiStep({ questions: questions(traced ? tr.question : undefined), readDocument: async () => ({ ok: true, text: document }) });
}

const RUN = { id: 'v-1', date: '2026-12-12' };

test('a run is a tree: root, case, its steps and the AI step\'s chat, with the person\'s wait marked', async () => {
  const traces: Trace[] = [];
  const tr = tracer(traces);
  const calls: string[] = [];
  const trace = tr.flow({ routine: 'r-1', flow: 'facturas', flowVersion: 'fp-1', run: 'v-1', trigger: 'now', project: 'proyecto', start: 1_000 });
  const report = await runFlow({
    flow: flow(), cases: [c('f-1.txt')], run: RUN, state: new MemoryFlowState(),
    python: python(calls), ai: ai(traces), model: () => 'p/m', readSource: (rel) => `/proyecto/${rel}`,
    trace,
  });
  trace!.end({ end: 2_000, status: 'done', counts: { done: 0, waiting: 1, failed: 0, unreviewed: 0 }, cost: report.cost, error: null });
  assert.equal(report.cases[0]!.status, 'waiting');
  assert.equal(traces.length, 1);
  const t = traces[0]!;
  const root = t.spans.find((s) => !s.parentSpanId)!;
  assert.equal(root.name, 'invoke_agent flow facturas');
  assert.equal(root.attributes['gen_ai.operation.name'], 'invoke_agent');
  assert.equal(t.resource['battuta.trace.kind'], 'flow');
  assert.equal(t.resource['battuta.flow.id'], 'r-1');
  assert.equal(t.resource['battuta.flow.run'], 'v-1');
  assert.equal(t.resource['battuta.project'], 'proyecto');
  assert.equal(t.resource['battuta.flow.status'], 'done');
  assert.equal(t.resource['battuta.flow.cases.waiting'], 1);
  assert.equal(t.resource['battuta.flow.waiting'], true);
  assert.equal(root.error, undefined);

  const caseSpan = t.spans.find((s) => s.name === 'case f-1.txt')!;
  assert.ok(caseSpan, 'the case, by its name with the text option on');
  assert.equal(caseSpan.parentSpanId, root.spanId);
  assert.equal(caseSpan.attributes['battuta.case.status'], 'waiting');
  assert.equal(caseSpan.attributes['battuta.wait'], 'person');

  const steps = t.spans.filter((s) => s.name.startsWith('step '));
  assert.deepEqual(steps.map((s) => s.name), ['step comparar', 'step leer', 'step revisar']);
  assert.ok(steps.every((s) => s.parentSpanId === caseSpan.spanId));
  assert.equal(steps[0]!.attributes['battuta.step.kind'], 'python');
  assert.equal(steps[0]!.attributes['battuta.step.status'], 'ok');
  assert.equal(steps[1]!.attributes['battuta.step.kind'], 'ia');
  assert.equal(steps[1]!.attributes['battuta.ai.mode'], 'general');
  assert.equal(steps[2]!.attributes['battuta.step.kind'], 'visto_bueno');
  assert.equal(steps[2]!.attributes['battuta.step.status'], 'waiting');
  assert.equal(steps[2]!.attributes['battuta.wait'], 'person');

  const chat = t.spans.find((s) => s.name.startsWith('chat '))!;
  assert.ok(chat, 'the AI step\'s chat');
  assert.equal(chat.parentSpanId, steps[1]!.spanId, 'inside its step');
  assert.equal(chat.attributes['battuta.caller'], 'flows');
  assert.equal(chat.attributes['gen_ai.usage.input_tokens'], 33, 'input counts the cached tokens too');
  assert.equal(chat.attributes['gen_ai.usage.output_tokens'], 4);
  assert.equal(chat.attributes['battuta.cost_usd'], 0.0007);
  assert.equal(steps[1]!.attributes['battuta.cost_usd'], 0.0007, 'the step says what its AI spent');
});

test('the click\'s run opens the case again and shows the wait for the person, apart from the work', async () => {
  const traces: Trace[] = [];
  const tr = tracer(traces);
  const decided = [{
    key: 'key-f-1.txt', name: 'f-1.txt', path: '/proyecto/facturas/f-1.txt', datos: { nombre: 'f-1.txt', importe: 24 },
    outputs: { comparar: { estado: 'ok', importe: 24 }, leer: { valor: 24 }, revisar: null },
    run: 'v-1', cardAt: 2_000, decidedAt: 5_000, waitedMs: 3_000,
  }];
  const calls: string[] = [];
  const trace = tr.flow({ routine: 'r-1', flow: 'facturas', flowVersion: 'fp-1', run: 'v-2', trigger: 'decision', project: 'proyecto', start: 5_000, cardRuns: ['v-1'] });
  const report = await runFlow({
    flow: flow(), cases: [], decided, decidedOnly: true, run: RUN, state: new MemoryFlowState(),
    python: python(calls), ai: ai(traces), model: () => 'p/m', readSource: (rel) => `/proyecto/${rel}`,
    trace,
  });
  trace!.end({ end: 6_000, status: 'done', counts: { done: 1, waiting: 0, failed: 0, unreviewed: 0 }, cost: report.cost, error: null });
  assert.equal(report.cases[0]!.status, 'done');
  const t = traces[0]!;
  assert.equal(t.resource['battuta.flow.card_run'], 'v-1', 'the run that left the card');
  const caseSpan = t.spans.find((s) => s.name.startsWith('case '))!;
  assert.equal(caseSpan.attributes['battuta.case.continued'], true);
  assert.equal(caseSpan.attributes['battuta.case.card_run'], 'v-1');
  assert.equal(caseSpan.attributes['battuta.case.wait_ms'], 3_000);
  const wait = t.spans.find((s) => s.name.startsWith('wait person '))!;
  assert.ok(wait, 'the wait is a span of its own');
  assert.equal(wait.parentSpanId, caseSpan.spanId);
  assert.equal(wait.attributes['battuta.wait'], 'person');
  assert.equal(wait.attributes['battuta.wait.ms'], 3_000);
  assert.equal(wait.start, 2_000);
  assert.equal(wait.end, 5_000);
  assert.deepEqual(t.spans.filter((s) => s.name.startsWith('step ')).map((s) => s.name), ['step exportar']);
});

function flowLeer(): LoadedFlow {
  const definition = {
    ...DEFINITION,
    pasos: [
      { id: 'leer', tipo: 'ia', modo: 'leer', explica: 'Lee la factura.', instrucciones: 'leer.md', esquema: 'esquema.json' },
      DEFINITION.pasos[2]!,
      DEFINITION.pasos[3]!,
    ],
    resultado: { valor: 'leer.valor' },
  };
  const parsed = parseDefinition(JSON.stringify(definition), FILES);
  assert.ok(parsed.ok, parsed.ok ? '' : JSON.stringify(parsed.errors));
  return { name: 'facturas', projectRoot: '/proyecto', dir: '/proyecto/.battuta-project/flujos/facturas', definition: parsed.definition, files: FILES };
}

test('con el texto encendido, un paso leer no deja nada de la factura en la traza', async () => {
  const traces: Trace[] = [];
  const tr = tracer(traces);
  const invoice = 'Factura 41 de Imprenta Sol, base 141';
  const trace = tr.flow({ routine: 'r-1', flow: 'facturas', flowVersion: 'fp-1', run: 'v-1', trigger: 'now', project: 'proyecto', start: 1_000 });
  const report = await runFlow({
    flow: flowLeer(), cases: [c('f-41.txt')], run: RUN, state: new MemoryFlowState(),
    python: python([]), ai: ai(traces, true, invoice), model: () => 'p/m', readSource: (rel) => `/proyecto/${rel}`,
    ...(trace ? { trace } : {}),
  });
  trace!.end({ end: 2_000, status: 'done', counts: { done: 0, waiting: 1, failed: 0, unreviewed: 0 }, cost: report.cost, error: null });
  assert.ok(traces[0]!.spans.some((s) => s.name.startsWith('chat ')), 'the model call is there');
  const all = JSON.stringify(traces);
  for (const word of ['Factura 41', 'Imprenta Sol', 'base 141']) assert.ok(!all.includes(word), word);
  assert.ok(!all.includes('gen_ai.input.messages'), 'no question text');
  assert.ok(!all.includes('gen_ai.output.messages'), 'no answer text');
});

test('a step already done after a restart is marked resumed and not done again', async () => {
  const traces: Trace[] = [];
  const tr = tracer(traces);
  const state = new MemoryFlowState();
  Object.assign(state, { resume: async (key: string | null) => (key === 'key-f-3.txt' ? { comparar: { estado: 'ok', importe: 24 } } : null) });
  const trace = tr.flow({ routine: 'r-1', flow: 'facturas', flowVersion: 'fp-1', run: 'v-1', trigger: 'now', project: 'proyecto', start: 1_000 });
  const calls: string[] = [];
  await runFlow({
    flow: flow(), cases: [c('f-3.txt')], run: RUN, state,
    python: python(calls), ai: ai(traces), model: () => 'p/m', readSource: (rel) => `/proyecto/${rel}`,
    ...(trace ? { trace } : {}),
  });
  trace!.end({ end: 2_000, status: 'done', counts: { done: 0, waiting: 1, failed: 0, unreviewed: 0 }, cost: { usd: 0, unknown: false }, error: null });
  const resumed = traces[0]!.spans.find((s) => s.name === 'step comparar')!;
  assert.ok(resumed, 'the step it resumes is in the tree');
  assert.equal(resumed.attributes['battuta.step.resumed'], true);
  assert.equal(calls.some((x) => x.startsWith('comparar:')), false, 'the step is not run again');
});

test('a step or case code that is not a code is never written as error.type', () => {
  const traces: Trace[] = [];
  let n = 0;
  const trace = new FlowTraceBuilder({
    routine: 'r', flow: 'f', flowVersion: 'v', run: 'run', trigger: 'now', project: 'p', start: 0, text: false,
    app: '1', id: (b) => (++n).toString(16).padStart(b * 2, '0'), add: (t) => traces.push(t),
  });
  const one = trace.case({ key: 'k', name: 'c', start: 0 });
  const step = trace.step({ step: 's', kind: 'python', parent: one.id, start: 0 });
  step.end({ end: 1, status: 'failed', code: 'boom at /Users/ana/x' });
  one.end({ end: 1, status: 'failed', failure: 'boom at /Users/ana/x' });
  trace.end({ end: 2, status: 'done', counts: { done: 0, waiting: 0, failed: 1, unreviewed: 0 }, cost: { usd: 0, unknown: false } });
  assert.equal(traces[0]!.spans.find((s) => s.name === 'step s')!.attributes['error.type'], 'failed');
  assert.equal(traces[0]!.spans.find((s) => s.name.startsWith('case '))!.attributes['error.type'], 'failed');
  assert.ok(!JSON.stringify(traces).includes('/Users/ana'));
});

test('a huge run keeps the head of the tree and says how many spans were dropped', () => {
  const traces: Trace[] = [];
  let n = 0;
  const trace = new FlowTraceBuilder({
    routine: 'r', flow: 'grande', flowVersion: 'v', run: 'run', trigger: 'now', project: 'p', start: 0, text: false,
    app: '1', id: (b) => (++n).toString(16).padStart(b * 2, '0'), add: (t) => traces.push(t),
  });
  for (let i = 0; i < 4_100; i++) {
    const one = trace.case({ key: `k${i}`, name: `c${i}`, start: 0 });
    one.end({ end: 1, status: 'done' });
  }
  trace.end({ end: 2, status: 'done', counts: { done: 4_100, waiting: 0, failed: 0, unreviewed: 0 }, cost: { usd: 0, unknown: false } });
  assert.ok(traces.length > 1, 'the run leaves in pieces, the same trace id');
  assert.ok(traces.every((t) => t.spans.every((s) => s.traceId === traces[0]!.spans[0]!.traceId)), 'one trace, several sends');
  const spans = traces.reduce((n, t) => n + t.spans.length, 0);
  assert.ok(spans <= 4_001, 'the exporter takes each piece whole (at most 5.000 spans each)');
  assert.ok((traces[0]!.spans[0]!.attributes['battuta.spans_dropped'] as number) > 0);
});

test('a trace with no destination is not built: the engine runs the same, and no chat leaves', async () => {
  const traces: Trace[] = [];
  const calls: string[] = [];
  const report = await runFlow({
    flow: flow(), cases: [c('f-2.txt')], run: RUN, state: new MemoryFlowState(),
    python: python(calls), ai: ai(traces, false), model: () => 'p/m', readSource: (rel) => `/proyecto/${rel}`,
  });
  assert.equal(report.cases[0]!.status, 'waiting');
  assert.equal(traces.length, 0);
});
