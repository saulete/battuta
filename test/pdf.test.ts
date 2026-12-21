import { test } from 'node:test';
import assert from 'node:assert/strict';
import { deflateSync, inflateSync } from 'node:zlib';
import { extractText, getDocumentProxy, getResolvedPDFJS } from 'unpdf';
import { PdfError, renderPdf, type PdfBlock, type PdfDocument } from '../src/core/pdf/index.ts';

/**
 * Battuta's PDF writer (src/core/pdf/), through its door: every file is read back with pdf.js, as a
 * reader would, and checked for what it says, where, and on which page. All invented.
 */

/** An 8×4 red JPEG. */
const JPEG = Buffer.from('/9j/4AAQSkZJRgABAQAASABIAAD/4QBMRXhpZgAATU0AKgAAAAgAAYdpAAQAAAABAAAAGgAAAAAAA6ABAAMAAAABAAEAAKACAAQAAAABAAAACKADAAQAAAABAAAABAAAAAD/7QA4UGhvdG9zaG9wIDMuMAA4QklNBAQAAAAAAAA4QklNBCUAAAAAABDUHYzZjwCyBOmACZjs+EJ+/8AAEQgABAAIAwEiAAIRAQMRAf/EAB8AAAEFAQEBAQEBAAAAAAAAAAABAgMEBQYHCAkKC//EALUQAAIBAwMCBAMFBQQEAAABfQECAwAEEQUSITFBBhNRYQcicRQygZGhCCNCscEVUtHwJDNicoIJChYXGBkaJSYnKCkqNDU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6g4SFhoeIiYqSk5SVlpeYmZqio6Slpqeoqaqys7S1tre4ubrCw8TFxsfIycrS09TV1tfY2drh4uPk5ebn6Onq8fLz9PX29/j5+v/EAB8BAAMBAQEBAQEBAQEAAAAAAAABAgMEBQYHCAkKC//EALURAAIBAgQEAwQHBQQEAAECdwABAgMRBAUhMQYSQVEHYXETIjKBCBRCkaGxwQkjM1LwFWJy0QoWJDThJfEXGBkaJicoKSo1Njc4OTpDREVGR0hJSlNUVVZXWFlaY2RlZmdoaWpzdHV2d3h5eoKDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uLj5OXm5+jp6vLz9PX29/j5+v/bAEMACQkJCQkJEAkJEBYQEBAWHhYWFhYeJh4eHh4eJi4mJiYmJiYuLi4uLi4uLjc3Nzc3N0BAQEBASEhISEhISEhISP/bAEMBCwwMEhESHxERH0szKjNLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS//dAAQAAf/aAAwDAQACEQMRAD8A5WiiivKPvj//2Q==', 'base64');

/** A PNG made here: RGBA (alpha) or RGB, each row with the filter given; `idat` replaces its image data. */
function png(w: number, h: number, alpha: boolean, filter = 0, idat?: Buffer): Uint8Array {
  const ch = alpha ? 4 : 3;
  const rows: number[] = [];
  for (let y = 0; y < (idat ? 0 : h); y++) {
    rows.push(filter);
    for (let x = 0; x < w; x++) rows.push(...(alpha ? [0, 120, 200, x % 2 ? 255 : 80] : [0, 120, 200]));
  }
  const crcTable = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
  const crc = (b: Buffer) => { let c = 0xffffffff; for (const x of b) c = crcTable[(c ^ x) & 255]! ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
  const chunk = (type: string, data: Buffer) => { const t = Buffer.concat([Buffer.from(type, 'latin1'), data]); const len = Buffer.alloc(4); len.writeUInt32BE(data.length); const c = Buffer.alloc(4); c.writeUInt32BE(crc(t)); return Buffer.concat([len, t, c]); };
  const head = Buffer.alloc(13); head.writeUInt32BE(w, 0); head.writeUInt32BE(h, 4); head[8] = 8; head[9] = alpha ? 6 : 2;
  void ch;
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', head), chunk('IDAT', idat ?? deflateSync(Buffer.from(rows))), chunk('IEND', Buffer.alloc(0))]);
}

async function read(bytes: Uint8Array) {
  const pdf = await getDocumentProxy(new Uint8Array(bytes));
  const { totalPages, text } = await extractText(pdf, { mergePages: false });
  return { pdf, pages: totalPages, text: text as string[] };
}

/** The page contents as written, their streams inflated. */
function contents(bytes: Uint8Array): string {
  const s = Buffer.from(bytes).toString('latin1');
  const out: string[] = [];
  for (const m of s.matchAll(/\/Filter \/FlateDecode[^>]*>>\s*stream\n/g)) {
    const start = m.index + m[0].length;
    try { out.push(inflateSync(Buffer.from(s.slice(start, s.indexOf('endstream', start)), 'latin1')).toString('latin1')); } catch { /* a picture's data */ }
  }
  return out.join('\n');
}

const doc = (blocks: PdfBlock[], more: Partial<PdfDocument> = {}): PdfDocument => ({ title: 'Informe de prueba', lang: 'es', blocks, ...more });

test('a cover without header or footer, the contents with the page each part landed on, and every other page numbered «n / total»', async () => {
  const facts = Array.from({ length: 120 }, (_, i) => `Punto número ${i + 1}, con su nota y su fecha.`);
  const r = renderPdf(doc([
    { type: 'space', size: 150 },
    { type: 'title', text: 'Documento de prueba' },
    { type: 'paragraph', text: '¿Qué contiene?', italic: true },
    { type: 'fields', rows: [{ label: 'Tipo', value: 'Ejemplo' }] },
    { type: 'notice', text: 'Un aviso en la portada.' },
    { type: 'pageBreak' },
    { type: 'heading', level: 2, text: 'Índice' },
    { type: 'contents', entries: [{ anchor: 'puntos', text: 'Puntos', level: 1, note: '120' }, { anchor: 'preguntas', text: 'Preguntas', level: 2 }] },
    { type: 'heading', level: 1, text: 'Puntos', anchor: 'puntos', bookmark: true },
    { type: 'list', ordered: true, items: facts },
    { type: 'heading', level: 1, text: 'Preguntas', anchor: 'preguntas', bookmark: true },
    { type: 'paragraph', text: 'Lo que falta saber.' },
  ], { header: { left: 'Documento de prueba', right: 'Confidencial' }, footer: { left: 'Informe', right: '{page} / {pages}' }, plain: 1 }));
  const { pdf, pages, text } = await read(r.bytes);
  assert.equal(pages, r.pages);
  assert.ok(pages >= 5, 'the list goes on over several pages');
  assert.match(text[0]!, /Documento de prueba/);
  assert.doesNotMatch(text[0]!, /Confidencial|\d+ \/ \d+/, 'the cover goes bare');
  for (let i = 1; i < pages; i++) assert.match(text[i]!, new RegExp(`${i + 1} / ${pages}`), `page ${i + 1} is numbered`);
  const puntos = text.findIndex((t, i) => i > 1 && /^Puntos/m.test(t)) + 1;
  const preguntas = text.findIndex((t, i) => i > 1 && /^Preguntas/m.test(t)) + 1;
  assert.equal(puntos, 3, 'a chapter starts its own page');
  assert.match(text[1]!, new RegExp(`Puntos · 120 ${puntos}`));
  assert.match(text[1]!, new RegExp(`Preguntas ${preguntas}`));
  assert.ok(text.join('\n').includes('Punto número 120'));
  const outline = await pdf.getOutline();
  assert.deepEqual(outline.map((o: { title: string }) => o.title), ['Puntos', 'Preguntas']);
  const links = await (await pdf.getPage(2)).getAnnotations();
  assert.equal(links.filter((a: { dest?: unknown }) => a.dest).length, 2, 'each entry of the contents goes to its page');
});

test('a table repeats its header on every page it crosses, and a row taller than a page goes on in slices', async () => {
  const rows = Array.from({ length: 90 }, (_, i) => [String(i + 1), `Fila ${i + 1}`]);
  const tall = Array.from({ length: 140 }, (_, i) => `línea ${i + 1}`).join('\n');
  const r = renderPdf(doc([{ type: 'table', columns: [{ weight: 1, align: 'right' }, { weight: 4 }], header: ['Número', 'Texto'], rows: [...rows, ['91', tall]] }]));
  const { pages, text } = await read(r.bytes);
  assert.ok(pages >= 4);
  for (const t of text) assert.match(t, /Número Texto/, 'every page has the header');
  const all = text.join('\n');
  assert.ok(all.includes('Fila 90') && all.includes('línea 1') && all.includes('línea 140'));
});

test('text: Spanish and typographic characters as they are, a long word cut, a line break and a tab, links that open, a covered name as a box', async () => {
  const long = 'x'.repeat(400);
  const r = renderPdf(doc([
    { type: 'paragraph', text: 'Año, acción, ñandú: 12 € — “citas” y ‘otras’ … • ł 中' },
    { type: 'paragraph', text: long },
    { type: 'paragraph', text: [{ text: 'Primera línea\nsegunda\tcon tabulador' }, { text: ' [3]', sup: true }, { text: ' fuente', link: 'https://example.com/a' }, { text: ' otra', link: 'javascript:alert(1)' }] },
    { type: 'list', items: ['uno\ndos'] },
    { type: 'fields', rows: [{ label: 'Valor', value: 'arriba\nabajo' }] },
    { type: 'table', columns: [{ weight: 1 }], rows: [['celda\npartida']] },
    { type: 'paragraph', text: 'Lo dijo [████] en su casa.' },
  ]));
  const { pdf, text } = await read(r.bytes);
  const all = text.join('\n');
  assert.match(all, /Año, acción, ñandú: 12 € — “citas” y ‘otras’ … • l \?/);
  assert.equal(all.replace(/\s/g, '').match(/x+/g)!.join('').length, 400, 'nothing of a long word is lost');
  assert.ok(all.split('\n').filter((l) => /^x+$/.test(l.trim())).length >= 2, 'a long word goes over lines');
  assert.match(all, /Primera línea\nsegunda con tabulador/);
  assert.match(all, /uno\ndos/);
  assert.match(all, /arriba\nabajo/);
  assert.match(all, /celda\npartida/);
  assert.match(all, /Lo dijo \[ *\] en su casa\./, 'the covered name has no letters');
  assert.doesNotMatch(all, /\[\?/);
  const links = await (await pdf.getPage(1)).getAnnotations();
  assert.deepEqual(links.map((a: { url?: string }) => a.url).filter(Boolean), ['https://example.com/a'], 'only a web address is a link');
});

test('pictures: a JPEG as it is, a PNG with transparency with its mask, one without; a drawing cuts what goes out of its box', async () => {
  const r = renderPdf(doc([
    { type: 'image', data: JPEG, width: 200, caption: 'Una foto' },
    { type: 'image', data: png(16, 8, true, 1) },
    { type: 'image', data: png(16, 8, false, 4) },
    { type: 'drawing', width: 300, height: 100, shapes: [
      { kind: 'image', x: -50, y: -50, w: 200, h: 200, data: png(4, 4, false) },
      { kind: 'path', points: [[0, 0], [300, 100], [0, 100]], close: true, fill: '#3366cc', opacity: 0.3 },
      { kind: 'circle', x: 20, y: 20, r: 5, fill: '#cc0000', stroke: '#ffffff' },
      { kind: 'text', x: 150, y: 50, text: 'Marca', align: 'center' },
    ], caption: 'Mapa' },
  ]));
  const text = Buffer.from(r.bytes).toString('latin1');
  assert.match(text, /\/DCTDecode/);
  assert.match(text, /\/SMask \d+ 0 R/);
  assert.match(text, /\/Predictor 15/);
  const { pdf, text: words } = await read(r.bytes);
  assert.match(words.join(' '), /Una foto[\s\S]*Marca[\s\S]*Mapa/);
  const { OPS } = await getResolvedPDFJS();
  const ops = await (await pdf.getPage(1)).getOperatorList();
  assert.equal(ops.fnArray.filter((f: number) => f === OPS.paintImageXObject).length, 4, 'every picture is drawn');
  assert.ok(ops.fnArray.includes(OPS.clip), 'the drawing is cut to its box');
});

test('the same document gives the same bytes; too many pages, too many bytes and a picture it cannot read are refused', () => {
  const d = doc([{ type: 'heading', level: 1, text: 'Uno', bookmark: true }, { type: 'paragraph', text: 'Igual.' }, { type: 'image', data: JPEG }]);
  assert.deepEqual(renderPdf(d).bytes, renderPdf(d).bytes);
  assert.doesNotMatch(Buffer.from(renderPdf(d).bytes).toString('latin1'), /Producer|CreationDate|Battuta/);
  const many = doc(Array.from({ length: 6 }, () => [{ type: 'paragraph', text: 'p' }, { type: 'pageBreak' }] as PdfBlock[]).flat());
  assert.throws(() => renderPdf(many, { pages: 3, bytes: 1e9 }), (e) => e instanceof PdfError && e.code === 'pages');
  assert.throws(() => renderPdf(d, { pages: 10, bytes: 500 }), (e) => e instanceof PdfError && e.code === 'bytes');
  assert.throws(() => renderPdf(doc([{ type: 'image', data: new Uint8Array([1, 2, 3]) }])), (e) => e instanceof PdfError && e.code === 'image');
  const interlaced = Buffer.from(png(2, 2, false));
  interlaced[28] = 1;
  assert.throws(() => renderPdf(doc([{ type: 'image', data: interlaced }])), (e) => e instanceof PdfError && e.code === 'image');
});

test('an empty document is one blank page; a letter-size one has its own size', async () => {
  const { pages } = await read(renderPdf(doc([])).bytes);
  assert.equal(pages, 1);
  const { pdf } = await read(renderPdf(doc([{ type: 'paragraph', text: 'x' }], { size: 'letter', font: 'sans' })).bytes);
  assert.deepEqual((await pdf.getPage(1)).view, [0, 0, 612, 792]);
});

test('a picture bigger than the writer reads is refused from its header, and image data longer than its size says too', () => {
  const t = Date.now();
  // A few bytes that say 20000 × 20000 with transparency: decoded, 1.6 GB.
  const huge = png(20000, 20000, true, 0, deflateSync(Buffer.alloc(64)));
  assert.throws(() => renderPdf(doc([{ type: 'image', data: huge }])), (e) => e instanceof PdfError && e.code === 'image');
  assert.throws(() => renderPdf(doc([{ type: 'drawing', width: 10, height: 10, shapes: [{ kind: 'image', x: 0, y: 0, w: 10, h: 10, data: png(20000, 20000, false, 0, deflateSync(Buffer.alloc(64))) }] }])), (e) => e instanceof PdfError && e.code === 'image');
  // 4 × 4 that inflates to 8 MB.
  const bomb = png(4, 4, true, 0, deflateSync(Buffer.alloc(8 * 1024 * 1024)));
  assert.throws(() => renderPdf(doc([{ type: 'image', data: bomb }])), (e) => e instanceof PdfError && e.code === 'image');
  assert.ok(Date.now() - t < 2000, 'refused without decoding');
});

test('accents written apart come out whole; a covered name in a drawing, the header and the footer is a box, never a «?»', async () => {
  const r = renderPdf(doc([
    { type: 'paragraph', text: 'Jose\u0301 Nu\u0301n\u0303ez' },
    { type: 'drawing', width: 200, height: 40, shapes: [{ kind: 'text', x: 0, y: 20, text: 'Lo vio ████' }] },
  ], { header: { left: 'Arriba ██' }, footer: { left: 'Abajo ███' } }));
  const { text } = await read(r.bytes);
  const all = text.join('\n');
  assert.match(all, /José Núñez/);
  assert.doesNotMatch(all, /\?/);
  const c = contents(r.bytes);
  assert.doesNotMatch(c, /\([^)]*\?[^)]*\) Tj/, 'no block is written as a letter');
  assert.ok((c.match(/ re f Q/g) ?? []).length >= 3, 'each covered run is a filled box');
});
