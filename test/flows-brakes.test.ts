import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { chmod, mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  MemoryLedger, OPEN_LIMITS, checkChoice, formulaProblem, indexProblem, leaveOpen, libraryIndexes, librariesView, openOutputsProblem, packageProblem, parseDefinition,
  xmlPartProblem, zipPartsProblem, type FlowDefinition, type OutputAllow,
} from '../src/core/flows/index.ts';
import { zipFiles } from '../src/system/zip-write.ts';

/**
 * «Flujos, tanda 2», the brakes as options: on by default, each turned off by the person for one
 * routine. Any formula (and what a document fetches from outside), documents with macros and files
 * that run, no tops, and libraries from another index than PyPI. What a brake off lets through, what
 * it never lets through (the other brake's), and the hint a refusal gives when a brake the person can
 * turn off is what stopped it.
 */

async function temp(t: TestContext): Promise<string> {
  const dir = await realpath(await mkdtemp(join(tmpdir(), 'battuta-brakes-')));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

const XLSX_NS = 'xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"';
const sheet = (formula: string) => `<worksheet ${XLSX_NS}><sheetData><row><c r="A1"><f>${formula}</f><v>1</v></c></row></sheetData></worksheet>`;
const xlsx = (formula: string) => zipFiles([
  { name: '[Content_Types].xml', data: Buffer.from('<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>') },
  { name: 'xl/worksheets/sheet1.xml', data: Buffer.from(sheet(formula)) },
]);
const FORMULAS: OutputAllow = { anyFormula: true };
const RUNNABLE: OutputAllow = { runnable: true };
const BOTH: OutputAllow = { anyFormula: true, runnable: true };

test('any formula: every function and another workbook pass; a call to another program only with the other brake off', () => {
  for (const f of ['INDIRECT("A1")', '_xlfn.WEBSERVICE("http://x")', '[1]Hoja1!A1', "'[otro.xlsx]Hoja 1'!A1", 'HYPERLINK("http://x","y")']) {
    assert.ok(formulaProblem(f), `${f}: refused with the brake on`);
    assert.equal(formulaProblem(f, FORMULAS), null, `${f}: through with any formula`);
    assert.ok(formulaProblem(f, RUNNABLE), `${f}: the other brake does not let it through`);
  }
  // DDE calls another program: «cualquier fórmula» is not enough.
  for (const f of ["cmd|' /C calc'!A0", "'cmd'|'calc'!A1"]) {
    assert.match(formulaProblem(f, FORMULAS) ?? '', /DDE/, f);
    assert.equal(formulaProblem(f, BOTH), null, f);
  }
  // A quote or a bracket that could hide that call still stops it while DDE is refused.
  assert.match(formulaProblem('Tabla1[a"b]&EXEC("calc")&Tabla1[a"b]', FORMULAS) ?? '', /quote/);
  assert.match(formulaProblem('Tabla1[WEBSERVICE(B1)', FORMULAS) ?? '', /bracket/);
  assert.equal(formulaProblem('Tabla1[a"b]&EXEC("calc")&Tabla1[a"b]', BOTH), null);
});

test('macros and files that run: names, the permission to run, macro parts; what fetches from outside only with any formula', () => {
  const file = (path: string, exec = false) => ({ path, kind: 'file' as const, size: 10, ...(exec ? { exec: true } : {}) });
  for (const name of ['x.exe', 'abrir.command', 'hoja.xlsm', 'x.bat']) {
    assert.match(openOutputsProblem([file(name)], OPEN_LIMITS) ?? '', /runs when it is opened/, name);
    assert.equal(openOutputsProblem([file(name)], OPEN_LIMITS, RUNNABLE), null, name);
    assert.ok(openOutputsProblem([file(name)], OPEN_LIMITS, FORMULAS), `${name}: any formula does not let it through`);
  }
  assert.equal(openOutputsProblem([file('informe', true)], OPEN_LIMITS, RUNNABLE), null);
  // What is never a brake to turn off: a link, something hidden, two names a disk joins.
  assert.match(openOutputsProblem([{ path: 'l', kind: 'link', size: 0 }], OPEN_LIMITS, BOTH) ?? '', /link/);
  assert.match(openOutputsProblem([file('.oculto')], OPEN_LIMITS, BOTH) ?? '', /hidden/);
  assert.match(openOutputsProblem([file('A.txt'), file('a.txt')], OPEN_LIMITS, BOTH) ?? '', /differ only/);

  assert.ok(zipPartsProblem(['word/vbaProject.bin'], FORMULAS));
  assert.equal(zipPartsProblem(['word/vbaProject.bin'], RUNNABLE), null);
  assert.ok(zipPartsProblem(['xl/externalLinks/externalLink1.xml'], RUNNABLE));
  assert.equal(zipPartsProblem(['xl/externalLinks/externalLink1.xml', 'xl/connections.xml'], FORMULAS), null);

  const rels = `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="r1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/attachedTemplate" Target="http://ejemplo.invalid/p.dotm" TargetMode="External"/></Relationships>`;
  assert.match(xmlPartProblem('word/_rels/settings.xml.rels', rels, RUNNABLE) ?? '', /from outside/);
  assert.equal(xmlPartProblem('word/_rels/settings.xml.rels', rels, FORMULAS), null);
  const ods = `<office:document-content xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0"><table:table-cell table:formula='of:=SUM([.A1:.A3])'/></office:document-content>`;
  assert.match(xmlPartProblem('content.xml', ods) ?? '', /values only/);
  assert.equal(xmlPartProblem('content.xml', ods, FORMULAS), null, 'OpenDocument with formulas');
  const word = (code: string) => `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:fldSimple w:instr="${code}"/></w:body></w:document>`;
  assert.match(xmlPartProblem('word/document.xml', word('DDEAUTO c:\\\\calc.exe'), FORMULAS) ?? '', /calls another program/);
  assert.equal(xmlPartProblem('word/document.xml', word('DDEAUTO c:\\\\calc.exe'), RUNNABLE), null);
  assert.match(xmlPartProblem('word/document.xml', word('INCLUDEPICTURE http://x/p.png'), RUNNABLE) ?? '', /fetches something/);
  assert.equal(xmlPartProblem('word/document.xml', word('INCLUDEPICTURE http://x/p.png'), FORMULAS), null);
  assert.match(xmlPartProblem('x.xml', '<externalLink><ddeLink ddeService="cmd"/></externalLink>', FORMULAS) ?? '', /DDE/);
  assert.equal(xmlPartProblem('x.xml', '<externalLink><ddeLink ddeService="cmd"/></externalLink>', RUNNABLE), null);
});

test('a program inside a document passes only with the brake of what runs off', async () => {
  const parts: Record<string, Buffer> = { '[Content_Types].xml': Buffer.from('<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>'), 'word/embeddings/x.bin': Buffer.from([0x4d, 0x5a, 0, 0]) };
  const read = async (n: string) => parts[n]!;
  assert.match(await packageProblem(Object.keys(parts), read) ?? '', /program/);
  assert.match(await packageProblem(Object.keys(parts), read, undefined, FORMULAS) ?? '', /program/);
  assert.equal(await packageProblem(Object.keys(parts), read, undefined, RUNNABLE), null);
});

async function work(t: TestContext, files: Record<string, string | Buffer>, exec: string[] = []) {
  const dir = await temp(t);
  await mkdir(join(dir, 'w', 'salida'), { recursive: true });
  for (const [rel, data] of Object.entries(files)) {
    await mkdir(join(dir, 'w', 'salida', ...rel.split('/').slice(0, -1)), { recursive: true });
    await writeFile(join(dir, 'w', 'salida', ...rel.split('/')), data);
  }
  for (const rel of exec) await chmod(join(dir, 'w', 'salida', rel), 0o755);
  await mkdir(join(dir, 'aqui'));
  return { w: join(dir, 'w'), dest: join(dir, 'aqui') };
}
const leave = (x: { w: string; dest: string }, allow?: OutputAllow, limits?: { files?: number }) =>
  leaveOpen(x.w, { dest: { path: x.dest, ...(allow ? { allow } : {}), ...(limits ? { limits } : {}) }, stamp: '2026-12-11-0930', ledger: new MemoryLedger(), forbidden: [], deny: [] });

test('leaving for the person with a brake off: it lands; with it on, nothing does and the reason names that brake', async (t) => {
  const sheetWith = await work(t, { 'hoja.xlsx': xlsx('INDIRECT("A1")'), 'hoja.csv': 'a\n=1+1\n' });
  assert.match(await leave(sheetWith) ?? '', /INDIRECT.*brake the person can turn off.*«allow any formula»/);
  assert.deepEqual(await readdir(sheetWith.dest), []);
  assert.equal(await leave(sheetWith, FORMULAS), null);
  assert.deepEqual((await readdir(sheetWith.dest)).sort(), ['hoja-2026-12-11-0930.csv', 'hoja-2026-12-11-0930.xlsx']);
  assert.equal(await readFile(join(sheetWith.dest, 'hoja-2026-12-11-0930.csv'), 'utf8'), 'a\n=1+1\n', 'a CSV keeps its formulas with any formula');

  const macro = await work(t, { 'doc.docx': zipFiles([{ name: 'word/document.xml', data: Buffer.from('<w/>') }, { name: 'word/vbaProject.bin', data: Buffer.from('vba') }]), 'abrir.command': '#!/bin/sh\necho' }, process.platform === 'win32' ? [] : ['abrir.command']);
  assert.match(await leave(macro, FORMULAS) ?? '', /«allow documents with macros and files that run»/);
  assert.equal(await leave(macro, RUNNABLE), null);
  assert.equal((await readdir(macro.dest)).length, 2);

  // Both at once: the hint names both.
  const mixed = await work(t, { 'hoja.xlsx': xlsx('INDIRECT("A1")'), 'x.bat': 'echo' });
  assert.match(await leave(mixed) ?? '', /«allow any formula» and «allow documents with macros and files that run»/);

  // No tops: more files than any top, and the hint says the tops when they are what stopped it.
  const many = await work(t, Object.fromEntries(Array.from({ length: 120 }, (_, i) => [`p${i}.txt`, 'x'])));
  assert.match(await leave(many) ?? '', /more than 100 files.*no tops/);
  assert.equal(await leave(many, { noTops: true }), null);
  assert.equal((await readdir(many.dest)).length, 120);

  // What is no brake to turn off gives no hint: a link.
  const linked = await work(t, { 'a.txt': 'x' });
  if (process.platform !== 'win32') {
    const { symlink } = await import('node:fs/promises');
    await symlink('/etc/hosts', join(linked.w, 'salida', 'l'));
    const bad = await leave(linked, BOTH) ?? '';
    assert.match(bad, /link/);
    assert.doesNotMatch(bad, /brake the person/);
  }
});

test('a call to another program (DDE) is of the brake of what runs: with any formula only, a CSV or an OpenDocument file carrying one is still refused', async (t) => {
  // A CSV leaves without neutralizing with any formula, so each piece a spreadsheet reads as a formula is looked at.
  for (const cell of ["=cmd|' /C calc'!A0", "\"+cmd|' /C calc'!A0\"", "\"@SUM(1)+cmd|'/C calc'!A0\"", "\"nota;=cmd|'/C calc'!A0\"", '=DDE("cmd";"/C calc";"a")']) {
    const csv = await work(t, { 'datos.csv': `cliente,total\nAna,${cell}\n` });
    assert.match(await leave(csv, FORMULAS) ?? '', /calls another program \(DDE\).*«allow documents with macros and files that run»/, cell);
    assert.deepEqual(await readdir(csv.dest), [], cell);
    assert.equal(await leave(csv, BOTH), null, cell);
  }
  const plain = await work(t, { 'datos.csv': 'a,b\n=SUM(1;2),"=A1&""x|y"""\n-12.50,@nota\n' });
  assert.equal(await leave(plain, FORMULAS), null, 'other formulas, a bar inside a text, a negative number');
  // OpenDocument: any formula lets formulas through, never a call to another program.
  const ods = (f: string) => `<office:document-content xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0"><table:table-cell table:formula='${f.replaceAll("'", '&apos;')}'/></office:document-content>`;
  for (const f of ['of:=DDE("cmd";"/C calc";"a")', 'of:=ddeauto("cmd";"x";"a")', "msoxl:=cmd|' /C calc'!A0"]) {
    assert.match(xmlPartProblem('content.xml', ods(f), FORMULAS) ?? '', /calls another program \(DDE\)/, f);
    assert.equal(xmlPartProblem('content.xml', ods(f), BOTH), null, f);
  }
  for (const f of ['of:=SUM([.A1:.A3])', "of:=['Hoja 1'.A1]", 'of:=CONCATENATE("DDE(";"a|b")', "of:=['DDE(x)|y'.A1]"]) assert.equal(xmlPartProblem('content.xml', ods(f), FORMULAS), null, f);
});

const FILES = new Map([['flujo.json', ''], ['paso.py', '']]);
const WHEEL = 'a'.repeat(64);
const flow = (over: Record<string, unknown> = {}) => (parseDefinition(JSON.stringify({
  version: 1,
  entrada: { tipo: 'carpeta', explica: 'Los partes.' },
  salida: { explica: 'Un parte por cliente.' },
  casos: { nombre: { uno: 'cliente', varios: 'clientes' } },
  pasos: [{ id: 'paso', tipo: 'python', script: 'paso.py', explica: 'Deja el parte.' }],
  resultado: { total: 'paso.total' },
  ...over,
}), FILES) as { ok: true; definition: FlowDefinition }).definition;

test('what the person turns off is checked against the flow: brakes of what leaves only where it leaves files, another index required where it has one', async (t) => {
  const dir = await temp(t);
  await mkdir(join(dir, 'in'));
  await mkdir(join(dir, 'out'));
  const o = { forbidden: [], deny: [] };
  const sent = { inputs: { entrada: join(dir, 'in') }, output: join(dir, 'out') };
  const ok = await checkChoice(flow(), { ...sent, allow: { anyFormula: true, noTops: true } }, o);
  assert.deepEqual(ok.ok && ok.allow, { anyFormula: true, noTops: true });
  // Nothing turned off: nothing kept.
  const none = await checkChoice(flow(), sent, o);
  assert.ok(none.ok && !('allow' in none));
  // A flow that leaves nothing for the person has no brake of what leaves.
  const noOutput = flow({ salida: undefined, entrada: undefined, casos: { carpeta: 'x', patron: '*', nombre: { uno: 'a', varios: 'b' } } });
  assert.deepEqual(await checkChoice(noOutput, { allow: { runnable: true } }, o), { ok: false, code: 'flow-allow', reason: 'not-asked' });
  assert.deepEqual(await checkChoice(flow(), { ...sent, allow: { otherIndex: true } }, o), { ok: false, code: 'flow-allow', reason: 'not-asked' });
  // Another index: it cannot be installed without that brake off.
  const indexed = flow({ librerias: [{ nombre: 'propia', version: '1.0.0', indice: 'https://indice.ejemplo.invalid/simple/', wheels: { todas: WHEEL } }] });
  assert.deepEqual(await checkChoice(indexed, sent, o), { ok: false, code: 'flow-allow', reason: 'index' });
  const allowed = await checkChoice(indexed, { ...sent, allow: { otherIndex: true } }, o);
  assert.deepEqual(allowed.ok && allowed.allow, { otherIndex: true });
});

test('another index: an address without keys, shown on the card, each library still pinned by its fingerprint', () => {
  assert.equal(indexProblem('https://indice.ejemplo.invalid/simple/'), null);
  // Never this computer nor a cloud's metadata, in any spelling; a private network is written as any
  // other, and the setting «Los flujos pueden llegar a la red privada» decides whether it is reached.
  for (const at of ['http://localhost:8080/simple/', 'https://localhost/simple/', 'https://127.0.0.1/simple/', 'https://127.0.1.1/simple/', 'https://[::1]/simple/', 'https://[::ffff:127.0.0.1]/simple/', 'https://0.0.0.0/simple/', 'https://host.docker.internal/simple/', 'https://169.254.169.254/simple/', 'https://metadata.google.internal/simple/', 'http://10.0.0.5/simple/',
    // Link-local, as the code steps' proxy: never, whatever the setting; and in an IPv6's canonical spelling.
    'https://169.254.10.20/simple/', 'https://[fe80::1]/simple/', 'https://[::ffff:a9fe:a01]/simple/', 'https://[::ffff:7f00:1]/simple/', 'https://[0:0:0:0:0:0:0:1]/simple/']) {
    assert.ok(indexProblem(at), at);
  }
  for (const at of ['https://10.0.0.5/simple/', 'https://192.168.1.2/simple/', 'https://[fd00::1]/simple/', 'https://indice.oficina.internal/simple/']) assert.equal(indexProblem(at), null, at);
  assert.match(indexProblem('http://indice.ejemplo.invalid/simple/') ?? '', /https/);
  assert.match(indexProblem('https://ana:clave@indice.ejemplo.invalid/simple/') ?? '', /password/);
  assert.match(indexProblem('https://indice.ejemplo.invalid/simple/?token=x') ?? '', /query/);
  assert.match(indexProblem('https://pypi.org/simple/') ?? '', /default/);
  assert.match(indexProblem('ftp://x/') ?? '', /https/);
  const bad = parseDefinition(JSON.stringify({ version: 1, entrada: { tipo: 'carpeta', explica: 'x' }, casos: { nombre: { uno: 'a', varios: 'b' } }, pasos: [{ id: 'paso', tipo: 'python', script: 'paso.py', explica: 'x' }], resultado: { total: 'paso.total' }, librerias: [{ nombre: 'p', version: '1', indice: 'http://lejos.invalid/simple/', wheels: { todas: WHEEL } }] }), FILES);
  assert.equal(bad.ok, false);
  const libs = [
    { nombre: 'propia', version: '1.0.0', indice: 'https://indice.ejemplo.invalid/simple/', wheels: { todas: WHEEL } },
    { nombre: 'otra', version: '2.0.0', indice: 'https://indice.ejemplo.invalid/simple/', wheels: { todas: WHEEL } },
    { nombre: 'openpyxl', version: '3.1.5', wheels: { todas: WHEEL } },
  ];
  assert.deepEqual(libraryIndexes(libs), ['https://indice.ejemplo.invalid/simple/']);
  assert.deepEqual(librariesView(libs).map((l) => l.index ?? 'PyPI'), ['https://indice.ejemplo.invalid/simple/', 'https://indice.ejemplo.invalid/simple/', 'PyPI']);
});
