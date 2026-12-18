import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { MemoryFlowState, PREVIOUS_LIMIT, loadFlow, readCase, runFlow, type AiRunner, type FlowCase, type LoadedFlow } from '../src/core/flows/index.ts';
import { fakeAi, fakePython, invoiceAi, invoiceExamples, invoiceFiles, invoiceFlow, invoiceScripts, tempProject, writeFiles, writeFlow, type FakeScript } from './support/flows.ts';

/**
 * The engine (spec 6, «Cómo corre una vuelta» and «Entrada y salida de un paso python»): cases one
 * by one by name, steps in order, `si`, the data between steps, the two scopes and what a python
 * step receives. Python is played in JavaScript and the AI by a fake model (support/flows.ts).
 */

const RUN = { id: 'v-1', date: '2026-11-19' };

async function setup(t: Parameters<typeof tempProject>[0], scripts: Record<string, FakeScript> = invoiceScripts) {
  const root = await tempProject(t);
  await writeFlow(root, 'facturas', invoiceFlow, invoiceFiles);
  const caseFiles = Object.fromEntries(Object.entries(invoiceExamples).filter(([k]) => k.startsWith('casos/')).map(([k, v]) => [k.replace('casos/', 'facturas/'), v]));
  await writeFiles(root, { ...caseFiles, 'pedidos.csv': String(invoiceExamples['datos/pedidos.csv']!) });
  const loaded = await loadFlow(root, 'facturas', { forbidden: [] });
  assert.ok(loaded.ok, loaded.ok ? '' : JSON.stringify(loaded.errors));
  const cases = await Promise.all(Object.keys(caseFiles).map((k) => readCase(join(root, k))));
  const calls: { step: string; entrada: any }[] = [];
  const state = new MemoryFlowState();
  const go = (o: { cases?: FlowCase[]; ai?: AiRunner; flow?: LoadedFlow } = {}) => runFlow({
    flow: o.flow ?? loaded.flow, cases: o.cases ?? cases, run: RUN, state,
    python: fakePython(scripts, calls), ai: o.ai ?? invoiceAi(), model: () => 'fake/flash',
    readSource: (rel) => join(root, rel),
  });
  return { root, flow: loaded.flow, cases, calls, state, go };
}

test('cases go one by one by name; an si that does not hold skips the step and the case ends without asking', async (t) => {
  const { go, calls } = await setup(t);
  const report = await go();
  assert.deepEqual(report.cases.map((c) => [c.name, c.status]), [
    ['f-001.txt', 'done'], ['f-002.txt', 'waiting'], ['f-003.txt', 'done'],
    ['f-004.txt', 'waiting'], ['f-005.txt', 'waiting'], ['f-006.txt', 'waiting'],
  ]);
  const ok = report.cases[0]!;
  assert.equal(ok.steps.nota, null, 'nota did not run on a correct invoice');
  assert.equal(ok.card, null);
  assert.deepEqual(ok.result, { numero: '001', proveedor: 'Imprenta Sol', estado: 'correcta', diferencia: 0 });
  const diff = report.cases[1]!;
  assert.deepEqual(diff.card, {
    step: 'revisar',
    fields: [{ nombre: 'Diferencia', valor: 24 }, { nombre: 'Nota', valor: 'Nota: +24' }],
    salidas: [{ id: 'pedir_correccion', texto: 'Pedir corrección' }, { id: 'aceptar', texto: 'Aceptar la diferencia' }],
  });
  assert.deepEqual(calls.map((c) => c.step), ['comparar', 'comparar', 'comparar', 'comparar', 'comparar', 'comparar', 'exportar']);
});

test('a step that fails closes its case as failed, with the step and why, and the run goes on', async (t) => {
  const scripts = { ...invoiceScripts, comparar: (io: Parameters<FakeScript>[0]) => {
    if (io.entrada.caso.nombre === 'f-002.txt') throw new Error('KeyError: base');
    return invoiceScripts.comparar(io);
  } };
  const { go } = await setup(t, scripts);
  const report = await go();
  const failed = report.cases[1]!;
  assert.equal(failed.status, 'failed');
  assert.deepEqual(failed.failure, { step: 'comparar', error: 'KeyError: base' });
  assert.equal(failed.result, null);
  assert.equal(report.cases[2]!.status, 'done', 'the next case still runs');
  assert.deepEqual(report.runSteps, [{ id: 'exportar', ok: true }]);
});

test('a step port that throws fails its case like one that says so, and the run goes on', async (t) => {
  const { go, cases } = await setup(t);
  const ai = async () => { throw new Error('socket hang up'); };
  const report = await go({ cases: cases.slice(0, 2), ai });
  assert.deepEqual(report.cases.map((c) => [c.status, c.failure?.error]), [['failed', 'socket hang up'], ['failed', 'socket hang up']]);
  assert.deepEqual(report.runSteps, [{ id: 'exportar', ok: true }]);

  // A port that is not an async function throws before it returns a promise: the same.
  const sync = (() => { throw new Error('no such model'); }) as unknown as AiRunner;
  const again = await go({ cases: cases.slice(2, 4), ai: sync });
  assert.deepEqual(again.cases.map((c) => [c.status, c.failure?.error]), [['failed', 'no such model'], ['failed', 'no such model']]);
  assert.deepEqual(again.runSteps, [{ id: 'exportar', ok: true }]);
});

test('a python step whose salida.json is missing, not an object, not JSON or too big fails', async (t) => {
  const answers: Record<string, unknown> = {
    'f-001.txt': undefined, 'f-002.txt': '[1, 2]', 'f-003.txt': '{"a":', 'f-004.txt': { big: 'x'.repeat(256 * 1024) },
  };
  const { go, cases } = await setup(t, { ...invoiceScripts, comparar: ({ entrada }) => answers[entrada.caso.nombre] });
  const report = await go({ cases: cases.slice(0, 4) });
  assert.deepEqual(report.cases.map((c) => c.status), ['failed', 'failed', 'failed', 'failed']);
  assert.deepEqual(report.cases.map((c) => c.failure?.step), ['comparar', 'comparar', 'comparar', 'comparar']);
  assert.match(report.cases[0]!.failure!.error, /salida\.json/);
  assert.match(report.cases[3]!.failure!.error, /256 KB/);
});

test('an AI step that fails or answers something that is not an object fails the case; the cost adds up or is unknown', async (t) => {
  const { go, cases } = await setup(t);
  const broken = fakeAi((req) => (req.step.modo === 'leer' ? 'texto suelto' : { texto: 'x' }));
  const report = await go({ cases: cases.slice(0, 1), ai: broken });
  assert.deepEqual(report.cases[0]!.failure?.step, 'leer');

  const priced = await go({ cases: cases.slice(1, 2), ai: invoiceAi(0.002) });
  assert.deepEqual(priced.cost, { usd: 0.004, unknown: false }, 'leer and nota, each 0.002');
  const unknown = await go({ cases: cases.slice(2, 3), ai: invoiceAi(null) });
  assert.deepEqual(unknown.cost, { usd: 0, unknown: true });
});

test('a python step receives its case with a fixed name, the earlier steps, the run and the earlier results of the routine', async (t) => {
  const { go, calls } = await setup(t);
  await go();
  const second = calls[1]!.entrada;
  assert.deepEqual(second.caso.fichero, 'caso.txt');
  assert.equal(second.caso.nombre, 'f-002.txt');
  assert.match(second.caso.clave, /^[0-9a-f]{64}$/);
  assert.deepEqual(second.vuelta, { id: 'v-1', fecha: '2026-11-19' });
  assert.deepEqual(Object.keys(second.pasos), ['leer']);
  assert.deepEqual(second.anteriores, { filas: 1, omitidas: 0 });
  const run = calls.at(-1)!.entrada;
  assert.deepEqual(Object.keys(run).sort(), ['anteriores', 'casos', 'pasos', 'vuelta']);
  assert.deepEqual(run.anteriores, { filas: 6, omitidas: 0 }, 'the run step sees the cases that ended and the ones waiting');
  // And the cases of this very run, with their result and decision, to group as it likes.
  assert.deepEqual(run.casos.map((c: { nombre: string; estado: string }) => [c.nombre, c.estado]), [
    ['f-001.txt', 'terminado'], ['f-002.txt', 'esperando'], ['f-003.txt', 'terminado'], ['f-004.txt', 'esperando'], ['f-005.txt', 'esperando'], ['f-006.txt', 'esperando'],
  ]);
});

test('anteriores carries result, state and decision, newest last, and keeps only the newest 20,000', async (t) => {
  const { state, cases } = await setup(t);
  for (let i = 0; i <= PREVIOUS_LIMIT; i++) {
    await state.saveCase({ runId: 'v-0', key: `k${i}`, name: `old-${i}.txt`, status: 'done', result: { numero: String(i) }, steps: {}, card: null, failure: null, decision: i === PREVIOUS_LIMIT ? { salida: 'aceptar' } : null });
  }
  const seen: any[][] = [];
  const scripts = { ...invoiceScripts, comparar: (io: Parameters<FakeScript>[0]) => { seen.push(io.anteriores); return invoiceScripts.comparar(io); } };
  const { flow } = await setup(t, scripts);
  const report = await runFlow({ flow, cases: cases.slice(0, 1), run: RUN, state, python: fakePython(scripts), ai: invoiceAi(), model: () => null, readSource: (rel) => join(flow.projectRoot, rel) });
  assert.equal(report.previousOmitted, 2, 'the run step, after the case, sees one more left out');
  const rows = seen[0]!;
  assert.equal(rows.length, PREVIOUS_LIMIT);
  assert.equal(rows[0].nombre, 'old-1.txt', 'the oldest one is left out');
  assert.deepEqual(rows.at(-1), { nombre: `old-${PREVIOUS_LIMIT}.txt`, clave: `k${PREVIOUS_LIMIT}`, vuelta: 'v-0', estado: 'terminado', resultado: { numero: String(PREVIOUS_LIMIT) }, decision: { salida: 'aceptar' } });
});

test('the same bytes under another name are one case, and a case already done or waiting does not run again; a failed one does', async (t) => {
  const { go, cases, root } = await setup(t);
  await writeFiles(root, { 'facturas/copia.txt': String(invoiceExamples['casos/f-001.txt']!) });
  const copy = await readCase(join(root, 'facturas/copia.txt'));
  const first = await go({ cases: [cases[0]!, copy, cases[1]!] });
  assert.deepEqual(first.cases.map((c) => c.name), ['copia.txt', 'f-002.txt'], 'by name: the copy comes first and f-001 is its repeat');
  assert.equal(first.repeated, 1);

  const second = await go({ cases: [cases[0]!, cases[1]!, cases[2]!] });
  assert.deepEqual(second.cases.map((c) => c.name), ['f-003.txt']);
  assert.equal(second.seen, 2);
});

test('a failed case is taken again by the next run', async (t) => {
  let fail = true;
  const scripts = { ...invoiceScripts, comparar: (io: Parameters<FakeScript>[0]) => {
    if (fail) throw new Error('cortado');
    return invoiceScripts.comparar(io);
  } };
  const { go, cases } = await setup(t, scripts);
  const first = await go({ cases: cases.slice(0, 1) });
  assert.equal(first.cases[0]!.status, 'failed');
  fail = false;
  const second = await go({ cases: cases.slice(0, 1) });
  assert.equal(second.cases[0]!.status, 'done');
});

test('a run step that fails is said apart from the cases; every step attempt is in the register', async (t) => {
  const { go, state } = await setup(t, { ...invoiceScripts, exportar: () => { throw new Error('disco lleno'); } });
  const report = await go();
  assert.deepEqual(report.runSteps, [{ id: 'exportar', ok: false, error: 'disco lleno' }]);
  const steps = state.steps();
  const one = steps.filter((s) => s.caseKey === report.cases[0]!.key).map((s) => [s.step, s.status]);
  assert.deepEqual(one, [['leer', 'ok'], ['comparar', 'ok'], ['nota', 'skipped'], ['revisar', 'skipped']]);
  const ai = steps.find((s) => s.step === 'leer')!;
  assert.deepEqual(ai.usage, { model: 'fake/flash', costUsd: 0.001 });
  assert.deepEqual(steps.at(-1)!.step, 'exportar');
  assert.equal(steps.at(-1)!.caseKey, null);
});

test('a run stopped on its signal starts no case after it and runs no run step; the cases left are not saved', async (t) => {
  const stop = new AbortController();
  const scripts = { ...invoiceScripts, comparar: (io: Parameters<FakeScript>[0]) => {
    // Stopped while the second case ends well: that case counts, the third never starts.
    if (io.entrada.caso.nombre === 'f-002.txt') stop.abort();
    return invoiceScripts.comparar(io);
  } };
  const { flow, cases, calls, state, root } = await setup(t, scripts);
  const report = await runFlow({ flow, cases, run: RUN, state, python: fakePython(scripts, calls), ai: invoiceAi(), model: () => 'fake/flash', readSource: (rel) => join(root, rel), signal: stop.signal });
  assert.deepEqual(report.cases.map((c) => [c.name, c.status]), [['f-001.txt', 'done'], ['f-002.txt', 'waiting']]);
  assert.deepEqual(report.stopped, { code: 'stopped', left: 4 });
  assert.deepEqual(report.runSteps, [], 'the sheet of a run cut short would say cases that never ran');
  assert.ok(!calls.some((c) => c.step === 'exportar'));
});

test('a step cut by the stop is not its case\'s failure: the case is left for the next run, even when it is the last', async (t) => {
  for (const cutAt of ['f-002.txt', 'f-006.txt']) {
    const stop = new AbortController();
    const scripts = { ...invoiceScripts, comparar: (io: Parameters<FakeScript>[0]) => {
      // What a runner gives for a script it stopped: a failure that is the stop's, not the invoice's.
      if (io.entrada.caso.nombre === cutAt) { stop.abort(); throw new Error('stopped'); }
      return invoiceScripts.comparar(io);
    } };
    const { flow, cases, calls, state, root } = await setup(t, scripts);
    const report = await runFlow({ flow, cases, run: RUN, state, python: fakePython(scripts, calls), ai: invoiceAi(), model: () => 'fake/flash', readSource: (rel) => join(root, rel), signal: stop.signal });
    const ran = cutAt === 'f-002.txt' ? 1 : 5;
    assert.equal(report.cases.length, ran, cutAt);
    assert.ok(report.cases.every((c) => c.status !== 'failed'), `${cutAt}: no case is failed by the stop`);
    assert.deepEqual(report.stopped, { code: 'stopped', left: 6 - ran }, cutAt);
    assert.deepEqual(report.runSteps, [], cutAt);
    const cut = cases.find((c) => c.name === cutAt)!;
    assert.equal(await state.status(cut.key), null, `${cutAt}: not saved, so the next run takes it`);
  }
});
