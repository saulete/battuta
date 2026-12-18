import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Readable, Writable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { BackupCryptoError, DecryptStream, deriveKey, EncryptStream, HEADER_BYTES, makeHeader, parseHeader } from '../src/system/backup-crypto.ts';
import { safeTarName, TarError, TarReader, TarWriter, type TarEntry } from '../src/system/backup-tar.ts';

/**
 * A backup's encryption and archive. The key comes from the person's password with scrypt; the
 * content goes in authenticated chunks (STREAM style), so a wrong password, a chunk changed, taken
 * out, moved or a copy cut short never gives anything. The archive holds plain files and folders only.
 */
const FAST = { log2N: 14, r: 8, p: 1, log2Chunk: 16 } as const;
const CHUNK = 2 ** FAST.log2Chunk;

async function seal(password: string, plain: Buffer): Promise<Buffer> {
  const h = makeHeader(FAST);
  const key = await deriveKey(password, h);
  const parts: Buffer[] = [];
  await pipeline(Readable.from([plain]), new EncryptStream(key, h), new Writable({ write(c, _e, done) { parts.push(c as Buffer); done(); } }));
  return Buffer.concat(parts);
}

async function unseal(password: string, sealed: Buffer): Promise<Buffer> {
  const h = parseHeader(sealed);
  const key = await deriveKey(password, h);
  const parts: Buffer[] = [];
  await pipeline(Readable.from([sealed.subarray(HEADER_BYTES)]), new DecryptStream(key, h), new Writable({ write(c, _e, done) { parts.push(c as Buffer); done(); } }));
  return Buffer.concat(parts);
}

const sealedChunk = CHUNK + 16;
const code = (c: string) => (e: unknown) => e instanceof BackupCryptoError && e.code === c;

test('a copy opens with its password, at any size: empty, under a chunk, a whole chunk, several', async () => {
  for (const size of [0, 1, CHUNK - 1, CHUNK, CHUNK + 1, 3 * CHUNK]) {
    const plain = Buffer.alloc(size, size % 251);
    assert.deepEqual(await unseal('una frase larga', await seal('una frase larga', plain)), plain, `size ${size}`);
  }
});

test('a wrong password gives nothing', async () => {
  const sealed = await seal('una frase larga', Buffer.alloc(CHUNK * 2, 7));
  await assert.rejects(unseal('otra frase larga', sealed), code('wrong-password-or-damaged'));
});

test('a chunk changed, taken out, moved or a copy cut short is refused', async () => {
  const plain = Buffer.alloc(CHUNK * 3 + 10, 3);
  const sealed = await seal('pw-0123456789', plain);
  const body = sealed.subarray(HEADER_BYTES);
  const head = sealed.subarray(0, HEADER_BYTES);
  const chunks = [0, 1, 2, 3].map((i) => body.subarray(i * sealedChunk, (i + 1) * sealedChunk));
  const changed = Buffer.from(sealed); changed[HEADER_BYTES + sealedChunk + 5]! ^= 1;
  await assert.rejects(unseal('pw-0123456789', changed), code('damaged'));
  await assert.rejects(unseal('pw-0123456789', Buffer.concat([head, chunks[0]!, chunks[2]!, chunks[3]!])), code('damaged'), 'one taken out');
  await assert.rejects(unseal('pw-0123456789', Buffer.concat([head, chunks[1]!, chunks[0]!, chunks[2]!, chunks[3]!])), code('wrong-password-or-damaged'), 'moved');
  await assert.rejects(unseal('pw-0123456789', Buffer.concat([head, chunks[0]!, chunks[1]!, chunks[2]!])), code('damaged'), 'the last one gone');
  await assert.rejects(unseal('pw-0123456789', sealed.subarray(0, sealed.length - 3)), code('damaged'), 'cut inside the last');
});

test('a changed header is refused: it is part of what every chunk authenticates', async () => {
  const sealed = await seal('pw-0123456789', Buffer.from('hola'));
  const h = Buffer.from(sealed);
  h[HEADER_BYTES - 1]! ^= 1; // the nonce prefix
  await assert.rejects(unseal('pw-0123456789', h), code('wrong-password-or-damaged'));
});

test('a header asking for more than the bounds, a newer format or not ours is refused before any key is made', () => {
  const ok = makeHeader(FAST).raw;
  const bad = (i: number, v: number) => { const b = Buffer.from(ok); b[i] = v; return b; };
  assert.throws(() => parseHeader(bad(9, 30)), code('bad-header'), 'N = 2^30');
  assert.throws(() => parseHeader(bad(10, 200)), code('bad-header'), 'r = 200');
  assert.throws(() => parseHeader(bad(11, 50)), code('bad-header'), 'p = 50');
  assert.throws(() => parseHeader(bad(12, 30)), code('bad-header'), 'chunks of 1 GiB');
  assert.throws(() => parseHeader(Buffer.concat([bad(9, 18).subarray(0, 10), Buffer.from([16, 4]), ok.subarray(12)])), code('bad-header'), 'memory past the cap');
  assert.throws(() => parseHeader(bad(8, 2)), code('newer'));
  assert.throws(() => parseHeader(Buffer.from('PK\x03\x04 not ours at all, a zip file....')), code('not-a-copy'));
});

test('two copies of the same content never share a salt or a nonce prefix', () => {
  const a = makeHeader(FAST);
  const b = makeHeader(FAST);
  assert.notDeepEqual(a.salt, b.salt);
  assert.notDeepEqual(a.prefix, b.prefix);
});

async function tarOf(fill: (w: TarWriter) => Promise<void>): Promise<Buffer> {
  const parts: Buffer[] = [];
  const out = new Writable({ write(c, _e, done) { parts.push(c as Buffer); done(); } });
  const w = new TarWriter(out);
  await fill(w);
  await w.end();
  await new Promise<void>((ok) => out.end(ok));
  return Buffer.concat(parts);
}

async function untar(buf: Buffer): Promise<{ e: TarEntry; data: Buffer }[]> {
  const out: { e: TarEntry; data: Buffer }[] = [];
  let cur: { e: TarEntry; data: Buffer[] } | null = null;
  const r = new TarReader({
    entry: (e) => { cur = { e, data: [] }; },
    data: (c) => { cur!.data.push(c); },
    done: () => { out.push({ e: cur!.e, data: Buffer.concat(cur!.data) }); cur = null; },
  });
  // In small pieces, as a real stream gives it.
  await pipeline(Readable.from((function* () { for (let i = 0; i < buf.length; i += 700) yield buf.subarray(i, i + 700); })()), r);
  return out;
}

test('the archive goes and comes back: long names, names in any language, empty files, folders', async () => {
  const long = `data/history/${'a'.repeat(150)}/file.txt`;
  const buf = await tarOf(async (w) => {
    await w.folder('data', 0);
    await w.buffer('data/sessions.json', Buffer.from('{"version":1}'));
    await w.buffer(long, Buffer.alloc(1000, 1));
    await w.buffer('data/library/Presentación ñandú.md', Buffer.from('hola'));
    await w.buffer('data/empty', Buffer.alloc(0));
    await w.file('data/streamed.bin', 3, 0, (async function* () { yield Buffer.from('ab'); yield Buffer.from('c'); })());
  });
  const got = await untar(buf);
  assert.deepEqual(got.map((x) => [x.e.name, x.e.type, x.data.length]), [
    ['data', 'folder', 0], ['data/sessions.json', 'file', 13], [long, 'file', 1000], ['data/library/Presentación ñandú.md', 'file', 4], ['data/empty', 'file', 0], ['data/streamed.bin', 'file', 3],
  ]);
  assert.equal(got[5]!.data.toString(), 'abc');
});

test('a file that shrank while it was read stops the copy: no archive ever holds a padded file', async () => {
  await assert.rejects(tarOf(async (w) => { await w.file('data/x', 10, 0, (async function* () { yield Buffer.from('abc'); })()); }), /shrank/);
});

/** A tar entry made by hand, of any type: what a forged copy could hold. */
function rawEntry(name: string, type: string, data = Buffer.alloc(0), link = ''): Buffer {
  const h = Buffer.alloc(512);
  h.write(name, 0, 100, 'utf8');
  h.write('0000600\0', 100, 'latin1');
  h.write('0000000\0', 108); h.write('0000000\0', 116);
  h.write(data.length.toString(8).padStart(11, '0') + '\0', 124, 'latin1');
  h.write('00000000000\0', 136);
  h.write('        ', 148);
  h.write(type, 156);
  h.write(link, 157, 100);
  h.write('ustar\x0000', 257, 'latin1');
  let sum = 0; for (const x of h) sum += x;
  h.write(sum.toString(8).padStart(6, '0') + '\0 ', 148, 'latin1');
  const pad = data.length % 512 ? 512 - (data.length % 512) : 0;
  return Buffer.concat([h, data, Buffer.alloc(pad)]);
}
const END = Buffer.alloc(1024);

test('a forged archive is refused whole: a link, a hard link, a device, a FIFO, a name outside its place', async () => {
  for (const [name, type, link] of [['data/a', '2', '/etc/passwd'], ['data/b', '1', 'data/a'], ['data/c', '3', ''], ['data/d', '4', ''], ['data/e', '6', '']] as const) {
    await assert.rejects(untar(Buffer.concat([rawEntry('data/ok', '0', Buffer.from('x')), rawEntry(name, type, Buffer.alloc(0), link), END])), (e: unknown) => e instanceof TarError && e.code === 'unsupported-entry', `type ${type}`);
  }
  for (const name of ['../outside', '/etc/passwd', 'data/../../x', 'C:/x', 'data\\x']) {
    await assert.rejects(untar(Buffer.concat([rawEntry(name, '0', Buffer.from('x')), END])), (e: unknown) => e instanceof TarError && e.code === 'bad-name', name);
  }
  await assert.rejects(untar(rawEntry('data/x', '0', Buffer.from('x'))), (e: unknown) => e instanceof TarError, 'no end');
  const ok = Buffer.concat([rawEntry('data/x', '0', Buffer.from('x')), END]);
  const broken = Buffer.from(ok); broken[0] = 0x41;
  await assert.rejects(untar(broken), (e: unknown) => e instanceof TarError && e.code === 'damaged', 'checksum');
});

test('names the archive never holds', () => {
  for (const bad of ['', '/a', 'a/../b', './a', 'a//b', 'a\0b', 'a\\b', 'C:x']) assert.equal(safeTarName(bad), false, JSON.stringify(bad));
  for (const good of ['a', 'data/x.json', 'claude/projects/-Users-x/abc.jsonl', 'ñ/ü']) assert.equal(safeTarName(good), true, good);
});
