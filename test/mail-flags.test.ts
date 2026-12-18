import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { Access } from '../src/core/access.ts';
import { guardDataStore } from '../src/core/data-store.ts';
import { ImapClient, ImapError } from '../src/core/mail/imap.ts';
import { decideFlag, localPatch, mergeServer, readFlags, storeFlag, uidSet, type MailFlag } from '../src/core/mail/flags.ts';
import { MailService } from '../src/core/mail/service.ts';
import { MailStore } from '../src/core/mail/store.ts';
import type { ShortQuestions } from '../src/core/short-question.ts';
import { SqliteDataStore } from '../src/system/data-store-sqlite.ts';
import type { Secrets } from '../src/system/secrets.ts';
import { startImapServer, type ImapServer, type ImapServerOptions } from './support/imap-server.ts';
import { tempDir } from './helpers.ts';
import { until } from './until.ts';

/**
 * Read and the star, the same in Battuta and in the account: the person's click writes `\Seen` and
 * `\Flagged`; what changes in another program comes back in the next pass (CONDSTORE or comparing
 * the window) or with IDLE; offline it waits and never undoes a newer change of the server; and
 * nothing Battuta does by itself (reading a thread, classifying, the first pass after updating)
 * writes in the account. Every write is checked against the test server's own command log.
 */
class MemorySecrets implements Secrets {
  readonly kind = 'env' as const;
  readonly values = new Map<string, string>();
  async get(name: string): Promise<string | null> { return this.values.get(name) ?? null; }
  async set(name: string, value: string): Promise<void> { this.values.set(name, value); }
  async delete(name: string): Promise<void> { this.values.delete(name); }
  async check(): Promise<{ ok: true }> { return { ok: true }; }
}

const raw = (n: number, subject = `Asunto ${n}`): string =>
  `Message-ID: <m${n}@example.com>\r\nFrom: Bea <bea@example.com>\r\nTo: ana@example.com\r\nSubject: ${subject}\r\nDate: Mon, 7 Dec 2026 10:0${n}:00 +0000\r\n\r\nCuerpo ${n}\r\n`;
const writes = (server: ImapServer): string[] => server.commands.filter((c) => c === 'UID STORE' || c === 'STORE' || c === 'SELECT' || c === 'UID MOVE' || c === 'APPEND' || c === 'EXPUNGE');
const flagsOf = (server: ImapServer, uid: number): string[] => server.mailboxes.get('INBOX')!.messages.find((m) => m.uid === uid)!.flags;

interface Made {
  dir: string;
  server: ImapServer;
  opts: ImapServerOptions;
  service: MailService;
  store: MailStore;
  accountId: string;
  published: string[];
  /** The row id of the message with this UID. */
  id(uid: number): Promise<string>;
  /**
   * «Comprobar ahora», and then the account's watch at rest again: the check stops the watch and
   * starts it anew, and that watch's own pass (with its flags read) must not fall into what the
   * next step of a test counts in the server's log.
   */
  checkNow(): Promise<void>;
  /** A new service on the same folder and store: a restart. */
  restart(): Promise<void>;
  close(): Promise<void>;
}

async function setup(o: {
  server?: Partial<ImapServerOptions>;
  messages?: Array<string[]>;
  /** Write mail.json and the store before the service starts (an earlier version's data). */
  before?: (dir: string, accountId: string, store: MailStore) => Promise<void>;
  shortQuestions?: ShortQuestions;
  /** The first pass is left to the test. */
  noWait?: boolean;
} = {}): Promise<Made> {
  const { dir, cleanup } = await tempDir();
  const opts: ImapServerOptions = { user: 'ana', password: 'secreto', readOnly: false, capability: ['IMAP4rev1'], ...o.server };
  const server = await startImapServer(opts);
  for (const [i, flags] of (o.messages ?? [[], []]).entries()) server.add('INBOX', raw(i + 1), flags);
  const rawStore = new SqliteDataStore({ file: join(dir, 'store.sqlite'), idleMs: 5_000 });
  const dataStore = guardDataStore(rawStore, { id: 'p1', name: 'Ana' });
  const store = new MailStore({ store: dataStore, person: { id: 'p1', name: 'Ana' } });
  await store.open();
  const secrets = new MemorySecrets();
  const access = new Access(join(dir, 'access.json'), 'p1');
  await access.load();
  const published: string[] = [];
  const make = (): MailService => new MailService({
    home: dir, secrets, principalId: 'p1', principalName: 'Ana', store: dataStore, access, moduleOn: () => true,
    publish: (type) => { published.push(type); },
    ...(o.shortQuestions ? { shortQuestions: o.shortQuestions } : {}),
  });
  // The account is saved first, as the person did in an earlier session, then the service starts.
  const first = make();
  await first.start();
  await first.accounts.setLimits({ perFolder: 50 });
  const account = await first.accounts.add({
    name: 'Trabajo', address: 'ana@example.com', user: 'ana', provider: 'custom',
    imap: { host: '127.0.0.1', port: server.port, tls: 'plain' }, }, 'secreto');
  await first.stop();
  await o.before?.(dir, account.id, store);
  const made: Made = {
    dir, server, opts, store, accountId: account.id, published,
    service: make(),
    async id(uid) {
      const rows = await store.list(account.id, { limit: 100 });
      const row = rows.find((r) => Number(r.data.uid) === uid);
      if (!row) throw new Error(`no row for UID ${uid}`);
      return row.id;
    },
    async checkNow() {
      await made.service.checkNowAccount(account.id);
      // The watch starts again at once, `syncing`, and is `idle` when its pass has ended.
      await until(() => made.service.syncStatus(account.id)?.state === 'idle', 'the watch at rest after the check');
    },
    async restart() {
      await made.service.stop();
      made.service = make();
      await made.service.start();
    },
    async close() {
      await made.service.stop().catch(() => {});
      await rawStore.close().catch(() => {});
      await server.close();
      await cleanup();
    },
  };
  await made.service.start();
  if (!o.noWait) {
    const n = server.mailboxes.get('INBOX')!.messages.length;
    await until(async () => (await store.list(account.id, { limit: 100 })).length >= n, 'the first window');
    // The window's flags are read after its new mail is saved: the first pass is over when the
    // account is idle again, not when the folder state has its time.
    await until(async () => (await store.state(account.id, 'INBOX'))?.lastSyncAt !== undefined, 'the first window saved');
    await until(() => made.service.syncStatus(account.id)?.state === 'idle', 'the first pass to end');
  }
  return made;
}

test('a command is built only from checked numbers and the two flags: anything else never reaches the server', async () => {
  assert.equal(uidSet([7, 1, 2, 3, 5, 6, 3]), '1:3,5:7');
  assert.equal(uidSet([42]), '42');
  for (const bad of [[0], [-1], [1.5], [Number.NaN], [2 ** 32], []]) assert.throws(() => uidSet(bad), ImapError, String(bad));
  const server = await startImapServer({ user: 'ana', password: 'secreto', readOnly: false });
  server.add('INBOX', raw(1));
  const client = await ImapClient.connect({ host: '127.0.0.1', port: server.port, secure: 'plain', user: 'ana', password: 'secreto' });
  try {
    await client.select('INBOX');
    const before = server.lines.length;
    await assert.rejects(storeFlag(client, 1, '\\Answered' as MailFlag, true), ImapError, 'a flag outside the list');
    await assert.rejects(storeFlag(client, 1, '\\Seen) UID EXPUNGE 1:* (' as MailFlag, true), ImapError, 'text in place of a flag');
    await assert.rejects(storeFlag(client, 1, '\\Deleted' as MailFlag, true), ImapError, 'the writer of marks cannot mark a mail for deletion');
    await assert.rejects(storeFlag(client, 0, '\\Seen', true), ImapError, 'a UID that is not one');
    await assert.rejects(readFlags(client, [1, Number.NaN]), ImapError, 'a malformed range');
    await assert.rejects(readFlags(client, [1], '1 (UID FLAGS)'), ImapError, 'a mod-sequence that is not digits');
    await assert.rejects(client.command('NOOP\r\nUID STORE 1 +FLAGS (\\Deleted)'), (e: unknown) => e instanceof ImapError && e.code === 'injection');
    assert.deepEqual(server.lines.slice(before), [], 'none of them reached the server');
    await storeFlag(client, 1, '\\Seen', true);
    assert.deepEqual(flagsOf(server, 1), ['\\Seen']);
    assert.deepEqual(await readFlags(client, [1]), [{ uid: 1, seen: true, flagged: false, flags: ['\\Seen'] }]);
  } finally {
    await client.logout().catch(() => {});
    await server.close();
  }
});

test('a draft: APPEND with \\Seen \\Draft says its UID with UIDPLUS', async () => {
  const server = await startImapServer({ user: 'ana', password: 'secreto', readOnly: false, uidplus: true, mailboxes: ['INBOX', 'Drafts'] });
  server.add('Drafts', raw(1));
  const client = await ImapClient.connect({ host: '127.0.0.1', port: server.port, secure: 'plain', user: 'ana', password: 'secreto' });
  try {
    const appended = await client.append('Drafts', raw(2), true);
    assert.deepEqual(appended, { uidValidity: 1, uid: 2 });
    assert.deepEqual(server.mailboxes.get('Drafts')!.messages[1]!.flags, ['\\Seen', '\\Draft']);
    assert.equal(await client.append('Drafts', raw(3), false).then((r) => r?.uid), 3, 'a UID is never given twice');
  } finally {
    await client.logout().catch(() => {});
    await server.close();
  }
  const plain = await startImapServer({ user: 'ana', password: 'secreto', readOnly: false, mailboxes: ['INBOX', 'Sent'] });
  const other = await ImapClient.connect({ host: '127.0.0.1', port: plain.port, secure: 'plain', user: 'ana', password: 'secreto' });
  try {
    assert.equal(await other.append('Sent', raw(1)), null, 'without UIDPLUS there is no UID to read');
    assert.deepEqual(plain.mailboxes.get('Sent')!.messages[0]!.flags, ['\\Seen'], 'a Sent copy keeps its one flag');
  } finally {
    await other.logout().catch(() => {});
    await plain.close();
  }
});

test('the three-way merge: the server decides without a pending change, a newer server change wins, a pending one waits', () => {
  const box = { exists: 1, flags: [], uidValidity: 1, uidNext: 2 };
  // No pending change: the server's value, and its base.
  assert.deepEqual(mergeServer({ seen: true, serverSeen: null, flagged: false, serverFlagged: null }, { seen: false, flagged: true }),
    { seen: false, serverSeen: false, flagged: true, serverFlagged: true });
  // The person's read waits for the writer while the server still has the base.
  assert.equal(mergeServer({ seen: true, serverSeen: false, seenPending: true, flagsPending: true, flagged: false, serverFlagged: false }, { seen: false, flagged: false }), null);
  // The server changed since the base: its change is newer and wins; nothing waits any more.
  assert.deepEqual(mergeServer({ seen: false, serverSeen: true, seenPending: true, flagsPending: true, flagged: false, serverFlagged: false }, { seen: false, flagged: false }),
    { serverSeen: false, seenPending: false, flagsPending: false });
  // A star the server does not keep stays here.
  assert.equal(mergeServer({ seen: false, serverSeen: false, flagged: true, serverFlagged: false, flaggedLocal: true }, { seen: false, flagged: false }), null);
  // The person's mark: pending while it differs from what the server said, not when it is put back.
  assert.deepEqual(localPatch({ seen: false, serverSeen: false }, { seen: true }), { seen: true, seenPending: true, flagsPending: true });
  assert.deepEqual(localPatch({ seen: true, serverSeen: false, seenPending: true, flagsPending: true }, { seen: false }), { seen: false, seenPending: false, flagsPending: false });
  // The writer: a server changed since the base is taken, the same value is nothing to write.
  assert.deepEqual(decideFlag('\\Seen', { local: true, base: false }, false, box), { kind: 'write', on: true });
  assert.deepEqual(decideFlag('\\Seen', { local: true, base: false }, true, box), { kind: 'take', value: true });
  assert.deepEqual(decideFlag('\\Flagged', { local: true, base: false }, false, { ...box, permanentFlags: ['\\Seen'] }), { kind: 'local', value: false });
  assert.deepEqual(decideFlag('\\Flagged', { local: true, base: false }, false, { ...box, permanentFlags: ['\\Seen', '\\*'] }), { kind: 'write', on: true });
});

test('opening marks \\Seen in the account, the star is \\Flagged both ways, and the other tab hears of it', async () => {
  const s = await setup({ server: { condstore: true } });
  try {
    const one = await s.id(1);
    assert.equal(s.published.includes('mail'), true);
    const heard = s.published.length;
    assert.equal(await s.service.markThread(one, { seen: true }), true);
    assert.equal((await s.store.mark(one))!.data.seen, true, 'Battuta marks it at once');
    assert.ok(s.published.length > heard, 'the page and the other tabs are told');
    await until(() => flagsOf(s.server, 1).includes('\\Seen'), 'the account marks it read');
    await until(async () => (await s.store.mark(one))!.data.flagsPending === false, 'nothing waits');

    await s.service.markThread(one, { flagged: true });
    await until(() => flagsOf(s.server, 1).includes('\\Flagged'), 'the star in the account');
    const view = await s.service.mailInbox('flagged');
    assert.deepEqual(view.threads.map((t) => t.id), [one], '«Destacados» lists it');
    assert.equal(view.threads[0]!.flagged, true);
    await s.service.markThread(one, { flagged: false, seen: false });
    await until(() => flagsOf(s.server, 1).length === 0, 'unstarred and unread in the account');
    assert.equal((await s.service.mailInbox('flagged')).threads.length, 0);
    assert.equal((await s.service.mailInbox('all')).unreadByAccount[s.accountId], 2, 'two unread in the account');
    assert.equal(s.server.commands.includes('EXPUNGE'), false);
  } finally { await s.close(); }
});

for (const condstore of [true, false]) {
  test(`a change made in another program comes back in the next pass (${condstore ? 'CONDSTORE' : 'comparing the window'})`, async () => {
    const s = await setup({ server: { condstore } });
    try {
      const [one, two] = [await s.id(1), await s.id(2)];
      assert.equal((await s.store.mark(one))!.data.seen, false);
      s.server.setFlags('INBOX', 1, ['\\Seen']);
      s.server.setFlags('INBOX', 2, ['\\Flagged']);
      const before = s.server.lines.length;
      await s.checkNow();
      assert.equal((await s.store.mark(one))!.data.seen, true, 'read elsewhere');
      assert.equal((await s.store.mark(two))!.data.flagged, true, 'starred elsewhere');
      const fetches = s.server.lines.slice(before).filter((l) => /FLAGS\)/.test(l));
      assert.equal(fetches.some((l) => l.includes('CHANGEDSINCE')), condstore, fetches.join(' | '));
      assert.deepEqual(writes(s.server), [], 'reading the flags writes nothing');
    } finally { await s.close(); }
  });
}

test('CONDSTORE read again in full when the epoch changes, the mod-sequence goes down or the folder says NOMODSEQ', async () => {
  const s = await setup({ server: { condstore: true } });
  try {
    const fullRead = async (): Promise<boolean> => {
      const before = s.server.lines.length;
      await s.checkNow();
      const fetches = s.server.lines.slice(before).filter((l) => /\(UID FLAGS\)/.test(l));
      return fetches.length > 0 && !fetches.some((l) => l.includes('CHANGEDSINCE'));
    };
    // Nothing changed: not even a FETCH of the flags.
    let before = s.server.lines.length;
    await s.checkNow();
    assert.equal(s.server.lines.slice(before).some((l) => /\(UID FLAGS\)/.test(l)), false, 'the same HIGHESTMODSEQ reads nothing');
    // A lower HIGHESTMODSEQ than the saved one: the server lost its count.
    s.server.setFlags('INBOX', 1, ['\\Seen']);
    await s.checkNow();
    s.server.setModSeq('INBOX', 1);
    s.server.mailboxes.get('INBOX')!.messages[1]!.flags = ['\\Flagged'];
    assert.equal(await fullRead(), true, 'mod-sequence down');
    assert.equal((await s.store.mark(await s.id(2)))!.data.flagged, true);
    // A new epoch: the window is read again, and its flags with it.
    s.server.setUidValidity('INBOX', 9);
    assert.equal(await fullRead(), true, 'new UIDVALIDITY');
    // NOMODSEQ: no CHANGEDSINCE at all.
    s.opts.noModSeq = true;
    s.server.mailboxes.get('INBOX')!.messages[0]!.flags = [];
    before = s.server.lines.length;
    assert.equal(await fullRead(), true, 'NOMODSEQ');
    assert.equal((await s.store.mark(await s.id(1)))!.data.seen, false);
    assert.deepEqual(writes(s.server), []);
  } finally { await s.close(); }
});

test('with IDLE, a flag changed elsewhere wakes a pass; its sequence number never writes a row', async () => {
  const s = await setup({ server: { capability: ['IMAP4rev1', 'IDLE'], condstore: true } });
  try {
    const two = await s.id(2);
    await until(() => s.server.idleCount() === 1, 'the account in IDLE');
    const rows = (await s.store.list(s.accountId, { limit: 10 })).length;
    // `* 2 FETCH (FLAGS (\Flagged))`: 2 is the second message, whose UID happens to be 2 too; the
    // first message changes instead, so a client that took the number for a UID would mark the wrong one.
    s.server.setFlags('INBOX', 1, ['\\Seen']);
    await until(async () => (await s.store.mark(await s.id(1)))!.data.seen === true, 'the change read in a pass');
    assert.equal((await s.store.mark(two))!.data.seen, false, 'the other message is untouched');
    assert.equal((await s.store.list(s.accountId, { limit: 10 })).length, rows, 'no row came from the notice');
    assert.deepEqual(writes(s.server), []);
  } finally { await s.close(); }
});

test('nothing Battuta does by itself marks read: a thread read, its body, the rules and the classifier', async () => {
  const short = {
    askMany: async (texts: string[], o: Parameters<ShortQuestions['askMany']>[1]) => ({
      answers: texts.map(() => ({ value: 'important' })),
      assistant: 'direct' as const, provider: 'provider', model: o.model ?? 'model',
      usage: null, costUsd: null, costSource: 'none' as const,
    }),
  } as unknown as ShortQuestions;
  const s = await setup({ shortQuestions: short });
  try {
    await s.service.accounts.setClassify({ model: 'provider/model' });
    await s.service.accounts.setCriteria('facturas');
    // A new message after the first window goes to the classifier.
    s.server.add('INBOX', raw(3, 'Factura'));
    await s.checkNow();
    const three = await s.id(3);
    await until(async () => (await s.store.mark(three))!.data.classify === 'done', 'classified');
    // A session, a routine or a flow reads through the same doors: the thread and its body.
    const thread = await s.service.mailThread(three);
    assert.ok(thread);
    assert.ok(await s.service.mailBody(three));
    assert.equal(thread!.thread.unread, true);
    assert.equal((await s.store.mark(three))!.data.seen, false, 'reading the thread leaves it unread');
    assert.deepEqual(writes(s.server), [], `no write: ${s.server.commands.join(' ')}`);
    assert.ok(s.server.lines.filter((l) => /^UID FETCH/.test(l)).every((l) => !/BODY\[/.test(l)), 'every body fetch is BODY.PEEK');
    assert.deepEqual(flagsOf(s.server, 3), []);
  } finally { await s.close(); }
});

test('an existing store and the first pass after updating: it reads, the server decides, nothing is written or waits', async () => {
  const s = await setup({ messages: [[], ['\\Seen'], ['\\Flagged']], server: { condstore: true } });
  try {
    const ids = [await s.id(1), await s.id(2), await s.id(3)];
    // An earlier version's marks: read only in Battuta, without the new fields, and no mod-sequence.
    for (const id of ids) {
      await s.store.mark(id, { seen: true, serverSeen: null, serverFlagged: null, flagged: null, seenPending: null, flaggedPending: null, flagsPending: null, flaggedLocal: null } as never);
    }
    await s.store.saveModSeq(s.accountId, 'INBOX', null);
    // The account does not answer yet: the pass the restart starts cannot read it before the list is
    // looked at (with a quick server it could, and the marks would already be the account's).
    s.opts.bye = ['SELECT', 'EXAMINE'];
    await s.restart();
    const view = await s.service.mailInbox('all');
    assert.equal(view.threads.length, 3, 'the list reads without the new fields');
    assert.equal(view.threads.every((t) => !t.unread), true, 'the marks are kept until the account answers');
    s.opts.bye = [];
    await s.checkNow();
    const marks = await Promise.all(ids.map(async (id) => (await s.store.mark(id))!.data));
    assert.deepEqual(marks.map((m) => m.seen), [false, true, false], 'read as the account has it');
    assert.deepEqual(marks.map((m) => m.flagged), [false, false, true]);
    assert.deepEqual(marks.map((m) => m.flagsPending === true), [false, false, false], 'nothing waits to be sent');
    await new Promise((r) => setTimeout(r, 50));
    assert.deepEqual(writes(s.server), [], 'not a single \\Seen sent for what was read only in Battuta');
  } finally { await s.close(); }
});

test('offline the mark waits in Battuta, survives a restart and goes when the account answers', async () => {
  const s = await setup();
  try {
    const one = await s.id(1);
    s.opts.bye = ['SELECT'];
    await s.service.markThread(one, { seen: true });
    await until(() => s.server.commands.includes('SELECT'), 'the writer tried');
    assert.equal((await s.store.mark(one))!.data.seen, true, 'read in Battuta');
    await until(async () => (await s.store.mark(one))!.data.flagsPending === true, 'and waiting');
    const tried = s.server.commands.filter((c) => c === 'SELECT').length;
    await s.restart();
    await until(() => s.server.commands.filter((c) => c === 'SELECT').length > tried, 'the restart tries what waited');
    // A pass reads the account while it still refuses writes: the server's unread does not undo the mark.
    await s.checkNow();
    assert.equal((await s.store.mark(one))!.data.seen, true, 'still read in Battuta after a pass');
    assert.equal((await s.store.mark(one))!.data.flagsPending, true, 'and still waiting');
    assert.deepEqual(flagsOf(s.server, 1), [], 'still not in the account');
    s.opts.bye = [];
    await s.checkNow();
    await until(() => flagsOf(s.server, 1).includes('\\Seen'), 'sent after the restart, once the account answers');
    await until(async () => (await s.store.mark(one))!.data.flagsPending === false, 'nothing waits');
  } finally { await s.close(); }
});

test('a mark sent late never undoes a newer change made in another program', async () => {
  const s = await setup();
  try {
    const one = await s.id(1);
    s.opts.bye = ['SELECT'];
    // Offline: the person stars it and marks it unread again after reading it here.
    await s.service.markThread(one, { flagged: true });
    await until(async () => (await s.store.mark(one))!.data.flagsPending === true, 'waiting');
    // Meanwhile, on the phone: read.
    s.server.setFlags('INBOX', 1, ['\\Seen']);
    s.opts.bye = [];
    await s.checkNow();
    await until(() => flagsOf(s.server, 1).includes('\\Flagged'), 'the star goes');
    assert.ok(flagsOf(s.server, 1).includes('\\Seen'), 'the read made elsewhere stays');
    const mark = (await s.store.mark(one))!.data;
    assert.equal(mark.seen, true, 'and Battuta takes it');
    assert.equal(mark.flagged, true);
  } finally { await s.close(); }
});

test('a server that does not keep \\Flagged: the star stays only in Battuta and the row says so', async () => {
  const s = await setup({ server: { permanentFlags: ['\\Seen', '\\Answered', '\\Deleted'] } });
  try {
    const one = await s.id(1);
    await s.service.markThread(one, { flagged: true, seen: true });
    await until(() => flagsOf(s.server, 1).includes('\\Seen'), 'read goes');
    await until(async () => (await s.store.mark(one))!.data.flaggedLocal === true, 'the star kept here');
    assert.equal(s.server.lines.some((l) => l.includes('\\Flagged')), false, 'the star is never sent');
    const row = (await s.service.mailInbox('all')).threads.find((t) => t.id === one)!;
    assert.equal(row.flagged, true);
    assert.equal(row.flaggedLocal, true, 'the row says the star is only here');
    // A pass does not take it away.
    await s.checkNow();
    assert.equal((await s.store.mark(one))!.data.flagged, true);
  } finally { await s.close(); }
});

test('an account saved with sync off by an earlier version starts as a client and touches nothing until a mark', async () => {
  const s = await setup({
    noWait: true,
    before: async (dir) => {
      const file = join(dir, 'mail.json');
      const saved = JSON.parse(await readFile(file, 'utf8'));
      saved.accounts[0].sync = false;
      await writeFile(file, JSON.stringify(saved));
    },
  });
  try {
    await until(async () => (await s.store.state(s.accountId, 'INBOX'))?.lastSyncAt !== undefined, 'the first pass');
    assert.equal(s.service.accounts.accounts().length, 1, 'it reads without an error');
    assert.deepEqual(writes(s.server), [], 'nothing written by starting');
    await s.service.markThread(await s.id(2), { seen: true });
    await until(() => flagsOf(s.server, 2).includes('\\Seen'), 'its first mark goes to the account');
  } finally { await s.close(); }
});

test('another person’s mailbox is never touched, and a removed account sends nothing it left waiting', async () => {
  const s = await setup({
    before: async (dir) => {
      const file = join(dir, 'mail.json');
      const saved = JSON.parse(await readFile(file, 'utf8'));
      saved.accounts[0].usedBy = { kind: 'person', id: 'p2' };
      await writeFile(file, JSON.stringify(saved));
    },
    noWait: true,
  });
  try {
    // Its rows, as another person's sync left them; this person's sync is refused before connecting.
    await s.store.writeBatch(s.accountId, 'INBOX', [{
      account: s.accountId, folder: 'INBOX', uid: 1, uidValidity: 1, messageId: '<m1@example.com>', inReplyTo: null, references: null,
      date: 1, receivedAt: 1, from: { name: 'Bea', address: 'bea@example.com' }, to: [], cc: [], subject: 'Uno', snippet: '',
      text: 'x', html: null, attachments: [], hasAttachments: false, size: 10, category: 'normal', notified: true,
    }], { uidValidity: 1, lastUid: 1 });
    const one = (await s.store.list(s.accountId, { limit: 5 }))[0]!.id;
    await assert.rejects(s.service.markThread(one, { seen: true }), (e: unknown) => e instanceof Error && /denied/.test(e.message));
    assert.equal((await s.store.mark(one))!.data.seen, false, 'not even Battuta’s mark');
    assert.deepEqual(writes(s.server), []);
  } finally { await s.close(); }

  const r = await setup();
  try {
    const one = await r.id(1);
    r.opts.bye = ['SELECT'];
    await r.service.markThread(one, { seen: true });
    await until(async () => (await r.store.mark(one))?.data.flagsPending === true, 'waiting');
    await r.service.removeAccount(r.accountId);
    r.opts.bye = [];
    await new Promise((resolve) => setTimeout(resolve, 50));
    assert.equal(await r.store.mark(one), null, 'its marks went with it');
    assert.equal(r.server.commands.includes('UID STORE'), false, 'and what waited was never sent');
  } finally { await r.close(); }
});

/** A row as an old POP account left it: no UID, no epoch, in a folder of its own. */
const popRow = (account: string, category: string): Parameters<MailStore['writeBatch']>[2][number] => ({
  account, folder: 'POP', uid: 0, uidValidity: 0, messageId: '<pop1@example.com>', inReplyTo: null, references: null,
  date: 5, receivedAt: 5, from: { name: 'Bea', address: 'bea@example.com' }, to: [], cc: [], subject: 'De POP', snippet: '',
  text: 'x', html: null, attachments: [], hasAttachments: false, size: 10, category, notified: true,
});

test('a row not linked to the account keeps its mark in Battuta and never fills the writer; unread leaves Spam out', async () => {
  const s = await setup();
  try {
    await s.store.writeBatch(s.accountId, 'POP', [popRow(s.accountId, 'spam')], { uidValidity: 0, lastUid: 0 });
    const pop = (await s.store.list(s.accountId, { limit: 10 })).find((r) => r.data.folder === 'POP')!.id;
    const [one, two] = [await s.id(1), await s.id(2)];
    const unread = async (): Promise<number> => (await s.service.mailInbox('all')).unreadByAccount[s.accountId]!;
    assert.equal(await unread(), 2, 'an unread row a spam rule labelled is not counted');
    await s.store.mark(two, { manualLabel: 'spam' });
    assert.equal(await unread(), 1, 'nor one labelled Spam by hand');
    await s.store.mark(one, { category: 'spam', manualLabel: 'normal' });
    assert.equal(await unread(), 1, 'a spam rule undone by hand counts again');

    await s.service.markThread(pop, { seen: true, flagged: true });
    const mark = (await s.store.mark(pop))!.data;
    assert.equal(mark.seen, true, 'read in Battuta');
    assert.equal(mark.flagged, true, 'and starred');
    assert.equal(mark.flagsPending, false, 'with nothing waiting for an account that cannot take it');
    // One left waiting before this rule: the writer ends it and goes on with the linked ones.
    await s.store.mark(pop, { flagged: false, flaggedPending: true, flagsPending: true });
    await s.service.markThread(one, { seen: true });
    await until(() => flagsOf(s.server, 1).includes('\\Seen'), 'the linked mark goes');
    await until(async () => (await s.store.mark(pop))!.data.flagsPending === false, 'the old one stops waiting');
    assert.equal((await s.store.mark(pop))!.data.flagged, false, 'and keeps its value in Battuta');
  } finally { await s.close(); }
});

test('a row of the old-mail import takes the server’s read and star like a synced one', async () => {
  const s = await setup({
    messages: [['\\Seen', '\\Flagged']],
    noWait: true,
    before: async (_dir, accountId, store) => {
      // The import read it before the sync: the same row, its origin `import`, flags not yet known.
      await store.writeBatch(accountId, 'INBOX', [{
        account: accountId, folder: 'INBOX', uid: 1, uidValidity: 1, messageId: '<m1@example.com>', inReplyTo: null, references: null,
        date: 1, receivedAt: 1, from: { name: 'Bea', address: 'bea@example.com' }, to: [], cc: [], subject: 'Asunto 1', snippet: '',
        text: 'x', html: null, attachments: [], hasAttachments: false, size: 10, category: 'normal', notified: true, origin: 'import',
      }], { uidValidity: 1, lastUid: 1 });
    },
  });
  try {
    const one = await s.id(1);
    assert.equal((await s.store.message(one))!.data.origin, 'import');
    await s.checkNow();
    const mark = (await s.store.mark(one))!.data;
    assert.equal(mark.seen, true, 'read as the account has it');
    assert.equal(mark.flagged, true, 'starred as the account has it');
    assert.deepEqual(writes(s.server), [], 'reading them writes nothing');
  } finally { await s.close(); }
});
