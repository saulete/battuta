import { test } from 'node:test';
import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { compareResult, loadExamples, loadFlow, runTrial } from '../src/core/flows/index.ts';
import { fakePython, flowDir, invoiceAi, invoiceExamples, invoiceFiles, invoiceFlow, invoiceScripts, tempProject, writeFiles, writeFlow, type Files } from './support/flows.ts';

/**
 * The examples and the trial (spec 6, «Los ejemplos» and «El ensayo»): esperado.json, numbers with
 * tolerance, the fixed date, an empty history in memory, nothing written to the project. The
 * demo of piece P2 is here: six invoices give «6 de 6».
 */

async function flowWith(t: Parameters<typeof tempProject>[0], examples: Files = invoiceExamples) {
  const root = await tempProject(t);
  await writeFlow(root, 'facturas', invoiceFlow, invoiceFiles);
  await writeFiles(join(flowDir(root, 'facturas'), 'ejemplos'), examples);
  const flow = await loadFlow(root, 'facturas', { forbidden: [] });
  assert.ok(flow.ok, flow.ok ? '' : JSON.stringify(flow.errors));
  return { root, flow: flow.flow };
}

const expected = (casos: Record<string, unknown>, extra: Record<string, unknown> = {}) => JSON.stringify({ fecha: '2026-11-19', tolerancia: 0.01, casos, ...extra });

test('numbers compare with the tolerance, the rest exactly; only the fields the example names', () => {
  assert.deepEqual(compareResult({ diferencia: 24 }, { diferencia: 24.01, estado: 'x' }, 0.01), []);
  assert.deepEqual(compareResult({ diferencia: 24 }, { diferencia: 23.99 }, 0.01), []);
  assert.deepEqual(compareResult({ diferencia: 24 }, { diferencia: 24.02 }, 0.01), [{ campo: 'diferencia', esperado: 24, obtenido: 24.02 }]);
  assert.deepEqual(compareResult({ diferencia: 24 }, { diferencia: 24.004 }, 0), [{ campo: 'diferencia', esperado: 24, obtenido: 24.004 }]);
  assert.deepEqual(compareResult({ diferencia: 24 }, { diferencia: '24' }, 0.01), [{ campo: 'diferencia', esperado: 24, obtenido: '24' }], 'a number written as text is not the number');
  assert.deepEqual(compareResult({ diferencia: null }, { diferencia: null }, 0.01), []);
  assert.deepEqual(compareResult({ diferencia: null }, { diferencia: 0 }, 0.01), [{ campo: 'diferencia', esperado: null, obtenido: 0 }]);
  assert.deepEqual(compareResult({ estado: 'correcta' }, { estado: 'Correcta' }, 0.01), [{ campo: 'estado', esperado: 'correcta', obtenido: 'Correcta' }]);
});

test('demo: the engine gives «6 de 6» with six invoices, with the fixed date and without touching the project', async (t) => {
  const { root, flow } = await flowWith(t);
  const examples = await loadExamples(flow);
  assert.ok(examples.ok, examples.ok ? '' : JSON.stringify(examples.errors));
  const calls: { step: string; entrada: any }[] = [];
  const report = await runTrial({ flow, examples: examples.examples, python: fakePython(invoiceScripts, calls), ai: invoiceAi(), model: () => 'fake/flash' });
  t.diagnostic(`${report.passed} de ${report.total} · ${report.approvals} pedirían tu decisión · ${report.cost.usd.toFixed(3)} $`);
  assert.equal(`${report.passed} de ${report.total}`, '6 de 6', JSON.stringify(report.failures));
  assert.equal(report.approvals, 4);
  assert.deepEqual(report.cost, { usd: 0.01, unknown: false }, 'six leer and four nota at 0.001');
  assert.deepEqual(report.runSteps, [{ id: 'exportar', ok: true }]);
  assert.ok(calls.every((c) => c.entrada.vuelta.fecha === '2026-11-19'), 'every step sees the date of the examples');
  assert.match(report.fingerprints.flow, /^[0-9a-f]{64}$/);
  assert.match(report.fingerprints.examples, /^[0-9a-f]{64}$/);
  const { readdir } = await import('node:fs/promises');
  assert.deepEqual((await readdir(root)).sort(), ['.battuta-project'], 'pedidos.csv came from ejemplos/datos and nothing was written to the project');
});

test('a trial says which case and which field did not give what was expected, and where a case failed', async (t) => {
  const exp = JSON.parse(String(invoiceExamples['esperado.json']));
  exp.casos['f-002.txt'].diferencia = 20;
  const { flow } = await flowWith(t, { ...invoiceExamples, 'esperado.json': JSON.stringify(exp) });
  const examples = await loadExamples(flow);
  assert.ok(examples.ok);
  const scripts = { ...invoiceScripts, comparar: (io: Parameters<typeof invoiceScripts.comparar>[0]) => {
    if (io.entrada.caso.nombre === 'f-004.txt') throw new Error('ZeroDivisionError');
    return invoiceScripts.comparar(io);
  } };
  const report = await runTrial({ flow, examples: examples.examples, python: fakePython(scripts), ai: invoiceAi(), model: () => null });
  assert.equal(`${report.passed} de ${report.total}`, '4 de 6');
  assert.deepEqual(report.failures, [
    { caso: 'f-002.txt', diferencias: [{ campo: 'diferencia', esperado: 20, obtenido: 24 }] },
    { caso: 'f-004.txt', paso: 'comparar', error: 'ZeroDivisionError' },
  ]);
});

test('the fingerprints change with the model and with the examples', async (t) => {
  const { flow } = await flowWith(t);
  const examples = await loadExamples(flow);
  assert.ok(examples.ok);
  const run = (model: string) => runTrial({ flow, examples: examples.examples, python: fakePython(invoiceScripts), ai: invoiceAi(), model: () => model });
  const a = await run('fake/flash');
  const b = await run('fake/pro');
  assert.notEqual(a.fingerprints.flow, b.fingerprints.flow);
  assert.equal(a.fingerprints.examples, b.fingerprints.examples);
});

test('the examples are refused when esperado.json is missing or wrong, or a case has no answer', async (t) => {
  const cases = Object.fromEntries(Object.entries(invoiceExamples).filter(([k]) => k.startsWith('casos/')));
  const exp = JSON.parse(String(invoiceExamples['esperado.json'])).casos;
  const without = (k: string) => Object.fromEntries(Object.entries(exp).filter(([n]) => n !== k));
  const variants: [string, Files, string][] = [
    ['no esperado.json', { ...cases }, 'missing'],
    ['not JSON', { ...cases, 'esperado.json': '{' }, 'json'],
    ['no date', { ...cases, 'esperado.json': JSON.stringify({ casos: exp }) }, 'schema'],
    ['a date that is not one', { ...cases, 'esperado.json': expected(exp, { fecha: '2026-02-30' }) }, 'schema'],
    ['a negative tolerance', { ...cases, 'esperado.json': expected(exp, { tolerancia: -1 }) }, 'schema'],
    ['a case without answer', { ...cases, 'esperado.json': expected(without('f-003.txt')) }, 'unanswered'],
    ['an answer without case', { ...cases, 'esperado.json': expected({ ...exp, 'f-999.txt': { estado: 'x' } }) }, 'no-case'],
    ['a field outside resultado', { ...cases, 'esperado.json': expected({ ...exp, 'f-001.txt': { iva: 1 } }) }, 'field'],
    ['a case that is not of the pattern', { ...cases, 'casos/f-007.pdf': 'x', 'esperado.json': expected({ ...exp, 'f-007.pdf': {} }) }, 'pattern'],
    ['no cases', { 'esperado.json': expected({}) }, 'empty'],
    ['a file named in lee without its copy in datos/', Object.fromEntries(Object.entries(invoiceExamples).filter(([k]) => k !== 'datos/pedidos.csv')), 'no-data'],
    ['an estado.json that is not an object', { ...invoiceExamples, 'estado.json': '[]' }, 'json'],
    ['an estado.json that is not JSON', { ...invoiceExamples, 'estado.json': '{' }, 'json'],
  ];
  for (const [what, files, rule] of variants) {
    const { flow } = await flowWith(t, files);
    const r = await loadExamples(flow);
    assert.equal(r.ok, false, what);
    assert.equal(!r.ok && r.errors[0]!.rule, rule, what);
  }
});

test('a link among the examples is refused, and their limits hold', async (t) => {
  const { flow } = await flowWith(t);
  const { symlink } = await import('node:fs/promises');
  await symlink('/etc/hosts', join(flowDir(flow.projectRoot, 'facturas'), 'ejemplos', 'casos', 'f-009.txt'));
  const linked = await loadExamples(flow);
  assert.equal(!linked.ok && linked.errors[0]!.rule, 'symlink');

  const big = await flowWith(t);
  await writeFile(join(flowDir(big.root, 'facturas'), 'ejemplos', 'casos', 'f-010.txt'), Buffer.alloc(10 * 1024 * 1024 + 1));
  const tooBig = await loadExamples(big.flow);
  assert.equal(!tooBig.ok && tooBig.errors[0]!.rule, 'limits');
});

test('two examples with the same bytes are one case: the trial says so instead of passing it', async (t) => {
  const exp = JSON.parse(String(invoiceExamples['esperado.json']));
  exp.casos['f-007.txt'] = { estado: 'duplicada' };
  const { flow } = await flowWith(t, { ...invoiceExamples, 'casos/f-007.txt': invoiceExamples['casos/f-001.txt']!, 'esperado.json': JSON.stringify(exp) });
  const examples = await loadExamples(flow);
  assert.ok(examples.ok, examples.ok ? '' : JSON.stringify(examples.errors));
  const report = await runTrial({ flow, examples: examples.examples, python: fakePython(invoiceScripts), ai: invoiceAi(), model: () => null });
  assert.equal(`${report.passed} de ${report.total}`, '6 de 7');
  assert.deepEqual(report.failures, [{ caso: 'f-007.txt', repetidoDe: 'f-001.txt' }]);
});
