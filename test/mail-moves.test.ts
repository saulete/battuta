import assert from 'node:assert/strict';
import test from 'node:test';
import { join } from 'node:path';
import { SqliteDataStore } from '../src/system/data-store-sqlite.ts';
import { guardDataStore } from '../src/core/data-store.ts';
import { MailStore, type MailStoredMessage } from '../src/core/mail/store.ts';
import { MailMoves, type MailMoveCommitted } from '../src/core/mail/moves.ts';
import { mailLabelOf } from '../src/shared/mail-labels.ts';
import { tempDir } from './helpers.ts';
import { until } from './until.ts';

const by = { id: 'p1', name: 'Ana' };

const message = (n: number, over: Partial<MailStoredMessage> = {}): MailStoredMessage => ({
  account: 'a1', folder: 'INBOX', uid: n, uidValidity: 1,
  messageId: `<move${n}@example.com>`, inReplyTo: null, references: null,
  date: 1_000 + n, receivedAt: 1_000 + n,
  from: { name: 'Bea', address: 'bea@example.com' }, to: [], cc: [],
  subject: `Asunto ${n}`, snippet: `Linea ${n}`, text: `Cuerpo ${n}`,
  html: null, attachments: [], hasAttachments: false, size: 10,
  category: 'normal', classify: 'pending',
  ...over,
});

async function setup() {
  const { dir, cleanup } = await tempDir();
  const raw = new SqliteDataStore({ file: join(dir, 'store.sqlite'), idleMs: 5_000 });
  const data = guardDataStore(raw, { id: 'p1', name: 'Ana' });
  const store = new MailStore({ store: data, person: { id: 'p1', name: 'Ana' } });
  await store.open();
  let clock = 10_000;
  const timers: { fn: () => void; ms: number; cancelled: boolean }[] = [];
  const committed: MailMoveCommitted[] = [];
  const make = (onCommit = (move: MailMoveCommitted) => { committed.push(move); }) => new MailMoves({
    store,
    now: () => clock,
    windowMs: 15_000,
    holdMaxMs: 60_000,
    schedule: (fn, ms) => { const t = { fn, ms, cancelled: false }; timers.push(t); return () => { t.cancelled = true; }; },
    onCommit,
  });
  const moves = make();
  return {
    dir, cleanup, data, store, moves, timers, committed, make,
    now: () => clock,
    advance: (ms: number) => { clock += ms; },
    async close() { await moves.stop(); await raw.close().catch(() => {}); await cleanup(); },
  };
}

test('a manual move writes the label now and undo puts every mark back exactly', async () => {
  const s = await setup();
  try {
    await s.store.writeBatch('a1', 'INBOX', [
      message(1, { category: 'important', important: true }),
      message(2, { category: 'normal', inReplyTo: '<move1@example.com>', references: '<move1@example.com>' }),
    ], { uidValidity: 1, lastUid: 2, baselineAt: 1, lastSyncAt: 1 });
    const rows = await s.store.list('a1', { limit: 10 });
    const root = rows.find((r) => Number(r.data.uid) === 1)!;
    const item = rows.find((r) => Number(r.data.uid) === 2)!;

    const moved = await s.moves.move([root.id], 'important', by);
    assert.equal(moved.threads, 1);
    assert.equal(moved.label, 'important');
    for (const row of await s.store.list('a1', { limit: 10 })) {
      const mark = await s.store.mark(row.id);
      assert.equal(mark?.data.category, Number(row.data.uid) === 1 ? 'important' : 'normal', 'the rules category is kept');
      assert.equal(mark?.data.important, true);
      assert.equal(mark?.data.manual, true);
      assert.equal(mark?.data.manualLabel, 'important');
      assert.equal(mark?.data.movedBy, 'p1');
      assert.equal(mark?.data.movedByName, 'Ana');
      assert.equal(mark?.data.classify, 'skipped', 'a manual move cancels the pending classification');
      assert.equal(row.data.notified, true, 'a manual move never rings the bell');
      assert.ok(Number(mark?.data.movePendingUntil) > s.now());
    }
    assert.deepEqual(mailLabelOf('normal', 'important'), { label: 'important', reason: 'moved' });

    assert.equal(await s.moves.undo(moved.id), true);
    for (const row of await s.store.list('a1', { limit: 10 })) {
      const mark = await s.store.mark(row.id);
      const uid = Number(row.data.uid);
      assert.equal(mark?.data.category, uid === 1 ? 'important' : 'normal');
      assert.equal(mark?.data.important, uid === 1);
      assert.equal(mark?.data.manual, false);
      assert.equal(mark?.data.manualLabel, null);
      assert.equal(mark?.data.classify, 'pending', 'undo returns the classification it had');
      assert.equal(row.data.notified, false, 'and the notice it had');
      assert.equal(mark?.data.moveId, null);
      assert.equal(mark?.data.movePendingUntil, 0);
    }
    assert.equal(await s.moves.undo(moved.id), false, 'one undo only');

    const bulletin = await s.moves.move([root.id], 'bulletin', by);
    const latest = await s.store.mark(item.id);
    assert.equal(latest?.data.manualLabel, 'bulletin');
    assert.deepEqual(mailLabelOf(latest?.data.category, latest?.data.manualLabel), { label: 'bulletin', reason: 'moved' });
    assert.equal(await s.moves.undo(bulletin.id), true);
  } finally { await s.close(); }
});

test('the window closing commits once, with the threads, the person and the guarded sender', async () => {
  const s = await setup();
  try {
    await s.store.writeBatch('a1', 'INBOX', [
      message(1, { messageId: '<one@example.com>' }),
      message(2, { messageId: '<two@example.com>', references: '<one@example.com>', inReplyTo: '<one@example.com>' }),
      message(3, { messageId: '<other@example.com>', subject: 'Otro hilo', category: 'auth' }),
    ], { uidValidity: 1, lastUid: 3, baselineAt: 1, lastSyncAt: 1 });
    const rows = await s.store.list('a1', { limit: 10 });
    const one = rows.find((r) => Number(r.data.uid) === 1)!;
    const other = rows.find((r) => Number(r.data.uid) === 3)!;
    const moved = await s.moves.move([one.id, other.id], 'spam', by);
    assert.equal(moved.threads, 2);
    assert.equal(s.timers.length, 1);
    assert.equal(s.timers[0]!.ms, 15_000);
    s.timers[0]!.fn();
    await until(async () => s.committed.length === 1, 'the commit');
    await until(async () => (await s.store.mark(one.id))?.data.movePendingUntil === 0, 'the pending mark cleared');
    assert.equal(s.committed.length, 1);
    assert.equal(s.committed[0]!.label, 'spam');
    assert.deepEqual(s.committed[0]!.by, by);
    assert.deepEqual(s.committed[0]!.threads.map((t) => t.messages).sort(), [1, 2]);
    assert.equal(s.committed[0]!.threads.find((t) => t.guarded === 'auth')?.guarded, 'auth');
    for (const row of await s.store.list('a1', { limit: 10 })) {
      const mark = await s.store.mark(row.id);
      assert.equal(mark?.data.manualLabel, 'spam');
      assert.equal(mark?.data.important, false);
      assert.equal(mark?.data.moveId, null);
      assert.equal(mark?.data.movePendingUntil, 0);
    }
    assert.equal(await s.moves.undo(moved.id), false, 'a committed move cannot be undone');
  } finally { await s.close(); }
});

test('an auth or blocked thread keeps its category and warning when the person moves it', async () => {
  const s = await setup();
  try {
    await s.store.writeBatch('a1', 'INBOX', [
      message(1, { messageId: '<auth@example.com>', category: 'auth', classify: 'skipped' }),
      message(2, { messageId: '<blocked@example.com>', category: 'blocked', classify: 'skipped' }),
    ], { uidValidity: 1, lastUid: 2, baselineAt: 1, lastSyncAt: 1 });
    const rows = await s.store.list('a1', { limit: 10 });
    const auth = rows.find((r) => Number(r.data.uid) === 1)!;
    const blocked = rows.find((r) => Number(r.data.uid) === 2)!;
    const moved = await s.moves.move([auth.id, blocked.id], 'important', by);
    const authMark = await s.store.mark(auth.id);
    const blockedMark = await s.store.mark(blocked.id);
    assert.equal(authMark?.data.category, 'auth');
    assert.equal(authMark?.data.manualLabel, 'important');
    assert.deepEqual(mailLabelOf('auth', 'important'), { label: 'important', reason: 'moved-unverified' });
    assert.equal(blockedMark?.data.category, 'blocked');
    assert.deepEqual(mailLabelOf('blocked', 'normal'), { label: 'normal', reason: 'moved-blocked' });
    assert.deepEqual(await s.store.importantThreadParticipants('a1'), [], 'a guarded sender never feeds the free thread rule');
    assert.equal(await s.moves.undo(moved.id), true);
    assert.equal((await s.store.mark(auth.id))?.data.category, 'auth');
  } finally { await s.close(); }
});

test('holding pauses the window, letting go keeps what was left, and the hold has a cap', async () => {
  const s = await setup();
  try {
    await s.store.writeBatch('a1', 'INBOX', [message(1), message(2, { messageId: '<two@example.com>', subject: 'Otro' })], { uidValidity: 1, lastUid: 2, baselineAt: 1, lastSyncAt: 1 });
    const rows = await s.store.list('a1', { limit: 10 });
    const one = rows.find((r) => Number(r.data.uid) === 1)!;
    const first = await s.moves.move([one.id], 'normal', by);
    s.advance(5_000);
    assert.equal(s.moves.hold(first.id), true);
    assert.equal(s.timers.find((t) => t.ms === 15_000)!.cancelled, true, 'the window timer stops while held');
    assert.equal(s.timers.at(-1)!.ms, 60_000, 'the hold has a cap');
    assert.equal(s.moves.resume(first.id), true);
    assert.equal(s.timers.at(-1)!.ms, 10_000, 'only the ten seconds that were left');

    assert.equal(s.moves.hold(first.id), true);
    s.timers.at(-1)!.fn();
    await until(async () => s.committed.length === 1, 'the hold cap to commit');
    assert.equal(s.committed[0]!.label, 'normal');
  } finally { await s.close(); }
});

test('a restart confirms the pending moves once and clears the mark so it never repeats', async () => {
  const s = await setup();
  try {
    await s.store.writeBatch('a1', 'INBOX', [message(1)], { uidValidity: 1, lastUid: 1, baselineAt: 1, lastSyncAt: 1 });
    const one = (await s.store.list('a1', { limit: 10 }))[0]!;
    await s.moves.move([one.id], 'spam', by);
    const recovered: MailMoveCommitted[] = [];
    const next = s.make((move) => { recovered.push(move); });
    assert.equal(await next.recover(), 1);
    assert.equal(await next.recover(), 0, 'only once');
    assert.equal(recovered.length, 1);
    assert.equal(recovered[0]!.label, 'spam');
    assert.equal((await s.store.mark(one.id))?.data.movePendingUntil, 0);
    // The old instance's timer sees the mark no longer as its own: it does not commit twice.
    s.timers.at(-1)!.fn();
    await Promise.resolve();
    assert.equal(s.committed.length, 0);
  } finally { await s.close(); }
});

test('two moves of the same thread undo from the newest to the oldest', async () => {
  const s = await setup();
  try {
    await s.store.writeBatch('a1', 'INBOX', [message(1)], { uidValidity: 1, lastUid: 1, baselineAt: 1, lastSyncAt: 1 });
    const one = (await s.store.list('a1', { limit: 10 }))[0]!;
    const first = await s.moves.move([one.id], 'important', by);
    const second = await s.moves.move([one.id], 'spam', by);
    assert.equal((await s.store.mark(one.id))?.data.manualLabel, 'spam');
    assert.equal(await s.moves.undo(second.id), true);
    assert.equal((await s.store.mark(one.id))?.data.manualLabel, 'important', 'the second undo returns the first move');
    assert.equal(await s.moves.undo(first.id), true);
    assert.equal((await s.store.mark(one.id))?.data.manualLabel, null, 'and the first returns the original');
  } finally { await s.close(); }
});

test('a move in another tab is not overwritten by an old undo', async () => {
  const s = await setup();
  let tabTwo: MailMoves | null = null;
  try {
    await s.store.writeBatch('a1', 'INBOX', [message(1)], { uidValidity: 1, lastUid: 1, baselineAt: 1, lastSyncAt: 1 });
    const one = (await s.store.list('a1', { limit: 10 }))[0]!;
    const first = await s.moves.move([one.id], 'important', by);
    tabTwo = s.make();
    const second = await tabTwo.move([one.id], 'spam', by);
    assert.equal(await s.moves.undo(first.id), true);
    assert.equal((await s.store.mark(one.id))?.data.manualLabel, 'spam', 'the old tab does not touch the new move');
    assert.equal(await tabTwo.undo(second.id), true);
    assert.equal((await s.store.mark(one.id))?.data.manualLabel, 'important', 'the new tab returns the state it found');
  } finally { await tabTwo?.stop(); await s.close(); }
});

test('an ordered stop leaves the open move pending and recover confirms it once', async () => {
  const s = await setup();
  try {
    await s.store.writeBatch('a1', 'INBOX', [message(1)], { uidValidity: 1, lastUid: 1, baselineAt: 1, lastSyncAt: 1 });
    const one = (await s.store.list('a1', { limit: 10 }))[0]!;
    await s.moves.move([one.id], 'normal', by);
    await s.moves.stop();
    assert.equal(s.committed.length, 0, 'a stop never confirms what could still be undone');
    assert.ok(Number((await s.store.mark(one.id))?.data.movePendingUntil) > 0, 'the mark stays pending for the next start');
    assert.equal((await s.store.mark(one.id))?.data.moveId !== null, true);

    assert.equal(await s.moves.recover(), 1);
    assert.equal(s.committed.length, 1);
    assert.equal((await s.store.mark(one.id))?.data.moveId, null);
    assert.equal((await s.store.mark(one.id))?.data.movePendingUntil, 0);
    await s.moves.stop();
    assert.equal(s.committed.length, 1, 'stop is idempotent');
  } finally { await s.close(); }
});

test('a stop waits for a commit in flight, so the store is never closed under it', async () => {
  const s = await setup();
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  let entered = false;
  const moves = s.make(async () => { entered = true; await gate; });
  try {
    await s.store.writeBatch('a1', 'INBOX', [message(1)], { uidValidity: 1, lastUid: 1, baselineAt: 1, lastSyncAt: 1 });
    const one = (await s.store.list('a1', { limit: 10 }))[0]!;
    await moves.move([one.id], 'spam', by);
    s.timers.at(-1)!.fn();
    await until(() => entered, 'the commit running');
    let stopped = false;
    const stopping = moves.stop().then(() => { stopped = true; });
    for (let i = 0; i < 20; i++) await new Promise((r) => setImmediate(r));
    assert.equal(stopped, false, 'the stop waits while the commit is still in the mailbox');
    release();
    await stopping;
    assert.equal((await s.store.mark(one.id))?.data.moveId, null, 'the commit finished its writes before the stop returned');
  } finally { release(); await moves.stop(); await s.close(); }
});

test('a stop during recover leaves the groups not yet confirmed pending for the next start', async () => {
  const s = await setup();
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  const seen: MailMoveCommitted[] = [];
  const recovering = s.make(async (move) => { seen.push(move); await gate; });
  try {
    await s.store.writeBatch('a1', 'INBOX', [message(1), message(2, { messageId: '<other@example.com>', subject: 'Otro' })], { uidValidity: 1, lastUid: 2, baselineAt: 1, lastSyncAt: 1 });
    const rows = await s.store.list('a1', { limit: 10 });
    await s.moves.move([rows[0]!.id], 'spam', by);
    await s.moves.move([rows[1]!.id], 'spam', by);
    await s.moves.stop();

    const recovered = recovering.recover();
    await until(() => seen.length === 1, 'the first group committing');
    const stopping = recovering.stop();
    release();
    await stopping;
    await recovered;
    assert.equal(seen.length, 1, 'the second group was not confirmed after the stop');
    const left = [];
    for (const row of rows) if ((await s.store.mark(row.id))?.data.moveId) left.push(row.id);
    assert.equal(left.length, 1, 'one group is still pending');

    const next = s.make();
    assert.equal(await next.recover(), 1, 'the next start confirms what was left');
    await next.stop();
  } finally { release(); await recovering.stop(); await s.close(); }
});

test('a commit whose store closed under it is logged, never left unhandled', async () => {
  const { dir, cleanup } = await tempDir();
  const raw = new SqliteDataStore({ file: join(dir, 'store.sqlite'), idleMs: 5_000 });
  const store = new MailStore({ store: guardDataStore(raw, { id: 'p1', name: 'Ana' }), person: { id: 'p1', name: 'Ana' } });
  await store.open();
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  let entered = false;
  const logs: string[] = [];
  const timers: Array<() => void> = [];
  const moves = new MailMoves({
    store, windowMs: 15_000,
    schedule: (fn) => { timers.push(fn); return () => {}; },
    onCommit: async () => { entered = true; await gate; },
    log: (line) => { logs.push(line); },
  });
  try {
    await store.writeBatch('a1', 'INBOX', [message(1)], { uidValidity: 1, lastUid: 1, baselineAt: 1, lastSyncAt: 1 });
    const one = (await store.list('a1', { limit: 10 }))[0]!;
    await moves.move([one.id], 'spam', by);
    timers.shift()!();
    await until(() => entered, 'the commit running');
    await raw.close();
    release();
    await until(() => logs.length > 0, 'the failed commit logged');
    assert.match(logs[0]!, /closed/);
  } finally { release(); await moves.stop(); await raw.close().catch(() => {}); await cleanup(); }
});

test('a long thread moves its newest messages, the face the list shows', async () => {
  const s = await setup();
  try {
    const all = Array.from({ length: 205 }, (_, i) => message(i + 1, {
      messageId: `<long${i + 1}@example.com>`,
      ...(i === 0 ? {} : { references: '<long1@example.com>', inReplyTo: '<long1@example.com>' }),
      receivedAt: 2_000 + i,
    }));
    await s.store.writeBatch('a1', 'INBOX', all.slice(0, 1), { uidValidity: 1, lastUid: 1, baselineAt: 1, lastSyncAt: 1 });
    for (let at = 1; at < all.length; at += 20) {
      const chunk = all.slice(at, at + 20);
      await s.store.writeBatch('a1', 'INBOX', chunk, {
        uidValidity: 1, lastUid: chunk.at(-1)!.uid, baselineAt: 1, lastSyncAt: 1,
      });
    }
    const first = (await s.store.list('a1', { limit: 300 })).find((r) => Number(r.data.uid) === 1)!;
    const last = (await s.store.list('a1', { limit: 300 })).find((r) => Number(r.data.uid) === 205)!;
    await s.moves.move([first.id], 'bulletin', by);
    assert.equal((await s.store.mark(last.id))?.data.manualLabel, 'bulletin');
  } finally { await s.close(); }
});
