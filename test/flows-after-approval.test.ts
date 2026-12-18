import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { FlowCards, FlowRunner, FlowStoreError, storedFlow, type PythonRunner } from '../src/core/flows/index.ts';
import { fakeAi, fakePython, tempProject, writeFiles, type FakeScript } from './support/flows.ts';
import { ROUTINE, STORES, flowsOn, freshAddress, openStore, routineAt, versionOf, writeStateFlow } from './support/flows-state.ts';

/**
 * «Flujos, segunda parte», A0 (second piece): the steps after the person's click and the open steps at
 * the end of the run, over the real store. A reminder waits for the click; «Cambiar el texto» sends
 * the changed text to the step after it, which leaves it; «No enviarlo» skips it. The steps at the
 * end get every case of the run: an AI step sums them up and a script groups them by client. A run
 * cut while a decided case goes on is taken up at start and never does a step twice. Python and the
 * AI are played.
 */

const avisos = {
  version: 1,
  casos: { carpeta: 'avisos', patron: '*.txt', nombre: { uno: 'aviso', varios: 'avisos' } },
  pasos: [
    { id: 'leer', tipo: 'python', script: 'leer.py', explica: 'Lee el cobro.' },
    { id: 'texto', tipo: 'ia', instrucciones: 'texto.md', datos: ['leer.cliente', 'leer.importe'], explica: 'Escribe el recordatorio.' },
    {
      id: 'revisar', tipo: 'visto_bueno', si: 'leer.vencido == true', explica: 'Te enseña los vencidos.',
      campos: [{ nombre: 'Cliente', campo: 'leer.cliente' }, { nombre: 'Recordatorio', campo: 'texto.texto' }],
      salidas: [{ id: 'enviar', texto: 'Enviarlo' }, { id: 'cambiar', texto: 'Cambiar el texto', edita: 'texto.texto' }, { id: 'no', texto: 'No enviarlo' }],
    },
    { id: 'guardar', tipo: 'python', script: 'guardar.py', si: 'revisar.salida != no', explica: 'Deja el recordatorio en su sitio.' },
    { id: 'resumen', tipo: 'ia', ambito: 'vuelta', instrucciones: 'resumen.md', datos: ['casos'], explica: 'Resume la vuelta.' },
    { id: 'hoja', tipo: 'python', ambito: 'vuelta', script: 'hoja.py', explica: 'Agrupa por cliente.' },
  ],
  resultado: { cliente: 'leer.cliente', dejado: 'guardar.dejado' },
};
const files = { 'leer.py': '#', 'guardar.py': '#', 'hoja.py': '#', 'texto.md': 'Escribe.', 'resumen.md': 'Resume.' };

const scripts: Record<string, FakeScript> = {
  leer: async ({ caseText }) => {
    const [cliente, importe, vencido] = (await caseText()).trim().split(';');
    return { cliente, importe: Number(importe), vencido: vencido === 'si' };
  },
  guardar: ({ entrada }) => ({ dejado: entrada.pasos.revisar?.texto ?? entrada.pasos.texto.texto }),
  hoja: ({ entrada }) => {
    const porCliente: Record<string, number> = {};
    for (const c of entrada.casos) porCliente[c.resultado?.cliente ?? '?'] = (porCliente[c.resultado?.cliente ?? '?'] ?? 0) + 1;
    return { porCliente, resumen: entrada.pasos.resumen?.texto ?? null, casos: entrada.casos.length };
  },
};
const ai = fakeAi((req) => (req.step.id === 'texto'
  ? { texto: `Hola ${String(req.data?.['leer.cliente'])}, debes ${String(req.data?.['leer.importe'])} €.` }
  : { texto: `${(req.data?.casos as unknown[]).length} avisos en la vuelta.` }));

async function world(t: TestContext, kind: 'sqlite' | 'postgres') {
  const root = await tempProject(t);
  await writeStateFlow(root, avisos, files);
  await writeFiles(root, { 'avisos/a.txt': 'Bar Pepe;120;si', 'avisos/b.txt': 'Sol;30;no', 'avisos/c.txt': 'Bar Pepe;50;si' });
  const { store, close } = openStore(await freshAddress(kind, t));
  t.after(close);
  const version = await versionOf(root);
  return { root, store, version };
}

for (const s of STORES) {
  test(`steps after the click: «Cambiar el texto» sends the changed text on, «No enviarlo» skips the step, and a decision that went on is not changed under it (${s.kind})`, { skip: s.skip }, async (t) => {
    const w = await world(t, s.kind);
    const calls: { step: string; entrada: any }[] = [];
    const on = flowsOn(w.store, { python: fakePython(scripts, calls), ai });
    await on.records!.saveVersion(w.version, { kind: 'project', id: 'p-oficina' });
    const decided: string[] = [];
    const cards = new FlowCards({ records: on.records, decided: (r) => decided.push(r) });

    const first = await on.runner.start(routineAt(w.root), { version: w.version.fingerprint, trigger: 'test', id: 'run-after-1' });
    assert.deepEqual([first.counts.done, first.counts.waiting], [1, 2]);
    const waiting = (await cards.waiting({ routine: ROUTINE })).cards;
    assert.equal(waiting.length, 2);
    const a = waiting.find((c) => c.name === 'a.txt')!;
    assert.deepEqual(a.salidas.find((x) => x.id === 'cambiar')?.edita, { valor: 'Hola Bar Pepe, debes 120 €.' }, 'the text to change, filled in');
    assert.equal(calls.filter((c) => c.step === 'hoja').length, 0, 'two cards wait with steps after the click: the steps at the end wait for the last one');

    // A changed text only where the output lets the person change it.
    await assert.rejects(() => cards.answer(a.id, { salida: 'enviar', texto: 'otro' }), (e: unknown) => e instanceof FlowStoreError && e.code === 'bad-output');
    await cards.answer(a.id, { salida: 'cambiar', texto: 'Texto cambiado por la persona.', comment: 'mejor así' });
    assert.deepEqual(decided, [ROUTINE], 'the routine is told to go on');
    const second = await on.runner.continueDecided(routineAt(w.root), w.version.fingerprint);
    assert.ok(second);
    assert.deepEqual([second.counts.done, second.counts.waiting, second.counts.seen], [1, 0, 0], 'only the decided case, nothing new taken');
    const guardar = calls.filter((c) => c.step === 'guardar').at(-1)!.entrada;
    assert.deepEqual(guardar.pasos.revisar, { salida: 'cambiar', texto: 'Texto cambiado por la persona.', comentario: 'mejor así' });
    assert.equal(guardar.pasos.leer.cliente, 'Bar Pepe', 'with what its steps left before the click');
    assert.equal(calls.filter((c) => c.step === 'leer').length, 3, 'the steps before the click do not run again');
    const view = await cards.get(a.id);
    assert.equal(view.decision?.texto, 'Texto cambiado por la persona.');
    // Once the step after it ran, the decision is not changed under it.
    await assert.rejects(() => cards.change(a.id, { salida: 'no', replaces: view.decision!.id }), (e: unknown) => e instanceof FlowStoreError && e.code === 'changed-elsewhere');

    assert.equal(calls.filter((x) => x.step === 'hoja').length, 0, 'one card still waits');
    const c = (await cards.waiting({ routine: ROUTINE })).cards[0]!;
    await cards.answer(c.id, { salida: 'no' });
    const third = await on.runner.continueDecided(routineAt(w.root), w.version.fingerprint);
    assert.deepEqual([third!.counts.done, third!.counts.failed], [1, 0]);
    assert.equal(calls.filter((x) => x.step === 'guardar').length, 2, '«No enviarlo» skips the step after it (b and a ran it)');

    const register = await on.records!.all(on.records!.ctx({ kind: 'person', id: 'ana' }), 'flow.cases', { where: [{ field: 'routine', op: 'eq', value: ROUTINE }], order: [{ field: 'name' }] });
    assert.deepEqual(register.map((r) => [r.data.name, r.data.status, JSON.parse(String(r.data.result)).dejado]), [
      ['a.txt', 'done', 'Texto cambiado por la persona.'], ['b.txt', 'done', 'Hola Sol, debes 30 €.'], ['c.txt', 'done', null],
    ]);
    assert.deepEqual(register.map((r) => JSON.parse(String(r.data.decision ?? 'null'))?.salida ?? null), ['cambiar', null, 'no'], 'the decision is kept with the case');
    // The last card decided: the steps at the end ran once, with the run's three cases and what the person decided.
    const hojas = calls.filter((x) => x.step === 'hoja');
    assert.equal(hojas.length, 1);
    assert.deepEqual(hojas[0]!.entrada.casos.map((x: { nombre: string; decision: { salida: string } | null }) => [x.nombre, x.decision?.salida ?? null]), [['a.txt', 'cambiar'], ['b.txt', null], ['c.txt', 'no']]);
    assert.deepEqual(hojas[0]!.entrada.pasos.resumen, { texto: '3 avisos en la vuelta.' });
    const fourth = await on.runner.start(routineAt(w.root), { version: w.version.fingerprint, trigger: 'test', id: 'run-after-4' });
    assert.deepEqual([fourth.counts.done, fourth.counts.waiting, fourth.counts.seen], [0, 0, 3], 'nothing taken again');
    assert.equal(calls.filter((x) => x.step === 'hoja').at(-1)!.entrada.casos.length, 0, 'those cases were in the sheet already');
  });

  test(`a card left undecided: the next run makes the sheet with the cases of both runs, and the late decision goes to the run after (${s.kind})`, { skip: s.skip }, async (t) => {
    const w = await world(t, s.kind);
    const calls: { step: string; entrada: any }[] = [];
    const on = flowsOn(w.store, { python: fakePython(scripts, calls), ai });
    await on.records!.saveVersion(w.version, { kind: 'project', id: 'p-oficina' });
    const cards = new FlowCards({ records: on.records });
    await on.runner.start(routineAt(w.root), { version: w.version.fingerprint, trigger: 'test', id: 'run-left-1' });
    const waiting = (await cards.waiting({ routine: ROUTINE })).cards;
    await cards.answer(waiting.find((x) => x.name === 'a.txt')!.id, { salida: 'enviar' });
    await on.runner.continueDecided(routineAt(w.root), w.version.fingerprint);
    assert.equal(calls.filter((x) => x.step === 'hoja').length, 0);
    await writeFiles(w.root, { 'avisos/d.txt': 'Luna;10;no' });
    await on.runner.start(routineAt(w.root), { version: w.version.fingerprint, trigger: 'test', id: 'run-left-2' });
    const rows = (x: { entrada: any }) => x.entrada.casos.map((r: { nombre: string; estado: string }) => [r.nombre, r.estado]);
    assert.deepEqual(rows(calls.filter((x) => x.step === 'hoja').at(-1)!), [['a.txt', 'terminado'], ['b.txt', 'terminado'], ['c.txt', 'esperando'], ['d.txt', 'terminado']]);
    await cards.answer(waiting.find((x) => x.name === 'c.txt')!.id, { salida: 'no' });
    await on.runner.continueDecided(routineAt(w.root), w.version.fingerprint);
    assert.equal(calls.filter((x) => x.step === 'hoja').length, 1, 'that run made its sheet: the late decision waits for the next one');
    await on.runner.start(routineAt(w.root), { version: w.version.fingerprint, trigger: 'test', id: 'run-left-3' });
    assert.deepEqual(rows(calls.filter((x) => x.step === 'hoja').at(-1)!), [['c.txt', 'terminado']]);
  });

  test(`a run cut while a decided case goes on is taken up at start: the step after the click ends once, the ones before never run again (${s.kind})`, { skip: s.skip }, async (t) => {
    const w = await world(t, s.kind);
    const calls: { step: string; entrada: any }[] = [];
    const on = flowsOn(w.store, { python: fakePython(scripts, calls), ai });
    await on.records!.saveVersion(w.version, { kind: 'project', id: 'p-oficina' });
    await on.runner.start(routineAt(w.root), { version: w.version.fingerprint, trigger: 'test', id: 'run-cut-1' });
    const cards = new FlowCards({ records: on.records });
    const a = (await cards.waiting({ routine: ROUTINE })).cards.find((c) => c.name === 'a.txt')!;
    await cards.answer(a.id, { salida: 'enviar' });

    // Battuta starts closing while the step after the click runs.
    const closing = new AbortController();
    const base = fakePython(scripts, calls);
    const python: PythonRunner = async (req) => {
      if (req.step.id === 'guardar' && !closing.signal.aborted) { closing.abort(); return { ok: false, error: 'cancelled: the step was stopped' }; }
      return base(req);
    };
    const runnerWith = (p: PythonRunner, signal?: AbortSignal) => new FlowRunner({
      records: on.records, python: p, ai, forbidden: [], recentMs: 0, ...(signal ? { closing: signal } : {}),
      flowOf: async (v, r) => storedFlow(v, r.projectRoot, join(r.projectRoot, '.battuta-project', 'flujos', v.name)),
    });
    const cut = await runnerWith(python, closing.signal).continueDecided(routineAt(w.root), w.version.fingerprint);
    assert.equal(cut!.status, 'interrupted');
    const before = calls.length;

    // Started again: the open run goes on where it was.
    const resumed = await runnerWith(base).resume(() => routineAt(w.root));
    assert.equal(resumed.length, 1);
    assert.equal(resumed[0]!.status, 'done', resumed[0]!.error ?? '');
    const after = calls.slice(before);
    assert.deepEqual(after.map((c) => c.step), ['guardar'], 'only the step after the click, once');
    assert.equal(after.find((c) => c.step === 'guardar')!.entrada.pasos.revisar.salida, 'enviar');
    const row = (await on.records!.all(on.records!.ctx({ kind: 'person', id: 'ana' }), 'flow.cases', { where: [{ field: 'name', op: 'eq', value: 'a.txt' }], order: [{ field: 'id' }] }))[0]!;
    assert.deepEqual([row.data.status, JSON.parse(String(row.data.result)).dejado], ['done', 'Hola Bar Pepe, debes 120 €.']);
  });
}

test('the format of the second piece: an output that changes a text names an earlier field; casos only at the end of the run', async () => {
  const { parseDefinition } = await import('../src/core/flows/index.ts');
  const filesMap = new Map(Object.entries({ ...files, 'flujo.json': '' }));
  const ok = parseDefinition(JSON.stringify(avisos), filesMap);
  assert.ok(ok.ok, ok.ok ? '' : JSON.stringify(ok.errors));
  const rulesOf = (def: unknown) => { const r = parseDefinition(JSON.stringify(def), filesMap); return r.ok ? [] : r.errors.map((e) => `${e.rule} ${e.at}`); };
  const clone = () => JSON.parse(JSON.stringify(avisos)) as typeof avisos & { pasos: any[] };
  const badEdit = clone(); badEdit.pasos[2].salidas[1].edita = 'guardar.dejado';
  assert.ok(rulesOf(badEdit).includes('reference pasos.2.salidas.1.edita'), 'a field of a later step');
  const casosInCase = clone(); casosInCase.pasos[1].datos = ['casos'];
  assert.ok(rulesOf(casosInCase).includes('reference pasos.1.datos.0'));
  const docAtEnd = clone(); docAtEnd.pasos[4].documento = true;
  assert.ok(rulesOf(docAtEnd).includes('ai-given pasos.4'));
  const siOnAi = clone(); siOnAi.pasos[3].si = 'texto.texto == x';
  assert.ok(rulesOf(siOnAi).includes('si-not-python pasos.3.si'), 'what the AI answered still never decides a step');
});
