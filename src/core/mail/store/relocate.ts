import type { StoreOp, StoreRecord } from '../../data-store.ts';
import { MAIL_MARKS_SPACE, MAIL_MESSAGES_SPACE, MAIL_STATE_SPACE } from './specs.ts';
import { messageIdOf, stateIdOf } from './rows.ts';
import { existing, marksFor, type StoreIo } from './io.ts';

/**
 * What a move in the account does to Battuta's rows. A row is one copy in one folder (its id is the
 * account, the folder and the Message-ID), so a message that left a folder takes its row out of it,
 * in one transaction: the source row and its mark go, and a row in the target folder takes the same
 * mark when that folder is read or a draft still answers the message. The source row comes back,
 * exactly as it was, when the move is undone.
 */

/** Where a moved copy now lives, and what kind of folder that is. */
export interface MailRowTarget {
  folder: string;
  /** The UID the server gave it there, or 0 until the next pass links it. */
  uid: number;
  uidValidity: number;
  inbox: boolean;
  allMail: boolean;
  allHidden: boolean;
}

/** The source row as it was, for an undo; and the target row this move made, if any. */
export interface MailRowSnapshot {
  message: StoreRecord;
  mark: StoreRecord | null;
  targetId: string | null;
  created: boolean;
}

/** The target row's id: the same message in another folder of the same account. */
export function targetIdOf(message: StoreRecord, folder: string): string {
  const d = message.data;
  return messageIdOf({
    account: String(d.account ?? ''),
    folder,
    messageId: typeof d.messageId === 'string' && d.messageId ? d.messageId : null,
    date: Number(d.date ?? 0) || null,
    from: d.from ? { address: String(d.from) } : null,
    subject: String(d.subject ?? ''),
    size: Number(d.size ?? 0),
  } as Parameters<typeof messageIdOf>[0]);
}

/** A mark's fields that belong to the work of its own copy, not to the message. */
const FRESH = {
  archived: false, discarded: false, moveId: null, movePendingUntil: 0, moveFrom: null,
  seenPending: false, flaggedPending: false, flagsPending: false,
};

/**
 * Takes one copy out of its folder in Battuta. With `target`, the copy there gets the source's mark
 * when `create` says so and it is not already there (Gmail's «Todos» often has it). With
 * `keepSource` the source stays (a Gmail label added outside Recibidos). Null when the source row is
 * not there any more.
 */
export async function relocateRow(io: StoreIo, sourceId: string, target: MailRowTarget | null, create: boolean, keepSource = false): Promise<MailRowSnapshot | null> {
  io.ensureOpen();
  const message = (await io.store.find(io.ctx, MAIL_MESSAGES_SPACE, { where: [{ field: 'id', op: 'eq', value: sourceId }], limit: 1 }))[0];
  if (!message) return null;
  const mark = (await marksFor(io, [sourceId]))[0] ?? null;
  const ops: StoreOp[] = [];
  let targetId: string | null = null;
  let created = false;
  if (target) {
    targetId = targetIdOf(message, target.folder);
    if (targetId === sourceId) return null;
    const there = (await existing(io, MAIL_MESSAGES_SPACE, [targetId])).has(targetId);
    if (!there && create) {
      created = true;
      ops.push({ op: 'insert', space: MAIL_MESSAGES_SPACE, records: [{ id: targetId, scope: { kind: 'all' }, data: { ...message.data, folder: target.folder, uid: target.uid, uidValidity: String(target.uidValidity) } }] });
      const markThere = (await existing(io, MAIL_MARKS_SPACE, [targetId])).has(targetId);
      if (mark && !markThere) {
        ops.push({ op: 'insert', space: MAIL_MARKS_SPACE, records: [{ id: targetId, scope: { kind: 'all' }, data: {
          ...mark.data, ...FRESH, message: targetId, folder: target.folder,
          inbox: target.inbox, allMail: target.allMail, allHidden: target.allHidden,
        } }] });
      }
    }
  }
  if (!keepSource) {
    ops.push({ op: 'delete', space: MAIL_MESSAGES_SPACE, ids: [sourceId] });
    if (mark) ops.push({ op: 'delete', space: MAIL_MARKS_SPACE, ids: [sourceId] });
  }
  if (ops.length) await io.store.batch(io.ctx, ops);
  return { message, mark, targetId, created };
}

/** The ids of every copy of one message in an account's folders (Gmail repeats it under each label). */
export async function copiesOf(io: StoreIo, account: string, messageId: string): Promise<string[]> {
  io.ensureOpen();
  const rows = await io.store.find(io.ctx, MAIL_MESSAGES_SPACE, {
    where: [{ field: 'account', op: 'eq', value: account }, { field: 'messageId', op: 'eq', value: messageId }],
    order: [{ field: 'id' }], limit: 100,
  });
  return rows.map((r) => r.id);
}

/**
 * Puts a copy back in its folder after an undo: the target row this move made goes, and the source
 * row and its mark return as they were, with the UID the server gave it back (0 until the next pass
 * links it). A row that came back meanwhile (a pass) is kept as the pass wrote it.
 */
export async function restoreRow(io: StoreIo, snap: MailRowSnapshot, link: { uid: number; uidValidity: number } | null): Promise<void> {
  io.ensureOpen();
  const ops: StoreOp[] = [];
  if (snap.created && snap.targetId) {
    ops.push({ op: 'delete', space: MAIL_MESSAGES_SPACE, ids: [snap.targetId] });
    ops.push({ op: 'delete', space: MAIL_MARKS_SPACE, ids: [snap.targetId] });
  }
  const id = snap.message.id;
  if (!(await existing(io, MAIL_MESSAGES_SPACE, [id])).has(id)) {
    ops.push({ op: 'insert', space: MAIL_MESSAGES_SPACE, records: [{ id, scope: { kind: 'all' }, data: {
      ...snap.message.data, uid: link?.uid ?? 0, uidValidity: String(link?.uidValidity ?? 0),
    } }] });
  }
  if (snap.mark && !(await existing(io, MAIL_MARKS_SPACE, [id])).has(id)) {
    ops.push({ op: 'insert', space: MAIL_MARKS_SPACE, records: [{ id, scope: { kind: 'all' }, data: { ...snap.mark.data, ...FRESH } }] });
  }
  if (ops.length) await io.store.batch(io.ctx, ops);
}

/** The marks an earlier version left archived or discarded only in Battuta, of one account. */
export async function legacyMarks(io: StoreIo, account: string, limit = 200): Promise<StoreRecord[]> {
  io.ensureOpen();
  const out = new Map<string, StoreRecord>();
  for (const field of ['discarded', 'archived'] as const) {
    for (const row of await io.store.find(io.ctx, MAIL_MARKS_SPACE, {
      where: [{ field: 'account', op: 'eq', value: account }, { field, op: 'eq', value: true }],
      order: [{ field: 'message' }], limit,
    })) out.set(row.id, row);
  }
  return [...out.values()].slice(0, limit);
}

/** How many marks of one account an earlier version left archived, and discarded (discarded wins). */
export async function legacyCounts(io: StoreIo, account: string): Promise<{ archived: number; discarded: number }> {
  io.ensureOpen();
  const count = async (field: 'archived' | 'discarded', extra: Array<{ field: 'discarded'; op: 'eq'; value: boolean }> = []): Promise<number> =>
    await io.store.count(io.ctx, MAIL_MARKS_SPACE, { where: [{ field: 'account', op: 'eq', value: account }, { field, op: 'eq', value: true }, ...extra] });
  const discarded = await count('discarded');
  const archived = await count('archived', [{ field: 'discarded', op: 'eq', value: false }]);
  return { archived, discarded };
}

/** The state row's folder name for the answer to the old marks: a key of our own, never a mailbox's. */
const LEGACY = '~battuta-legacy';
const ANSWERS = { move: 1, keep: 2 } as const;

/** What the person answered about the old marks of this account: move them, keep them, or not yet. */
export async function legacyAnswer(io: StoreIo, account: string): Promise<'move' | 'keep' | null> {
  io.ensureOpen();
  const rows = await io.store.find(io.ctx, MAIL_STATE_SPACE, { where: [{ field: 'id', op: 'eq', value: stateIdOf(account, LEGACY) }], limit: 1 });
  const value = Number(rows[0]?.data.lastUid ?? 0);
  return value === ANSWERS.move ? 'move' : value === ANSWERS.keep ? 'keep' : null;
}

export async function saveLegacyAnswer(io: StoreIo, account: string, answer: 'move' | 'keep'): Promise<void> {
  io.ensureOpen();
  const id = stateIdOf(account, LEGACY);
  const data = { account, folder: LEGACY, uidValidity: 0, lastUid: ANSWERS[answer], lastSyncAt: io.now() };
  const there = (await existing(io, MAIL_STATE_SPACE, [id])).has(id);
  if (there) await io.store.update(io.ctx, MAIL_STATE_SPACE, id, data);
  else await io.store.insert(io.ctx, MAIL_STATE_SPACE, [{ id, scope: { kind: 'all' }, data }]);
}

/** Ends an old mark without moving anything (the message was no longer in its folder). */
export async function clearLegacy(io: StoreIo, ids: string[]): Promise<void> {
  if (ids.length) await io.markMany(ids.map((id) => ({ id, data: { archived: false, discarded: false } })));
}
