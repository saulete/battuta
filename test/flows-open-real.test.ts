import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { copyFile, mkdir, mkdtemp, readFile, readdir, realpath, rename, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { leaveOpen, MemoryLedger, type OutputAllow } from '../src/core/flows/index.ts';
import { battutaPython } from './support/python.ts';

/**
 * «Flujos, segunda parte», A0, the brake on what a step leaves against real files: Word, PowerPoint
 * and Excel written by python-docx, python-pptx, openpyxl, XlsxWriter and pandas (with tables,
 * charts, pictures, notes, and a workbook inside a presentation's chart), not packages written by
 * hand. The libraries are installed once with Battuta's Python into the system's temporary folder;
 * without network the test says so and is skipped.
 */

const run = promisify(execFile);
const PINS = ['python-docx==1.1.2', 'python-pptx==1.0.2', 'openpyxl==3.1.5', 'XlsxWriter==3.2.0', 'pandas==2.2.3'];
const LIBS = join(tmpdir(), `battuta-test-office-libs-${PINS.join('-').replace(/[^a-zA-Z0-9.-]/g, '')}`.slice(0, 120));

/** What pip says when the network is missing or does not answer: name resolution, connection, timeouts, a proxy. */
const NETWORK = /NewConnectionError|Failed to establish a new connection|Temporary failure in name resolution|nodename nor servname|Name or service not known|getaddrinfo failed|Network is unreachable|Connection refused|ConnectTimeoutError|Read timed out|ProxyError/i;

/** The modules the fixture imports: the cache is good only if Battuta's Python finds them all in it. */
const MODULES = ['docx.shared', 'pptx.chart.data', 'pptx.enum.chart', 'pptx.util', 'openpyxl.chart', 'openpyxl.drawing.image', 'openpyxl.worksheet.table', 'xlsxwriter', 'pandas'];

/** Battuta's Python run with these arguments and these variables more. */
type Py = (args: string[], env: Record<string, string>, timeout: number) => Promise<{ stdout: string; stderr: string }>;

/** The first module of the fixture Battuta's Python cannot import from the cache, or null when all are there. */
async function missingModule(py: Py): Promise<string | null> {
  const probe = `import importlib, sys\nfor m in ${JSON.stringify(MODULES)}:\n    try: importlib.import_module(m)\n    except Exception: print(m); sys.exit(0)`;
  try {
    const { stdout } = await py(['-c', probe], { PYTHONPATH: LIBS }, 120_000);
    return stdout.trim() || null;
  } catch (e) {
    return `the probe itself (${(e as Error).message.slice(0, 120)})`;
  }
}

async function officeFiles(t: TestContext): Promise<string | null> {
  const python = await battutaPython();
  if (!python) { t.skip('Battuta\'s Python could not be had here'); return null; }
  // Each run holds the tree (a check that finds it changed waits for it), and leaves no bytecode in it:
  // Windows lets a program write in a folder without its write bit, and the next check would find a file more.
  const py: Py = (args, env, timeout) => python.use((exe) => run(exe, ['-B', ...args], { env: { ...process.env, PYTHONDONTWRITEBYTECODE: '1', ...env }, timeout }));
  // The cache lives in the system's temporary folder, which the system may empty in part: a folder
  // that is there is not enough, the modules must import. A cache that does not is installed again.
  if (await missingModule(py)) {
    await rm(LIBS, { recursive: true, force: true });
    const part = `${LIBS}.${process.pid}.part`;
    try {
      await py(['-m', 'pip', 'install', '-q', '--disable-pip-version-check', '--only-binary', ':all:', '--target', part, ...PINS], {}, 240_000);
      await rename(part, LIBS).catch(async () => { await rm(part, { recursive: true, force: true }); });
    } catch (e) {
      await rm(part, { recursive: true, force: true });
      // Only a network that is not there (or does not answer in time) skips: any other pip failure is
      // a failure of the test, with what pip said.
      const err = e as Error & { stderr?: string; stdout?: string; killed?: boolean };
      const said = `${err.stderr ?? ''}\n${err.stdout ?? ''}\n${err.message}`;
      if (err.killed || NETWORK.test(said)) {
        t.skip(`the Office libraries could not be installed without network: ${said.trim().slice(0, 200)}`);
        return null;
      }
      assert.fail(`pip could not install the Office libraries:\n${said.trim()}`);
    }
    const still = await missingModule(py);
    assert.equal(still, null, `Battuta's Python cannot import ${still} from the Office libraries just installed in ${LIBS}`);
  }
  const out = await realpath(await mkdtemp(join(tmpdir(), 'battuta-office-')));
  t.after(() => rm(out, { recursive: true, force: true }));
  await py([join(import.meta.dirname, 'fixtures', 'office-real.py'), out], { PYTHONPATH: LIBS }, 120_000);
  return out;
}

/** What the brake says of one file left alone in salida/ (a trial: nothing is written). */
async function brake(out: string, file: string): Promise<string | null> {
  const work = await mkdtemp(join(out, 'w-'));
  await mkdir(join(work, 'salida'));
  await copyFile(file, join(work, 'salida', file.split(/[\\/]/).pop()!));
  return leaveOpen(work, { dest: null, stamp: '2026-12-10-0930', ledger: null, forbidden: [], deny: [] });
}

test('real Office files leave: Word, PowerPoint with a chart and a picture, Excel with a table, a chart, a picture and a note, pandas', { timeout: 300_000 }, async (t) => {
  const out = await officeFiles(t);
  if (!out) return;
  const names = (await readdir(join(out, 'pasan'))).sort();
  assert.deepEqual(names, ['openpyxl.xlsx', 'pandas-openpyxl.xlsx', 'pandas-xlsxwriter.xlsx', 'presentacion.pptx', 'word.docx', 'xlsxwriter.xlsx']);
  for (const n of names) assert.equal(await brake(out, join(out, 'pasan', n)), null, n);
  // A column with a double quote in its name, as openpyxl writes it, hiding a function behind it.
  for (const n of ['tabla-comilla-0.xlsx', 'tabla-comilla-1.xlsx', 'tabla-comilla-2.xlsx']) {
    assert.match(await brake(out, join(out, 'no', n)) ?? '', /quote inside a table's brackets/, n);
  }
  // The workbook inside a presentation's chart is looked at with the same brakes.
  assert.match(await brake(out, join(out, 'no', 'grafico-con-webservice.pptx')) ?? '', /Microsoft_Excel_Sheet1\.xlsx.*WEBSERVICE/);
});

test('real files the brakes stop leave once the person turns that brake off, and only that one', { timeout: 300_000 }, async (t) => {
  const out = await officeFiles(t);
  if (!out) return;
  const leave = async (file: string, allow?: OutputAllow) => {
    const work = await mkdtemp(join(out, 'w-'));
    await mkdir(join(work, 'salida'));
    const dest = await mkdtemp(join(out, 'd-'));
    await copyFile(file, join(work, 'salida', file.split(/[\\/]/).pop()!));
    const bad = await leaveOpen(work, { dest: { path: dest, ...(allow ? { allow } : {}) }, stamp: '2026-12-11-0930', ledger: new MemoryLedger(), forbidden: [], deny: [] });
    return { bad, dest };
  };
  const formulas = join(out, 'frenos', 'formulas.xlsx');
  // With every brake on it is refused, and the reason names the brake the person can turn off.
  assert.match((await leave(formulas)).bad ?? '', /INDIRECT.*«allow any formula»/);
  assert.match((await leave(formulas, { runnable: true })).bad ?? '', /INDIRECT/, 'the other brake does not let it through');
  const passed = await leave(formulas, { anyFormula: true });
  assert.equal(passed.bad, null);
  assert.deepEqual(await readdir(passed.dest), ['formulas-2026-12-11-0930.xlsx']);
  // A CSV keeps its formulas only with that brake off; with it on, they leave as text.
  const csv = join(out, 'frenos', 'totales.csv');
  const kept = await leave(csv, { anyFormula: true });
  assert.equal(await readFile(join(kept.dest, 'totales-2026-12-11-0930.csv'), 'utf8'), await readFile(csv, 'utf8'));
  const neutral = await leave(csv);
  assert.match(await readFile(join(neutral.dest, 'totales-2026-12-11-0930.csv'), 'utf8'), /'=SUM\(1,2\)/);
  // A call to another program (DDE), from pandas and openpyxl: any formula is not enough, in a CSV either.
  for (const n of ['dde.csv', 'dde.xlsx']) {
    assert.match((await leave(join(out, 'frenos', n), { anyFormula: true })).bad ?? '', /calls another program \(DDE\).*«allow documents with macros and files that run»/, n);
    assert.equal((await leave(join(out, 'frenos', n), { anyFormula: true, runnable: true })).bad, null, n);
  }
  assert.match(await readFile(join((await leave(join(out, 'frenos', 'dde.csv'))).dest, 'dde-2026-12-11-0930.csv'), 'utf8'), /'=cmd/, 'with every brake on it leaves as text');
  // The workbook inside a chart with WEBSERVICE: through with any formula.
  assert.equal((await leave(join(out, 'no', 'grafico-con-webservice.pptx'), { anyFormula: true })).bad, null);
  // A quote inside a table's brackets could still hide a call to another program: only with both brakes off.
  assert.match((await leave(join(out, 'no', 'tabla-comilla-1.xlsx'), { anyFormula: true })).bad ?? '', /quote inside a table's brackets/);
  assert.equal((await leave(join(out, 'no', 'tabla-comilla-1.xlsx'), { anyFormula: true, runnable: true })).bad, null);
});

test('«Probar» from the card: a real file a brake stops passes the trial once the card has that brake off, and nothing is written', { timeout: 300_000 }, async (t) => {
  const out = await officeFiles(t);
  if (!out) return;
  const work = await mkdtemp(join(out, 'w-'));
  await mkdir(join(work, 'salida'));
  await copyFile(join(out, 'frenos', 'formulas.xlsx'), join(work, 'salida', 'formulas.xlsx'));
  const trial = (brakes?: { allow: OutputAllow }) => leaveOpen(work, { dest: null, ...(brakes ? { brakes } : {}), stamp: '2026-12-11-0930', ledger: null, forbidden: [], deny: [] });
  assert.match(await trial() ?? '', /INDIRECT.*«allow any formula»/);
  assert.match(await trial({ allow: { runnable: true } }) ?? '', /INDIRECT/);
  assert.equal(await trial({ allow: { anyFormula: true } }), null);
  assert.deepEqual(await readdir(work), ['salida']);
});
