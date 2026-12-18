import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, readFile, readdir, realpath, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { badName, destination, exportFileTool, type ExportFileDeps } from '../src/core/export-file.ts';
import { ExportedFiles } from '../src/core/exported-files.ts';
import { Exporter } from '../src/system/export/exporter.ts';
import { openPackage } from '../src/shared/office/package.ts';
import { readXlsx } from '../src/shared/office/xlsx.ts';
import { readDocx } from '../src/shared/office/docx.ts';
import { shownFileOf } from '../src/shared/show-file.ts';
import type { KeptResult } from '../src/core/show-file.ts';
import { createApp } from '../src/wiring.ts';
import { FakeEngine } from '../src/engine/fake.ts';
import { checkPackage } from './ooxml-check.ts';
import { tempDir } from './helpers.ts';
import { until } from './until.ts';

/** Limits for a busy machine, within the runner's 120 s per test. */
const SLOW_MACHINE = { timeMs: 90_000, startMs: 20_000 };

const u8 = (b: Buffer) => new Uint8Array(b.buffer, b.byteOffset, b.byteLength);

/** A tool on a temporary folder, with what it handed over and sent to the trash recorded. */
async function setup(o: { mode?: string; kept?: KeptResult } = {}) {
  const t = await tempDir();
  const cwd = await realpath(await mkdir(join(t.dir, 'p'), { recursive: true }).then(() => join(t.dir, 'p')));
  // A big conversion can take more than its 30 s on a busy machine; what is tested here is not that.
  const exporter = new Exporter(SLOW_MACHINE);
  const registry = new ExportedFiles({ file: join(t.dir, 'home', 'exported-files.json') });
  await registry.load();
  const delivered: string[] = [];
  const trashed: string[] = [];
  const deps: ExportFileDeps = {
    where: () => ({ cwd, projectPath: cwd, permissionMode: o.mode ?? 'default' }),
    forbidden: [join(cwd, 'privado')],
    exporter, registry, trashDir: join(t.dir, 'home', 'trash', 'files'),
    toTrash: async (abs) => { trashed.push(abs); const { rm } = await import('node:fs/promises'); await rm(abs); },
    deliver: async (x) => { delivered.push(x.abs); return o.kept ?? 'kept'; },
  };
  const tool = exportFileTool(deps);
  const run = async (input: Record<string, unknown>) => { const r = await tool.run(input); return typeof r === 'string' ? { ok: true, text: r } : { ok: false, text: r.text }; };
  return { ...t, cwd, run, delivered, trashed, registry, cleanup: async () => { await exporter.stop(); await t.cleanup(); } };
}

const THREE = [
  { name: 'Ventas', rows: [['Mes', 'Importe', 'Fecha'], ['enero', 1200.5, { date: '2026-01-31' }], ['febrero', 980, { date: '2026-02-28' }], ['Total', { formula: '=SUM(B2:B3)' }, null]] },
  { name: 'Gastos', rows: [['Concepto', 'Importe'], ['alquiler', 500], ['=1+1 es texto', 20], ['Total', { formula: 'sum(b2:b3)' }]] },
  { name: 'Resumen', rows: [['Ventas', { formula: 'Ventas!B4' }], ['Gastos', { formula: '=Gastos!B4' }], ['Margen', { formula: '=B1-B2' }], ['Aprobado', true]] },
];

test('names and places export_file writes: the format\'s own extension, names every system takes, inside the folder', () => {
  const cwd = '/w/p';
  assert.deepEqual(destination('informe.docx', cwd, 'docx'), { ok: true, rel: 'informe.docx' });
  assert.deepEqual(destination('/w/p/salida/Informe Final.DOCX', cwd, 'docx'), { ok: true, rel: 'salida/Informe Final.DOCX' });
  for (const [p, f] of [['informe.sh', 'docx'], ['informe.docx.sh', 'docx'], ['.env', 'xlsx'], ['datos.xlsx', 'docx'], ['.docx', 'docx'], ['informe', 'xlsx'], ['informe.pdf', 'docx']] as const) assert.deepEqual(destination(p, cwd, f), { ok: false, error: 'extension' }, p);
  for (const p of ['CONIN$.docx', 'conout$.docx', 'CON.docx', 'nul.docx', 'com1.docx', 'LPT9.docx', 'Con .docx', 'a<b.docx', 'a:b.docx', 'a|b.docx', 'sub/AUX/x.docx', 'carpeta./x.docx', '.oculto.docx', 'a\u0001.docx']) assert.deepEqual(destination(p, cwd, 'docx'), { ok: false, error: 'name' }, p);
  for (const p of ['../x.docx', '/w/otro/x.docx', '/etc/x.docx', 'sub/../../x.docx']) assert.deepEqual(destination(p, cwd, 'docx'), { ok: false, error: 'outside' }, p);
  assert.equal(destination('', cwd, 'docx').ok, false);
  assert.equal(badName('console.docx'), false);
  assert.equal(badName('x'.repeat(256)), true);
});

test('export_file: an Excel with three sheets, numbers as numbers, text never a formula, formulas checked and recalculated on opening', async () => {
  const s = await setup();
  try {
    const r = await s.run({ format: 'xlsx', path: 'informes/cuentas.xlsx', caption: 'Cuentas de 2026', sheets: THREE });
    assert.ok(r.ok, r.text);
    assert.match(r.text, /^shown: v2 session file \d+ informes%2Fcuentas\.xlsx\nwhere: [^\n]*informes(?:%2F|%5C)cuentas\.xlsx\nWritten to /, 'a plain «kept» names no copy, and says where the file is');
    assert.match(r.text, /Its 5 formula\(s\) are calculated when the file is opened/);
    assert.match(r.text, /Battuta kept a copy in Entregables/);
    const file = join(s.cwd, 'informes', 'cuentas.xlsx');
    assert.deepEqual(s.delivered, [file]);
    const bytes = u8(await readFile(file));
    const checked = await checkPackage(bytes, 'xlsx', { formulas: true });
    assert.deepEqual(checked.problems, []);
    const wb = await readXlsx(openPackage(bytes));
    assert.deepEqual(wb.sheets.map((x) => x.name), ['Ventas', 'Gastos', 'Resumen']);
    const cells = async (i: number) => (await wb.read(i, 10)).rows.map((row) => row.cells.map((c) => (c ? `${c.v}${c.num ? '#' : ''}` : '')));
    assert.deepEqual(await cells(0), [['Mes', 'Importe', 'Fecha'], ['enero', '1200.5#', '2026-01-31#'], ['febrero', '980#', '2026-02-28#'], ['Total', '=SUM(B2:B3)']]);
    assert.deepEqual(await cells(1), [['Concepto', 'Importe'], ['alquiler', '500#'], ['=1+1 es texto', '20#'], ['Total', '=SUM(B2:B3)']]);
    assert.deepEqual(await cells(2), [['Ventas', "='Ventas'!B4"], ['Gastos', "='Gastos'!B4"], ['Margen', '=B1-B2'], ['Aprobado', 'TRUE']]);
    // The text that looks like a formula is a shared string, never <f>.
    assert.ok((await checked.pkg.text('xl/sharedStrings.xml'))!.text.includes('=1+1 es texto'));
    assert.equal(((await checked.pkg.text('xl/worksheets/sheet2.xml'))!.text.match(/<f>/g) ?? []).length, 1);
  } finally { await s.cleanup(); }
});

test('export_file names the copy Entregables kept on its second line, and only then', async () => {
  for (const [kept, copy] of [[{ kept: 'kept', id: 'rec-9' }, 'rec-9'], ['secret', undefined], ['off', undefined]] as const) {
    const s = await setup({ kept });
    try {
      const r = await s.run({ format: 'xlsx', path: 'a.xlsx', caption: 'x', sheets: [{ name: 'S', rows: [[1]] }] });
      assert.ok(r.ok, r.text);
      const lines = r.text.split('\n');
      assert.equal(lines[1], copy ? `copy: ${copy}` : lines[1]);
      if (!copy) assert.doesNotMatch(r.text, /^copy: /m);
      const card = shownFileOf({ kind: 'tool', id: 'e', name: 'mcp__battuta__export_file', input: { path: 'a.xlsx', caption: 'x' }, running: false, result: { text: r.text, isError: false } });
      assert.equal(card?.copyId, copy);
      if (copy) assert.match(r.text, /Battuta kept a copy in Entregables/);
    } finally { await s.cleanup(); }
  }
});

test('export_file: a refused formula, or one sheet too many, writes nothing and says what to change', async () => {
  const s = await setup();
  try {
    const r = await s.run({ format: 'xlsx', path: 'a.xlsx', caption: 'x', sheets: [{ name: 'S', rows: [[{ formula: 'HYPERLINK("http://x","y")' }, { formula: 'Otra!A1' }, { formula: 'SUM(A1;A2)' }]] }] });
    assert.equal(r.ok, false);
    assert.match(r.text, /«S»!A1: the function HYPERLINK is not allowed; «S»!B1: there is no sheet «Otra» in this workbook; «S»!C1: use a comma/);
    const many = await s.run({ format: 'xlsx', path: 'b.xlsx', caption: 'x', sheets: Array.from({ length: 51 }, (_, i) => ({ name: `S${i}`, rows: [[1]] })) });
    assert.equal(many.ok, false);
    assert.deepEqual(await readdir(s.cwd), []);
    assert.deepEqual(s.delivered, []);
  } finally { await s.cleanup(); }
});

test('export_file: Markdown to Word, CSV to Excel, from files of the folder; no PDF', async () => {
  const s = await setup();
  try {
    await writeFile(join(s.cwd, 'informe.md'), '# Informe\n\n- uno\n- dos\n');
    await writeFile(join(s.cwd, 'datos.csv'), 'a;b\n1,5;2\n');
    assert.ok((await s.run({ format: 'docx', path: 'informe.docx', caption: 'Informe', source: 'informe.md' })).ok);
    // By an absolute path inside the folder too.
    assert.ok((await s.run({ format: 'docx', path: 'informe-2.docx', caption: 'Informe', source: join(s.cwd, 'informe.md') })).ok);
    // PDF is not one of its formats.
    const pdf = await s.run({ format: 'pdf', path: 'informe.pdf', caption: 'Informe', source: 'informe.md' });
    assert.equal(pdf.ok, false);
    assert.match(pdf.text, /^Not written: format/);
    assert.ok((await s.run({ format: 'xlsx', path: 'datos.xlsx', caption: 'Datos', source: 'datos.csv' })).ok);
    const doc = await readDocx(openPackage(u8(await readFile(join(s.cwd, 'informe.docx')))));
    assert.equal(doc.blocks.filter((b) => b.kind === 'p' && b.marker).length, 2);
    const page = await (await readXlsx(openPackage(u8(await readFile(join(s.cwd, 'datos.xlsx')))))).read(0, 5);
    assert.equal(page.rows[1]!.cells[0]!.v, '1.5');
    // A source of another kind, one outside the folder, one missing, a format it does not convert to.
    assert.match((await s.run({ format: 'xlsx', path: 'x.xlsx', caption: 'x', source: 'informe.md' })).text, /converts Markdown/);
    assert.match((await s.run({ format: 'docx', path: 'y.docx', caption: 'x', source: '/etc/hosts.md' })).text, /^Not written: the source/);
    assert.match((await s.run({ format: 'docx', path: 'z.docx', caption: 'x', source: 'falta.md' })).text, /no file/);
    assert.match((await s.run({ format: 'docx', path: 'w.docx', caption: 'x', sheets: THREE })).text, /set `format` to xlsx/);
    assert.match((await s.run({ format: 'docx', path: 'v.docx', caption: 'x' })).text, /either `source`/);
  } finally { await s.cleanup(); }
});

test('export_file: never over a file it did not make; again over its own only while it is unchanged, the old one to the trash', async () => {
  const s = await setup();
  try {
    await writeFile(join(s.cwd, 'ajeno.xlsx'), 'del usuario');
    const sheets = [{ name: 'S', rows: [[1]] }];
    // Somebody else's file: refused with or without replace, and untouched.
    assert.match((await s.run({ format: 'xlsx', path: 'ajeno.xlsx', caption: 'x', sheets })).text, /already there/);
    assert.match((await s.run({ format: 'xlsx', path: 'ajeno.xlsx', caption: 'x', sheets, replace: true })).text, /not made by export_file/);
    assert.equal(await readFile(join(s.cwd, 'ajeno.xlsx'), 'utf8'), 'del usuario');
    // Its own: written again with replace, the earlier version sent to the trash.
    assert.ok((await s.run({ format: 'xlsx', path: 'propio.xlsx', caption: 'v1', sheets })).ok);
    assert.match((await s.run({ format: 'xlsx', path: 'propio.xlsx', caption: 'v2', sheets: [{ name: 'S', rows: [[2]] }] })).text, /already there/);
    const again = await s.run({ format: 'xlsx', path: 'propio.xlsx', caption: 'v2', sheets: [{ name: 'S', rows: [[2]] }], replace: true });
    assert.ok(again.ok, again.text);
    assert.match(again.text, /earlier version is in Battuta's trash/);
    assert.deepEqual(s.trashed, [join(s.cwd, 'propio.xlsx')]);
    const page = await (await readXlsx(openPackage(u8(await readFile(join(s.cwd, 'propio.xlsx')))))).read(0, 1);
    assert.equal(page.rows[0]!.cells[0]!.v, '2');
    // Changed by someone since: no longer the tool's to replace.
    await writeFile(join(s.cwd, 'propio.xlsx'), 'cambiado a mano');
    assert.match((await s.run({ format: 'xlsx', path: 'propio.xlsx', caption: 'v3', sheets, replace: true })).text, /changed since/);
    assert.equal(await readFile(join(s.cwd, 'propio.xlsx'), 'utf8'), 'cambiado a mano');
    // The list survives a restart (it is a file in the person's data folder).
    const later = new ExportedFiles({ file: join(s.dir, 'home', 'exported-files.json') });
    await later.load();
    assert.equal(later.owns(join(s.cwd, 'propio.xlsx'), u8(Buffer.from('cambiado a mano'))), false);
  } finally { await s.cleanup(); }
});

test('export_file: nothing through a folder linked out of the session\'s, in .git, in a forbidden folder, or in plan mode', async () => {
  const s = await setup();
  try {
    const outside = join(s.dir, 'fuera');
    await mkdir(outside, { recursive: true });
    await symlink(outside, join(s.cwd, 'enlace'), 'dir');
    await mkdir(join(s.cwd, '.git'), { recursive: true });
    await mkdir(join(s.cwd, 'privado'), { recursive: true });
    const sheets = [{ name: 'S', rows: [[1]] }];
    assert.match((await s.run({ format: 'xlsx', path: 'enlace/x.xlsx', caption: 'x', sheets })).text, /only inside this session's folder/);
    assert.match((await s.run({ format: 'xlsx', path: 'enlace/nueva/x.xlsx', caption: 'x', sheets })).text, /only inside this session's folder/);
    assert.match((await s.run({ format: 'xlsx', path: '.git/x.xlsx', caption: 'x', sheets })).text, /never written/);
    assert.match((await s.run({ format: 'xlsx', path: 'privado/x.xlsx', caption: 'x', sheets })).text, /never written/);
    // A link in the name itself is refused, even one to a file the tool made.
    assert.ok((await s.run({ format: 'xlsx', path: 'propio.xlsx', caption: 'x', sheets })).ok);
    await symlink(join(s.cwd, 'propio.xlsx'), join(s.cwd, 'alias.xlsx'));
    assert.match((await s.run({ format: 'xlsx', path: 'alias.xlsx', caption: 'x', sheets: [{ name: 'S', rows: [[9]] }], replace: true })).text, /already there/);
    assert.deepEqual(s.trashed, []);
    assert.deepEqual(await readdir(outside), []);
    assert.deepEqual(await readdir(join(s.cwd, '.git')), []);
    assert.deepEqual(s.delivered, [join(s.cwd, 'propio.xlsx')]);
  } finally { await s.cleanup(); }
  const plan = await setup({ mode: 'plan' });
  try {
    assert.match((await plan.run({ format: 'xlsx', path: 'x.xlsx', caption: 'x', sheets: [{ name: 'S', rows: [[1]] }] })).text, /plan mode/);
    assert.deepEqual(await readdir(plan.cwd), []);
  } finally { await plan.cleanup(); }
});

test('export_file in a session: the workbook is written, its card is in the chat and Entregables keeps it, with nothing installed', async () => {
  const { dir, cleanup } = await tempDir();
  const work = await realpath(await mkdir(join(dir, 'p'), { recursive: true }).then(() => join(dir, 'p')));
  const msg = 'prepara las cuentas';
  const engine = new FakeEngine({ turns: { [msg]: [{ exportFile: { format: 'xlsx', path: 'cuentas.xlsx', caption: 'Las cuentas de 2026', sheets: THREE } }, { text: 'Listo.' }] } });
  await mkdir(join(dir, 'claude', 'sessions'), { recursive: true });
  const home = join(dir, 'home');
  const app = await createApp({ env: { BATTUTA_HOME: home, CLAUDE_CONFIG_DIR: join(dir, 'claude'), PATH: process.env.PATH, LANG: 'en_US.UTF-8' }, port: 0, webRoot: dir, engine, exporter: SLOW_MACHINE });
  const base = `http://127.0.0.1:${app.port}`;
  try {
    const { code } = (await (await fetch(`${base}/api/open-code`, { method: 'POST', headers: { 'x-battuta-token': app.token, 'content-type': 'application/json' }, body: '{}' })).json()) as { code: string };
    const { session } = (await (await fetch(`${base}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code }) })).json()) as { session: string };
    const h = { 'x-battuta-session': session, 'content-type': 'application/json' };
    const post = (path: string, body: unknown) => fetch(`${base}${path}`, { method: 'POST', headers: h, body: JSON.stringify(body) });
    await post('/api/projects', { path: work });
    const { id } = (await (await post('/api/sessions', { cwd: work, text: msg, permissionMode: 'default' })).json()) as { id: string };
    type Row = { id: string; rel: string; caption: string | null; kept: boolean };
    let rows: Row[] = [];
    await until(async () => { rows = ((await (await fetch(`${base}/api/deliverables`, { headers: h })).json()) as { delivered: Row[] }).delivered; return rows.length > 0 && app.sessions.view(id)?.summary.state === 'idle'; });
    assert.deepEqual(rows.map((r) => [r.rel, r.caption, r.kept]), [['cuentas.xlsx', 'Las cuentas de 2026', true]]);
    const wb = await readXlsx(openPackage(u8(await readFile(join(work, 'cuentas.xlsx')))));
    assert.equal(wb.sheets.length, 3);
    // The chat draws it with show_file's card.
    const items = app.sessions.view(id)!.items;
    const card = items.map((it) => shownFileOf(it)).find(Boolean);
    assert.deepEqual(card && { path: card.path, caption: card.caption, target: card.target?.path }, { path: 'cuentas.xlsx', caption: 'Las cuentas de 2026', target: 'cuentas.xlsx' });
    assert.equal(card?.copyId, rows[0]!.id, 'the card names the copy Entregables kept');
    assert.ok(JSON.parse(await readFile(join(home, 'exported-files.json'), 'utf8')).files[join(work, 'cuentas.xlsx')]);
  } finally { await app.close(); await cleanup(); }
});

test('export_file in a session whose folder is reached through a link: delivered in Entregables, and replace goes through Battuta\'s trash', async () => {
  const { dir, cleanup } = await tempDir();
  const real = join(dir, 'real');
  await mkdir(real, { recursive: true });
  // The session's folder as a link (a volume mounted elsewhere, /var on the Mac): never resolved here.
  const work = join(dir, 'enlace');
  await symlink(real, work, 'dir');
  const sheets = (n: number) => [{ name: 'S', rows: [['Valor'], [n]] }];
  const engine = new FakeEngine({ turns: {
    primera: [{ exportFile: { format: 'xlsx', path: 'cuentas.xlsx', caption: 'v1', sheets: sheets(1) } }, { text: 'Listo.' }],
    segunda: [{ exportFile: { format: 'xlsx', path: 'cuentas.xlsx', caption: 'v2', sheets: sheets(2), replace: true } }, { text: 'Listo.' }],
  } });
  await mkdir(join(dir, 'claude', 'sessions'), { recursive: true });
  const app = await createApp({ env: { BATTUTA_HOME: join(dir, 'home'), CLAUDE_CONFIG_DIR: join(dir, 'claude'), PATH: process.env.PATH, LANG: 'en_US.UTF-8' }, port: 0, webRoot: dir, engine, exporter: SLOW_MACHINE });
  const base = `http://127.0.0.1:${app.port}`;
  try {
    const { code } = (await (await fetch(`${base}/api/open-code`, { method: 'POST', headers: { 'x-battuta-token': app.token, 'content-type': 'application/json' }, body: '{}' })).json()) as { code: string };
    const { session } = (await (await fetch(`${base}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code }) })).json()) as { session: string };
    const h = { 'x-battuta-session': session, 'content-type': 'application/json' };
    const post = (path: string, body: unknown) => fetch(`${base}${path}`, { method: 'POST', headers: h, body: JSON.stringify(body) });
    const get = async <T>(path: string) => (await (await fetch(`${base}${path}`, { headers: h })).json()) as T;
    await post('/api/projects', { path: work });
    const { id } = (await (await post('/api/sessions', { cwd: work, text: 'primera', permissionMode: 'default' })).json()) as { id: string };
    const idle = () => app.sessions.view(id)?.summary.state === 'idle';
    type Row = { rel: string; caption: string | null };
    await until(async () => (await get<{ delivered: Row[] }>('/api/deliverables')).delivered.length > 0 && idle());
    assert.deepEqual((await get<{ delivered: Row[] }>('/api/deliverables')).delivered.map((r) => [r.rel, r.caption]), [['cuentas.xlsx', 'v1']]);
    // Written again with replace, through Battuta's real trash: the earlier version can be restored.
    await post(`/api/sessions/${id}/messages`, { text: 'segunda', mode: 'now' });
    await until(async () => (await get<{ delivered: Row[] }>('/api/deliverables')).delivered.some((r) => r.caption === 'v2') && idle());
    const page = await (await readXlsx(openPackage(u8(await readFile(join(real, 'cuentas.xlsx')))))).read(0, 2);
    assert.equal(page.rows[1]!.cells[0]!.v, '2');
    const trash = await get<{ kind: string; moved: { from: string }[] }[]>('/api/trash');
    assert.deepEqual(trash.filter((e) => e.kind === 'file').map((e) => e.moved[0]!.from.endsWith('cuentas.xlsx')), [true]);
  } finally { await app.close(); await cleanup(); }
});

test('export_file: sheet names cut at 31 characters keep their formulas, two sheets of one name are refused, Año!A1 works unquoted', async () => {
  const s = await setup();
  try {
    const quote = `${'a'.repeat(30)}'b`;
    const space = `${'c'.repeat(30)} d`;
    const r = await s.run({ format: 'xlsx', path: 'nombres.xlsx', caption: 'x', sheets: [
      { name: quote, rows: [[1]] }, { name: space, rows: [[2]] }, { name: 'Año', rows: [[3]] },
      { name: 'R', rows: [[{ formula: `'${quote.replace(/'/g, "''")}'!A1` }, { formula: `'${space}'!A1` }, { formula: 'Año!A1' }]] },
    ] });
    assert.ok(r.ok, r.text);
    const bytes = u8(await readFile(join(s.cwd, 'nombres.xlsx')));
    assert.deepEqual((await checkPackage(bytes, 'xlsx', { formulas: true })).problems, []);
    const wb = await readXlsx(openPackage(bytes));
    const names = wb.sheets.map((x) => x.name);
    assert.deepEqual(names, ['a'.repeat(30), 'c'.repeat(30), 'Año', 'R']);
    // Each formula names a sheet the workbook has, as it is written.
    assert.deepEqual((await wb.read(3, 1)).rows[0]!.cells.map((c) => c?.v), [`='${names[0]}'!A1`, `='${names[1]}'!A1`, "='Año'!A1"]);
    const twice = await s.run({ format: 'xlsx', path: 'dos.xlsx', caption: 'x', sheets: [{ name: 'Data', rows: [[1]] }, { name: 'data', rows: [[2]] }, { name: 'R', rows: [[{ formula: 'Data!A1' }]] }] });
    assert.match(twice.text, /Two sheets are called «data»/);
  } finally { await s.cleanup(); }
});

test('export_file: the cell cap a call can reach, a result past 50 MB, a text past Excel\'s cell, cells of another shape, a file as a folder, a dangling link', async () => {
  const s = await setup();
  try {
    // 50 000 cells pass; one more is refused with the cap and the way out.
    const rows = (n: number) => Array.from({ length: n / 10 }, (_, i) => Array.from({ length: 10 }, (_, c) => i * 10 + c));
    assert.ok((await s.run({ format: 'xlsx', path: 'tope.xlsx', caption: 'x', sheets: [{ name: 'S', rows: rows(50_000) }] })).ok);
    const over = await s.run({ format: 'xlsx', path: 'mas.xlsx', caption: 'x', sheets: [{ name: 'S', rows: [...rows(50_000), [1]] }] });
    assert.match(over.text, /at most 50000, what fits in one call\)\. Write the data as a CSV file/);
    // A result past 50 MB (texts that do not compress) is refused, and nothing is written.
    const { randomBytes } = await import('node:crypto');
    const big = Array.from({ length: 2600 }, () => [randomBytes(24_000).toString('base64').slice(0, 32_000)]);
    assert.match((await s.run({ format: 'xlsx', path: 'enorme.xlsx', caption: 'x', sheets: [{ name: 'S', rows: big }] })).text, /too big/);
    assert.ok(!(await readdir(s.cwd)).includes('enorme.xlsx'));
    // A text longer than Excel holds in a cell is cut, and said, as from a CSV.
    const long = await s.run({ format: 'xlsx', path: 'largo.xlsx', caption: 'x', sheets: [{ name: 'S', rows: [['x'.repeat(70_000)]] }] });
    assert.ok(long.ok, long.text);
    assert.match(long.text, /cut to Excel's maximum/);
    // A cell of another shape: the error says which shapes are valid.
    assert.match((await s.run({ format: 'xlsx', path: 'forma.xlsx', caption: 'x', sheets: [{ name: 'S', rows: [[{ valor: 1 }]] }] })).text, /a cell is a number, a text, true or false, null/);
    // A file where a folder should be: said, without the full path.
    await writeFile(join(s.cwd, 'a.xlsx'), 'x');
    const folder = await s.run({ format: 'xlsx', path: 'a.xlsx/x.xlsx', caption: 'x', sheets: [{ name: 'S', rows: [[1]] }] });
    assert.match(folder.text, /a part of that path is a file/);
    assert.ok(!folder.text.includes(s.cwd));
    // A dangling link as the name: refused, nothing written where it points.
    const outside = join(s.dir, 'fuera2');
    await mkdir(outside, { recursive: true });
    await symlink(join(outside, 'nada.xlsx'), join(s.cwd, 'colgante.xlsx'));
    assert.match((await s.run({ format: 'xlsx', path: 'colgante.xlsx', caption: 'x', sheets: [{ name: 'S', rows: [[1]] }], replace: true })).text, /already there/);
    assert.deepEqual(await readdir(outside), []);
  } finally { await s.cleanup(); }
});
