import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openPackage } from '../src/shared/office/package.ts';
import { readDocx } from '../src/shared/office/docx.ts';
import { readXlsx } from '../src/shared/office/xlsx.ts';
import { isSpan, type Para, type Table } from '../src/shared/office/model.ts';
import { parseCsv, typeCell } from '../src/system/export/csv.ts';
import { sheetName, writeXlsx } from '../src/system/export/xlsx-write.ts';
import { imageRefs, markdownBlocks } from '../src/system/export/markdown.ts';
import { writeDocx } from '../src/system/export/docx-write.ts';
import { convert, exportFormats, exportName, ExportError, EXPORT_LIMITS } from '../src/system/export/convert.ts';
import { makeZip, tinyPng } from '../scripts/demo-office.ts';
import { checkPackage } from './ooxml-check.ts';

const u8 = (b: Uint8Array) => new Uint8Array(b.buffer, b.byteOffset, b.byteLength);
const enc = (s: string) => new TextEncoder().encode(s);
const paras = (blocks: (Para | Table)[]) => blocks.filter((b): b is Para => b.kind === 'p');
const textOf = (p: Para) => p.inl.map((x) => (isSpan(x) ? x.text : 'br' in x ? '\n' : '')).join('');

// A JPEG header with its size (SOF0): enough for the size reader and for Word.
const tinyJpeg = () => Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 0, 16, 0x4a, 0x46, 0x49, 0x46, 0, 1, 1, 0, 0, 1, 0, 1, 0, 0, 0xff, 0xc0, 0, 11, 8, 0, 30, 0, 40, 1, 1, 0x11, 0, 0xff, 0xd9]);

test('CSV: quotes, line breaks inside quotes, CRLF, a BOM and the delimiter found by itself', () => {
  assert.deepEqual(parseCsv('﻿a,b\r\n"x, y","say ""hi"""\r\n"two\nlines",3\n').rows, [['a', 'b'], ['x, y', 'say "hi"'], ['two\nlines', '3']]);
  const semi = parseCsv('nombre;importe\nAna;12,5\nLuis;3\n');
  assert.equal(semi.delimiter, ';');
  assert.deepEqual(semi.rows, [['nombre', 'importe'], ['Ana', '12,5'], ['Luis', '3']]);
  assert.equal(parseCsv('a\tb\n1\t2\n').delimiter, '\t');
  assert.equal(parseCsv('a,b;c\n', { delimiter: '\t' }).delimiter, '\t');
  // `sep=;` (as Excel writes it) names the delimiter and is not a row.
  assert.deepEqual(parseCsv('sep=;\r\na,b;c\n1,5;2\n'), { rows: [['a,b', 'c'], ['1,5', '2']], delimiter: ';' });
  assert.deepEqual(parseCsv('sep=|\nx|y\n').rows, [['x', 'y']]);
  // One column: no delimiter at all, every line a row.
  assert.deepEqual(parseCsv('solo\nuno\n').rows, [['solo'], ['uno']]);
  // Ragged rows stay as they are; a last line without a newline counts.
  assert.deepEqual(parseCsv('a,b,c\n1\n2,3').rows, [['a', 'b', 'c'], ['1'], ['2', '3']]);
});

test('CSV: numbers as numbers, dates and percentages typed, codes and formulas stay text', () => {
  assert.deepEqual(typeCell('12.5', false), 12.5);
  assert.deepEqual(typeCell('-3', false), -3);
  // No exponents: `1E5` or `12e3` is more often a code than a number.
  for (const e of ['1e3', '1E5', '12e3', '1.5e-3']) assert.equal(typeCell(e, false), e);
  assert.deepEqual(typeCell('12,5', true), 12.5);
  assert.deepEqual(typeCell('12,5', false), '12,5');
  // Leading zeros (postcodes, ids), long digit runs (IBAN, cards) and a leading «+» (phones) stay text.
  assert.deepEqual(typeCell('007', false), '007');
  assert.deepEqual(typeCell('1234567890123456', false), '1234567890123456');
  assert.deepEqual(typeCell('+34600111222', false), '+34600111222');
  assert.deepEqual(typeCell('2026-01-31', false), { n: 46053, fmt: 'date' });
  assert.deepEqual(typeCell('2026-01-31 12:00', false), { n: 46053.5, fmt: 'datetime' });
  assert.deepEqual(typeCell('2026-02-30', false), '2026-02-30');
  assert.deepEqual(typeCell('2026-01-31T10:00:00Z', false), '2026-01-31T10:00:00Z');
  assert.deepEqual(typeCell('25%', false), { n: 0.25, fmt: 'percent' });
  assert.deepEqual(typeCell('12,5 %', true), { n: 0.125, fmt: 'percent2' });
  // What a spreadsheet would run if it were a formula is only ever text.
  for (const s of ['=1+1', '=cmd|\' /C calc\'!A0', '@SUM(A1)', '+1+1', '-1+2', '\t=1', 'TRUE']) assert.equal(typeCell(s, false), s);
  assert.equal(typeCell('', false), null);
  assert.equal(typeCell('  ', false), '  ');
});

test('CSV: past the caps it is refused, never cut quietly', () => {
  assert.throws(() => parseCsv('a,b\n1,2\n3,4\n', { maxCells: 5 }), (e: unknown) => e instanceof ExportError && e.message === 'too-many-cells');
  assert.throws(() => parseCsv('a\nb\nc\n', { maxRows: 2 }), (e: unknown) => e instanceof ExportError && e.message === 'too-many-rows');
  assert.throws(() => parseCsv('a,b,c\n', { maxCols: 2 }), (e: unknown) => e instanceof ExportError && e.message === 'too-many-columns');
});

test('Excel: sheet names Excel accepts, unique and at most 31 characters', () => {
  const taken = new Set<string>();
  assert.equal(sheetName('ventas: 2026/T1 [final]?', taken), 'ventas_ 2026_T1 _final__');
  assert.equal(sheetName('x'.repeat(40), taken), 'x'.repeat(31));
  assert.equal(sheetName("'Hoja'", taken), 'Hoja');
  assert.equal(sheetName('hoja', taken), 'hoja (2)');
  assert.equal(sheetName('', taken), 'Sheet1');
  assert.equal(sheetName('History', taken), 'History_');
});

test('Excel from a CSV: Battuta reads back the values, numbers as numbers, and the file is sound', async () => {
  const csv = 'Producto;Unidades;Precio;Fecha;Margen;Nota\nCafé;12;3,5;2026-01-31;25%;=HYPERLINK("http://x")\nTé;007;2;2026-02-01 08:30;12,5 %;año\n';
  const out = await convert({ name: 'ventas.csv', bytes: enc(csv), to: 'xlsx' });
  assert.equal(out.name, 'ventas.xlsx');
  assert.deepEqual(out.notes, {});
  const checked = await checkPackage(u8(out.data), 'xlsx');
  assert.deepEqual(checked.problems, []);
  const wb = await readXlsx(openPackage(u8(out.data)));
  assert.deepEqual(wb.sheets, [{ name: 'ventas' }]);
  const page = await wb.read(0, 10);
  const cells = page.rows.map((r) => r.cells.map((c) => (c ? `${c.v}${c.num ? '#' : ''}` : '')));
  assert.deepEqual(cells, [
    ['Producto', 'Unidades', 'Precio', 'Fecha', 'Margen', 'Nota'],
    ['Café', '12#', '3.5#', '2026-01-31#', '25 %#', '=HYPERLINK("http://x")'],
    ['Té', '007', '2#', '2026-02-01 08:30#', '12.5 %#', 'año'],
  ]);
  // The header is bold and stays in view; nothing in the file is a formula (checkPackage refuses <f>).
  const sheet = (await checked.pkg.text('xl/worksheets/sheet1.xml'))!.text;
  assert.match(sheet, /<pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"\/>/);
  assert.match(sheet, /<c r="A1" t="s" s="1">/);
  const strings = (await checked.pkg.text('xl/sharedStrings.xml'))!.text;
  assert.ok(strings.includes('=HYPERLINK(&quot;http://x&quot;)') || strings.includes('=HYPERLINK("http://x")'));
});

test('Excel: several sheets, shared strings counted once, text past Excel\'s cell limit cut and said', async () => {
  const long = 'a'.repeat(40_000);
  const out = writeXlsx([
    { name: 'Uno', rows: [['x', 'x', 1, true], [null, 'y']] },
    { name: 'Dos', rows: [['x', long, { n: 0.5, fmt: 'percent' }]] },
  ], { title: 'libro' });
  assert.deepEqual(out.notes, { 'cell-cut': 1 });
  const checked = await checkPackage(u8(out.data), 'xlsx');
  assert.deepEqual(checked.problems, []);
  const strings = (await checked.pkg.text('xl/sharedStrings.xml'))!.text;
  assert.match(strings, /count="5" uniqueCount="3"/);
  const wb = await readXlsx(openPackage(u8(out.data)));
  assert.deepEqual(wb.sheets.map((s) => s.name), ['Uno', 'Dos']);
  const one = await wb.read(0, 5);
  assert.deepEqual(one.rows[0]!.cells.map((c) => c?.v), ['x', 'x', '1', 'TRUE']);
  assert.equal(one.rows[1]!.cells[0], null);
  const two = await wb.read(1, 5);
  assert.equal(two.rows[0]!.cells[1]!.v.length >= 32_000, true);
  assert.equal(two.rows[0]!.cells[2]!.v, '50 %');
});

test('Excel: characters XML cannot hold are dropped, accents and emoji kept', async () => {
  const out = writeXlsx([{ name: 'S', rows: [['a\u0001b\u0000c ñ 😀 \ud800']] }], {});
  assert.deepEqual((await checkPackage(u8(out.data), 'xlsx')).problems, []);
  const page = await (await readXlsx(openPackage(u8(out.data)))).read(0, 1);
  assert.equal(page.rows[0]!.cells[0]!.v, 'abc ñ 😀 ');
});

const SAMPLE = [
  '# Informe de ventas &amp; márgenes',
  '',
  'Texto con **negrita**, *cursiva*, ~~tachado~~, `código` y un [enlace](https://example.com/a?b=1&c=2). Peligroso: [no](javascript:alert(1)).',
  '',
  '## Lista',
  '',
  '- uno',
  '- [x] hecho',
  '  - anidado',
  '',
  '3. tres',
  '4. cuatro',
  '',
  '| Producto | Precio |',
  '|:--|--:|',
  '| Café | 3,50 € |',
  '| Té | **2** |',
  '',
  '> Una cita',
  '',
  '```mermaid',
  'graph TD',
  '  A --> B',
  '```',
  '',
  '![Gráfico de ventas](img/chart.png)',
  '',
  '<div>html como texto</div>',
  '',
  '---',
  '',
  '###### Seis',
].join('\n');

test('Markdown: the pictures it names, local ones only', () => {
  assert.deepEqual(imageRefs('![a](img/a.png) ![b](https://x/b.png) ![c](<c d.png>) ![a](img/a.png) ![e](data:image/png;base64,AA)'), ['img/a.png', 'c d.png']);
});

test('Markdown to blocks: headings, runs, lists, tables, code, quotes; entities decoded, HTML as text', () => {
  const { blocks, title } = markdownBlocks(SAMPLE);
  assert.equal(title, 'Informe de ventas & márgenes');
  const h = blocks.filter((b) => b.kind === 'p' && b.heading).map((b) => b.kind === 'p' && b.heading);
  assert.deepEqual(h, [1, 2, 6]);
  const p = blocks[1]!;
  assert.equal(p.kind, 'p');
  if (p.kind !== 'p') return;
  assert.deepEqual(p.inl.filter((x) => 'text' in x && (x.b || x.i || x.s || x.code || x.href)).map((x) => ('text' in x ? [x.text, x.b, x.i, x.s, x.code, x.href] : [])), [
    ['negrita', true, undefined, undefined, undefined, undefined],
    ['cursiva', undefined, true, undefined, undefined, undefined],
    ['tachado', undefined, undefined, true, undefined, undefined],
    ['código', undefined, undefined, undefined, true, undefined],
    ['enlace', undefined, undefined, undefined, undefined, 'https://example.com/a?b=1&c=2'],
  ]);
  const lists = blocks.filter((b) => b.kind === 'p' && b.list).map((b) => (b.kind === 'p' ? [b.list!.ordered, b.list!.depth, b.list!.start] : []));
  assert.deepEqual(lists, [[false, 0, 1], [false, 0, 1], [false, 1, 1], [true, 0, 3], [true, 0, 3]]);
  assert.ok(blocks.some((b) => b.kind === 'p' && b.style === 'code' && b.inl.some((x) => 'text' in x && x.text === 'graph TD')));
  assert.ok(blocks.some((b) => b.kind === 'p' && b.inl.some((x) => 'text' in x && x.text === '<div>html como texto</div>')));
  assert.ok(blocks.some((b) => b.kind === 'p' && b.rule));
});

test('Word from Markdown: Battuta reads back headings, runs, links, lists, tables, code and the picture', async () => {
  const out = await convert({ name: 'informe.md', bytes: enc(SAMPLE), to: 'docx', images: { 'img/chart.png': tinyPng() } });
  assert.equal(out.name, 'informe.docx');
  assert.deepEqual(out.notes, {});
  const checked = await checkPackage(u8(out.data), 'docx');
  assert.deepEqual(checked.problems, []);
  const doc = await readDocx(openPackage(u8(out.data)));
  const ps = paras(doc.blocks);
  assert.deepEqual(ps.filter((b) => b.heading).map((b) => [b.heading, textOf(b)]), [[1, 'Informe de ventas & márgenes'], [2, 'Lista'], [6, 'Seis']]);
  const runs = ps[1]!.inl.filter(isSpan);
  assert.ok(runs.some((r) => r.text === 'negrita' && r.b));
  assert.ok(runs.some((r) => r.text === 'cursiva' && r.i));
  assert.ok(runs.some((r) => r.text === 'tachado' && r.s));
  assert.ok(runs.some((r) => r.text === 'enlace' && r.href === 'https://example.com/a?b=1&c=2'));
  // A javascript: link is only its text.
  assert.ok(runs.some((r) => r.text.includes('no') && !r.href));
  assert.ok(!runs.some((r) => r.href?.startsWith('javascript')));
  assert.deepEqual(ps.filter((b) => b.marker).map((b) => [b.marker, b.depth, textOf(b)]), [
    ['•', 0, 'uno'], ['•', 0, '☒ hecho'], ['◦', 1, 'anidado'], ['3.', 0, 'tres'], ['4.', 0, 'cuatro'],
  ]);
  const table = doc.blocks.find((b): b is Table => b.kind === 'table')!;
  assert.deepEqual(table.rows.map((r) => r.map((c) => paras(c.blocks).map(textOf).join(''))), [['Producto', 'Precio'], ['Café', '3,50 €'], ['Té', '2']]);
  assert.ok(ps.some((b) => textOf(b) === 'graph TD'));
  assert.ok(ps.some((b) => textOf(b) === 'Una cita'));
  const pic = ps.flatMap((b) => b.inl).find((x) => 'img' in x);
  assert.deepEqual(pic, { img: 'word/media/image1.png', alt: 'Gráfico de ventas' });
  // The title is in the document's properties, for screen readers and the file's details.
  assert.match((await checked.pkg.text('docProps/core.xml'))!.text, /<dc:title>Informe de ventas &amp; márgenes<\/dc:title>/);
});

test('Word: pictures missing, remote or of another kind are left as their text and said', async () => {
  const md = '![falta](no.png)\n\n![remota](https://example.com/x.png)\n\n![rara](a.svg)\n\n![foto](f.jpg)\n\n![otra vez](f.jpg)';
  const out = await convert({ name: 'a.md', bytes: enc(md), to: 'docx', images: { 'a.svg': enc('<svg/>'), 'f.jpg': tinyJpeg() } });
  assert.deepEqual(out.notes, { 'image-missing': 1, 'image-remote': 1, 'image-unsupported': 1 });
  const checked = await checkPackage(u8(out.data), 'docx');
  assert.deepEqual(checked.problems, []);
  // The same picture twice is one part.
  assert.deepEqual(checked.pkg.names().filter((n) => n.startsWith('word/media/')), ['word/media/image1.jpeg']);
  const ps = paras((await readDocx(openPackage(u8(out.data)))).blocks);
  assert.ok(ps.some((p) => textOf(p).includes('falta')));
  assert.equal(ps.flatMap((p) => p.inl).filter((x) => 'img' in x).length, 2);
});

test('Word: an ordered list restarts its numbers, a loose item keeps its second paragraph in the list', async () => {
  const md = '1. a\n2. b\n\npárrafo\n\n1. c\n\n   sigue\n2. d\n';
  const out = writeDocx(markdownBlocks(md).blocks, new Map(), {});
  assert.deepEqual((await checkPackage(u8(out.data), 'docx')).problems, []);
  const ps = paras((await readDocx(openPackage(u8(out.data)))).blocks);
  assert.deepEqual(ps.map((p) => [p.marker ?? '', textOf(p)]), [['1.', 'a'], ['2.', 'b'], ['', 'párrafo'], ['1.', 'c'], ['', 'sigue'], ['2.', 'd']]);
});

test('Word: an empty document and odd characters are still a sound file', async () => {
  const out = await convert({ name: 'vacío.md', bytes: enc(''), to: 'docx' });
  assert.deepEqual((await checkPackage(u8(out.data), 'docx')).problems, []);
  // (A file with control characters is not text for Ficheros; the writer drops them all the same.)
  const odd = writeDocx(markdownBlocks('a\u0001b ]]> <x> "q" & ñ 😀\ttab').blocks, new Map(), {});
  assert.deepEqual((await checkPackage(u8(odd.data), 'docx')).problems, []);
  assert.equal(textOf(paras((await readDocx(openPackage(u8(odd.data)))).blocks)[0]!), 'ab ]]> <x> "q" & ñ 😀\ttab');
});

test('Export: which formats each file has, the new name, and what is refused', async () => {
  assert.deepEqual(exportFormats('a.md'), ['docx']);
  assert.deepEqual(exportFormats('A.MARKDOWN'), ['docx']);
  assert.deepEqual(exportFormats('t.csv'), ['xlsx']);
  assert.deepEqual(exportFormats('t.tsv'), ['xlsx']);
  assert.deepEqual(exportFormats('t.txt'), []);
  assert.equal(exportName('dir/Informe final.md', 'docx'), 'Informe final.docx');
  assert.equal(exportName('.md', 'docx'), 'document.docx');
  await assert.rejects(convert({ name: 'a.txt', bytes: enc('x'), to: 'docx' }), (e: unknown) => e instanceof ExportError && e.message === 'unsupported');
  await assert.rejects(convert({ name: 'a.md', bytes: enc('x'), to: 'xlsx' }), (e: unknown) => e instanceof ExportError && e.message === 'unsupported');
  await assert.rejects(convert({ name: 'a.md', bytes: new Uint8Array(EXPORT_LIMITS.markdownBytes + 1), to: 'docx' }), (e: unknown) => e instanceof ExportError && e.message === 'too-big');
  await assert.rejects(convert({ name: 'a.csv', bytes: new Uint8Array(EXPORT_LIMITS.csvBytes + 1), to: 'xlsx' }), (e: unknown) => e instanceof ExportError && e.message === 'too-big');
  // A binary file named .csv is not text.
  await assert.rejects(convert({ name: 'a.csv', bytes: new Uint8Array([0, 1, 2, 0, 0]), to: 'xlsx' }), (e: unknown) => e instanceof ExportError && e.message === 'not-text');
});

test('Export: a big CSV (200 000 rows) converts within the limits, and Battuta reads its end', async () => {
  const lines = ['id,nombre,importe'];
  for (let i = 1; i <= 200_000; i++) lines.push(`${i},fila ${i % 100},${(i * 1.25).toFixed(2)}`);
  const t0 = Date.now();
  const out = await convert({ name: 'grande.csv', bytes: enc(lines.join('\n')), to: 'xlsx' });
  assert.ok(Date.now() - t0 < EXPORT_LIMITS.timeMs, 'well inside the worker\'s time');
  assert.ok(out.data.length < 20 * 1024 * 1024);
  const wb = await readXlsx(openPackage(u8(out.data)));
  const page = await wb.read(0, 3);
  assert.equal(page.total, 200_001);
  assert.deepEqual(page.rows[1]!.cells.map((c) => c?.v), ['1', 'fila 1', '1.25']);
});

type Item = { name: string; data: string | Uint8Array };
async function partsOf(bytes: Uint8Array): Promise<Item[]> {
  const pkg = openPackage(bytes);
  const out: Item[] = [];
  for (const n of pkg.names()) out.push({ name: n, data: (await pkg.bytes(n))!.data });
  return out;
}
const swap = (items: Item[], name: string, f: (s: string) => string): Item[] =>
  items.map((p) => (p.name === name ? { name, data: f(new TextDecoder().decode(p.data as Uint8Array)) } : p));

test('the structural check is not empty: it catches what Word and Excel refuse', async () => {
  const parts = await partsOf(u8((await convert({ name: 'v.csv', bytes: enc('a,b\n1,2\n'), to: 'xlsx' })).data));
  const problems = async (items: Item[]) => (await checkPackage(u8(makeZip(items)), 'xlsx')).problems.join('\n');
  assert.equal(await problems(parts), '', 'the file as written is sound');
  assert.match(await problems(swap(parts, 'xl/worksheets/sheet1.xml', (s) => s.replace('<v>1</v>', '<f>1+1</f><v>1</v>'))), /holds formulas/);
  assert.match(await problems(swap(parts, 'xl/sharedStrings.xml', (s) => s.replace('uniqueCount="2"', 'uniqueCount="9"'))), /uniqueCount/);
  assert.match(await problems(swap(parts, 'xl/worksheets/sheet1.xml', (s) => s.replace('</sheetData>', '<sheetData>'))), /not well-formed/);
  assert.match(await problems(parts.filter((p) => p.name !== 'xl/styles.xml')), /missing part/);
  assert.match(await problems(swap(parts, '[Content_Types].xml', (s) => s.replace(/<Override PartName="\/xl\/styles.xml"[^>]*\/>/, ''))), /no content type/);
  const word = await partsOf(u8((await convert({ name: 'd.md', bytes: enc('# T\n\n- a\n'), to: 'docx' })).data));
  const fake = swap(word, 'word/styles.xml', (s) => s.replace('w:val="heading 1"', 'w:val="Heading 1 bold"'));
  assert.match((await checkPackage(u8(makeZip(fake)), 'docx')).problems.join('\n'), /Heading1: not a real heading style/);
  const macro = swap(word, '[Content_Types].xml', (s) => s.replace('document.main+xml', 'document.macroEnabled.main+xml'));
  assert.match((await checkPackage(u8(makeZip(macro)), 'docx')).problems.join('\n'), /macro/);
});

test('Excel: with a tab or a bar a comma is never a decimal, so 1,234 is never read as 1.234', async () => {
  const read = async (name: string, csv: string) => {
    const out = await convert({ name, bytes: enc(csv), to: 'xlsx' });
    assert.deepEqual((await checkPackage(u8(out.data), 'xlsx')).problems, []);
    const page = await (await readXlsx(openPackage(u8(out.data)))).read(0, 5);
    return page.rows.map((r) => r.cells.map((c) => (c ? `${c.v}${c.num ? '#' : ''}` : '')));
  };
  assert.deepEqual(await read('datos.tsv', 'a\tb\tc\td\n1,234\t12,5\t3.5\t1,234,567\n'), [['a', 'b', 'c', 'd'], ['1,234', '12,5', '3.5#', '1,234,567']]);
  assert.deepEqual(await read('datos.csv', 'a|b|c\n1,234|7|2,5\n'), [['a', 'b', 'c'], ['1,234', '7#', '2,5']]);
  // A tab file named .csv: the same.
  assert.deepEqual(await read('datos.csv', 'a\tb\n1,234\t8\n'), [['a', 'b'], ['1,234', '8#']]);
  // Only with a semicolon is the comma a decimal (and `sep=;` says so too).
  assert.deepEqual(await read('datos.csv', 'sep=;\na;b\n1,5;1.234,5\n'), [['a', 'b'], ['1.5#', '1234.5#']]);
});

test('Excel: a text with Excel\'s own character escape (_x0041_) is kept as written', async () => {
  const out = writeXlsx([{ name: 'S', rows: [['a_x0041_b', '_x00e9_']] }], {});
  assert.deepEqual((await checkPackage(u8(out.data), 'xlsx')).problems, []);
  const strings = (await openPackage(u8(out.data)).text('xl/sharedStrings.xml'))!.text;
  assert.ok(strings.includes('<t>a_x005F_x0041_b</t>'), strings);
  assert.ok(strings.includes('<t>_x005F_x00e9_</t>'), strings);
});

test('Word: a link with spaces is encoded by the URL parser; an address that does not parse is only text', async () => {
  const { blocks } = markdownBlocks('[uno](<https://example.com/a b?q=c d>) y [dos](<https://exa mple.com>) y [tres](mailto:alguien@example.com)');
  const runs = blocks[0]!.kind === 'p' ? blocks[0]!.inl.filter((x) => 'text' in x) : [];
  assert.deepEqual(runs.filter((r) => 'href' in r && r.href).map((r) => ('href' in r ? r.href : '')), ['https://example.com/a%20b?q=c%20d', 'mailto:alguien@example.com']);
  const out = writeDocx(blocks, new Map(), {});
  const checked = await checkPackage(u8(out.data), 'docx');
  assert.deepEqual(checked.problems, []);
  const rels = (await checked.pkg.text('word/_rels/document.xml.rels'))!.text;
  assert.ok(rels.includes('Target="https://example.com/a%20b?q=c%20d"'));
  assert.ok(!rels.includes('exa mple'));
  // A refused link is plain text, not styled as a link.
  const doc = (await checked.pkg.text('word/document.xml'))!.text;
  assert.equal((doc.match(/w:val="Hyperlink"/g) ?? []).length, 2);
});

test('Word: a list that starts past 32767 starts at 32767, the most Word takes', async () => {
  const { blocks } = markdownBlocks('99999. lejos\n100000. más\n');
  assert.equal(blocks[0]!.kind === 'p' && blocks[0]!.list?.start, 32767);
  const out = writeDocx(blocks, new Map(), {});
  const checked = await checkPackage(u8(out.data), 'docx');
  assert.deepEqual(checked.problems, []);
  assert.match((await checked.pkg.text('word/numbering.xml'))!.text, /<w:startOverride w:val="32767"\/>/);
  const ps = paras((await readDocx(openPackage(u8(out.data)))).blocks);
  assert.deepEqual(ps.map((p) => p.marker), ['32767.', '32768.']);
});
