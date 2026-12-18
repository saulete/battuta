import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readdir, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  FlowCards, FlowRecords, FlowRegister, FlowRunner, MemoryKept, StoreLedger, casePlacer, codeStepRunner, flowFingerprint, loadFlow, storedFlow,
  type AiRunner, type FlowRoutine, type Ports, type RunPorts, type StoredVersion,
} from '../src/core/flows/index.ts';
import { detectEnclosure, type Enclosure } from '../src/system/enclose.ts';
import { ANA, SCOPE, STORES, freshAddress, openStore, type StoreKind } from './support/flows-state.ts';
import { writeFiles, writeFlow, type Files } from './support/flows.ts';
import { battutaPython } from './support/python.ts';

/**
 * «Dejó» of a run whose file is written after the click, and a run that left nothing for the person
 * with the reason its code step gave. The code steps are real (Battuta's Python): the file must be
 * one a disk holds, not one a fake says it wrote.
 */

async function temp(t: TestContext, prefix: string): Promise<string> {
  const dir = await realpath(await mkdtemp(join(tempBase(), prefix)));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

/** Where a test folder goes: the system's, or `/tmp` when that one sits under a hidden folder (the chosen output cannot be). */
function tempBase(): string {
  const dir = tmpdir();
  const hidden = dir.split(/[\\/]/).some((part) => part.startsWith('.'));
  return hidden && process.platform !== 'win32' ? '/tmp' : dir;
}

const FLOW = {
  version: 1,
  casos: { carpeta: 'avisos', patron: '*.txt', nombre: { uno: 'aviso', varios: 'avisos' } },
  salida: { explica: 'Deja el registro de la vuelta.' },
  pasos: [
    { id: 'decidir', tipo: 'python', script: 'decidir.py', explica: 'Decide si es una gestoría de Valencia.' },
    { id: 'anotar', tipo: 'python', script: 'anotar.py', escritura: 'mismo', explica: 'Apunta el aviso antes de decidir.' },
    {
      id: 'revisar', tipo: 'visto_bueno', si: 'decidir.estado == nueva', explica: 'Te la enseña antes de darla de alta.',
      campos: [{ nombre: 'Gestoría', campo: 'decidir.nombre' }],
      salidas: [{ id: 'si', texto: 'Darla de alta' }, { id: 'no', texto: 'No' }],
    },
    { id: 'dejar', tipo: 'python', script: 'dejar.py', si: 'revisar.salida == si', escritura: 'mismo', explica: 'Apunta el alta en el registro.' },
  ],
  resultado: { estado: 'decidir.estado', motivo: 'decidir.motivo' },
};
const FILES = {
  'decidir.py': [
    'import json, pathlib',
    'with open("entrada.json", encoding="utf-8") as f:',
    '    entrada = json.load(f)',
    'nombre = entrada["caso"]["nombre"].removesuffix(".txt")',
    'nueva = "nueva" in nombre',
    'salida = {"estado": "nueva" if nueva else "no_encontrada", "nombre": nombre}',
    'if not nueva and "motivo" in nombre:',
    '    salida["motivo"] = "Ninguna de las candidatas era una gestoría de Valencia."',
    'pathlib.Path("salida.json").write_text(json.dumps(salida, ensure_ascii=False), encoding="utf-8")',
  ].join('\n'),
  'anotar.py': [
    'import json, pathlib',
    'with open("entrada.json", encoding="utf-8") as f:',
    '    entrada = json.load(f)',
    'nombre = entrada["caso"]["nombre"].removesuffix(".txt")',
    'pathlib.Path("salida").mkdir(exist_ok=True)',
    'pathlib.Path("salida/anotado.txt").write_text(f"{nombre}\\n", encoding="utf-8")',
    'pathlib.Path("salida.json").write_text(json.dumps({"anotado": nombre}), encoding="utf-8")',
  ].join('\n'),
  'dejar.py': [
    'import json, pathlib',
    'with open("entrada.json", encoding="utf-8") as f:',
    '    entrada = json.load(f)',
    'nombre = entrada["caso"]["nombre"].removesuffix(".txt")',
    'pathlib.Path("salida").mkdir(exist_ok=True)',
    'pathlib.Path("salida/registro.txt").write_text(f"{nombre}\\n", encoding="utf-8")',
    'pathlib.Path("salida.json").write_text(json.dumps({"dejado": "registro.txt"}), encoding="utf-8")',
  ].join('\n'),
};

/** A flow whose deciding step finds nothing: no card, no file, and the run has to say why. */
const NOTHING_FLOW = {
  version: 1,
  casos: { carpeta: 'avisos', patron: '*.txt', nombre: { uno: 'gestoría', varios: 'gestorías' } },
  pasos: [
    { id: 'decidir', tipo: 'python', script: 'decidir.py', explica: 'Decide si es una gestoría de Valencia.' },
    {
      id: 'revisar', tipo: 'visto_bueno', si: 'decidir.estado == nueva', explica: 'Te la enseña antes de darla de alta.',
      campos: [{ nombre: 'Gestoría', campo: 'decidir.nombre' }],
      salidas: [{ id: 'si', texto: 'Darla de alta' }, { id: 'no', texto: 'No' }],
    },
  ],
  resultado: { estado: 'decidir.estado', motivo: 'decidir.motivo' },
};

/** The same flow, but the register it leaves goes in a subfolder of the chosen one. */
const INFORMES_FLOW = {
  ...FLOW,
  pasos: FLOW.pasos.map((p) => (p.id === 'dejar' ? { ...p, script: 'dejar-informes.py' } : p)),
};
const INFORMES_FILES: Files = {
  ...FILES,
  'dejar-informes.py': [
    'import json, pathlib',
    'with open("entrada.json", encoding="utf-8") as f:',
    '    entrada = json.load(f)',
    'nombre = entrada["caso"]["nombre"].removesuffix(".txt")',
    'pathlib.Path("salida/informes").mkdir(parents=True, exist_ok=True)',
    'pathlib.Path("salida/informes/registro.txt").write_text(f"{nombre}\\n", encoding="utf-8")',
    'pathlib.Path("salida.json").write_text(json.dumps({"dejado": "informes/registro.txt"}), encoding="utf-8")',
  ].join('\n'),
};

let enclosure: Promise<Enclosure> | undefined;
async function python() {
  const p = await battutaPython();
  if (!p) assert.fail('these tests need Battuta\'s Python, and it could not be had here');
  return p;
}

async function world(t: TestContext, kind: StoreKind, definition: unknown = FLOW, files: Files = FILES) {
  const root = await temp(t, 'battuta-dejo-project-');
  await writeFlow(root, 'gestorias', definition, files);
  const output = await temp(t, 'battuta-dejo-out-');
  const loaded = await loadFlow(root, 'gestorias', { forbidden: [] });
  assert.ok(loaded.ok, loaded.ok ? '' : JSON.stringify(loaded.errors));
  const version: StoredVersion = {
    routine: 'r-gestorias', fingerprint: flowFingerprint(loaded.flow.files, new Map()), name: 'gestorias',
    files: Object.fromEntries(loaded.flow.files), models: {}, enclosed: false, acceptance: 'confirmed', acceptedBy: ANA.id, acceptedAt: 1,
  };
  const { store, close } = openStore(await freshAddress(kind, t));
  t.after(close);
  const records = new FlowRecords(store, ANA);
  await records.saveVersion(version, SCOPE);
  const exe = await python();
  enclosure ??= detectEnclosure();
  const e = await enclosure;
  const ai: AiRunner = async () => ({ ok: false, error: 'unused' });
  const workbook = await temp(t, 'battuta-dejo-work-');
  const kept = new MemoryKept();
  const ports = (p: RunPorts): Ports => ({
    python: codeStepRunner({
      python: exe, enclosure: e, accepted: 'confirmed', forbidden: [], deny: [], fromDisk: true, held: p.held, signal: p.signal,
      outputs: new StoreLedger(records, { routine: p.routine.id, scope: p.routine.scope }), output: p.routine.output ?? null, workBase: workbook, kept,
    }),
    ai,
    place: casePlacer({ held: p.held, from: p.routine.input ?? null, output: p.routine.output ?? null, ledger: new StoreLedger(records, { routine: p.routine.id, scope: p.routine.scope }), forbidden: [], deny: [] }),
  });
  const runner = new FlowRunner({
    records, python: async () => ({ ok: false, error: 'unused' }), ai, ports, forbidden: [], recentMs: -1e12,
    flowOf: async (v, r) => storedFlow(v, r.projectRoot, join(r.projectRoot, '.battuta-project', 'flujos', v.name)),
  });
  const routine: FlowRoutine = { id: 'r-gestorias', projectRoot: root, scope: SCOPE, output: { path: output } };
  return { root, output, records, runner, routine, version, cards: new FlowCards({ records }) };
}

const leftOf = async (w: Awaited<ReturnType<typeof world>>, run: string) =>
  (await new FlowRegister(w.records).run(w.routine.id, run))!.left.map((f) => `${f.folder ? `${f.folder}/` : ''}${f.name}`).sort();

for (const s of STORES) {
  test(`a file written after the click carries its run and «Dejó» of that run lists it (${s.kind})`, { skip: s.skip, timeout: 180_000 }, async (t) => {
    const w = await world(t, s.kind);
    await writeFiles(join(w.root, 'avisos'), { 'gestoría nueva.txt': 'nueva' });
    const first = await w.runner.start(w.routine, { version: w.version.fingerprint, trigger: 'test', id: 'run-dejo-1' });
    const card = (await w.cards.waiting({ routine: w.routine.id })).cards[0]!;
    await w.cards.answer(card.id, { salida: 'si' });
    const click = await w.runner.continueDecided(w.routine, w.version.fingerprint);
    assert.deepEqual([click!.status, click!.counts.done], ['done', 1], `the click's run: ${JSON.stringify(click?.counts)}`);
    assert.deepEqual((await readdir(w.output)).sort(), ['anotado.txt', 'registro.txt'], 'both files are really there');
    assert.deepEqual(await leftOf(w, first.runId), ['anotado.txt', 'registro.txt'], '«Dejó» of the run that made the card lists both, one written before the click and one after');
    assert.deepEqual(await leftOf(w, click!.runId), ['registro.txt'], 'and the click\'s run, which wrote the second');
    const rows = await w.records.all(w.records.ctx({ kind: 'automation', id: w.routine.id }), 'flow.outputs', { where: [{ field: 'routine', op: 'eq', value: w.routine.id }], order: [{ field: 'at' }, { field: 'id' }] });
    assert.deepEqual(rows.map((r) => `${r.data.path} ${r.data.run}`).sort(), [`${join(w.output, 'anotado.txt')} ${first.runId}`, `${join(w.output, 'registro.txt')} ${first.runId}`].sort(),
      'each output carries the run of the case it was written for, before and after the click');
  });

  test(`an old output row without rel does not repeat the file a step already lists (${s.kind})`, { skip: s.skip, timeout: 180_000 }, async (t) => {
    const w = await world(t, s.kind, INFORMES_FLOW, INFORMES_FILES);
    await writeFiles(join(w.root, 'avisos'), { 'gestoría nueva.txt': 'nueva' });
    const first = await w.runner.start(w.routine, { version: w.version.fingerprint, trigger: 'test', id: 'run-viejo-1' });
    const card = (await w.cards.waiting({ routine: w.routine.id })).cards[0]!;
    await w.cards.answer(card.id, { salida: 'si' });
    const click = await w.runner.continueDecided(w.routine, w.version.fingerprint);
    assert.deepEqual([click!.status, click!.counts.done], ['done', 1], `the click's run: ${JSON.stringify(click?.counts)}`);
    assert.deepEqual(await leftOf(w, first.runId), ['anotado.txt', 'informes/registro.txt'], 'a file in a subfolder, listed once');
    // A row from before `rel`: it carried its run, by its series, but not the path inside the chosen folder.
    const ctx = w.records.ctx({ kind: 'automation', id: w.routine.id });
    await w.records.batch(ctx, [{ op: 'insert', space: 'flow.outputs', records: [{
      id: 'viejo-fila-0001', scope: SCOPE, data: { routine: w.routine.id, path: join(w.output, 'informes/registro.txt'), sha256: 'f'.repeat(64), at: 1, series: 's', run: first.runId },
    }] }]);
    assert.deepEqual(await leftOf(w, first.runId), ['anotado.txt', 'informes/registro.txt'], 'the row without rel is left out: no second «registro.txt»');
  });

  test(`a run that left nothing for the person says why: the code step's motivo, or the last step that ran (${s.kind})`, { skip: s.skip, timeout: 180_000 }, async (t) => {
    const w = await world(t, s.kind, NOTHING_FLOW);
    await writeFiles(join(w.root, 'avisos'), { 'con-motivo.txt': 'nueva' });
    const withMotivo = await w.runner.start(w.routine, { version: w.version.fingerprint, trigger: 'test', id: 'run-nothing-1' });
    assert.deepEqual([withMotivo.status, withMotivo.counts.done, withMotivo.counts.waiting], ['done', 1, 0]);
    const first = (await new FlowRegister(w.records).run(w.routine.id, withMotivo.runId))!;
    assert.deepEqual(first.left, [], 'nothing for the person');
    assert.equal(first.nothing?.motivo, 'Ninguna de las candidatas era una gestoría de Valencia.', 'the deciding step said why');
    assert.equal(first.cases[0]?.card, null, 'no card for the person');

    await writeFiles(join(w.root, 'avisos'), { 'otra.txt': 'otra cosa' });
    const without = await w.runner.start(w.routine, { version: w.version.fingerprint, trigger: 'test', id: 'run-nothing-2' });
    const second = (await new FlowRegister(w.records).run(w.routine.id, without.runId))!;
    assert.deepEqual([second.nothing?.motivo, second.nothing?.last], [null, 'Decide si es una gestoría de Valencia.'],
      'without a motivo: the last step that ran, whose next ones did not hold');
  });
}
