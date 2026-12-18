import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { Routines } from '../src/core/routines.ts';
import { FlowCards, FlowRunner, FlowStoreError, StoreFlowState, storedFlow, type AiRunner, type PythonRunner, type RunSummary } from '../src/core/flows/index.ts';
import { fakeAi, fakePython, tempProject, writeFiles, type FakeScript } from './support/flows.ts';
import { ROUTINE, SCOPE, STORES, flowsOn, freshAddress, openStore, routineAt, versionOf, writeStateFlow } from './support/flows-state.ts';

/**
 * What happens after the click (second round of the review of A0b), over the real store: a step after
 * the click that fails or is put aside never blocks the routine nor starts the case again; the
 * decision is fixed once its case is taken; the steps at the end run once per run and a card left
 * undecided never holds back another run's sheet; a click's run that fails leaves a row; and the case
 * goes on with the version that made its card. Python and the AI are played.
 */

const avisos = {
  version: 1,
  casos: { carpeta: 'avisos', patron: '*.txt', nombre: { uno: 'aviso', varios: 'avisos' } },
  pasos: [
    { id: 'leer', tipo: 'python', script: 'leer.py', explica: 'Lee el cobro.' },
    { id: 'revisar', tipo: 'visto_bueno', si: 'leer.vencido == true', explica: 'Te enseña los vencidos.', campos: [{ nombre: 'Cliente', campo: 'leer.cliente' }], salidas: [{ id: 'enviar', texto: 'Enviarlo' }, { id: 'no', texto: 'No enviarlo' }] },
    { id: 'confirmar', tipo: 'ia', instrucciones: 'confirmar.md', datos: ['leer.cliente'], si: 'revisar.salida != no', explica: 'Escribe el recordatorio.' },
    { id: 'guardar', tipo: 'python', script: 'guardar.py', si: 'revisar.salida != no', explica: 'Lo deja en su sitio.' },
    { id: 'hoja', tipo: 'python', ambito: 'vuelta', script: 'hoja.py', explica: 'La hoja de la vuelta.' },
  ],
  resultado: { cliente: 'leer.cliente', dejado: 'guardar.dejado' },
};
const files = { 'leer.py': '#', 'guardar.py': '#', 'guardar2.py': '#', 'hoja.py': '#', 'confirmar.md': 'Escribe.' };
const scripts: Record<string, FakeScript> = {
  leer: async ({ caseText }) => {
    const [cliente, vencido] = (await caseText()).trim().split(';');
    if (cliente === 'parar') await new Promise((r) => setTimeout(r, 0));
    return { cliente, vencido: vencido === 'si' };
  },
  guardar: ({ entrada }) => {
    if (entrada.pasos.leer.cliente === 'Roto') throw new Error('the disk is full');
    return { dejado: `v1 ${entrada.pasos.leer.cliente}` };
  },
  guardar2: () => ({ dejado: 'v2' }),
  hoja: ({ entrada }) => ({ casos: entrada.casos.map((c: { nombre: string; estado: string }) => `${c.nombre}:${c.estado}`) }),
};
const okAi = fakeAi((req) => ({ texto: `Hola ${String(req.data?.['leer.cliente'])}` }));

async function world(t: TestContext, kind: 'sqlite' | 'postgres', start: Record<string, string>) {
  const root = await tempProject(t);
  await writeStateFlow(root, avisos, files);
  await writeFiles(root, Object.fromEntries(Object.entries(start).map(([k, v]) => [`avisos/${k}`, v])));
  const { store, close } = openStore(await freshAddress(kind, t));
  t.after(close);
  const version = await versionOf(root);
  const on = flowsOn(store);
  await on.records!.saveVersion(version, SCOPE);
  const calls: { step: string; entrada: any }[] = [];
  const clicks: RunSummary[] = [];
  const runnerWith = (o: { python?: PythonRunner; ai?: AiRunner } = {}) => new FlowRunner({
    records: on.records, python: o.python ?? fakePython(scripts, calls), ai: o.ai ?? okAi, forbidden: [], recentMs: 0, onDecisionRun: (s) => clicks.push(s),
    flowOf: async (v, r) => storedFlow(v, r.projectRoot, join(r.projectRoot, '.battuta-project', 'flujos', v.name)),
  });
  const cards = new FlowCards({ records: on.records });
  const card = async (name: string) => (await cards.waiting({ routine: ROUTINE })).cards.find((c) => c.name === name)!;
  const caseRow = async (name: string) => (await on.records!.all(on.records!.ctx({ kind: 'person', id: 'ana' }), 'flow.cases', { where: [{ field: 'name', op: 'eq', value: name }], order: [{ field: 'id' }] }))[0]!;
  const sheets = () => calls.filter((c) => c.step === 'hoja').map((c) => (c.entrada.casos as { nombre: string; estado: string }[]).map((x) => `${x.nombre}:${x.estado}`));
  return { root, on, version, calls, clicks, runnerWith, cards, card, caseRow, sheets };
}
const start = (w: Awaited<ReturnType<typeof world>>, runner: FlowRunner, id: string) => runner.start(routineAt(w.root), { version: w.version.fingerprint, trigger: 'test', id });

for (const s of STORES) {
  test(`a step after the click that fails: the case stays failed with its decision, the click's run says so, and the next run neither starts it again nor trips on its card (${s.kind})`, { skip: s.skip }, async (t) => {
    const w = await world(t, s.kind, { 'a.txt': 'Roto;si', 'b.txt': 'Sol;no' });
    const runner = w.runnerWith();
    await start(w, runner, 'run-fail-1');
    await w.cards.answer((await w.card('a.txt')).id, { salida: 'enviar' });
    const click = await runner.continueDecided(routineAt(w.root), w.version.fingerprint);
    assert.deepEqual([click!.status, click!.counts.failed], ['done', 1]);
    assert.deepEqual(w.clicks.map((c) => c.counts.failed), [1], 'the failure reaches whoever records the routine\'s runs');
    const row = await w.caseRow('a.txt');
    assert.deepEqual([row.data.status, JSON.parse(String(row.data.decision)).salida], ['failed', 'enviar']);

    await writeFiles(w.root, { 'avisos/d.txt': 'Luna;no' });
    const next = await start(w, runner, 'run-fail-2');
    assert.equal(next.status, 'done', next.error ?? '');
    assert.deepEqual([next.counts.done, next.counts.seen], [1, 2], 'the new file is taken; the failed one is not');
    assert.equal(w.calls.filter((c) => c.step === 'leer' && c.entrada.caso.nombre === 'a.txt').length, 1, 'never from the start again');
  });

  test(`a step after the click put aside (the AI's day cap): the case goes back to decided and the next run goes on from after the click (${s.kind})`, { skip: s.skip }, async (t) => {
    const w = await world(t, s.kind, { 'a.txt': 'Bar Pepe;si' });
    let capped = true;
    const ai: AiRunner = async (req) => (req.step.id === 'confirmar' && capped ? { ok: false, error: 'the day cap', code: 'cap', defer: true } : okAi(req));
    const runner = w.runnerWith({ ai });
    await start(w, runner, 'run-defer-1');
    await w.cards.answer((await w.card('a.txt')).id, { salida: 'enviar' });
    const click = await runner.continueDecided(routineAt(w.root), w.version.fingerprint);
    assert.equal(click!.status, 'stopped');
    assert.equal((await w.caseRow('a.txt')).data.status, 'decided', 'put aside, still decided');
    // Put aside, it is fixed: the decision is not changed under it.
    const aCard = await cardOf(w, 'a.txt');
    await assert.rejects(() => w.cards.change(aCard.id, { salida: 'no', replaces: aCard.decision!.id }), (e: unknown) => e instanceof FlowStoreError && e.code === 'changed-elsewhere');

    capped = false;
    const next = await start(w, runner, 'run-defer-2');
    assert.equal(next.status, 'done', next.error ?? '');
    const row = await w.caseRow('a.txt');
    assert.deepEqual([row.data.status, JSON.parse(String(row.data.result)).dejado], ['done', 'v1 Bar Pepe']);
    assert.equal(w.calls.filter((c) => c.step === 'leer').length, 1, 'the steps before the click never ran again');
  });

  test(`the decision is fixed once its case is taken: a change before counts, one after is refused, also from another process (${s.kind})`, { skip: s.skip }, async (t) => {
    const w = await world(t, s.kind, { 'a.txt': 'Bar Pepe;si', 'c.txt': 'Sol;si' });
    const calls: { step: string; entrada: any }[] = [];
    const base = fakePython(scripts, calls);
    const refused: string[] = [];
    let changedC = false;
    const python: PythonRunner = async (req) => {
      if (req.step.id === 'guardar' && !changedC) {
        changedC = true;
        // While a.txt goes on: its own decision is fixed; c.txt, not taken yet, may still change.
        const aCard = await cardOf(w, 'a.txt');
        await w.cards.change(aCard.id, { salida: 'no', replaces: aCard.decision!.id }).catch((e: unknown) => { if (e instanceof FlowStoreError) refused.push(e.code); });
        const cCard = await cardOf(w, 'c.txt');
        await w.cards.change(cCard.id, { salida: 'no', replaces: cCard.decision!.id });
      }
      return base(req);
    };
    const runner = w.runnerWith({ python });
    await start(w, runner, 'run-fix-1');
    await w.cards.answer((await w.card('a.txt')).id, { salida: 'enviar' });
    await w.cards.answer((await w.card('c.txt')).id, { salida: 'enviar' });
    await runner.continueDecided(routineAt(w.root), w.version.fingerprint);
    assert.deepEqual(refused, ['changed-elsewhere'], 'a.txt was taken: its decision is fixed');
    assert.deepEqual(calls.filter((c) => c.step === 'guardar').map((c) => c.entrada.pasos.leer.cliente), ['Bar Pepe'], 'c.txt goes on with the decision in force when it was taken: «No enviarlo»');
    assert.equal(JSON.parse(String((await w.caseRow('c.txt')).data.decision)).salida, 'no');
  });

  test(`a change and a run that takes the case at once: the claim lets only the first one through (${s.kind})`, { skip: s.skip }, async (t) => {
    const w = await world(t, s.kind, { 'a.txt': 'Bar Pepe;si' });
    await start(w, w.runnerWith(), 'run-claim-1');
    await w.cards.answer((await w.card('a.txt')).id, { salida: 'enviar' });
    // Another process takes the case (its claim is written), and the case reads as decided again for a moment.
    const other = new StoreFlowState(w.on.records!, { routine: ROUTINE, run: 'run-claim-other', scope: SCOPE, now: Date.now });
    assert.ok(await other.adopt({ key: String((await w.caseRow('a.txt')).data.key) }));
    const row = await w.caseRow('a.txt');
    await w.on.records!.batch(w.on.records!.ctx({ kind: 'automation', id: ROUTINE }), [{ op: 'update', space: 'flow.cases', id: row.id, data: { status: 'decided' } }]);
    const aCard = await cardOf(w, 'a.txt');
    await assert.rejects(() => w.cards.change(aCard.id, { salida: 'no', replaces: aCard.decision!.id }), (e: unknown) => e instanceof FlowStoreError && e.code === 'changed-elsewhere');
  });

  test(`a change that comes between reading the case and claiming it: the case goes on with the new decision (${s.kind})`, { skip: s.skip }, async (t) => {
    const w = await world(t, s.kind, { 'a.txt': 'Bar Pepe;si' });
    await start(w, w.runnerWith(), 'run-window-1');
    await w.cards.answer((await w.card('a.txt')).id, { salida: 'enviar' });
    // The run has read the case; before it reads the card and claims it, the person changes the decision.
    const records = w.on.records!;
    let changed = false;
    const between = new Proxy(records, {
      get(target, prop, receiver) {
        if (prop !== 'find') { const v = Reflect.get(target, prop, receiver); return typeof v === 'function' ? v.bind(target) : v; }
        return async (...args: Parameters<typeof records.find>) => {
          if (args[1] === 'flow.cards' && !changed) {
            changed = true;
            const aCard = await cardOf(w, 'a.txt');
            await w.cards.change(aCard.id, { salida: 'no', replaces: aCard.decision!.id });
          }
          return target.find(...args);
        };
      },
    });
    const state = new StoreFlowState(between, { routine: ROUTINE, run: 'run-window-2', scope: SCOPE, now: Date.now });
    const taken = await state.adopt({ key: String((await w.caseRow('a.txt')).data.key) });
    assert.ok(changed);
    assert.equal(taken?.revisar?.salida, 'no', 'what is kept with it after taking it, not what was read before');
  });

  test(`the steps at the end: once per run, when its last card is decided; a card left undecided never holds back another run's sheet; a stopped run hands its cases on (${s.kind})`, { skip: s.skip }, async (t) => {
    const w = await world(t, s.kind, { 'a.txt': 'A;si', 'b.txt': 'B;no', 'c.txt': 'C;si' });
    const runner = w.runnerWith();
    await start(w, runner, 'run-day-1');
    await w.cards.answer((await w.card('a.txt')).id, { salida: 'enviar' });
    await runner.continueDecided(routineAt(w.root), w.version.fingerprint);
    assert.equal(w.sheets().length, 0, 'c.txt of the first day still waits');

    await writeFiles(w.root, { 'avisos/d.txt': 'D;si' });
    await start(w, runner, 'run-day-2');
    assert.equal(w.sheets().length, 0, 'the second day has a card of its own');
    await w.cards.answer((await w.card('d.txt')).id, { salida: 'enviar' });
    await runner.continueDecided(routineAt(w.root), w.version.fingerprint);
    assert.deepEqual(w.sheets(), [['a.txt:terminado', 'b.txt:terminado', 'c.txt:esperando', 'd.txt:terminado']], 'the second day\'s last card decided: its sheet, with the first day\'s cases; c.txt does not hold it back');

    await w.cards.answer((await w.card('c.txt')).id, { salida: 'no' });
    await runner.continueDecided(routineAt(w.root), w.version.fingerprint);
    assert.equal(w.sheets().length, 1, 'the first day\'s sheet was made already: c.txt goes to the next one');
    await start(w, runner, 'run-day-3');
    assert.deepEqual(w.sheets().at(-1), ['c.txt:terminado']);

    // A run stopped in the middle: what it ended goes to the next sheet.
    await writeFiles(w.root, { 'avisos/e.txt': 'E;no', 'avisos/f.txt': 'F;no' });
    const stopping: PythonRunner = async (req) => {
      if (req.step.id === 'leer' && req.caseFile?.path.endsWith('e.txt')) void stopper.stop(ROUTINE);
      return fakePython(scripts, w.calls)(req);
    };
    const stopper = w.runnerWith({ python: stopping });
    const cut = await start(w, stopper, 'run-day-4');
    assert.equal(cut.status, 'stopped');
    assert.equal(w.sheets().length, 2, 'no sheet for a stopped run');
    await start(w, runner, 'run-day-5');
    assert.deepEqual(w.sheets().at(-1), ['e.txt:terminado', 'f.txt:terminado']);
  });

  test(`the case goes on with the version that made its card, not with one published since (${s.kind})`, { skip: s.skip }, async (t) => {
    const w = await world(t, s.kind, { 'a.txt': 'Bar Pepe;si' });
    const runner = w.runnerWith();
    await start(w, runner, 'run-ver-1');
    const changed = JSON.parse(JSON.stringify(avisos)) as { pasos: Record<string, unknown>[] };
    changed.pasos[3] = { ...changed.pasos[3], script: 'guardar2.py' };
    await writeStateFlow(w.root, changed, files);
    const v2 = await versionOf(w.root);
    assert.notEqual(v2.fingerprint, w.version.fingerprint);
    await w.on.records!.saveVersion(v2, SCOPE);
    await w.cards.answer((await w.card('a.txt')).id, { salida: 'enviar' });
    const click = await runner.continueDecided(routineAt(w.root), v2.fingerprint);
    assert.equal(click!.version, w.version.fingerprint, 'the run of the click is of the card\'s version');
    assert.equal(JSON.parse(String((await w.caseRow('a.txt')).data.result)).dejado, 'v1 Bar Pepe');
  });
}

async function cardOf(w: Awaited<ReturnType<typeof world>>, name: string) {
  const id = (await w.on.records!.all(w.on.records!.ctx({ kind: 'person', id: 'ana' }), 'flow.cards', { where: [{ field: 'name', op: 'eq', value: name }], order: [{ field: 'id' }] }))[0]!.id;
  return w.cards.get(id);
}

test('a click\'s run that failed is a row of the routine\'s runs, failed and unseen; one that went well is none', async (t) => {
  const home = await tempProject(t);
  const routines = new Routines({
    home, now: () => 1_000, publish: () => {}, send: async () => {},
    runAi: async () => { throw new Error('no'); }, runScript: async () => { throw new Error('no'); }, runFlow: async () => ({ status: 'ok' }),
  });
  await routines.load();
  const p = await routines.propose('s1', home, { name: 'Avisos', kind: 'flow', flujo: 'avisos', schedule: '0 8 * * *' });
  const r = await routines.accept((p as { id: string }).id, {}, { id: 'r-avisos', flow: { name: 'avisos', version: 'a'.repeat(64) } });
  await routines.flowClickFailed(r.id, '6f1c1f0e-1d7a-4c55-9a51-6f1d1b2c3d4e', 'failed-after-click');
  await routines.flowClickFailed(r.id, '6f1c1f0e-1d7a-4c55-9a51-6f1d1b2c3d4e', 'failed-after-click');
  const runs = routines.view().routines[0]!.runs;
  assert.equal(runs.length, 1, 'once');
  assert.deepEqual([runs[0]!.status, runs[0]!.seen, runs[0]!.error], ['failed', false, 'failed-after-click']);
});
