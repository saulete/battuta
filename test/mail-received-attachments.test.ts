import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { MailAttachmentError } from '../src/shared/mail-attachments.ts';
import { setupMail, type MailHarness } from './support/mail-service.ts';
import { until } from './until.ts';

/**
 * The files of a message that arrived, opened from the reader: the bytes come from the account
 * (read-only), the same file the card names, for a PDF, a picture and any other kind alike. Another
 * person's mailbox, a place with no file and a message that is not on the server any more say so.
 */
const PDF = Buffer.from('%PDF-1.4\nfactura de marzo\n%%EOF');
const PNG = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex');
const ZIP = Buffer.from('504b0304140000000800', 'hex');

const withFiles = (id: string): string => [
  `Message-ID: <${id}@example.com>`, 'From: Bea <bea@example.com>', 'To: ana@example.com', 'Subject: Papeles',
  'Date: Tue, 8 Dec 2026 11:00:00 +0000', 'MIME-Version: 1.0', 'Content-Type: multipart/mixed; boundary="b1"', '',
  '--b1', 'Content-Type: text/plain; charset=utf-8', '', 'Van los papeles.',
  '--b1', 'Content-Type: application/pdf; name="Factura marzo.pdf"', 'Content-Disposition: attachment; filename="Factura marzo.pdf"', 'Content-Transfer-Encoding: base64', '', PDF.toString('base64'),
  '--b1', 'Content-Type: image/png; name="plano.png"', 'Content-Disposition: attachment; filename="plano.png"', 'Content-Transfer-Encoding: base64', '', PNG.toString('base64'),
  '--b1', 'Content-Type: application/zip; name="../../fotos.zip"', 'Content-Disposition: attachment; filename="../../fotos.zip"', 'Content-Transfer-Encoding: base64', '', ZIP.toString('base64'),
  '--b1--', '',
].join('\r\n');

async function received(h: MailHarness, id: string): Promise<string> {
  h.imap.add('INBOX', withFiles(id), [], new Date());
  await h.service.checkAllNow();
  await until(async () => (await h.store.list(h.accountId, { limit: 10 })).some((r) => r.data.messageId === `<${id}@example.com>`), 'the message with files read');
  return (await h.store.list(h.accountId, { limit: 10 })).find((r) => r.data.messageId === `<${id}@example.com>`)!.id;
}

test('a received PDF, picture and archive open with the bytes and the name the card shows', async () => {
  const h = await setupMail({ imap: { uidplus: true } });
  try {
    const id = await received(h, 'papeles');
    const pdf = await h.service.receivedAttachment(id, 0);
    assert.equal(pdf.name, 'Factura marzo.pdf');
    assert.equal(pdf.type, 'application/pdf');
    assert.deepEqual(pdf.content, PDF);
    const png = await h.service.receivedAttachment(id, 1);
    assert.equal(png.name, 'plano.png');
    assert.equal(png.type, 'image/png');
    assert.deepEqual(png.content, PNG);
    const zip = await h.service.receivedAttachment(id, 2);
    assert.equal(zip.name, 'fotos.zip', 'a path in the name never reaches the file');
    assert.deepEqual(zip.content, ZIP);
    assert.ok(h.box('INBOX').every((m) => !m.flags.includes('\\Deleted')), 'reading a file changes nothing in the account');
  } finally { await h.close(); }
});

test('a place with no file, and a message gone from the account, are not found', async () => {
  const h = await setupMail({ imap: { uidplus: true } });
  try {
    const id = await received(h, 'papeles');
    await assert.rejects(h.service.receivedAttachment(id, 3), (e: unknown) => e instanceof MailAttachmentError && e.code === 'not-found');
    await assert.rejects(h.service.receivedAttachment('no-such-message', 0), (e: unknown) => e instanceof MailAttachmentError && e.code === 'not-found');
    // The server lost it (moved elsewhere by another program): never another message's file.
    const box = h.imap.mailboxes.get('INBOX')!;
    box.messages = box.messages.filter((m) => !m.raw.includes('<papeles@example.com>'));
    await assert.rejects(h.service.receivedAttachment(id, 0), (e: unknown) => e instanceof MailAttachmentError && e.code === 'not-found');
  } finally { await h.close(); }
});

test('another person’s mailbox in the same core: its files are not found', async () => {
  const h = await setupMail({ imap: { uidplus: true } });
  try {
    const id = await received(h, 'papeles');
    await h.service.stop();
    // As a multi-user layer leaves it: the account is someone else's now.
    const file = join(h.home, 'mail.json');
    const data = JSON.parse(await readFile(file, 'utf8')) as { accounts: { usedBy?: unknown }[] };
    for (const a of data.accounts) a.usedBy = { kind: 'person', id: 'p2' };
    await writeFile(file, JSON.stringify(data));
    await h.restart();
    await assert.rejects(h.service.receivedAttachment(id, 0), (e: unknown) => e instanceof MailAttachmentError && e.code === 'not-found');
  } finally { await h.close(); }
});
