import type { StoreRecord } from '../../data-store.ts';
import { localPatch, mergeServer, settleWritten, type MailFlagsWritten, type MailFlagWrite } from '../flags.ts';
import { MAIL_CATEGORIES_OF_LABEL } from '../../../shared/mail-labels.ts';
import { stateIdOf } from './rows.ts';
import { MAIL_MARKS_SPACE, MAIL_MESSAGES_SPACE, MAIL_STATE_SPACE, type MailMarkPatch } from './specs.ts';
import { marksFor, withMessages, type StoreIo } from './io.ts';

/**
 * Read and the star in the store (flags.ts has the rules): the window a pass compares, the folder's
 * CONDSTORE mod-sequence, the server's flags merged into the marks, the person's own mark, and what
 * waits for the account. Nothing here talks to a server.
 */

/** The rows of one folder in this epoch read from the account (the sync's and the old mail's import), with their UIDs: what a flags read covers. */
export async function flagRows(io: StoreIo, account: string, folder: string, uidValidity: number): Promise<Array<{ id: string; uid: number }>> {
  io.ensureOpen();
  const out: Array<{ id: string; uid: number }> = [];
  for (let offset = 0; ; offset += 1_000) {
    const rows = await io.store.find(io.ctx, MAIL_MESSAGES_SPACE, {
      where: [
        { field: 'account', op: 'eq', value: account },
        { field: 'folder', op: 'eq', value: folder },
        { field: 'origin', op: 'in', value: ['sync', 'import'] },
        { field: 'uidValidity', op: 'eq', value: String(uidValidity) },
        { field: 'uid', op: 'gt', value: 0 },
      ],
      order: [{ field: 'uid' }], limit: 1_000, offset,
    });
    for (const row of rows) out.push({ id: row.id, uid: Number(row.data.uid) });
    if (rows.length < 1_000) return out;
  }
}

/** The folder's saved `<uidValidity>:<HIGHESTMODSEQ>`, or null (never read, or no CONDSTORE). */
export async function modSeq(io: StoreIo, account: string, folder: string): Promise<string | null> {
  io.ensureOpen();
  const rows = await io.store.find(io.ctx, MAIL_STATE_SPACE, { where: [{ field: 'id', op: 'eq', value: stateIdOf(account, folder) }], limit: 1 });
  const value = rows[0]?.data.modSeq;
  return typeof value === 'string' && value ? value : null;
}

/** Saves it on the folder's state row; a folder without one (nothing read yet) keeps nothing. */
export async function saveModSeq(io: StoreIo, account: string, folder: string, value: string | null): Promise<void> {
  io.ensureOpen();
  const id = stateIdOf(account, folder);
  const rows = await io.store.find(io.ctx, MAIL_STATE_SPACE, { where: [{ field: 'id', op: 'eq', value: id }], limit: 1 });
  if (!rows[0] || (rows[0].data.modSeq ?? null) === value) return;
  await io.store.update(io.ctx, MAIL_STATE_SPACE, id, { modSeq: value });
}

/**
 * One turn at a time for the read-and-write of these fields, per data store: the person's click,
 * a pass's merge and the writer's settle each read a mark and write what follows from it, and two
 * of them crossing would leave a pending change without its `flagsPending` (or undo a click).
 */
const turns = new WeakMap<object, Promise<unknown>>();
export async function inTurn<T>(key: object, fn: () => Promise<T>): Promise<T> {
  const run = (turns.get(key) ?? Promise.resolve()).then(fn, fn);
  turns.set(key, run.catch(() => {}));
  return await run;
}

/** The server's flags of these rows, merged into their marks; how many marks changed. */
export async function applyServerFlags(io: StoreIo, items: Array<{ id: string; seen: boolean; flagged: boolean }>): Promise<number> {
  return await inTurn(io.store, async () => {
    const marks = new Map((await marksFor(io, items.map((i) => i.id))).map((m) => [String(m.data.message ?? m.id), m]));
    const updates: Array<{ id: string; data: MailMarkPatch }> = [];
    for (const item of items) {
      const mark = marks.get(item.id);
      const patch = mark ? mergeServer(mark.data, item) : null;
      if (mark && patch) updates.push({ id: mark.id, data: patch });
    }
    if (updates.length) await io.markMany(updates);
    return updates.length;
  });
}

/** A row the account can be written for: it has its UID and its folder's epoch (an old POP row has neither). */
const linked = (message: StoreRecord): boolean => Number(message.data.uid) > 0 && Number(message.data.uidValidity) > 0;

/**
 * The person's read or star on these messages, pending for the account; the marks that changed. A
 * row not linked to the account keeps the mark only in Battuta, never pending: nothing could send it.
 */
export async function setLocalFlags(io: StoreIo, ids: string[], change: { seen?: boolean; flagged?: boolean }): Promise<StoreRecord[]> {
  return await inTurn(io.store, async () => {
    const items = await withMessages(io, await marksFor(io, ids));
    const updates: Array<{ id: string; data: MailMarkPatch }> = [];
    const changed: StoreRecord[] = [];
    for (const { mark, message } of items) {
      const patch = localPatch(mark.data, change, linked(message));
      if (!patch) continue;
      updates.push({ id: mark.id, data: patch });
      changed.push(mark);
    }
    if (updates.length) await io.markMany(updates);
    return changed;
  });
}

/** What the writer did, settled on each mark as it is now (flags.ts, `settleWritten`); how many changed. */
export async function settleFlags(io: StoreIo, done: MailFlagsWritten[], writes: MailFlagWrite[]): Promise<number> {
  return await inTurn(io.store, async () => {
    const now = new Map((await marksFor(io, done.map((d) => d.id))).map((m) => [m.id, m.data]));
    const sent = new Map(writes.map((w) => [w.id, w]));
    const updates: Array<{ id: string; data: MailMarkPatch }> = [];
    for (const one of done) {
      const current = now.get(one.id);
      const write = sent.get(one.id);
      if (current && write) updates.push({ id: one.id, data: settleWritten(current, write, one) });
    }
    if (updates.length) await io.markMany(updates);
    return updates.length;
  });
}

/**
 * Ends what waits on rows the account cannot be written for (marked before this rule, on an old POP
 * row): their mark stays in Battuta, and they no longer fill the writer's round. How many ended.
 */
export async function keepLocal(io: StoreIo, ids: string[]): Promise<number> {
  if (!ids.length) return 0;
  return await inTurn(io.store, async () => {
    const marks = (await marksFor(io, ids)).filter((m) => m.data.flagsPending === true);
    if (marks.length) await io.markMany(marks.map((m) => ({ id: m.id, data: { seenPending: false, flaggedPending: false, flagsPending: false } })));
    return marks.length;
  });
}

/** What waits for one account, each with the row that says its folder, UID and epoch. */
export async function pendingFlags(io: StoreIo, account: string, limit = 200): Promise<Array<{ mark: StoreRecord; message: StoreRecord }>> {
  io.ensureOpen();
  const marks = await io.store.find(io.ctx, MAIL_MARKS_SPACE, {
    where: [{ field: 'account', op: 'eq', value: account }, { field: 'flagsPending', op: 'eq', value: true }],
    order: [{ field: 'message' }], limit,
  });
  return await withMessages(io, marks);
}

/**
 * How many received messages of one account are unread and still in the list (not archived or
 * discarded), without the ones labelled Spam: the label by hand, or a spam rule's with none by hand
 * (`mailLabelOf`). Three counts by index; no mark is read.
 */
export async function unreadCount(io: StoreIo, account: string): Promise<number> {
  io.ensureOpen();
  const where = [
    { field: 'account', op: 'eq' as const, value: account },
    { field: 'seen', op: 'eq' as const, value: false },
    { field: 'archived', op: 'eq' as const, value: false },
    { field: 'discarded', op: 'eq' as const, value: false },
    // The number the column shows is the inbox's mail, not a copy of it in a label or in `\All`.
    { field: 'inbox', op: 'eq' as const, value: true },
  ];
  const [all, spamByHand, spamByRule] = await Promise.all([
    io.store.count(io.ctx, MAIL_MARKS_SPACE, { where }),
    io.store.count(io.ctx, MAIL_MARKS_SPACE, { where: [...where, { field: 'manualLabel', op: 'eq', value: 'spam' }] }),
    io.store.count(io.ctx, MAIL_MARKS_SPACE, {
      where: [...where, { field: 'manualLabel', op: 'null' }, { field: 'category', op: 'in', value: [...MAIL_CATEGORIES_OF_LABEL.spam] }],
    }),
  ]);
  return Math.max(0, all - spamByHand - spamByRule);
}
