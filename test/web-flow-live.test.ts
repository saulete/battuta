import './web-dom.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { failure, fakeServer, settle, stateOf, text, EMPTY_STATE_ROUTES } from './web-dom.ts';
import type { FlowRegisterCase, FlowRegisterRun, FlowRegisterRunDetail, FlowRegisterStep, FlowRoutineView } from '../src/shared/api.ts';
import { appState } from '../web/src/store.ts';
import { render, h } from 'preact';
import { act } from 'preact/test-utils';

const { FlowLiveRun, liveOf } = await import('../web/src/components/FlowLiveRun.tsx');

/**
 * The live run over the drawing (C2): each box says how many cases of the run are in it, from the
 * register (P9b) and the routine's own state (P6); the screen goes to the step that is running; and
 * while the run goes the register is read again every few seconds, because the server has no push.
 */

const PRINT = 'a'.repeat(64);
const run: FlowRegisterRun = {
  id: 'run-live', date: '2026-12-10', startedAt: 1_700_000_000_000, endedAt: null, status: 'running',
  counts: { done: 0, waiting: 0, failed: 0, repeated: 0, seen: 0, recent: 0, left: 0 },
  costUsd: 0, costUnknown: true, error: null, trigger: 'schedule', caseName: { uno: 'factura', varios: 'facturas' },
};

const flow = (): FlowRoutineView => ({
  flow: 'facturas', print: PRINT, noun: { one: 'factura', many: 'facturas' },
  steps: [
    { id: 'leer', kind: 'ai', explica: 'Lee la factura.', ai: { mode: 'read', model: 'fake/flash', service: { provider: 'fake', name: 'Fake' } } },
    { id: 'comparar', kind: 'code', explica: 'La compara con el pedido.', reads: ['pedidos.csv'] },
    { id: 'nota', kind: 'ai', when: 'comparar.estado != correcta', explica: 'Escribe la nota.' },
    { id: 'revisar', kind: 'approval', when: 'comparar.estado != correcta', explica: 'Te pide tu decisión.' },
    { id: 'exportar', kind: 'code', perRun: true, explica: 'Deja la hoja al terminar.' },
  ],
  cases: { folder: 'facturas', pattern: '*.pdf' }, reads: ['pedidos.csv'], writes: ['salida'], libraries: [],
  examples: null, enclosure: { hasCode: true, coverage: 'full', needsConfirmation: false },
  acceptance: 'enclosed', acceptedBy: 'local', acceptedAt: 1, draftChanged: false, runs: 'ok',
});

const stepRecord = (step: string, status: FlowRegisterStep['status']): FlowRegisterStep => ({
  id: `a-${step}`, step, label: step, kind: step === 'comparar' || step === 'exportar' ? 'python' : step === 'revisar' ? 'approval' : 'ai',
  attempt: 1, status, input: null, output: null, outputCut: false, error: null, model: null, tokens: null,
  costUsd: null, costUnknown: false, ms: null, startedAt: 1, endedAt: null,
});

const flowCase = (key: string, status: FlowRegisterCase['status'], steps: FlowRegisterStep[]): FlowRegisterCase => ({
  key, name: `${key}.pdf`, status, failure: null, failedRuns: 0, result: null, card: null, steps,
});

const detail = (o: { running?: boolean } = {}): FlowRegisterRunDetail => ({
  ...run,
  version: { name: 'facturas', print: 'v1', acceptedBy: 'local', acceptedAt: 1, enclosed: true },
  left: [], casesTotal: 6, steps: [], nothing: null,
  cases: [
    flowCase('a', 'done', [stepRecord('leer', 'ok'), stepRecord('comparar', 'ok'), stepRecord('nota', 'skipped'), stepRecord('revisar', 'skipped')]),
    flowCase('b', 'done', [stepRecord('leer', 'ok'), stepRecord('comparar', 'ok'), stepRecord('nota', 'skipped'), stepRecord('revisar', 'skipped')]),
    o.running
      ? flowCase('c', 'running', [stepRecord('leer', 'ok'), stepRecord('comparar', 'ok'), stepRecord('nota', 'running')])
      : flowCase('c', 'running', [stepRecord('leer', 'ok'), stepRecord('comparar', 'running'), stepRecord('nota', 'skipped'), stepRecord('revisar', 'skipped')]),
    flowCase('d', 'waiting', [stepRecord('leer', 'ok'), stepRecord('comparar', 'ok'), stepRecord('nota', 'ok'), stepRecord('revisar', 'ok')]),
    flowCase('e', 'failed', [stepRecord('leer', 'failed'), stepRecord('comparar', 'skipped'), stepRecord('nota', 'skipped'), stepRecord('revisar', 'skipped')]),
    flowCase('f', 'deferred', []),
  ],
});

let server!: ReturnType<typeof fakeServer>;
let box!: HTMLDivElement;

const mount = async (): Promise<void> => {
  server = fakeServer({
    ...EMPTY_STATE_ROUTES,
    'GET /api/routines/rf/flow': flow(),
    'GET /api/flows/routines/rf/runs/run-live': detail(),
  });
  appState.value = stateOf({ lang: 'es' });
  box = document.createElement('div');
  document.body.append(box);
  await act(async () => { render(h(FlowLiveRun, { routineId: 'rf', run }), box); });
  await act(() => settle(10));
};

const close = async (): Promise<void> => {
  await act(async () => { render(null, box); });
  box.remove();
};

test('the counts of the run, step by step, come from its cases and their steps', () => {
  const live = liveOf(detail(), flow().steps);
  assert.equal(live.status, 'running');
  assert.equal(live.total, 6);
  assert.deepEqual(live.steps.leer, { done: 4, running: 0, waiting: 0, failed: 1, skipped: 0, pending: 1 });
  assert.deepEqual(live.steps.comparar, { done: 3, running: 1, waiting: 0, failed: 0, skipped: 1, pending: 1 });
  assert.deepEqual(live.steps.nota, { done: 1, running: 0, waiting: 0, failed: 0, skipped: 4, pending: 1 });
  assert.deepEqual(live.steps.revisar, { done: 0, running: 0, waiting: 1, failed: 0, skipped: 4, pending: 1 });
  assert.deepEqual(live.steps.exportar!.run, 'pending');
});

test('the live drawing: the counts in each box, the step that runs marked and the screen going to it', async () => {
  const seen: string[] = [];
  const original = HTMLElement.prototype.scrollIntoView;
  HTMLElement.prototype.scrollIntoView = function scrollIntoView() { seen.push(this.getAttribute('data-flow-step') ?? ''); };
  try {
    await mount();
    assert.match(text(box), /En vivo/);
    assert.match(text(box), /4 de 6 casos/);
    assert.match(text(box.querySelector('[data-flow-step="leer"]')!), /4 hechos/);
    assert.match(text(box.querySelector('[data-flow-step="leer"]')!), /1 fallaron/);
    assert.match(text(box.querySelector('[data-flow-step="comparar"]')!), /1 ahora/);
    assert.match(text(box.querySelector('[data-flow-step="revisar"]')!), /1 esperan/);
    assert.match(text(box.querySelector('[data-flow-step="exportar"]')!), /Al final/);
    assert.deepEqual(seen, ['comparar']);
  } finally {
    HTMLElement.prototype.scrollIntoView = original;
    await close();
  }
});

test('while the run goes, the register is read again and the drawing moves to the new step', async () => {
  const realSetTimeout = globalThis.setTimeout;
  let poll: (() => void) | null = null;
  globalThis.setTimeout = ((fn: () => void, ms?: number, ...args: unknown[]) => {
    if (ms === 4000) { poll = fn; return 0 as unknown as ReturnType<typeof setTimeout>; }
    return realSetTimeout(fn, ms, ...args);
  }) as typeof setTimeout;
  const seen: string[] = [];
  const original = HTMLElement.prototype.scrollIntoView;
  HTMLElement.prototype.scrollIntoView = function scrollIntoView() { seen.push(this.getAttribute('data-flow-step') ?? ''); };
  try {
    await mount();
    assert.match(text(box.querySelector('[data-flow-step="comparar"]')!), /1 ahora/);
    assert.ok(poll, 'the first read leaves the next one ready');
    server.routes['GET /api/flows/routines/rf/runs/run-live'] = detail({ running: true });
    await act(async () => { (poll as unknown as () => void)(); await settle(10); });
    assert.match(text(box.querySelector('[data-flow-step="nota"]')!), /1 ahora/);
    assert.doesNotMatch(text(box.querySelector('[data-flow-step="comparar"]')!), /1 ahora/);
    assert.deepEqual(seen, ['comparar', 'nota'], 'the screen goes to the step that is running now');
  } finally {
    HTMLElement.prototype.scrollIntoView = original;
    globalThis.setTimeout = realSetTimeout;
    await close();
  }
});

test('the live poll pauses with the tab hidden and stops after three failures in a row', async () => {
  const realSetTimeout = globalThis.setTimeout;
  let poll: (() => void) | null = null;
  let scheduled = 0;
  globalThis.setTimeout = ((fn: () => void, ms?: number, ...args: unknown[]) => {
    if (ms === 4000) { scheduled++; poll = fn; return 0 as unknown as ReturnType<typeof setTimeout>; }
    return realSetTimeout(fn, ms, ...args);
  }) as typeof setTimeout;
  const reads = () => server.to('GET /api/flows/routines/rf/runs/run-live').length;
  const hidden = (value: boolean) => Object.defineProperty(document, 'hidden', { configurable: true, value });
  try {
    await mount();
    assert.equal(reads(), 1);
    assert.equal(scheduled, 1);

    hidden(true);
    await act(async () => { (poll as unknown as () => void)(); await settle(4); });
    assert.equal(reads(), 1, 'a hidden tab does not read');
    assert.equal(scheduled, 1, 'and leaves no timer');

    hidden(false);
    await act(async () => { document.dispatchEvent(new Event('visibilitychange')); await settle(10); });
    assert.equal(reads(), 2, 'coming back reads once');
    assert.equal(scheduled, 2);

    server.routes['GET /api/flows/routines/rf/runs/run-live'] = failure(500, 'boom');
    await act(async () => { (poll as unknown as () => void)(); await settle(10); });
    await act(async () => { (poll as unknown as () => void)(); await settle(10); });
    await act(async () => { (poll as unknown as () => void)(); await settle(10); });
    assert.equal(reads(), 5, 'three failures are read, one after another');
    assert.equal(scheduled, 4, 'and then it leaves no timer');
  } finally {
    hidden(false);
    globalThis.setTimeout = realSetTimeout;
    await close();
  }
});
