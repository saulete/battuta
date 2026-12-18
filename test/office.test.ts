import { test } from 'node:test';
import assert from 'node:assert/strict';
import { deflateRawSync } from 'node:zlib';
import { XmlError, parseXml, scanXml, textOf } from '../src/shared/office/xml.ts';
import { LIMITS, PackageError, joinPath, openPackage } from '../src/shared/office/package.ts';
import { readDocx } from '../src/shared/office/docx.ts';
import { blocksText, isSpan, type Para, type Table } from '../src/shared/office/model.ts';
import { MAX_COLS, readXlsx } from '../src/shared/office/xlsx.ts';
import { readOdp, readOds, readOdt } from '../src/shared/office/odf.ts';
import { readPptx } from '../src/shared/office/pptx.ts';
import { chapterText, readEpub } from '../src/shared/office/epub.ts';
import { readRtf } from '../src/shared/office/rtf.ts';
import { officeFormat, officeText } from '../src/shared/office/index.ts';
import { makeDocx, makeEpub, makeOdp, makeOds, makeOdt, makePptx, makeRtf, makeXlsx, makeZip, tinyPng } from '../scripts/demo-office.ts';

const u8 = (b: Buffer) => new Uint8Array(b.buffer, b.byteOffset, b.length);

test('XML: fixed prefixes per namespace, entities, CDATA, comments; a DOCTYPE never expands anything', () => {
  const el = parseXml('<?xml version="1.0"?><!-- hi --><doc xmlns="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:q="http://www.w3.org/1999/xlink"><p q:href="a&amp;b">x &lt; y &#241;&#x1F600; &unknown;<![CDATA[<raw>]]></p></doc>');
  assert.equal(el.name, 'text:doc');
  const p = el.kids[0] as never as { name: string; attrs: Record<string, string> };
  assert.equal(p.name, 'text:p');
  assert.deepEqual(p.attrs, { 'xlink:href': 'a&b' });
  assert.equal(textOf(el), 'x < y ñ😀 &unknown;<raw>');
  // Billion laughs and an external entity: the DOCTYPE is skipped and &lol9; stays as written.
  const bomb = '<?xml version="1.0"?><!DOCTYPE lolz [<!ENTITY lol "lol"><!ENTITY lol2 "&lol;&lol;&lol;&lol;"><!ENTITY xxe SYSTEM "file:///etc/passwd">]><lolz>&lol2;&xxe;</lolz>';
  assert.equal(textOf(parseXml(bomb)), '&lol2;&xxe;');
});

test('XML: depth and size caps, broken markup refused, a part cut at its end read quietly', () => {
  assert.throws(() => parseXml('<a>'.repeat(300) + '</a>'.repeat(300)), (e) => e instanceof XmlError && e.message === 'too-deep');
  assert.throws(() => parseXml('<a>' + '<b/>'.repeat(50) + '</a>', { maxNodes: 10 }), (e) => e instanceof XmlError && e.message === 'too-big');
  assert.throws(() => parseXml('<a><b c=d></b></a>'), XmlError);
  const seen: string[] = [];
  scanXml('<rows><row>1</row><row>2</row><row n="3', { open: (n) => { seen.push(n); } });
  assert.deepEqual(seen, ['rows', 'row', 'row']);
  // Stops when a handler says so.
  let count = 0;
  scanXml('<a><b/><b/><b/></a>', { open: (n) => (n === 'b' && ++count === 2 ? false : undefined) });
  assert.equal(count, 2);
});

test('package: parts by name without case, stored and deflated, CRC checked, paths joined', async () => {
  const zip = makeZip([{ name: 'Word/Doc.xml', data: '<a>hola</a>' }, { name: 'img.png', data: tinyPng(), store: true }]);
  const pkg = openPackage(u8(zip));
  assert.deepEqual(pkg.names(), ['Word/Doc.xml', 'img.png']);
  assert.equal((await pkg.text('word/doc.xml'))?.text, '<a>hola</a>');
  assert.equal((await pkg.bytes('img.png'))?.data.length, tinyPng().length);
  assert.equal(await pkg.bytes('missing'), null);
  const broken = Buffer.from(zip);
  broken[30 + 'Word/Doc.xml'.length + 2]! ^= 0xff;
  await assert.rejects(openPackage(u8(broken)).text('Word/Doc.xml'), PackageError);
  assert.equal(joinPath('word/document.xml', 'media/a%20b.png'), 'word/media/a b.png');
  assert.equal(joinPath('ppt/slides/slide1.xml', '../media/x.png'), 'ppt/media/x.png');
  assert.equal(joinPath('ppt/slides/slide1.xml', '/ppt/media/x.png#frag'), 'ppt/media/x.png');
  assert.equal(joinPath('a/b.xml', '../../../../etc/passwd'), 'etc/passwd');
});

test('package: a zip bomb stops at its cap, whatever the archive declares; too many entries refused', async () => {
  const zeros = new Uint8Array(8 * 1024 * 1024);
  const limits = { ...LIMITS, maxPart: 1024 * 1024, maxTotal: 3 * 1024 * 1024 + 1000 };
  // It says 100 bytes; it inflates to 8 MB.
  const pkg = openPackage(u8(makeZip([{ name: 'a.xml', data: zeros, claim: 100 }, ...['b', 'c', 'd', 'e'].map((n) => ({ name: `${n}.xml`, data: zeros }))])), limits);
  // It says 100 bytes: inflating stops there, and more is a lie.
  await assert.rejects(pkg.bytes('a.xml', { partial: true }), (e) => e instanceof PackageError && e.message === 'too-big');
  // Bigger than the cap: whole, refused before inflating; in part, the first bytes.
  await assert.rejects(pkg.bytes('b.xml'), (e) => e instanceof PackageError && e.message === 'too-big');
  const part = await pkg.bytes('b.xml', { partial: true });
  assert.deepEqual([part?.data.length, part?.cut], [1024 * 1024, true]);
  await pkg.bytes('c.xml', { partial: true });
  await pkg.bytes('d.xml', { partial: true });
  // The document's budget is spent: nothing more is inflated.
  await assert.rejects(pkg.bytes('e.xml', { partial: true }), (e) => e instanceof PackageError && e.message === 'too-big');
  const many = makeZip(Array.from({ length: 30 }, (_, i) => ({ name: `f${i}`, data: 'x' })));
  assert.throws(() => openPackage(u8(many), { ...LIMITS, maxEntries: 20 }), (e) => e instanceof PackageError && e.message === 'too-many');
  assert.throws(() => openPackage(new Uint8Array(100)), PackageError);
  assert.ok(deflateRawSync(zeros).length < 20_000, 'the bomb is small packed');
});

test('docx: headings, bold and italics, links (web only), bullets and numbers, tables, pictures', async () => {
  const docx = makeDocx([
    { h: 1, text: 'Acta de la reunión' },
    { p: ['Se aprueba el ', { text: 'presupuesto', b: true }, ' y la ', { text: 'propuesta', i: true }, '. Ver ', { text: 'el plan', link: 'https://example.com/plan' }, ' o ', { text: 'esto', link: 'javascript:alert(1)' }] },
    { h: 2, text: 'Acuerdos' },
    { number: 'Primero' }, { number: 'Segundo' }, { number: 'Detalle', level: 1 }, { number: 'Tercero' },
    { bullet: 'Punto' }, { bullet: 'Subpunto', level: 1 },
    { table: [['Concepto', 'Importe'], ['Horno', '706']] },
    { image: true, alt: 'Gráfico de ventas' },
  ], tinyPng(), { body: '<w:p><w:r><w:t>vi</w:t></w:r><w:del><w:r><w:delText>borrado</w:delText></w:r></w:del><w:ins><w:r><w:t>sto</w:t></w:r></w:ins></w:p>' });
  const doc = await readDocx(openPackage(u8(docx)));
  const paras = doc.blocks.filter((b): b is Para => b.kind === 'p');
  assert.equal(paras[0]!.heading, 1);
  assert.equal(paras[2]!.heading, 2);
  const runs = paras[1]!.inl.filter(isSpan);
  assert.deepEqual(runs.find((r) => r.text === 'presupuesto'), { text: 'presupuesto', b: true });
  assert.deepEqual(runs.find((r) => r.text === 'propuesta'), { text: 'propuesta', i: true });
  assert.equal(runs.find((r) => r.text === 'el plan')?.href, 'https://example.com/plan');
  assert.equal(runs.find((r) => r.text.includes('esto'))?.href, undefined, 'no javascript: link');
  assert.deepEqual(paras.filter((p) => p.marker).map((p) => [p.marker, p.depth]), [['1.', 0], ['2.', 0], ['2.a)', 1], ['3.', 0], ['•', 0], ['◦', 1]]);
  const table = doc.blocks.find((b): b is Table => b.kind === 'table')!;
  assert.equal(blocksText([table]), 'Concepto\tImporte\nHorno\t706');
  assert.deepEqual(paras.at(-2)!.inl, [{ img: 'word/media/image1.png', alt: 'Gráfico de ventas' }]);
  assert.equal(blocksText([paras.at(-1)!]), 'visto', 'tracked deletion left out');
  assert.match(blocksText(doc.blocks), /^Acta de la reunión\nSe aprueba el presupuesto/);
});

test('xlsx: sheets by name, shared strings, numbers as stored, dates, booleans; rows read in chunks', async () => {
  const wb = await readXlsx(openPackage(u8(makeXlsx([
    { name: 'Presupuesto', rows: [['Concepto', 'Importe', 'Fecha', 'Pagado'], ['Horno', 706.1, { date: '2026-10-05' }, true], ['Señal', 0.1 + 0.2, null, false]] },
    { name: 'Notas', rows: [['solo texto']] },
  ]))));
  assert.deepEqual(wb.sheets, [{ name: 'Presupuesto' }, { name: 'Notas' }]);
  const page = await wb.read(0, 500);
  assert.deepEqual(page.rows.map((r) => r.cells.map((c) => c?.v ?? null)), [['Concepto', 'Importe', 'Fecha', 'Pagado'], ['Horno', '706.1', '2026-10-05', 'TRUE'], ['Señal', '0.3', null, 'FALSE']]);
  assert.equal(page.rows[1]!.cells[1]!.num, true);
  assert.deepEqual([page.cols, page.more, page.total, page.cut], [4, false, 3, false]);
  assert.equal((await wb.read(1, 10)).rows[0]!.cells[0]!.v, 'solo texto');
});

test('xlsx: a huge sheet stops at the rows asked for, without reading past them; a sheet bigger than the cap is read in part', async () => {
  const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
  const book = (sheet: string) => makeZip([
    { name: '_rels/.rels', data: `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="r1" Type="${R}/officeDocument" Target="xl/workbook.xml"/></Relationships>` },
    { name: 'xl/workbook.xml', data: `<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="${R}"><sheets><sheet name="Datos" sheetId="1" r:id="rS"/></sheets></workbook>` },
    { name: 'xl/_rels/workbook.xml.rels', data: `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rS" Type="${R}/worksheet" Target="worksheets/sheet1.xml"/></Relationships>` },
    { name: 'xl/worksheets/sheet1.xml', data: `<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><dimension ref="A1:D100000"/><sheetData>${sheet}</sheetData></worksheet>` },
  ]);
  const row = (r: number) => `<row r="${r}"><c r="A${r}"><v>${r}</v></c><c r="B${r}" t="inlineStr"><is><t>fila ${r}</t></is></c><c r="D${r}"><v>${r * 2}</v></c></row>`;
  const rows = (from: number, to: number) => { const out: string[] = []; for (let r = from; r <= to; r++) out.push(row(r)); return out.join(''); };
  const zip = book(rows(1, 100_000));
  const page = await (await readXlsx(openPackage(u8(zip)))).read(0, 500);
  assert.equal(page.rows.length, 500);
  assert.deepEqual(page.rows[499]!.cells.map((c) => c?.v ?? null), ['500', 'fila 500', null, '1000']);
  assert.deepEqual([page.more, page.total, page.cols], [true, 100_000, 4]);
  // What makes it quick, without a clock: nothing past the rows asked for is read.
  // Past row 501 the sheet is broken markup, which throws if it is ever scanned; asking for 500
  // rows never gets there, asking for more does.
  const poisoned = await readXlsx(openPackage(u8(book(`${rows(1, 501)}< broken>${rows(502, 100_000)}`))));
  const head = await poisoned.read(0, 500);
  assert.deepEqual([head.rows.length, head.rows[499]!.n, head.more], [500, 500, true]);
  await assert.rejects(poisoned.read(0, 600), XmlError);
  // With a 1 MB cap the sheet (some 9 MB) is read in part: rows up to there, and it says so.
  const small = await readXlsx(openPackage(u8(zip), { ...LIMITS, maxPart: 1024 * 1024 }));
  const cut = await small.read(0, 1_000_000);
  assert.ok(cut.rows.length > 1000 && cut.rows.length < 100_000, String(cut.rows.length));
  assert.deepEqual([cut.cut, cut.more], [true, true]);
});

test('ods: sheets, typed values, a million repeated empty rows and 16 384 repeated cells cost nothing', async () => {
  const wb = await readOds(openPackage(u8(makeOds([
    { name: 'Gastos', rows: [['Concepto', 'Importe'], ['Horno', 706], [null, null], ['Señal', 1500]] },
    { name: 'Otra', rows: [['x']] },
  ]))));
  assert.deepEqual(wb.sheets.map((s) => s.name), ['Gastos', 'Otra']);
  const page = await wb.read(0, 500);
  assert.deepEqual(page.rows.map((r) => [r.n, r.cells.map((c) => c?.v ?? null)]), [[1, ['Concepto', 'Importe']], [2, ['Horno', '706']], [3, []], [4, ['Señal', '1500']]]);
  assert.equal(page.rows[1]!.cells[1]!.num, true);
  assert.deepEqual([page.more, page.cols, page.wide], [false, 2, false]);
  assert.deepEqual((await wb.read(1, 500)).rows.map((r) => r.cells[0]?.v), ['x']);
  assert.equal((await wb.read(0, 2)).more, true);
  // What makes repeats cost nothing, without a clock: a repeat is never built past the
  // rows asked for nor past the columns shown, wherever it sits; a million rows read as 500.
  const ns = 'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0"';
  const ods = (rows: string) => readOds(openPackage(u8(makeZip([
    { name: 'mimetype', data: 'application/vnd.oasis.opendocument.spreadsheet', store: true },
    { name: 'content.xml', data: `<office:document-content ${ns}><office:body><office:spreadsheet><table:table table:name="Hoja">${rows}</table:table></office:spreadsheet></office:body></office:document-content>` },
  ]))));
  const full = '<table:table-cell office:value-type="string"><text:p>x</text:p></table:table-cell>';
  const repeated = await (await ods(`<table:table-row table:number-rows-repeated="1000000">${full}</table:table-row>`)).read(0, 500);
  assert.deepEqual([repeated.rows.length, repeated.rows[499]!.n, repeated.more], [500, 500, true]);
  const gap = await (await ods(`<table:table-row table:number-rows-repeated="1000000"><table:table-cell/></table:table-row><table:table-row>${full}</table:table-row>`)).read(0, 500);
  assert.deepEqual([gap.rows.length, gap.more], [500, true], 'empty rows before a value are not all built either');
  const wideRow = await (await ods(`<table:table-row><table:table-cell table:number-columns-repeated="16384" office:value-type="string"><text:p>x</text:p></table:table-cell></table:table-row>`)).read(0, 500);
  assert.deepEqual([wideRow.rows[0]!.cells.length, wideRow.cols, wideRow.wide], [MAX_COLS, MAX_COLS, true]);
});

test('odt: headings, spans with style, links, lists with bullets and numbers, tables, pictures', async () => {
  const doc = await readOdt(openPackage(u8(makeOdt([
    { h: 1, text: 'Aviso a los vecinos' },
    { p: ['El ', { text: 'martes', b: true }, ' se corta el ', { text: 'agua', i: true }, '. ', { text: 'Más', link: 'https://example.com/aviso' }] },
    { bullet: 'Llenad cubos' }, { number: 'Primero' }, { table: [['Hora', 'Zona'], ['9:00', 'Portal 1']] }, { image: true, alt: 'Plano' },
  ], tinyPng()))));
  const [h, p, b, n, t, img] = doc.blocks as [Para, Para, Para, Para, Table, Para];
  assert.equal(h.heading, 1);
  assert.deepEqual(p.inl.filter(isSpan).map((s) => [s.text, !!s.b, !!s.i, s.href ?? null]), [['El ', false, false, null], ['martes', true, false, null], [' se corta el ', false, false, null], ['agua', false, true, null], ['. ', false, false, null], ['Más', false, false, 'https://example.com/aviso']]);
  assert.deepEqual([b.marker, n.marker], ['•', '1.']);
  assert.equal(blocksText([t]), 'Hora\tZona\n9:00\tPortal 1');
  assert.deepEqual(img.inl, [{ img: 'Pictures/image1.png', alt: 'Plano' }]);
});

test('pptx and odp: slide by slide, title, bullets, pictures; charts say they are there', async () => {
  const slides = [{ title: 'Plan de otoño', bullets: ['Campaña', 'Precios'] }, { title: 'Ventas', image: { alt: 'Gráfico' }, chart: true }];
  const deck = await readPptx(openPackage(u8(makePptx(slides, tinyPng()))));
  assert.equal(deck.total, 2);
  assert.equal(deck.slides[0]!.title, 'Plan de otoño');
  assert.deepEqual(deck.slides[0]!.blocks.map((b) => blocksText([b])), ['• Campaña', '• Precios']);
  assert.deepEqual(deck.slides[1]!.blocks.map((b) => (b as Para).inl[0]), [{ img: 'ppt/media/image1.png', alt: 'Gráfico' }, { gap: 'chart' }]);
  const odp = await readOdp(openPackage(u8(makeOdp(slides, tinyPng()))));
  assert.equal(odp.slides[0]!.title, 'Plan de otoño');
  assert.deepEqual(odp.slides[0]!.blocks.map((b) => blocksText([b])), ['• Campaña', '• Precios']);
  assert.deepEqual((odp.slides[1]!.blocks[0] as Para).inl, [{ img: 'Pictures/image1.png', alt: 'Gráfico' }]);
});

test('epub: reading order, chapter titles from the navigation, chapter text without scripts', async () => {
  const pkg = openPackage(u8(makeEpub('Cuentos de otoño', [{ title: 'La castaña', html: '<h1>La castaña</h1><p>Había una vez <b>una</b> castaña.</p><script>alert(1)</script>' }, { title: 'El viento', html: '<h1>El viento</h1><p>Soplaba.</p>' }], tinyPng())));
  const book = await readEpub(pkg);
  assert.equal(book.title, 'Cuentos de otoño');
  assert.deepEqual(book.chapters, [{ path: 'OEBPS/text/ch1.xhtml', title: 'La castaña' }, { path: 'OEBPS/text/ch2.xhtml', title: 'El viento' }]);
  assert.equal(chapterText((await pkg.text(book.chapters[0]!.path))!.text), 'La castaña\nHabía una vez una castaña.');
});

test('rtf: code page, \\u escapes, bold and italics, heading, list, link, table; deep nesting refused', () => {
  const doc = readRtf(makeRtf());
  assert.equal(blocksText(doc.blocks), 'Nota para el equipo\nMañana revisamos el presupuesto y la propuesta de diseño.\nPrecio: 12€\nsegunda línea\n• Primer punto\nel plan\nConcepto\tImporte\nHorno\t706\nFin.');
  const [h, p, , li, link] = doc.blocks as Para[];
  assert.equal(h!.heading, 1);
  assert.deepEqual(p!.inl.filter(isSpan).filter((s) => s.b || s.i).map((s) => [s.text, !!s.b, !!s.i]), [['presupuesto', true, false], ['propuesta', false, true]]);
  assert.equal(li!.marker, '•');
  assert.equal((link!.inl[0] as { href?: string }).href, 'https://example.com/plan');
  assert.throws(() => readRtf('{\\rtf1 ' + '{'.repeat(1000) + 'x' + '}'.repeat(1000) + '}'), /too-deep/);
  assert.equal(blocksText(readRtf('{\\rtf1{\\*\\unknown secret}{\\fonttbl{\\f0 Arial;}}visible\\par}').blocks), 'visible');
});

test('docx: deep nesting is refused, not read; a package that is not Word says so', async () => {
  const deep = makeDocx([], undefined, { body: '<w:tbl><w:tr><w:tc>'.repeat(100) + '<w:p/>' + '</w:tc></w:tr></w:tbl>'.repeat(100) });
  await assert.rejects(readDocx(openPackage(u8(deep))), /too-deep/);
  await assert.rejects(readDocx(openPackage(u8(makeZip([{ name: 'x.txt', data: 'hola' }])))), /not-office/);
});

test('hostile counts: a list that starts at 1e400 ends, repeated ODF rows and cells stop at the document cap, shared strings are clipped', async () => {
  const W = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
  const numbering = `<w:numbering ${W}><w:abstractNum w:abstractNumId="1"><w:lvl w:ilvl="0"><w:start w:val="1e400"/><w:numFmt w:val="lowerLetter"/><w:lvlText w:val="%1)"/></w:lvl></w:abstractNum><w:num w:numId="5"><w:abstractNumId w:val="1"/></w:num></w:numbering>`;
  const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
  const docx = makeZip([
    { name: '_rels/.rels', data: `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="r1" Type="${R}/officeDocument" Target="word/document.xml"/></Relationships>` },
    { name: 'word/document.xml', data: `<w:document ${W}><w:body><w:p><w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="5"/></w:numPr></w:pPr><w:r><w:t>x</w:t></w:r></w:p></w:body></w:document>` },
    { name: 'word/_rels/document.xml.rels', data: `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="n" Type="${R}/numbering" Target="numbering.xml"/></Relationships>` },
    { name: 'word/numbering.xml', data: numbering },
  ]);
  assert.equal(((await readDocx(openPackage(u8(docx)))).blocks[0] as Para).marker, 'Infinity)');
  // A thousand tables, each a row of 100 cells repeated 10 000 times: some 10⁹ cells if believed.
  const ODF = 'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0"';
  const t = '<table:table><table:table-row table:number-rows-repeated="10000"><table:table-cell table:number-columns-repeated="100"><text:p>x</text:p></table:table-cell></table:table-row></table:table>';
  const odt = makeZip([{ name: 'content.xml', data: `<office:document-content ${ODF}><office:body><office:text>${t.repeat(1000)}</office:text></office:body></office:document-content>` }]);
  const doc = await readOdt(openPackage(u8(odt)));
  const cells = doc.blocks.reduce((n, b) => n + (b.kind === 'table' ? b.rows.reduce((m, r) => m + r.length, 0) : 0), 0);
  assert.ok(cells <= 50_100, String(cells));
  // The cell count is the bound that matters, not the clock.
  assert.equal(doc.cut, true);
  // One 100 KB shared string in every cell is shown clipped.
  const long = 'z'.repeat(100_000);
  const wb = await readXlsx(openPackage(u8(makeXlsx([{ name: 'H', rows: [[long, long]] }]))));
  assert.ok((await wb.read(0, 10)).rows[0]!.cells[0]!.v.length <= 32 * 1024 + 1);
});

test('package: the budget is taken before inflating (reads at the same time cannot all pass it); a fresh pass has its own', async () => {
  const zeros = new Uint8Array(1024 * 1024);
  const pkg = openPackage(u8(makeZip(Array.from({ length: 10 }, (_, i) => ({ name: `p${i}.bin`, data: zeros })))), { ...LIMITS, maxTotal: 3 * 1024 * 1024 });
  const all = await Promise.allSettled(Array.from({ length: 10 }, (_, i) => pkg.bytes(`p${i}.bin`)));
  assert.equal(all.filter((r) => r.status === 'fulfilled').length, 3);
  assert.equal((await pkg.fresh().bytes('p9.bin'))?.data.length, 1024 * 1024);
});

test('officeText: the same readers give plain text without any DOM (search index)', async () => {
  assert.equal(typeof (globalThis as { DOMParser?: unknown }).DOMParser, 'undefined');
  assert.equal(await officeText('acta.docx', u8(makeDocx([{ h: 1, text: 'Acta' }, { p: ['Texto'] }]))), 'Acta\nTexto');
  assert.equal(await officeText('cuentas.xlsx', u8(makeXlsx([{ name: 'Hoja1', rows: [['a', 1]] }]))), 'Hoja1\na\t1');
  assert.equal(await officeText('plan.pptx', u8(makePptx([{ title: 'Uno', bullets: ['dos'] }]))), 'Uno\n• dos');
  assert.equal(await officeText('libro.epub', u8(makeEpub('Libro', [{ title: 'C', html: '<p>hola</p>' }]))), 'Libro\n\nhola');
  assert.match(await officeText('nota.rtf', new TextEncoder().encode(makeRtf())), /Mañana revisamos/);
  assert.deepEqual(['a.DOCX', 'b.ots', 'c.doc', 'd.xls', 'e.epub'].map(officeFormat), ['docx', 'ods', null, null, 'epub']);
});

test('rtf: a footnote or a header with \\par leaves the paragraph whole; \\binN skips its raw bytes', () => {
  const doc = readRtf('{\\rtf1\\ansi{\\header \\pard Cabecera\\par}Antes{\\footnote \\pard nota al pie\\par\\pard otra\\par} después\\par{\\*\\pict\\bin6 \\par}{}Fin.\\par}');
  assert.equal(blocksText(doc.blocks), 'Antes después\nFin.');
  // Raw bytes after \bin that look like RTF are not read as RTF.
  assert.equal(blocksText(readRtf('{\\rtf1 a{\\pict\\bin4 {\\b}x}b\\par}').blocks), 'ab');
});

test('xlsx: [h]:mm:ss durations go past 24 hours (custom and built-in 46)', async () => {
  const { elapsed } = await import('../src/shared/office/xlsx.ts');
  assert.deepEqual([elapsed(1.5), elapsed(0.0625), elapsed(-0.5), elapsed(30)], ['36:00:00', '1:30:00', '-12:00:00', '720:00:00']);
  assert.deepEqual([elapsed(0.01, 'm'), elapsed(1, 'm'), elapsed(0.01, 's')], ['14:24', '1440:00', '864']);
  const wb = await readXlsx(openPackage(u8(makeXlsx([{ name: 'H', rows: [['Horas', { hours: 1.75 }]] }]))));
  assert.deepEqual((await wb.read(0, 10)).rows[0]!.cells[1], { v: '42:00:00', num: true });
});

test('ods: a table inside a cell is part of the cell, not another sheet', async () => {
  const ODF = 'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0"';
  const inner = '<table:table table:name="Dentro"><table:table-row><table:table-cell><text:p>in</text:p></table:table-cell></table:table-row></table:table>';
  const content = `<office:document-content ${ODF}><office:body><office:spreadsheet><table:table table:name="Una"><table:table-row><table:table-cell><text:p>a</text:p>${inner}</table:table-cell></table:table-row></table:table><table:table table:name="Dos"><table:table-row><table:table-cell><table:table/></table:table-cell></table:table-row></table:table><table:table table:name="Tres"><table:table-row><table:table-cell><text:p>tres</text:p></table:table-cell></table:table-row></table:table></office:spreadsheet></office:body></office:document-content>`;
  const wb = await readOds(openPackage(u8(makeZip([{ name: 'content.xml', data: content }]))));
  assert.deepEqual(wb.sheets.map((s) => s.name), ['Una', 'Dos', 'Tres']);
  // Reading a sheet after the one with the inner table gives that sheet, not the inner table.
  assert.deepEqual((await wb.read(0, 10)).rows.map((r) => r.cells[0]?.v), ['a\nin']);
  assert.deepEqual((await wb.read(1, 10)).rows, []);
  assert.deepEqual((await wb.read(2, 10)).rows.map((r) => r.cells[0]?.v), ['tres']);
});

test('safeHref: only web and mail links, whatever the case and spaces', async () => {
  const { safeHref } = await import('../src/shared/office/ooxml.ts');
  for (const ok of ['https://example.com', 'HTTP://example.com/x', ' mailto:ana@example.com ']) assert.ok(safeHref(ok), ok);
  for (const bad of ['javascript:alert(1)', 'JavaScript:alert(1)', ' javascript:x', 'data:text/html,<b>', 'file:///etc/passwd', 'vbscript:x', '//example.com', 'ftp://x', '', undefined]) assert.equal(safeHref(bad), undefined, String(bad));
});

test('pptx and odp tables: rows and cells, a merged cell spans two columns and the covered one is not repeated', async () => {
  const slides = [{ title: 'Precios', table: [['Producto y precio', 'x'], ['Abrigo', '89 €']] }];
  const pptx = await readPptx(openPackage(u8(makePptx(slides))));
  const t1 = pptx.slides[0]!.blocks.find((b): b is Table => b.kind === 'table')!;
  assert.equal(t1.rows[0]![0]!.span, 2);
  assert.deepEqual(t1.rows[0]![1]!.blocks, []);
  assert.equal(blocksText([t1]), 'Producto y precio\t\nAbrigo\t89 €');
  const odp = await readOdp(openPackage(u8(makeOdp(slides))));
  const t2 = odp.slides[0]!.blocks.find((b): b is Table => b.kind === 'table')!;
  assert.equal(t2.rows[0]!.length, 1);
  assert.equal(t2.rows[0]![0]!.span, 2);
  assert.equal(blocksText([t2]), 'Producto y precio\nAbrigo\t89 €');
});

test('package: a ZIP64 directory (sizes and offsets in the extra field, the 64-bit end record)', async () => {
  const zip = makeZip([{ name: 'a.xml', data: '<a>uno</a>' }, { name: 'b.png', data: tinyPng(), store: true }], { zip64: true });
  assert.equal(zip.readUInt32LE(zip.length - 22 - 20 - 56), 0x06064b50);
  const pkg = openPackage(u8(zip));
  assert.deepEqual(pkg.names(), ['a.xml', 'b.png']);
  assert.equal((await pkg.text('a.xml'))?.text, '<a>uno</a>');
  assert.equal((await pkg.bytes('b.png'))?.data.length, tinyPng().length);
});
