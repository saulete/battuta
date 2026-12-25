import assert from 'node:assert/strict';
import test from 'node:test';
import type { StoreContext } from '../src/core/data-store.ts';
import { adopt, removeOwnDraft } from '../src/core/mail/account-drafts/box.ts';
import { MAIL_DRAFTS_SPACE } from '../src/core/mail/drafts.ts';
import { ImapClient, ImapError } from '../src/core/mail/imap.ts';
import { MailReplyError } from '../src/core/mail/reply.ts';
import { startImapServer, type ImapMessage } from './support/imap-server.ts';
import { inbox, savedDraft as saved, setupMail as setup, type MailHarness as Harness } from './support/mail-service.ts';
import { until } from './until.ts';

/**
 * Every draft lives in the account's Drafts folder: saving, changing, sending and discarding leave the
 * folder as they should, with and without UIDPLUS; a draft written in another program is read in and
 * sent from here; Battuta only ever takes out the exact version it saved; nothing goes out without
 * the person's «Enviar». Every write is checked against the test server's own command log.
 */
const KEY = 'editor-opening-0001';
const KEY2 = 'editor-opening-0002';
const ctx: StoreContext = { person: { id: 'p1', name: 'Ana' }, actor: { kind: 'app', id: 'mail' } };

/** A draft as another program saves it. */
const outside = (o: { id: string; text: string; to?: string; cc?: string; bcc?: string; inReplyTo?: string; attachment?: boolean }): string => {
  const head = [
    `Message-ID: ${o.id}`, 'From: Ana <ana@example.com>', `To: ${o.to ?? 'bea@example.com'}`,
    ...(o.cc ? [`Cc: ${o.cc}`] : []), ...(o.bcc ? [`Bcc: ${o.bcc}`] : []),
    `Subject: Re: Factura de marzo`, ...(o.inReplyTo ? [`In-Reply-To: ${o.inReplyTo}`] : []),
    'Date: Tue, 8 Dec 2026 09:00:00 +0000', 'MIME-Version: 1.0',
  ];
  if (!o.attachment) return `${[...head, 'Content-Type: text/plain; charset=utf-8'].join('\r\n')}\r\n\r\n${o.text}\r\n`;
  return `${[...head, 'Content-Type: multipart/mixed; boundary="b1"'].join('\r\n')}\r\n\r\n--b1\r\nContent-Type: text/plain; charset=utf-8\r\n\r\n${o.text}\r\n--b1\r\nContent-Type: application/pdf; name="factura.pdf"\r\nContent-Disposition: attachment; filename="factura.pdf"\r\nContent-Transfer-Encoding: base64\r\n\r\nJVBERi0xLjQK\r\n--b1--\r\n`;
};

/** The text of a draft Battuta saved: its one base64 text part. */
const textOf = (m: ImapMessage): string => {
  const at = m.raw.indexOf('\r\n\r\n');
  return Buffer.from(m.raw.slice(at + 4).replace(/\s+/g, ''), 'base64').toString('utf8');
};
const header = (m: ImapMessage, name: string): string | null => new RegExp(`^${name}:\\s*(.*)$`, 'im').exec(m.raw)?.[1]?.trim() ?? null;

const noBareExpunge = (h: Harness): void => assert.ok(!h.imap.lines.some((l) => /^EXPUNGE\b/i.test(l)), 'never a bare EXPUNGE');

test('with UIDPLUS: saving, changing, sending and discarding leave the Drafts folder as they should', async () => {
  const h = await setup({ imap: { uidplus: true } });
  try {
    const message = await h.inboxId();
    const draft = await h.service.saveDraft({ key: KEY, message, text: 'Primera versión' });
    assert.equal(draft.by, 'person');
    assert.equal(draft.kind, 'reply');
    assert.equal(draft.to?.address, 'bea@example.com');
    assert.equal(draft.subject, 'Re: Factura de marzo');
    const first = await saved(h, draft.id, 'the first version in the account');
    assert.equal(h.box().length, 1);
    assert.deepEqual(h.box()[0]!.flags, ['\\Seen', '\\Draft']);
    assert.equal(textOf(h.box()[0]!), 'Primera versión');
    assert.equal(header(h.box()[0]!, 'In-Reply-To'), '<m1@example.com>');
    assert.equal(header(h.box()[0]!, 'Message-ID'), first.remoteId);

    await h.service.saveDraft({ key: KEY, text: 'Segunda versión' });
    await until(() => h.box().length === 1 && textOf(h.box()[0]!) === 'Segunda versión', 'the second version replaces the first');
    assert.ok(h.imap.lines.includes(`UID EXPUNGE ${first.uid}`), 'the first version goes by its own UID');
    noBareExpunge(h);
    assert.equal(h.smtp.messages.length, 0, 'saving never sends');
    assert.equal((await h.service.drafts()).drafts.filter((d) => d.id === draft.id).length, 1, 'one draft, not two');

    await h.service.sendDraft(draft.id);
    assert.equal(h.smtp.messages.length, 1);
    await until(() => h.box().length === 0, 'sent: out of the Drafts folder');
    await until(async () => (await h.row(draft.id))?.sync === null, 'nothing left to clean');
    assert.equal((await h.row(draft.id))!.state, 'sent');

    const other = await h.service.saveDraft({ key: KEY2, account: h.accountId, to: ['carla@example.com'], subject: 'Hola', text: 'Un correo nuevo' });
    assert.equal(other.kind, 'new');
    await saved(h, other.id, 'the new message saved');
    assert.equal(header(h.box()[0]!, 'To'), 'carla@example.com');
    await h.service.discardDraft(other.id);
    await until(() => h.box().length === 0, 'discarded: out of the Drafts folder');
    assert.equal(h.smtp.messages.length, 1, 'only the «Enviar» sent');
    noBareExpunge(h);
  } finally { await h.close(); }
});

test('without UIDPLUS: the old version goes to the Trash, and nothing but that version is ever touched', async () => {
  const h = await setup();
  try {
    // Another program's draft, and a message it marked \Deleted: neither is Battuta's to touch.
    h.imap.add('Drafts', outside({ id: '<otro@example.com>', text: 'De otro programa' }), ['\\Seen', '\\Draft']);
    h.imap.add('Drafts', outside({ id: '<borrado@example.com>', text: 'Marcado' }), ['\\Deleted']);
    const draft = await h.service.saveDraft({ key: KEY, message: await h.inboxId(), text: 'Uno' });
    const first = await saved(h, draft.id, 'saved without UIDPLUS: its UID found by its Message-ID');
    assert.ok(first.uid > 0);
    await h.service.saveDraft({ key: KEY, text: 'Dos' });
    await until(() => h.box('Trash').length === 1, 'the first version moved to the Trash');
    assert.equal(textOf(h.box('Trash')[0]!), 'Uno');
    assert.deepEqual(h.box().map((m) => header(m, 'Message-ID')).slice(0, 2), ['<otro@example.com>', '<borrado@example.com>'], 'the others stay as they were');
    assert.equal(h.box().length, 3);
    assert.ok(!h.imap.lines.some((l) => /EXPUNGE/i.test(l)), 'no EXPUNGE of any kind without UIDPLUS');
    await h.service.readDrafts(h.accountId);
    const list = (await h.service.drafts()).drafts;
    assert.deepEqual(list.map((d) => d.by).sort(), ['account', 'person'], 'the message marked \\Deleted is not a draft any more');
  } finally { await h.close(); }
});

test('without UIDPLUS nor MOVE: the old version is only marked \\Deleted, never expunged', async () => {
  const h = await setup({ imap: { noMove: true } });
  try {
    const draft = await h.service.saveDraft({ key: KEY, message: await h.inboxId(), text: 'Uno' });
    const first = await saved(h, draft.id, 'saved');
    await h.service.saveDraft({ key: KEY, text: 'Dos' });
    await until(() => h.box().find((m) => m.uid === first.uid)?.flags.includes('\\Deleted') === true, 'the first version marked \\Deleted');
    await saved(h, draft.id, 'the second version saved');
    assert.equal(h.box().length, 2, 'it stays in the folder until the server empties it');
    assert.ok(!h.imap.lines.some((l) => /EXPUNGE/i.test(l)));
    await h.service.readDrafts(h.accountId);
    assert.equal((await h.service.drafts()).drafts.length, 1, 'the version marked \\Deleted is not read back as a draft');
  } finally { await h.close(); }
});

test('a server without a Drafts folder gets «Drafts», said once; one that refuses keeps the draft in Battuta', async () => {
  const h = await setup({ imap: { uidplus: true, mailboxes: ['INBOX'], specialUse: {} } });
  try {
    const draft = await h.service.saveDraft({ key: KEY, message: await h.inboxId(), text: 'Hola' });
    await saved(h, draft.id, 'saved in the folder Battuta made');
    assert.equal(h.box('Drafts').length, 1);
    assert.ok(h.imap.lines.includes('CREATE "Drafts"'));
    assert.deepEqual((await h.service.drafts()).created, [{ account: h.accountId, folder: 'Drafts' }]);
    assert.deepEqual((await h.service.drafts()).created, [], 'said once');
  } finally { await h.close(); }
  const r = await setup({ imap: { uidplus: true, mailboxes: ['INBOX'], specialUse: {}, noCreate: true } });
  try {
    const draft = await r.service.saveDraft({ key: KEY, message: await r.inboxId(), text: 'Hola' });
    await until(async () => (await r.row(draft.id))?.sync === 'local', 'kept only in Battuta');
    const view = (await r.service.drafts()).drafts.find((d) => d.id === draft.id)!;
    assert.equal(view.saved, 'local', 'the draft says so');
    assert.equal(view.text, 'Hola', 'and keeps its text');
    assert.equal(r.imap.mailboxes.has('Drafts'), false);
  } finally { await r.close(); }
});

test('edited in another program and then in Battuta: the other version stays on the server, as a draft of its own', async () => {
  const h = await setup({ imap: { uidplus: true } });
  try {
    const draft = await h.service.saveDraft({ key: KEY, message: await h.inboxId(), text: 'Mi texto' });
    const first = await saved(h, draft.id, 'saved');
    // Gmail edits it: a new UID, the same Message-ID, and the old UID goes.
    const box = h.imap.mailboxes.get('Drafts')!;
    box.messages.splice(0, 1);
    h.imap.add('Drafts', outside({ id: first.remoteId!, text: 'Texto de Gmail', inReplyTo: '<m1@example.com>' }), ['\\Seen', '\\Draft']);
    await h.service.saveDraft({ key: KEY, text: 'Mi texto, cambiado' });
    await until(() => h.box().length === 2, 'Battuta’s version goes up beside it');
    await saved(h, draft.id, 'the newest save is the draft');
    assert.ok(h.box().some((m) => m.raw.includes('Texto de Gmail')), 'the version edited elsewhere is never deleted');
    assert.ok(!h.imap.lines.some((l) => /^UID (STORE|EXPUNGE|MOVE)/i.test(l)), 'nothing was taken out');
    await h.service.readDrafts(h.accountId);
    const texts = (await h.service.drafts()).drafts.map((d) => d.text).sort();
    assert.deepEqual(texts, ['Mi texto, cambiado', 'Texto de Gmail'], 'both texts are drafts');
  } finally { await h.close(); }
});

test('edited only in another program: its text becomes the draft’s, and nothing is deleted', async () => {
  const h = await setup({ imap: { uidplus: true } });
  try {
    const draft = await h.service.saveDraft({ key: KEY, message: await h.inboxId(), text: 'Mi texto' });
    const first = await saved(h, draft.id, 'saved');
    h.imap.mailboxes.get('Drafts')!.messages.splice(0, 1);
    const edited = h.imap.add('Drafts', outside({ id: first.remoteId!, text: 'Texto de Gmail', inReplyTo: '<m1@example.com>' }), ['\\Seen', '\\Draft']);
    await h.service.readDrafts(h.accountId);
    const row = (await h.row(draft.id))!;
    assert.equal(row.text, 'Texto de Gmail');
    assert.equal(row.uid, edited.uid);
    assert.equal(row.by, 'person');
    assert.equal((await h.service.drafts()).drafts.length, 1, 'one draft');
    assert.equal(h.box().length, 1);
  } finally { await h.close(); }
});

test('a draft written in another program shows up and is sent from here; one with a Bcc or attachments is shown and never sent', async () => {
  const h = await setup({ imap: { uidplus: true } });
  try {
    const message = await h.inboxId();
    h.imap.add('Drafts', outside({ id: '<gmail-1@example.com>', text: 'Escrito en el móvil', cc: 'carla@example.com', inReplyTo: '<m1@example.com>' }), ['\\Seen', '\\Draft']);
    h.imap.add('Drafts', outside({ id: '<gmail-2@example.com>', text: 'Con la factura', inReplyTo: '<m1@example.com>', attachment: true }), ['\\Seen', '\\Draft']);
    h.imap.add('Drafts', outside({ id: '<gmail-3@example.com>', text: 'Con copia oculta', bcc: 'ojo@example.com', inReplyTo: '<m1@example.com>' }), ['\\Seen', '\\Draft']);
    await h.service.readDrafts(h.accountId);
    const list = (await h.service.drafts()).drafts;
    const plain = list.find((d) => d.text.includes('Escrito en el móvil'))!;
    const withFile = list.find((d) => d.text.includes('Con la factura'))!;
    const withBcc = list.find((d) => d.text.includes('Con copia oculta'))!;
    assert.equal(plain.by, 'account');
    assert.equal(plain.message, message, 'linked to the message it answers');
    assert.equal(plain.elsewhere, false);
    assert.equal(withFile.elsewhere, true, 'attachments: sent from the other program');
    assert.equal(withBcc.elsewhere, true, 'a Bcc: sent from the other program');
    assert.deepEqual(withBcc.bcc.map((a) => a.address), ['ojo@example.com'], 'its Bcc is shown');

    for (const d of [withFile, withBcc]) {
      await assert.rejects(h.service.sendDraft(d.id), (e: unknown) => e instanceof MailReplyError && e.code === 'elsewhere');
      await assert.rejects(h.service.sendDraft(d.id, 'Otro texto', { anyway: true }), (e: unknown) => e instanceof MailReplyError && e.code === 'elsewhere');
    }
    // Edited in Battuta, the new version in the account keeps the Bcc the person wrote there.
    await h.service.saveDraft({ id: withBcc.id, text: 'Con copia oculta, retocado' });
    await until(async () => (await h.row(withBcc.id))?.sync === 'saved', 'the edited version in the account');
    const version = h.box().find((m) => m.uid === (h.imap.mailboxes.get('Drafts')!.lastUid));
    assert.equal(header(version!, 'Message-ID'), (await h.row(withBcc.id))!.remoteId, 'the newest copy is Battuta’s version');
    assert.equal(header(version!, 'Bcc'), 'ojo@example.com', 'the Bcc is kept in the account');
    assert.ok(!h.box().some((m) => m.raw.includes('<gmail-3@example.com>')), 'the version before it is out');
    await assert.rejects(h.service.sendDraft(withBcc.id), (e: unknown) => e instanceof MailReplyError && e.code === 'elsewhere', 'still not sent');

    await h.service.sendDraft(plain.id);
    assert.equal(h.smtp.messages.length, 1, 'only the plain one went out');
    assert.deepEqual(h.smtp.messages[0]!.to.sort(), ['bea@example.com', 'carla@example.com']);
    await until(() => h.box().length === 2, 'the sent one is out of the folder');
    assert.ok(!h.box().some((m) => m.raw.includes('<gmail-1@example.com>')), 'the sent one is gone');
    assert.ok(h.box().some((m) => m.raw.includes('<gmail-2@example.com>')), 'the one with attachments stays');
  } finally { await h.close(); }
});

test('a draft written in another program with attachments is never saved over nor uploaded: its version stays until the person discards it', async () => {
  const h = await setup({ imap: { uidplus: true } });
  try {
    await h.inboxId();
    const original = h.imap.add('Drafts', outside({ id: '<gmail-adj@example.com>', text: 'Con la factura', inReplyTo: '<m1@example.com>', attachment: true }), ['\\Seen', '\\Draft']);
    const raw = original.raw;
    await h.service.readDrafts(h.accountId);
    const draft = (await h.service.drafts()).drafts.find((d) => d.text.includes('Con la factura'))!;
    assert.equal(draft.elsewhere, true);
    const writes = (from: number) => h.imap.lines.slice(from).filter((l) => /\b(APPEND|STORE|EXPUNGE|MOVE)\b/i.test(l));
    const before = h.imap.lines.length;

    // Saving it from here is refused (the route answers 409 elsewhere): nothing changes, here or there.
    await assert.rejects(h.service.saveDraft({ id: draft.id, text: 'Sin la factura' }), (e: unknown) => e instanceof MailReplyError && e.code === 'elsewhere');
    assert.equal((await h.row(draft.id))!.text, 'Con la factura', 'Battuta’s copy keeps its text');
    // Even marked as changed by a slip, the account side never uploads nor replaces it.
    await h.drafts.update(draft.id, { text: 'Sin la factura', savedAt: Date.now() + 1_000, sync: 'pending' });
    await h.restart();
    await h.service.readDrafts(h.accountId);
    await h.service.draftsSettled();
    assert.deepEqual(writes(before), [], 'no APPEND, no STORE, no EXPUNGE');
    assert.deepEqual(h.box().map((m) => [m.uid, m.raw]), [[original.uid, raw]], 'the version written in Gmail stays as it was, attachment included');

    // Only the person's «Descartar» takes it out.
    await h.service.discardDraft(draft.id);
    await until(() => h.box().length === 0, 'discarded: out of the folder');
    noBareExpunge(h);
    assert.equal(h.smtp.messages.length, 0, 'nothing went out');
  } finally { await h.close(); }
});

test('«Descartar» a draft written in another program moves it to the Trash, even with UIDPLUS', async () => {
  const h = await setup({ imap: { uidplus: true } });
  try {
    await h.inboxId();
    h.imap.add('Drafts', outside({ id: '<gmail-descartar@example.com>', text: 'Lo escribí en Gmail', inReplyTo: '<m1@example.com>' }), ['\\Seen', '\\Draft']);
    await h.service.readDrafts(h.accountId);
    const draft = (await h.service.drafts()).drafts.find((d) => d.by === 'account')!;
    assert.ok(draft, 'the draft written elsewhere is read in');
    await h.service.discardDraft(draft.id);
    await until(() => h.box().length === 0, 'discarded: out of the Drafts folder');
    await until(() => h.box('Trash').length === 1, 'kept in the Trash');
    assert.equal(header(h.box('Trash')[0]!, 'Message-ID'), '<gmail-descartar@example.com>');
    assert.match(h.box('Trash')[0]!.raw, /Lo escribí en Gmail/);
    assert.ok(h.imap.lines.some((l) => /^UID MOVE /i.test(l)), 'moved to the Trash');
    assert.ok(!h.imap.lines.some((l) => /^UID EXPUNGE /i.test(l)), 'not expunged for good');
    noBareExpunge(h);
    assert.equal(h.smtp.messages.length, 0, 'nothing went out');
  } finally { await h.close(); }
});

test('a trim keeps a row whose copy is still in the account: reading it back does not duplicate it', async () => {
  const h = await setup({ imap: { uidplus: true } });
  try {
    const draft = await h.service.saveDraft({ key: KEY, message: await h.inboxId(), text: 'Sigue en la cuenta' });
    await saved(h, draft.id, 'saved in the account');
    // «Saved» is written before the queue looks at the row once more: decided before that look, its copy would go.
    await h.service.draftsSettled();
    // A decided row whose copy is still in the account (for example before its cleanup runs).
    await h.drafts.update(draft.id, { state: 'discarded' });
    assert.equal(await h.drafts.trim(h.accountId, 0), 0, 'the row with a copy is not trimmed');
    assert.ok(await h.row(draft.id), 'the row stays');
    await h.service.readDrafts(h.accountId);
    const drafts = (await h.service.drafts()).drafts;
    assert.equal(drafts.filter((d) => d.by === 'account').length, 0, 'not brought back as a draft of the account');
    assert.equal(h.box().length, 1, 'the copy stays where it was');
  } finally { await h.close(); }
});

test('an automatic draft edited (in another program or here) and left behind by its thread stays in the account; «Ignorar» takes it out', async () => {
  const h = await setup({ imap: { uidplus: true } });
  try {
    const auto = async (message: string, text: string): Promise<string> => {
      const row = await h.drafts.insert({
        account: h.accountId, message, thread: '<m1@example.com>', from: 'bea@example.com', fromName: 'Bea',
        to: 'bea@example.com', toName: 'Bea', replyToDiffers: false, subject: 'Factura de marzo', text, state: 'pending', createdAt: Date.now(),
      });
      await h.restart();
      await saved(h, row.id, `the automatic draft «${text}» in the account`);
      return row.id;
    };
    // Each one a second after the one before (the arrival is kept to the second, and a tie goes by id).
    const newer = async (n: number): Promise<void> => {
      // The watcher only hears an arrival while it is in IDLE; wait for it, never add in between.
      await until(() => h.imap.idleCount() >= 1, 'the account watching');
      h.imap.add('INBOX', inbox(n, 'In-Reply-To: <m1@example.com>\r\nReferences: <m1@example.com>\r\n'), [], new Date(Date.now() - (10 - n) * 1_000));
      await until(async () => (await h.store.list(h.accountId, { limit: 10 })).length === n, `message ${n} read`);
    };
    const writes = (from: number) => h.imap.lines.slice(from).filter((l) => /\b(APPEND|STORE|EXPUNGE|MOVE)\b/i.test(l));

    // Corrected in Gmail: a new UID with the same Message-ID, read in as the draft's text.
    const one = await auto(await h.inboxId(), 'Primera');
    const first = (await h.row(one))!;
    h.imap.mailboxes.get('Drafts')!.messages.splice(0, 1);
    const fixed = h.imap.add('Drafts', outside({ id: first.remoteId!, text: 'Corregido en Gmail', inReplyTo: '<m1@example.com>' }), ['\\Seen', '\\Draft']);
    await h.service.readDrafts(h.accountId);
    assert.equal((await h.row(one))!.text, 'Corregido en Gmail');
    assert.equal((await h.row(one))!.edited, true, 'an edit read from the account counts as the person’s');
    let before = h.imap.lines.length;
    await newer(2);
    await until(async () => { await h.service.drafts(); return (await h.row(one))?.state === 'stale'; }, 'stale in Battuta');
    await h.service.drafts();
    await h.service.readDrafts(h.accountId);
    await h.service.draftsSettled();
    assert.deepEqual(writes(before), [], 'nothing written to the account');
    assert.deepEqual(h.box().map((m) => [m.uid, m.raw]), [[fixed.uid, fixed.raw]], 'the version corrected in Gmail stays on the server');
    assert.equal((await h.service.drafts()).drafts.filter((d) => d.text === 'Corregido en Gmail').length, 1, 'and is not read in again as another draft');
    // «Ignorar» is the person's: that takes it out.
    await h.service.ignoreDraft(one);
    await until(() => h.box().length === 0, '«Ignorar» takes it out');

    // Edited here: the same.
    const m2 = (await h.store.list(h.accountId, { limit: 10 })).find((r) => r.data.messageId === '<m2@example.com>')!.id;
    const two = await auto(m2, 'Segunda');
    await h.service.saveDraft({ id: two, text: 'Segunda, retocada aquí' });
    await until(async () => { const r = await h.row(two); return r?.sync === 'saved' && r.uploadedAt >= r.savedAt; }, 'the edit in the account');
    const kept = h.box().map((m) => [m.uid, m.raw]);
    assert.equal(kept.length, 1);
    before = h.imap.lines.length;
    await newer(3);
    await until(async () => { await h.service.drafts(); return (await h.row(two))?.state === 'stale'; }, 'stale in Battuta');
    await h.service.readDrafts(h.accountId);
    await h.service.draftsSettled();
    assert.deepEqual(writes(before), [], 'nothing written to the account');
    assert.deepEqual(h.box().map((m) => [m.uid, m.raw]), kept, 'the version edited here stays on the server');
    assert.equal(h.smtp.messages.length, 0, 'nothing went out');
  } finally { await h.close(); }
});

test('sent, and the account fails to take the draft out: it goes out once and stays «sent» until it is cleaned', async () => {
  const h = await setup({ imap: { uidplus: true } });
  try {
    const draft = await h.service.saveDraft({ key: KEY, message: await h.inboxId(), text: 'Hola, Bea' });
    await saved(h, draft.id, 'saved');
    h.imapOptions.refuse = (c) => /^UID (STORE|EXPUNGE|MOVE)\b/i.test(c);
    await h.service.sendDraft(draft.id);
    assert.equal(h.smtp.messages.length, 1);
    await until(async () => (await h.row(draft.id))?.sync === 'cleanup' && h.imap.lines.some((l) => /^UID STORE/i.test(l)), 'the removal was tried and refused');
    await h.service.draftsSettled();
    assert.equal((await h.row(draft.id))!.state, 'sent');
    assert.equal((await h.row(draft.id))!.sync, 'cleanup', 'marked to be cleaned later');
    assert.equal(h.box().length, 1);
    await assert.rejects(h.service.sendDraft(draft.id), (e: unknown) => e instanceof MailReplyError && e.code === 'not-pending');
    delete h.imapOptions.refuse;
    await h.restart();
    await until(() => h.box().length === 0, 'cleaned after the restart');
    await until(async () => (await h.row(draft.id))?.sync === null, 'nothing left to clean');
    assert.equal(h.smtp.messages.length, 1, 'never sent again');
  } finally { await h.close(); }
});

test('a restart with drafts not yet in the account sends them up, once', async () => {
  const h = await setup({ imap: { uidplus: true } });
  try {
    h.imapOptions.refuse = (c) => /^APPEND\b/i.test(c);
    const draft = await h.service.saveDraft({ key: KEY, message: await h.inboxId(), text: 'Sin conexión' });
    await until(() => h.imap.commands.includes('APPEND'), 'the upload was tried');
    await h.service.draftsSettled();
    assert.equal((await h.row(draft.id))!.sync, 'pending');
    delete h.imapOptions.refuse;
    await h.restart();
    await saved(h, draft.id, 'saved after the restart');
    assert.equal(h.box().length, 1);
    await h.restart();
    await h.service.draftsSettled();
    assert.equal(h.box().length, 1, 'a second restart adds nothing');
    assert.equal(h.smtp.messages.length, 0);
  } finally { await h.close(); }
});

test('a draft left «sending» by a stop is never sent again by itself, and its copy stays', async () => {
  const h = await setup({ imap: { uidplus: true } });
  try {
    const draft = await h.service.saveDraft({ key: KEY, message: await h.inboxId(), text: 'Hola' });
    await saved(h, draft.id, 'saved');
    // The process stopped between the server taking the message and writing «sent».
    await h.drafts.setState(draft.id, 'sending');
    await h.restart();
    await until(async () => (await h.row(draft.id))?.state === 'unknown', 'unknown after the restart');
    await h.service.draftsSettled();
    assert.equal(h.smtp.messages.length, 0, 'nothing was sent');
    assert.equal(h.box().length, 1, 'its copy stays as it is');
    await assert.rejects(h.service.sendDraft(draft.id), (e: unknown) => e instanceof MailReplyError && e.code === 'not-pending');
  } finally { await h.close(); }
});

test('migration: only the automatic drafts still pending go to the account, once, even after a stop halfway', async () => {
  let pendingId = '';
  let crashedId = '';
  const h = await setup({
    imap: { uidplus: true },
    async before({ dataStore, accountId, imap }) {
      // Rows as an earlier version wrote them: no `by`, no `sync`.
      const old = (id: string, state: string, text: string) => ({
        id, scope: { kind: 'all' as const },
        data: { account: accountId, message: '', thread: 't1', from: 'bea@example.com', fromName: 'Bea', to: 'bea@example.com', toName: 'Bea', replyToDiffers: false, subject: 'Factura de marzo', text, state, madeAt: Date.now() - 60_000 },
      });
      pendingId = 'old-pending';
      await dataStore.insert(ctx, MAIL_DRAFTS_SPACE, [
        old(pendingId, 'pending', 'Pendiente'), old('old-sent', 'sent', 'Enviado'),
        old('old-ignored', 'ignored', 'Ignorado'), old('old-stale', 'stale', 'Obsoleto'),
      ]);
      // One a run already migrated and was appending when it stopped: the copy is in the folder,
      // its UID was never written.
      crashedId = 'old-crashed';
      const at = Date.now() - 5_000;
      await dataStore.insert(ctx, MAIL_DRAFTS_SPACE, [{
        id: crashedId, scope: { kind: 'all' },
        data: { ...old(crashedId, 'pending', 'A medias').data, by: 'auto', kind: 'reply', sync: 'pending', savedAt: at, intentId: '<battuta-crash@example.com>', intentAt: at, intentSaved: at },
      }]);
      imap.add('Drafts', outside({ id: '<battuta-crash@example.com>', text: 'A medias' }), ['\\Seen', '\\Draft']);
    },
  });
  try {
    await saved(h, pendingId, 'the pending one goes up');
    const adopted = await saved(h, crashedId, 'the one halfway is adopted');
    assert.equal(adopted.remoteId, '<battuta-crash@example.com>');
    assert.equal(h.box().length, 2, 'one copy each: the halfway one was not appended again');
    assert.equal(textOf(h.box().find((m) => m.uid !== adopted.uid)!), 'Pendiente');
    for (const id of ['old-sent', 'old-ignored', 'old-stale']) {
      const row = (await h.row(id))!;
      assert.equal(row.by, 'auto');
      assert.equal(row.sync, null, `${id} never goes to the account`);
    }
    await h.restart();
    await h.service.draftsSettled();
    assert.equal(h.box().length, 2, 'a restart adds nothing');
    assert.equal(h.smtp.messages.length, 0);
  } finally { await h.close(); }
});

test('the automatic draft is in the account too; «Lo contesto yo», «Ignorar» and a newer message take it out', async () => {
  const h = await setup({ imap: { uidplus: true } });
  try {
    const message = await h.inboxId();
    const auto = async (text: string): Promise<string> => {
      const row = await h.drafts.insert({
        account: h.accountId, message, thread: '<m1@example.com>', from: 'bea@example.com', fromName: 'Bea',
        to: 'bea@example.com', toName: 'Bea', replyToDiffers: false, subject: 'Factura de marzo', text, state: 'pending', createdAt: Date.now(),
      });
      await h.restart();
      await saved(h, row.id, `the automatic draft «${text}» in the account`);
      return row.id;
    };
    const one = await auto('Primera');
    assert.equal(header(h.box()[0]!, 'Subject'), 'Re: Factura de marzo');
    await h.service.takeDraft(one);
    await until(() => h.box().length === 0, '«Lo contesto yo» takes it out');
    const two = await auto('Segunda');
    await h.service.ignoreDraft(two);
    await until(() => h.box().length === 0, '«Ignorar» takes it out');
    const three = await auto('Tercera');
    await until(() => h.imap.idleCount() >= 1, 'the account watching');
    h.imap.add('INBOX', inbox(2, 'In-Reply-To: <m1@example.com>\r\nReferences: <m1@example.com>\r\n'));
    await until(async () => (await h.store.list(h.accountId, { limit: 10 })).length === 2, 'the newer message read');
    await until(async () => { await h.service.drafts(); return h.box().length === 0; }, 'a newer message takes it out');
    assert.equal((await h.row(three))!.state, 'stale');
    const own = await h.service.saveDraft({ key: KEY, message, text: 'Mío' });
    await assert.rejects(h.service.takeDraft(own.id), (e: unknown) => e instanceof MailReplyError && e.code === 'not-auto');
    assert.equal(h.smtp.messages.length, 0, 'nothing went out without «Enviar»');
  } finally { await h.close(); }
});

test('adopting by Message-ID only takes one copy dated from the attempt on; removing only takes the exact UID', async () => {
  const imap = await startImapServer({ user: 'ana', password: 'secreto', readOnly: false, uidplus: true, mailboxes: ['INBOX', 'Drafts', 'Archivo'] });
  const client = await ImapClient.connect({ host: '127.0.0.1', port: imap.port, secure: 'plain', user: 'ana', password: 'secreto' });
  try {
    const now = Date.now();
    imap.add('Archivo', outside({ id: '<uno@example.com>', text: 'Un correo de verdad' }));
    imap.add('Drafts', outside({ id: '<uno@example.com>', text: 'Uno' }), ['\\Seen', '\\Draft'], new Date(now));
    assert.deepEqual(await adopt(client, 'Drafts', '<uno@example.com>', now - 1_000), { folder: 'Drafts', uidValidity: 1, uid: 1 }, 'one copy from the attempt on');
    assert.equal(await adopt(client, 'Drafts', '<uno@example.com>', now + 60 * 60_000), null, 'a copy older than the attempt is not it');
    imap.add('Drafts', outside({ id: '<uno@example.com>', text: 'Otra con el mismo' }), ['\\Seen', '\\Draft'], new Date(now));
    assert.equal(await adopt(client, 'Drafts', '<uno@example.com>', now - 1_000), null, 'two copies: nothing is guessed');
    assert.equal(await adopt(client, 'Drafts', '<nadie@example.com>', now - 1_000), null);

    imap.add('Drafts', outside({ id: '<marcado@example.com>', text: 'Marcado fuera' }), ['\\Deleted']);
    const trash = async (): Promise<string | null> => null;
    const writes = (from: number) => imap.lines.slice(from).filter((l) => /\b(STORE|EXPUNGE|MOVE|COPY|SELECT)\b/i.test(l));
    let before = imap.lines.length;
    // A mail of another folder with the very same UID, epoch and Message-ID: that folder is not even opened.
    assert.equal(await removeOwnDraft(client, { folder: 'Archivo', uidValidity: 1, uid: 1 }, '<uno@example.com>', trash), 'elsewhere', 'another folder');
    assert.ok(!imap.lines.slice(before).some((l) => /\b(EXAMINE|SELECT)\b/i.test(l)), 'the other folder is not opened');
    await assert.rejects(removeOwnDraft(client, { folder: 'Drafts', uidValidity: 1, uid: 0 }, '<uno@example.com>', trash), ImapError, 'a UID that is not one');
    assert.equal(await removeOwnDraft(client, { folder: 'Drafts', uidValidity: 9, uid: 1 }, '<uno@example.com>', trash), 'stale', 'another epoch');
    assert.equal(await removeOwnDraft(client, { folder: 'Drafts', uidValidity: 1, uid: 7 }, '<uno@example.com>', trash), 'gone', 'a UID no longer there');
    assert.equal(await removeOwnDraft(client, { folder: 'Drafts', uidValidity: 1, uid: 1 }, '<otro@example.com>', trash), 'other', 'another Message-ID: a draft that is not Battuta’s');
    assert.deepEqual(writes(before), [], 'none of them sent a command that writes, nor opened a folder read-write');
    assert.equal(imap.mailboxes.get('Drafts')!.messages.length, 3, 'nothing touched');
    assert.equal(imap.mailboxes.get('Archivo')!.messages.length, 1);
    before = imap.lines.length;
    assert.equal(await removeOwnDraft(client, { folder: 'Drafts', uidValidity: 1, uid: 1 }, '<uno@example.com>', trash), 'removed');
    assert.deepEqual(imap.mailboxes.get('Drafts')!.messages.map((m) => m.uid), [2, 3], 'the other copy with the same Message-ID, and the one marked \\Deleted elsewhere, stay');
    assert.deepEqual(writes(before), ['SELECT "Drafts"', 'UID STORE 1 +FLAGS (\\Deleted)', 'UID EXPUNGE 1'], 'exactly that UID, never a bare EXPUNGE');
    assert.equal(imap.mailboxes.get('Archivo')!.messages.length, 1, 'the mail of the other folder stays');
  } finally {
    await client.logout().catch(() => {});
    await imap.close();
  }
});
