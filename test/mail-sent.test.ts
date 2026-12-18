import assert from 'node:assert/strict';
import test from 'node:test';
import { join } from 'node:path';
import { Access } from '../src/core/access.ts';
import { guardDataStore } from '../src/core/data-store.ts';
import { SqliteDataStore } from '../src/system/data-store-sqlite.ts';
import { MailAccounts, smtpKeepsSent } from '../src/core/mail/accounts.ts';
import { MailSentStore, MAIL_SENT_SPEC, sentSnippet, type MailSentMessage } from '../src/core/mail/sent.ts';
import { MailStore, type MailStoredMessage } from '../src/core/mail/store.ts';
import { MailService } from '../src/core/mail/service.ts';
import { MailDrafts, MAIL_HAND_REPLIES_SPACE } from '../src/core/mail/drafts.ts';
import { MailAccess } from '../src/core/mail/access.ts';
import { MailSync } from '../src/core/mail/sync.ts';
import type { Secrets } from '../src/system/secrets.ts';
import type { MailReason } from '../src/shared/mail-labels.ts';
import { startImapServer } from './support/imap-server.ts';
import { startSmtpServer } from './support/smtp-server.ts';
import { tempDir } from './helpers.ts';
import { until } from './until.ts';

class MemorySecrets implements Secrets {
  readonly kind = 'env' as const;
  readonly values = new Map<string, string>();
  async get(name: string): Promise<string | null> { return this.values.get(name) ?? null; }
  async set(name: string, value: string): Promise<void> { this.values.set(name, value); }
  async delete(name: string): Promise<void> { this.values.delete(name); }
  async check(): Promise<{ ok: true }> { return { ok: true }; }
}

const sent = (over: Partial<MailSentMessage> = {}): MailSentMessage => ({
  account: 'a1', folder: 'local', uid: 0, uidValidity: 0,
  messageId: '<sent@example.com>', inReplyTo: '<root@example.com>', references: '<root@example.com>',
  date: 1_000, receivedAt: 1_000, from: { name: null, address: 'ana@example.com' },
  to: [{ name: null, address: 'bea@example.com' }], cc: [], subject: 'Re: Hola', snippet: 'Hola, Bea.',
  text: 'Hola, Bea.', size: 9, origin: 'local', ...over,
});

const raw = (id: string, inReplyTo: string) => [
  'From: Ana <ana@example.com>',
  'To: Bea <bea@example.com>',
  `Subject: Re: Hola`,
  `Date: Mon, 30 Nov 2026 10:00:00 +0000`,
  `Message-ID: <${id}@example.com>`,
  `In-Reply-To: <${inReplyTo}@example.com>`,
  `References: <${inReplyTo}@example.com>`,
  'Content-Type: text/plain; charset=utf-8',
  '',
  'Hola, Bea.',
  '',
].join('\r\n');

const incoming = (o: { from: string; subject: string; id: string; inReplyTo?: string; verified?: boolean }): string => [
  `From: ${o.from}`, 'To: Ana <ana@example.com>', `Subject: ${o.subject}`,
  'Date: Mon, 30 Nov 2026 09:00:00 +0000', `Message-ID: <${o.id}@example.com>`,
  ...(o.verified === false ? [] : [`Authentication-Results: mx.example; dmarc=pass header.from=${o.from.split('@')[1] ?? 'example.com'}`]),
  ...(o.inReplyTo ? [`In-Reply-To: <${o.inReplyTo}@example.com>`, `References: <${o.inReplyTo}@example.com>`] : []),
  'Content-Type: text/plain; charset=utf-8', '', 'Un texto.', '',
].join('\r\n');

test('sent rows are not rebuild, a Message-ID is kept once, and the thread replies are found', async () => {
  const { dir, cleanup } = await tempDir();
  const rawStore = new SqliteDataStore({ file: join(dir, 'store.sqlite'), idleMs: 5_000 });
  const data = guardDataStore(rawStore, { id: 'p1', name: 'Ana' });
  const store = new MailSentStore({ store: data, person: { id: 'p1', name: 'Ana' } });
  await store.open();
  try {
    assert.equal(MAIL_SENT_SPEC.rebuild, undefined, 'a copy of a send is not downloaded again');
    assert.equal(await store.save([sent()]), 1);
    assert.equal(await store.save([sent({ folder: 'Sent', uid: 8, origin: 'account' })]), 0, 'the same Message-ID is one row');
    const one = await store.thread('a1', '<root@example.com>');
    assert.equal(one.length, 1);
    assert.equal(one[0]!.data.text, 'Hola, Bea.');
    assert.equal(one[0]!.data.origin, 'local', 'the local copy wins over the account read');
    assert.equal((await store.repliedAt('a1', '<root@example.com>'))?.id, one[0]!.id);
    assert.equal(await store.repliedAt('a1', '<other@example.com>'), null, 'a reply in another thread is not this one');
    // A copy keeps the sent rows: the space is not `rebuild`, so a restore does not download them again.
    const copy = join(dir, 'copy.sqlite');
    assert.equal(await rawStore.snapshot(copy), true);
    const restoredRaw = new SqliteDataStore({ file: copy, idleMs: 5_000 });
    try {
      const restoredData = guardDataStore(restoredRaw, { id: 'p1', name: 'Ana' });
      const restored = new MailSentStore({ store: restoredData, person: { id: 'p1', name: 'Ana' } });
      await restored.open();
      const rows = await restored.list('a1');
      assert.equal(rows.length, 1, 'the sent row is in the copy');
      assert.equal(rows[0]!.data.text, 'Hola, Bea.');
    } finally { await restoredRaw.close().catch(() => {}); }
    assert.equal(await store.trim('a1', 0), 1);
    assert.equal((await store.list('a1')).length, 0);
    assert.equal(sentSnippet('  Hello\n\n  Bea  '), 'Hello Bea');
  } finally {
    await rawStore.close().catch(() => {});
    await cleanup();
  }
});

test('the SMTP hosts that already keep their copy in Sent say so, and only those', () => {
  assert.equal(smtpKeepsSent('smtp.gmail.com'), true);
  assert.equal(smtpKeepsSent('SMTP.OFFICE365.COM'), true, 'the host, whatever its case');
  assert.equal(smtpKeepsSent('smtp-mail.outlook.com'), true, 'Outlook.com, likely and not officially documented');
  assert.equal(smtpKeepsSent('smtp.fastmail.com'), false, 'a host that does not say it gets Battuta\'s APPEND');
  assert.equal(smtpKeepsSent('127.0.0.1'), false, 'a provider name does not decide: the host does');
});

test('Sent is read like the inbox: one window, byte cap, state, no and abort', async () => {
  const { dir, cleanup } = await tempDir();
  const secrets = new MemorySecrets();
  const imap = await startImapServer({ user: 'ana', password: 'secreto', mailboxes: ['INBOX', 'Sent'], specialUse: { Sent: ['\\Sent'] } });
  const rawStore = new SqliteDataStore({ file: join(dir, 'store.sqlite'), idleMs: 5_000 });
  const data = guardDataStore(rawStore, { id: 'p1', name: 'Ana' });
  const accounts = new MailAccounts({ home: dir, secrets, principalId: 'p1' });
  await accounts.load();
  await accounts.setLimits({ perFolder: 20 });
  const account = await accounts.add({
    name: 'Trabajo', address: 'ana@example.com', user: 'ana', provider: 'custom',
    imap: { host: '127.0.0.1', port: imap.port, tls: 'plain' }, }, 'secreto');
  const store = new MailStore({ store: data, person: { id: 'p1', name: 'Ana' } });
  await store.open();
  const sentStore = new MailSentStore({ store: data, person: { id: 'p1', name: 'Ana' } });
  await sentStore.open();
  imap.add('Sent', raw('one', 'root'));
  imap.add('Sent', [
    'From: Ana <ana@example.com>', 'To: Bea <bea@example.com>', 'Subject: Grande',
    'Date: Mon, 30 Nov 2026 10:01:00 +0000', 'Message-ID: <big@example.com>',
    'Content-Type: text/plain; charset=utf-8', '', 'x'.repeat(2_000), '',
  ].join('\r\n'));
  const sync = new MailSync({ accounts, store, sent: sentStore, maxMessageBytes: 600, commandTimeoutMs: 5_000 });
  try {
    await sync.pass(account.id);
    assert.deepEqual((await sentStore.list(account.id)).map((r) => r.data.messageId), ['<one@example.com>'], 'the message over the byte cap is skipped');

    const at = imap.commands.length;
    await sync.pass(account.id);
    assert.equal(imap.commands.slice(at).filter((c) => c === 'UID FETCH').length, 0, 'a second read downloads nothing again');

    imap.add('Sent', raw('two', 'root'));
    await sync.pass(account.id);
    assert.equal((await sentStore.list(account.id)).length, 2, 'only the new one is added');

    assert.equal(imap.commands.includes('SELECT'), false, 'the Sent folder is examined, never selected for writing');
    assert.equal(imap.commands.includes('STORE'), false, 'no flag is written');
    for (const box of imap.mailboxes.values()) {
      for (const message of box.messages) assert.equal(message.flags.includes('\\Seen'), false, 'nothing is marked read');
    }

    const access = new Access(join(dir, 'access.json'), 'p1');
    await access.load();
    await access.grant({ subject: { kind: 'mailbox', id: account.id }, actions: ['see'], decision: 'no' });
    const logins = imap.loginCount();
    const denied = new MailSync({ accounts, store, sent: sentStore, access: new MailAccess(access, 'p1'), personId: 'p1' });
    const pass = await denied.pass(account.id);
    assert.equal(pass.denied, true);
    assert.equal(imap.loginCount(), logins, 'a no opens nothing, not even for Sent');
    assert.equal((await sentStore.list(account.id)).length, 2);

    imap.add('Sent', raw('three', 'root'));
    await sync.pass(account.id, AbortSignal.abort());
    assert.equal((await sentStore.list(account.id)).length, 2, 'an aborted pass reads no Sent message');
  } finally {
    await rawStore.close().catch(() => {});
    await imap.close().catch(() => {});
    await cleanup();
  }
});

test('a message from the account itself, even received, is never the newest of its thread', async () => {
  const { dir, cleanup } = await tempDir();
  const rawStore = new SqliteDataStore({ file: join(dir, 'store.sqlite'), idleMs: 5_000 });
  const data = guardDataStore(rawStore, { id: 'p1', name: 'Ana' });
  const stored = (from: string, receivedAt: number): MailStoredMessage => ({
    account: 'a1', folder: 'INBOX', uid: receivedAt, uidValidity: 1, messageId: `<m${receivedAt}@example.com>`,
    inReplyTo: receivedAt === 1 ? null : '<root@example.com>', references: receivedAt === 1 ? null : '<root@example.com>',
    date: receivedAt, receivedAt, from: { name: null, address: from },
    to: [{ name: null, address: 'ana@example.com' }], cc: [], subject: 'Hola', snippet: 'Hola', text: 'Hola.',
    html: null, attachments: [], hasAttachments: false, size: 10, category: 'normal', classify: 'done', notified: true, origin: 'sync',
  });
  try {
    const base = stored('bea@example.com', 1);
    base.messageId = '<root@example.com>';
    const rows = [base, stored('ana@example.com', 2), stored('ana@alias.example', 3)];
    const own = new MailStore({
      store: data, person: { id: 'p1', name: 'Ana' },
      ownAddresses: (id) => id === 'a1' ? ['ana@example.com', 'ana@alias.example'] : [],
    });
    await own.open();
    await own.writeBatch('a1', 'INBOX', rows, { uidValidity: 1, lastUid: 3, lastSyncAt: 3 });
    assert.equal((await own.newestInThread('a1', '<root@example.com>'))!.id, own.idOf(base), 'own messages are skipped, also through an alias');

    const plain = new MailStore({ store: data, person: { id: 'p1', name: 'Ana' } });
    await plain.open();
    assert.equal((await plain.newestInThread('a1', '<root@example.com>'))!.id, plain.idOf(rows[2]!), 'without the account unit, the newer own row would win');
  } finally {
    await rawStore.close().catch(() => {});
    await cleanup();
  }
});
test('a refused send keeps no copy, and a custom SMTP appends one', async () => {
  const rejectedDir = await tempDir();
  const secrets = new MemorySecrets();
  const refusing = await startSmtpServer({ user: 'ana', password: 'secreto', failAt: 'mail' });
  const imap = await startImapServer({ user: 'ana', password: 'secreto', mailboxes: ['INBOX', 'Sent'], specialUse: { Sent: ['\\Sent'] } });
  const rejectedRaw = new SqliteDataStore({ file: join(rejectedDir.dir, 'store.sqlite'), idleMs: 5_000 });
  const rejectedData = guardDataStore(rejectedRaw, { id: 'p1', name: 'Ana' });
  const rejectedAccounts = new MailAccounts({ home: rejectedDir.dir, secrets, principalId: 'p1' });
  await rejectedAccounts.load();
  const rejected = await rejectedAccounts.add({
    name: 'Trabajo', address: 'ana@example.com', user: 'ana', provider: 'custom',
    imap: { host: '127.0.0.1', port: imap.port, tls: 'plain' },
    smtp: { host: '127.0.0.1', port: refusing.port, tls: 'plain' },
    }, 'secreto');
  const rejectedSent = new MailSentStore({ store: rejectedData, person: { id: 'p1', name: 'Ana' } });
  const rejectedService = new MailService({
    home: rejectedDir.dir, secrets, principalId: 'p1', principalName: 'Ana', store: rejectedData,
    access: new Access(join(rejectedDir.dir, 'access.json'), 'p1'), moduleOn: () => true,
  });
  try {
    await rejectedService.start();
    await rejectedSent.open();
    await assert.rejects(rejectedService.send(rejected.id, { to: ['bea@example.com'], subject: 'Hola', text: 'Hola.' }, { kind: 'person', id: 'p1' }));
    assert.equal(refusing.messages.length, 0, 'the server refused it');
    assert.equal((await rejectedSent.list(rejected.id)).length, 0, 'a refused send leaves no copy');
  } finally {
    await rejectedService.stop().catch(() => {});
    await refusing.close().catch(() => {});
    await imap.close().catch(() => {});
    await rejectedRaw.close().catch(() => {});
    await rejectedDir.cleanup();
  }

  const sentDir = await tempDir();
  const working = await startSmtpServer({ user: 'ana', password: 'secreto' });
  const writable = await startImapServer({ user: 'ana', password: 'secreto', readOnly: false, mailboxes: ['INBOX', 'Sent'], specialUse: { Sent: ['\\Sent'] } });
  const sentRaw = new SqliteDataStore({ file: join(sentDir.dir, 'store.sqlite'), idleMs: 5_000 });
  const sentData = guardDataStore(sentRaw, { id: 'p1', name: 'Ana' });
  const sentAccounts = new MailAccounts({ home: sentDir.dir, secrets, principalId: 'p1' });
  await sentAccounts.load();
  const account = await sentAccounts.add({
    name: 'Trabajo', address: 'ana@example.com', user: 'ana', provider: 'custom',
    imap: { host: '127.0.0.1', port: writable.port, tls: 'plain' },
    smtp: { host: '127.0.0.1', port: working.port, tls: 'plain' },
    }, 'secreto');
  const service = new MailService({
    home: sentDir.dir, secrets, principalId: 'p1', principalName: 'Ana', store: sentData,
    access: new Access(join(sentDir.dir, 'access.json'), 'p1'), moduleOn: () => true,
  });
  try {
    await service.start();
    await service.send(account.id, { to: ['bea@example.com'], subject: 'Hola', text: 'Hola.' }, { kind: 'person', id: 'p1' });
    await until(() => writable.commands.includes('APPEND'), 'the copy is appended to Sent', 10_000);
    assert.equal(working.messages.length, 1);
    assert.equal(writable.commands.filter((c) => c === 'APPEND').length, 1, 'a custom SMTP gets one copy');
  } finally {
    await service.stop().catch(() => {});
    await working.close().catch(() => {});
    await writable.close().catch(() => {});
    await sentRaw.close().catch(() => {});
    await sentDir.cleanup();
  }
});

test('removing an account during a check leaves no sent rows', async () => {
  const { dir, cleanup } = await tempDir();
  const secrets = new MemorySecrets();
  const smtp = await startSmtpServer({ user: 'ana', password: 'secreto' });
  const imap = await startImapServer({ user: 'ana', password: 'secreto', mailboxes: ['INBOX', 'Sent'], specialUse: { Sent: ['\\Sent'] } });
  const rawStore = new SqliteDataStore({ file: join(dir, 'store.sqlite'), idleMs: 5_000 });
  const data = guardDataStore(rawStore, { id: 'p1', name: 'Ana' });
  const accounts = new MailAccounts({ home: dir, secrets, principalId: 'p1' });
  await accounts.load();
  await accounts.setLimits({ perFolder: 20 });
  const account = await accounts.add({
    name: 'Trabajo', address: 'ana@example.com', user: 'ana', provider: 'custom',
    imap: { host: '127.0.0.1', port: imap.port, tls: 'plain' },
    smtp: { host: '127.0.0.1', port: smtp.port, tls: 'plain' },
    }, 'secreto');
  imap.add('Sent', raw('one', 'root'));
  const store = new MailStore({ store: data, person: { id: 'p1', name: 'Ana' } });
  await store.open();
  const sentStore = new MailSentStore({ store: data, person: { id: 'p1', name: 'Ana' } });
  await sentStore.open();
  const service = new MailService({
    home: dir, secrets, principalId: 'p1', principalName: 'Ana', store: data,
    access: new Access(join(dir, 'access.json'), 'p1'), moduleOn: () => true,
  });
  try {
    await service.start();
    const check = service.checkNowAccount(account.id);
    const remove = service.removeAccount(account.id);
    const [view] = await Promise.all([check, remove]);
    assert.equal(view.state === 'ok' || view.error === 'cancelled', true, 'the check ends, it does not outlive the account');
    assert.equal((await sentStore.list(account.id)).length, 0, 'removing the account deletes its sent copies');
    assert.equal(await store.count(account.id), 0);
  } finally {
    await service.stop().catch(() => {});
    await smtp.close().catch(() => {});
    await imap.close().catch(() => {});
    await rawStore.close().catch(() => {});
    await cleanup();
  }
});
test('the sync applies the free rules: a known sender, a known thread, and the switch', async () => {
  const { dir, cleanup } = await tempDir();
  const secrets = new MemorySecrets();
  const imap = await startImapServer({ user: 'ana', password: 'secreto', mailboxes: ['INBOX'] });
  const rawStore = new SqliteDataStore({ file: join(dir, 'store.sqlite'), idleMs: 5_000 });
  const data = guardDataStore(rawStore, { id: 'p1', name: 'Ana' });
  const accounts = new MailAccounts({ home: dir, secrets, principalId: 'p1' });
  await accounts.load();
  await accounts.setLimits({ perFolder: 20 });
  const account = await accounts.add({
    name: 'Trabajo', address: 'ana@example.com', user: 'ana', provider: 'custom',
    imap: { host: '127.0.0.1', port: imap.port, tls: 'plain' }, authservId: 'mx.example',
  }, 'secreto');
  const store = new MailStore({ store: data, person: { id: 'p1', name: 'Ana' } });
  await store.open();
  const known = {
    written: new Set(['bea@example.com']),
    threads: new Map([['<root@example.com>', { replied: new Set(['carla@example.com']) }]]),
  };
  const sync = new MailSync({ accounts, store, commandTimeoutMs: 5_000, known: async () => known });
  try {
    imap.add('INBOX', incoming({ from: 'bea@example.com', subject: 'De Bea', id: 'bea' }));
    imap.add('INBOX', incoming({ from: 'carla@example.com', subject: 'Del hilo', id: 'carla', inReplyTo: 'root' }));
    imap.add('INBOX', incoming({ from: 'ana@example.com', subject: 'Mío sin comprobar', id: 'own', verified: false }));
    await sync.pass(account.id);
    const marks = await store.marks(account.id);
    const mark = (subject: string) => marks.find((m) => m.data.subject === subject)!;
    assert.equal(mark('De Bea').data.category, 'important', 'someone I wrote to is important');
    assert.equal(mark('De Bea').data.reason, 'written');
    assert.equal(mark('Del hilo').data.category, 'important', 'a thread I answered is important');
    assert.equal(mark('Del hilo').data.reason, 'thread-replied');
    assert.equal(mark('Mío sin comprobar').data.category, 'auth', 'an unverified own sender is not rescued');

    await accounts.setRules({ written: false });
    imap.add('INBOX', incoming({ from: 'bea@example.com', subject: 'Con el interruptor apagado', id: 'bea2' }));
    await sync.pass(account.id);
    const after = await store.marks(account.id);
    const one = after.find((m) => m.data.subject === 'Con el interruptor apagado')!;
    assert.equal(one.data.category, 'normal', 'the switch turns the free rules off');
    assert.equal(one.data.reason ?? null, null);
  } finally {
    await rawStore.close().catch(() => {});
    await imap.close().catch(() => {});
    await cleanup();
  }
});

test('the service reads the free-rule facts: written, replied and important threads, without own addresses', async () => {
  const { dir, cleanup } = await tempDir();
  const secrets = new MemorySecrets();
  const imap = await startImapServer({ user: 'ana', password: 'secreto', mailboxes: ['INBOX'] });
  const rawStore = new SqliteDataStore({ file: join(dir, 'store.sqlite'), idleMs: 5_000 });
  const data = guardDataStore(rawStore, { id: 'p1', name: 'Ana' });
  const accounts = new MailAccounts({ home: dir, secrets, principalId: 'p1' });
  await accounts.load();
  await accounts.setLimits({ perFolder: 20 });
  await accounts.setRules({ auth: false, self: false });
  const account = await accounts.add({
    name: 'Trabajo', address: 'ana@example.com', user: 'ana', provider: 'custom',
    imap: { host: '127.0.0.1', port: imap.port, tls: 'plain' }, authservId: 'mx.example',
  }, 'secreto');
  const store = new MailStore({ store: data, person: { id: 'p1', name: 'Ana' } });
  await store.open();
  const sentStore = new MailSentStore({ store: data, person: { id: 'p1', name: 'Ana' } });
  await sentStore.open();
  const message = (o: { uid: number; from: string; subject: string; id: string; references?: string; category?: string; reason?: MailReason; important?: boolean }): MailStoredMessage => ({
    account: account.id, folder: 'INBOX', uid: o.uid, uidValidity: 1, messageId: `<${o.id}@example.com>`,
    inReplyTo: o.references ?? null, references: o.references ?? null, date: 1_000 + o.uid, receivedAt: 1_000 + o.uid,
    from: { name: null, address: o.from }, to: [{ name: null, address: 'ana@example.com' }], cc: [],
    subject: o.subject, snippet: 'Un texto.', text: 'Un texto.', html: null, attachments: [], hasAttachments: false, size: 10,
    category: o.category ?? 'normal', important: o.important ?? false, reason: o.reason ?? null,
    classify: 'done', notified: true, origin: 'sync',
  });
  const root = message({ uid: 1, from: 'bea@example.com', subject: 'Presupuesto', id: 'root' });
  const carla = message({ uid: 2, from: 'carla@example.com', subject: 'Re: Presupuesto', id: 'carla', references: '<root@example.com>', category: 'important', important: true });
  const inherited = message({ uid: 3, from: 'mallory@other.example', subject: 'Otro hilo', id: 'fake', references: '<fake@example.com>', category: 'important', important: true, reason: 'thread-replied' });
  await store.writeBatch(account.id, 'INBOX', [root, carla, inherited], { uidValidity: 1, lastUid: 3, baselineAt: 1, lastSyncAt: 1 });
  // The person replied to bea in the root thread and wrote to herself too; the own address must not
  // enter «escritos».
  await sentStore.save([{
    account: account.id, folder: 'local', uid: 0, uidValidity: 0, messageId: '<reply@example.com>',
    inReplyTo: '<root@example.com>', references: '<root@example.com>', date: 2_000, receivedAt: 2_000,
    from: { name: null, address: 'ana@example.com' },
    to: [{ name: null, address: 'bea@example.com' }, { name: null, address: 'ana@example.com' }],
    cc: [], subject: 'Re: Presupuesto', snippet: 'Te lo mando.', text: 'Te lo mando.', size: 12, origin: 'local',
  }]);
  assert.deepEqual(await store.importantThreads(account.id), ['<root@example.com>'], 'an inherited important mark does not feed the next pass');
  assert.deepEqual(await sentStore.repliedThreads(account.id), ['<root@example.com>'], 'the replied thread is the sent one');
  // The three seeded rows are also the first three UIDs of the server, so the sync's saved lastUid
  // skips them and the new messages come after.
  imap.add('INBOX', incoming({ from: 'bea@example.com', subject: 'Presupuesto', id: 'root' }));
  imap.add('INBOX', incoming({ from: 'carla@example.com', subject: 'Re: Presupuesto', id: 'carla', inReplyTo: 'root' }));
  imap.add('INBOX', incoming({ from: 'mallory@other.example', subject: 'Otro hilo', id: 'fake', inReplyTo: 'fake' }));
  const service = new MailService({
    home: dir, secrets, principalId: 'p1', principalName: 'Ana', store: data,
    access: new Access(join(dir, 'access.json'), 'p1'), moduleOn: () => true,
  });
  try {
    await service.start();
    imap.add('INBOX', incoming({ from: 'bea@example.com', subject: 'De Bea', id: 'bea', inReplyTo: 'root' }));
    imap.add('INBOX', incoming({ from: 'carla@example.com', subject: 'De Carla', id: 'carla2', inReplyTo: 'root' }));
    imap.add('INBOX', incoming({ from: 'mallory@other.example', subject: 'De Mallory', id: 'mallory', inReplyTo: 'root' }));
    imap.add('INBOX', incoming({ from: 'bea@example.com', subject: 'Fuera de la oficina', id: 'auto', inReplyTo: 'root' }).replace('Subject:', 'Auto-Submitted: auto-replied\r\nSubject:'));
    imap.add('INBOX', incoming({ from: 'bea@example.com', subject: 'Sin pasar', id: 'plain', inReplyTo: 'root', verified: false }));
    imap.add('INBOX', incoming({ from: 'ana@example.com', subject: 'A mí misma', id: 'me', verified: false }));
    assert.equal((await service.checkNowAccount(account.id)).state, 'ok');
    const marks = await store.marks(account.id);
    const mark = (subject: string) => marks.find((m) => m.data.subject === subject)!;
    assert.ok(mark('De Bea'), JSON.stringify(marks.map((m) => m.data.subject)));
    assert.equal(mark('De Bea').data.category, 'important');
    assert.equal(mark('De Bea').data.reason, 'thread-replied');
    assert.equal(mark('De Carla').data.category, 'important');
    assert.equal(mark('De Carla').data.reason, 'thread-important');
    assert.equal(mark('De Mallory').data.category, 'normal', 'a third party who cites the thread does not inherit');
    assert.equal(mark('Fuera de la oficina').data.category, 'reply', 'an automatic reply stays normal');
    assert.equal(mark('Sin pasar').data.category, 'normal', 'no aligned pass, no free promotion');
    assert.equal(mark('A mí misma').data.category, 'normal', 'the person’s own address is not «escrito»');
    assert.equal((await service.writtenAddresses(account.id)).includes('ana@example.com'), false, 'the own address is not in «escritos»');
    assert.equal(await service.hasWritten(account.id, 'ana@example.com'), false);
    const plain = (await store.list(account.id, { limit: 20 })).find((row) => row.data.subject === 'Sin pasar')!;
    assert.match(String(plain.data.rules ?? ''), /known:unverified/, 'the log says why it did not promote');
    assert.equal((await service.mailInbox('all')).threads.some((row) => row.repliedAt !== undefined), true, 'the row says replied');

    // A reply by hand left by an older page, with no local copy, still marks the row and the
    // reader: those rows are read, though nothing writes them any more.
    const drafts = new MailDrafts({ store: data, person: { id: 'p1', name: 'Ana' } });
    await drafts.open();
    await data.insert({ person: { id: 'p1', name: 'Ana' }, actor: { kind: 'app', id: 'mail' } }, MAIL_HAND_REPLIES_SPACE, [{
      id: 'hand-old-1', scope: { kind: 'all' },
      data: {
        key: 'k-n5', account: account.id, message: store.idOf(carla), to: 'bea@example.com', toName: 'Bea',
        state: 'sent', madeAt: Date.now(), sentAt: Date.now(), sentMessageId: '<hand@example.com>', recipients: 1, hash: 'h',
      },
    }]);
    const opened = (await service.mailThread(store.idOf(carla)))!;
    assert.ok(opened.repliedAt, 'the reader sees the reply by hand left before');
    // The inbox lists every thread of the account by its last message, and two threads can share
    // the same millisecond: the row that shows the reply is looked for in the whole list.
    const answered = (await service.mailInbox('all')).threads.filter((one) => one.repliedAt !== undefined);
    assert.equal(answered.length, 1, 'the hand reply marks its row, with no sent copy');
    assert.equal(answered[0]!.repliedAt, opened.repliedAt, 'the row and the reader agree');
    assert.ok(opened.messages.some((m) => m.id === answered[0]!.id), 'the row with the reply is the thread that was opened');
    assert.equal(opened.replyId, undefined, 'the newer hand reply has no sent copy to open');
  } finally {
    await service.stop();
    await rawStore.close().catch(() => {});
    await imap.close().catch(() => {});
    await cleanup();
  }
});

test('the Sent filter lists sent threads, opens a sent-only one, and a reply marks the inbox row', async () => {
  const { dir, cleanup } = await tempDir();
  const secrets = new MemorySecrets();
  const smtp = await startSmtpServer({ user: 'ana', password: 'secreto' });
  const imap = await startImapServer({ user: 'ana', password: 'secreto', mailboxes: ['INBOX', 'Sent'], specialUse: { Sent: ['\\Sent'] } });
  const rawStore = new SqliteDataStore({ file: join(dir, 'store.sqlite'), idleMs: 5_000 });
  const data = guardDataStore(rawStore, { id: 'p1', name: 'Ana' });
  const accounts = new MailAccounts({ home: dir, secrets, principalId: 'p1' });
  await accounts.load();
  await accounts.setLimits({ perFolder: 20 });
  const account = await accounts.add({
    name: 'Trabajo', address: 'ana@example.com', user: 'ana', provider: 'custom',
    imap: { host: '127.0.0.1', port: imap.port, tls: 'plain' },
    smtp: { host: '127.0.0.1', port: smtp.port, tls: 'plain' },
    }, 'secreto');
  const message: MailStoredMessage = {
    account: account.id, folder: 'INBOX', uid: 1, uidValidity: 1, messageId: '<root@example.com>',
    inReplyTo: null, references: null, date: 1_000, receivedAt: 1_000,
    from: { name: 'Bea', address: 'bea@example.com' }, to: [{ name: 'Ana', address: 'ana@example.com' }],
    cc: [], subject: 'Hola', snippet: 'Hola', text: 'Hola.', html: null, attachments: [], hasAttachments: false, size: 10,
    category: 'normal', classify: 'done', notified: true, origin: 'sync',
  };
  const store = new MailStore({
    store: data, person: { id: 'p1', name: 'Ana' },
    ownAddresses: (id) => id === account.id ? [account.address, ...account.aliases] : [],
  });
  await store.open();
  await store.writeBatch(account.id, 'INBOX', [message], { uidValidity: 1, lastUid: 1, baselineAt: 1, lastSyncAt: 1 });
  const rootId = store.idOf(message);
  const service = new MailService({
    home: dir, secrets, principalId: 'p1', principalName: 'Ana', store: data,
    access: new Access(join(dir, 'access.json'), 'p1'), moduleOn: () => true,
  });
  try {
    await service.start();
    await service.send(account.id, { to: ['bea@example.com'], subject: 'Nuevo', text: 'Hola.' }, { kind: 'person', id: 'p1' });

    const sentView = await service.mailInbox('sent');
    assert.equal(sentView.filter, 'sent');
    assert.equal(sentView.unread, 0);
    const row = sentView.threads.find((t) => t.subject === 'Nuevo');
    assert.ok(row, 'the sent thread is in the filter');
    assert.equal(row.sent, true);
    assert.deepEqual(row.to?.map((a) => a.address), ['bea@example.com']);
    const opened = (await service.mailThread(row.id))!;
    assert.equal(opened.thread.sent, true, 'a sent-only thread opens from its sent row');
    assert.equal(opened.messages.length, 1);
    assert.equal(opened.messages[0]!.sent, true);

    await service.send(account.id, {
      to: ['bea@example.com'], subject: 'Re: Hola', text: 'Vale.',
      inReplyTo: '<root@example.com>', references: '<root@example.com>',
    }, { kind: 'person', id: 'p1' });
    const all = await service.mailInbox('all');
    const replied = all.threads.find((t) => t.subject === 'Hola');
    assert.ok(replied?.repliedAt, 'the thread I answered says so in its row');
    const thread = (await service.mailThread(rootId))!;
    assert.ok(thread.repliedAt);
    assert.ok(thread.replyId, 'the reader can open the sent reply');
    assert.equal(thread.messages.some((m) => m.sent && m.id === thread.replyId), true);
    assert.equal((await service.mailInbox('sent')).threads.some((t) => t.subject === 'Re: Hola'), true);
  } finally {
    await service.stop();
    await smtp.close().catch(() => {});
    await imap.close().catch(() => {});
    await rawStore.close().catch(() => {});
    await cleanup();
  }
});

test('a send keeps a local copy in its thread; Sent is read; an own row is never the newest', async () => {
  const { dir, cleanup } = await tempDir();
  const secrets = new MemorySecrets();
  const smtp = await startSmtpServer({ user: 'ana', password: 'secreto' });
  const imap = await startImapServer({ user: 'ana', password: 'secreto', mailboxes: ['INBOX', 'Sent'], specialUse: { Sent: ['\\Sent'] } });
  const rawStore = new SqliteDataStore({ file: join(dir, 'store.sqlite'), idleMs: 5_000 });
  const data = guardDataStore(rawStore, { id: 'p1', name: 'Ana' });
  const accounts = new MailAccounts({ home: dir, secrets, principalId: 'p1' });
  await accounts.load();
  await accounts.setLimits({ perFolder: 20 });
  const account = await accounts.add({
    name: 'Trabajo', address: 'ana@example.com', user: 'ana', provider: 'custom',
    imap: { host: '127.0.0.1', port: imap.port, tls: 'plain' },
    smtp: { host: '127.0.0.1', port: smtp.port, tls: 'plain' },
    }, 'secreto');
  const message: MailStoredMessage = {
    account: account.id, folder: 'INBOX', uid: 1, uidValidity: 1, messageId: '<root@example.com>',
    inReplyTo: null, references: null, date: 1_000, receivedAt: 1_000,
    from: { name: 'Bea', address: 'bea@example.com' }, to: [{ name: 'Ana', address: 'ana@example.com' }],
    cc: [], subject: 'Hola', snippet: 'Hola', text: 'Hola.', html: null, attachments: [], hasAttachments: false, size: 10,
    category: 'normal', classify: 'done', notified: true, origin: 'sync',
  };
  const store = new MailStore({
    store: data, person: { id: 'p1', name: 'Ana' },
    ownAddresses: (id) => id === account.id ? [account.address, ...account.aliases] : [],
  });
  await store.open();
  await store.writeBatch(account.id, 'INBOX', [message], { uidValidity: 1, lastUid: 1, baselineAt: 1, lastSyncAt: 1 });
  const rootId = store.idOf(message);
  imap.add('INBOX', ['From: Otra <otra@example.com>', 'To: Ana <ana@example.com>', 'Subject: Antes', 'Message-ID: <antes@example.com>', '', 'Antes.', ''].join('\r\n'));
  imap.add('Sent', raw('from-account', 'root'));
  const service = new MailService({
    home: dir, secrets, principalId: 'p1', principalName: 'Ana', store: data,
    access: new Access(join(dir, 'access.json'), 'p1'), moduleOn: () => true,
  });
  try {
    await service.start();
    assert.equal(service.writtenOn(), true, 'the free rule is on by default');
    await until(async () => ((await service.mailThread(rootId))?.messages.length ?? 0) >= 2, 'the Sent copy read', 10_000);
    assert.deepEqual(await service.writtenAddresses(account.id), ['bea@example.com'], 'the account Sent address is listed');
    assert.equal(await service.hasWritten(account.id, 'BEA@example.com'), true);
    await service.accounts.setWritten(false);
    assert.equal(service.writtenOn(), false);
    await service.accounts.setWritten(true);
    const thread = (await service.mailThread(rootId))!;
    assert.equal(thread.messages.some((m) => m.sent), true, 'the account Sent is in the thread');
    assert.equal(thread.repliedAt !== undefined, true, 'a sent reply marks the thread');

    // B3: a message from the account itself that arrived as received is not the newest of the thread.
    imap.add('INBOX', [
      'From: Ana <ana@example.com>', 'To: Ana <ana@example.com>', 'Subject: Re: Hola',
      'Date: Mon, 30 Nov 2026 10:30:00 +0000', 'Message-ID: <own@example.com>',
      'In-Reply-To: <root@example.com>', 'References: <root@example.com>',
      'Content-Type: text/plain; charset=utf-8', '', 'Me lo mando a mí misma.', '',
    ].join('\r\n'));
    const ownCheck = await service.checkNowAccount(account.id);
    assert.equal(ownCheck.state, 'ok', JSON.stringify(ownCheck));
    assert.ok((await store.count(account.id)) >= 2, 'the own received message synced');
    assert.equal((await store.newestInThread(account.id, '<root@example.com>'))!.id, rootId, 'an own received message is never the newest');

    const before = (await service.mailThread(rootId))!.messages.length;
    await service.send(account.id, { to: ['bea@example.com'], subject: 'Re: Hola', text: 'Hola, Bea.', inReplyTo: '<root@example.com>', references: '<root@example.com>' }, { kind: 'person', id: 'p1' });
    const after = (await service.mailThread(rootId))!;
    assert.equal(after.messages.length, before + 1, 'the local copy is in the thread');
    assert.equal(after.messages.filter((m) => m.sent).length, 2, 'the account read and the local send are two rows');
    assert.equal(after.messages.find((m) => m.sentByName)?.sentByName, 'Ana', 'the send says who sent it');
    assert.equal((await store.newestInThread(account.id, '<root@example.com>'))!.id, rootId, 'a sent copy is never the newest of the thread');
    assert.equal((await service.mailInbox('all')).threads.length, 1, 'a sent copy does not add a received thread');
    assert.equal((await service.mailInbox('important')).threads.length, 0, 'a sent copy is never important');
    assert.equal(smtp.messages.length, 1, 'the send went out');

    // A received own message that is also in Sent appears once: the sent copy wins by Message-ID.
    const stable = after.messages.length;
    imap.add('Sent', raw('own', 'root'));
    await service.checkNowAccount(account.id);
    assert.equal((await service.mailThread(rootId))!.messages.length, stable, 'the same Message-ID is one message in the thread');

    // «Comprobar ahora» runs an immediate pass, without waiting for IDLE or the poll.
    imap.add('INBOX', [
      'From: Bea <bea@example.com>', 'To: Ana <ana@example.com>', 'Subject: Otra cosa',
      'Date: Mon, 30 Nov 2026 11:00:00 +0000', 'Message-ID: <otra@example.com>',
      'Content-Type: text/plain; charset=utf-8', '', 'Otra cosa.', '',
    ].join('\r\n'));
    const checked = await service.checkNowAccount(account.id);
    assert.equal(checked.state, 'ok');
    assert.ok(checked.fetched >= 1, 'the new mail is read now');
    await until(() => imap.idleCount() === 1, 'the watcher of the first check is on IDLE', 10_000);
    const loginsBefore = imap.loginCount();
    const [again, same] = await Promise.all([service.checkNowAccount(account.id), service.checkNowAccount(account.id)]);
    assert.equal(again.state, 'ok');
    assert.equal(same.state, 'ok', 'two clicks share one attempt');
    await until(() => imap.idleCount() === 1, 'the watcher is back on IDLE', 10_000);
    assert.equal(imap.loginCount() - loginsBefore, 2, 'two clicks are one pass and one watcher, not two passes');

    // The window's reply goes through the same send, so it keeps its copy too.
    const withHand = (await service.mailThread(rootId))!.messages.length;
    const replyDraft = await service.saveDraft({ key: 'k-sent-test-copy-0123456789', message: rootId, text: 'Hola otra vez.' });
    await service.sendDraft(replyDraft.id, 'Hola otra vez.', { seen: rootId });
    assert.equal((await service.mailThread(rootId))!.messages.length, withHand + 1, 'a reply from the window keeps its copy');

    await service.accounts.setReply({ saveSent: false });
    await service.send(account.id, { to: ['bea@example.com'], subject: 'Re: Hola', text: 'Otra.', inReplyTo: '<root@example.com>', references: '<root@example.com>' }, { kind: 'person', id: 'p1' });
    assert.equal((await service.mailThread(rootId))!.messages.length, withHand + 1, 'the switch off keeps no copy');
    assert.equal(smtp.messages.length, 3);
    // A reply from the window still marks the thread even with no local copy.
    const offBase = (await service.mailThread(rootId))!.messages.length;
    const noCopy = await service.saveDraft({ key: 'k-sent-test-off-0123456789', message: rootId, text: 'Hola otra vez.' });
    await service.sendDraft(noCopy.id, 'Hola otra vez.', { seen: rootId });
    const off = (await service.mailThread(rootId))!;
    assert.equal(off.messages.length, offBase, 'a reply with the switch off adds no sent row');
    assert.ok(off.repliedAt! > 0, 'the reply still marks the thread as answered');
    assert.equal(smtp.messages.length, 4);
  } finally {
    await service.stop();
    await smtp.close().catch(() => {});
    await imap.close().catch(() => {});
    await rawStore.close().catch(() => {});
    await cleanup();
  }
});
