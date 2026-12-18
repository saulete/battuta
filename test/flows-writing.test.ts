import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import {
  KEEP_DEFAULT, MemoryKept, MemoryLedger, checkChoice, checkWriting, leaveOpen,
  parseDefinition, proposedWriting, restoreKept, writingSteps, type FlowDefinition, type Writing, type WritingSent,
} from '../src/core/flows/index.ts';
import { step, temp } from './support/flows-writing.ts';

/**
 * Flujos, tanda 2, «Cómo se escribe cada salida»: the format's `escritura`, what the flow proposes
 * and what the person may choose, and the three ways on the disk. «Siempre el mismo» replaces its own
 * file keeping each version apart (the person's too, never lost), and leaves a file it never wrote
 * alone; «uno nuevo» takes only its own untouched older files to the trash; «uno por caso» keeps all.
 * On SQLite and Postgres: flows-writing-store.test.ts.
 */


const FILES = new Map([['flujo.json', ''], ['repartir.py', ''], ['parte.py', ''], ['hoja.py', '']]);
const flow = (pasos: Record<string, unknown>[], over: Record<string, unknown> = {}) => ({
  version: 1,
  entrada: { tipo: 'carpeta', explica: 'Los partes.' },
  salida: { explica: 'Donde quedan los partes y la hoja.' },
  casos: { nombre: { uno: 'parte', varios: 'partes' } },
  pasos,
  resultado: { total: 'parte.total' },
  ...over,
});
const split = { id: 'repartir', tipo: 'python', ambito: 'reparto', script: 'repartir.py', explica: 'Un caso por parte.' };
const parse = (def: unknown) => parseDefinition(JSON.stringify(def), FILES);
const def = (def: unknown): FlowDefinition => { const r = parse(def); assert.ok(r.ok, JSON.stringify(!r.ok && r.errors)); return r.definition; };

test('the format: escritura on a step that leaves files where the person chose; never the split, a step with escribe, or a flow without salida', () => {
  const ok = parse(flow([split, { id: 'parte', tipo: 'python', script: 'parte.py', explica: 'El parte.', escritura: 'por_caso' }, { id: 'hoja', tipo: 'python', ambito: 'vuelta', script: 'hoja.py', explica: 'La hoja.', escritura: 'mismo' }]));
  assert.ok(ok.ok);
  const errors = (d: unknown) => { const r = parse(d); return r.ok ? [] : r.errors.map((e) => `${e.rule} ${e.at}`); };
  assert.deepEqual(errors(flow([{ ...split, escritura: 'mismo' }, { id: 'parte', tipo: 'python', script: 'parte.py', explica: 'El parte.' }])), ['writing pasos.0.escritura']);
  assert.deepEqual(errors(flow([split, { id: 'parte', tipo: 'python', script: 'parte.py', explica: 'El parte.', escribe: 'partes', escritura: 'nuevo' }])), ['writing pasos.1.escritura']);
  const closed = flow([split, { id: 'parte', tipo: 'python', script: 'parte.py', explica: 'El parte.', escritura: 'nuevo' }]);
  delete (closed as { salida?: unknown }).salida;
  assert.deepEqual(errors(closed), ['writing pasos.1.escritura']);
  assert.deepEqual(errors(flow([split, { id: 'parte', tipo: 'python', script: 'parte.py', explica: 'El parte.', escritura: 'siempre' }])).map((e) => e.split(' ')[0]), ['schema']);
});

test('what the flow proposes and what the person may choose: said by the flow «nuevo» keeps 30; a flow from before keeps every file; only the differences are kept', async (t) => {
  const d = def(flow([split, { id: 'parte', tipo: 'python', script: 'parte.py', explica: 'El parte.' }, { id: 'hoja', tipo: 'python', ambito: 'vuelta', script: 'hoja.py', explica: 'La hoja.' }]));
  assert.deepEqual(writingSteps(d).map((s) => s.id), ['parte', 'hoja'], 'not the split');
  const [parte, hoja] = writingSteps(d);
  assert.deepEqual(proposedWriting(parte!), { mode: 'por_caso', keep: null });
  assert.deepEqual(proposedWriting(hoja!), { mode: 'nuevo', keep: null }, 'a flow from before: nothing trimmed');
  assert.deepEqual(proposedWriting({ ...hoja!, escritura: 'nuevo' }), { mode: 'nuevo', keep: KEEP_DEFAULT });

  assert.deepEqual(checkWriting(d, { hoja: { mode: 'mismo', keep: null }, parte: { mode: 'por_caso', keep: null } }), { hoja: { mode: 'mismo', keep: null } });
  assert.deepEqual(checkWriting(d, { hoja: { mode: 'nuevo', keep: 5 } }), { hoja: { mode: 'nuevo', keep: 5 } });
  assert.deepEqual(checkWriting(d, { hoja: { mode: 'nuevo', keep: 25_000 } }), { hoja: { mode: 'nuevo', keep: 25_000 } }, 'no top: any whole number from 1');
  for (const bad of ([{ repartir: { mode: 'mismo', keep: null } }, { otro: { mode: 'mismo', keep: null } }, { hoja: { mode: 'siempre', keep: null } }, { hoja: { mode: 'nuevo', keep: 0 } }, { hoja: { mode: 'nuevo', keep: 2.5 } }, { hoja: { mode: 'nuevo' } }] as WritingSent[])) {
    assert.equal(checkWriting(d, bad), null, JSON.stringify(bad));
  }

  // «Crear» and «Cambiar»: kept with the folder; refused as `flow-writing`.
  const dest = await temp(t);
  const o = { forbidden: [], deny: [] };
  const chosen = await checkChoice(d, { inputs: { entrada: dest }, output: dest, writing: { hoja: { mode: 'mismo', keep: null } } }, o);
  assert.ok(chosen.ok && chosen.output);
  assert.deepEqual(chosen.output.writing, { hoja: { mode: 'mismo', keep: null } });
  const refused = await checkChoice(d, { inputs: { entrada: dest }, output: dest, writing: { hoja: { mode: 'nuevo', keep: -1 } } }, o);
  assert.equal(!refused.ok && refused.code, 'flow-writing');
});


test('«siempre el mismo»: its own file replaced and each version kept apart; the person\'s change kept before; a file it never wrote is left alone', async (t) => {
  const s = await step(t);
  const ledger = new MemoryLedger();
  const kept = new MemoryKept();
  const mismo: Writing = { mode: 'mismo', keep: null };
  const run = async (stamp: string, wrote: any[] = []) => leaveOpen(s.w, { dest: { path: s.dest }, stamp, ledger, kept, forbidden: [], deny: [], writing: mismo, series: 'hoja', run: `run-${stamp}`, wrote });

  await s.put({ 'registro.md': 'una fila' });
  const first: any[] = [];
  assert.equal(await run('2026-12-11-0900', first), null);
  assert.deepEqual(await readdir(s.dest), ['registro.md'], 'its own name, no date');
  assert.equal(first.length, 1);
  assert.equal(first[0].path, 'registro.md');
  assert.ok(first[0].version, 'this run\'s file kept apart');

  await s.put({ 'registro.md': 'dos filas' });
  const second: any[] = [];
  assert.equal(await run('2026-12-12-0900', second), null);
  assert.equal(await readFile(join(s.dest, 'registro.md'), 'utf8'), 'dos filas');
  assert.equal(second[0].replaced, true);
  assert.equal(second[0].kept, undefined, 'it was its own: nothing of the person\'s to keep');
  assert.equal((await kept.read(first[0].version))!.bytes.toString(), 'una fila', 'the first run\'s file is still there to go back to');

  // The person adds a line by hand between runs: kept as theirs before the run replaces it.
  await writeFile(join(s.dest, 'registro.md'), 'dos filas y una nota mía');
  await s.put({ 'registro.md': 'tres filas' });
  const third: any[] = [];
  assert.equal(await run('2026-12-13-0900', third), null);
  assert.equal(await readFile(join(s.dest, 'registro.md'), 'utf8'), 'tres filas');
  assert.ok(third[0].kept, 'the person\'s version kept');
  const theirs = (await kept.read(third[0].kept))!;
  assert.equal(theirs.bytes.toString(), 'dos filas y una nota mía');
  assert.equal(theirs.version.why, 'person');

  // «Volver a esta versión» on the first run: the person's change since is kept first.
  await writeFile(join(s.dest, 'registro.md'), 'otra nota mía');
  const back = await restoreKept({ id: first[0].version, kept, ledger, dest: { path: s.dest }, forbidden: [], deny: [] });
  assert.ok(back.ok && back.kept, JSON.stringify(back));
  assert.equal(await readFile(join(s.dest, 'registro.md'), 'utf8'), 'una fila');
  assert.equal((await kept.read(back.ok ? back.kept! : ''))!.bytes.toString(), 'otra nota mía');
  assert.deepEqual(await restoreKept({ id: first[0].version, kept, ledger, dest: { path: s.dest }, forbidden: [], deny: [] }), { ok: true, path: 'registro.md', same: true });
  assert.deepEqual(await restoreKept({ id: 'k-nada', kept, ledger, dest: { path: s.dest }, forbidden: [], deny: [] }), { ok: false, code: 'gone' });
  // The folder chosen now is another one: the version's file is not in it, nothing written.
  const other = join(s.dir, 'otra');
  await mkdir(other);
  assert.deepEqual(await restoreKept({ id: first[0].version, kept, ledger, dest: { path: other }, forbidden: [], deny: [] }), { ok: false, code: 'place' });

  // A file with that name this routine never wrote: left alone, the run's goes under a new name.
  await writeFile(join(s.dest, 'otro.md'), 'de la persona, de antes');
  await s.put({ 'otro.md': 'de la rutina' });
  const apart: any[] = [];
  assert.equal(await run('2026-12-14-0900', apart), null);
  assert.equal(await readFile(join(s.dest, 'otro.md'), 'utf8'), 'de la persona, de antes');
  assert.equal(await readFile(join(s.dest, 'otro-2026-12-14-0900.md'), 'utf8'), 'de la rutina');
  assert.deepEqual(apart, [{ path: 'otro-2026-12-14-0900.md', apart: true }]);

  // A version that cannot be kept: nothing replaced.
  const failing = { keep: async () => null, read: async () => null };
  await s.put({ 'registro.md': 'cuatro filas' });
  const noKeep: any[] = [];
  assert.equal(await leaveOpen(s.w, { dest: { path: s.dest }, stamp: '2026-12-15-0900', ledger, kept: failing, forbidden: [], deny: [], writing: mismo, series: 'hoja', run: 'r', wrote: noKeep }), null);
  assert.equal(await readFile(join(s.dest, 'registro.md'), 'utf8'), 'una fila', 'not replaced');
  assert.deepEqual(noKeep, [{ path: 'registro-2026-12-15-0900.md', apart: true }]);
});

test('«uno nuevo cada vuelta»: the last N stay; only its own untouched older files go to the trash; the person\'s and «uno por caso» stay all', async (t) => {
  const s = await step(t);
  const ledger = new MemoryLedger();
  const run = async (stamp: string, writing: Writing, wrote: any[] = []) =>
    leaveOpen(s.w, { dest: { path: s.dest }, stamp, ledger, kept: new MemoryKept(), trash: s.trash, forbidden: [], deny: [], writing, series: 'informe', run: stamp, wrote });
  const nuevo: Writing = { mode: 'nuevo', keep: 2 };
  await s.put({ 'informe.md': 'a' });
  assert.equal(await run('2026-12-01-0900', nuevo), null);
  await s.put({ 'informe.md': 'b' });
  assert.equal(await run('2026-12-02-0900', nuevo), null);
  // The person touches the oldest of the two: it is theirs.
  await writeFile(join(s.dest, 'informe-2026-12-01-0900.md'), 'a, con mis notas');
  await s.put({ 'informe.md': 'c' });
  assert.equal(await run('2026-12-03-0900', nuevo), null);
  assert.deepEqual((await readdir(s.dest)).sort(), ['informe-2026-12-01-0900.md', 'informe-2026-12-02-0900.md', 'informe-2026-12-03-0900.md'], 'touched: it stays');
  assert.deepEqual(await readdir(s.trashDir), []);
  await s.put({ 'informe.md': 'd' });
  const fourth: any[] = [];
  assert.equal(await run('2026-12-04-0900', nuevo, fourth), null);
  assert.deepEqual((await readdir(s.dest)).sort(), ['informe-2026-12-01-0900.md', 'informe-2026-12-03-0900.md', 'informe-2026-12-04-0900.md']);
  assert.deepEqual(await readdir(s.trashDir), ['informe-2026-12-02-0900.md'], 'its own untouched one went to the trash');
  assert.deepEqual(fourth, [{ path: 'informe-2026-12-04-0900.md' }, { path: 'informe-2026-12-02-0900.md', trashed: true }]);
  assert.equal(await readFile(join(s.dest, 'informe-2026-12-01-0900.md'), 'utf8'), 'a, con mis notas');

  // «Todos» and «uno por caso»: nothing taken away.
  for (const [i, writing] of ([{ mode: 'nuevo', keep: null }, { mode: 'por_caso', keep: null }] as Writing[]).entries()) {
    await s.put({ 'informe.md': `e${i}` });
    assert.equal(await run(`2026-12-0${5 + i}-0900`, writing), null);
  }
  assert.equal((await readdir(s.dest)).length, 5);
  assert.deepEqual(await readdir(s.trashDir), ['informe-2026-12-02-0900.md']);
});
