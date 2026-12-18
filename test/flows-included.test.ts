import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, readFile, readdir, symlink } from 'node:fs/promises';
import { join } from 'node:path';
import { INCLUDED_FLOWS, flowSchedule } from '../src/kit/flows.ts';
import { KIT_FLOWS, includedFlowOr, includedPrint, kitExamplesOf, readIncludedFiles, resolveIncluded } from '../src/core/flows/index.ts';
import { isDemoProject, isFlowDemo, markFlowDemo, removeFlowFolder, writeDemoCases, writeFlowFolder } from '../src/system/flow-included.ts';
import { tempDir } from './helpers.ts';

/**
 * The included flow of the kit (plan of Flujos, C4): its own `flujo.json` with what enters and what
 * it leaves (the person's choices at «Crear»), the same steps as the invoices' acceptance test, and a
 * few invented examples for the demo. Nothing here is a person's path: the kit is the one shipped,
 * and the demo's places are Battuta's own, made from the examples.
 */

const KIT = join(KIT_FLOWS, includedFlowOr('invoices').kit);
const FLOW_FILES = ['flujo.json', 'leer.md', 'leer.schema.json', 'nota.md', 'comparar.py', 'exportar.py', 'repartir.py'];

test('the kit ships a valid flow with twelve invented invoices and their orders', async () => {
  for (const f of FLOW_FILES) assert.ok((await readFile(join(KIT, f), 'utf8')).length > 0, f);
  const source = await readIncludedFiles(includedFlowOr('invoices'));
  const resolved = resolveIncluded(includedFlowOr('invoices'), source);
  assert.ok(resolved.ok, resolved.ok ? '' : JSON.stringify(resolved.errors));
  const def = resolved.definition;
  assert.deepEqual(def.entradas.map((e) => [e.id, e.tipo]), [['facturas', 'carpeta'], ['pedidos', 'fichero']]);
  assert.deepEqual(def.entradas[1]!.acepta, ['.csv'], 'the orders file is a CSV');
  assert.ok(def.salida, 'the flow leaves its sheet where the person chooses');
  assert.equal(def.abierto, true);
  assert.equal(def.casos.carpeta, undefined, 'no path of the person is written in flujo.json');
  assert.equal(def.pasos.some((p) => p.tipo === 'python' && (p.lee?.length || p.escribe !== undefined)), false, 'no project file is read or written');
  assert.deepEqual(def.pasos.map((p) => p.id), ['repartir', 'leer', 'comparar', 'nota', 'revisar', 'exportar']);
  assert.equal(def.pasos[0]!.tipo === 'python' && def.pasos[0]!.ambito, 'reparto');

  const cases = (await readdir(join(KIT, 'ejemplos', 'entrada', 'facturas'))).sort();
  assert.equal(cases.length, 12);
  const expected = JSON.parse(await readFile(join(KIT, 'ejemplos', 'esperado.json'), 'utf8')) as { casos: Record<string, { estado: string }> };
  assert.deepEqual(Object.keys(expected.casos).sort(), cases);
  const states = Object.values(expected.casos).map((c) => c.estado);
  assert.equal(states.filter((s) => s === 'correcta').length, 8);
  assert.equal(states.filter((s) => s !== 'correcta').length, 4);
  for (const c of cases) assert.match(c, /\.pdf$/);
  assert.ok((await readFile(join(KIT, 'ejemplos', 'entrada', 'pedidos', 'pedidos.csv'), 'utf8')).startsWith('pedido,'));
  assert.equal(await readFile(join(KIT, 'ejemplos', 'entrada', 'facturas', 'gen-9002.pdf')).then((b) => b.subarray(0, 5).toString(), () => ''), '%PDF-');
});

test('the same flow and examples give the same version; another file of its examples, another one', async () => {
  const source = await readIncludedFiles(includedFlowOr('invoices'));
  const models = new Map<string, string | null>([['leer', 'fake/flash'], ['nota', 'fake/flash']]);
  const again = resolveIncluded(includedFlowOr('invoices'), new Map(source));
  assert.ok(again.ok);
  assert.equal(includedPrint(again.files, models), includedPrint(source, models));
  const changed = new Map([...source, ['nota.md', `${source.get('nota.md')}\n`]]);
  assert.notEqual(includedPrint(changed, models), includedPrint(source, models));
});

test('the flow is written as the project\'s draft once, and the demo\'s own files are made from its examples', async () => {
  const { dir, cleanup } = await tempDir('battuta-included-');
  try {
    const root = join(dir, 'proyecto');
    await mkdir(root, { recursive: true });
    const source = await readIncludedFiles(includedFlowOr('invoices'));
    const resolved = resolveIncluded(includedFlowOr('invoices'), source);
    assert.ok(resolved.ok);
    assert.equal(await writeFlowFolder(root, 'facturas-pedidos', resolved.files), 'written');
    assert.equal(await writeFlowFolder(root, 'facturas-pedidos', resolved.files), 'exists');
    const written = await readFile(join(root, '.battuta-project', 'flujos', 'facturas-pedidos', 'flujo.json'), 'utf8');
    assert.match(written, /"id": "facturas"/);
    assert.match(written, /"id": "pedidos"/);
    assert.doesNotMatch(written, /"carpeta": "facturas"/);

    const demo = join(dir, 'ejemplo-facturas');
    await mkdir(demo, { recursive: true });
    const places = await writeDemoCases(KIT, demo, resolved.definition.entradas);
    assert.equal(places.inputs.facturas, join(demo, 'facturas'));
    assert.equal(places.inputs.pedidos, join(demo, 'pedidos', 'pedidos.csv'));
    assert.equal(places.output, join(demo, 'salida'));
    assert.equal((await readdir(join(demo, 'facturas'))).length, 12);
    assert.ok((await readFile(join(demo, 'pedidos', 'pedidos.csv'), 'utf8')).startsWith('pedido,'));
    assert.deepEqual(await readdir(join(demo, 'salida')), []);
    assert.equal(await isFlowDemo(demo), false);
    await markFlowDemo(demo);
    assert.equal(await isFlowDemo(demo), true);
    await removeFlowFolder(root, 'facturas-pedidos');
    await assert.rejects(readFile(join(root, '.battuta-project', 'flujos', 'facturas-pedidos', 'flujo.json')));
  } finally {
    await cleanup();
  }
});

test('the demo never writes through a link: a place of its own is checked by its real path', async () => {
  const { dir, cleanup } = await tempDir('battuta-included-link-');
  try {
    const root = join(dir, 'ejemplo-facturas');
    const outside = join(dir, 'fuera');
    await mkdir(root, { recursive: true });
    await mkdir(outside, { recursive: true });
    await symlink(outside, join(root, 'facturas'));
    const source = await readIncludedFiles(includedFlowOr('invoices'));
    const resolved = resolveIncluded(includedFlowOr('invoices'), source);
    assert.ok(resolved.ok);
    await assert.rejects(writeDemoCases(KIT, root, resolved.definition.entradas), /link/);
    assert.deepEqual(await readdir(outside), [], 'nothing was written outside');
  } finally {
    await cleanup();
  }
});

test('only the demo folder, by its real path and with its mark, is the demo', async () => {
  const { dir, cleanup } = await tempDir('battuta-included-mark-');
  try {
    const demo = join(dir, 'Battuta', 'ejemplo-facturas');
    const project = join(dir, 'proyecto');
    await mkdir(demo, { recursive: true });
    await mkdir(project, { recursive: true });
    assert.equal(await isDemoProject(demo, demo), false, 'the folder without the mark is not the demo');
    // A project of the person's that carries the mark is not the demo either: its runs still wait.
    await markFlowDemo(project);
    assert.equal(await isDemoProject(project, demo), false);
    await markFlowDemo(demo);
    assert.equal(await isDemoProject(demo, demo), true);
    // The same folder spelt through a link is still the demo.
    const link = join(dir, 'enlace');
    await symlink(demo, link);
    assert.equal(await isDemoProject(link, demo), true);
  } finally {
    await cleanup();
  }
});

test('the catalog says when it runs and where the demo copies from', () => {
  const f = INCLUDED_FLOWS.find((x) => x.id === 'invoices')!;
  assert.equal(flowSchedule(f, '08:00'), '0 8 * * 1-5');
  assert.equal(flowSchedule(f, '8:00'), null);
  assert.equal(kitExamplesOf(f), join(KIT_FLOWS, 'facturas', 'ejemplos'));
  assert.equal(includedFlowOr('invoices').name, 'facturas-pedidos');
});
