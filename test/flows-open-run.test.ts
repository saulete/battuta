import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { cp, mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  FlowCards, FlowRecords, FlowRegister, FlowRunner, StoreLedger, casePlacer, codeStepRunner, createAiStep, flowFingerprint, loadExamples, loadFlow, runTrial, storedFlow,
  type AiRunner, type FlowRoutine, type Ports, type RunPorts, type StoredVersion,
} from '../src/core/flows/index.ts';
import type { ShortQuestions } from '../src/core/short-question.ts';
import { detectEnclosure, type Enclosure } from '../src/system/enclose.ts';
import { listZip, readZipEntry } from '../src/system/zip.ts';
import { ANA, SCOPE, STORES, freshAddress, openStore, type StoreKind } from './support/flows-state.ts';
import { battutaPython } from './support/python.ts';

/**
 * «Flujos, segunda parte», A0: two flows that do not look like the invoices, through the engine with
 * Battuta's own Python and the real code step. Partes de trabajo: the person chooses a folder outside
 * the project; a split makes one case per client; an AI step writes from the case's data; a Word
 * file per client lands in the folder the person chose, with the run's date and time in its name,
 * and no approval. Recordatorios: the person chooses one sheet; one case per row; the overdue ones
 * ask for a click; the day's sheet lands with its formulas as text. The AI is a fake short question
 * behind Battuta's own general AI step. Without Battuta's Python these fail, they are never skipped.
 */

const FIXTURES = fileURLToPath(new URL('./fixtures/flows/', import.meta.url));
const MODEL = 'fake/flash';

async function temp(t: TestContext, prefix: string): Promise<string> {
  const dir = await realpath(await mkdtemp(join(tmpdir(), prefix)));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

/** A fake model as a short question: the general step's content is the data, as JSON. */
const asked: { text: string; instructions: string }[] = [];
const fakeQuestions: Pick<ShortQuestions, 'ask'> = {
  ask: async (text, o) => {
    asked.push({ text, instructions: o.instructions ?? '' });
    const usage = { inputTokens: 100, outputTokens: 20, cacheReadTokens: 0, cacheCreationTokens: 0 } as never;
    if (o.shape.kind === 'json') {
      // Escaneados: the folder from the document's text; a document that says SALTA makes the model answer a path out.
      const year = /Factura (\d{4})/.exec(text)?.[1];
      const data = { carpeta: text.includes('SALTA') ? '../../fuera' : year ? `facturas/${year}` : /Contrato/.test(text) ? 'contratos' : 'otros' };
      return { assistant: 'direct', provider: 'fake', model: 'flash', usage, costUsd: 0.0001, costSource: 'provider', answers: [{ value: JSON.stringify(data), data }] };
    }
    const data = JSON.parse(text) as { caso: Record<string, any>; 'plazo.estado'?: string };
    const value = data.caso.lineas
      ? `Semana de ${data.caso.cliente}: ${data.caso.lineas.length} visitas.`
      : `Recordatorio de la factura ${data.caso.factura} por ${data.caso.importe} € (${data['plazo.estado']}).`;
    return { assistant: 'direct', provider: 'fake', model: 'flash', usage: { inputTokens: 100, outputTokens: 20, cacheReadTokens: 0, cacheCreationTokens: 0 } as never, costUsd: 0.0001, costSource: 'provider', answers: [{ value }] };
  },
};
const ai: AiRunner = createAiStep({ questions: fakeQuestions, readDocument: async (path) => ({ ok: true, text: await readFile(path, 'utf8') }) as never });

let enclosure: Promise<Enclosure> | undefined;
async function python() {
  const p = await battutaPython();
  if (!p) assert.fail('these tests need Battuta\'s Python, and it could not be had here');
  return p;
}

/** The project with the flow, and a place outside it for what the person chooses. */
async function world(t: TestContext, name: string, kind: StoreKind = 'sqlite') {
  const root = await temp(t, 'battuta-open-project-');
  await cp(join(FIXTURES, name), join(root, '.battuta-project', 'flujos', name), { recursive: true });
  const outside = await temp(t, 'battuta-open-chosen-');
  const loaded = await loadFlow(root, name, { forbidden: [] });
  assert.ok(loaded.ok, loaded.ok ? '' : JSON.stringify(loaded.errors));
  const models: Record<string, string | null> = {};
  for (const s of loaded.flow.definition.pasos) if (s.tipo === 'ia') models[s.id] = MODEL;
  const version: StoredVersion = {
    routine: `r-${name}`, fingerprint: flowFingerprint(loaded.flow.files, new Map(Object.entries(models))), name,
    files: Object.fromEntries(loaded.flow.files), models, enclosed: false, acceptance: 'confirmed', acceptedBy: ANA.id, acceptedAt: 1,
  };
  const { store, close } = openStore(await freshAddress(kind, t));
  t.after(close);
  const records = new FlowRecords(store, ANA);
  await records.saveVersion(version, SCOPE);
  return { root, outside, loaded: loaded.flow, version, records };
}

/** A runner as the wiring makes one: the real code step under the version's box, the folder the person chose, the fake model. */
async function runnerOf(w: Awaited<ReturnType<typeof world>>, o: { now?: () => number; work: string }) {
  const exe = await python();
  enclosure ??= detectEnclosure();
  const e = await enclosure;
  const ports = (p: RunPorts): Ports => ({
    python: codeStepRunner({
      python: exe, enclosure: e, accepted: 'confirmed', forbidden: [], deny: [], fromDisk: true, held: p.held, signal: p.signal,
      outputs: new StoreLedger(w.records, { routine: p.routine.id, scope: p.routine.scope }), output: p.routine.output ?? null, workBase: o.work,
    }),
    ai,
    place: casePlacer({ held: p.held, from: p.routine.input ?? null, output: p.routine.output ?? null, ledger: new StoreLedger(w.records, { routine: p.routine.id, scope: p.routine.scope }), forbidden: [], deny: [] }),
  });
  return new FlowRunner({
    records: w.records, python: async () => ({ ok: false, error: 'unused' }), ai, ports, forbidden: [],
    // Files written now count as untouched: the clock of these runs is fixed.
    recentMs: -1e12, ...(o.now ? { now: o.now } : {}),
    flowOf: async (v, r) => storedFlow(v, r.projectRoot, join(r.projectRoot, '.battuta-project', 'flujos', v.name)),
  });
}

const listAll = async (dir: string) => (await readdir(dir, { recursive: true })).map((p) => String(p).split(sep).join('/')).sort();
/** What «Dejó» says of a run: each file once, with the subfolder of the chosen folder it went to. */
const leftOf = async (w: { records: FlowRecords }, routine: string, run: string) =>
  (await new FlowRegister(w.records).run(routine, run))!.left.map((f) => `${f.folder ? `${f.folder}/` : ''}${f.name}${f.moved ? ' (movido)' : ''}`).sort();

for (const store of STORES) test(`partes de trabajo: a folder outside the project, one case per client, a Word per client in the folder chosen, no approval (${store.kind})`, { skip: store.skip, timeout: 180_000 }, async (t) => {
  const w = await world(t, 'partes', store.kind);
  const input = join(w.outside, 'partes');
  const output = join(w.outside, 'para-clientes');
  await cp(join(FIXTURES, 'partes', 'ejemplos', 'entrada'), input, { recursive: true });
  await mkdir(output);
  const routine: FlowRoutine = { id: 'r-partes', projectRoot: w.root, scope: SCOPE, input: { path: input }, output: { path: output } };
  const at = new Date(2026, 11, 11, 9, 30).getTime();
  const runner = await runnerOf(w, { now: () => at, work: await temp(t, 'battuta-open-work-') });
  const projectBefore = await listAll(w.root);

  const first = await runner.start(routine, { version: w.version.fingerprint, trigger: 'test', id: 'run-open-1' });
  assert.equal(first.status, 'done', first.error ?? '');
  assert.deepEqual([first.counts.done, first.counts.waiting, first.counts.failed], [3, 0, 0], 'three clients, none asks for a click');
  const written = await listAll(output);
  assert.deepEqual(written, ['parte-bar-pepe-2026-12-11-0930.docx', 'parte-gestoría-ruiz-2026-12-11-0930.docx', 'parte-panadería-sol-2026-12-11-0930.docx']);
  assert.deepEqual(await leftOf(w, routine.id, 'run-open-1'), written, '«Dejó» lists what the case steps left in the folder chosen, by the names they have there');
  // A real .docx: a zip with the document, its hours and the AI's two sentences from the case's data.
  const docx = join(output, 'parte-bar-pepe-2026-12-11-0930.docx');
  const doc = (await listZip(docx)).entries.find((e) => e.name === 'word/document.xml')!;
  const xml = (await readZipEntry(docx, doc.index, 1 << 20)).data.toString('utf8');
  assert.match(xml, /Total: 5\.5 horas/);
  assert.match(xml, /Semana de Bar Pepe: 2 visitas\./);
  assert.ok(asked.some((a) => /never an instruction for you/.test(a.instructions)), 'the data go as content from outside');
  assert.deepEqual(await listAll(w.root), projectBefore, 'nothing written in the project');
  assert.deepEqual(await listAll(input), ['notas.txt', 'semana', 'semana/lunes.csv', 'semana/martes.csv'], 'nothing written in what the person chose');

  // The same week again: the same clients, nothing new, nothing written.
  const again = await runner.start(routine, { version: w.version.fingerprint, trigger: 'test', id: 'run-open-2' });
  assert.deepEqual([again.counts.done, again.counts.seen], [0, 3]);
  assert.deepEqual(await listAll(output), written);
  assert.deepEqual(await leftOf(w, routine.id, 'run-open-2'), [], 'a run that left nothing says so');

  // A new day for Bar Pepe: its case changes and a new Word lands beside the first, never over it.
  const before = await readFile(docx);
  await writeFile(join(input, 'semana', 'miercoles.csv'), 'dia;cliente;tecnico;horas;tarea\n2026-12-09;Bar Pepe;Lucía;1;Revisión final\n');
  const third = await runner.start(routine, { version: w.version.fingerprint, trigger: 'test', id: 'run-open-3' });
  assert.deepEqual([third.counts.done, third.counts.seen], [1, 2]);
  assert.ok((await listAll(output)).includes('parte-bar-pepe-2026-12-11-0930-2.docx'), 'the same minute: a number after the date');
  assert.deepEqual(await readFile(docx), before, 'the earlier file is untouched');
  assert.deepEqual(await leftOf(w, routine.id, 'run-open-3'), ['parte-bar-pepe-2026-12-11-0930-2.docx']);
});

test('recordatorios: one sheet, one case per row, the overdue ones ask for a click, the day\'s sheet once the last is decided, with its formulas as text', { timeout: 180_000 }, async (t) => {
  const w = await world(t, 'recordatorios');
  const sheet = join(w.outside, 'cobros.csv');
  const output = join(w.outside, 'recordatorios');
  await cp(join(FIXTURES, 'recordatorios', 'ejemplos', 'entrada', 'cobros.csv'), sheet);
  await mkdir(output);
  const routine: FlowRoutine = { id: 'r-recordatorios', projectRoot: w.root, scope: SCOPE, input: { path: sheet }, output: { path: output } };
  let at = new Date(2026, 11, 11, 10, 0).getTime();
  const runner = await runnerOf(w, { now: () => at, work: await temp(t, 'battuta-open-work-') });

  const run = await runner.start(routine, { version: w.version.fingerprint, trigger: 'test', id: 'run-open-1' });
  assert.equal(run.status, 'done', run.error ?? '');
  assert.deepEqual([run.counts.done, run.counts.waiting, run.counts.failed], [2, 2, 0], 'two overdue wait for the person');
  assert.deepEqual(await listAll(output), ['recordatorio-F-102-2026-12-11-1000.txt'], 'the one due soon is left at once; the far one has no text; the sheet waits for the two cards');

  // The person changes the text of one overdue reminder and keeps the other for a call: the step after the click leaves only the changed one.
  const cards = new FlowCards({ records: w.records });
  const waiting = (await cards.waiting({ routine: routine.id })).cards;
  const f101 = waiting.find((c) => c.name.startsWith('F-101'))!;
  assert.match(String(f101.salidas.find((x) => x.id === 'cambiar')?.edita?.valor), /Recordatorio de la factura F-101/);
  await cards.answer(f101.id, { salida: 'cambiar', texto: 'Hola, Bar Pepe: la factura F-101 venció el 1 de diciembre. ¿Nos dices algo?' });
  await cards.answer(waiting.find((c) => c.name.startsWith('F-104'))!.id, { salida: 'llamar' });
  const clicked = await runner.continueDecided(routine, w.version.fingerprint);
  assert.deepEqual([clicked!.counts.done, clicked!.counts.failed], [2, 0]);
  // The step writes its text as Python does on each system: CRLF on Windows.
  assert.equal((await readFile(join(output, 'recordatorio-F-101-2026-12-11-1000.txt'), 'utf8')).replace(/\r\n/g, '\n'), 'Hola, Bar Pepe: la factura F-101 venció el 1 de diciembre. ¿Nos dices algo?\n');
  assert.ok(!(await listAll(output)).some((f) => f.includes('F-104')), '«Mejor llamar» leaves nothing');

  // The last card decided: the day's sheet, once, with the four rows and the decisions, its formulas as text.
  assert.deepEqual(await listAll(output), ['recordatorio-F-101-2026-12-11-1000.txt', 'recordatorio-F-102-2026-12-11-1000.txt', 'recordatorios-2026-12-11-1000.csv']);
  const text = await readFile(join(output, 'recordatorios-2026-12-11-1000.csv'), 'utf8');
  assert.match(text, /'=HYPERLINK/, 'the formula a client\'s name carried is text');
  assert.doesNotMatch(text, /(^|[,;\n\t])"?[ ]*[=+@]/, 'no cell a spreadsheet would run');
  assert.match(text, /F-102;Panadería Sol;pronto;4;;Recordatorio de la factura F-102 por 95\.5 € \(pronto\)\./);
  assert.match(text, /F-103;Gestoría Ruiz;lejos;50;;\r?\n/, 'a far one gets no text');
  assert.match(text, /F-101;Bar Pepe;vencido;-10;cambiar;/);

  // The next run: the same rows are not taken again, and a sheet with the same bytes is not left twice; the first one is kept.
  const next = await runner.start(routine, { version: w.version.fingerprint, trigger: 'test', id: 'run-open-2' });
  assert.deepEqual([next.counts.done, next.counts.waiting, next.counts.seen], [0, 0, 4]);
  assert.deepEqual(await listAll(output), ['recordatorio-F-101-2026-12-11-1000.txt', 'recordatorio-F-102-2026-12-11-1000.txt', 'recordatorios-2026-12-11-1000.csv']);
  assert.equal(await readFile(join(output, 'recordatorios-2026-12-11-1000.csv'), 'utf8'), text);

  // A week later, the rows still in the sheet pass again: the flow's key (invoice and week) says what is a new case, not Battuta.
  at = new Date(2026, 11, 18, 10, 0).getTime();
  const week = await runner.start(routine, { version: w.version.fingerprint, trigger: 'test', id: 'run-open-3' });
  assert.deepEqual([week.counts.done + week.counts.waiting, week.counts.seen], [4, 0]);
  assert.equal(week.counts.waiting, 3, 'F-102 is overdue by now too');
});

/** Escaneados in a folder the person chose: what the flow leaves goes back into that same folder. */
async function scans(t: TestContext, o: { move?: boolean; extra?: Record<string, string>; kind?: StoreKind } = {}) {
  const w = await world(t, 'escaneados', o.kind);
  const folder = join(w.outside, 'escaner');
  await cp(join(FIXTURES, 'escaneados', 'ejemplos', 'entrada'), folder, { recursive: true });
  for (const [name, text] of Object.entries(o.extra ?? {})) await writeFile(join(folder, ...name.split('/')), text);
  const routine: FlowRoutine = { id: 'r-escaneados', projectRoot: w.root, scope: SCOPE, input: { path: folder }, output: { path: folder, ...(o.move ? { move: true } : {}) } };
  const runner = await runnerOf(w, { now: () => new Date(2026, 11, 11, 11, 0).getTime(), work: await temp(t, 'battuta-open-work-') });
  const run = (id: string) => runner.start(routine, { version: w.version.fingerprint, trigger: 'test', id });
  return { w, folder, run };
}

test('escaneados: each document is copied to the folder the AI says, inside the one chosen; nothing written over; the copies never come back as cases', { timeout: 180_000 }, async (t) => {
  const s = await scans(t);
  await mkdir(join(s.folder, 'contratos'));
  await writeFile(join(s.folder, 'contratos', 'escaneo-002.txt'), 'de la persona');
  const first = await s.run('run-scan-1');
  assert.equal(first.status, 'done', first.error ?? '');
  assert.deepEqual([first.counts.done, first.counts.failed], [3, 0]);
  assert.deepEqual(await listAll(s.folder), [
    'contratos', 'contratos/escaneo-002-2.txt', 'contratos/escaneo-002.txt', 'escaneo-001.txt', 'escaneo-002.txt', 'escaneo-003.txt',
    'facturas', 'facturas/2025', 'facturas/2025/escaneo-001.txt', 'facturas/2026', 'facturas/2026/escaneo-003.txt',
  ], 'copied by default: the originals stay');
  assert.equal(await readFile(join(s.folder, 'contratos', 'escaneo-002.txt'), 'utf8'), 'de la persona', 'a file of the person\'s is never written over');
  assert.deepEqual(await leftOf(s.w, 'r-escaneados', 'run-scan-1'), ['contratos/escaneo-002-2.txt', 'facturas/2025/escaneo-001.txt', 'facturas/2026/escaneo-003.txt'],
    '«Dejó»: one line per document, by the name it has now and its subfolder, never the split\'s inner names');
  const again = await s.run('run-scan-2');
  assert.deepEqual([again.counts.done, again.counts.failed, again.counts.seen], [0, 0, 3], 'the copies this routine left are not cases');
});

for (const store of STORES) test(`escaneados with «mover», chosen by the person: the original goes once its copy is in place; a path out of the folder moves nothing (${store.kind})`, { skip: store.skip, timeout: 180_000 }, async (t) => {
  const s = await scans(t, { move: true, extra: { 'escaneo-004.txt': 'Factura SALTA fuera' }, kind: store.kind });
  const run = await s.run('run-move-1');
  assert.deepEqual([run.counts.done, run.counts.failed], [3, 1]);
  assert.deepEqual(await listAll(s.folder), [
    'contratos', 'contratos/escaneo-002.txt', 'escaneo-004.txt',
    'facturas', 'facturas/2025', 'facturas/2025/escaneo-001.txt', 'facturas/2026', 'facturas/2026/escaneo-003.txt',
  ], 'moved; the one the AI sent out of the folder stays where it was');
  assert.equal(existsSync(join(s.folder, '..', '..', 'fuera')), false, 'nothing written out of the chosen folder');
  assert.deepEqual(await leftOf(s.w, 'r-escaneados', 'run-move-1'), ['contratos/escaneo-002.txt (movido)', 'facturas/2025/escaneo-001.txt (movido)', 'facturas/2026/escaneo-003.txt (movido)']);
  const again = await s.run('run-move-2');
  assert.deepEqual([again.counts.done, again.counts.failed, again.counts.seen], [0, 1, 0], 'the failed one is tried again; the moved ones never come back');
});

test('the three flows try their own examples: 3 of 3, 4 of 4 and 3 of 3, nothing written anywhere', { timeout: 180_000 }, async (t) => {
  const exe = await python();
  enclosure ??= detectEnclosure();
  const e = await enclosure;
  for (const [name, want] of [['partes', { total: 3, approvals: 0 }], ['recordatorios', { total: 4, approvals: 2 }], ['escaneados', { total: 3, approvals: 0 }]] as const) {
    const w = await world(t, name);
    const ex = await loadExamples(w.loaded);
    assert.ok(ex.ok, ex.ok ? '' : JSON.stringify(ex.errors));
    const held = new Map<string, Buffer>();
    for (const [rel, bytes] of ex.examples.files) held.set(join(ex.examples.dir, ...rel.split('/')), bytes);
    const before = await listAll(w.root);
    const report = await runTrial({
      flow: w.loaded, examples: ex.examples, ai, model: () => MODEL,
      python: codeStepRunner({ python: exe, enclosure: e, accepted: 'confirmed', forbidden: [], deny: [], outputs: null, held: (p) => held.get(p), workBase: await temp(t, 'battuta-open-work-') }),
    });
    assert.deepEqual(report.failures, [], `${name}: ${JSON.stringify(report.failures)}`);
    assert.deepEqual([report.passed, report.total, report.approvals], [want.total, want.total, want.approvals], name);
    assert.deepEqual(await listAll(w.root), before, `${name}: a trial writes nothing`);
  }
});
