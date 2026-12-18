import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, symlink, utimes, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { flowsNow, flowText, flowFilesNow, sketchOf, writingFlow } from '../src/core/flows/index.ts';
import { flowDir, invoiceFlow, tempProject, writeFiles, writeFlow } from './support/flows.ts';

/**
 * «Nuevo flujo» (tanda 2, «Dibujo junto al chat»): which flow a session is writing and what of a
 * flujo.json that does not pass the format yet can be drawn. Only reading; never through a link.
 */

const PAST = new Date(Date.UTC(2026, 0, 1));
const ago = async (path: string) => utimes(path, PAST, PAST);

test('the flow a session writes: the one written last since it started, never one from before nor through a link', async (t) => {
  const root = await tempProject(t);
  assert.equal(await writingFlow(root, 0), null, 'no flows folder: none');
  const old = await writeFlow(root, 'antiguo', invoiceFlow);
  await ago(join(old, 'flujo.json'));
  await ago(old);
  const since = Date.now() - 1000;
  assert.equal(await writingFlow(root, since), null, 'a flow of the project from before the session is not its own');

  // A folder made with nothing in it yet is already the flow being written.
  await mkdir(flowDir(root, 'partes'), { recursive: true });
  assert.equal(await writingFlow(root, since), 'partes');
  const facturas = await writeFlow(root, 'facturas', invoiceFlow);
  const later = new Date(Date.now() + 5000);
  await utimes(join(facturas, 'flujo.json'), later, later);
  assert.equal(await writingFlow(root, since), 'facturas', 'the one written last');

  // A link in the flows' folder, or names that are not a flow's, are never taken.
  const outside = await tempProject(t);
  await writeFlow(outside, 'fuera', invoiceFlow);
  await symlink(flowDir(outside, 'fuera'), flowDir(root, 'zz-enlace'));
  await mkdir(flowDir(root, 'Mayusculas'));
  const newest = new Date(Date.now() + 9000);
  await utimes(flowDir(root, 'Mayusculas'), newest, newest);
  assert.equal(await writingFlow(root, since), 'facturas');
  assert.equal(await flowText(root, 'zz-enlace'), null, 'nothing is read through a link');
  assert.equal(await flowText(root, '../fuera'), null, 'nor outside the flows\' folder');
});

test('with the listing kept before its first turn: only a flow it created or changed, whatever their dates', async (t) => {
  const root = await tempProject(t);
  // A new worktree brings the project's flows with dates after the session started.
  await writeFlow(root, 'antiguo', invoiceFlow);
  await writeFlow(root, 'otro', invoiceFlow);
  const before = await flowsNow(root);
  assert.deepEqual(Object.keys(before).sort(), ['antiguo', 'otro']);
  assert.equal(await writingFlow(root, before), null, 'none of the flows it found is its own');
  // Written in the same instant (a fast disk keeps the same time for both), either may be the last.
  assert.ok(['antiguo', 'otro'].includes((await writingFlow(root, 0)) ?? ''), 'by date alone, one of them would be taken');

  // One it changes is its own; then one it creates, written last.
  const later = new Date(Date.now() + 5000);
  await utimes(join(flowDir(root, 'antiguo'), 'flujo.json'), later, later);
  assert.equal(await writingFlow(root, before), 'antiguo');
  await mkdir(flowDir(root, 'partes'));
  const newest = new Date(Date.now() + 9000);
  await utimes(flowDir(root, 'partes'), newest, newest);
  assert.equal(await writingFlow(root, before), 'partes');
  // Listed as they are now: nothing is new.
  assert.equal(await writingFlow(root, { ...before, partes: newest.getTime(), antiguo: later.getTime() }), null);
});

test('the flows\' folder as a link: nothing is read', async (t) => {
  const root = await tempProject(t);
  const outside = await tempProject(t);
  await writeFlow(outside, 'fuera', invoiceFlow);
  await mkdir(join(root, '.battuta-project'));
  await symlink(join(outside, '.battuta-project', 'flujos'), join(root, '.battuta-project', 'flujos'));
  assert.equal(await writingFlow(root, 0), null);
  assert.equal(await flowText(root, 'fuera'), null);
});

test('a flujo.json half written: the steps that say who does them, in order, once each; text that is not JSON yet draws nothing', async (t) => {
  const root = await tempProject(t);
  await writeFlow(root, 'partes', {});
  await writeFile(join(flowDir(root, 'partes'), 'flujo.json'), JSON.stringify({
    version: 1,
    casos: { nombre: { uno: 'parte', varios: 'partes' } },
    pasos: [
      { id: 'repartir', tipo: 'python', ambito: 'reparto', explica: 'Uno por parte de la semana.' },
      { id: 'leer', tipo: 'ia', modo: 'leer', modelo: 'deepseek/flash', explica: 'Saca cliente, fecha y horas.' },
      { id: 'leer', tipo: 'ia', explica: 'Repetido: no se dibuja dos veces.' },
      { id: 'sin_tipo', explica: 'Aún no dice quién lo hace.' },
      'no es un paso',
      { id: 'resumir', tipo: 'ia', ambito: 'vuelta', datos: ['casos'] },
      { id: 'revisar', tipo: 'visto_bueno', explica: 'Te lo enseña.', campos: [{ nombre: 'Horas' }, { campo: 'x' }], salidas: [{ id: 'ok', texto: 'Listo' }, { id: 'no' }] },
      { id: 'dejar', tipo: 'dejar', explica: 'Deja el Word.', si: 'leer.cliente ==' },
    ],
  }));
  const s = sketchOf('partes', await flowText(root, 'partes'));
  assert.equal(s.ready, false);
  assert.deepEqual(s.noun, { one: 'parte', many: 'partes' });
  assert.deepEqual(s.steps.map((x) => [x.id, x.kind]), [['repartir', 'code'], ['leer', 'ai'], ['resumir', 'ai'], ['revisar', 'approval'], ['dejar', 'code']]);
  assert.equal(s.steps[0]!.split, true);
  assert.deepEqual(s.steps[1]!.ai, { mode: 'read', model: 'deepseek/flash', service: null });
  assert.equal(s.steps[2]!.perRun, true);
  assert.equal(s.steps[2]!.explica, '', 'a step without its sentence yet is drawn without it');
  assert.deepEqual([s.steps[3]!.fields, s.steps[3]!.outputs], [['Horas'], [{ id: 'ok', text: 'Listo' }]]);
  assert.equal(s.steps[4]!.place, true);
  assert.equal(s.steps[4]!.when, undefined, 'a condition half written is left out');

  assert.deepEqual(sketchOf('partes', '{"version": 1, "pasos": [{"id": "rep'), { flow: 'partes', ready: false, steps: [], noun: null });
  assert.deepEqual(sketchOf('partes', null).steps, []);
  assert.deepEqual(sketchOf('partes', '[1, 2]').steps, []);
});

test('a design waiting for its code: each step whose file is not there yet is «por escribir», with its si_falla', async (t) => {
  const root = await tempProject(t);
  await writeFlow(root, 'partes', {
    version: 1,
    casos: { nombre: { uno: 'parte', varios: 'partes' } },
    pasos: [
      { id: 'repartir', tipo: 'python', script: 'repartir.py', explica: 'Uno por parte.', si_falla: 'seguir', si: 'repartir.fallo == null' },
      { id: 'leer', tipo: 'ia', instrucciones: 'leer.md', esquema: 'leer.schema.json', explica: 'Saca las horas.' },
      { id: 'revisar', tipo: 'visto_bueno', explica: 'Te lo enseña.', campos: [{ nombre: 'Horas', campo: 'leer.horas' }], salidas: [{ id: 'ok', texto: 'Listo' }] },
    ],
    resultado: { horas: 'leer.horas' },
  }, { 'repartir.py': 'print()' });
  const text = await flowText(root, 'partes');
  // Only the split's file is there: the AI step waits for its instructions and schema.
  const half = sketchOf('partes', text, await flowFilesNow(root, 'partes'));
  assert.equal(half.steps[0]!.pending, undefined, 'its script is written');
  assert.equal(half.steps[0]!.si_falla, 'seguir');
  assert.equal(half.steps[0]!.when, 'repartir.fallo == null');
  assert.equal(half.steps[1]!.pending, true, 'its instructions and schema are not');
  assert.equal(half.steps[2]!.pending, undefined, 'the yes writes no file');

  // With every file, nothing is pending.
  await writeFiles(flowDir(root, 'partes'), { 'leer.md': 'x', 'leer.schema.json': '{}' });
  assert.deepEqual(sketchOf('partes', text, await flowFilesNow(root, 'partes')).steps.map((s) => s.pending), [undefined, undefined, undefined]);
});
