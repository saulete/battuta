import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { DataStoreError, type StoreOp } from '../src/core/data-store.ts';
import { FlowMemory, FlowRecords, loadExamples, loadFlow, MemoryFlowState, runFlow, runTrial, type AiRunner, type StoredVersion } from '../src/core/flows/index.ts';
import { ANA, ROUTINE, SCOPE, STORES, addInvoices, flowsOn, freshAddress, openStore, routineAt, stateAi, stateFiles, stateScripts, versionOf, watched, writeStateFlow, type StoreKind } from './support/flows-state.ts';
import { fakePython, flowDir, invoiceAi, invoiceExamples, invoiceFiles, invoiceFlow, invoiceScripts, tempProject, writeFiles, writeFlow, type FakeScript, type Files } from './support/flows.ts';

/**
 * The flow's memory between runs (`estado`, memory.ts): read by the split and the end steps as
 * `estado.json`, written by the last end step that leaves `estado` when the round ends well, kept
 * with its ten previous versions, and tried from `ejemplos/estado.json` without touching the
 * routine's. Over the real store, on SQLite and on Postgres.
 */

/** A flow that discovers neighbours: a split, one case, and a step at the end that writes where to go on. */
const trackingFlow = {
  version: 1,
  entradas: [{ id: 'entrada', tipo: 'carpeta', explica: 'La carpeta con la lista.' }],
  casos: { nombre: { uno: 'barrio', varios: 'barrios' } },
  pasos: [
    { id: 'repartir', tipo: 'python', ambito: 'reparto', script: 'repartir.py', explica: 'Reparte los barrios.' },
    { id: 'mirar', tipo: 'python', script: 'mirar.py', explica: 'Mira un barrio.' },
    { id: 'cerrar', tipo: 'python', ambito: 'vuelta', script: 'cerrar.py', explica: 'Apunta por dónde va.' },
    { id: 'otro', tipo: 'python', ambito: 'vuelta', script: 'otro.py', explica: 'Otra cosa al final.' },
  ],
  resultado: { visto: 'mirar.visto' },
};

const trackingFiles: Files = {
  'repartir.py': 'print("played by the test")\n',
  'mirar.py': 'print("played by the test")\n',
  'cerrar.py': 'print("played by the test")\n',
  'otro.py': 'print("played by the test")\n',
};

/** The choice of the examples: one folder, no files, which the split does not need to make its cases. */
const chosen = (root: string) => ({ kind: 'carpeta' as const, name: 'barrios', root, files: [], entries: [{ id: 'entrada', kind: 'carpeta' as const, name: 'barrios', root, files: [] }] });

test('the split and the end steps read the memory; a case step does not; the last end step that leaves it wins', async (t) => {
  const root = await tempProject(t);
  await writeFlow(root, 'rastreo', trackingFlow, trackingFiles);
  const loaded = await loadFlow(root, 'rastreo', { forbidden: [] });
  assert.ok(loaded.ok, loaded.ok ? '' : JSON.stringify(loaded.errors));
  const seen: Record<string, unknown>[] = [];
  const scripts: Record<string, FakeScript> = {
    repartir: ({ estado }) => { seen.push({ step: 'repartir', estado }); return { casos: [{ nombre: 'Centro', clave: 'centro' }, { nombre: 'Norte', clave: 'norte' }] }; },
    mirar: ({ estado }) => { seen.push({ step: 'mirar', estado }); return { visto: 'ok' }; },
    cerrar: ({ estado }) => { seen.push({ step: 'cerrar', estado }); return { estado: { siguiente: 6 } }; },
    otro: ({ estado }) => { seen.push({ step: 'otro', estado }); return { estado: { siguiente: 7, hechas: { busqueda: '2026-12-01' } } }; },
  };
  const ai: AiRunner = async () => ({ ok: false, error: 'no AI step here' });
  const memory = { siguiente: 5, hechas: { busqueda: '2026-12-01' } };
  const report = await runFlow({
    flow: loaded.flow, cases: [], input: chosen(root), run: { id: 'r1', date: '2026-12-11' }, state: new MemoryFlowState(),
    python: fakePython(scripts), ai, model: () => null, readSource: (p) => join(root, p), estado: memory,
  });
  assert.equal(report.cases.length, 2);
  assert.deepEqual(seen.filter((s) => s.step === 'mirar').map((s) => s.estado), [undefined, undefined], 'a case step does not get it');
  for (const step of ['repartir', 'cerrar', 'otro']) {
    assert.deepEqual(seen.find((s) => s.step === step)!.estado, memory, `${step} reads it`);
  }
  assert.deepEqual(report.estado, { siguiente: 7, hechas: { busqueda: '2026-12-01' } }, 'the last end step takes its place');
});

test('an end step that leaves `estado` that is not an object fails that step, and the run keeps no memory', async (t) => {
  const root = await tempProject(t);
  await writeFlow(root, 'rastreo', trackingFlow, trackingFiles);
  const loaded = await loadFlow(root, 'rastreo', { forbidden: [] });
  assert.ok(loaded.ok);
  const scripts: Record<string, FakeScript> = {
    repartir: () => ({ casos: [{ nombre: 'Centro' }] }), mirar: () => ({ visto: 'ok' }),
    cerrar: () => ({ estado: [1] }), otro: () => ({ estado: { siguiente: 9 } }),
  };
  const report = await runFlow({
    flow: loaded.flow, cases: [], input: chosen(root), run: { id: 'r1', date: '2026-12-11' }, state: new MemoryFlowState(),
    python: fakePython(scripts), ai: async () => ({ ok: false, error: 'no AI step here' }), model: () => null, readSource: (p) => join(root, p),
  });
  assert.deepEqual(report.runSteps, [
    { id: 'cerrar', ok: false, error: 'estado: the flow\'s memory must be a JSON object' },
    { id: 'otro', ok: true },
  ]);
  assert.deepEqual(report.estado, { siguiente: 9 }, 'the step that wrote it wrongly leaves no memory of its own');
});

/** A stored flow with the invoices, its memory, and a runner over the real store. */
async function world(kind: StoreKind, t: Parameters<typeof tempProject>[0], o: { scripts?: Record<string, FakeScript>; ai?: AiRunner; definition?: unknown; files?: Files; inputs?: boolean; hook?: Parameters<typeof watched>[1] } = {}) {
  const root = await tempProject(t);
  await writeStateFlow(root, o.definition ?? undefined, o.files ?? stateFiles);
  await addInvoices(root, [1]);
  const address = await freshAddress(kind, t);
  const { store, close } = openStore(address, (inner) => (o.hook ? watched(inner, o.hook) : inner));
  t.after(close);
  const version: StoredVersion = await versionOf(root);
  await new FlowRecords(store, ANA).saveVersion(version, SCOPE);
  const flows = flowsOn(store, { scripts: o.scripts ?? stateScripts, ai: o.ai ?? stateAi(), recentMs: -3_600_000 });
  const routine = o.inputs ? { ...routineAt(root), inputs: { entrada: { path: join(root, 'barrios') } } } : routineAt(root);
  const run = () => flows.runner.start(routine, { version: version.fingerprint, trigger: 'test' });
  const memory = new FlowMemory(flows.records!, { routine: ROUTINE, scope: SCOPE });
  return { root, store, version, run, memory, ...flows };
}

for (const { kind, skip } of STORES) {
  test(`${kind}: a round that ends well saves what its end step left, and the next one starts with it`, { skip }, async (t) => {
    const seen: unknown[] = [];
    const w = await world(kind, t, {
      scripts: {
        ...stateScripts,
        exportar: ({ entrada, anteriores, estado }) => { seen.push(estado); return { filas: anteriores.length, fecha: entrada.vuelta.fecha, estado: { siguiente: seen.length } }; },
      },
    });
    assert.deepEqual(await w.memory.view(), { estado: {}, at: null, canGoBack: false });
    assert.equal((await w.run()).status, 'done');
    const first = await w.memory.view();
    assert.deepEqual(first.estado, { siguiente: 1 });
    assert.ok(first.at);
    assert.equal(first.canGoBack, false);
    await addInvoices(w.root, [3]);
    assert.equal((await w.run()).status, 'done');
    assert.deepEqual(seen, [{}, { siguiente: 1 }], 'the second run reads what the first left');
    assert.deepEqual((await w.memory.view()).estado, { siguiente: 2 });
    assert.equal((await w.memory.view()).canGoBack, true);
  });

  test(`${kind}: only an end step writes the memory, never the split`, { skip }, async (t) => {
    const w = await world(kind, t, {
      definition: trackingFlow, files: trackingFiles, inputs: true,
      scripts: {
        // The split answers with `casos` and an `estado` of its own: that one is not the flow's memory.
        repartir: () => ({ casos: [{ nombre: 'Centro', clave: 'centro' }], estado: { siguiente: 99 } }),
        mirar: () => ({ visto: 'ok' }), cerrar: () => ({ visto: 'fin' }), otro: () => ({}),
      },
    });
    await writeFiles(join(w.root, 'barrios'), { 'lista.txt': 'Centro\n' });
    assert.equal((await w.run()).status, 'done');
    assert.deepEqual(await w.memory.view(), { estado: {}, at: null, canGoBack: false }, 'the split is never the memory');
  });

  test(`${kind}: the end of the run and its memory go in one batch: a store error leaves it open and the next start saves it`, { skip }, async (t) => {
    let cut = 0;
    const hook = {
      before: (ops: StoreOp[]) => {
        if (!cut && ops.some((o) => o.op === 'update' && o.space === 'flow.runs' && o.data.status === 'done')) {
          cut++;
          throw new DataStoreError('timeout', 'the store did not answer in time');
        }
      },
    };
    const w = await world(kind, t, {
      hook,
      scripts: { ...stateScripts, exportar: () => ({ estado: { siguiente: 1 } }) },
    });
    await assert.rejects(w.run(), (e: unknown) => e instanceof DataStoreError);
    assert.equal(cut, 1);
    const runs = await w.records!.all(w.records!.ctx({ kind: 'automation', id: ROUTINE }), 'flow.runs', { where: [{ field: 'routine', op: 'eq', value: ROUTINE }], order: [{ field: 'startedAt' }] });
    assert.equal(runs.at(-1)!.data.status, 'running', 'never done without its memory');
    assert.deepEqual((await w.memory.view()).estado, {}, 'nothing saved on its own');
    // A restart takes the open run up: its finished end step is not run again, and the close saves the memory.
    assert.equal((await w.run()).status, 'done');
    assert.deepEqual((await w.memory.view()).estado, { siguiente: 1 });
  });

  test(`${kind}: the split reads the memory, and a round whose split fails does not save it`, { skip }, async (t) => {
    const seen: unknown[] = [];
    let broken = false;
    const w = await world(kind, t, {
      definition: trackingFlow, files: trackingFiles, inputs: true,
      scripts: {
        repartir: ({ estado }) => { seen.push(estado); return broken ? { nada: true } : { casos: [{ nombre: 'Centro', clave: 'centro' }] }; },
        mirar: () => ({ visto: 'ok' }), cerrar: () => ({ estado: { siguiente: 1 } }), otro: () => ({}),
      },
    });
    await writeFiles(join(w.root, 'barrios'), { 'lista.txt': 'Centro\nNorte\n' });
    assert.equal((await w.run()).status, 'done');
    assert.deepEqual(seen, [{}], 'the split starts from the empty memory');
    assert.deepEqual((await w.memory.view()).estado, { siguiente: 1 });
    broken = true;
    const failed = await w.run();
    assert.equal(failed.status, 'stopped');
    assert.match(failed.error ?? '', /no list "casos"/);
    assert.deepEqual((await w.memory.view()).estado, { siguiente: 1 }, 'the memory stays as the last finished round left it');
  });

  test(`${kind}: going back and starting from scratch; the ten before the one in force are kept`, { skip }, async (t) => {
    const w = await world(kind, t);
    const rows = () => w.records!.all(w.records!.ctx({ kind: 'automation', id: ROUTINE }), 'flow.memory', { where: [{ field: 'routine', op: 'eq', value: ROUTINE }], order: [{ field: 'createdAt' }, { field: 'id' }] });
    for (let n = 0; n < 15; n++) await w.memory.save({ n });
    assert.equal((await rows()).length, 11, 'the one in force and the ten before it');
    assert.deepEqual((await w.memory.view()).estado, { n: 14 });
    await w.memory.save({ n: 14 });
    assert.equal((await rows()).length, 11, 'the same one again is no version');
    for (let i = 0; i < 10; i++) assert.equal(await w.memory.back(), true, `back ${i + 1}`);
    assert.deepEqual((await w.memory.view()).estado, { n: 4 }, 'the oldest kept');
    assert.equal((await w.memory.view()).canGoBack, false);
    assert.equal(await w.memory.back(), false, 'nothing before the oldest kept');
    await w.memory.reset();
    assert.deepEqual((await w.memory.view()).estado, {}, '«Empezar de cero» leaves the empty object');
    assert.equal((await w.memory.view()).canGoBack, true, 'and the one before can come back');
    await w.memory.back();
    assert.deepEqual((await w.memory.view()).estado, { n: 4 });
  });

  test(`${kind}: a round that stops does not change the memory`, { skip }, async (t) => {
    let capped = false;
    const plain = stateAi();
    const ai: AiRunner = async (req) => (capped && req.step.modo === 'redactar' ? { ok: false, error: 'the day\'s cap', code: 'budget', defer: true } : plain(req));
    const w = await world(kind, t, {
      ai,
      scripts: { ...stateScripts, exportar: ({ entrada, anteriores }) => ({ filas: anteriores.length, fecha: entrada.vuelta.fecha, estado: { siguiente: 1 } }) },
    });
    assert.equal((await w.run()).status, 'done');
    assert.deepEqual((await w.memory.view()).estado, { siguiente: 1 });
    // The next invoice does not fit: it writes a note, and the day's cap stops the round there, before the end step.
    await addInvoices(w.root, [2]);
    capped = true;
    const stopped = await w.run();
    assert.deepEqual([stopped.status, stopped.error], ['stopped', 'budget']);
    assert.deepEqual((await w.memory.view()).estado, { siguiente: 1 }, 'the memory is the one the last finished round left');
  });

  test(`${kind}: another person has no memory of this routine`, { skip }, async (t) => {
    const w = await world(kind, t);
    await w.memory.save({ siguiente: 3 });
    const bob = new FlowMemory(new FlowRecords(w.store, { id: 'bob', name: 'Bob' }), { routine: ROUTINE, scope: SCOPE });
    assert.deepEqual(await bob.view(), { estado: {}, at: null, canGoBack: false });
  });
}

test('the trial starts from ejemplos/estado.json, and its fingerprint follows it, never the flow\'s', async (t) => {
  const root = await tempProject(t);
  await writeFlow(root, 'facturas', invoiceFlow, invoiceFiles);
  await writeFiles(join(flowDir(root, 'facturas'), 'ejemplos'), { ...invoiceExamples, 'estado.json': JSON.stringify({ siguiente: 3 }) });
  const flow = await loadFlow(root, 'facturas', { forbidden: [] });
  assert.ok(flow.ok);
  const examples = await loadExamples(flow.flow);
  assert.ok(examples.ok, examples.ok ? '' : JSON.stringify(examples.errors));
  assert.deepEqual(examples.examples.estado, { siguiente: 3 });
  const seen: unknown[] = [];
  const scripts: Record<string, FakeScript> = {
    ...invoiceScripts,
    exportar: ({ entrada, anteriores, estado }) => { seen.push(estado); return { filas: anteriores.length, fecha: entrada.vuelta.fecha, estado: { siguiente: 4 } }; },
  };
  const report = await runTrial({ flow: flow.flow, examples: examples.examples, python: fakePython(scripts), ai: invoiceAi(), model: () => null });
  assert.deepEqual(seen, [{ siguiente: 3 }], 'the end step reads the memory of the examples');
  // Another memory is another trial, not another flow: the examples' fingerprint moves and the flow's does not.
  const plain = await tempProject(t);
  await writeFlow(plain, 'facturas', invoiceFlow, invoiceFiles);
  await writeFiles(join(flowDir(plain, 'facturas'), 'ejemplos'), invoiceExamples);
  const baseFlow = await loadFlow(plain, 'facturas', { forbidden: [] });
  assert.ok(baseFlow.ok);
  const baseExamples = await loadExamples(baseFlow.flow);
  assert.ok(baseExamples.ok);
  const base = await runTrial({ flow: baseFlow.flow, examples: baseExamples.examples, python: fakePython(invoiceScripts), ai: invoiceAi(), model: () => null });
  assert.equal(report.fingerprints.flow, base.fingerprints.flow, 'the memory is not part of the flow');
  assert.notEqual(report.fingerprints.examples, base.fingerprints.examples, 'it is part of the examples');
});
