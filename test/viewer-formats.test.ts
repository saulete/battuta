import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { crc32, deflateRawSync } from 'node:zlib';
import { Files } from '../src/system/files.ts';
import { shownAs, sniff, wrongType } from '../src/system/file-types.ts';
import { decodeText, encodeText } from '../src/system/text-encoding.ts';
import { listZip, readZipEntry } from '../src/system/zip.ts';
import { tempDir } from './helpers.ts';

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52]);
const PDF = Buffer.from('%PDF-1.4\n%invented\n');
const MP3 = Buffer.concat([Buffer.from('ID3'), Buffer.from([3, 0, 0, 0, 0, 0])]);
const WAV = Buffer.concat([Buffer.from('RIFF'), Buffer.from([0, 0, 0, 0]), Buffer.from('WAVEfmt ')]);
const OGG = Buffer.from('OggS\0\x02');
const WEBM = Buffer.from([0x1a, 0x45, 0xdf, 0xa3, 0, 0]);

interface ZipItem { name: string; data?: Buffer; method?: 0 | 8; flags?: number; nameBytes?: Buffer; size?: number; crc?: number }

/** A ZIP written by hand, as the tools do; `zip64` writes its end records in the 64-bit form. */
function makeZip(items: ZipItem[], zip64 = false): Buffer {
  const locals: Buffer[] = []; const cds: Buffer[] = [];
  let offset = 0;
  for (const it of items) {
    const data = it.data ?? Buffer.alloc(0);
    const packed = it.method === 0 ? data : deflateRawSync(data);
    const name = it.nameBytes ?? Buffer.from(it.name, 'utf8');
    const flags = it.flags ?? (it.nameBytes ? 0 : 0x800);
    const crc = it.crc ?? crc32(data);
    const size = it.size ?? data.length;
    const loc = Buffer.alloc(30);
    loc.writeUInt32LE(0x04034b50, 0); loc.writeUInt16LE(20, 4); loc.writeUInt16LE(flags, 6); loc.writeUInt16LE(it.method ?? 8, 8);
    loc.writeUInt32LE(crc, 14); loc.writeUInt32LE(packed.length, 18); loc.writeUInt32LE(size, 22); loc.writeUInt16LE(name.length, 26);
    const cd = Buffer.alloc(46);
    cd.writeUInt32LE(0x02014b50, 0); cd.writeUInt16LE(20, 4); cd.writeUInt16LE(20, 6); cd.writeUInt16LE(flags, 8); cd.writeUInt16LE(it.method ?? 8, 10);
    cd.writeUInt16LE((10 << 11) | (30 << 5), 12); cd.writeUInt16LE(((2026 - 1980) << 9) | (11 << 5) | 4, 14);
    cd.writeUInt32LE(crc, 16); cd.writeUInt32LE(packed.length, 20); cd.writeUInt32LE(size, 24); cd.writeUInt16LE(name.length, 28); cd.writeUInt32LE(offset, 42);
    locals.push(loc, name, packed); cds.push(cd, name);
    offset += 30 + name.length + packed.length;
  }
  const cd = Buffer.concat(cds);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  if (!zip64) {
    eocd.writeUInt16LE(items.length, 8); eocd.writeUInt16LE(items.length, 10); eocd.writeUInt32LE(cd.length, 12); eocd.writeUInt32LE(offset, 16);
    return Buffer.concat([...locals, cd, eocd]);
  }
  const rec = Buffer.alloc(56);
  rec.writeUInt32LE(0x06064b50, 0); rec.writeBigUInt64LE(44n, 4); rec.writeBigUInt64LE(BigInt(items.length), 24); rec.writeBigUInt64LE(BigInt(items.length), 32);
  rec.writeBigUInt64LE(BigInt(cd.length), 40); rec.writeBigUInt64LE(BigInt(offset), 48);
  const loc = Buffer.alloc(20);
  loc.writeUInt32LE(0x07064b50, 0); loc.writeBigUInt64LE(BigInt(offset + cd.length), 8); loc.writeUInt32LE(1, 16);
  eocd.writeUInt16LE(0xffff, 8); eocd.writeUInt16LE(0xffff, 10); eocd.writeUInt32LE(0xffffffff, 12); eocd.writeUInt32LE(0xffffffff, 16);
  return Buffer.concat([...locals, cd, rec, loc, eocd]);
}

test('types: audio, video and archives are shown; a lying extension shows what the bytes are', () => {
  assert.equal(shownAs('a.mp3', MP3)?.kind, 'audio');
  assert.equal(shownAs('a.wav', WAV)?.type, 'audio/wav');
  assert.equal(shownAs('a.ogg', OGG)?.type, 'audio/ogg');
  assert.equal(shownAs('a.webm', WEBM)?.kind, 'video');
  assert.equal(shownAs('a.zip', makeZip([{ name: 'x.txt', data: Buffer.from('x') }]))?.kind, 'archive');
  // A photo.jpg that is a PNG, a PNG without extension, a .pdf that is a picture.
  assert.deepEqual(shownAs('photo.jpg', PNG), { type: 'image/png', kind: 'image', sniffed: '.png' });
  assert.deepEqual(shownAs('LEEME', PNG), { type: 'image/png', kind: 'image', sniffed: '.png' });
  assert.equal(shownAs('factura.pdf', PNG)?.type, 'image/png');
  // A book is a ZIP inside: listed, and its name does not lie.
  assert.deepEqual(shownAs('guide.epub', makeZip([{ name: 'mimetype', data: Buffer.from('application/epub+zip'), method: 0 }])), { type: 'application/zip', kind: 'archive', sniffed: null });
  // Never sniffed into SVG, HTML or text; text stays text.
  assert.equal(shownAs('notes.txt', Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"></svg>')), null);
  assert.equal(shownAs('page.dat', Buffer.from('<!doctype html><script>1</script>')), null);
  assert.equal(shownAs('notes.txt', Buffer.from('%PDF-1.4 plain words')), null, 'a text file is what its name says');
  assert.equal(sniff(Buffer.from([0, 0, 1, 0])), null, 'ico is too weak to sniff');
  assert.equal(sniff(Buffer.from([0xff, 0xfb, 0x90])), null, 'a bare MP3 frame too');
  assert.equal(sniff(Buffer.alloc(0)), null);
  // The name promises a type the bytes are not (an HTML page saved as .pdf).
  assert.ok(wrongType('factura.pdf', Buffer.from('<!doctype html>')));
  assert.ok(!wrongType('notes.txt', Buffer.from('hola')));
  assert.ok(!wrongType('empty.pdf', Buffer.alloc(0)));
});

test('text: Windows-1252 and UTF-16 are read as such and written back byte for byte', () => {
  const cp = Buffer.from([0x43, 0x61, 0x66, 0xe9, 0x20, 0x80, 0x35, 0x0d, 0x0a, 0x81]);
  assert.deepEqual(decodeText(cp), { text: 'Café €5\r\n\u0081', encoding: 'windows-1252' });
  assert.deepEqual(encodeText('Café €5\r\n\u0081', 'windows-1252'), cp);
  assert.throws(() => encodeText('Año 🏠', 'windows-1252'), /🏠/);
  const le = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from('Año', 'utf16le')]);
  assert.deepEqual(decodeText(le), { text: '﻿Año', encoding: 'utf-16le' });
  assert.deepEqual(encodeText('﻿Año', 'utf-16le'), le);
  const be = Buffer.from(le).swap16();
  assert.deepEqual(decodeText(be), { text: '﻿Año', encoding: 'utf-16be' });
  assert.deepEqual(encodeText('﻿Año', 'utf-16be'), be);
  // UTF-8 keeps its BOM; binaries stay binaries.
  const bom = Buffer.from('﻿a;b\n', 'utf8');
  assert.deepEqual(decodeText(bom), { text: '﻿a;b\n', encoding: 'utf-8' });
  assert.deepEqual(encodeText('﻿a;b\n', 'utf-8'), bom);
  assert.equal(decodeText(Buffer.from([0x41, 0, 0x42])), null);
  assert.equal(decodeText(Buffer.from([0xe9, 1, 2, 3, 4, 5, 6, 0x41])), null, 'not UTF-8 and full of controls');
  assert.equal(decodeText(Buffer.from([0xff, 0xfe, 0x41])), null, 'UTF-16 with an odd length');
  assert.equal(decodeText(Buffer.from('ab\x01\x02\x03\x04 valid utf-8 but controls')), null, 'controls count for UTF-8 too');
});

test('Files: reads, views and saves with what it found', async () => {
  const t = await tempDir();
  const root = join(t.dir, 'work');
  await mkdir(root, { recursive: true });
  try {
    const cp = Buffer.from('Notas: caf\xe9 y ma\xf1ana\n', 'latin1');
    await writeFile(join(root, 'notas.txt'), cp);
    await writeFile(join(root, 'foto.jpg'), PNG);
    await writeFile(join(root, 'factura.pdf'), '<!doctype html><p>Sesión caducada</p>');
    await writeFile(join(root, 'voz.mp3'), MP3);
    const f = new Files(root, join(t.dir, 'trash'));
    const r = await f.read('notas.txt');
    assert.deepEqual([r.text, r.encoding, r.binary], ['Notas: café y mañana\n', 'windows-1252', false]);
    const saved = await f.write('notas.txt', 'Notas: café, mañana y señal\n', r.etag);
    assert.deepEqual(await readFile(join(root, 'notas.txt')), Buffer.from('Notas: caf\xe9, ma\xf1ana y se\xf1al\n', 'latin1'));
    assert.equal(saved.etag, (await f.read('notas.txt')).etag);
    await assert.rejects(f.write('notas.txt', 'con 🏠', saved.etag), /encoding/);
    // UTF-8 with one broken byte stays UTF-8 (with �) and is never saved; a new file is UTF-8.
    await writeFile(join(root, 'roto.txt'), Buffer.concat([Buffer.from('Año nuevo, señal '), Buffer.from([0xff]), Buffer.from(' y más\n')]));
    const broken = await f.read('roto.txt');
    assert.deepEqual([broken.encoding, broken.damaged, broken.text], ['utf-8', true, 'Año nuevo, señal \ufffd y más\n']);
    await assert.rejects(f.write('roto.txt', 'x', broken.etag), /damaged/);
    await f.write('nuevo.txt', 'Año 🏠', null);
    assert.equal(await readFile(join(root, 'nuevo.txt'), 'utf8'), 'Año 🏠');
    const photo = await f.read('foto.jpg');
    assert.deepEqual([photo.preview, photo.sniffed, photo.openable, photo.wrongType], ['image', '.png', false, false]);
    const typeOf = async (rel: string) => { const v = await f.view(rel); v.stream.destroy(); return v.type; };
    assert.equal(await typeOf('foto.jpg'), 'image/png');
    const fake = await f.read('factura.pdf');
    assert.deepEqual([fake.preview, fake.wrongType, fake.openable], [null, true, false]);
    assert.match(fake.text ?? '', /Sesión caducada/);
    await assert.rejects(f.view('factura.pdf'), /not-viewable/);
    assert.deepEqual([(await f.read('voz.mp3')).preview, await typeOf('voz.mp3')], ['audio', 'audio/mpeg']);
    // Never served inline: a .png that is an SVG, a .jpg that is a web page, an archive.
    await writeFile(join(root, 'trap.png'), '<svg xmlns="http://www.w3.org/2000/svg"><script>1</script></svg>');
    await writeFile(join(root, 'trap.jpg'), '<!doctype html><script>1</script>');
    await writeFile(join(root, 'pack.zip'), Buffer.from('PK\x03\x04 rest'));
    for (const no of ['trap.png', 'trap.jpg', 'pack.zip']) await assert.rejects(f.view(no), /not-viewable/, no);
  } finally { await t.cleanup(); }
});

test('ZIP: lists, opens one entry, and refuses bombs, locks, unknown methods and broken archives', async () => {
  const t = await tempDir();
  const root = join(t.dir, 'work');
  await mkdir(root, { recursive: true });
  try {
    const bomb = Buffer.alloc(3 * 1024 * 1024, 0x41);
    await writeFile(join(root, 'docs.zip'), makeZip([
      { name: 'facturas/', method: 0 },
      { name: 'facturas/enero.txt', data: Buffer.from('Total: 120 €\n') },
      { name: 'facturas/foto.png', data: PNG, method: 0 },
      { name: '../../evil.txt', data: Buffer.from('only a name') },
      { name: 'cerrado.txt', data: Buffer.from('x'), flags: 0x801 },
      { name: 'bzip.txt', data: Buffer.from('x'), method: 0 },
      { name: 'grande.txt', data: bomb },
      { name: 'miente.txt', data: bomb, size: 10 },
      { name: 'roto.txt', data: Buffer.from('hola'), crc: 1 },
      { name: 'dos', nameBytes: Buffer.from([0x43, 0x61, 0x66, 0x82, 0x2e, 0x74, 0x78, 0x74]), data: Buffer.from('cp437') },
    ]));
    // bzip.txt claims method 12 (bzip2), which is not supported.
    const z = await readFile(join(root, 'docs.zip'));
    const cdAt = z.lastIndexOf(Buffer.from('bzip.txt')) - 46;
    z.writeUInt16LE(12, cdAt + 10);
    await writeFile(join(root, 'docs.zip'), z);
    const f = new Files(root, join(t.dir, 'trash'));
    const list = await f.archive('docs.zip');
    assert.equal(list.total, 10);
    const by = new Map(list.entries.map((e) => [e.name, e]));
    const at = (name: string) => by.get(name)!.index;
    assert.deepEqual(by.get('facturas/'), { index: 0, name: 'facturas/', dir: true, size: 0, packed: 0, mtime: '2026-11-04T10:30:00', encrypted: false, supported: true });
    assert.ok(by.get('../../evil.txt'), 'listed as a name, never extracted');
    assert.deepEqual([by.get('cerrado.txt')!.encrypted, by.get('cerrado.txt')!.supported, by.get('bzip.txt')!.supported], [true, false, false]);
    assert.ok(by.has('Café.txt'), 'old DOS names (CP437)');

    assert.deepEqual(await f.archiveEntry('docs.zip', at('facturas/enero.txt'), 'text'), { kind: 'text', text: 'Total: 120 €\n', binary: false, tooBig: false, encoding: 'utf-8' });
    const png = await f.archiveEntry('docs.zip', at('facturas/foto.png'), 'view');
    assert.deepEqual(png.kind === 'bytes' && [png.type, png.data], ['image/png', PNG]);
    await assert.rejects(f.archiveEntry('docs.zip', at('facturas/enero.txt'), 'view'), /not-viewable/);
    const raw = await f.archiveEntry('docs.zip', at('../../evil.txt'), 'raw');
    assert.deepEqual(raw.kind === 'bytes' && [raw.name, raw.type], ['evil.txt', 'application/octet-stream']);
    await assert.rejects(f.archiveEntry('docs.zip', at('cerrado.txt'), 'text'), /encrypted/);
    await assert.rejects(f.archiveEntry('docs.zip', at('bzip.txt'), 'text'), /unsupported/);
    await assert.rejects(f.archiveEntry('docs.zip', at('roto.txt'), 'text'), /corrupt/);
    await assert.rejects(f.archiveEntry('docs.zip', 99, 'text'), /not-found/);
    await assert.rejects(f.archiveEntry('docs.zip', at('facturas/'), 'raw'), /not-found/);
    assert.deepEqual(await f.archiveEntry('docs.zip', at('grande.txt'), 'text'), { kind: 'text', text: null, binary: false, tooBig: true, encoding: 'utf-8' });
    // It says 10 bytes and inflates to 3 MB: stopped at the cap, never trusted.
    await assert.rejects(readZipEntry(join(root, 'docs.zip'), at('miente.txt'), 1024 * 1024), /too-big|corrupt/);

    await writeFile(join(root, 'z64.zip'), makeZip([{ name: 'a.txt', data: Buffer.from('64') }], true));
    assert.deepEqual((await listZip(join(root, 'z64.zip'))).entries.map((e) => e.name), ['a.txt']);
    assert.deepEqual(await readZipEntry(join(root, 'z64.zip'), 0, 100), { name: 'a.txt', data: Buffer.from('64') });

    // Two entries with one name: each is served by its place, never the other one.
    await writeFile(join(root, 'twins.zip'), makeZip([{ name: 'a.txt', data: Buffer.from('first') }, { name: 'a.txt', data: Buffer.from('second') }]));
    assert.deepEqual((await f.archive('twins.zip')).entries.map((e) => [e.index, e.name]), [[0, 'a.txt'], [1, 'a.txt']]);
    assert.equal((await f.archiveEntry('twins.zip', 1, 'text') as { text: string }).text, 'second');
    await assert.rejects(f.archiveEntry('twins.zip', -1, 'text'), /not-found/);
    // A name that hides itself with bidi or control characters is shown without them.
    await writeFile(join(root, 'bidi.zip'), makeZip([{ name: 'factura\u202Efdp.exe', data: Buffer.from('x') }, { name: 'a\u0007b.txt', data: Buffer.from('y') }]));
    assert.deepEqual((await f.archive('bidi.zip')).entries.map((e) => e.name), ['facturafdp.exe', 'ab.txt']);

    await writeFile(join(root, 'cut.zip'), z.subarray(0, z.length - 30));
    await assert.rejects(f.archive('cut.zip'), /corrupt|not-viewable/);
    await writeFile(join(root, 'not.zip'), 'just text');
    await assert.rejects(f.archive('not.zip'), /not-viewable/);
    await assert.rejects(f.archive('../outside.zip'), /outside/);
  } finally { await t.cleanup(); }
});

test('over HTTP: media headers, the page policy, archive routes by place and saves that do not fit', async () => {
  const { createApp } = await import('../src/wiring.ts');
  const { FakeEngine } = await import('../src/engine/fake.ts');
  const { dir, cleanup } = await tempDir();
  const work = join(dir, 'muestras');
  await mkdir(work, { recursive: true });
  await writeFile(join(work, 'voz.mp3'), MP3);
  await writeFile(join(work, 'notas.txt'), Buffer.from('caf\xe9\n', 'latin1'));
  await writeFile(join(work, 'docs.zip'), makeZip([{ name: 'a.txt', data: Buffer.from('uno') }, { name: 'a.txt', data: Buffer.from('dos') }, { name: 'f.png', data: PNG, method: 0 }]));
  const claude = join(dir, 'claude');
  const slug = join(claude, 'projects', '-muestras');
  await mkdir(slug, { recursive: true });
  await writeFile(join(slug, '66666666-6666-4666-8666-666666666666.jsonl'), JSON.stringify({ type: 'user', uuid: 'u', parentUuid: null, cwd: work, entrypoint: 'cli', timestamp: new Date().toISOString(), message: { role: 'user', content: 'Mira las muestras' } }) + '\n');
  const home = join(dir, 'home');
  await mkdir(home, { recursive: true });
  const app = await createApp({ env: { BATTUTA_HOME: home, CLAUDE_CONFIG_DIR: claude, PATH: process.env.PATH }, port: 0, webRoot: dir, engine: new FakeEngine() });
  const base = `http://127.0.0.1:${app.port}`;
  try {
    const { code } = (await (await fetch(`${base}/api/open-code`, { method: 'POST', headers: { 'x-battuta-token': app.token, 'content-type': 'application/json' }, body: '{}' })).json()) as { code: string };
    const { session } = (await (await fetch(`${base}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code }) })).json()) as { session: string };
    const h = { 'x-battuta-session': session, 'content-type': 'application/json' };
    const pid = ((await (await fetch(`${base}/api/projects`, { headers: h })).json()) as { id: string; path: string }[]).find((p) => p.path.endsWith('muestras'))!.id;
    const api = (path: string) => fetch(`${base}/api/panel/project/${pid}${path}`, { headers: h });

    // The page may play media from a blob:, and only that.
    const page = await fetch(`${base}/`);
    assert.match(page.headers.get('content-security-policy') ?? '', /media-src blob:/);
    const mp3 = await api('/fs/view?path=voz.mp3');
    assert.deepEqual([mp3.status, mp3.headers.get('content-type'), mp3.headers.get('x-content-type-options')], [200, 'audio/mpeg', 'nosniff']);

    const list = (await (await api('/fs/archive?path=docs.zip')).json()) as { entries: { index: number; name: string }[]; total: number };
    assert.deepEqual(list.entries.map((e) => [e.index, e.name]), [[0, 'a.txt'], [1, 'a.txt'], [2, 'f.png']]);
    assert.deepEqual(await (await api('/fs/archive-entry?path=docs.zip&entry=1&as=text')).json(), { kind: 'text', text: 'dos', binary: false, tooBig: false, encoding: 'utf-8' });
    const png = await api('/fs/archive-entry?path=docs.zip&entry=2&as=view');
    assert.deepEqual([png.status, png.headers.get('content-type'), png.headers.get('x-content-type-options')], [200, 'image/png', 'nosniff']);
    const raw = await api('/fs/archive-entry?path=docs.zip&entry=0&as=raw');
    assert.deepEqual([raw.headers.get('content-type'), raw.headers.get('content-disposition')], ['application/octet-stream', "attachment; filename*=UTF-8''a.txt"]);
    assert.equal((await api('/fs/archive-entry?path=docs.zip&entry=0&as=view')).status, 415, 'text is never served as a page');
    for (const bad of ['entry=a.txt&as=text', 'entry=-1&as=text', 'entry=0&as=html', 'as=text']) assert.equal((await api(`/fs/archive-entry?path=docs.zip&${bad}`)).status, 400, bad);
    assert.equal((await api('/fs/archive-entry?path=docs.zip&entry=9&as=text')).status, 404);
    assert.equal((await api('/fs/archive?path=voz.mp3')).status, 415);

    // A save keeps the file's encoding (from the disk); what does not fit is refused with its word.
    const notes = (await (await api('/fs/file?path=notas.txt')).json()) as { etag: string; encoding: string };
    assert.equal(notes.encoding, 'windows-1252');
    const save = (text: string, etag: string, extra = {}) => fetch(`${base}/api/panel/project/${pid}/fs/file`, { method: 'POST', headers: h, body: JSON.stringify({ path: 'notas.txt', text, etag, ...extra }) });
    const no = await save('casa 🏠\n', notes.etag);
    assert.deepEqual([no.status, ((await no.json()) as { error: string }).error], [422, 'encoding']);
    assert.equal((await save('café y té\n', notes.etag)).status, 200);
    assert.deepEqual(await readFile(join(work, 'notas.txt')), Buffer.from('caf\xe9 y t\xe9\n', 'latin1'));
  } finally { await app.close(); await cleanup(); }
});

test('the state says which page this server hands out, so an open tab knows Battuta was updated', async () => {
  const { createApp } = await import('../src/wiring.ts');
  const { FakeEngine } = await import('../src/engine/fake.ts');
  const { dir, cleanup } = await tempDir();
  const web = join(dir, 'web');
  await mkdir(web, { recursive: true });
  const home = join(dir, 'home');
  await mkdir(home, { recursive: true });
  const start = async (root: string) => createApp({ env: { BATTUTA_HOME: home, CLAUDE_CONFIG_DIR: join(dir, 'claude'), PATH: process.env.PATH }, port: 0, webRoot: root, engine: new FakeEngine() });
  const pageOf = async (app: { port: number; token: string }) => {
    const base = `http://127.0.0.1:${app.port}`;
    const { code } = (await (await fetch(`${base}/api/open-code`, { method: 'POST', headers: { 'x-battuta-token': app.token, 'content-type': 'application/json' }, body: '{}' })).json()) as { code: string };
    const { session } = (await (await fetch(`${base}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code }) })).json()) as { session: string };
    return ((await (await fetch(`${base}/api/state`, { headers: { 'x-battuta-session': session } })).json()) as { page: string | null }).page;
  };
  try {
    let app = await start(join(dir, 'nothing-built'));
    assert.equal(await pageOf(app), null, 'no page built, nothing to compare');
    await app.close();
    await writeFile(join(web, 'app.js'), 'console.log(1)');
    await writeFile(join(web, 'app.css'), 'a{}');
    app = await start(web);
    const first = await pageOf(app);
    assert.match(first ?? '', /^[0-9a-f]{16}$/);
    await app.close();
    await writeFile(join(web, 'app.js'), 'console.log(2)');
    app = await start(web);
    assert.notEqual(await pageOf(app), first, 'a new page after an update');
    await app.close();
  } finally { await cleanup(); }
});
