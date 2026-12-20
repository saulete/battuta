import assert from 'node:assert/strict';
import test from 'node:test';
import { createHash } from 'node:crypto';
import { readdir, stat, utimes, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { SqliteDataStore } from '../src/system/data-store-sqlite.ts';
import { guardDataStore } from '../src/core/data-store.ts';
import { MailDrafts } from '../src/core/mail/drafts.ts';
import {
  beginMailAttachment, readMailAttachment, removeMailAccount, removeMailAttachment, sweepMailParts,
} from '../src/system/attachments.ts';
import { MailAttachmentFiles, mailBody, withAttachments, type MailAttachmentIo } from '../src/core/mail/attachments/index.ts';
import {
  attachmentEncodedBytes, MailAttachmentError, mimeTypeOf, rfc2231, safeAttachmentName,
} from '../src/shared/mail-attachments.ts';
import type { MailAttachment } from '../src/shared/mail.ts';
import { tempDir } from './helpers.ts';

/** The bytes of one part of a multipart body, by the encoded name in its header. */
const partOf = (raw: string, name: string): Buffer => {
  const at = raw.indexOf(`filename*=UTF-8''${name}`) >= 0 ? raw.indexOf(`filename*=UTF-8''${name}`) : raw.indexOf(`filename*0*=UTF-8''${name}`);
  assert.ok(at >= 0, `the part of ${name}`);
  const bodyAt = raw.indexOf('\r\n\r\n', at) + 4;
  const end = raw.indexOf('\r\n--', bodyAt);
  return Buffer.from(raw.slice(bodyAt, end).replace(/\r\n/g, ''), 'base64');
};

test('a file name is made safe, typed by its extension and encoded as RFC 2231', () => {
  assert.equal(safeAttachmentName('../../etc/passwd'), 'passwd');
  assert.equal(safeAttachmentName('..\\..\\windows\\system32\\x.dll'), 'x.dll');
  assert.equal(safeAttachmentName('factura\u0000\u0007.pdf'), 'factura.pdf');
  assert.equal(safeAttachmentName('  ...  '), 'adjunto');
  assert.equal(safeAttachmentName(''), 'adjunto');
  assert.equal(safeAttachmentName(`${'a'.repeat(300)}.pdf`).length, 120);
  assert.equal(safeAttachmentName('vacaciones en Cádiz.pdf'), 'vacaciones en Cádiz.pdf');
  assert.equal(mimeTypeOf('Presupuesto.PDF'), 'application/pdf');
  assert.equal(mimeTypeOf('foto.JPG'), 'image/jpeg');
  assert.equal(mimeTypeOf('raro.zzz'), 'application/octet-stream');
  const one = rfc2231('filename', 'presupuesto.pdf');
  assert.equal(one, "filename*=UTF-8''presupuesto.pdf");
  const accent = rfc2231('filename', 'Cádiz.pdf');
  assert.match(accent, /filename\*=UTF-8''C%C3%A1diz\.pdf/);
  const long = rfc2231('filename', `${'é'.repeat(100)}.pdf`);
  assert.match(long, /filename\*0\*=UTF-8''/);
  assert.match(long, /filename\*1\*=/);
  // The encoded bytes are what the cap counts: base64, its lines and the part's headers.
  assert.ok(attachmentEncodedBytes(0) > 0);
  assert.ok(attachmentEncodedBytes(1024) > 1024);
});

test('the body: one part without files, multipart/mixed with them, every file an attachment', () => {
  const base = mailBody('Hola', '', () => Buffer.alloc(12, 1));
  assert.deepEqual(base.headers, ['Content-Type: text/plain; charset=utf-8', 'Content-Transfer-Encoding: base64']);
  const pdf = Buffer.from('%PDF-1.4\nfactura');
  const mixed = withAttachments(base, [
    { name: 'Cádiz.pdf', type: 'application/pdf', data: pdf },
    { name: 'vacío.txt', type: 'text/plain', data: Buffer.alloc(0) },
  ], () => Buffer.alloc(12, 2));
  assert.equal(mixed.headers[0], 'Content-Type: multipart/mixed; boundary="battuta-020202020202020202020202"');
  assert.match(mixed.content, /Content-Disposition: attachment; filename\*=UTF-8''C%C3%A1diz\.pdf/);
  assert.doesNotMatch(mixed.content, /inline/i);
  assert.deepEqual(partOf(mixed.content, 'C%C3%A1diz.pdf'), pdf);
  const empty = mixed.content.slice(mixed.content.indexOf('Content-Disposition: attachment; filename*=UTF-8\'\'vac'));
  assert.match(empty, /^Content-Disposition: attachment;/);
  // The empty file's part is a base64 empty body, which is one blank line.
  assert.ok(mixed.content.includes('Content-Transfer-Encoding: base64\r\n\r\n\r\n--'));
});

test('the registry: an id of another account opens nothing, a claim ties a file, and a sweep takes what no draft keeps', async () => {
  const { dir, cleanup } = await tempDir();
  const raw = new SqliteDataStore({ file: join(dir, 'store.sqlite'), idleMs: 5_000 });
  const store = guardDataStore(raw, { id: 'p1', name: 'Ana' });
  let clock = Date.now();
  const io: MailAttachmentIo = {
    begin: (account, maxBytes) => beginMailAttachment(dir, account, maxBytes),
    read: (account, id) => readMailAttachment(dir, account, id),
    remove: (account, id) => removeMailAttachment(dir, account, id),
    removeAccount: (account) => removeMailAccount(dir, account),
    sweepParts: (before) => sweepMailParts(dir, before),
  };
  const files = new MailAttachmentFiles({ store, person: { id: 'p1', name: 'Ana' }, io, now: () => clock });
  await files.open();
  try {
    const bytes = Buffer.from('un presupuesto');
    const ref = await files.save('a1', 'Presupuesto.pdf', chunksOf(bytes), 1024 * 1024);
    assert.equal(ref.name, 'Presupuesto.pdf');
    assert.equal(ref.type, 'application/pdf');
    assert.equal(ref.size, bytes.byteLength);
    assert.deepEqual(await files.read('a1', ref.id), bytes);
    await assert.rejects(files.read('a2', ref.id), (e: unknown) => e instanceof MailAttachmentError && e.code === 'not-found');
    await assert.rejects(files.refs('a2', [ref.id]), (e: unknown) => e instanceof MailAttachmentError && e.code === 'not-found');
    await assert.rejects(files.parts('a2', [ref.id]), (e: unknown) => e instanceof MailAttachmentError && e.code === 'not-found');
    await assert.rejects(files.read('a1', '../../etc/passwd'), (e: unknown) => e instanceof MailAttachmentError && e.code === 'not-found');
    await assert.rejects(files.refs('a1', ['00000000-0000-0000-0000-000000000000']), (e: unknown) => e instanceof MailAttachmentError && e.code === 'not-found');

    await files.claim('draft-1', 'a1', [ref.id]);
    const own: MailAttachment[] = [{ filename: 'Presupuesto.pdf', safeName: 'Presupuesto.pdf', mimeType: 'application/pdf', disposition: 'attachment', related: false, contentId: null, size: bytes.byteLength }];
    assert.equal(await files.sameFiles('a1', [ref.id], own), true);
    assert.equal(await files.sameFiles('a1', [ref.id], [{ ...own[0]!, size: 1 }]), false);
    assert.equal(await files.sameFiles('a1', [ref.id], []), false);

    // A second file is never tied to the first draft.
    const other = await files.save('a1', 'otro.txt', chunksOf(Buffer.from('otro')), 1024 * 1024);
    await files.claim('draft-2', 'a1', [other.id]);
    await assert.rejects(files.claim('draft-2', 'a1', [ref.id]), (e: unknown) => e instanceof MailAttachmentError && e.code === 'not-found');

    // A file no draft holds, a day later, is swept with its bytes.
    const loose = await files.save('a1', 'suelto.txt', chunksOf(Buffer.from('suelto')), 1024 * 1024);
    assert.ok(await files.read('a1', loose.id));
    clock += 25 * 60 * 60_000;
    await files.sweep(clock - 24 * 60 * 60_000, async (id) => id === 'draft-1');
    await assert.rejects(files.read('a1', loose.id), (e: unknown) => e instanceof MailAttachmentError && e.code === 'not-found');
    // A draft that is still open keeps its file.
    assert.ok(await files.read('a1', ref.id));
    assert.equal(await files.removeDraft('draft-1'), 1);
    await assert.rejects(files.read('a1', ref.id), (e: unknown) => e instanceof MailAttachmentError && e.code === 'not-found');
    await files.removeAccount('a1');
    assert.deepEqual((await readdir(join(dir, 'mail-attachments')).catch(() => [])).filter((n) => n === 'a1'), []);
  } finally {
    await raw.close().catch(() => {});
    await cleanup();
  }
});

test('the folder: a file is written in pieces (0600 in a 0700 folder), a cut one leaves nothing, and a sweep takes stale halves', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const sink = await beginMailAttachment(dir, 'a1', 1024 * 1024);
    await sink.write(Buffer.from('pri'));
    await sink.write(Buffer.from('mer'));
    const done = await sink.finish();
    assert.equal(done.size, 6);
    assert.equal(done.sha256, createHash('sha256').update('primer').digest('hex'));
    const file = join(dir, 'mail-attachments', 'a1', done.id);
    if (process.platform !== 'win32') assert.equal((await stat(file)).mode & 0o777, 0o600);
    if (process.platform !== 'win32') assert.equal((await stat(join(dir, 'mail-attachments', 'a1'))).mode & 0o777, 0o700);
    assert.deepEqual(await readMailAttachment(dir, 'a1', done.id), Buffer.from('primer'));

    // Over the cap: refused, and the half file is gone.
    const small = await beginMailAttachment(dir, 'a1', attachmentEncodedBytes(10));
    await assert.rejects(small.write(Buffer.alloc(30)), (e: unknown) => e instanceof MailAttachmentError && e.code === 'too-big');
    assert.deepEqual((await readdir(join(dir, 'mail-attachments', 'a1'))).filter((n) => n.endsWith('.part')), []);

    // Cut by the caller: nothing stays.
    const cut = await beginMailAttachment(dir, 'a1', 1024 * 1024);
    await cut.write(Buffer.from('a medias'));
    await cut.abort();
    assert.deepEqual((await readdir(join(dir, 'mail-attachments', 'a1'))).filter((n) => n === cut.id), []);

    // A half left by a crash, old enough, goes; a recent one stays.
    const old = join(dir, 'mail-attachments', 'a1', '11111111-1111-1111-1111-111111111111.part');
    const fresh = join(dir, 'mail-attachments', 'a1', '22222222-2222-2222-2222-222222222222.part');
    await writeFile(old, 'x');
    await writeFile(fresh, 'x');
    const before = Date.now() - 24 * 60 * 60_000;
    await utimes(old, new Date(before - 60_000), new Date(before - 60_000));
    assert.equal(await sweepMailParts(dir, before), 1);
    assert.deepEqual((await readdir(join(dir, 'mail-attachments', 'a1'))).filter((n) => n.endsWith('.part')), ['22222222-2222-2222-2222-222222222222.part']);
  } finally { await cleanup(); }
});

test('a sweep takes more than 500 old files in one pass', async () => {
  const { dir, cleanup } = await tempDir();
  const raw = new SqliteDataStore({ file: join(dir, 'store.sqlite'), idleMs: 5_000 });
  const store = guardDataStore(raw, { id: 'p1', name: 'Ana' });
  let clock = Date.now();
  const io: MailAttachmentIo = {
    begin: (account, maxBytes) => beginMailAttachment(dir, account, maxBytes),
    read: (account, id) => readMailAttachment(dir, account, id),
    remove: (account, id) => removeMailAttachment(dir, account, id),
    removeAccount: (account) => removeMailAccount(dir, account),
    sweepParts: (before) => sweepMailParts(dir, before),
  };
  const files = new MailAttachmentFiles({ store, person: { id: 'p1', name: 'Ana' }, io, now: () => clock });
  await files.open();
  try {
    for (let i = 0; i < 505; i++) await files.save('a1', `viejo-${i}.txt`, chunksOf(Buffer.from('x')), 1024 * 1024);
    clock += 25 * 60 * 60_000;
    assert.equal(await files.sweep(clock - 24 * 60 * 60_000, async () => false), 505, 'all old files go in one sweep');
    assert.deepEqual((await readdir(join(dir, 'mail-attachments', 'a1'))).filter((n) => !n.endsWith('.part')), []);
  } finally {
    await raw.close().catch(() => {});
    await cleanup();
  }
});

test('a decided draft that a trim takes out leaves its files, through the draft store', async () => {
  const { dir, cleanup } = await tempDir();
  const raw = new SqliteDataStore({ file: join(dir, 'store.sqlite'), idleMs: 5_000 });
  const store = guardDataStore(raw, { id: 'p1', name: 'Ana' });
  const io: MailAttachmentIo = {
    begin: (account, maxBytes) => beginMailAttachment(dir, account, maxBytes),
    read: (account, id) => readMailAttachment(dir, account, id),
    remove: (account, id) => removeMailAttachment(dir, account, id),
    removeAccount: (account) => removeMailAccount(dir, account),
    sweepParts: (before) => sweepMailParts(dir, before),
  };
  const files = new MailAttachmentFiles({ store, person: { id: 'p1', name: 'Ana' }, io });
  await files.open();
  const drafts = new MailDrafts({
    store, person: { id: 'p1', name: 'Ana' },
    onRemove: async (rows) => { for (const row of rows) await files.removeDraft(row.id); },
  });
  await drafts.open();
  try {
    const ref = await files.save('a1', 'viejo.txt', chunksOf(Buffer.from('viejo')), 1024 * 1024);
    const draft = await drafts.insert({
      account: 'a1', message: '', thread: '', from: '', fromName: null, to: 'bea@example.com', toName: null,
      replyToDiffers: false, subject: 'Viejo', text: 'Hola', state: 'pending', createdAt: Date.now(), files: [ref.id],
    });
    await files.claim(draft.id, 'a1', [ref.id]);
    await drafts.setState(draft.id, 'discarded');
    assert.equal(await drafts.trim('a1', 0), 1);
    await assert.rejects(files.read('a1', ref.id), (e: unknown) => e instanceof MailAttachmentError && e.code === 'not-found');
  } finally {
    await raw.close().catch(() => {});
    await cleanup();
  }
});

/** One file as the pieces a request brings. */
async function* chunksOf(data: Buffer): AsyncIterable<Buffer> {
  for (let at = 0; at < data.length; at += 7) yield data.subarray(at, Math.min(data.length, at + 7));
}
