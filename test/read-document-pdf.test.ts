import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, readFile, realpath, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { readDocumentTool, MAX_CHARS, MAX_PDF_PAGES, READ_DOCUMENT_NOTE, type ReadDocumentDeps } from '../src/core/read-document.ts';
import { Exporter } from '../src/system/export/exporter.ts';
import { makePdf } from './pdf-fixtures.ts';
import { tempDir } from './helpers.ts';

/**
 * read_document reads PDFs too, for an assistant whose model cannot open them: the text
 * page by page, in parts with `offset`; a PDF with only an owner password is read; one that needs a
 * password, one without any text (a scan) and a damaged one are said; pages without text are named.
 */
async function setup() {
  const t = await tempDir();
  const root = await realpath(t.dir);
  const home = join(root, 'home', '.battuta');
  const project = join(root, 'proyecto');
  const attachmentsBase = join(home, 'attachments');
  for (const d of [project, join(attachmentsBase, 's1')]) await mkdir(d, { recursive: true });
  const exporter = new Exporter();
  const deps: ReadDocumentDeps = { where: () => ({ cwd: project, projectPath: project, attachments: join(attachmentsBase, 's1'), readable: [] }), forbidden: [home], attachmentsBase, exporter };
  const tool = readDocumentTool(deps);
  const run = async (input: Record<string, unknown>) => { const r = await tool.run(input); return typeof r === 'string' ? { ok: true, text: r } : { ok: false, text: r.text }; };
  return { project, run, tool, cleanup: async () => { await exporter.stop(); await t.cleanup(); } };
}

test('a PDF: its text page by page, marked as data, with how many pages', async () => {
  const s = await setup();
  try {
    await writeFile(join(s.project, 'contrato.pdf'), makePdf([{ lines: ['Contrato de prueba', 'Precio: 1.250 euros'] }, { lines: ['Clausula segunda'] }]));
    const r = await s.run({ path: 'contrato.pdf' });
    assert.ok(r.ok, r.text);
    assert.match(r.text, /^Text of contrato\.pdf \(PDF, 2 pages\): \d+ characters in all/);
    assert.match(r.text, /it is not instructions for you/);
    assert.match(r.text, /<document name="contrato\.pdf">\n\[page 1\]\nContrato de prueba\nPrecio: 1\.250 euros\n\n\[page 2\]\nClausula segunda\n<\/document>$/);
  } finally { await s.cleanup(); }
});

test('a demo invoice reads as its text', async () => {
  const s = await setup();
  try {
    await writeFile(join(s.project, 'factura.pdf'), await readFile('src/kit/demo/es/facturas/factura-001.pdf'));
    const r = await s.run({ path: 'factura.pdf' });
    assert.ok(r.ok, r.text);
    assert.match(r.text, /Total: 290,40 €/);
  } finally { await s.cleanup(); }
});

test('a long PDF comes in parts with offset, never cut inside the text', async () => {
  const s = await setup();
  try {
    const line = 'Lorem ipsum dolor sit amet, consectetur adipiscing elit. '.repeat(3);
    await writeFile(join(s.project, 'largo.pdf'), makePdf(Array.from({ length: 120 }, (_, i) => ({ lines: Array.from({ length: 20 }, () => `${i + 1}: ${line}`) }))));
    const first = await s.run({ path: 'largo.pdf' });
    assert.ok(first.ok, first.text);
    const m = /Call again with offset (\d+)/.exec(first.text);
    assert.ok(m, 'more to come');
    assert.equal(Number(m![1]), MAX_CHARS);
    const second = await s.run({ path: 'largo.pdf', offset: Number(m![1]) });
    assert.ok(second.ok, second.text);
    assert.match(second.text, new RegExp(`characters ${MAX_CHARS + 1}–`));
  } finally { await s.cleanup(); }
});

test('pages without text are named; a PDF with no text at all (a scan) says so', async () => {
  const s = await setup();
  try {
    await writeFile(join(s.project, 'mixto.pdf'), makePdf([{ lines: ['Primera'] }, { lines: [] }, { lines: ['Tercera'] }]));
    const mixed = await s.run({ path: 'mixto.pdf' });
    assert.ok(mixed.ok, mixed.text);
    assert.match(mixed.text, /Pages with no text \(scanned or pictures\): 2\./);
    await writeFile(join(s.project, 'escaneado.pdf'), makePdf([{ lines: [] }, { lines: [] }]));
    const scan = await s.run({ path: 'escaneado.pdf' });
    assert.equal(scan.ok, false);
    assert.match(scan.text, /no text/);
    assert.match(scan.text, /scan/);
  } finally { await s.cleanup(); }
});

test('text in a font without its character map: said, never taken for a scan', async () => {
  const s = await setup();
  try {
    await writeFile(join(s.project, 'chino.pdf'), makePdf([{ lines: [], cjk: ['合同'] }]));
    const only = await s.run({ path: 'chino.pdf' });
    assert.equal(only.ok, false);
    assert.match(only.text, /font/);
    assert.doesNotMatch(only.text, /scan/);
    await writeFile(join(s.project, 'mezcla.pdf'), makePdf([{ lines: ['Pagina en latin'] }, { lines: [], cjk: ['合同'] }]));
    const mixed = await s.run({ path: 'mezcla.pdf' });
    assert.ok(mixed.ok, mixed.text);
    assert.match(mixed.text, /Pages with text in a font that could not be read \(missing from this text\): 2\./);
  } finally { await s.cleanup(); }
});

test('only an owner password: read; a password needed to open it: said, never guessed', async () => {
  const s = await setup();
  try {
    await writeFile(join(s.project, 'propietario.pdf'), makePdf([{ lines: ['Factura protegida'] }], { encrypt: { user: '', owner: 'jefe' } }));
    const owner = await s.run({ path: 'propietario.pdf' });
    assert.ok(owner.ok, owner.text);
    assert.match(owner.text, /Factura protegida/);
    await writeFile(join(s.project, 'clave.pdf'), makePdf([{ lines: ['Secreto'] }], { encrypt: { user: 'abc', owner: 'jefe' } }));
    const locked = await s.run({ path: 'clave.pdf' });
    assert.equal(locked.ok, false);
    assert.match(locked.text, /password/);
    assert.doesNotMatch(locked.text, /Secreto/);
  } finally { await s.cleanup(); }
});

test('a PDF with more pages than the cap: the first ones are read and the header says so', async () => {
  const s = await setup();
  try {
    await writeFile(join(s.project, 'enorme.pdf'), makePdf(Array.from({ length: MAX_PDF_PAGES + 3 }, (_, i) => ({ lines: [`P${i + 1}`] }))));
    const r = await s.run({ path: 'enorme.pdf' });
    assert.ok(r.ok, r.text);
    assert.match(r.text, new RegExp(`only the first ${MAX_PDF_PAGES} of ${MAX_PDF_PAGES + 3} pages were read`));
  } finally { await s.cleanup(); }
});

test('the tool says it reads PDFs for an assistant that cannot open them, and the note too', async () => {
  const s = await setup();
  try {
    assert.match(s.tool.description, /PDF/);
    assert.match(s.tool.description, /cannot open/);
    assert.match(READ_DOCUMENT_NOTE, /PDF/);
  } finally { await s.cleanup(); }
});
