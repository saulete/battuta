import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cp, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { getResolvedPDFJS } from 'unpdf';
import { loadExamples, loadFlow, runTrial, type AiRunner, type PythonRunner } from '../src/core/flows/index.ts';
import { pdfText } from '../src/system/export/pdf-text.ts';
import { noteFromFacts, readInvoice } from './support/facturas-model.ts';
import { battutaPython } from './support/python.ts';

/**
 * The invoices flow of piece P5, in `test/fixtures/flows/facturas/`: the two scripts alone,
 * the 60 examples without real data, the generator that gives them again byte for byte, and the
 * plan's demo: the P2 engine, with the real scripts and a fake model, gives «60 de 60».
 *
 * The scripts are Python and are run with Battuta's own (support/python.ts), never the machine's.
 * They are standard library only, and so is the generator.
 */

const FIXTURE = fileURLToPath(new URL('./fixtures/flows/facturas/', import.meta.url));
const CASES = join(FIXTURE, 'ejemplos', 'casos');
const PEDIDOS = join(FIXTURE, 'ejemplos', 'datos', 'pedidos.csv');
const STEP_TIMEOUT = 120_000;

type Result = { stdout: string; stderr: string };

function runFile(command: string, args: string[], cwd?: string): Promise<Result> {
  return new Promise((resolve, reject) => {
    execFile(command, args, { cwd, timeout: STEP_TIMEOUT, maxBuffer: 4 * 1024 * 1024 }, (error, stdout, stderr) => {
      if (error) reject(Object.assign(error, { stdout, stderr }));
      else resolve({ stdout, stderr });
    });
  });
}

/**
 * Runs a script with Battuta's own Python, as a step runs (`-I -S -B -X utf8`: no environment, no
 * site, no bytecode left behind, UTF-8). It fails when Battuta's Python cannot be had here: never the
 * machine's own Python 3, which a computer may not have or may have in another version.
 */
async function runPython(args: string[], cwd: string): Promise<Result> {
  const python = await battutaPython();
  if (!python) throw new Error('the invoices flow needs Battuta\'s Python, and it could not be had here');
  try {
    return await python.use((exe) => runFile(exe, ['-I', '-S', '-B', '-X', 'utf8', ...args], cwd));
  } catch (e) {
    const error = e as { stdout?: string; stderr?: string; message: string };
    throw new Error(`python ${args.join(' ')}: ${(error.stderr || error.stdout || error.message).trim()}`);
  }
}

async function tempDir(t: TestContext, prefix: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

/**
 * A temp project with the flow in `.battuta-project/flujos/facturas/` and the paths it names.
 * Its pedidos.csv of today has other prices: the trial must read the copy in ejemplos/datos/.
 */
async function projectWithFlow(t: TestContext) {
  const root = await tempDir(t, 'battuta-facturas-');
  await cp(FIXTURE, join(root, '.battuta-project', 'flujos', 'facturas'), { recursive: true });
  await mkdir(join(root, 'facturas'), { recursive: true });
  const today = (await readFile(PEDIDOS, 'utf8')).replace('2000,0.12,240.00', '2000,0.15,300.00');
  assert.notEqual(today, await readFile(PEDIDOS, 'utf8'));
  await writeFile(join(root, 'pedidos.csv'), today);
  const loaded = await loadFlow(root, 'facturas', { forbidden: [] });
  assert.ok(loaded.ok, loaded.ok ? '' : JSON.stringify(loaded.errors));
  return loaded.flow;
}

/** What the real step runner (P4) will do: a work folder with the flow, the entry and the reads. */
const pythonStep: PythonRunner = async (request) => {
  const work = await mkdtemp(join(tmpdir(), 'battuta-facturas-step-'));
  try {
    for (const [path, text] of request.flow.files) {
      await mkdir(dirname(join(work, path)), { recursive: true });
      await writeFile(join(work, path), text);
    }
    await writeFile(join(work, 'entrada.json'), JSON.stringify(request.input.entrada));
    await writeFile(join(work, 'anteriores.jsonl'), request.input.anteriores);
    if (request.caseFile) await cp(request.caseFile.path, join(work, request.caseFile.fixedName));
    for (const read of request.reads) {
      await mkdir(dirname(join(work, read.path)), { recursive: true });
      await cp(read.from, join(work, read.path));
    }
    try {
      await runPython([join(work, request.step.script)], work);
    } catch (e) {
      return { ok: false, error: (e as Error).message };
    }
    const salida = await readFile(join(work, 'salida.json'), 'utf8').catch(() => null);
    return { ok: true, salida };
  } finally {
    await rm(work, { recursive: true, force: true });
  }
};

const COST = 0.001;

/** The fake model of the demo: reads the PDF with Battuta's reader and writes the note from the facts. */
const fakeModel: AiRunner = async (request) => {
  const usage = { model: request.model ?? 'fake/model', costUsd: COST };
  if (request.step.modo === 'redactar') {
    return { ok: true, output: { texto: noteFromFacts(request.facts) }, usage };
  }
  let text: string;
  try {
    text = (await pdfText(await readFile(request.caseFile.path!), 2)).text.replace(/^\[page \d+\]\n/, '');
  } catch {
    return { ok: true, output: { ...(request.step.si_vacio ?? { legible: false }) }, usage };
  }
  if (!text.trim()) return { ok: true, output: { ...(request.step.si_vacio ?? { legible: false }) }, usage };
  return { ok: true, output: readInvoice(text), usage };
};

// ---------------------------------------------------------------------------------------------
// The two scripts alone
// ---------------------------------------------------------------------------------------------

const invoice = (number: string, provider: string, concept: string, base: number) => {
  const iva = Math.round(base * 0.21 * 100) / 100;
  return {
    legible: true,
    numero: number,
    proveedor: provider,
    conceptos: [{ descripcion: concept }],
    base,
    iva_pct: 21,
    iva,
    total: Math.round((base + iva) * 100) / 100,
  };
};

const entry = (name: string, read: unknown) => ({
  caso: { fichero: 'caso.pdf', nombre: name, clave: 'a'.repeat(64) },
  pasos: { leer: read },
  vuelta: { id: 'v-1', fecha: '2026-11-19' },
  anteriores: { filas: 0, omitidas: 0 },
});

/** Runs comparar.py on one read invoice; `pedidos` replaces the examples' pedidos.csv when given. */
async function comparar(t: TestContext, name: string, read: unknown, previous: unknown[] = [], pedidos?: string) {
  const work = await tempDir(t, 'battuta-comparar-');
  await cp(join(FIXTURE, 'comparar.py'), join(work, 'comparar.py'));
  if (pedidos === undefined) await cp(PEDIDOS, join(work, 'pedidos.csv'));
  else await writeFile(join(work, 'pedidos.csv'), pedidos);
  await writeFile(join(work, 'entrada.json'), JSON.stringify(entry(name, read)));
  const rows = previous.map((row) => JSON.stringify(row)).join('\n');
  await writeFile(join(work, 'anteriores.jsonl'), rows ? `${rows}\n` : '');
  await runPython(['comparar.py'], work);
  return JSON.parse(await readFile(join(work, 'salida.json'), 'utf8')) as Record<string, any>;
}

test('comparar.py alone: the ten scenarios of the cycle and the missing fields', async (t) => {
  const correct = await comparar(t, 'gen-9001.pdf', invoice(
    '9001', 'Imprenta Sol', '2.000 folletos de la campaña de otoño', 240,
  ));
  assert.deepEqual(
    [correct.numero, correct.proveedor, correct.base, correct.esperado, correct.diferencia, correct.estado],
    ['9001', 'Imprenta Sol', 240, 240, 0, 'correcta'],
  );
  assert.deepEqual(correct.hechos_nota, {
    estado: 'correcta', numero: '9001', proveedor: 'Imprenta Sol',
    concepto: '2.000 folletos de la campaña de otoño',
    base: '240,00 €', iva: '50,40 €', total: '290,40 €',
  });

  const difference = await comparar(t, 'gen-9002.pdf', invoice(
    '9002', 'Imprenta Sol', '2.000 folletos de la campaña de otoño', 264,
  ));
  assert.deepEqual(
    [difference.base, difference.esperado, difference.diferencia, difference.estado],
    [264, 240, 24, 'diferencia'],
  );
  assert.equal(difference.hechos_nota.pedido, 'P-001');
  assert.equal(difference.hechos_nota.diferencia, '+24,00 €');
  assert.equal(difference.hechos_nota.umbral, '2,0 % o 5,00 €');

  const noOrder = await comparar(t, 'gen-9003.pdf', invoice(
    '9003', 'Papelera Surcalma', '100 cajas de archivo', 70,
  ));
  assert.equal(noOrder.estado, 'sin_pedido');
  assert.deepEqual([noOrder.esperado, noOrder.diferencia], [null, null]);
  assert.deepEqual(noOrder.hechos_nota.pedidos_del_proveedor, ['P-004']);

  const unknown = await comparar(t, 'gen-9004.pdf', invoice(
    '9004', 'Talleres Bermejal', 'reparación de la guillotina', 150,
  ));
  assert.equal(unknown.estado, 'proveedor_desconocido');
  assert.deepEqual(unknown.hechos_nota.proveedores_conocidos, [
    'Cartonajes del Norte', 'Imprenta Sol', 'Papelera Surcalma',
  ]);

  const incoherent = await comparar(t, 'gen-9006.pdf', {
    ...invoice('9006', 'Cartonajes del Norte', '100 cajas de cartón para envíos', 95),
    total: 120,
  });
  assert.deepEqual(
    [incoherent.esperado, incoherent.diferencia, incoherent.estado],
    [95, 0, 'importe_incoherente'],
  );
  assert.equal(incoherent.hechos_nota.total_esperado, '114,95 €');

  const duplicate = await comparar(
    t,
    'gen-9007b.pdf',
    invoice('9007', 'Imprenta Sol', '500 tarjetas de visita y 300 carteles', 170),
    [{
      nombre: 'gen-9007.pdf', clave: 'b'.repeat(64), vuelta: 'v-0', estado: 'terminado',
      resultado: { numero: '9007', proveedor: 'Imprenta Sol', estado: 'correcta' }, decision: null,
    }],
  );
  assert.deepEqual(
    [duplicate.estado, duplicate.esperado, duplicate.diferencia],
    ['duplicada', null, null],
  );
  assert.equal(duplicate.hechos_nota.copia_de, 'gen-9007.pdf');

  const unreadable = await comparar(t, 'gen-9008.pdf', { legible: false, motivo: 'El PDF está dañado.' });
  assert.deepEqual(
    [unreadable.numero, unreadable.proveedor, unreadable.base, unreadable.estado],
    ['9008', null, null, 'ilegible'],
  );
  assert.equal(unreadable.hechos_nota.motivo, 'El PDF está dañado.');

  const missing = await comparar(t, 'gen-9009.pdf', {
    legible: true, numero: '9009', proveedor: 'Imprenta Sol', base: null, total: 10,
  });
  assert.equal(missing.estado, 'ilegible');
  assert.equal(missing.hechos_nota.motivo, 'faltan campos: base');
});

test('comparar.py alone: the threshold at its edge, 2 % of the order or 5,00 €, whichever is passed', async (t) => {
  // The 60 never come near it (their differences are 10 %): here a difference just at it and just past it.
  const folletos = '2.000 folletos de la campaña de otoño';
  const state = async (base: number, pedidos?: string, concept = folletos) => {
    const r = await comparar(t, 'caso.pdf', invoice('9101', 'Imprenta Sol', concept, base), [], pedidos);
    return [r.diferencia, r.estado];
  };
  // P-001 is 240,00 €: 2 % is 4,80 €, under the 5,00 €.
  assert.deepEqual(await state(244.8), [4.8, 'correcta'], '2,0 % is still inside');
  assert.deepEqual(await state(244.9), [4.9, 'diferencia'], '2,04 % is past it, under 5,00 €');
  assert.deepEqual(await state(235.2), [-4.8, 'correcta'], 'the same below the order');
  // An order of 1.000,00 €: 5,00 € is 0,5 %, so the amount decides.
  const big = 'pedido,proveedor,concepto,cantidad,precio_unitario,base_esperada\nP-009,Imprenta Sol,1.000 libros de cuentas,1000,1.00,1000.00\n';
  assert.deepEqual(await state(1005, big, '1.000 libros de cuentas'), [5, 'correcta'], '5,00 € is still inside');
  assert.deepEqual(await state(1005.01, big, '1.000 libros de cuentas'), [5.01, 'diferencia'], '5,01 € is past it, at 0,5 %');
  assert.deepEqual(await state(994.99, big, '1.000 libros de cuentas'), [-5.01, 'diferencia'], 'the same below the order');
});

async function exportar(t: TestContext, rows: unknown[]) {
  const work = await tempDir(t, 'battuta-exportar-');
  await cp(join(FIXTURE, 'exportar.py'), join(work, 'exportar.py'));
  await writeFile(join(work, 'entrada.json'), JSON.stringify({
    vuelta: { id: 'v-1', fecha: '2026-11-19' }, anteriores: { filas: rows.length, omitidas: 0 },
  }));
  await writeFile(join(work, 'anteriores.jsonl'), rows.map((row) => JSON.stringify(row)).join('\n'));
  await runPython(['exportar.py'], work);
  return {
    salida: JSON.parse(await readFile(join(work, 'salida.json'), 'utf8')) as Record<string, any>,
    sheet: (await readFile(join(work, 'salida', 'facturas-revisadas.csv'), 'utf8')).trimEnd().split('\n'),
    report: await readFile(join(work, 'salida', 'informes', 'informe-2026-11-19.md'), 'utf8'),
  };
}

const row = (
  name: string, number: string, provider: string, base: number, expected: number | null,
  difference: number | null, state: string, decision: { salida: string } | null = null,
  status = 'terminado',
) => ({
  nombre: name, clave: createHash('sha256').update(name).digest('hex'), vuelta: 'v-1',
  estado: status,
  resultado: { numero: number, proveedor: provider, base, esperado: expected, estado: state, diferencia: difference },
  decision,
});

test('exportar.py alone: the sheet is rebuilt and the report counts the run', async (t) => {
  const first = await exportar(t, [
    row('gen-9001.pdf', '9001', 'Imprenta Sol', 240, 240, 0, 'correcta'),
    row('gen-9002.pdf', '9002', 'Imprenta Sol', 264, 240, 24, 'diferencia', { salida: 'aceptar_diferencia' }),
    row('gen-9003.pdf', '9003', 'Papelera Surcalma', 70, null, null, 'sin_pedido', null, 'esperando'),
  ]);
  assert.deepEqual(first.sheet, [
    'vuelta,nombre,clave,numero,proveedor,base,esperado,diferencia,estado,decision',
    `${'v-1'},gen-9001.pdf,${createHash('sha256').update('gen-9001.pdf').digest('hex')},`
      + '9001,Imprenta Sol,240.00,240.00,0.00,correcta,',
    `v-1,gen-9002.pdf,${createHash('sha256').update('gen-9002.pdf').digest('hex')},`
      + '9002,Imprenta Sol,264.00,240.00,24.00,diferencia,aceptar_diferencia',
    `v-1,gen-9003.pdf,${createHash('sha256').update('gen-9003.pdf').digest('hex')},`
      + '9003,Papelera Surcalma,70.00,,,sin_pedido,',
  ]);
  assert.match(first.report, /3 facturas · 1 correctas · 2 excepciones/);
  assert.match(first.report, /Riesgo detectado\*\* 24,00 €/);
  assert.match(first.report, /Esperando tu decisión\*\* 1 · \*\*Decididas\*\* 1/);
  assert.match(first.report, /Battuta no envía nada/);
  assert.deepEqual(first.salida, {
    filas: 3, de_la_vuelta: 3, decididas: 1,
    hoja: 'facturas-revisadas.csv', informe: 'informes/informe-2026-11-19.md',
  });

  const rebuilt = await exportar(t, [
    row('gen-9001.pdf', '9001', 'Imprenta Sol', 240, 240, 0, 'correcta'),
    row('gen-9002.pdf', '9002', 'Imprenta Sol', 264, 240, 24, 'diferencia', { salida: 'rechazar' }),
  ]);
  assert.equal(rebuilt.sheet.length, 3, 'header and two rows: the sheet is rebuilt, not appended');
  assert.match(rebuilt.sheet[2]!, /rechazar$/);

  const empty = await exportar(t, []);
  assert.equal(empty.sheet.length, 1, 'only the header');
  assert.match(empty.report, /0 facturas · 0 correctas · 0 excepciones/);
  assert.deepEqual(empty.salida.filas, 0);
});

// ---------------------------------------------------------------------------------------------
// The fixtures: the 60 examples, their data, their generator
// ---------------------------------------------------------------------------------------------

const realData = [
  ['a NIF or CIF', /\b(?:\d{8}[A-Za-z]|[XYZxyz]\d{7}[A-Za-z]|[ABCDEFGHJNPQRSUVWabcdefghjnpqrsuvw]\d{7}[A-Za-z0-9])\b/],
  ['a postal code', /\b(?:0[1-9]|[1-4]\d|5[0-2])\d{3}\b/],
  ['an email', /[\w.+-]+@[\w-]+(?:\.[\w-]+)+/],
  ['a phone', /(?:\+34[\s.-]?)?(?:[6789]\d{2}[\s.-]\d{2}[\s.-]\d{2}[\s.-]\d{2}|[6789]\d{8})\b/],
  ['an IBAN', /\b[A-Z]{2}\d{2}(?:[ ]?[A-Z0-9]{4}){2,7}[ ]?[A-Z0-9]{0,2}\b/],
  ['the old name «Talleres Ruiz»', /\bTalleres Ruiz\b/],
  ['the old name «Papelera Sur»', /\bPapelera Sur\b/],
] as const;
const machinePath = /\/Users\/|\/home\/|[A-Za-z]:\\/;
const otherMetadata = ['Author', 'Creator', 'Producer', 'Subject', 'Keywords', 'CreationDate', 'ModDate', 'Trapped'];

let pdfjs: Awaited<ReturnType<typeof getResolvedPDFJS>> | undefined;

async function pdfInfo(bytes: Buffer): Promise<{ info: Record<string, unknown>; metadata: unknown } | null> {
  const { getDocument } = (pdfjs ??= await getResolvedPDFJS());
  const task = getDocument({
    data: new Uint8Array(bytes), isEvalSupported: false, verbosity: 0,
  } as Parameters<typeof getDocument>[0]);
  try {
    const document = await task.promise;
    const got = await document.getMetadata();
    return { info: got.info as Record<string, unknown>, metadata: got.metadata };
  } catch {
    return null;
  } finally {
    await task.destroy().catch(() => {});
  }
}

test('the 60 examples carry no real data and only the title as metadata', async (t) => {
  const names = (await readdir(CASES)).filter((name) => name.endsWith('.pdf')).sort();
  assert.equal(names.length, 60);
  let readable = 0;
  for (const name of names) {
    const bytes = await readFile(join(CASES, name));
    const digits = name.replace(/\D/g, '');
    let text = '';
    try {
      text = (await pdfText(bytes, 1)).text;
      readable++;
    } catch {
      // One of the six damaged invoices: no text to read.
    }
    const raw = bytes.toString('latin1');
    for (const [what, pattern] of realData) {
      assert.doesNotMatch(text, pattern, `${name} carries ${what}`);
    }
    assert.doesNotMatch(raw, machinePath, `${name} carries a path from a machine`);
    assert.doesNotMatch(raw, /\/Author|\/Creator|\/Producer|\/CreationDate|\/ModDate|\/Subject|\/Keywords|xmpmeta/,
      `${name} carries metadata that is not the title`);

    const got = await pdfInfo(bytes);
    if (!got) {
      assert.equal(text, '', `${name} has no text and no metadata`);
      continue;
    }
    assert.equal(got.info.Title, `Factura ${digits}`, `${name} carries its title`);
    for (const key of otherMetadata) {
      assert.ok(got.info[key] === undefined || got.info[key] === null || got.info[key] === '',
        `${name} carries ${key}`);
    }
    for (const value of Object.values(got.info)) {
      if (typeof value === 'string') assert.doesNotMatch(value, machinePath, `${name} carries a path`);
    }
    assert.equal(got.metadata, null, `${name} carries no XMP metadata`);
    assert.match(text, /^\[page 1\]\nFactura \d+\n/, `${name} has its text`);
  }
  assert.equal(readable, 54, 'the six damaged invoices have no text');
});

function expectedDistribution(cases: Record<string, { estado: string; diferencia: number | null }>) {
  const counts: Record<string, number> = {};
  let risk = 0;
  for (const one of Object.values(cases)) {
    counts[one.estado] = (counts[one.estado] ?? 0) + 1;
    if (one.estado === 'diferencia' && one.diferencia !== null) risk += Math.abs(one.diferencia);
  }
  return { counts, risk: Math.round(risk * 100) / 100 };
}

test('the generator gives the 60 examples again, byte for byte', async (t) => {
  const out = await tempDir(t, 'battuta-generator-');
  const cases = join(out, 'casos');
  const csv = join(out, 'esperado.csv');
  await runPython([join(FIXTURE, 'generar.py'), '--out', cases, '--esperado', csv], FIXTURE);

  const generated = (await readdir(cases)).sort();
  const committed = (await readdir(CASES)).sort();
  assert.deepEqual(generated, committed, 'the same names');
  const hashes = new Set<string>();
  for (const name of committed) {
    const first = await readFile(join(cases, name));
    const second = await readFile(join(CASES, name));
    assert.ok(first.equals(second), `${name} is the same, byte for byte`);
    hashes.add(createHash('sha256').update(first).digest('hex'));
  }
  assert.equal(hashes.size, 60, 'the duplicates are different files, not copies');

  // Run again over the folder it just filled, as `generar.py` alone does over ejemplos/casos/:
  // the copies keep their names (no gen-9007c.pdf next to gen-9007b.pdf) and the bytes stay.
  await runPython([join(FIXTURE, 'generar.py'), '--out', cases, '--esperado', csv], FIXTURE);
  assert.deepEqual((await readdir(cases)).sort(), committed, 'the same 60 names on a second run');
  for (const name of committed) {
    assert.ok((await readFile(join(cases, name))).equals(await readFile(join(CASES, name))), `${name} again`);
  }

  const expected = JSON.parse(await readFile(join(FIXTURE, 'ejemplos', 'esperado.json'), 'utf8')) as {
    fecha: string; tolerancia: number;
    casos: Record<string, { numero: string; proveedor: string | null; base: number | null; esperado: number | null; estado: string; diferencia: number | null }>;
  };
  const lines = (await readFile(csv, 'utf8')).trimEnd().split('\n');
  assert.equal(lines[0], 'fichero,escenario,estado_esperado,base,esperado,diferencia_esperada');
  assert.equal(lines.length, 61, 'header and 60 rows');
  for (const line of lines.slice(1)) {
    const [file, scenario, state, base, expectedBase, difference] = line.split(',');
    const name = basename(file!);
    const answer = expected.casos[name]!;
    assert.ok(answer, `${name} has its answer`);
    assert.ok(scenario);
    assert.equal(state, answer.estado, name);
    assert.equal(base, answer.base === null ? '' : answer.base.toFixed(2), name);
    assert.equal(expectedBase, answer.esperado === null ? '' : answer.esperado.toFixed(2), name);
    assert.equal(difference, answer.diferencia === null ? '' : answer.diferencia.toFixed(2), name);
  }

  const { counts, risk } = expectedDistribution(expected.casos);
  assert.deepEqual(counts, {
    correcta: 24, diferencia: 6, sin_pedido: 6, proveedor_desconocido: 6,
    importe_incoherente: 6, duplicada: 6, ilegible: 6,
  });
  assert.equal(risk, 144, 'six differences of 24,00 €');
});

// ---------------------------------------------------------------------------------------------
// The demo of the piece: the P2 engine with the 60 examples and a fake model
// ---------------------------------------------------------------------------------------------

test('demo: the engine gives «60 de 60», with 36 approvals and the 60 examples', async (t) => {
  const flow = await projectWithFlow(t);
  const examples = await loadExamples(flow);
  assert.ok(examples.ok, examples.ok ? '' : JSON.stringify(examples.errors));
  const report = await runTrial({
    flow, examples: examples.examples, python: pythonStep, ai: fakeModel, model: () => 'fake/model',
  });
  t.diagnostic(`${report.passed} de ${report.total} · ${report.approvals} pedirían tu decisión · ${report.cost.usd.toFixed(3)} $`);
  assert.equal(`${report.passed} de ${report.total}`, '60 de 60', JSON.stringify(report.failures));
  assert.equal(report.approvals, 36);
  assert.deepEqual(report.runSteps, [{ id: 'exportar', ok: true }]);
  assert.deepEqual(report.cost, { usd: 96 * COST, unknown: false }, '60 reads and 36 notes');
  assert.match(report.fingerprints.flow, /^[0-9a-f]{64}$/);
  assert.match(report.fingerprints.examples, /^[0-9a-f]{64}$/);
});
