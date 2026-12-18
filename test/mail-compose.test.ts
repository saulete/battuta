import assert from 'node:assert/strict';
import test from 'node:test';
import { createHash } from 'node:crypto';
import { readdir } from 'node:fs/promises';
import { join } from 'node:path';
import PostalMime from 'postal-mime';
import { MailReplyError } from '../src/core/mail/reply.ts';
import { MailSendError } from '../src/core/mail/send.ts';
import { MailAttachmentError } from '../src/shared/mail-attachments.ts';
import { parseMailHere } from '../src/core/mail/mime.ts';
import { savedDraft, setupMail } from './support/mail-service.ts';
import { until } from './until.ts';

/**
 * Writing from Battuta, end to end with the test IMAP and SMTP servers: a new message with Cc and
 * Cco (the Cco reaches the envelope, never the headers, and stays in the Drafts copy), a reply to
 * everyone, a forward that quotes what was stored, and the address a message goes out from checked
 * by the server. Saving the same editor twice is one draft; saving after «Enviar» creates nothing.
 */
const KEY = 'compose-opening-0001';
const KEY2 = 'compose-opening-0002';
const KEY3 = 'compose-opening-0003';
const header = (raw: string, name: string): string | null => new RegExp(`^${name}:\\s*(.*)$`, 'im').exec(raw)?.[1]?.trim() ?? null;

test('a new message with Cc and Cco: the Cco goes in the envelope and never in the headers, and the Drafts copy keeps it', async () => {
  const h = await setupMail({ imap: { uidplus: true } });
  try {
    const draft = await h.service.saveDraft({
      key: KEY, account: h.accountId, from: 'ventas@example.com',
      to: ['bea@example.com'], cc: ['carla@example.com'], bcc: ['oculta@example.com'],
      subject: 'Presupuesto', text: 'Hola Bea: va el presupuesto.',
    });
    assert.equal(draft.kind, 'new');
    assert.equal(draft.replyFrom, 'ventas@example.com', 'it goes out from the alias the person chose');
    assert.deepEqual(draft.bcc.map((a) => a.address), ['oculta@example.com']);
    const row = await savedDraft(h, draft.id, 'the new message in the Drafts folder');
    const copy = h.box().find((m) => header(m.raw, 'Message-ID') === row.remoteId)!;
    assert.equal(header(copy.raw, 'From'), 'ventas@example.com');
    assert.equal(header(copy.raw, 'To'), 'bea@example.com');
    assert.equal(header(copy.raw, 'Cc'), 'carla@example.com');
    assert.equal(header(copy.raw, 'Bcc'), 'oculta@example.com', 'the account\'s copy says the Cco');

    // A restart, and the folder read again: the Cco is still there.
    await h.restart();
    await h.service.readDrafts(h.accountId);
    const again = (await h.service.drafts()).drafts.find((d) => d.id === draft.id)!;
    assert.deepEqual(again.bcc.map((a) => a.address), ['oculta@example.com']);

    await h.service.sendDraft(draft.id);
    assert.equal(h.smtp.messages.length, 1);
    const sent = h.smtp.messages[0]!;
    assert.equal(header(sent.raw, 'Bcc'), null, 'the message that reaches the server has no Bcc header');
    assert.equal(header(sent.raw, 'Cc'), 'carla@example.com');
    assert.ok(sent.to.includes('oculta@example.com'), 'the Cco is an envelope recipient');
    await until(() => h.box().length === 0, 'sent: out of the Drafts folder');
  } finally { await h.close(); }
});

test('a draft with rich text: the server cleans it, makes the plain text and the account copy keeps both', async () => {
  const h = await setupMail({ imap: { uidplus: true } });
  try {
    const draft = await h.service.saveDraft({
      key: KEY, account: h.accountId, to: ['bea@example.com'], subject: 'Con formato', text: '',
      html: '<p>Hola <b>Bea</b>: <a href="javascript:alert(1)">mira</a><script>alert(1)</script></p>'
        + '<ul><li>uno</li><li>dos</li></ul>',
    });
    assert.equal(draft.html, '<p>Hola <strong>Bea</strong>: mira</p><ul><li>uno</li><li>dos</li></ul>');
    assert.equal(draft.text, 'Hola Bea: mira\n\n- uno\n- dos');
    const row = await savedDraft(h, draft.id, 'the rich draft in the account');
    const copy = h.box().find((m) => header(m.raw, 'Message-ID') === row.remoteId)!;
    assert.match(header(copy.raw, 'Content-Type') ?? '', /multipart\/alternative/);
    const parsed = await parseMailHere(copy.raw);
    assert.equal(parsed.html, '<p>Hola <strong>Bea</strong>: mira</p><ul><li>uno</li><li>dos</li></ul>');
    assert.equal(parsed.text, 'Hola Bea: mira\n\n- uno\n- dos');
    assert.ok(!parsed.html!.includes('javascript'), 'nothing of the paste survives');
  } finally { await h.close(); }
});

test('what goes out is the closed list, from the alias, and the SMTP server takes the alternative with its text', async () => {
  const h = await setupMail({ imap: { uidplus: true } });
  try {
    const draft = await h.service.saveDraft({
      key: KEY, account: h.accountId, from: 'ventas@example.com',
      to: ['bea@example.com'], subject: 'Con formato',
      text: '', html: '<p>Hola <b>Bea</b>: <a href="javascript:alert(1)">aquí</a></p><script>alert(1)</script><p><a href="https://example.com">la web</a></p>',
    });
    await h.service.sendDraft(draft.id);
    assert.equal(h.smtp.messages.length, 1);
    const raw = h.smtp.messages[0]!;
    const parsed = await parseMailHere(raw.raw);
    assert.equal(parsed.from?.address, 'ventas@example.com', 'the reply goes out from the alias');
    assert.equal(parsed.html, '<p>Hola <strong>Bea</strong>: aquí</p><p><a href="https://example.com">la web</a></p>');
    assert.equal(parsed.text, 'Hola Bea: aquí\n\nla web (https://example.com)');
  } finally { await h.close(); }
});

test('a reply to everyone: the sender in To, the rest in Cc, and the threading of the message answered', async () => {
  const h = await setupMail({ imap: { uidplus: true } });
  try {
    const message = await h.inboxId();
    const draft = await h.service.saveDraft({
      key: KEY, message, to: ['bea@example.com'], cc: ['marta@example.com'],
      subject: 'Re: Factura de marzo', text: 'Hola: te la paso mañana.',
    });
    assert.equal(draft.kind, 'reply');
    assert.deepEqual(draft.cc.map((a) => a.address), ['marta@example.com']);
    await savedDraft(h, draft.id, 'the reply in the Drafts folder');
    await h.service.sendDraft(draft.id);
    const sent = h.smtp.messages[0]!;
    assert.equal(header(sent.raw, 'To'), 'bea@example.com');
    assert.equal(header(sent.raw, 'Cc'), 'marta@example.com');
    assert.equal(header(sent.raw, 'In-Reply-To'), '<m1@example.com>');
    assert.equal(h.smtp.messages[0]!.to.length, 2, 'both recipients in the envelope');
  } finally { await h.close(); }
});

test('a forward carries the stored text and its attachments, and the subject with «Fwd:» once', async () => {
  const h = await setupMail({ imap: { uidplus: true } });
  try {
    const message = await h.inboxId();
    const forward = await h.service.forward(message);
    assert.equal(forward.subject, 'Fwd: Factura de marzo');
    assert.match(forward.text, /¿Me pasas la factura de marzo\?/);
    assert.equal(forward.hasAttachments, false);
    assert.deepEqual(forward.files, []);
    assert.deepEqual(forward.to.map((a) => a.address), ['ana@example.com']);
    assert.equal(forward.from, 'ana@example.com');

    h.imap.add('INBOX', 'Message-ID: <html@example.com>\r\nFrom: Bea <bea@example.com>\r\nTo: ana@example.com\r\nSubject: Re: Factura de marzo\r\nDate: Tue, 8 Dec 2026 10:00:00 +0000\r\nContent-Type: text/html; charset=utf-8\r\n\r\n<p>Hola <b>Ana</b>:</p><p>La factura va <i>adjunta</i>.</p><script>alert(1)</script>', [], new Date());
    const pdf = Buffer.from('%PDF-1.4\nfactura de marzo');
    h.imap.add('INBOX', `Message-ID: <file@example.com>\r\nFrom: Bea <bea@example.com>\r\nTo: ana@example.com\r\nSubject: Fwd: presupuesto\r\nDate: Tue, 8 Dec 2026 11:00:00 +0000\r\nMIME-Version: 1.0\r\nContent-Type: multipart/mixed; boundary="b1"\r\n\r\n--b1\r\nContent-Type: text/plain; charset=utf-8\r\n\r\nVa adjunto.\r\n--b1\r\nContent-Type: application/pdf; name="p.pdf"\r\nContent-Disposition: attachment; filename="p.pdf"\r\nContent-Transfer-Encoding: base64\r\n\r\n${pdf.toString('base64')}\r\n--b1--\r\n`, [], new Date());
    await h.service.checkAllNow();
    await until(async () => (await h.store.list(h.accountId, { limit: 10 })).length >= 3, 'the new messages read');
    const rows = await h.store.list(h.accountId, { limit: 10 });
    const html = rows.find((r) => r.data.messageId === '<html@example.com>')!;
    const file = rows.find((r) => r.data.messageId === '<file@example.com>')!;
    const fromHtml = await h.service.forward(html.id);
    assert.match(fromHtml.text, /Hola\s+Ana/);
    assert.match(fromHtml.text, /La factura va adjunta/);
    assert.ok(!/[<>]/.test(fromHtml.text), 'the HTML never comes as HTML');
    assert.equal(fromHtml.hasAttachments, false);
    const fromFile = await h.service.forward(file.id);
    assert.equal(fromFile.hasAttachments, false, 'the attachment comes along');
    assert.equal(fromFile.subject, 'Fwd: presupuesto', 'one «Fwd:», not two');
    assert.deepEqual(fromFile.skipped, []);
    assert.equal(fromFile.files.length, 1);
    assert.equal(fromFile.files[0]!.name, 'p.pdf');
    assert.equal(fromFile.files[0]!.size, pdf.byteLength);

    // It is sent with the same bytes the original had.
    const draft = await h.service.saveDraft({
      key: KEY, account: h.accountId, to: ['bea@example.com'], subject: fromFile.subject,
      text: fromFile.text, attachments: fromFile.files.map((f) => f.id),
    });
    await h.service.sendDraft(draft.id);
    const sent = await PostalMime.parse(h.smtp.messages[0]!.raw);
    assert.equal(sent.attachments.length, 1);
    assert.equal(sent.attachments[0]!.filename, 'p.pdf');
    assert.deepEqual(bytesOf(sent.attachments[0]!.content), pdf);
  } finally { await h.close(); }
});

test('the address a message goes out from is the account\'s or one of its aliases: any other is refused', async () => {
  const h = await setupMail({ imap: { uidplus: true } });
  try {
    await assert.rejects(
      h.service.saveDraft({ key: KEY, account: h.accountId, from: 'otro@example.com', to: ['bea@example.com'], text: 'Hola' }),
      (e: unknown) => e instanceof MailReplyError && e.code === 'bad-sender',
    );
    assert.equal(h.box().length, 0, 'nothing was written');
    assert.equal(h.smtp.messages.length, 0, 'nothing went out');
    const main = await h.service.saveDraft({ key: KEY2, account: h.accountId, to: ['bea@example.com'], text: 'Hola' });
    assert.equal(main.replyFrom, 'ana@example.com');
    const alias = await h.service.saveDraft({ key: KEY3, account: h.accountId, from: 'ventas@example.com', to: ['bea@example.com'], text: 'Hola' });
    assert.equal(alias.replyFrom, 'ventas@example.com');
  } finally { await h.close(); }
});

test('two saves of one editor are one draft, and a save after «Enviar» creates nothing', async () => {
  const h = await setupMail({ imap: { uidplus: true } });
  try {
    const first = await h.service.saveDraft({ key: KEY, account: h.accountId, to: ['bea@example.com'], subject: 'Uno', text: 'Primera' });
    const second = await h.service.saveDraft({ key: KEY, account: h.accountId, to: ['bea@example.com'], subject: 'Dos', text: 'Segunda' });
    assert.equal(second.id, first.id, 'the same key is the same draft');
    const rows = (await h.service.drafts()).drafts;
    assert.equal(rows.filter((d) => d.kind === 'new').length, 1, 'one row, not two');
    await until(() => h.box().length === 1, 'one copy in the Drafts folder');
    await h.service.sendDraft(first.id, 'Segunda');
    await until(() => h.box().length === 0, 'sent');
    await assert.rejects(
      h.service.saveDraft({ key: KEY, account: h.accountId, to: ['bea@example.com'], text: 'Tarde' }),
      (e: unknown) => e instanceof MailReplyError && e.code === 'not-pending',
      'a save that arrives after «Enviar» creates nothing',
    );
    assert.equal((await h.row(first.id))!.state, 'sent', 'the editor\'s draft is the one that went out');
    assert.equal(h.smtp.messages.length, 1, 'and nothing else went out');
  } finally { await h.close(); }
});

test('the fifty recipients are counted together: To, Cc and Cco over the cap refuse the send', async () => {
  const h = await setupMail({ imap: { uidplus: true } });
  try {
    const many = Array.from({ length: 49 }, (_, i) => `persona-${i}@example.com`);
    const draft = await h.service.saveDraft({
      key: KEY, account: h.accountId, to: many,
      cc: ['carla@example.com'], bcc: ['oculta@example.com'], text: 'Hola a todos',
    });
    await assert.rejects(h.service.sendDraft(draft.id), (e: unknown) => e instanceof MailSendError && e.code === 'too-many-recipients');
    assert.equal(h.smtp.messages.length, 0, 'nothing went out');
    assert.equal((await h.row(draft.id))!.state, 'pending', 'the draft stays');
  } finally { await h.close(); }
});

test('a new message with two attachments: the copy in Drafts and the send carry the same bytes, the empty one included', async () => {
  const h = await setupMail({ imap: { uidplus: true } });
  try {
    const pdf = Buffer.from('%PDF-1.4\nuna factura con su huella');
    const first = await h.service.uploadAttachment(h.accountId, 'Presupuesto Cádiz.pdf', chunksOf(pdf));
    const second = await h.service.uploadAttachment(h.accountId, 'vacío.txt', chunksOf(Buffer.alloc(0)));
    assert.equal(first.attachment.name, 'Presupuesto Cádiz.pdf');
    assert.equal(first.attachment.type, 'application/pdf');
    assert.equal(second.attachment.size, 0);
    assert.ok(first.limit >= pdf.byteLength, 'the cap comes back with the file');

    const draft = await h.service.saveDraft({
      key: KEY, account: h.accountId, to: ['bea@example.com'], subject: 'Presupuesto',
      text: 'Hola Bea: va el presupuesto.', attachments: [first.attachment.id, second.attachment.id],
    });
    assert.deepEqual(draft.files.map((f) => f.name), ['Presupuesto Cádiz.pdf', 'vacío.txt']);
    assert.equal(draft.elsewhere, false, 'our own files do not freeze the draft');

    // The account's copy is multipart/mixed with the same files.
    const row = await savedDraft(h, draft.id, 'the draft with its files in the account');
    const copy = h.box().find((m) => header(m.raw, 'Message-ID') === row.remoteId)!;
    assert.match(header(copy.raw, 'Content-Type')!, /multipart\/mixed/);
    const inAccount = await PostalMime.parse(copy.raw);
    assert.equal(inAccount.attachments.length, 2);
    assert.deepEqual(bytesOf(inAccount.attachments[0]!.content), pdf);
    assert.equal(inAccount.attachments[1]!.filename, 'vacío.txt');

    await h.service.sendDraft(draft.id);
    const sent = await PostalMime.parse(h.smtp.messages[0]!.raw);
    assert.equal(sent.attachments.length, 2);
    assert.deepEqual(bytesOf(sent.attachments[0]!.content), pdf);
    assert.equal(createHash('sha256').update(bytesOf(sent.attachments[0]!.content)).digest('hex'), createHash('sha256').update(pdf).digest('hex'));
    assert.equal(bytesOf(sent.attachments[1]!.content).byteLength, 0);

    // It went out: its files are no longer a draft's, and their bytes are gone.
    await until(async () => (await readdir(join(h.home, 'mail-attachments', h.accountId))).length === 0, 'the files removed after the send');
  } finally { await h.close(); }
});

test('a draft with an attachment survives a restart and is sent from Battuta', async () => {
  const h = await setupMail({ imap: { uidplus: true } });
  try {
    const data = Buffer.from('la factura, entera');
    const file = await h.service.uploadAttachment(h.accountId, 'factura.pdf', chunksOf(data));
    const draft = await h.service.saveDraft({
      key: KEY, account: h.accountId, to: ['bea@example.com'], subject: 'Factura',
      text: 'Hola Bea: va la factura.', attachments: [file.attachment.id],
    });
    await savedDraft(h, draft.id, 'the draft with its file in the account');

    await h.restart();
    await h.service.readDrafts(h.accountId);
    const again = (await h.service.drafts()).drafts.find((d) => d.id === draft.id)!;
    assert.equal(again.files.length, 1);
    assert.equal(again.files[0]!.name, 'factura.pdf');
    assert.equal(again.elsewhere, false, 'the account copy shows our own file, not one written elsewhere');
    await h.service.sendDraft(draft.id);
    const sent = await PostalMime.parse(h.smtp.messages[0]!.raw);
    assert.deepEqual(bytesOf(sent.attachments[0]!.content), data);
  } finally { await h.close(); }
});

test('a reply to everyone carries its file too', async () => {
  const h = await setupMail({ imap: { uidplus: true } });
  try {
    const message = await h.inboxId();
    const data = Buffer.from('notas de la llamada');
    const file = await h.service.uploadAttachment(h.accountId, 'notas.txt', chunksOf(data));
    const draft = await h.service.saveDraft({
      key: KEY, message, to: ['bea@example.com'], cc: ['marta@example.com'],
      subject: 'Re: Factura de marzo', text: 'Hola: van las notas.', attachments: [file.attachment.id],
    });
    await h.service.sendDraft(draft.id);
    const sent = await PostalMime.parse(h.smtp.messages[0]!.raw);
    assert.equal(sent.attachments.length, 1);
    assert.equal(sent.attachments[0]!.filename, 'notas.txt');
    assert.deepEqual(bytesOf(sent.attachments[0]!.content), data);
  } finally { await h.close(); }
});

test('the cap counts the encoded message: one file over it, two whose sum is over it, and the send says how much', async () => {
  const h = await setupMail({ imap: { uidplus: true }, maxMessageBytes: 5_000 });
  try {
    await assert.rejects(
      h.service.uploadAttachment(h.accountId, 'grande.bin', chunksOf(Buffer.alloc(6_000))),
      (e: unknown) => e instanceof MailAttachmentError && e.code === 'too-big' && e.limit === 5_000 && (e.over ?? 0) > 0,
    );
    assert.deepEqual((await readdir(join(h.home, 'mail-attachments', h.accountId))).filter((n) => !n.endsWith('.part')), [], 'nothing stays of the refused file');

    const one = await h.service.uploadAttachment(h.accountId, 'uno.bin', chunksOf(Buffer.alloc(2_000)));
    const two = await h.service.uploadAttachment(h.accountId, 'dos.bin', chunksOf(Buffer.alloc(2_000)));
    await assert.rejects(
      h.service.saveDraft({
        key: KEY, account: h.accountId, to: ['bea@example.com'], text: 'Hola',
        attachments: [one.attachment.id, two.attachment.id],
      }),
      (e: unknown) => e instanceof MailAttachmentError && e.code === 'too-big' && e.limit === 5_000,
    );
  } finally { await h.close(); }

  // The server announces a SIZE smaller than the product: the send says so before DATA.
  const s = await setupMail({ imap: { uidplus: true }, smtp: { size: 3_000 } });
  try {
    const file = await s.service.uploadAttachment(s.accountId, 'cabe.bin', chunksOf(Buffer.alloc(2_400)));
    const draft = await s.service.saveDraft({
      key: KEY, account: s.accountId, to: ['bea@example.com'], subject: 'Prueba', text: 'Hola', attachments: [file.attachment.id],
    });
    await assert.rejects(
      s.service.sendDraft(draft.id),
      (e: unknown) => e instanceof MailSendError && e.code === 'too-big' && e.limit === 3_000 && (e.over ?? 0) > 0,
    );
    assert.equal(s.smtp.messages.length, 0, 'nothing reached DATA');
    assert.equal((await s.row(draft.id))!.state, 'pending', 'the draft stays');
  } finally { await s.close(); }
});

test('a name with «../» is only a name, and a cut upload leaves no file behind', async () => {
  const h = await setupMail({ imap: { uidplus: true } });
  try {
    const up = await h.service.uploadAttachment(h.accountId, '../../etc/passwd', chunksOf(Buffer.from('x')));
    assert.equal(up.attachment.name, 'passwd');
    const names = await readdir(join(h.home, 'mail-attachments', h.accountId));
    assert.deepEqual(names, [up.attachment.id], 'the file is named by its uuid, never by the client');

    await assert.rejects(h.service.uploadAttachment(h.accountId, 'corte.bin', cutAfterFirst(Buffer.from('abcdef'))), /cortada/);
    assert.deepEqual(await readdir(join(h.home, 'mail-attachments', h.accountId)), [up.attachment.id], 'the cut one left nothing');
    await assert.rejects(h.service.uploadAttachment('otra-cuenta', 'x.bin', chunksOf(Buffer.from('x'))), (e: unknown) => e instanceof MailAttachmentError && e.code === 'not-found');
  } finally { await h.close(); }
});

test('a copy edited outside with another file is a second draft: ours keeps its own', async () => {
  const h = await setupMail({ imap: { uidplus: true } });
  try {
    const data = Buffer.from('la factura de Battuta');
    const file = await h.service.uploadAttachment(h.accountId, 'factura.pdf', chunksOf(data));
    const draft = await h.service.saveDraft({
      key: KEY, account: h.accountId, to: ['bea@example.com'], subject: 'Factura',
      text: 'Hola Bea: va la factura.', attachments: [file.attachment.id],
    });
    const row = await savedDraft(h, draft.id, 'the draft with its file in the account');

    // The person edits that draft in another program and attaches something else: same Message-ID,
    // another file. Battuta keeps both, never one over the other.
    const box = h.imap.mailboxes.get('Drafts')!;
    const at = box.messages.findIndex((m) => m.uid === row.uid);
    assert.ok(at >= 0);
    box.messages.splice(at, 1);
    const other = Buffer.from('otra cosa');
    h.imap.add('Drafts', `Message-ID: ${row.remoteId}\r\nFrom: ana@example.com\r\nTo: bea@example.com\r\nSubject: Factura\r\nMIME-Version: 1.0\r\nContent-Type: multipart/mixed; boundary="b"\r\n\r\n--b\r\nContent-Type: text/plain; charset=utf-8\r\n\r\nHola\r\n--b\r\nContent-Type: application/pdf; name="otro.pdf"\r\nContent-Disposition: attachment; filename="otro.pdf"\r\nContent-Transfer-Encoding: base64\r\n\r\n${other.toString('base64')}\r\n--b--\r\n`, [], new Date());

    await h.service.readDrafts(h.accountId);
    const all = (await h.service.drafts()).drafts;
    const ours = all.find((d) => d.id === draft.id)!;
    assert.equal(ours.files.length, 1, 'our file stays ours');
    assert.equal(ours.elsewhere, false, 'and it can still be sent from Battuta');
    const foreign = all.find((d) => d.id !== draft.id && d.by === 'account')!;
    assert.equal(foreign.elsewhere, true);
    assert.match(foreign.text, /Hola/);
  } finally { await h.close(); }
});

test('a file uploaded for a draft that is never saved goes a day later, with its bytes', async () => {
  let clock = Date.now();
  const h = await setupMail({ imap: { uidplus: true }, now: () => clock });
  try {
    const up = await h.service.uploadAttachment(h.accountId, 'suelto.txt', chunksOf(Buffer.from('nunca guardado')));
    const dir = join(h.home, 'mail-attachments', h.accountId);
    assert.deepEqual(await readdir(dir), [up.attachment.id]);
    clock += 25 * 60 * 60_000;
    await h.service.sweepAttachments();
    assert.deepEqual(await readdir(dir), [], 'the day after, the file is gone');
  } finally { await h.close(); }
});

/** The bytes of a parsed attachment, whatever shape the parser gave them in. */
function bytesOf(content: string | ArrayBuffer | Uint8Array): Buffer {
  if (typeof content === 'string') return Buffer.from(content);
  return content instanceof ArrayBuffer ? Buffer.from(new Uint8Array(content)) : Buffer.from(content);
}

/** One file as the pieces a request brings. */
async function* chunksOf(data: Buffer): AsyncIterable<Buffer> {
  for (let at = 0; at < data.length; at += 1024) yield data.subarray(at, Math.min(data.length, at + 1024));
  if (!data.length) yield Buffer.alloc(0);
}

/** A request cut in the middle: the sink has one piece and never the rest. */
async function* cutAfterFirst(data: Buffer): AsyncIterable<Buffer> {
  yield data.subarray(0, 1);
  throw new Error('subida cortada');
}
