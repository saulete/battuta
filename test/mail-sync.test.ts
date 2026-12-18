import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { startImapServer } from './support/imap-server.ts';
import { SqliteDataStore } from '../src/system/data-store-sqlite.ts';
import { guardDataStore, type DataStore } from '../src/core/data-store.ts';
import { MailAccounts } from '../src/core/mail/accounts.ts';
import { MailStore, MAIL_MARKS_SPEC, MAIL_MESSAGES_SPEC, MAIL_STATE_SPEC, type MailStoredMessage } from '../src/core/mail/store.ts';
import { MailSync } from '../src/core/mail/sync.ts';
import { MailService } from '../src/core/mail/service.ts';
import { Access } from '../src/core/access.ts';
import { MailAccess } from '../src/core/mail/access.ts';
import { parseMail } from '../src/core/mail/mime.ts';
import { MailMimeError, type ParsedMail } from '../src/shared/mail.ts';
import type { MailNoticeBatch } from '../src/shared/mail.ts';
import type { ShortQuestions } from '../src/core/short-question.ts';
import { SecretError, type Secrets } from '../src/system/secrets.ts';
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

const raw = (n: number, o: { id?: boolean; date?: string } = {}): string => [
  'From: Bea <bea@example.com>',
  'To: Bea <bea@example.com>',
  `Subject: Hello ${n}`,
  ...(o.id === false ? [] : [`Message-ID: <m${n}@example.com>`]),
  `Date: ${o.date ?? `Mon, 28 Nov 2026 10:0${n}:00 +0000`}`,
  '',
  `Body ${n}`,
  '',
].join('\r\n');

const withHeaders = (n: number, fromLine: string, subject: string, extra: string[] = []): string => [
  `From: ${fromLine}`, 'To: Bea <bea@example.com>', `Subject: ${subject}`,
  `Message-ID: <r${n}@example.com>`, `Date: Mon, 28 Nov 2026 11:0${n}:00 +0000`,
  ...extra, '', `Body ${n}`, '',
].join('\r\n');

async function setup(o: {
  serverPassword?: string;
  secret?: string;
  maxMessageBytes?: number;
  parse?: (raw: Buffer) => Promise<ParsedMail>;
  mailboxes?: string[];
  capability?: string[];
  pollMs?: number;
  lockRetryMs?: number;
  noInternalDate?: boolean;
  maxMessageRetries?: number;
  keep?: number;
  noFetch?: number[];
  afterPass?: (accountId: string) => Promise<void> | void;
  onStatus?: (accountId: string) => void;
  backoffMs?: number[];
  log?: (line: string) => void;
} = {}) {
  const { dir, cleanup } = await tempDir();
  const server = await startImapServer({
    user: 'ana', password: o.serverPassword ?? 'secreto',
    ...(o.mailboxes ? { mailboxes: o.mailboxes } : {}),
    ...(o.capability ? { capability: o.capability } : {}),
    ...(o.noInternalDate ? { noInternalDate: true } : {}),
    ...(o.noFetch ? { noFetch: o.noFetch } : {}),
  });
  const secrets = new MemorySecrets();
  const accounts = new MailAccounts({ home: dir, secrets, principalId: 'p1' });
  await accounts.load();
  if (o.keep) await accounts.setLimits({ perFolder: o.keep });
  const account = await accounts.add({
    name: 'Ana', address: 'ana@example.com', user: 'ana', provider: 'custom',
    imap: { host: '127.0.0.1', port: server.port, tls: 'plain' },
  }, o.secret ?? o.serverPassword ?? 'secreto');
  const rawStore = new SqliteDataStore({ file: join(dir, 'store.sqlite'), idleMs: 5_000 });
  const dataStore = guardDataStore(rawStore, { id: 'p1', name: 'Ana' });
  const store = new MailStore({ store: dataStore, person: { id: 'p1', name: 'Ana' } });
  await store.open();
  const sync = new MailSync({
    accounts, store, commandTimeoutMs: 5_000,
    ...(o.maxMessageBytes ? { maxMessageBytes: o.maxMessageBytes } : {}),
    ...(o.parse ? { parse: o.parse } : {}),
    ...(o.pollMs ? { pollMs: o.pollMs } : {}),
    ...(o.lockRetryMs ? { lockRetryMs: o.lockRetryMs } : {}),
    ...(o.maxMessageRetries ? { maxMessageRetries: o.maxMessageRetries } : {}),
    ...(o.afterPass ? { afterPass: o.afterPass } : {}),
    ...(o.onStatus ? { onStatus: o.onStatus } : {}),
    ...(o.backoffMs ? { backoffMs: o.backoffMs } : {}),
    ...(o.log ? { log: o.log } : {}),
  });
  return {
    dir, server, accounts, secrets, dataStore, account, store, sync,
    async close() { await rawStore.close().catch(() => {}); await server.close(); await cleanup(); },
  };
}

test('only the inbox is offered as old mail: Sent is not a received folder any more', async () => {
  const s = await setup({ mailboxes: ['INBOX', 'Sent'] });
  try {
    s.server.add('INBOX', withHeaders(1, 'Bea <bea@example.com>', 'Normal old mail'));
    s.server.add('INBOX', withHeaders(2, 'News <news@example.com>', 'A list', ['List-Id: <news.example>']));
    s.server.add('Sent', withHeaders(3, 'Ana <ana@example.com>', 'I sent this'));
    await s.sync.pass(s.account.id);

    const rows = await s.store.list(s.account.id, { limit: 10 });
    const row = (subject: string) => rows.find((r) => r.data.subject === subject)!;
    assert.equal(row('Normal old mail').data.preconnect, true);
    assert.equal(row('A list').data.preconnect, false, 'a list never waits for the model');
    assert.equal(row('I sent this'), undefined, 'Sent is read by the Sent store, never as received mail');

    const marks = await s.store.marks(s.account.id);
    const mark = (subject: string) => marks.find((m) => m.data.message === row(subject).id)!;
    assert.equal(mark('Normal old mail').data.preconnect, true);

    const offer = await s.store.previousStats();
    assert.equal(offer.count, 1, 'only the Normal old mail is offered');
    assert.equal(await s.store.preparePrevious(), 1);
  } finally { await s.close(); }
});

test('the first window and the UID state are saved together, without state in mail.json', async () => {
  const s = await setup();
  try {
    s.server.add('INBOX', raw(1));
    s.server.add('INBOX', raw(2));
    const first = await s.sync.pass(s.account.id);
    assert.deepEqual([first.fetched, first.stored, first.updated, first.skipped], [2, 2, 0, 0]);
    assert.equal(await s.store.count(s.account.id), 2);
    const state = await s.store.state(s.account.id, 'INBOX');
    assert.equal(state?.uidValidity, 1);
    assert.equal(state?.lastUid, 2);
    assert.ok(state!.baselineAt! > 0 && state!.lastSyncAt! >= state!.baselineAt!);
    const saved = JSON.parse(await readFile(join(s.dir, 'mail.json'), 'utf8'));
    assert.equal('state' in saved, false, 'the UID state is not in the backed-up file');

    const rows = await s.store.list(s.account.id);
    assert.equal('category' in rows[0]!.data, false, 'marks are not in the rebuild row');
    assert.equal(rows[0]!.data.notified, true, 'the first window is already accounted for');
    assert.equal(rows[0]!.scope.kind, 'all');
    const marks = await s.store.marks(s.account.id);
    assert.equal(marks.length, 2);
    assert.equal(marks[0]!.data.category, 'normal');
    assert.equal(marks[0]!.data.classify, 'skipped', 'the first window does not spend the model budget');
    assert.equal(marks[0]!.scope.kind, 'all');
    assert.equal(MAIL_MESSAGES_SPEC.rebuild, true);
    assert.equal(MAIL_STATE_SPEC.rebuild, true);
    assert.notEqual(MAIL_MARKS_SPEC.rebuild, true, 'the marks go in the backup');

    s.server.add('INBOX', raw(3));
    const next = await s.sync.pass(s.account.id);
    assert.deepEqual([next.fetched, next.stored, next.updated], [1, 1, 0]);
    const again = await s.sync.pass(s.account.id);
    assert.deepEqual([again.fetched, again.stored, again.updated], [0, 0, 0], 'a repeated pass reads nothing');

    s.server.setUidValidity('INBOX', 7);
    const reset = await s.sync.pass(s.account.id);
    assert.equal(reset.fetched, 3);
    assert.equal(reset.stored, 0);
    assert.equal(reset.updated, 3);
    assert.equal(await s.store.count(s.account.id), 3);
    assert.equal((await s.store.state(s.account.id, 'INBOX'))?.uidValidity, 7);
    assert.equal((await s.store.state(s.account.id, 'INBOX'))?.lastUid, 3);
  } finally { await s.close(); }
});

test('a message without Message-ID updates its UID on a fingerprint collision and does not duplicate across epochs', async () => {
  const s = await setup();
  try {
    s.server.add('INBOX', raw(1, { id: false }));
    await s.sync.pass(s.account.id);
    assert.equal(await s.store.count(s.account.id), 1);
    const before = (await s.store.list(s.account.id))[0]!;
    assert.equal(before.data.uid, 1);

    // The same date, sender, subject and size under a new UID: one row, the UID is updated.
    s.server.add('INBOX', raw(1, { id: false }));
    const next = await s.sync.pass(s.account.id);
    assert.equal(next.stored, 0);
    assert.equal(next.updated, 1);
    assert.equal(await s.store.count(s.account.id), 1);
    assert.equal((await s.store.list(s.account.id))[0]!.data.uid, 2);

    s.server.setUidValidity('INBOX', 9);
    const epoch = await s.sync.pass(s.account.id);
    assert.equal(epoch.stored, 0);
    assert.equal(epoch.updated, 1);
    assert.equal(await s.store.count(s.account.id), 1, 'no duplicate without Message-ID');
    assert.equal((await s.store.list(s.account.id))[0]!.data.uidValidity, '9');
  } finally { await s.close(); }
});

test('the id uses the message content, never the UID or the epoch', async () => {
  const s = await setup();
  try {
    const base = { account: 'a', folder: 'INBOX', messageId: '<m@example.com>', date: 1, from: null, subject: 's', size: 1 };
    assert.equal(s.store.idOf(base), s.store.idOf(base));
    assert.notEqual(s.store.idOf(base), s.store.idOf({ ...base, messageId: null }));
    assert.notEqual(s.store.idOf(base), s.store.idOf({ ...base, messageId: null, subject: 'other' }));
  } finally { await s.close(); }
});

test('the pass writes small batches and stops at the signal with what it already had', async () => {
  const s = await setup();
  try {
    for (let n = 1; n <= 45; n++) s.server.add('INBOX', raw(n));
    const stop = new AbortController();
    let parsed = 0;
    const sync = new MailSync({
      accounts: s.accounts, store: s.store, commandTimeoutMs: 5_000,
      parse: async (body) => { parsed++; if (parsed === 25) stop.abort(); return await parseMail(body); },
    });
    await assert.rejects(sync.pass(s.account.id, stop.signal), (e: unknown) => (e as { code?: string }).code === 'cancelled');
    const count = await s.store.count(s.account.id);
    assert.ok(count >= 20 && count < 45, `it saved the first batches (${count})`);
    assert.equal((await s.store.state(s.account.id, 'INBOX'))?.lastUid, 45, 'the state names the newest UID already handled');
    const subjects = new Set((await s.store.list(s.account.id, { limit: 100 })).map((r) => r.data.subject));
    assert.ok(subjects.has('Hello 45') && !subjects.has('Hello 1'), 'the newest were written first');
    assert.ok((await s.store.state(s.account.id, 'INBOX'))!.backfillBelow! > 0, 'the first window has a pending floor');
    s.server.add('INBOX', raw(46));
    await s.sync.pass(s.account.id);
    assert.equal(await s.store.count(s.account.id), 46, 'the next pass completes the unfinished window and takes the new one');
    assert.equal((await s.store.state(s.account.id, 'INBOX'))!.backfillBelow, undefined);
    const rows = await s.store.list(s.account.id, { limit: 100 });
    assert.equal(rows.find((r) => r.data.subject === 'Hello 46')!.data.notified, false, 'a new one during the backfill still waits for its notice');
    assert.equal(rows.find((r) => r.data.subject === 'Hello 45')!.data.notified, true);
  } finally { await s.close(); }
});

test('a bad password or a missing secret stops the watch for the screen and does not retry the login', async () => {
  const told: string[] = [];
  const bad = await setup({ secret: 'bad', onStatus: (id) => told.push(id) });
  try {
    const stop = new AbortController();
    const watching = bad.sync.watch(bad.account.id, stop.signal);
    await until(() => bad.sync.status(bad.account.id)?.state === 'needs-action', 'the password state');
    assert.equal(bad.sync.status(bad.account.id)?.reason, 'rejected', 'the server refused it: the password is there');
    await new Promise((r) => setTimeout(r, 300));
    assert.equal(bad.server.loginCount(), 1, 'one login, not a loop');
    assert.deepEqual(told, [bad.account.id, bad.account.id], 'the screens hear each change of state (syncing, then stopped), once');
    stop.abort();
    await watching;
  } finally { await bad.close(); }

  const missing = await setup();
  try {
    missing.secrets.values.delete(`mail.${missing.account.id}`);
    const stop = new AbortController();
    const watching = missing.sync.watch(missing.account.id, stop.signal);
    await until(() => missing.sync.status(missing.account.id)?.state === 'needs-action', 'the missing secret state');
    assert.equal(missing.sync.status(missing.account.id)?.reason, 'missing');
    assert.equal(missing.server.loginCount(), 0);
    stop.abort();
    await watching;
  } finally { await missing.close(); }
});

test('a server that does not answer waits and says so, without asking for the password or blinking between tries', async () => {
  const told: string[] = [];
  const s = await setup({ backoffMs: [5], onStatus: (id) => told.push(`${s.sync.status(id)?.state}:${s.sync.status(id)?.reason ?? ''}`) });
  try {
    await s.server.close();
    const stop = new AbortController();
    const tries: string[] = [];
    const watching = s.sync.watch(s.account.id, stop.signal);
    // Several tries: each one keeps «waiting» and its reason, so the screens never see «syncing» again.
    await until(() => { tries.push(String(s.sync.status(s.account.id)?.state)); return tries.length > 50; }, 'a few tries');
    assert.equal(s.sync.status(s.account.id)?.state, 'waiting');
    assert.equal(s.sync.status(s.account.id)?.reason, 'unreachable');
    assert.deepEqual(told, ['syncing:', 'waiting:unreachable'], 'one notice per real change, none per try');
    stop.abort();
    await watching;
  } finally { await s.close(); }
});

test('a store locked when the password is read waits and asks again instead of stopping', async () => {
  const s = await setup({ backoffMs: [5] });
  try {
    const original = s.secrets.get.bind(s.secrets);
    let reads = 0;
    // The state check sees the secret; the read of the password itself meets the lock, once.
    s.secrets.get = async (name) => { reads++; if (reads === 2) throw new SecretError('locked'); return await original(name); };
    const stop = new AbortController();
    const watching = s.sync.watch(s.account.id, stop.signal);
    await until(() => s.sync.status(s.account.id)?.state === 'idle', 'the watch after the lock');
    assert.equal(s.server.loginCount(), 1);
    stop.abort();
    await watching;
  } finally { await s.close(); }
});

test('a message with odd characters is stored clean, and one the store refuses is skipped alone: the pass goes on', async () => {
  const lines: string[] = [];
  const s = await setup({
    log: (line) => lines.push(line),
    parse: async (bytes) => {
      const mail = await parseMail(bytes);
      // Message 2: a NUL and a lone surrogate in the subject. Message 3: a subject past the store's text cap.
      if (mail.subject === 'Hello 2') mail.subject = 'Hello\u0000 2\uD83D';
      if (mail.subject === 'Hello 3') mail.subject = 'x'.repeat(5 * 1024 * 1024);
      return mail;
    },
  });
  try {
    for (let n = 1; n <= 4; n++) s.server.add('INBOX', raw(n));
    const pass = await s.sync.pass(s.account.id);
    assert.deepEqual([pass.fetched, pass.skipped], [3, 1], 'three stored, one skipped');
    const rows = await s.store.list(s.account.id, { limit: 10 });
    assert.deepEqual(rows.map((r) => String(r.data.subject)).sort(), ['Hello 1', 'Hello 4', 'Hello  2�'].sort());
    assert.ok(lines.some((l) => /message \d+ in INBOX skipped: subject is not text/.test(l)), lines.join('\n'));
    const state = await s.store.state(s.account.id, 'INBOX');
    assert.equal(state!.lastUid, 4, 'the pass reached the end: no loop on one message');
    const again = await s.sync.pass(s.account.id);
    assert.deepEqual([again.fetched, again.skipped], [0, 0], 'the skipped message is not tried again');
  } finally { await s.close(); }
});

test('one connection reads, catches a message that arrived before IDLE, and then waits on it', async () => {
  const s = await setup();
  try {
    s.server.add('INBOX', raw(1));
    const stop = new AbortController();
    const watching = s.sync.watch(s.account.id, stop.signal);
    await until(() => s.server.idleCount() === 1, 'the sync to be in IDLE');
    assert.equal(s.server.loginCount(), 1, 'one login for the account');
    s.server.add('INBOX', raw(2));
    await until(async () => await s.store.count(s.account.id) === 2, 'the new message to be stored');
    assert.equal(s.server.loginCount(), 1, 'the notice did not open a second connection');
    stop.abort();
    await watching;
  } finally { await s.close(); }
});

test('a message that arrives during the first pass is caught before IDLE', async () => {
  let release: () => void = () => {};
  let began: () => void = () => {};
  let first = true;
  const entered = new Promise<void>((resolve) => { began = resolve; });
  const s = await setup({
    parse: async (body) => {
      if (first) {
        first = false;
        began();
        await new Promise<void>((resolve) => { release = resolve; });
      }
      return await parseMail(body);
    },
  });
  try {
    s.server.add('INBOX', raw(1));
    const stop = new AbortController();
    const watching = s.sync.watch(s.account.id, stop.signal);
    await entered;
    s.server.add('INBOX', raw(2));
    release();
    await until(() => s.server.idleCount() === 1, 'the sync to be in IDLE');
    assert.equal(await s.store.count(s.account.id), 2, 'the gap was read before waiting');
    assert.equal(s.server.loginCount(), 1);
    stop.abort();
    await watching;
  } finally { await s.close(); }
});

test('a message over the size cap is skipped and does not block the account', async () => {
  const s = await setup({ maxMessageBytes: 300 });
  try {
    s.server.add('INBOX', raw(1));
    s.server.add('INBOX', raw(2) + 'x'.repeat(500));
    const pass = await s.sync.pass(s.account.id);
    assert.equal(pass.stored, 1);
    assert.equal(pass.skipped, 1);
    assert.equal(await s.store.count(s.account.id), 1);
    assert.equal((await s.store.state(s.account.id, 'INBOX'))?.lastUid, 2, 'the skipped UID is behind us');
  } finally { await s.close(); }
});

test('the trim keeps the newest by INTERNALDATE and UID, and never removes an un-notified message', async () => {
  const s = await setup();
  try {
    // The Date header and the server's INTERNALDATE disagree: the trim follows INTERNALDATE.
    s.server.add('INBOX', raw(1, { date: 'Mon, 28 Nov 2026 10:01:00 +0000' }), [], new Date('2026-11-28T12:00:00Z'));
    s.server.add('INBOX', raw(2, { date: 'Mon, 28 Nov 2026 10:02:00 +0000' }), [], new Date('2026-11-28T10:00:00Z'));
    s.server.add('INBOX', raw(3, { date: 'Mon, 28 Nov 2026 10:03:00 +0000' }), [], new Date('2026-11-28T11:00:00Z'));
    await s.sync.pass(s.account.id);
    assert.equal((await s.store.marks(s.account.id)).length, 3);
    assert.equal(await s.store.trim(s.account.id, 2), 1);
    assert.deepEqual((await s.store.list(s.account.id)).map((r) => r.data.subject), ['Hello 1', 'Hello 3'], 'INTERNALDATE, not the Date header');
    assert.equal((await s.store.marks(s.account.id)).length, 2, 'the trimmed row took its mark');

    s.server.add('INBOX', raw(4));
    await s.sync.pass(s.account.id);
    const newest = (await s.store.list(s.account.id)).find((r) => r.data.subject === 'Hello 4')!;
    assert.equal(newest.data.notified, false);
    assert.equal(await s.store.trim(s.account.id, 1), 1, 'the two old ones are trimmed to one');
    assert.equal(await s.store.count(s.account.id), 2, 'the un-notified one stays');
    await s.store.setNotified([newest.id]);
    assert.equal(await s.store.trim(s.account.id, 1), 1);
    assert.equal(await s.store.count(s.account.id), 1);
  } finally { await s.close(); }
});

test('the service adds, edits and removes accounts with their watchers and rows', async () => {
  const s = await setup();
  try {
    s.server.add('INBOX', raw(1));
    const service = new MailService({
      home: s.dir, secrets: s.secrets, principalId: 'p1', principalName: 'Ana', store: s.dataStore,
      moduleOn: () => true,
    });
    await service.start();
    await until(() => s.server.idleCount() === 1, 'the service sync to be in IDLE');
    const second = await service.addAccount({
      name: 'Otra', address: 'otra@example.com', user: 'ana', provider: 'custom',
      imap: { host: '127.0.0.1', port: s.server.port, tls: 'plain' },
    }, 'secreto');
    await until(() => s.server.idleCount() === 2, 'the second watcher');
    await service.editAccount(second.id, { name: 'Otra dos' });
    await until(() => s.server.idleCount() === 2, 'the edited watcher');
    assert.equal(s.server.loginCount() >= 3, true, 'editing stops and starts the connection');
    await service.removeAccount(second.id);
    assert.equal((await s.store.marks(second.id)).length, 0);
    assert.equal(await s.store.count(second.id), 0);
    await until(() => s.server.idleCount() === 1, 'the second watcher to stop');
    await service.stop();
    assert.equal(service.state(), 'off');
  } finally { await s.close(); }
});

test('a watcher of an account that no longer exists ends instead of spinning', async () => {
  const s = await setup();
  try {
    await s.accounts.remove(s.account.id);
    const stop = new AbortController();
    const watching = s.sync.watch(s.account.id, stop.signal);
    await Promise.race([
      watching,
      new Promise((_, reject) => { const t = setTimeout(() => reject(new Error('the watcher did not end')), 1_000); t.unref?.(); }),
    ]);
  } finally { await s.close(); }
});

test('without a data store the service still reads the accounts and says there is no sync', async () => {
  const { dir, cleanup } = await tempDir();
  const secrets = new MemorySecrets();
  try {
    const broken: DataStore = {
      kind: 'sqlite', backups: 'core',
      open: async () => { throw new Error('no store'); },
      insert: async () => [], find: async () => [], count: async () => 0,
      update: async () => {}, delete: async () => 0, trim: async () => 0,
      batch: async () => [], close: async () => {},
    };
    const service = new MailService({ home: dir, secrets, principalId: 'p1', store: broken, moduleOn: () => true });
    await service.start();
    assert.equal(service.running(), true);
    const account = await service.addAccount({
      name: 'Sin almacén', address: 'sin@example.com', user: 'sin', provider: 'custom',
      imap: { host: 'mail.example.com', port: 993, tls: 'implicit' },
    }, 'x');
    assert.equal(service.noStore(), true, 'the first account opens it and finds it broken');
    await service.removeAccount(account.id);
    assert.equal(service.accounts.accounts().length, 0, 'the account goes even when the store was never opened');
    await service.stop();
  } finally { await cleanup(); }
});


test('the cap is per folder: two folders keep their newest rows, not the account its total', async () => {
  const s = await setup({ mailboxes: ['INBOX', 'Other'] });
  try {
    s.server.add('INBOX', raw(1), [], new Date('2026-11-28T10:00:00Z'));
    s.server.add('INBOX', raw(2), [], new Date('2026-11-28T12:00:00Z'));
    s.server.add('Other', raw(3), [], new Date('2026-11-28T11:00:00Z'));
    s.server.add('Other', raw(4), [], new Date('2026-11-28T13:00:00Z'));
    await s.sync.pass(s.account.id);
    assert.equal(await s.store.count(s.account.id), 4);
    assert.equal(await s.store.trimFolder(s.account.id, 'INBOX', 1), 1);
    assert.equal(await s.store.trimFolder(s.account.id, 'Other', 1), 1);
    assert.equal(await s.store.count(s.account.id), 2, 'one per folder');
    assert.deepEqual((await s.store.list(s.account.id)).map((r) => r.data.subject), ['Hello 4', 'Hello 2']);
  } finally { await s.close(); }
});

test('without IDLE the same connection polls and sees a new message', async () => {
  const s = await setup({ capability: ['IMAP4rev1'], pollMs: 20 });
  try {
    s.server.add('INBOX', raw(1));
    const stop = new AbortController();
    const watching = s.sync.watch(s.account.id, stop.signal);
    await until(async () => await s.store.count(s.account.id) === 1, 'the first poll');
    s.server.add('INBOX', raw(2));
    await until(async () => await s.store.count(s.account.id) === 2, 'the next poll');
    assert.equal(s.server.loginCount(), 1, 'one connection for all the polls');
    stop.abort();
    await watching;
  } finally { await s.close(); }
});


test('an incremental failure at the second of three new messages is retried without losing the others', async () => {
  const s = await setup();
  try {
    s.server.add('INBOX', raw(1));
    await s.sync.pass(s.account.id);
    s.server.add('INBOX', raw(2));
    s.server.add('INBOX', raw(3));
    s.server.add('INBOX', raw(4));
    let fail = true;
    const sync = new MailSync({
      accounts: s.accounts, store: s.store,
      parse: async (body) => {
        if (fail && body.toString().includes('Subject: Hello 3')) {
          fail = false;
          throw new MailMimeError('timeout');
        }
        return await parseMail(body);
      },
    });
    await assert.rejects(sync.pass(s.account.id));
    assert.equal(await s.store.count(s.account.id), 2, 'the first new one is kept');
    assert.equal((await s.store.state(s.account.id, 'INBOX'))?.lastUid, 2, 'the failed UID is not behind us');
    await sync.pass(s.account.id);
    assert.equal(await s.store.count(s.account.id), 4);
    assert.deepEqual((await s.store.list(s.account.id, { limit: 10 })).map((r) => r.data.subject).sort(),
      ['Hello 1', 'Hello 2', 'Hello 3', 'Hello 4']);
  } finally { await s.close(); }
});

test('a transient failure is skipped only after its retry cap, and the pass continues', async () => {
  const s = await setup({ maxMessageRetries: 2 });
  try {
    s.server.add('INBOX', raw(1));
    await s.sync.pass(s.account.id);
    s.server.add('INBOX', raw(2));
    s.server.add('INBOX', raw(3));
    let fail = true;
    const sync = new MailSync({
      accounts: s.accounts, store: s.store, maxMessageRetries: 2,
      parse: async (body) => {
        if (fail && body.toString().includes('Subject: Hello 2')) throw new MailMimeError('timeout');
        return await parseMail(body);
      },
    });
    await assert.rejects(sync.pass(s.account.id));
    const second = await sync.pass(s.account.id);
    fail = false;
    assert.equal(second.skipped, 1, 'the second failure reaches the cap and skips that UID');
    assert.equal(await s.store.count(s.account.id), 2, 'the one after it is kept');
    assert.equal((await s.store.state(s.account.id, 'INBOX'))?.lastUid, 3);
  } finally { await s.close(); }
});

test('a locked secret store is asked again and the watch starts when it unlocks', async () => {
  const s = await setup({ lockRetryMs: 20 });
  try {
    const original = s.secrets.get.bind(s.secrets);
    let locked = true;
    s.secrets.get = async (name) => { if (locked) throw new SecretError('locked'); return await original(name); };
    const stop = new AbortController();
    const watching = s.sync.watch(s.account.id, stop.signal);
    await until(() => s.sync.status(s.account.id)?.state === 'needs-action', 'the locked state');
    assert.equal(s.sync.status(s.account.id)?.reason, 'locked');
    locked = false;
    await until(() => s.sync.status(s.account.id)?.state === 'idle' || s.server.loginCount() === 1, 'the unlocked retry');
    assert.equal(s.server.loginCount(), 1);
    stop.abort();
    await watching;
  } finally { await s.close(); }
});

test('without INTERNALDATE the message date is used for receivedAt', async () => {
  const s = await setup({ noInternalDate: true });
  try {
    const date = 'Mon, 28 Nov 2026 10:01:00 +0000';
    s.server.add('INBOX', raw(1, { date }));
    await s.sync.pass(s.account.id);
    const row = (await s.store.list(s.account.id))[0]!;
    assert.equal(row.data.receivedAt, Date.parse(date));
  } finally { await s.close(); }
});

test('clearState drops the UID state but keeps the rows and their marks', async () => {
  const s = await setup();
  try {
    s.server.add('INBOX', raw(1));
    await s.sync.pass(s.account.id);
    assert.ok(await s.store.state(s.account.id, 'INBOX'));
    await s.store.clearState(s.account.id);
    assert.equal(await s.store.state(s.account.id, 'INBOX'), null);
    assert.equal(await s.store.count(s.account.id), 1);
    assert.equal((await s.store.marks(s.account.id)).length, 1);
  } finally { await s.close(); }
});


test('an incremental pass with more new than keep keeps the newest, not the first range', async () => {
  const s = await setup({ keep: 20 });
  try {
    s.server.add('INBOX', raw(1));
    await s.sync.pass(s.account.id);
    for (let n = 2; n <= 701; n++) s.server.add('INBOX', raw(n));
    const pass = await s.sync.pass(s.account.id);
    assert.equal(pass.stored, 20);
    const rows = await s.store.list(s.account.id, { limit: 100 });
    assert.equal(rows.length, 21);
    const uids = rows.map((r) => Number(r.data.uid)).sort((a, b) => a - b);
    assert.equal(uids[0], 1);
    assert.deepEqual(uids.slice(1), Array.from({ length: 20 }, (_, i) => 682 + i), 'the newest twenty, not 482..501');
    assert.equal((await s.store.state(s.account.id, 'INBOX'))?.lastUid, 701);
    await s.sync.pass(s.account.id);
    assert.equal(await s.store.count(s.account.id), 21, 'nothing is read twice');
  } finally { await s.close(); }
});

test('a NO from the server on a FETCH is transient and goes through the retry cap', async () => {
  const s = await setup({ noFetch: [2] });
  try {
    s.server.add('INBOX', raw(1));
    await s.sync.pass(s.account.id);
    s.server.add('INBOX', raw(2));
    await assert.rejects(s.sync.pass(s.account.id));
    assert.equal(await s.store.count(s.account.id), 1);
    assert.equal((await s.store.state(s.account.id, 'INBOX'))?.lastUid, 1);
    await assert.rejects(s.sync.pass(s.account.id));
    assert.equal(await s.store.count(s.account.id), 1);
    const third = await s.sync.pass(s.account.id);
    assert.equal(third.skipped, 1, 'the third attempt reaches the cap and skips the UID');
    assert.equal((await s.store.state(s.account.id, 'INBOX'))?.lastUid, 2);
    assert.equal(await s.store.count(s.account.id), 1);
  } finally { await s.close(); }
});


test('the sync marks hard-rule matches in mail.marks and keeps the message for «Todo»', async () => {
  const s = await setup();
  try {
    await s.accounts.edit(s.account.id, { authservId: 'mx.example' });
    await s.accounts.setRules({ blockedSenders: [{ value: 'spam@example.com', kind: 'address' }] });
    s.server.add('INBOX', withHeaders(1, 'No Reply <no-reply@example.com>', 'Auto', ['Auto-Submitted: auto-generated']));
    s.server.add('INBOX', withHeaders(2, 'Spam <spam@example.com>', 'Blocked'));
    s.server.add('INBOX', withHeaders(3, 'Ana <ana@example.com>', 'Mine', ['Authentication-Results: mx.example; dmarc=pass header.from=example.com']));
    s.server.add('INBOX', withHeaders(4, 'Bea <bea@example.com>', 'Normal'));
    s.server.add('INBOX', withHeaders(5, 'Bea <bea@example.com>', 'Junk flag'), ['\\Junk']);
    s.server.add('INBOX', withHeaders(6, 'x@evil.com, me@example.com', 'Several From'));
    s.server.add('INBOX', withHeaders(7, 'Equipo: ana@example.com, bea@example.com;', 'Group From'));
    s.server.add('INBOX', withHeaders(8, 'Noticias <news@example.com>', 'Boletín', ['List-Id: <news.example>']));
    await s.sync.pass(s.account.id);
    const rows = await s.store.list(s.account.id, { limit: 10 });
    const marks = await s.store.marks(s.account.id);
    const category = new Map(marks.map((m) => [m.data.message, m.data.category]));
    const important = new Map(marks.map((m) => [m.data.message, m.data.important]));
    const bySubject = Object.fromEntries(rows.map((r) => [r.data.subject, r]));
    assert.equal(category.get(bySubject.Auto!.id), 'notice');
    assert.equal(category.get(bySubject.Boletín!.id), 'list');
    assert.equal(category.get(bySubject.Blocked!.id), 'blocked');
    assert.equal(category.get(bySubject.Mine!.id), 'self');
    assert.equal(category.get(bySubject.Normal!.id), 'normal');
    assert.equal(category.get(bySubject['Junk flag']!.id), 'spam');
    assert.equal(category.get(bySubject['Several From']!.id), 'auth');
    assert.equal(category.get(bySubject['Group From']!.id), 'auth');
    assert.equal(bySubject.Auto!.data.rules, '["notice"]');
    assert.equal(bySubject.Boletín!.data.rules, '["list"]');
    assert.equal(bySubject.Blocked!.data.rules, '["blocked"]');
    assert.equal(important.get(bySubject.Mine!.id), false);
    assert.equal('category' in bySubject.Auto!.data, false, 'the category is in the marks, not the rebuild row');
    assert.deepEqual(s.accounts.rules().blockedSenders, [{ value: 'spam@example.com', kind: 'address' }]);
    const again = new MailAccounts({ home: s.dir, secrets: s.secrets, principalId: 'p1' });
    await again.load();
    assert.deepEqual(again.rules().blockedSenders, [{ value: 'spam@example.com', kind: 'address' }], 'the rules are saved in mail.json');
    assert.equal(s.accounts.account(s.account.id)?.authservId, 'mx.example', 'the authserv-id is saved with the account');
  } finally { await s.close(); }
});

test('a new service notice waits for the model and a new list never does', async () => {
  const s = await setup();
  try {
    s.server.add('INBOX', raw(1));
    await s.sync.pass(s.account.id);
    s.server.add('INBOX', withHeaders(2, 'No Reply <no-reply@example.com>', 'Factura de noviembre'));
    s.server.add('INBOX', withHeaders(3, 'Noticias <news@example.com>', 'Boletín', ['List-Id: <news.example>']));
    s.server.add('INBOX', withHeaders(4, 'Bea <bea@example.com>', 'Fuera de la oficina'));
    await s.sync.pass(s.account.id);
    const rows = await s.store.list(s.account.id, { limit: 10 });
    const marks = new Map((await s.store.marks(s.account.id)).map((m) => [String(m.data.message), m.data]));
    const bySubject = Object.fromEntries(rows.map((r) => [r.data.subject, r]));
    const markOf = (subject: string): Record<string, unknown> => marks.get(bySubject[subject]!.id)!;
    assert.equal(markOf('Factura de noviembre').category, 'notice');
    assert.equal(markOf('Factura de noviembre').classify, 'pending', 'a service notice waits for the model');
    assert.equal(bySubject['Factura de noviembre']!.data.notified, false);
    assert.equal(markOf('Boletín').category, 'list');
    assert.equal(markOf('Boletín').classify, 'skipped', 'a list never reaches the model');
    assert.equal(bySubject.Boletín!.data.notified, true);
    assert.equal(markOf('Fuera de la oficina').category, 'reply');
    assert.equal(markOf('Fuera de la oficina').classify, 'skipped');
  } finally { await s.close(); }
});

test('with the service-notice switch off, a no-reply is a bulletin and never waits for the model', async () => {
  const s = await setup();
  try {
    await s.accounts.setRules({ serviceToModel: false });
    s.server.add('INBOX', raw(1));
    await s.sync.pass(s.account.id);
    s.server.add('INBOX', withHeaders(2, 'No Reply <no-reply@example.com>', 'Factura de noviembre'));
    await s.sync.pass(s.account.id);
    const rows = await s.store.list(s.account.id, { limit: 10 });
    const marks = new Map((await s.store.marks(s.account.id)).map((m) => [String(m.data.message), m.data]));
    const row = rows.find((r) => r.data.subject === 'Factura de noviembre')!;
    const mark = marks.get(row.id)!;
    assert.equal(mark.category, 'service', 'it is a bulletin, not a mailing list');
    assert.equal(mark.classify, 'skipped', 'the model never sees it with the switch off');
    assert.equal(row.data.notified, true);
  } finally { await s.close(); }
});

test('a correction saved in mail.json promotes an automatic sender in mail.marks', async () => {
  const s = await setup();
  try {
    await s.accounts.setCorrections([{ value: 'no-reply@example.com', important: true }]);
    s.server.add('INBOX', withHeaders(1, 'No Reply <no-reply@example.com>', 'Auto', ['Auto-Submitted: auto-generated']));
    await s.sync.pass(s.account.id);
    const one = (await s.store.list(s.account.id))[0]!;
    const mark = (await s.store.marks(s.account.id))[0]!;
    assert.equal(mark.data.category, 'important');
    assert.equal(mark.data.important, true);
    assert.equal('category' in one.data, false);
    const again = new MailAccounts({ home: s.dir, secrets: s.secrets, principalId: 'p1' });
    await again.load();
    assert.deepEqual(again.corrections(), [{ value: 'no-reply@example.com', important: true }]);
  } finally { await s.close(); }
});


test('the service classifies after a pass and publishes one notice for the new mail', async () => {
  const s = await setup();
  try {
    await s.accounts.setClassify({ model: 'provider/model' });
    await s.accounts.setCriteria('facturas');
    const notices: MailNoticeBatch[] = [];
    let refreshes = 0;
    const short = {
      askMany: async (texts: string[], o: Parameters<ShortQuestions['askMany']>[1]) => ({
        answers: texts.map(() => ({ value: 'important' })),
        assistant: 'direct' as const, provider: 'provider', model: o.model ?? 'model',
        usage: null, costUsd: null, costSource: 'none' as const,
      }),
    } as unknown as ShortQuestions;
    const service = new MailService({
      home: s.dir, secrets: s.secrets, principalId: 'p1', principalName: 'Ana', store: s.dataStore,
      shortQuestions: short, noticeGapMs: 1, publish: (type, n) => {
        if (type === 'mail') refreshes++;
        else notices.push(n as MailNoticeBatch);
      }, moduleOn: () => true,
    });
    await service.start();
    await until(() => s.server.idleCount() === 1, 'the account to be in IDLE');
    s.server.add('INBOX', withHeaders(1, 'Bea <bea@example.com>', 'Invoice'));
    await until(() => notices.length === 1, 'the mail notice');
    await until(() => refreshes >= 2, 'the list refresh after the classification');
    const mark = (await s.store.marks(s.account.id))[0]!;
    assert.equal(mark.data.category, 'important');
    assert.equal(mark.data.important, true);
    assert.equal(mark.data.classify, 'done');
    assert.equal(mark.data.model, 'provider/model');
    assert.equal(notices[0]!.subject, 'Invoice');
    await until(async () => (await s.store.list(s.account.id))[0]?.data.notified === true, 'the notice to be marked');
    assert.equal((await s.store.list(s.account.id))[0]!.data.notified, true);
    await service.stop();
  } finally { await s.close(); }
});


test('«Clasificarlos ahora» takes the old mail to the model and finishes the queue', async () => {
  const s = await setup();
  try {
    await s.accounts.setClassify({ model: 'provider/model' });
    await s.accounts.setCriteria('facturas');
    await s.store.writeBatch(s.account.id, 'INBOX', [{
      account: s.account.id, folder: 'INBOX', uid: 1, uidValidity: 1,
      messageId: '<old1@example.com>', inReplyTo: null, references: null, date: 1, receivedAt: 1,
      from: { name: 'Bea', address: 'bea@example.com' }, to: [], cc: [],
      subject: 'Old invoice', snippet: 'Body', text: 'Body', html: null, attachments: [],
      hasAttachments: false, size: 10, category: 'normal', classify: 'skipped', notified: true, preconnect: true,
    }], { uidValidity: 1, lastUid: 1, baselineAt: 1, lastSyncAt: 1 });
    const short = {
      askMany: async (texts: string[], o: Parameters<ShortQuestions['askMany']>[1]) => ({
        answers: texts.map(() => ({ value: 'normal' })),
        assistant: 'direct' as const, provider: 'provider', model: o.model ?? 'model',
        usage: null, costUsd: null, costSource: 'none' as const,
      }),
    } as unknown as ShortQuestions;
    const service = new MailService({
      home: s.dir, secrets: s.secrets, principalId: 'p1', principalName: 'Ana', store: s.dataStore,
      shortQuestions: short, moduleOn: () => true,
    });
    await service.start();
    const { queued } = await service.classifyPrevious();
    assert.equal(queued, 1);
    await until(async () => (await s.store.marks(s.account.id))[0]?.data.classify === 'done', 'the old mail classified');
    const mark = (await s.store.marks(s.account.id))[0]!;
    assert.equal(mark.data.category, 'normal');
    assert.equal(mark.data.reason, null);
    assert.equal((await s.store.previousStats()).count, 0, 'it is no longer offered');
    await service.stop();
  } finally { await s.close(); }
});

test('the mail that already existed gets the old offer once, without cost, Sent copies or decisions', async () => {
  const s = await setup({ mailboxes: ['INBOX', 'Sent'] });
  let service: MailService | null = null;
  try {
    await s.accounts.setClassify({ model: 'provider/model', budget: { maxTokens: 50_000 } });
    await s.accounts.setCriteria('facturas');
    const row = (uid: number, over: Partial<MailStoredMessage> = {}) => ({
      account: s.account.id, folder: 'INBOX', uid, uidValidity: 1,
      messageId: `<pre${uid}@example.com>`, inReplyTo: null, references: null,
      date: 100 + uid, receivedAt: 100 + uid, from: { name: 'Bea', address: 'bea@example.com' },
      to: [], cc: [], subject: `Old ${uid}`, snippet: 'Old mail', text: `Body ${uid}`,
      html: null, attachments: [], hasAttachments: false, size: 10,
      notified: true, category: 'normal', classify: 'skipped', ...over,
    });
    await s.store.writeBatch(s.account.id, 'INBOX', [
      row(1, { subject: 'Eligible old' }),
      row(2, { subject: 'Important old', category: 'important', important: true, classify: 'done' }),
      row(3, { subject: 'Manual old' }),
      row(4, { subject: 'Classified old', classify: 'done' }),
      row(5, { subject: 'Own old', from: { name: 'Ana', address: 'ana@example.com' } }),
      row(6, { subject: 'After the window', receivedAt: 2_000 }),
      row(7, { subject: 'Imported old', origin: 'import' }),
      row(8, { subject: 'Notice old', category: 'notice' }),
    ], { uidValidity: 1, lastUid: 8, baselineAt: 1_000, lastSyncAt: 1_000 });
    await s.store.writeBatch(s.account.id, 'Sent', [
      row(20, { folder: 'Sent', subject: 'Sent old', messageId: '<sent-old@example.com>' }),
    ], { uidValidity: 1, lastUid: 20, baselineAt: 1_000, lastSyncAt: 1_000 });
    const manual = (await s.store.list(s.account.id, { folder: 'INBOX', limit: 20 })).find((m) => m.data.subject === 'Manual old')!;
    await s.store.mark(manual.id, { manual: true, manualLabel: 'normal', movedAt: 1, movedBy: 'p1' });

    let questions = 0;
    const short = {
      askMany: async (texts: string[], o: Parameters<ShortQuestions['askMany']>[1]) => {
        questions++;
        return {
          answers: texts.map(() => ({ value: 'normal' })), assistant: 'direct' as const, provider: 'provider',
          model: o.model ?? 'model', usage: null, costUsd: null, costSource: 'none' as const,
        };
      },
    } as unknown as ShortQuestions;
    service = new MailService({
      home: s.dir, secrets: s.secrets, principalId: 'p1', principalName: 'Ana', store: s.dataStore,
      shortQuestions: short, moduleOn: () => true,
    });
    await service.start();

    const rows = await s.store.list(s.account.id, { limit: 20 });
    const bySubject = new Map(rows.map((m) => [m.data.subject, m]));
    const marks = await s.store.marks(s.account.id);
    const markOf = (subject: string) => marks.find((m) => m.data.message === bySubject.get(subject)!.id)!;
    assert.equal(bySubject.get('Eligible old')!.data.preconnect, true);
    assert.equal(markOf('Eligible old').data.preconnect, true);
    assert.ok(Number(markOf('Eligible old').data.textLength) > 0);
    for (const subject of ['Important old', 'Manual old', 'Classified old', 'Own old', 'After the window', 'Imported old', 'Notice old', 'Sent old']) {
      assert.equal(markOf(subject).data.preconnect !== true, true, `${subject} stays out of the offer`);
    }
    assert.equal(markOf('Sent old').data.sentFolder !== true, true, 'a Sent row the pass never reads is not marked by the backfill');
    assert.equal(questions, 0, 'the backfill never calls the model');
    assert.equal((await s.store.pending()).length, 0, 'and leaves nothing queued');
    assert.equal((await s.store.previousStats()).count, 1, 'only the eligible old mail is offered');
    assert.equal(JSON.parse(await readFile(join(s.dir, 'mail.json'), 'utf8')).classify.preconnectMigrated, true, 'the marker is saved');
    assert.equal(await service.backfillPreconnect(), 0, 'the second pass does nothing');

    // A row that appears later in the same window is not touched by the one-time pass.
    await s.store.writeBatch(s.account.id, 'INBOX', [row(9, { subject: 'Late old' })], {
      uidValidity: 1, lastUid: 9, baselineAt: 1_000, lastSyncAt: 1_000,
    });
    assert.equal(await service.backfillPreconnect(), 0);
    const late = (await s.store.list(s.account.id, { limit: 20 })).find((m) => m.data.subject === 'Late old')!;
    assert.equal((await s.store.mark(late.id))?.data.preconnect, false);
  } finally {
    await service?.stop().catch(() => {});
    await s.close();
  }
});

test('a pass does not wait for the classification after it, and its failure is only logged', async () => {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  const logs: string[] = [];
  const s = await setup({ afterPass: () => gate, log: (line) => logs.push(line) });
  try {
    s.server.add('INBOX', raw(1));
    const pass = await s.sync.pass(s.account.id);
    assert.deepEqual([pass.fetched, pass.stored], [1, 1], 'the pass ended while the classifier still runs');
    assert.equal(logs.length, 0);
    release();
    await gate;
  } finally { await s.close(); }

  const thrown: string[] = [];
  const bad = await setup({ afterPass: () => { throw new Error('after boom'); }, log: (line) => thrown.push(line) });
  try {
    bad.server.add('INBOX', raw(1));
    assert.equal((await bad.sync.pass(bad.account.id)).stored, 1);
    assert.equal(thrown.some((line) => line.includes('after boom')), true, 'a synchronous failure is logged, not raised');
  } finally { await bad.close(); }

  const later: string[] = [];
  const rejecting = await setup({ afterPass: async () => { throw new Error('later boom'); }, log: (line) => later.push(line) });
  try {
    rejecting.server.add('INBOX', raw(1));
    assert.equal((await rejecting.sync.pass(rejecting.account.id)).stored, 1);
    await until(() => later.some((line) => line.includes('later boom')), 'the rejected after pass to be logged');
  } finally { await rejecting.close(); }
});

test('an HTML entity with a lone surrogate does not fail the account pass', async () => {
  const s = await setup();
  try {
    s.server.add('INBOX', [
      'From: Bea <bea@example.com>',
      'To: Ana <ana@example.com>',
      'Subject: Entidad',
      'Message-ID: <surrogate@example.com>',
      'Date: Mon, 28 Nov 2026 12:00:00 +0000',
      'MIME-Version: 1.0',
      'Content-Type: text/html; charset=utf-8',
      '',
      '<p>Hola &#xD83D; mundo</p>',
      '',
    ].join('\r\n'));
    const pass = await s.sync.pass(s.account.id);
    assert.equal(pass.stored, 1);
    const row = (await s.store.list(s.account.id))[0]!;
    assert.match(String(row.data.text), /\uFFFD/);
    assert.equal(/(?:[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF])/.test(String(row.data.text)), false);
  } finally { await s.close(); }
});

test('a person who says no to reading a mailbox stops its sync without opening a connection', async () => {
  const s = await setup();
  try {
    s.server.add('INBOX', raw(1));
    const access = new Access(join(s.dir, 'access.json'), 'p1');
    await access.load();
    await access.grant({ subject: { kind: 'mailbox', id: s.account.id }, actions: ['see'], decision: 'no' });
    const sync = new MailSync({
      accounts: s.accounts, store: s.store, commandTimeoutMs: 500,
      access: new MailAccess(access, 'p1'), personId: 'p1',
    });
    const pass = await sync.pass(s.account.id);
    assert.equal(pass.denied, true);
    assert.equal(pass.fetched, 0);
    assert.equal(s.server.loginCount(), 0, 'nothing was opened');
    await sync.watch(s.account.id, new AbortController().signal);
    assert.equal(sync.status(s.account.id)?.state, 'no-access');
    assert.equal(s.server.loginCount(), 0, 'the watch stops too');
  } finally { await s.close(); }
});

test('a no given between two messages stops the pass and keeps what it already read', async () => {
  const s = await setup();
  try {
    s.server.add('INBOX', raw(1));
    s.server.add('INBOX', raw(2));
    const access = new Access(join(s.dir, 'access.json'), 'p1');
    await access.load();
    let asked = false;
    const sync = new MailSync({
      accounts: s.accounts, store: s.store, commandTimeoutMs: 5_000,
      access: new MailAccess(access, 'p1'), personId: 'p1',
      parse: async (raw) => {
        const parsed = await parseMail(raw);
        if (!asked) {
          asked = true;
          await access.grant({ subject: { kind: 'mailbox', id: s.account.id }, actions: ['see'], decision: 'no' });
        }
        return parsed;
      },
    });
    const pass = await sync.pass(s.account.id);
    assert.equal(pass.denied, true, 'the pass saw the no and stopped');
    assert.equal(pass.fetched, 1, 'only the message that was already read');
    assert.equal(await s.store.count(s.account.id), 1, 'what it read is kept');
  } finally { await s.close(); }
});

test('a no given while the watcher waits in IDLE stops it, and lifting it starts the sync again', async () => {
  const s = await setup();
  try {
    s.server.add('INBOX', raw(1));
    const access = new Access(join(s.dir, 'access.json'), 'p1');
    await access.load();
    const service = new MailService({
      home: s.dir, secrets: s.secrets, principalId: 'p1', store: s.dataStore, access,
      moduleOn: () => true,
    });
    await service.start();
    await until(() => s.server.idleCount() === 1, 'the watcher to wait in IDLE');
    await access.grant({ subject: { kind: 'mailbox', id: s.account.id }, actions: ['see'], decision: 'no' });
    // The grant change is what restarts the watchers in production (Ajustes › Permisos).
    await service.restartWatches();
    await until(() => service.syncStatus(s.account.id)?.state === 'no-access', 'the watcher to stop with the no');
    const logins = s.server.loginCount();
    // Lifting it starts a new connection and brings the mail that arrived meanwhile.
    await access.clear((g) => g.subject.kind === 'mailbox');
    s.server.add('INBOX', raw(2));
    await service.restartWatches();
    await until(async () => await s.store.count(s.account.id) === 2, 'the sync to come back');
    assert.equal(s.server.loginCount() > logins, true, 'a new connection after the no was lifted');
    await service.stop();
  } finally { await s.close(); }
});
