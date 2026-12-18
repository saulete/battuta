import assert from 'node:assert/strict';
import test from 'node:test';
import { join } from 'node:path';
import { SqliteDataStore } from '../src/system/data-store-sqlite.ts';
import { guardDataStore } from '../src/core/data-store.ts';
import { MailAccounts } from '../src/core/mail/accounts.ts';
import { MailClassifier, type MailNotice } from '../src/core/mail/classify.ts';
import { MailStore, type MailStoredMessage } from '../src/core/mail/store.ts';
import { MailMoves } from '../src/core/mail/moves.ts';
import { MailService } from '../src/core/mail/service.ts';
import { ShortQuestionError, type ShortQuestions } from '../src/core/short-question.ts';
import type { Secrets } from '../src/system/secrets.ts';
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

const message = (n: number, over: Partial<MailStoredMessage> = {}): MailStoredMessage => ({
  account: 'a1', folder: 'INBOX', uid: n, uidValidity: 1,
  messageId: `<m${n}@example.com>`, inReplyTo: null, references: null,
  date: 1_000 + n, receivedAt: 1_000 + n,
  from: { name: 'Bea', address: 'bea@example.com' }, to: [], cc: [],
  subject: `Hello ${n}`, snippet: `Line ${n} https://example.com/${n}`, text: `Body ${n}`,
  html: null, attachments: [], hasAttachments: false, size: 10,
  notified: false, category: 'normal', classify: 'pending', ...over,
});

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

function fake(ask: (texts: string[], o: Parameters<ShortQuestions['askMany']>[1]) => Promise<string[]>): ShortQuestions {
  return {
    askMany: async (texts: string[], o: Parameters<ShortQuestions['askMany']>[1]) => ({
      answers: (await ask(texts, o)).map((value) => ({ value })),
      assistant: 'direct', provider: 'provider', model: o.model ?? 'model', usage: null, costUsd: null, costSource: 'none',
    }),
  } as unknown as ShortQuestions;
}

test('no model and no criteria: the pending are skipped and a correction important still notices', async () => {
  const s = await setup();
  try {
    await s.accounts.setClassify({ model: null });
    await s.accounts.setCriteria('');
    await s.store.writeBatch('a1', 'INBOX', [
      message(1),
      message(2, { category: 'important', important: true, classify: 'done', snippet: 'Paga https://evil.example/x hoy' }),
    ], { uidValidity: 1, lastUid: 2, baselineAt: 1, lastSyncAt: 1 });
    let called = 0;
    const notices: MailNotice[] = [];
    const classifier = new MailClassifier({
      accounts: s.accounts, store: s.store,
      shortQuestions: fake(async () => { called++; return ['normal']; }),
      publish: (_type, n) => notices.push(n),
    });
    const r = await classifier.run();
    assert.equal(called, 0, 'the default model is never called');
    assert.equal(r.pending, 1);
    assert.equal(r.skipped, 1);
    assert.equal(r.noticed, 1);
    assert.equal((await s.store.pending())[0]?.mark.data.classify, undefined);
    assert.equal(notices.length, 1);
    assert.equal(notices[0]!.from, 'Bea <bea@example.com>');
    assert.equal(notices[0]!.subject, 'Hello 2');
    assert.equal('line' in notices[0]!, false, 'the body, even one line of it, never goes with a notice');
    assert.equal('text' in notices[0]!, false);
    const again = await classifier.run();
    assert.equal(again.noticed, 0, 'a notice is not repeated');
  } finally { await s.close(); }
});

test('the chosen model gets the criteria and moves the answers to the marks and the notice', async () => {
  const s = await setup();
  try {
    await s.accounts.setClassify({ model: 'provider/model', budget: { maxTokens: 50_000 } });
    await s.accounts.setCriteria('facturas y plazos');
    await s.store.writeBatch('a1', 'INBOX', [message(1), message(2)], { uidValidity: 1, lastUid: 2, baselineAt: 1, lastSyncAt: 1 });
    const calls: Array<Parameters<ShortQuestions['askMany']>[1]> = [];
    const notices: MailNotice[] = [];
    const classifier = new MailClassifier({
      accounts: s.accounts, store: s.store,
      shortQuestions: fake(async (texts, o) => { calls.push(o); return texts.map((t) => t.includes('Body 2') ? 'important' : 'normal'); }),
      publish: (_type, n) => notices.push(n),
    });
    const r = await classifier.run();
    assert.equal(r.done, 2);
    assert.equal(calls.length, 1);
    assert.equal(calls[0]!.model, 'provider/model');
    assert.equal(calls[0]!.budget.caller, 'mail');
    assert.equal(calls[0]!.budget.maxTokens, 50_000);
    const shape = calls[0]!.shape;
    assert.equal(shape.kind, 'choice');
    assert.deepEqual(shape.kind === 'choice' ? shape.options : [], ['important', 'normal', 'doubtful']);
    assert.match(calls[0]!.instructions, /facturas y plazos/);
    const marks = await s.store.marks('a1');
    const byMessage = new Map(marks.map((m) => [m.data.message, m.data]));
    assert.equal(byMessage.get(marks.find((m) => String(m.data.message))!.id)?.classify, 'done');
    assert.equal(marks.some((m) => m.data.important === true && m.data.category === 'important'), true);
    assert.equal(notices.length, 1);
    assert.equal(notices[0]!.subject, 'Hello 2');
  } finally { await s.close(); }
});

test('the model receives the account and whether the person was in To or Cc', async () => {
  const s = await setup();
  try {
    const account = await s.accounts.add({
      name: 'Trabajo', address: 'ana@example.com', user: 'ana', provider: 'custom',
      imap: { host: '127.0.0.1', port: 1, tls: 'plain' }, aliases: ['ventas@example.com'],
    }, 'secret');
    await s.accounts.setClassify({ model: 'provider/model' });
    await s.accounts.setCriteria('clientes que me escriben a mí');
    await s.store.writeBatch(account.id, 'INBOX', [
      message(1, { account: account.id, to: [{ name: null, address: 'ana@example.com' }] }),
      message(2, { account: account.id, cc: [{ name: null, address: 'ana@example.com' }] }),
      message(3, { account: account.id }),
      message(4, { account: account.id, to: [{ name: null, address: 'ana+facturas@example.com' }] }),
      message(5, { account: account.id, to: [{ name: null, address: 'ventas@example.com' }] }),
    ], { uidValidity: 1, lastUid: 5, baselineAt: 1, lastSyncAt: 1 });
    let texts: string[] = [];
    const classifier = new MailClassifier({
      accounts: s.accounts, store: s.store,
      shortQuestions: fake(async (t) => { texts = t; return t.map(() => 'normal'); }),
    });
    await classifier.run();
    assert.equal(texts.length, 5);
    assert.match(texts[0]!, /Account: Trabajo <ana@example\.com>/);
    assert.match(texts[0]!, /Delivery: to you/);
    assert.match(texts[1]!, /Delivery: in copy \(Cc\)/);
    assert.match(texts[2]!, /Delivery: not in To or Cc/);
    assert.match(texts[3]!, /Delivery: to you/, 'a plus address is the same person');
    assert.match(texts[4]!, /Delivery: to you/, 'an alias of the account is the person too');
    assert.match(texts[0]!, /Subject: Hello 1/);
  } finally { await s.close(); }
});

test('a service notice from a no-reply reaches the model like any other message', async () => {
  const s = await setup();
  try {
    await s.accounts.setClassify({ model: 'provider/model' });
    await s.accounts.setCriteria('facturas y plazos');
    await s.store.writeBatch('a1', 'INBOX', [
      message(1, {
        category: 'notice', classify: 'pending', notified: false,
        from: { name: 'Facturación', address: 'no-reply@example.com' }, subject: 'Factura de noviembre',
      }),
    ], { uidValidity: 1, lastUid: 1, baselineAt: 1, lastSyncAt: 1 });
    let texts: string[] = [];
    const notices: MailNotice[] = [];
    const classifier = new MailClassifier({
      accounts: s.accounts, store: s.store,
      shortQuestions: fake(async (t) => { texts = t; return ['important']; }),
      publish: (_type, n) => notices.push(n),
    });
    const r = await classifier.run();
    assert.equal(texts.length, 1);
    assert.match(texts[0]!, /From: Facturación <no-reply@example\.com>/);
    assert.equal(r.done, 1);
    assert.equal(notices.length, 1);
    const mark = (await s.store.marks('a1'))[0]!;
    assert.equal(mark.data.category, 'important');
    assert.equal(mark.data.important, true);
    assert.equal(mark.data.classify, 'done');
    assert.equal(mark.data.model, 'provider/model');
  } finally { await s.close(); }
});

test('the batches keep twenty texts and 32,000 characters at most', async () => {
  const s = await setup();
  try {
    await s.accounts.setClassify({ model: 'provider/model' });
    await s.accounts.setCriteria('money');
    const many = Array.from({ length: 25 }, (_, i) => message(i + 1, { text: 'x'.repeat(2_000) }));
    await s.store.writeBatch('a1', 'INBOX', many, { uidValidity: 1, lastUid: 25, baselineAt: 1, lastSyncAt: 1 });
    const sizes: string[][] = [];
    const classifier = new MailClassifier({
      accounts: s.accounts, store: s.store,
      shortQuestions: fake(async (texts) => { sizes.push(texts); return texts.map(() => 'normal'); }),
    });
    const r = await classifier.run();
    assert.equal(r.done, 25);
    assert.equal(sizes.length, 2, 'the character cap splits the batch');
    assert.equal(sizes.every((g) => g.length <= 20), true, 'twenty at most');
    assert.equal(sizes.reduce((a, g) => a + g.length, 0), 25);
    // Each text is over 2,000 characters with its headers: fifteen fit in 32,000 and sixteen do not.
    assert.deepEqual(sizes.map((g) => g.length), [15, 10]);
    assert.equal((await s.store.pending()).length, 0);
  } finally { await s.close(); }
});

test('a permanent failure waits in the block, a transient one retries, and bad-answer uses isolate', async () => {
  const s = await setup();
  try {
    await s.accounts.setClassify({ model: 'provider/model' });
    await s.accounts.setCriteria('money');
    await s.store.writeBatch('a1', 'INBOX', [message(1)], { uidValidity: 1, lastUid: 1, baselineAt: 1, lastSyncAt: 1 });
    const permanent = new MailClassifier({
      accounts: s.accounts, store: s.store,
      shortQuestions: fake(async () => { throw new ShortQuestionError('no-key'); }),
    });
    assert.equal((await permanent.run()).skipped, 1);
    assert.equal((await s.store.pending()).length, 0);
    assert.equal(permanent.error(), 'no-key');

    await s.store.writeBatch('a1', 'INBOX', [message(2)], { uidValidity: 1, lastUid: 2, baselineAt: 1, lastSyncAt: 1 });
    const transient = new MailClassifier({
      accounts: s.accounts, store: s.store,
      shortQuestions: fake(async () => { throw new ShortQuestionError('timeout'); }),
    });
    assert.equal((await transient.run()).pending, 1);
    assert.equal((await s.store.pending(Date.now() + 120_000)).length, 1, 'a transient failure stays pending with a later retry');
    assert.equal(transient.error(), 'timeout');

    await s.store.writeBatch('a1', 'INBOX', [message(3)], { uidValidity: 1, lastUid: 3, baselineAt: 1, lastSyncAt: 1 });
    let calls = 0;
    const retry = new MailClassifier({
      accounts: s.accounts, store: s.store,
      shortQuestions: fake(async (texts, o) => {
        calls++;
        if (calls === 1) throw new ShortQuestionError('bad-answer');
        assert.equal(o.isolate, true);
        return texts.map(() => 'normal');
      }),
    });
    const r = await retry.run();
    assert.equal(calls, 2);
    assert.equal(r.done >= 1, true);
  } finally { await s.close(); }
});

test('no criteria means rules only even with a model', async () => {
  const s = await setup();
  try {
    await s.accounts.setClassify({ model: 'provider/model' });
    await s.accounts.setCriteria('');
    await s.store.writeBatch('a1', 'INBOX', [message(1)], { uidValidity: 1, lastUid: 1, baselineAt: 1, lastSyncAt: 1 });
    let called = 0;
    const classifier = new MailClassifier({
      accounts: s.accounts, store: s.store,
      shortQuestions: fake(async () => { called++; return ['normal']; }),
    });
    await classifier.run();
    assert.equal(called, 0);
    assert.equal((await s.store.pending()).length, 0);
  } finally { await s.close(); }
});

test('how much doubt the person asks for changes the sentence, not the choices', async () => {
  const s = await setup();
  try {
    assert.equal(s.accounts.classify().ask, 'normal', 'Normal is the default');
    assert.equal(s.accounts.classify().reviewDays, 14, 'fourteen days is the default');
    await s.accounts.setClassify({ model: 'provider/model', ask: 'much' });
    await s.accounts.setCriteria('money');
    await s.store.writeBatch('a1', 'INBOX', [message(1)], { uidValidity: 1, lastUid: 1, baselineAt: 1, lastSyncAt: 1 });
    const seen: Array<Parameters<ShortQuestions['askMany']>[1]> = [];
    const classifier = new MailClassifier({
      accounts: s.accounts, store: s.store,
      shortQuestions: fake(async (texts, o) => { seen.push(o); return texts.map(() => 'normal'); }),
    });
    await classifier.run();
    assert.match(seen[0]!.instructions, /When the criteria do not settle the message and it could matter to the person, choose "doubtful"/);
    assert.deepEqual(seen[0]!.shape.kind === 'choice' ? seen[0]!.shape.options : [], ['important', 'normal', 'doubtful']);

    await s.accounts.setClassify({ ask: 'little' });
    await s.store.writeBatch('a1', 'INBOX', [message(2)], { uidValidity: 1, lastUid: 2, baselineAt: 1, lastSyncAt: 1 });
    await classifier.run();
    assert.match(seen[1]!.instructions, /only when the criteria really cannot settle the message and it could matter to the person/);
  } finally { await s.close(); }
});

test('a doubtful answer waits in review, without a notice and without a draft', async () => {
  const s = await setup();
  try {
    await s.accounts.setClassify({ model: 'provider/model' });
    await s.accounts.setCriteria('money');
    await s.store.writeBatch('a1', 'INBOX', [message(1)], { uidValidity: 1, lastUid: 1, baselineAt: 1, lastSyncAt: 1 });
    const notices: MailNotice[] = [];
    let offered = 0;
    const classifier = new MailClassifier({
      accounts: s.accounts, store: s.store,
      shortQuestions: fake(async (texts) => texts.map(() => 'doubtful')),
      publish: (_type, n) => notices.push(n),
      onImportant: () => { offered++; },
    });
    const r = await classifier.run();
    assert.equal(r.done, 1);
    assert.equal(notices.length, 0, 'a doubtful message does not ring the bell');
    assert.equal(offered, 0, 'and no reply draft is offered');
    const mark = (await s.store.marks('a1'))[0]!;
    assert.equal(mark.data.category, 'review');
    assert.equal(mark.data.important, false);
    assert.equal(mark.data.reason, 'doubtful');
    assert.equal(mark.data.classify, 'done');
    const rows = await s.store.list('a1', { limit: 10 });
    assert.equal((await s.store.message(rows[0]!.id))?.data.notified, true, 'it is treated: it never waits for a notice');
    assert.equal((await s.store.pending()).length, 0);
  } finally { await s.close(); }
});

test('the old mail never enters «Por revisar»: a doubt goes to Normal and a spent budget reopens the offer', async () => {
  const s = await setup();
  try {
    await s.accounts.setClassify({ model: 'provider/model' });
    await s.accounts.setCriteria('money');
    await s.store.writeBatch('a1', 'INBOX', [
      message(1, { preconnect: true, classify: 'skipped' }),
      message(2, { preconnect: true, classify: 'skipped' }),
    ], { uidValidity: 1, lastUid: 2, baselineAt: 1, lastSyncAt: 1 });
    await s.store.preparePrevious();
    assert.equal((await s.store.previousStats()).count, 0, 'while pending it is not offered again');

    const doubt = new MailClassifier({
      accounts: s.accounts, store: s.store,
      shortQuestions: fake(async (texts) => texts.map(() => 'doubtful')),
    });
    await doubt.run();
    const marks = await s.store.marks('a1');
    const byMessage = new Map(marks.map((m) => [m.data.message, m.data]));
    assert.equal([...byMessage.values()].every((m) => m.category === 'normal' && m.classify === 'done'), true);
    assert.equal([...byMessage.values()].every((m) => m.reason === 'doubtful'), true, 'it says the model was not sure');
    assert.equal(marks.some((m) => m.data.category === 'review'), false, 'the old mail never waits in review');

    await s.store.writeBatch('a1', 'INBOX', [message(3, { preconnect: true, classify: 'skipped' })], { uidValidity: 1, lastUid: 3, baselineAt: 1, lastSyncAt: 1 });
    await s.store.preparePrevious();
    const spent = new MailClassifier({
      accounts: s.accounts, store: s.store,
      shortQuestions: fake(async () => { throw new ShortQuestionError('budget', 'tokens'); }),
    });
    await spent.run();
    assert.equal((await s.store.previousStats()).count, 1, 'the cap spent gives the offer back instead of a review row');
  } finally { await s.close(); }
});

test('an old message that cannot be classified does not return to the offer forever', async () => {
  const s = await setup();
  try {
    await s.accounts.setClassify({ model: 'provider/model' });
    await s.accounts.setCriteria('money');
    await s.store.writeBatch('a1', 'INBOX', [
      message(1, { preconnect: true, classify: 'skipped' }),
    ], { uidValidity: 1, lastUid: 1, baselineAt: 1, lastSyncAt: 1 });
    await s.store.preparePrevious();
    const classifier = new MailClassifier({
      accounts: s.accounts, store: s.store,
      shortQuestions: fake(async () => { throw new ShortQuestionError('bad-answer'); }),
    });
    await classifier.run();
    const mark = (await s.store.marks('a1'))[0]!;
    assert.equal(mark.data.category, 'normal');
    assert.equal(mark.data.classify, 'done');
    assert.equal(mark.data.reason, 'failed');
    assert.equal((await s.store.previousStats()).count, 0, 'it is not paid for again on every click');
  } finally { await s.close(); }
});

test('a day without budget leaves the new mail in review, with its own reason', async () => {
  const s = await setup();
  try {
    await s.accounts.setClassify({ model: 'provider/model' });
    await s.accounts.setCriteria('money');
    await s.store.writeBatch('a1', 'INBOX', [message(1)], { uidValidity: 1, lastUid: 1, baselineAt: 1, lastSyncAt: 1 });
    const notices: MailNotice[] = [];
    let offered = 0;
    const classifier = new MailClassifier({
      accounts: s.accounts, store: s.store,
      shortQuestions: fake(async () => { throw new ShortQuestionError('budget', 'tokens'); }),
      publish: (_type, n) => notices.push(n),
      onImportant: () => { offered++; },
    });
    const r = await classifier.run();
    assert.equal(r.skipped, 1);
    assert.equal(notices.length, 0);
    assert.equal(offered, 0);
    const mark = (await s.store.marks('a1'))[0]!;
    assert.equal(mark.data.category, 'review');
    assert.equal(mark.data.reason, 'budget');
    assert.equal(mark.data.classify, 'pending');
    assert.ok(Number(mark.data.retryAt) > Date.now(), 'it is tried again after the cap window');
    assert.equal((await s.store.pending()).length, 0, 'not before its time');
    assert.equal((await s.store.pending(Number(mark.data.retryAt))).length, 1, 'and then it comes back');
  } finally { await s.close(); }
});

test('the old-mail offer pages past the first thousand instead of forgetting the rest', async () => {
  const s = await setup();
  try {
    const rows = Array.from({ length: 1_005 }, (_, i) => message(i + 1, {
      preconnect: true, classify: 'skipped', text: 'x'.repeat(10),
    }));
    for (let at = 0; at < rows.length; at += 20) {
      await s.store.writeBatch('a1', 'INBOX', rows.slice(at, at + 20), { uidValidity: 1, lastUid: Math.min(1_005, at + 20), baselineAt: 1, lastSyncAt: 1 });
    }
    const first = await s.store.previousStats();
    assert.deepEqual([first.count, first.total, first.textLength], [1_000, 1_005, 10_000]);
    assert.equal(await s.store.preparePrevious(), 1_000);
    const queued = await s.store.pending(Date.now(), 1_000);
    await s.store.markMany(queued.map((item) => ({
      id: item.message.id, data: { category: 'normal', classify: 'done' },
    })));
    const rest = await s.store.previousStats();
    assert.deepEqual([rest.count, rest.total], [5, 5], 'the next page is still offered');
  } finally { await s.close(); }
});

test('the review clock starts when the mail enters the block, not on the server date', async () => {
  const s = await setup();
  try {
    await s.accounts.setClassify({ model: 'provider/model' });
    await s.accounts.setCriteria('money');
    await s.store.writeBatch('a1', 'INBOX', [
      message(1, { receivedAt: Date.now() - 20 * 86_400_000 }),
    ], { uidValidity: 1, lastUid: 1, baselineAt: 1, lastSyncAt: 1 });
    const classifier = new MailClassifier({
      accounts: s.accounts, store: s.store,
      shortQuestions: fake(async (texts) => texts.map(() => 'doubtful')),
    });
    await classifier.run();
    const mark = (await s.store.marks('a1'))[0]!;
    assert.equal(mark.data.category, 'review');
    assert.ok(Number(mark.data.reviewAt) > Date.now() - 60_000, 'the block clock is today');
    assert.equal(await s.store.expireReview(14), 0, 'twenty days old on the server, one minute in the block');
    await s.store.mark(mark.id, { manual: true, manualLabel: 'normal', reviewAt: Date.now() - 20 * 86_400_000 });
    assert.equal(await s.store.expireReview(14), 0, 'a row moved by hand does not expire');

    // A mark written before this field existed falls back to the message date.
    await s.store.writeBatch('a1', 'INBOX', [
      message(2, { category: 'review', reason: 'doubtful', classify: 'done', receivedAt: Date.now() - 20 * 86_400_000 }),
    ], { uidValidity: 1, lastUid: 2, baselineAt: 1, lastSyncAt: 1 });
    assert.equal(await s.store.expireReview(14), 1, 'the old mark still expires');
  } finally { await s.close(); }
});

test('a model failure waits in the block: a missing key with its reason, a transient one retrying', async () => {
  const s = await setup();
  try {
    await s.accounts.setClassify({ model: 'provider/model' });
    await s.accounts.setCriteria('money');
    await s.store.writeBatch('a1', 'INBOX', [message(1)], { uidValidity: 1, lastUid: 1, baselineAt: 1, lastSyncAt: 1 });
    const classifier = new MailClassifier({
      accounts: s.accounts, store: s.store,
      shortQuestions: fake(async () => { throw new ShortQuestionError('no-key'); }),
    });
    const r = await classifier.run();
    assert.equal(r.skipped, 1);
    const mark = (await s.store.marks('a1'))[0]!;
    assert.equal(mark.data.category, 'review');
    assert.equal(mark.data.reason, 'key');
    assert.equal(mark.data.classify, 'done');
    assert.equal((await s.store.pending()).length, 0, 'a missing key does not queue by itself');
    assert.equal((await s.store.list('a1'))[0]!.data.notified, true, 'it does not ring the bell');
    const retry = new MailClassifier({
      accounts: s.accounts, store: s.store,
      shortQuestions: fake(async () => { throw new ShortQuestionError('provider'); }),
    });
    // A second message with a provider failure is in the block while it retries.
    await s.store.writeBatch('a1', 'INBOX', [message(2)], { uidValidity: 1, lastUid: 2, baselineAt: 1, lastSyncAt: 1 });
    const again = await retry.run();
    assert.equal(again.skipped, 0);
    const retried = (await s.store.marks('a1')).find((m) => m.data.message !== mark.data.message)!;
    assert.equal(retried.data.category, 'review');
    assert.equal(retried.data.reason, 'failed');
    assert.equal(retried.data.classify, 'pending');
    assert.ok(Number(retried.data.retryAt) > Date.now());
  } finally { await s.close(); }
});

test('a model without a known price has its own reason, not the day cap', async () => {
  const s = await setup();
  try {
    await s.accounts.setClassify({ model: 'provider/model', budget: { maxTokens: 20_000, maxUsd: 1 } });
    await s.accounts.setCriteria('money');
    await s.store.writeBatch('a1', 'INBOX', [message(1)], { uidValidity: 1, lastUid: 1, baselineAt: 1, lastSyncAt: 1 });
    const classifier = new MailClassifier({
      accounts: s.accounts, store: s.store,
      shortQuestions: fake(async () => { throw new ShortQuestionError('budget-unpriced', 'price'); }),
    });
    await classifier.run();
    const mark = (await s.store.marks('a1'))[0]!;
    assert.equal(mark.data.category, 'review');
    assert.equal(mark.data.reason, 'unpriced');
    assert.equal(mark.data.classify, 'done');
    assert.equal((await s.store.pending()).length, 0, 'a missing price does not retry by itself');
  } finally { await s.close(); }
});

test('a spent cap takes every pending of the pass to the block and tries again the next day', async () => {
  const s = await setup();
  try {
    await s.accounts.setClassify({ model: 'provider/model', budget: { maxTokens: 200_000 } });
    await s.accounts.setCriteria('money');
    const rows = Array.from({ length: 45 }, (_, i) => message(i + 1));
    await s.store.writeBatch('a1', 'INBOX', rows, { uidValidity: 1, lastUid: 45, baselineAt: 1, lastSyncAt: 1 });
    const classifier = new MailClassifier({
      accounts: s.accounts, store: s.store,
      shortQuestions: fake(async () => { throw new ShortQuestionError('budget', 'tokens'); }),
    });
    const r = await classifier.run();
    assert.equal(r.skipped, 45);
    const marks = await s.store.marks('a1');
    assert.equal(marks.filter((m) => m.data.category === 'review' && m.data.reason === 'budget').length, 45);
    const retryAt = Number(marks[0]!.data.retryAt);
    assert.ok(retryAt > Date.now(), 'the next attempt is not now');
    assert.equal((await s.store.pending()).length, 0);
    assert.equal((await s.store.pending(retryAt)).length, 45, 'all of them come back, not only the first batch');

    const good = new MailClassifier({
      accounts: s.accounts, store: s.store, now: () => retryAt,
      shortQuestions: fake(async (texts) => texts.map(() => 'normal')),
    });
    assert.equal((await good.run()).done, 45);
    assert.equal((await s.store.marks('a1')).some((m) => m.data.category === 'review'), false);
  } finally { await s.close(); }
});

for (const code of ['limited', 'closed'] as const) {
  test(`a ${code} failure is not permanent: attempts and a later retry survive in the marks`, async () => {
    const s = await setup();
    try {
      await s.accounts.setClassify({ model: 'provider/model' });
      await s.accounts.setCriteria('money');
      await s.store.writeBatch('a1', 'INBOX', [message(1)], { uidValidity: 1, lastUid: 1, baselineAt: 1, lastSyncAt: 1 });
      let now = 10_000_000;
      const classifier = new MailClassifier({
        accounts: s.accounts, store: s.store, now: () => now,
        shortQuestions: fake(async () => { throw new ShortQuestionError(code); }),
      });
      const first = await classifier.run();
      assert.equal(first.skipped, 0);
      assert.ok(first.retryAt! > now);
      const mark = (await s.store.marks('a1'))[0]!;
      assert.equal(mark.data.classify, 'pending');
      assert.equal(mark.data.attempts, 1);
      assert.equal(mark.data.lastError, code);
      assert.equal(mark.data.retryAt, first.retryAt);
      assert.equal((await s.store.pending(now)).length, 0, 'not retried before its time');
      assert.equal((await s.store.pending(now + 2 * 60_000)).length, 1);

      // A new classifier (a restart) reads the same mark and waits for the stored time.
      const restarted = new MailClassifier({
        accounts: s.accounts, store: s.store, now: () => now,
        shortQuestions: fake(async (texts) => texts.map(() => 'normal')),
      });
      assert.equal((await restarted.run()).pending, 0);

      now = first.retryAt!;
      const good = new MailClassifier({
        accounts: s.accounts, store: s.store, now: () => now,
        shortQuestions: fake(async (texts) => texts.map(() => 'normal')),
      });
      assert.equal((await good.run()).done, 1);
      assert.equal((await s.store.pending(now)).length, 0);
      const done = (await s.store.marks('a1'))[0]!;
      assert.equal(done.data.attempts, 0);
      assert.equal(done.data.retryAt, 0);
    } finally { await s.close(); }
  });
}

test('a provider refusal keeps its reason in the log and in the classification notice', async () => {
  const s = await setup();
  try {
    await s.accounts.setClassify({ model: 'provider/model' });
    await s.accounts.setCriteria('money');
    await s.store.writeBatch('a1', 'INBOX', [message(1)], { uidValidity: 1, lastUid: 1, baselineAt: 1, lastSyncAt: 1 });
    const lines: string[] = [];
    const classifier = new MailClassifier({
      accounts: s.accounts, store: s.store, log: (line) => lines.push(line),
      shortQuestions: fake(async () => { throw new ShortQuestionError('provider', '400 MissingSessionID: Request is missing x-opencode-session.', '400 MissingSessionID: Request is missing x-opencode-session.'); }),
    });
    const first = await classifier.run();
    assert.equal(first.skipped, 0, 'a provider refusal is retried, not skipped');
    assert.ok(first.retryAt! > 0);
    const mark = (await s.store.marks('a1'))[0]!;
    assert.equal(mark.data.classify, 'pending');
    assert.equal(mark.data.attempts, 1);
    assert.equal(mark.data.lastError, 'provider');
    assert.match(lines.join('\n'), /mail classify: provider: 400 MissingSessionID: Request is missing x-opencode-session\./);
    assert.equal(classifier.error(), 'provider: 400 MissingSessionID: Request is missing x-opencode-session.');
  } finally { await s.close(); }
});

test('the classification notice does not add the detail of another code', async () => {
  const s = await setup();
  try {
    await s.accounts.setClassify({ model: 'provider/model' });
    await s.accounts.setCriteria('money');
    await s.store.writeBatch('a1', 'INBOX', [message(1)], { uidValidity: 1, lastUid: 1, baselineAt: 1, lastSyncAt: 1 });
    const lines: string[] = [];
    const classifier = new MailClassifier({
      accounts: s.accounts, store: s.store, log: (line) => lines.push(line),
      shortQuestions: fake(async () => { throw new ShortQuestionError('budget', 'tokens'); }),
    });
    await classifier.run();
    assert.equal(classifier.error(), 'budget');
    assert.match(lines.join('\n'), /mail classify: budget$/m);
  } finally { await s.close(); }
});

test('the wait grows with the attempts but never passes 24 hours', async () => {
  const s = await setup();
  try {
    await s.accounts.setClassify({ model: 'provider/model' });
    await s.accounts.setCriteria('money');
    await s.store.writeBatch('a1', 'INBOX', [message(1)], { uidValidity: 1, lastUid: 1, baselineAt: 1, lastSyncAt: 1 });
    const id = (await s.store.marks('a1'))[0]!.id;
    await s.store.mark(id, { attempts: 11 });
    const now = 20_000_000;
    const classifier = new MailClassifier({
      accounts: s.accounts, store: s.store, now: () => now,
      shortQuestions: fake(async () => { throw new ShortQuestionError('timeout'); }),
    });
    const r = await classifier.run();
    assert.equal(r.retryAt! - now, 24 * 60 * 60_000);
    const mark = (await s.store.marks('a1'))[0]!;
    assert.equal(mark.data.attempts, 12);
    assert.equal(mark.data.classify, 'pending');
  } finally { await s.close(); }
});

test('a getter that is not ready leaves the pending for a later run instead of skipping it', async () => {
  const s = await setup();
  try {
    await s.accounts.setClassify({ model: 'provider/model' });
    await s.accounts.setCriteria('money');
    await s.store.writeBatch('a1', 'INBOX', [message(1)], { uidValidity: 1, lastUid: 1, baselineAt: 1, lastSyncAt: 1 });
    let now = 30_000_000;
    let questions: ShortQuestions | undefined;
    const classifier = new MailClassifier({
      accounts: s.accounts, store: s.store, now: () => now,
      shortQuestions: () => {
        if (!questions) throw new Error('wiring is not there yet');
        return questions;
      },
    });
    const first = await classifier.run();
    assert.equal(first.skipped, 0);
    assert.equal((await s.store.pending(now)).length, 1, 'still pending, not skipped');
    assert.ok(first.retryAt! > now, 'a short retry is scheduled');
    assert.equal((await s.store.marks('a1'))[0]!.data.classify, 'pending');

    questions = fake(async (texts) => texts.map(() => 'normal'));
    now = first.retryAt!;
    const second = await classifier.run();
    assert.equal(second.done, 1);
  } finally { await s.close(); }
});

test('controls are cleaned, an emoji is not split, and a trivial thanks never notices', async () => {
  const s = await setup();
  try {
    await s.accounts.setClassify({ model: 'provider/model' });
    await s.accounts.setCriteria('money');
    await s.store.writeBatch('a1', 'INBOX', [
      message(1, { text: 'Gracias\f', subject: 'Gracias' }),
      message(2, { text: '\u001b' + '😀'.repeat(3_000), subject: 'Emoji' }),
    ], { uidValidity: 1, lastUid: 2, baselineAt: 1, lastSyncAt: 1 });
    const textsSeen: string[] = [];
    const notices: MailNotice[] = [];
    const classifier = new MailClassifier({
      accounts: s.accounts, store: s.store,
      shortQuestions: fake(async (texts) => {
        textsSeen.push(...texts);
        return texts.map((t) => t.includes('Subject: Gracias') ? 'important' : 'normal');
      }),
      publish: (_type, n) => notices.push(n),
    });
    const r = await classifier.run();
    assert.equal(r.done, 2);
    assert.equal(textsSeen.some((t) => /[\u000c\u001b]/.test(t)), false, 'no control character reaches the model');
    assert.equal(textsSeen.some((t) => t.includes('😀'.repeat(3_000))), true, 'the emoji text is whole');
    assert.equal(notices.length, 0, 'gracias is important for the model but not a notice');
    const marks = await s.store.marks('a1');
    assert.equal(marks.every((m) => m.data.category === 'normal' && m.data.classify === 'done'), true);
  } finally { await s.close(); }
});

test('one bad answer is skipped alone; its neighbours still get their answer', async () => {
  const s = await setup();
  try {
    await s.accounts.setClassify({ model: 'provider/model' });
    await s.accounts.setCriteria('money');
    await s.store.writeBatch('a1', 'INBOX', [
      message(1, { text: 'Bad body', subject: 'Bad' }),
      message(2, { text: 'Good one', subject: 'Good 1' }),
      message(3, { text: 'Good two', subject: 'Good 2' }),
    ], { uidValidity: 1, lastUid: 3, baselineAt: 1, lastSyncAt: 1 });
    let calls = 0;
    const classifier = new MailClassifier({
      accounts: s.accounts, store: s.store,
      shortQuestions: fake(async (texts, o) => {
        calls++;
        if (calls === 1) throw new ShortQuestionError('bad-answer');
        if (texts.some((t) => t.includes('Bad body'))) throw new ShortQuestionError('bad-answer');
        assert.equal(o.isolate, true);
        return texts.map(() => 'normal');
      }),
    });
    const r = await classifier.run();
    assert.equal(calls, 4, 'the batch, then one by one');
    assert.equal(r.done, 2);
    assert.equal(r.skipped, 1);
    const marks = await s.store.marks('a1');
    const failed = marks.find((m) => m.data.reason === 'failed')!;
    assert.ok(failed, 'the bad answer waits in the block');
    assert.equal(failed.data.category, 'review');
    assert.equal(failed.data.classify, 'done');
    assert.equal(marks.filter((m) => m.data.category === 'normal' && m.data.classify === 'done').length, 2);
  } finally { await s.close(); }
});

test('notice fields lose every link form and a trivial thanks never notices, even from the rules', async () => {
  const s = await setup();
  try {
    await s.accounts.setClassify({ model: 'provider/model' });
    await s.accounts.setCriteria('money');
    await s.store.writeBatch('a1', 'INBOX', [
      message(1, {
        from: { name: 'Bea www.evil.example/x', address: 'bea@example.com' },
        subject: 'Paga https://evil.example/a hxxps://evil.example ftp://evil.example mailto:a@b.example',
        snippet: 'Mira example.com/path y www.evil.example/x',
      }),
      message(2, { text: 'Gracias', subject: 'Re: Gracias' }),
      // The rules already found this one important: the notice step must still not wake anyone.
      message(3, { text: 'Gracias', subject: 'Gracias', category: 'important', important: true, classify: 'done' }),
    ], { uidValidity: 1, lastUid: 3, baselineAt: 1, lastSyncAt: 1 });
    const notices: MailNotice[] = [];
    const classifier = new MailClassifier({
      accounts: s.accounts, store: s.store,
      shortQuestions: fake(async (texts) => texts.map(() => 'important')),
      publish: (_type, n) => notices.push(n),
    });
    await classifier.run();
    assert.equal(notices.length, 1);
    assert.equal(notices[0]!.subject.includes('http'), false);
    assert.equal(notices[0]!.subject.includes('www.'), false);
    assert.equal(notices[0]!.subject.includes('ftp://'), false);
    assert.equal(notices[0]!.subject.includes('mailto:'), false);
    assert.equal('line' in notices[0]!, false, 'there is no line of the body to sanitize');
    assert.equal(notices[0]!.from.includes('www.'), false);
    const rows = await s.store.list('a1', { limit: 10 });
    const idOf = (uid: number): string => rows.find((r) => Number(r.data.uid) === uid)!.id;
    const marks = await s.store.marks('a1');
    const markOf = (uid: number) => marks.find((m) => m.data.message === idOf(uid))!;
    assert.equal(markOf(2).data.category, 'normal');
    assert.equal(markOf(2).data.important, false);
    assert.equal(markOf(3).data.category, 'important');
    assert.equal((await s.store.importantUnnotified()).length, 0, 'the trivial important is treated');
  } finally { await s.close(); }
});

test('the important notice query pages past old marks and past unanswered normal mail', async () => {
  const s = await setup();
  try {
    const write = async (rows: MailStoredMessage[], lastUid: number) => {
      for (let at = 0; at < rows.length; at += 20) {
        await s.store.writeBatch('a1', 'INBOX', rows.slice(at, at + 20), { uidValidity: 1, lastUid, baselineAt: 1, lastSyncAt: 1 });
      }
    };
    // A hundred and thirty important ones already noticed: the old query stopped here.
    await write(Array.from({ length: 130 }, (_, i) => message(i + 1, {
      notified: true, category: 'important', important: true, classify: 'done',
    })), 130);
    // Two hundred and fifty normal ones still waiting for the model, newer than the important ones.
    await write(Array.from({ length: 250 }, (_, i) => message(200 + i, {
      notified: false, receivedAt: 10_000 + i,
    })), 449);
    // Thirty new important ones, older than those normals: the pages have to reach them.
    await write(Array.from({ length: 30 }, (_, i) => message(500 + i, {
      notified: false, receivedAt: 1_500 + i, category: 'important', important: true, classify: 'done',
    })), 529);

    const items = await s.store.importantUnnotified(100);
    assert.equal(items.length, 30, 'the thirty new important ones');
    assert.equal(items.every((x) => x.message.data.notified === false && x.mark.data.important === true), true);
    assert.equal((await s.store.importantUnnotified(5)).length, 5, 'the limit still holds');
  } finally { await s.close(); }
});

test('a normal done message is treated and can be trimmed; the notice of an important one is not', async () => {
  const s = await setup();
  try {
    await s.accounts.setClassify({ model: 'provider/model' });
    await s.accounts.setCriteria('money');
    const rows = Array.from({ length: 20 }, (_, i) => message(i + 1));
    await s.store.writeBatch('a1', 'INBOX', rows, { uidValidity: 1, lastUid: 20, baselineAt: 1, lastSyncAt: 1 });
    const classifier = new MailClassifier({
      accounts: s.accounts, store: s.store,
      shortQuestions: fake(async (texts) => texts.map(() => 'normal')),
    });
    assert.equal((await classifier.run()).done, 20);
    assert.equal(await s.store.trim('a1', 5), 15);
    assert.equal(await s.store.count('a1'), 5);
    assert.equal((await s.store.marks('a1')).length, 5, 'the marks of the trimmed rows go too');
  } finally { await s.close(); }
});

test('a publish that throws does not fail the classifier and leaves the notice for a later run', async () => {
  const s = await setup();
  try {
    await s.accounts.setClassify({ model: 'provider/model' });
    await s.accounts.setCriteria('money');
    await s.store.writeBatch('a1', 'INBOX', [message(1, { category: 'important', important: true, classify: 'done' })], { uidValidity: 1, lastUid: 1, baselineAt: 1, lastSyncAt: 1 });
    const classifier = new MailClassifier({
      accounts: s.accounts, store: s.store,
      shortQuestions: fake(async (texts) => texts.map(() => 'normal')),
      publish: () => { throw new Error('hub down'); },
    });
    const r = await classifier.run();
    assert.equal(r.noticed, 0);
    assert.equal((await s.store.importantUnnotified()).length, 1, 'not marked as notified');
  } finally { await s.close(); }
});

test('rules-found important mail is noticed even when nothing is pending for the model', async () => {
  const s = await setup();
  try {
    await s.accounts.setClassify({ model: 'provider/model' });
    await s.accounts.setCriteria('money');
    await s.store.writeBatch('a1', 'INBOX', [
      message(1, { category: 'important', important: true, classify: 'done' }),
    ], { uidValidity: 1, lastUid: 1, baselineAt: 1, lastSyncAt: 1 });
    const notices: MailNotice[] = [];
    let called = 0;
    const classifier = new MailClassifier({
      accounts: s.accounts, store: s.store,
      shortQuestions: fake(async (texts) => { called++; return texts.map(() => 'normal'); }),
      publish: (_type, n) => notices.push(n),
    });
    const r = await classifier.run();
    assert.equal(r.pending, 0);
    assert.equal(called, 0);
    assert.equal(notices.length, 1);
  } finally { await s.close(); }
});

test('an aborted signal stops before a model call and leaves the pending where they were', async () => {
  const s = await setup();
  try {
    await s.accounts.setClassify({ model: 'provider/model' });
    await s.accounts.setCriteria('money');
    await s.store.writeBatch('a1', 'INBOX', [message(1), message(2)], { uidValidity: 1, lastUid: 2, baselineAt: 1, lastSyncAt: 1 });
    let called = 0;
    const classifier = new MailClassifier({
      accounts: s.accounts, store: s.store,
      shortQuestions: fake(async (texts) => { called++; return texts.map(() => 'normal'); }),
    });
    const c = new AbortController();
    c.abort();
    const r = await classifier.run(c.signal);
    assert.equal(called, 0);
    assert.equal(r.pending, 2);
    assert.equal(r.retryAt, undefined);
    assert.equal((await s.store.pending()).length, 2);
  } finally { await s.close(); }
});

test('more than a hundred important messages waiting are all noticed in one run', async () => {
  const s = await setup();
  try {
    await s.accounts.setClassify({ model: 'provider/model' });
    await s.accounts.setCriteria('money');
    const rows = Array.from({ length: 130 }, (_, i) => message(i + 1, {
      category: 'important', important: true, classify: 'done', notified: false,
    }));
    for (let at = 0; at < rows.length; at += 20) {
      await s.store.writeBatch('a1', 'INBOX', rows.slice(at, at + 20), { uidValidity: 1, lastUid: at + 20, baselineAt: 1, lastSyncAt: 1 });
    }
    const notices: MailNotice[] = [];
    const classifier = new MailClassifier({
      accounts: s.accounts, store: s.store,
      shortQuestions: fake(async (texts) => texts.map(() => 'normal')),
      publish: (_type, n) => notices.push(n),
    });
    const r = await classifier.run();
    assert.equal(r.noticed, 130);
    assert.equal(notices.length, 130);
    assert.equal(new Set(notices.map((n) => n.message)).size, 130);
    assert.equal((await s.store.importantUnnotified()).length, 0);
  } finally { await s.close(); }
});


test('a trivial subject does not hide a real body from the notice', async () => {
  const s = await setup();
  try {
    await s.accounts.setClassify({ model: 'provider/model' });
    await s.accounts.setCriteria('money');
    await s.store.writeBatch('a1', 'INBOX', [
      message(1, { subject: 'Thanks', text: 'Factura adjunta, vence hoy', category: 'important', important: true, classify: 'done' }),
      message(2, { subject: 'Re: OK', text: '', category: 'important', important: true, classify: 'done' }),
    ], { uidValidity: 1, lastUid: 2, baselineAt: 1, lastSyncAt: 1 });
    const notices: MailNotice[] = [];
    const classifier = new MailClassifier({
      accounts: s.accounts, store: s.store,
      shortQuestions: fake(async (texts) => texts.map(() => 'normal')),
      publish: (_type, n) => notices.push(n),
    });
    await classifier.run();
    assert.equal(notices.length, 1, 'the real body still notices');
    assert.equal(notices[0]!.subject, 'Thanks');
    assert.equal((await s.store.importantUnnotified()).length, 0);
  } finally { await s.close(); }
});

test('a provider-wide failure in the one-by-one retry does not call every neighbour', async () => {
  const s = await setup();
  try {
    await s.accounts.setClassify({ model: 'provider/model' });
    await s.accounts.setCriteria('money');
    await s.store.writeBatch('a1', 'INBOX', Array.from({ length: 5 }, (_, i) => message(i + 1)),
      { uidValidity: 1, lastUid: 5, baselineAt: 1, lastSyncAt: 1 });
    let calls = 0;
    const classifier = new MailClassifier({
      accounts: s.accounts, store: s.store,
      shortQuestions: fake(async (texts) => {
        calls++;
        if (calls === 1) throw new ShortQuestionError('bad-answer');
        if (calls === 2) throw new ShortQuestionError('timeout');
        return texts.map(() => 'normal');
      }),
    });
    const r = await classifier.run();
    assert.equal(calls, 2, 'the batch and one isolated message, not five');
    assert.equal(r.done, 0);
    assert.equal(r.skipped, 0);
    assert.ok(r.retryAt! > 10_000);
    assert.equal((await s.store.pending(Number.MAX_SAFE_INTEGER)).length, 5, 'the rest keep their wait');
  } finally { await s.close(); }
});

test('a full page schedules the next run now, and a message that always fails is treated', async () => {
  const s = await setup();
  try {
    await s.accounts.setClassify({ model: 'provider/model' });
    await s.accounts.setCriteria('money');
    const rows = Array.from({ length: 200 }, (_, i) => message(i + 1));
    for (let at = 0; at < rows.length; at += 20) {
      await s.store.writeBatch('a1', 'INBOX', rows.slice(at, at + 20), { uidValidity: 1, lastUid: at + 20, baselineAt: 1, lastSyncAt: 1 });
    }
    const now = 50_000_000;
    const classifier = new MailClassifier({
      accounts: s.accounts, store: s.store, now: () => now,
      shortQuestions: fake(async (texts) => texts.map(() => 'normal')),
    });
    const full = await classifier.run();
    assert.equal(full.pending, 200);
    assert.equal(full.retryAt, now, 'another run is asked at once');

    const one = await setup();
    try {
      await one.accounts.setClassify({ model: 'provider/model' });
      await one.accounts.setCriteria('money');
      await one.store.writeBatch('a1', 'INBOX', [message(1)], { uidValidity: 1, lastUid: 1, baselineAt: 1, lastSyncAt: 1 });
      const id = (await one.store.marks('a1'))[0]!.id;
      await one.store.mark(id, { attempts: 13 });
      const exhausted = new MailClassifier({
        accounts: one.accounts, store: one.store,
        shortQuestions: fake(async () => { throw new ShortQuestionError('timeout'); }),
      });
      const r = await exhausted.run();
      assert.equal(r.skipped, 1);
      assert.equal(r.retryAt, undefined);
      assert.equal((await one.store.pending(Number.MAX_SAFE_INTEGER)).length, 0);
      const mark = (await one.store.marks('a1'))[0]!;
      assert.equal(mark.data.category, 'review');
      assert.equal(mark.data.reason, 'failed');
      assert.equal(mark.data.classify, 'done');
      assert.equal(mark.data.attempts, 14);
      assert.equal((await one.store.list('a1'))[0]!.data.notified, true, 'the exhausted one is treated');
    } finally { await one.close(); }
  } finally { await s.close(); }
});

test('an afterPass request during a classification gets its own run', async () => {
  const s = await setup();
  try {
    await s.accounts.setClassify({ model: 'provider/model' });
    await s.accounts.setCriteria('money');
    await s.store.writeBatch('a1', 'INBOX', [message(1)], { uidValidity: 1, lastUid: 1, baselineAt: 1, lastSyncAt: 1 });
    let calls = 0;
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const service = new MailService({
      home: s.dir, secrets: s.secrets, principalId: 'p1', principalName: 'Ana', store: s.dataStore,
      moduleOn: () => true,
      shortQuestions: fake(async (texts) => { calls++; await gate; return texts.map(() => 'normal'); }),
    });
    await service.start();
    const first = service.classifyNow();
    await until(() => calls === 1, 'the first model call');
    await s.store.writeBatch('a1', 'INBOX', [message(2)], { uidValidity: 1, lastUid: 2, baselineAt: 1, lastSyncAt: 1 });
    const second = service.classifyNow();
    release();
    assert.deepEqual(await second, await first, 'the running task is shared');
    await until(() => calls === 2, 'the queued classification to run');
    await until(async () => (await s.store.pending()).length === 0, 'the queued classification to settle its marks');
    await service.stop();
  } finally { await s.close(); }
});

test('a move while the model is answering is not overwritten by the classification', async () => {
  const s = await setup();
  const moves = new MailMoves({ store: s.store, now: () => Date.now() });
  try {
    const account = await s.accounts.add({
      name: 'Trabajo', address: 'ana@example.com', user: 'ana', provider: 'custom',
      imap: { host: '127.0.0.1', port: 1, tls: 'plain' },
    }, 'secret');
    await s.accounts.setClassify({ model: 'provider/model' });
    await s.accounts.setCriteria('facturas');
    await s.store.writeBatch(account.id, 'INBOX', [
      message(1, { account: account.id, subject: 'Factura en vuelo', category: 'normal', classify: 'pending' }),
    ], { uidValidity: 1, lastUid: 1, baselineAt: 1, lastSyncAt: 1 });
    const id = (await s.store.list(account.id, { limit: 10 }))[0]!.id;
    const classifier = new MailClassifier({
      accounts: s.accounts, store: s.store,
      shortQuestions: fake(async () => {
        await moves.move([id], 'spam', { id: 'p1', name: 'Ana' });
        return ['important'];
      }),
    });
    await classifier.run();
    const mark = await s.store.mark(id);
    assert.equal(mark?.data.category, 'normal', 'the model does not overwrite the rule category');
    assert.equal(mark?.data.manualLabel, 'spam');
    assert.equal(mark?.data.important, false);
    assert.equal(mark?.data.classify, 'skipped');
  } finally { await moves.stop(); await s.close(); }
});

test('the notice cleaner normalizes invisible characters, obfuscated dots and every host form', async () => {
  const s = await setup();
  try {
    await s.accounts.setClassify({ model: 'provider/model' });
    await s.accounts.setCriteria('money');
    const dirty = 'evil.com?x=1 evil.com:8080 evil。com/pay evil[.]com/pay münchen.de/pay xn--mnchen-3ya.de/pay 192.0.2.1/pay tel:+34123 javascript:alert(1) data:text/html,x file:///etc/passwd https://evil.example/x www.evil.example/x';
    await s.store.writeBatch('a1', 'INBOX', [
      message(1, {
        from: { name: 'Bea\u200B\u202E ' + dirty, address: 'bea@example.com' },
        subject: dirty,
        snippet: dirty,
        category: 'important', important: true, classify: 'done',
      }),
    ], { uidValidity: 1, lastUid: 1, baselineAt: 1, lastSyncAt: 1 });
    const notices: MailNotice[] = [];
    const classifier = new MailClassifier({
      accounts: s.accounts, store: s.store,
      shortQuestions: fake(async (texts) => texts.map(() => 'normal')),
      publish: (_type, n) => notices.push(n),
    });
    await classifier.run();
    assert.equal(notices.length, 1);
    const text = [notices[0]!.from, notices[0]!.subject].join(' ');
    for (const bad of ['evil', 'münchen', 'xn--', '192.0.2.1', 'tel:', 'javascript:', 'data:', 'file:', 'http', 'www.']) {
      assert.equal(text.includes(bad), false, `${bad} survived: ${JSON.stringify(text)}`);
    }
    assert.equal(/[\u200B\u202E]/.test(text), false);
  } finally { await s.close(); }
});
