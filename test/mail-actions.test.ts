import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { Access, type Actor } from '../src/core/access.ts';
import { SqliteDataStore } from '../src/system/data-store-sqlite.ts';
import { guardDataStore } from '../src/core/data-store.ts';
import { MailAccess } from '../src/core/mail/access.ts';
import { MailAccounts } from '../src/core/mail/accounts.ts';
import { MailActionError, MailActions, archiveFolderOf, trashFolderOf } from '../src/core/mail/actions.ts';
import { MailService } from '../src/core/mail/service.ts';
import { MailStore, type MailStoredMessage } from '../src/core/mail/store.ts';
import type { MailAccountDraft } from '../src/core/mail/settings.ts';
import type { Secrets } from '../src/system/secrets.ts';
import { startImapServer, type ImapServer } from './support/imap-server.ts';
import { startSmtpServer } from './support/smtp-server.ts';
import { tempDir } from './helpers.ts';
import { until } from './until.ts';

/**
 * The only path that writes in an account: read and the star, moving to Archive or Trash, and the
 * copy in Sent. Every account is a client of its mailbox (there is no switch any more); the action
 * needs an actor and the mailbox's permission; a UID of another UIDVALIDITY epoch is stale and moves
 * nothing; and nothing ever EXPUNGEs, so the test server refuses it in every mode.
 */
class MemorySecrets implements Secrets {
  readonly kind = 'env' as const;
  readonly values = new Map<string, string>();
  async get(name: string): Promise<string | null> { return this.values.get(name) ?? null; }
  async set(name: string, value: string): Promise<void> { this.values.set(name, value); }
  async delete(name: string): Promise<void> { this.values.delete(name); }
  async check(): Promise<{ ok: true }> { return { ok: true }; }
}

const person: Actor = { kind: 'person', id: 'p1' };
const session: Actor = { kind: 'session', id: 's1', for: 'p1' };

async function withAccount(imap: { port: number }, over: Partial<MailAccountDraft>, fn: (made: { dir: string; accounts: MailAccounts; id: string; access: Access; mail: MailAccess; cleanup: () => Promise<void> }) => Promise<void>) {
  const { dir, cleanup } = await tempDir();
  try {
    const accounts = new MailAccounts({ home: dir, secrets: new MemorySecrets(), principalId: 'p1' });
    await accounts.load();
    const account = await accounts.add({
      name: 'Trabajo', address: 'ana@example.com', user: 'ana@example.com', provider: 'custom',
      imap: { host: '127.0.0.1', port: imap.port, tls: 'plain' }, ...over,
    }, 'secreto');
    const access = new Access(join(dir, 'access.json'), 'p1');
    await access.load();
    await fn({ dir, accounts, id: account.id, access, mail: new MailAccess(access, 'p1'), cleanup });
  } finally { await cleanup(); }
}

const folders = ['INBOX', 'Archive', 'Trash', 'Sent'];
const server = async (o: Parameters<typeof startImapServer>[0] = {}) => await startImapServer({
  user: 'ana@example.com', password: 'secreto', readOnly: false, mailboxes: folders, ...o,
});
const message = (uid: number) => ({ uid, raw: `Subject: ${uid}\r\n\r\ncuerpo\r\n`, flags: [] as string[], internalDate: new Date() });
/** The person's read of one message, decided on a base the server still has (unread). */
const read = (uid: number) => [{ id: `m${uid}`, uid, seen: { local: true, base: false } }];

test('reading marks \\Seen and the sent copy is appended; never EXPUNGE', async () => {
  const imap = await server();
  imap.add('INBOX', message(1).raw);
  imap.add('INBOX', message(2).raw);
  imap.add('INBOX', message(3).raw);
  try {
    await withAccount(imap, {}, async ({ accounts, id, mail }) => {
      const actions = new MailActions({ accounts, access: mail });
      await actions.writeFlags(id, 'INBOX', 1, read(1), person);
      assert.deepEqual(imap.mailboxes.get('INBOX')!.messages.find((m) => m.uid === 1)!.flags, ['\\Seen']);
      const mark = '<battuta-0123456789abcdef0123456789abcdef-0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef@example.com>';
      const raw = `Message-ID: ${mark}\r\nSubject: Enviado\r\n\r\ncuerpo\r\n`;
      assert.deepEqual(await actions.appendSent(id, raw, mark), { folder: 'Sent', copied: true });
      const copy = imap.mailboxes.get('Sent')!.messages[0]!;
      assert.equal(copy.raw, raw);
      assert.deepEqual(copy.flags, ['\\Seen']);
      // The same Message-ID is not copied a second time (a server that already keeps its own Sent).
      assert.deepEqual(await actions.appendSent(id, raw, mark), { folder: 'Sent', copied: false });
      assert.equal(imap.mailboxes.get('Sent')!.messages.length, 1);
      assert.ok(imap.commands.includes('UID STORE') && imap.commands.includes('APPEND'));
      assert.equal(imap.commands.includes('EXPUNGE'), false, 'never an EXPUNGE');
    });
  } finally { await imap.close(); }
});

test('a UID of another UIDVALIDITY epoch is stale: nothing moves', async () => {
  const imap = await server();
  imap.add('INBOX', message(1).raw);
  imap.add('INBOX', message(2).raw);
  try {
    await withAccount(imap, {}, async ({ accounts, id, mail }) => {
      const actions = new MailActions({ accounts, access: mail });
      imap.setUidValidity('INBOX', 2);
      await assert.rejects(actions.writeFlags(id, 'INBOX', 1, read(1), person), (e: unknown) => e instanceof MailActionError && e.code === 'stale');
      assert.deepEqual(imap.mailboxes.get('INBOX')!.messages.find((m) => m.uid === 1)!.flags, []);
      assert.equal(imap.mailboxes.get('INBOX')!.messages.length, 2);
      assert.equal(imap.commands.includes('UID STORE'), false);
      assert.equal(imap.commands.includes('UID MOVE'), false);
    });
  } finally { await imap.close(); }
});

test('a UID that is not in the folder is not found, and nothing is written', async () => {
  const imap = await server();
  imap.add('INBOX', message(1).raw);
  try {
    await withAccount(imap, {}, async ({ accounts, id, mail }) => {
      const actions = new MailActions({ accounts, access: mail });
      assert.deepEqual(await actions.writeFlags(id, 'INBOX', 1, read(99), person), [{ id: 'm99', gone: true, patch: {} }]);
      assert.equal(imap.commands.includes('UID STORE'), false);
      assert.equal(imap.commands.includes('UID MOVE'), false);
    });
  } finally { await imap.close(); }
});

test('the folder comes from SPECIAL-USE, then its name, skipping \\Noselect; a chosen one wins', async () => {
  const imap = await server({
    mailboxes: ['INBOX', 'Salida', 'Basura', 'Guardados', 'Viejo', 'INBOX.Papelera'],
    specialUse: { Salida: ['\\Sent'], Basura: ['\\Trash'], Viejo: ['\\Archive', '\\Noselect'], Guardados: ['\\Archive'] },
  });
  imap.add('INBOX', message(1).raw);
  imap.add('INBOX', message(2).raw);
  imap.add('INBOX', message(3).raw);
  try {
    await withAccount(imap, {}, async ({ accounts, id, mail }) => {
      const actions = new MailActions({ accounts, access: mail });
      assert.deepEqual(await actions.appendSent(id, 'Subject: Hola\r\n\r\nx\r\n', '<battuta-a@example.com>'), { folder: 'Salida', copied: true });
      // \Archive is in two, and the first is \Noselect: the usable one wins; a chosen one wins over both.
      const listed = await actions.withMailbox(id, person, ['change'], (client) => client.list());
      assert.equal(archiveFolderOf(listed), 'Guardados');
      assert.equal(trashFolderOf(listed), 'Basura');
      assert.equal(archiveFolderOf(listed, 'Basura'), 'Basura');
      assert.equal(archiveFolderOf(listed, 'NoExiste'), null);
    });
  } finally { await imap.close(); }
});

test('an action needs its actor and the mailbox permission: a session without a grant is denied', async () => {
  const imap = await server();
  imap.add('INBOX', message(1).raw);
  try {
    await withAccount(imap, {}, async ({ accounts, id, access, mail }) => {
      const actions = new MailActions({ accounts, access: mail });
      await assert.rejects(actions.writeFlags(id, 'INBOX', 1, read(1), session), (e: unknown) => e instanceof MailActionError && e.code === 'denied');
      assert.equal(imap.loginCount(), 0, 'the check is before the connection');
      // A change grant lets the session read/archive; a delete needs its own.
      await access.grant({ actor: session, subject: { kind: 'mailbox', id }, actions: ['change'], decision: 'yes' });
      await actions.writeFlags(id, 'INBOX', 1, read(1), session);
      assert.deepEqual(imap.mailboxes.get('INBOX')!.messages.find((m) => m.uid === 1)!.flags, ['\\Seen']);
      await assert.rejects(actions.withMailbox(id, session, ['delete'], async () => {}), (e: unknown) => e instanceof MailActionError && e.code === 'denied');
      // An actor of another person is no, whatever it was granted.
      // (Its mailbox is not this person's, so there is nothing it could be granted here.)
      await assert.rejects(actions.writeFlags(id, 'INBOX', 1, read(1), { kind: 'session', id: 's2', for: 'p2' }), (e: unknown) => e instanceof MailActionError && e.code === 'denied');
    });
  } finally { await imap.close(); }
});

test('a send copies itself into Sent after the send, and stop waits for the copy', async () => {
  const imap = await server();
  const smtp = await startSmtpServer({ user: 'ana@example.com', password: 'secreto' });
  const { dir, cleanup } = await tempDir();
  try {
    const access = new Access(join(dir, 'access.json'), 'p1');
    await access.load();
    const home = join(dir, 'home');
    await mkdir(home, { recursive: true });
    const service = new MailService({ home, secrets: new MemorySecrets(), principalId: 'p1', moduleOn: () => true, access });
    await service.start();
    const account = await service.accounts.add({
      name: 'Trabajo', address: 'ana@example.com', user: 'ana@example.com', provider: 'custom',
      imap: { host: '127.0.0.1', port: imap.port, tls: 'plain' },
      smtp: { host: '127.0.0.1', port: smtp.port, tls: 'plain' },
    }, 'secreto');
    await service.send(account.id, {
      to: ['bea@example.com'], bcc: ['ojo@example.com'], subject: 'Hola', text: 'Un saludo.\r\n',
    }, person);
    await service.stop();
    assert.equal(smtp.messages.length, 1, 'the send went out');
    assert.equal(imap.mailboxes.get('Sent')!.messages.length, 1, 'the copy is already made when stop returned');
    const copy = imap.mailboxes.get('Sent')!.messages[0]!;
    assert.match(copy.raw, /^Subject: Hola\r\n/m);
    assert.match(copy.raw, /^Bcc: ojo@example\.com\r\n/m, 'the copy says the Bcc');
    assert.ok(!/^Bcc:/mi.test(smtp.messages[0]!.raw), 'the message that went out does not');
  } finally {
    await cleanup();
    await smtp.close();
    await imap.close();
  }
});

test('a copy in Sent that fails is said in the audit, and the send still went out', async () => {
  const imap = await startImapServer({ user: 'ana@example.com', password: 'secreto', readOnly: false, mailboxes: ['INBOX', 'Archive', 'Trash'] });
  const smtp = await startSmtpServer({ user: 'ana@example.com', password: 'secreto' });
  const { dir, cleanup } = await tempDir();
  try {
    const access = new Access(join(dir, 'access.json'), 'p1');
    await access.load();
    const audited: { action: string }[] = [];
    const service = new MailService({ home: dir, secrets: new MemorySecrets(), principalId: 'p1', moduleOn: () => true, access, audit: (e) => { audited.push(e); } });
    await service.start();
    const account = await service.accounts.add({
      name: 'Trabajo', address: 'ana@example.com', user: 'ana@example.com', provider: 'custom',
      imap: { host: '127.0.0.1', port: imap.port, tls: 'plain' },
      smtp: { host: '127.0.0.1', port: smtp.port, tls: 'plain' },
    }, 'secreto');
    await service.send(account.id, { to: ['bea@example.com'], subject: 'Sin copia', text: 'Un saludo.\r\n' }, person);
    await until(() => audited.some((e) => e.action === 'mail.sent-copy.failed'), 'the failed copy line', 5_000);
    assert.equal(smtp.messages.length, 1, 'the message went out');
    assert.equal(audited.filter((e) => e.action === 'mail.send').length, 1);
    assert.equal(imap.mailboxes.get('INBOX')!.messages.length, 0);
  } finally {
    await cleanup();
    await smtp.close();
    await imap.close();
  }
});
