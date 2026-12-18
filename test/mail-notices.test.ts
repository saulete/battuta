import assert from 'node:assert/strict';
import test from 'node:test';
import { join } from 'node:path';
import { SqliteDataStore } from '../src/system/data-store-sqlite.ts';
import { guardDataStore } from '../src/core/data-store.ts';
import { MailAccounts } from '../src/core/mail/accounts.ts';
import { MailClassifier, type MailNotice } from '../src/core/mail/classify.ts';
import { MailNotices, type MailNoticeItem } from '../src/core/mail/notices.ts';
import { MailStore, type MailStoredMessage } from '../src/core/mail/store.ts';
import type { MailNoticeBatch, MailNoticeLevel } from '../src/shared/mail.ts';
import type { ShortQuestions } from '../src/core/short-question.ts';
import type { Secrets } from '../src/system/secrets.ts';
import { tempDir } from './helpers.ts';

/**
 * Avisos de correo nuevo: one notice per burst, per account and per level, with the sender and the
 * subject and never the body; `notified` is what a restart does not repeat.
 */
class MemorySecrets implements Secrets {
  readonly kind = 'env' as const;
  readonly values = new Map<string, string>();
  async get(name: string): Promise<string | null> { return this.values.get(name) ?? null; }
  async set(name: string, value: string): Promise<void> { this.values.set(name, value); }
  async delete(name: string): Promise<void> { this.values.delete(name); }
  async check(): Promise<{ ok: true }> { return { ok: true }; }
}

const message = (n: number, over: Partial<MailStoredMessage> = {}): MailStoredMessage => ({
  account: 'a1', folder: 'INBOX', uid: n, uidValidity: 1,
  messageId: `<m${n}@example.com>`, inReplyTo: null, references: null,
  date: 1_000 + n, receivedAt: 1_000 + n,
  from: { name: 'Bea', address: 'bea@example.com' }, to: [], cc: [],
  subject: `Hello ${n}`, snippet: `Line ${n} https://example.com/${n}`, text: `Body ${n}`,
  html: null, attachments: [], hasAttachments: false, size: 10,
  notified: false, category: important(n) ? 'important' : 'normal', important: important(n), classify: 'done', ...over,
});
const important = (n: number): boolean => n % 2 === 1;

async function setup() {
  const { dir, cleanup } = await tempDir();
  const secrets = new MemorySecrets();
  const accounts = new MailAccounts({ home: dir, secrets, principalId: 'p1' });
  await accounts.load();
  const raw = new SqliteDataStore({ file: join(dir, 'store.sqlite'), idleMs: 5_000 });
  const dataStore = guardDataStore(raw, { id: 'p1', name: 'Ana' });
  const store = new MailStore({ store: dataStore, person: { id: 'p1', name: 'Ana' } });
  await store.open();
  return { dir, accounts, secrets, dataStore, store, async close() { await raw.close().catch(() => {}); await cleanup(); } };
}

/** A clock and its timers, moved by hand: the window of a burst never makes a test sleep. */
function clock() {
  let now = 0;
  const timers: { at: number; fn: () => void; cancelled: boolean }[] = [];
  return {
    now: () => now,
    schedule: (fn: () => void, ms: number) => {
      const one = { at: now + ms, fn, cancelled: false };
      timers.push(one);
      return () => { one.cancelled = true; };
    },
    advance(ms: number) {
      now += ms;
      for (const one of timers) {
        if (one.cancelled || one.at > now) continue;
        one.cancelled = true;
        one.fn();
      }
    },
    pending: () => timers.filter((one) => !one.cancelled).length,
  };
}

const itemOf = (n: number, account = 'a1', important = true): MailNoticeItem => ({
  account, message: `m${n}`, from: `Bea <bea@example.com>`, subject: `Hello ${n}`, important, at: n,
});

test('thirty important in a minute is one notice; a second burst after the window is another', () => {
  const c = clock();
  const published: MailNoticeBatch[] = [];
  const notices = new MailNotices({
    level: () => 'important', publish: (_type, data) => published.push(data),
    now: c.now, schedule: c.schedule, gapMs: 8_000, maxMs: 60_000,
  });
  for (let n = 1; n <= 30; n++) {
    notices.add(itemOf(n));
    c.advance(2_000);
  }
  assert.equal(published.length, 1, 'the burst is still one notice after sixty seconds');
  assert.equal(published[0]!.count, 30);
  assert.equal(published[0]!.kind, 'important');
  assert.equal(published[0]!.subject, 'Hello 30', 'the newest sender and subject are the face');
  // A quiet period closes the next burst on its own.
  notices.add(itemOf(31));
  c.advance(8_000);
  assert.equal(published.length, 2);
  assert.equal(published[1]!.count, 1);
});

test('each account follows its level: none never notifies, all takes the normals too, important only the important ones', () => {
  const c = clock();
  const published: MailNoticeBatch[] = [];
  const levels: Record<string, MailNoticeLevel> = { none: 'none', all: 'all', important: 'important' };
  const notices = new MailNotices({
    level: (id) => levels[id] ?? 'important', publish: (_type, data) => published.push(data),
    now: c.now, schedule: c.schedule, gapMs: 8_000, maxMs: 60_000,
  });
  notices.add(itemOf(1, 'none', true));
  notices.add(itemOf(2, 'all', true));
  notices.add(itemOf(3, 'all', false));
  notices.add(itemOf(4, 'important', true));
  notices.add(itemOf(5, 'important', false));
  c.advance(60_000);
  assert.deepEqual(published.map((b) => [b.account, b.count, b.kind]).sort(), [['all', 2, 'new'], ['important', 1, 'important']]);
});

test('the batch carries the sender, the subject and the count: never a line of the body', () => {
  const c = clock();
  const published: MailNoticeBatch[] = [];
  const notices = new MailNotices({ level: () => 'important', publish: (_type, data) => published.push(data), now: c.now, schedule: c.schedule, gapMs: 8_000 });
  notices.add(itemOf(1));
  c.advance(8_000);
  assert.deepEqual(Object.keys(published[0]!).sort(), ['account', 'at', 'count', 'from', 'kind', 'message', 'subject']);
  assert.equal(JSON.stringify(published[0]).includes('https://example.com'), false);
});

test('with no tab listening the system notification says sender and subject, or how many', () => {
  const c = clock();
  const shown: Array<[string, string]> = [];
  const notices = new MailNotices({
    level: () => 'important', publish: () => { throw new Error('no tab: the native one is the way'); },
    notify: (title, body) => shown.push([title, body]),
    hasTabs: () => false,
    text: (key, vars) => (key === 'mail.noticeManyImportant' ? `${vars.n} importantes` : `${vars.n} nuevos`),
    now: c.now, schedule: c.schedule, gapMs: 8_000,
  });
  notices.add(itemOf(1));
  notices.add(itemOf(2));
  c.advance(8_000);
  assert.deepEqual(shown, [['2 importantes', 'Bea <bea@example.com> — Hello 2']]);
  // With a tab, the event is what goes and the system's notification stays quiet.
  const published: MailNoticeBatch[] = [];
  const second = new MailNotices({
    level: () => 'important', publish: (_type, data) => published.push(data),
    notify: () => { throw new Error('a tab is listening'); }, hasTabs: () => true,
    now: c.now, schedule: c.schedule, gapMs: 8_000,
  });
  second.add(itemOf(3));
  c.advance(8_000);
  assert.equal(published.length, 1);
});

test('the classifier notices important mail once, and a restart does not repeat it', async () => {
  const s = await setup();
  try {
    await s.store.writeBatch('a1', 'INBOX', [message(1), message(3)], { uidValidity: 1, lastUid: 3, baselineAt: 1, lastSyncAt: 1 });
    const noticeOf = (): { notices: MailNotice[]; classifier: MailClassifier } => {
      const notices: MailNotice[] = [];
      const classifier = new MailClassifier({
        accounts: s.accounts, store: s.store,
        publish: (_type, n) => notices.push(n),
      });
      return { notices, classifier };
    };
    const first = noticeOf();
    const result = await first.classifier.run();
    assert.equal(result.noticed, 2);
    assert.deepEqual(first.notices.map((n) => n.subject), ['Hello 3', 'Hello 1']);
    // A restart reads the same store: the marks are notified, so nothing rings twice.
    const again = noticeOf();
    await again.classifier.run();
    assert.equal(again.notices.length, 0, 'a restart does not repeat what was already given');
  } finally { await s.close(); }
});

test('a «Ninguno» account is not noticed but its important mail still gets its reply offer', async () => {
  const s = await setup();
  try {
    const account = await s.accounts.add({
      name: 'Casa', address: 'ana@example.com', user: 'ana', provider: 'custom',
      imap: { host: '127.0.0.1', port: 1, tls: 'plain' }, notices: 'none',
    }, 'secreto');
    await s.store.writeBatch(account.id, 'INBOX', [
      { ...message(1, { account: account.id }), important: true },
    ], { uidValidity: 1, lastUid: 1, baselineAt: 1, lastSyncAt: 1 });
    const notices: MailNotice[] = [];
    const offered: string[] = [];
    const classifier = new MailClassifier({
      accounts: s.accounts, store: s.store,
      publish: (_type, n) => notices.push(n),
      onImportant: (_account, id) => { offered.push(id); },
    });
    await classifier.run();
    assert.equal(notices.length, 0, 'the account asked for no notices');
    assert.equal(offered.length, 1, 'the supervised reply is a different switch');
  } finally { await s.close(); }
});

test('a manual important, a Sent copy and a «gracias» get no reply offer; the one that may be answered does', async () => {
  const s = await setup();
  try {
    const account = await s.accounts.add({
      name: 'Casa', address: 'ana@example.com', user: 'ana', provider: 'custom',
      imap: { host: '127.0.0.1', port: 1, tls: 'plain' },
    }, 'secreto');
    await s.store.writeBatch(account.id, 'INBOX', [
      message(1, { account: account.id, important: true }),
      message(5, { account: account.id, important: true, subject: 'Re: presupuesto', text: 'Gracias', snippet: 'Gracias' }),
      message(7, { account: account.id, important: true, subject: '¿Qué día empezamos?', text: 'Una pregunta.', snippet: 'Una pregunta.' }),
    ], { uidValidity: 1, lastUid: 7, baselineAt: 1, lastSyncAt: 1 });
    await s.store.writeBatch(account.id, 'Sent', [
      message(3, { account: account.id, folder: 'Sent', sentFolder: true, important: true }),
    ], { uidValidity: 1, lastUid: 3, baselineAt: 1, lastSyncAt: 1 });
    const rows = await s.store.list(account.id, { limit: 10 });
    const idOf = (uid: number): string => rows.find((r) => Number(r.data.uid) === uid)!.id;
    await s.store.mark(idOf(1), { manual: true });

    const offered: string[] = [];
    const notices: MailNotice[] = [];
    const classifier = new MailClassifier({
      accounts: s.accounts, store: s.store,
      publish: (_type, n) => notices.push(n),
      onImportant: (_account, id) => { offered.push(id); },
    });
    await classifier.run();
    assert.deepEqual(offered, [idOf(7)], 'only the important one that is neither manual, Sent nor a «gracias»');
    assert.deepEqual(notices.map((n) => n.subject), ['¿Qué día empezamos?']);
  } finally { await s.close(); }
});

test('a «Todos» account notices its normal mail too, and an unverified or blocked sender never does', async () => {
  const s = await setup();
  try {
    const account = await s.accounts.add({
      name: 'Todo', address: 'ana@example.com', user: 'ana', provider: 'custom',
      imap: { host: '127.0.0.1', port: 1, tls: 'plain' }, notices: 'all',
    }, 'secreto');
    await s.accounts.setRules({ blockedSenders: [{ value: 'spam.example', kind: 'domain' }] });
    await s.store.writeBatch(account.id, 'INBOX', [
      message(1, { account: account.id, important: false, category: 'normal' }),
      message(3, { account: account.id, important: false, category: 'blocked', from: { name: 'X', address: 'x@spam.example' } }),
      message(5, { account: account.id, important: false, category: 'auth' }),
    ], { uidValidity: 1, lastUid: 5, baselineAt: 1, lastSyncAt: 1 });
    const notices: MailNotice[] = [];
    const classifier = new MailClassifier({
      accounts: s.accounts, store: s.store,
      shortQuestions: { askMany: async (texts: string[], o: Parameters<ShortQuestions['askMany']>[1]) => ({ answers: texts.map(() => ({ value: 'normal' })), assistant: 'direct' as const, provider: 'p', model: o.model ?? 'm', usage: null, costUsd: null, costSource: 'none' as const }) } as unknown as ShortQuestions,
      publish: (_type, n) => notices.push(n),
    });
    await classifier.run();
    assert.deepEqual(notices.map((n) => n.subject), ['Hello 1'], 'the blocked and unverified ones never notify');
  } finally { await s.close(); }
});
