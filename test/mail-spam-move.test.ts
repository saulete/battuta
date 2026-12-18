import assert from 'node:assert/strict';
import test from 'node:test';
import { join } from 'node:path';
import { SqliteDataStore } from '../src/system/data-store-sqlite.ts';
import { guardDataStore } from '../src/core/data-store.ts';
import { MailAccounts } from '../src/core/mail/accounts.ts';
import { Access } from '../src/core/access.ts';
import { MailStore, type MailStoredMessage } from '../src/core/mail/store.ts';
import { MailService } from '../src/core/mail/service.ts';
import type { MailMoveCommitted } from '../src/core/mail/moves.ts';
import type { MailSendAudit } from '../src/core/mail/send.ts';
import { startImapServer } from './support/imap-server.ts';
import { tempDir } from './helpers.ts';
import { until } from './until.ts';
import type { Secrets } from '../src/system/secrets.ts';

/**
 * «Es spam» in the account's mailbox: after the undo window, only the messages of the
 * move that are in INBOX, and back only what Battuta put in the spam folder. A message that arrived
 * during the window, a Sent copy, an archived copy or a foreign message in Junk is never touched.
 * The test IMAP server is writable and answers MOVE, so the folder is the real one.
 */
class MemorySecrets implements Secrets {
  readonly kind = 'env' as const;
  readonly values = new Map<string, string>();
  async get(name: string): Promise<string | null> { return this.values.get(name) ?? null; }
  async set(name: string, value: string): Promise<void> { this.values.set(name, value); }
  async delete(name: string): Promise<void> { this.values.delete(name); }
  async check(): Promise<{ ok: true }> { return { ok: true }; }
}

const raw = (id: string, subject: string, references?: string): string => [
  'From: Bea <bea@example.com>', 'To: Ana <ana@example.com>', `Subject: ${subject}`,
  'Date: Mon, 30 Nov 2026 10:00:00 +0000', `Message-ID: <${id}@example.com>`,
  ...(references ? [`In-Reply-To: <${references}@example.com>`, `References: <${references}@example.com>`] : []),
  'Content-Type: text/plain; charset=utf-8', '', 'Hola.', '',
].join('\r\n');

const message = (account: string, uid: number, id: string, subject: string, references?: string, category = 'normal', meta?: { size: number; receivedAt: number; folder?: string; uidValidity?: number }): MailStoredMessage => ({
  account, folder: meta?.folder ?? 'INBOX', uid, uidValidity: meta?.uidValidity ?? 1, messageId: `<${id}@example.com>`,
  inReplyTo: references ? `<${references}@example.com>` : null,
  references: references ? `<${references}@example.com>` : null,
  date: meta?.receivedAt ?? 1_000 + uid, receivedAt: meta?.receivedAt ?? 1_000 + uid,
  from: { name: 'Bea', address: 'bea@example.com' }, to: [{ name: 'Ana', address: 'ana@example.com' }], cc: [],
  subject, snippet: 'Hola.', text: 'Hola.', html: null, attachments: [], hasAttachments: false, size: meta?.size ?? 10,
  category, classify: 'done', notified: true, origin: 'sync',
});

/** Lets the async work of a commit that has nothing to do pass, without waiting for time. */
const settle = async (n = 20): Promise<void> => { for (let i = 0; i < n; i++) await new Promise((r) => setImmediate(r)); };

/** Adds the raw message to the test server and gives the row the same size and internal date. */
const add = (imap: Awaited<ReturnType<typeof startImapServer>>, mailbox: string, id: string, subject: string, references?: string) => {
  const text = raw(id, subject, references);
  const one = imap.add(mailbox, text);
  return { size: Buffer.byteLength(text), receivedAt: one.internalDate.getTime() };
};

async function setup(o: { noMove?: boolean; mailboxes?: string[]; specialUse?: Record<string, string[]>; denied?: boolean; spamFolder?: string } = {}) {
  const { dir, cleanup } = await tempDir();
  const secrets = new MemorySecrets();
  const imap = await startImapServer({
    user: 'ana', password: 'secreto', readOnly: false,
    mailboxes: o.mailboxes ?? ['INBOX', 'Junk', 'Sent'],
    ...(o.specialUse ? { specialUse: o.specialUse } : o.mailboxes ? {} : { specialUse: { Junk: ['\\Junk'] } }),
    ...(o.noMove ? { noMove: true } : {}),
  });
  const accounts = new MailAccounts({ home: dir, secrets, principalId: 'p1' });
  await accounts.load();
  await accounts.setLimits({ perFolder: 50 });
  const account = await accounts.add({
    name: 'Trabajo', address: 'ana@example.com', user: 'ana', provider: 'custom',
    imap: { host: '127.0.0.1', port: imap.port, tls: 'plain' }, authservId: 'mx.example',
    ...(o.spamFolder ? { spamFolder: o.spamFolder } : {}),
  }, 'secreto');
  const access = o.denied ? new Access(join(dir, 'access.json'), 'p1') : null;
  if (access) {
    await access.load();
    await access.grant({ subject: { kind: 'mailbox', id: account.id }, actions: ['change'], decision: 'no' });
  }
  const rawStore = new SqliteDataStore({ file: join(dir, 'store.sqlite'), idleMs: 5_000 });
  const data = guardDataStore(rawStore, { id: 'p1', name: 'Ana' });
  const store = new MailStore({ store: data, person: { id: 'p1', name: 'Ana' } });
  await store.open();
  const timers: Array<() => void> = [];
  const events: Array<{ type: string; data: unknown }> = [];
  const hooks: MailMoveCommitted[] = [];
  const audits: MailSendAudit[] = [];
  const service = new MailService({
    home: dir, secrets, principalId: 'p1', principalName: 'Ana', store: data,
    moduleOn: () => true, moveWindowMs: 15_000,
    schedule: (fn) => { timers.push(fn); return () => {}; },
    publish: (type, event) => { events.push({ type, data: event }); },
    onMoveCommitted: (move) => { hooks.push(move); },
    audit: (event) => { audits.push(event); },
    ...(access ? { access } : {}),
  });
  return {
    dir, cleanup, imap, secrets, accounts, account, rawStore, data, store, service, timers, events, hooks, audits,
    async close() {
      await service.stop().catch(() => {});
      await rawStore.close().catch(() => {});
      await imap.close().catch(() => {});
      await cleanup();
    },
  };
}

test('Spam moves the received messages after undo and Normal brings them back; Sent and undone mail are not touched', async () => {
  const s = await setup();
  try {
    const one = add(s.imap, 'INBOX', 'one', 'Uno');
    const two = add(s.imap, 'INBOX', 'two', 'Dos', 'one');
    s.imap.add('Sent', raw('sent-copy', 'Copia', 'one'));
    await s.store.writeBatch(s.account.id, 'INBOX', [
      message(s.account.id, 1, 'one', 'Uno', undefined, 'normal', one),
      message(s.account.id, 2, 'two', 'Dos', 'one', 'normal', two),
    ], { uidValidity: 1, lastUid: 2, baselineAt: 1, lastSyncAt: 1 });
    const root = (await s.store.list(s.account.id, { limit: 10 })).find((row) => Number(row.data.uid) === 1)!;
    await s.service.start();

    const moved = await s.service.moveThreads([root.id], 'spam');
    assert.equal(s.imap.mailboxes.get('INBOX')!.messages.length, 2, 'the undo window has not passed');
    assert.equal(s.imap.mailboxes.get('Junk')!.messages.length, 0);
    s.timers.shift()!();
    await until(() => s.imap.mailboxes.get('Junk')!.messages.length === 2, 'both received messages in Junk');
    await until(async () => (await s.store.mark(root.id))?.data.moveFolder === 'Junk', 'the spam folder kept on the mark');
    assert.equal(s.imap.mailboxes.get('INBOX')!.messages.length, 0);
    assert.equal(s.imap.mailboxes.get('Sent')!.messages.length, 1, 'the sent copy was not moved');
    assert.equal((await s.store.mark(root.id))?.data.manualLabel, 'spam', 'the label stays in Battuta');

    await s.service.moveThreads([root.id], 'normal');
    assert.equal(s.imap.mailboxes.get('Junk')!.messages.length, 2, 'still in Junk before the out move commits');
    s.timers.shift()!();
    await until(() => s.imap.mailboxes.get('INBOX')!.messages.length === 2, 'back in the inbox');
    assert.equal(s.imap.mailboxes.get('Junk')!.messages.length, 0);

    // Undo before the window: neither the inbox nor Junk is touched, and the mark goes back.
    const undoneMeta = add(s.imap, 'INBOX', 'undone', 'Sin mover');
    const undone = message(s.account.id, 3, 'undone', 'Sin mover', undefined, 'normal', undoneMeta);
    await s.store.writeBatch(s.account.id, 'INBOX', [undone], { uidValidity: 1, lastUid: 3, baselineAt: 1, lastSyncAt: 1 });
    const undoneId = s.store.idOf(undone);
    const pending = await s.service.moveThreads([undoneId], 'spam');
    assert.equal(await s.service.undoMove(pending.id), true);
    while (s.timers.length) s.timers.shift()!();
    await new Promise((resolve) => setTimeout(resolve, 20));
    assert.equal(s.imap.mailboxes.get('INBOX')!.messages.length, 3, 'undo moved nothing');
    assert.equal(s.imap.mailboxes.get('Junk')!.messages.length, 0);
    assert.equal((await s.store.mark(undoneId))?.data.manualLabel, null, 'the mark is as it was');
    assert.equal(s.events.some((event) => event.type === 'mail-move-failed'), false);
  } finally { await s.close(); }
});

test('a late commit only moves the threads whose label is still the one that committed', async () => {
  const s = await setup();
  try {
    const sharedMeta = add(s.imap, 'INBOX', 'shared', 'Compartido');
    const otherMeta = add(s.imap, 'INBOX', 'other', 'Otro');
    await s.store.writeBatch(s.account.id, 'INBOX', [
      message(s.account.id, 1, 'shared', 'Compartido', undefined, 'normal', sharedMeta),
      message(s.account.id, 2, 'other', 'Otro', undefined, 'normal', otherMeta),
    ], { uidValidity: 1, lastUid: 2, baselineAt: 1, lastSyncAt: 1 });
    const rows = await s.store.list(s.account.id, { limit: 10 });
    const shared = rows.find((row) => Number(row.data.uid) === 1)!;
    const other = rows.find((row) => Number(row.data.uid) === 2)!;
    await s.service.start();

    await s.service.moveThreads([shared.id, other.id], 'spam');
    await s.service.moveThreads([shared.id], 'normal');
    // The newest move closes first; the old one arrives late and still names both threads.
    s.timers.splice(1, 1)[0]!();
    await new Promise((resolve) => setTimeout(resolve, 20));
    assert.equal(s.imap.mailboxes.get('INBOX')!.messages.length, 2, 'the out move did not move anything from the inbox');
    s.timers.shift()!();
    await until(() => s.imap.mailboxes.get('Junk')!.messages.length === 1, 'only the other thread moved');
    assert.equal(s.imap.mailboxes.get('INBOX')!.messages.length, 1, 'the shared thread stays in the inbox');
    assert.equal((await s.store.mark(shared.id))?.data.manualLabel, 'normal');
    assert.equal((await s.store.mark(other.id))?.data.manualLabel, 'spam');
  } finally { await s.close(); }
});

test('auth and blocked labels can move to spam and come back without being rescued', async () => {
  const s = await setup();
  try {
    const authMeta = add(s.imap, 'INBOX', 'auth', 'Sin verificar');
    const blockedMeta = add(s.imap, 'INBOX', 'blocked', 'Bloqueado');
    await s.store.writeBatch(s.account.id, 'INBOX', [
      message(s.account.id, 1, 'auth', 'Sin verificar', undefined, 'auth', authMeta),
      message(s.account.id, 2, 'blocked', 'Bloqueado', undefined, 'blocked', blockedMeta),
    ], { uidValidity: 1, lastUid: 2, baselineAt: 1, lastSyncAt: 1 });
    const rows = await s.store.list(s.account.id, { limit: 10 });
    const auth = rows.find((row) => Number(row.data.uid) === 1)!;
    const blocked = rows.find((row) => Number(row.data.uid) === 2)!;
    await s.service.start();
    await s.service.moveThreads([auth.id, blocked.id], 'spam');
    s.timers.shift()!();
    await until(() => s.imap.mailboxes.get('Junk')!.messages.length === 2, 'auth and blocked moved to Junk');
    assert.equal((await s.store.mark(auth.id))?.data.category, 'auth', 'the warning category is kept');
    assert.equal((await s.store.mark(blocked.id))?.data.category, 'blocked');
    await s.service.moveThreads([auth.id, blocked.id], 'normal');
    s.timers.shift()!();
    await until(() => s.imap.mailboxes.get('INBOX')!.messages.length === 2, 'auth and blocked back in the inbox');
    assert.equal((await s.store.mark(auth.id))?.data.category, 'auth');
    assert.equal((await s.store.mark(blocked.id))?.data.category, 'blocked');
    assert.equal((await s.store.mark(auth.id))?.data.manualLabel, 'normal');
  } finally { await s.close(); }
});

test('a server without MOVE says so and leaves the label in Battuta', async () => {
  const s = await setup({ noMove: true });
  try {
    const one = add(s.imap, 'INBOX', 'one', 'Uno');
    await s.store.writeBatch(s.account.id, 'INBOX', [message(s.account.id, 1, 'one', 'Uno', undefined, 'normal', one)], { uidValidity: 1, lastUid: 1, baselineAt: 1, lastSyncAt: 1 });
    const root = (await s.store.list(s.account.id, { limit: 10 }))[0]!;
    await s.service.start();
    await s.service.moveThreads([root.id], 'spam');
    s.timers.shift()!();
    await until(() => s.events.some((event) => event.type === 'mail-move-failed'), 'the failure event');
    assert.equal(s.imap.mailboxes.get('INBOX')!.messages.length, 1);
    assert.equal(s.imap.mailboxes.get('Junk')!.messages.length, 0);
    assert.equal((await s.store.mark(root.id))?.data.manualLabel, 'spam');
    const failed = s.events.find((event) => event.type === 'mail-move-failed')!;
    assert.deepEqual((failed.data as { account: string; label: string }).account, s.account.id);
    assert.equal((failed.data as { label: string }).label, 'spam');
  } finally { await s.close(); }
});

test('a provider folder named Spam is found without the \\Junk flag', async () => {
  const s = await setup({ mailboxes: ['INBOX', 'Spam', 'Sent'], specialUse: {} });
  try {
    const one = add(s.imap, 'INBOX', 'one', 'Uno');
    await s.store.writeBatch(s.account.id, 'INBOX', [message(s.account.id, 1, 'one', 'Uno', undefined, 'normal', one)], { uidValidity: 1, lastUid: 1, baselineAt: 1, lastSyncAt: 1 });
    const root = (await s.store.list(s.account.id, { limit: 10 }))[0]!;
    await s.service.start();
    await s.service.moveThreads([root.id], 'spam');
    s.timers.shift()!();
    await until(() => s.imap.mailboxes.get('Spam')!.messages.length === 1, 'the provider Spam folder');
    assert.equal(s.imap.mailboxes.get('INBOX')!.messages.length, 0);
  } finally { await s.close(); }
});

test('only the INBOX row moves and comes back: a Sent copy and an Archive copy stay', async () => {
  const s = await setup({ mailboxes: ['INBOX', 'Junk', 'Sent', 'Archive'], specialUse: { Junk: ['\\Junk'] } });
  try {
    const inboxMeta = add(s.imap, 'INBOX', 'one', 'Uno');
    const sentMeta = add(s.imap, 'Sent', 'one', 'Uno');
    const archiveMeta = add(s.imap, 'Archive', 'one', 'Uno');
    await s.store.writeBatch(s.account.id, 'INBOX', [
      message(s.account.id, 1, 'one', 'Uno', undefined, 'normal', { ...inboxMeta, folder: 'INBOX' }),
    ], { uidValidity: 1, lastUid: 1, baselineAt: 1, lastSyncAt: 1 });
    await s.store.writeBatch(s.account.id, 'Sent', [
      message(s.account.id, 1, 'one', 'Uno', undefined, 'normal', { ...sentMeta, folder: 'Sent' }),
    ], { uidValidity: 1, lastUid: 1, baselineAt: 1, lastSyncAt: 1 });
    await s.store.writeBatch(s.account.id, 'Archive', [
      message(s.account.id, 1, 'one', 'Uno', undefined, 'normal', { ...archiveMeta, folder: 'Archive' }),
    ], { uidValidity: 1, lastUid: 1, baselineAt: 1, lastSyncAt: 1 });
    const inboxRow = (await s.store.list(s.account.id, { folder: 'INBOX', limit: 10 }))[0]!;
    const sentRow = (await s.store.list(s.account.id, { folder: 'Sent', limit: 10 }))[0]!;
    const archiveRow = (await s.store.list(s.account.id, { folder: 'Archive', limit: 10 }))[0]!;
    await s.service.start();

    await s.service.moveThreads([inboxRow.id], 'spam');
    s.timers.shift()!();
    await until(() => s.imap.mailboxes.get('Junk')!.messages.length === 1, 'the inbox row in Junk');
    assert.equal(s.imap.mailboxes.get('INBOX')!.messages.length, 0);
    assert.equal(s.imap.mailboxes.get('Sent')!.messages.length, 1, 'the sent copy was not moved to spam');
    assert.equal(s.imap.mailboxes.get('Archive')!.messages.length, 1, 'the archived copy was not moved to spam');
    await until(async () => (await s.store.mark(inboxRow.id))?.data.moveFolder === 'Junk', 'the moved row knows where it is');
    assert.equal((await s.store.mark(sentRow.id))?.data.moveFolder ?? null, null, 'the sent copy is never marked as moved');
    assert.equal((await s.store.mark(archiveRow.id))?.data.moveFolder ?? null, null);

    await s.service.moveThreads([inboxRow.id], 'normal');
    s.timers.shift()!();
    await until(() => s.imap.mailboxes.get('INBOX')!.messages.length === 1, 'only the moved row back in the inbox');
    assert.equal(s.imap.mailboxes.get('Junk')!.messages.length, 0);
    assert.equal(s.imap.mailboxes.get('Sent')!.messages.length, 1, 'the sent copy stays in Sent');
    assert.equal(s.imap.mailboxes.get('Archive')!.messages.length, 1, 'the archived copy stays in Archive');
  } finally { await s.close(); }
});

test('a message that arrives during the window is not moved and does not stop the others', async () => {
  const s = await setup();
  try {
    const one = add(s.imap, 'INBOX', 'one', 'Uno');
    const two = add(s.imap, 'INBOX', 'two', 'Dos', 'one');
    await s.store.writeBatch(s.account.id, 'INBOX', [
      message(s.account.id, 1, 'one', 'Uno', undefined, 'normal', one),
    ], { uidValidity: 1, lastUid: 1, baselineAt: 1, lastSyncAt: 1 });
    const root = (await s.store.list(s.account.id, { folder: 'INBOX', limit: 10 }))[0]!;
    await s.service.start();
    await s.service.moveThreads([root.id], 'spam');

    // The reply lands while the undo window is open and the store takes it: it is not the move's.
    const late = message(s.account.id, 2, 'two', 'Dos', 'one', 'normal', two);
    await s.store.writeBatch(s.account.id, 'INBOX', [late], { uidValidity: 1, lastUid: 2, baselineAt: 1, lastSyncAt: 1 });
    const lateId = s.store.idOf(late);

    s.timers.shift()!();
    await until(() => s.imap.mailboxes.get('Junk')!.messages.length === 1, 'the moved message alone');
    assert.deepEqual(s.hooks[0]!.messages, [root.id], 'the hook names the messages of its move');
    assert.equal(s.hooks[0]!.messages.includes(lateId), false);
    assert.equal(s.imap.mailboxes.get('INBOX')!.messages.length, 1, 'the late message stays');
    assert.equal(s.imap.mailboxes.get('INBOX')!.messages[0]!.uid, 2);
    assert.equal(s.imap.mailboxes.get('Junk')!.messages[0]!.uid, 1);
  } finally { await s.close(); }
});

test('a changed UIDVALIDITY fails the move and leaves the mailbox as it was', async () => {
  const s = await setup();
  try {
    const one = add(s.imap, 'INBOX', 'one', 'Uno');
    await s.store.writeBatch(s.account.id, 'INBOX', [message(s.account.id, 1, 'one', 'Uno', undefined, 'normal', one)], { uidValidity: 1, lastUid: 1, baselineAt: 1, lastSyncAt: 1 });
    const root = (await s.store.list(s.account.id, { folder: 'INBOX', limit: 10 }))[0]!;
    await s.service.start();
    await s.service.moveThreads([root.id], 'spam');
    s.imap.setUidValidity('INBOX', 2);

    s.timers.shift()!();
    await until(() => s.events.some((event) => event.type === 'mail-move-failed'), 'the stale failure');
    const failed = s.events.find((event) => event.type === 'mail-move-failed')!;
    assert.deepEqual((failed.data as { moved: number; failed: number; error: string }).moved, 0);
    assert.equal((failed.data as { failed: number }).failed, 1);
    assert.equal((failed.data as { error: string }).error, 'stale');
    assert.equal(s.imap.mailboxes.get('INBOX')!.messages.length, 1);
    assert.equal(s.imap.mailboxes.get('Junk')!.messages.length, 0);
  } finally { await s.close(); }
});

test('a denied move writes nothing and says so, without opening a connection', async () => {
  const s = await setup({ denied: true });
  try {
    const one = add(s.imap, 'INBOX', 'one', 'Uno');
    await s.store.writeBatch(s.account.id, 'INBOX', [message(s.account.id, 1, 'one', 'Uno', undefined, 'normal', one)], { uidValidity: 1, lastUid: 1, baselineAt: 1, lastSyncAt: 1 });
    const root = (await s.store.list(s.account.id, { folder: 'INBOX', limit: 10 }))[0]!;
    await s.service.start();
    await until(() => s.imap.idleCount() >= 1, 'the account watching');
    const logins = s.imap.loginCount();
    await s.service.moveThreads([root.id], 'spam');

    s.timers.shift()!();
    await until(() => s.events.some((event) => event.type === 'mail-move-failed'), 'the denied failure');
    const failed = s.events.find((event) => event.type === 'mail-move-failed')!;
    assert.equal((failed.data as { error: string }).error, 'denied');
    assert.deepEqual((failed.data as { person: string }).person, 'p1');
    assert.equal(s.imap.loginCount(), logins, 'no connection for a denied move');
    assert.equal(s.imap.mailboxes.get('INBOX')!.messages.length, 1);
    assert.equal(s.imap.mailboxes.get('Junk')!.messages.length, 0);
  } finally { await s.close(); }
});

test('an account removed during the window moves nothing and does not fail', async () => {
  const s = await setup();
  try {
    const one = add(s.imap, 'INBOX', 'one', 'Uno');
    await s.store.writeBatch(s.account.id, 'INBOX', [message(s.account.id, 1, 'one', 'Uno', undefined, 'normal', one)], { uidValidity: 1, lastUid: 1, baselineAt: 1, lastSyncAt: 1 });
    const root = (await s.store.list(s.account.id, { folder: 'INBOX', limit: 10 }))[0]!;
    await s.service.start();
    await s.service.moveThreads([root.id], 'spam');
    await s.service.removeAccount(s.account.id);

    s.timers.shift()!();
    await settle();
    assert.equal(s.imap.mailboxes.get('INBOX')!.messages.length, 1);
    assert.equal(s.imap.mailboxes.get('Junk')!.messages.length, 0);
    assert.equal(s.events.some((event) => event.type === 'mail-move-failed'), false);
  } finally { await s.close(); }
});

test('a stop leaves the move pending and the next start recovers it once', async () => {
  const s = await setup();
  try {
    const one = add(s.imap, 'INBOX', 'one', 'Uno');
    await s.store.writeBatch(s.account.id, 'INBOX', [message(s.account.id, 1, 'one', 'Uno', undefined, 'normal', one)], { uidValidity: 1, lastUid: 1, baselineAt: 1, lastSyncAt: 1 });
    const root = (await s.store.list(s.account.id, { folder: 'INBOX', limit: 10 }))[0]!;
    await s.service.start();
    await s.service.moveThreads([root.id], 'spam');
    await s.service.stop();
    assert.equal(s.imap.mailboxes.get('INBOX')!.messages.length, 1, 'a stop does not move the mail');
    assert.ok(Number((await s.store.mark(root.id))?.data.movePendingUntil) > 0, 'the move is still pending');

    await s.service.start();
    await until(() => s.imap.mailboxes.get('Junk')!.messages.length === 1, 'the recovered move');
    await until(async () => (await s.store.mark(root.id))?.data.moveId === null, 'the recovered mark cleared');
    assert.equal(s.hooks.length, 1, 'the recovered move confirms once');
    assert.equal(s.imap.mailboxes.get('INBOX')!.messages.length, 0);
  } finally { await s.close(); }
});

test('a failure in the middle keeps going, and the audit and the notice say how many moved', async () => {
  const s = await setup();
  try {
    const one = add(s.imap, 'INBOX', 'one', 'Uno');
    const two = add(s.imap, 'INBOX', 'two', 'Dos', 'one');
    await s.store.writeBatch(s.account.id, 'INBOX', [
      message(s.account.id, 1, 'one', 'Uno', undefined, 'normal', one),
      // A row of an older epoch: the server refuses this one and the first one still moves.
      message(s.account.id, 2, 'two', 'Dos', 'one', 'normal', { ...two, uidValidity: 2 }),
    ], { uidValidity: 1, lastUid: 2, baselineAt: 1, lastSyncAt: 1 });
    const root = (await s.store.list(s.account.id, { folder: 'INBOX', limit: 10 })).find((row) => Number(row.data.uid) === 1)!;
    await s.service.start();

    await s.service.moveThreads([root.id], 'spam');
    s.timers.shift()!();
    await until(() => s.events.some((event) => event.type === 'mail-move-failed'), 'the partial failure');
    const failed = s.events.find((event) => event.type === 'mail-move-failed')!;
    assert.equal((failed.data as { moved: number }).moved, 1);
    assert.equal((failed.data as { failed: number }).failed, 1);
    assert.equal(s.imap.mailboxes.get('Junk')!.messages.length, 1, 'the first message moved');
    assert.equal(s.imap.mailboxes.get('INBOX')!.messages.length, 1, 'the second one stayed');
    assert.equal(s.imap.mailboxes.get('INBOX')!.messages[0]!.uid, 2);

    const line = s.audits.find((event) => event.action === 'mail.spam-move')!;
    assert.equal(line.principal, 'p1');
    assert.equal(line.detail?.includes(`${s.account.id}: 1 moved, 1 failed`), true);
    assert.equal(line.detail?.includes('@'), false, 'never an address');
  } finally { await s.close(); }
});

test('a duplicated id in a move moves once, with one connection', async () => {
  const s = await setup();
  try {
    const one = add(s.imap, 'INBOX', 'one', 'Uno');
    const two = add(s.imap, 'INBOX', 'two', 'Dos', 'one');
    const three = add(s.imap, 'INBOX', 'three', 'Tres');
    const four = add(s.imap, 'INBOX', 'four', 'Cuatro', 'three');
    await s.store.writeBatch(s.account.id, 'INBOX', [
      message(s.account.id, 1, 'one', 'Uno', undefined, 'normal', one),
      message(s.account.id, 2, 'two', 'Dos', 'one', 'normal', two),
      message(s.account.id, 3, 'three', 'Tres', undefined, 'normal', three),
      message(s.account.id, 4, 'four', 'Cuatro', 'three', 'normal', four),
    ], { uidValidity: 1, lastUid: 4, baselineAt: 1, lastSyncAt: 1 });
    const rows = await s.store.list(s.account.id, { folder: 'INBOX', limit: 10 });
    const rootOne = rows.find((row) => Number(row.data.uid) === 1)!;
    await s.service.start();
    await until(() => s.imap.idleCount() >= 1, 'the account watching');
    const logins = s.imap.loginCount();

    await s.service.moveThreads([rootOne.id, rootOne.id, rootOne.id], 'spam');
    s.timers.shift()!();
    await until(() => s.imap.mailboxes.get('Junk')!.messages.length === 2, 'both messages of the thread, once');
    assert.equal(s.hooks.at(-1)!.messages.filter((id) => id === rootOne.id).length, 1, 'the duplicated id is one message');
    assert.equal(s.imap.loginCount() - logins, 1, 'one connection for the whole move');
  } finally { await s.close(); }
});

test('the move to spam waits for the account’s turn: no read or star round runs beside it', async () => {
  const s = await setup();
  try {
    const one = add(s.imap, 'INBOX', 'one', 'Uno');
    await s.store.writeBatch(s.account.id, 'INBOX', [message(s.account.id, 1, 'one', 'Uno', undefined, 'normal', one)], { uidValidity: 1, lastUid: 1, baselineAt: 1, lastSyncAt: 1 });
    const [row] = await s.store.list(s.account.id, { folder: 'INBOX', limit: 10 });
    await s.service.start();
    await until(() => s.imap.idleCount() >= 1, 'the account watching');

    // Another piece holds the account's turn (a move writing what waits on its messages).
    const writer = (s.service as unknown as { flagWriter: { exclusive<T>(id: string, work: () => Promise<T>): Promise<T> } }).flagWriter;
    let release!: () => void;
    let holding = false;
    const held = writer.exclusive(s.account.id, () => new Promise<void>((resolve) => { holding = true; release = resolve; }));
    await until(() => holding, 'the turn held');
    await s.service.moveThreads([row!.id], 'spam');
    s.timers.shift()!();
    await settle(200);
    assert.equal(s.imap.mailboxes.get('Junk')!.messages.length, 0, 'not while the turn is held');
    assert.ok(!s.imap.lines.some((l) => /^UID MOVE/i.test(l)));
    release();
    await held;
    await until(() => s.imap.mailboxes.get('Junk')!.messages.length === 1, 'moved in its own turn');
  } finally { await s.close(); }
});

test('two threads of one account take one connection for the whole move', async () => {
  const s = await setup();
  try {
    const one = add(s.imap, 'INBOX', 'one', 'Uno');
    const two = add(s.imap, 'INBOX', 'two', 'Dos', 'one');
    const three = add(s.imap, 'INBOX', 'three', 'Tres');
    await s.store.writeBatch(s.account.id, 'INBOX', [
      message(s.account.id, 1, 'one', 'Uno', undefined, 'normal', one),
      message(s.account.id, 2, 'two', 'Dos', 'one', 'normal', two),
      message(s.account.id, 3, 'three', 'Tres', undefined, 'normal', three),
    ], { uidValidity: 1, lastUid: 3, baselineAt: 1, lastSyncAt: 1 });
    const rows = await s.store.list(s.account.id, { folder: 'INBOX', limit: 10 });
    const rootOne = rows.find((row) => Number(row.data.uid) === 1)!;
    const rootThree = rows.find((row) => Number(row.data.uid) === 3)!;
    await s.service.start();
    await until(() => s.imap.idleCount() >= 1, 'the account watching');
    const logins = s.imap.loginCount();

    await s.service.moveThreads([rootOne.id, rootThree.id], 'spam');
    s.timers.shift()!();
    await until(() => s.imap.mailboxes.get('Junk')!.messages.length === 3, 'both threads moved');
    assert.equal(s.imap.loginCount() - logins, 1, 'one connection per account, not one per thread');
  } finally { await s.close(); }
});

test('a return with two verified copies of the same Message-ID moves neither and says so', async () => {
  const s = await setup();
  try {
    const one = add(s.imap, 'INBOX', 'one', 'Uno');
    await s.store.writeBatch(s.account.id, 'INBOX', [message(s.account.id, 1, 'one', 'Uno', undefined, 'normal', one)], { uidValidity: 1, lastUid: 1, baselineAt: 1, lastSyncAt: 1 });
    const root = (await s.store.list(s.account.id, { folder: 'INBOX', limit: 10 }))[0]!;
    await s.service.start();

    await s.service.moveThreads([root.id], 'spam');
    s.timers.shift()!();
    await until(async () => (await s.store.mark(root.id))?.data.moveFolder === 'Junk', 'the moved row');
    // Another copy of the same Message-ID is already in Junk, and Battuta did not put it there.
    s.imap.add('Junk', raw('one', 'Uno'));

    await s.service.moveThreads([root.id], 'normal');
    s.timers.shift()!();
    await until(() => s.events.some((event) => event.type === 'mail-move-failed'), 'the ambiguous return');
    const failed = s.events.find((event) => event.type === 'mail-move-failed')!;
    assert.equal((failed.data as { error: string }).error, 'ambiguous');
    assert.equal(s.imap.mailboxes.get('Junk')!.messages.length, 2, 'neither of the two copies moved');
    assert.equal(s.imap.mailboxes.get('INBOX')!.messages.length, 0);
  } finally { await s.close(); }
});

test('a folder named Spam under a folder of the person is not the spam folder', async () => {
  const s = await setup({ mailboxes: ['INBOX', 'Clientes/Spam', 'Sent'], specialUse: {} });
  try {
    const one = add(s.imap, 'INBOX', 'one', 'Uno');
    await s.store.writeBatch(s.account.id, 'INBOX', [message(s.account.id, 1, 'one', 'Uno', undefined, 'normal', one)], { uidValidity: 1, lastUid: 1, baselineAt: 1, lastSyncAt: 1 });
    const root = (await s.store.list(s.account.id, { folder: 'INBOX', limit: 10 }))[0]!;
    await s.service.start();
    await s.service.moveThreads([root.id], 'spam');

    s.timers.shift()!();
    await until(() => s.events.some((event) => event.type === 'mail-move-failed'), 'no spam folder');
    assert.equal((s.events.find((event) => event.type === 'mail-move-failed')!.data as { error: string }).error, 'no-folder');
    assert.equal(s.imap.mailboxes.get('Clientes/Spam')!.messages.length, 0);
    assert.equal(s.imap.mailboxes.get('INBOX')!.messages.length, 1);
  } finally { await s.close(); }
});

test('a bare folder named bulk is not the spam folder either', async () => {
  const s = await setup({ mailboxes: ['INBOX', 'bulk', 'Sent'], specialUse: {} });
  try {
    const one = add(s.imap, 'INBOX', 'one', 'Uno');
    await s.store.writeBatch(s.account.id, 'INBOX', [message(s.account.id, 1, 'one', 'Uno', undefined, 'normal', one)], { uidValidity: 1, lastUid: 1, baselineAt: 1, lastSyncAt: 1 });
    const root = (await s.store.list(s.account.id, { folder: 'INBOX', limit: 10 }))[0]!;
    await s.service.start();
    await s.service.moveThreads([root.id], 'spam');

    s.timers.shift()!();
    await until(() => s.events.some((event) => event.type === 'mail-move-failed'), 'no spam folder');
    assert.equal((s.events.find((event) => event.type === 'mail-move-failed')!.data as { error: string }).error, 'no-folder');
    assert.equal(s.imap.mailboxes.get('bulk')!.messages.length, 0);
  } finally { await s.close(); }
});

test('the spam folder chosen in the account is used', async () => {
  const s = await setup({ mailboxes: ['INBOX', 'Basura', 'Sent'], specialUse: {}, spamFolder: 'Basura' });
  try {
    const one = add(s.imap, 'INBOX', 'one', 'Uno');
    await s.store.writeBatch(s.account.id, 'INBOX', [message(s.account.id, 1, 'one', 'Uno', undefined, 'normal', one)], { uidValidity: 1, lastUid: 1, baselineAt: 1, lastSyncAt: 1 });
    const root = (await s.store.list(s.account.id, { folder: 'INBOX', limit: 10 }))[0]!;
    await s.service.start();
    await s.service.moveThreads([root.id], 'spam');

    s.timers.shift()!();
    await until(() => s.imap.mailboxes.get('Basura')!.messages.length === 1, 'the chosen folder');
    assert.equal(s.imap.mailboxes.get('INBOX')!.messages.length, 0);
  } finally { await s.close(); }
});
