import type { StoreOp } from '../../data-store.ts';
import { MAIL_MARKS_SPACE, MAIL_MESSAGES_SPACE, MAIL_POP_SPACE, MAIL_STATE_SPACE, MAIL_SUMMARIES_SPACE, type MailFolderState, type MailSaveResult, type MailStoredMessage } from './specs.ts';
import { importFailuresOf, markOf, messageIdOf, recordOf, stateIdOf, attachmentsOf } from './rows.ts';
import { deleteSpace, existing, type StoreIo } from './io.ts';
import { cleanMailText, cleanOptional } from '../clean.ts';
import type { ParsedMail } from '../../../shared/mail.ts';

/**
 * Rows, marks and state in one transaction. New messages insert their mark; a message that
 * comes back (a restore or a new epoch) updates its UID and epoch and keeps its mark and its
 * notified flag.
 */
export async function writeBatch(io: StoreIo, account: string, folder: string, messages: MailStoredMessage[], state: MailFolderState): Promise<MailSaveResult> {
  io.ensureOpen();
  const { ops, saved, updated, marks } = await messageOps(io, messages);
  const stateId = stateIdOf(account, folder);
  const stateExists = (await existing(io, MAIL_STATE_SPACE, [stateId])).has(stateId);
  // The sync only writes its own fields: an import in flight keeps its range and progress.
  const stateData = {
    account, folder,
    uidValidity: state.uidValidity,
    lastUid: state.lastUid,
    backfillBelow: state.backfillBelow ?? 0,
    baselineAt: state.baselineAt ?? io.now(),
    lastSyncAt: state.lastSyncAt ?? io.now(),
  };
  ops.push(stateExists
    ? { op: 'update', space: MAIL_STATE_SPACE, id: stateId, data: stateData }
    : { op: 'insert', space: MAIL_STATE_SPACE, records: [{ id: stateId, scope: { kind: 'all' }, data: stateData }] });
  if (ops.length) await io.store.batch(io.ctx, ops);
  return { saved, updated, marks };
}

/**
 * Rows and marks plus only the import fields of the folder state, in one transaction. A sync pass
 * running at the same time never sees its `lastUid`, epoch or backfill moved by the import.
 */
export async function writeImport(io: StoreIo, account: string, folder: string, messages: MailStoredMessage[], state: {
  nextUid: number;
  toUid: number;
  uidValidity: number;
  done: boolean;
  failures?: Record<string, number>;
  stored?: number;
  skipped?: number;
  startedAt?: number;
  updatedAt?: number;
}): Promise<MailSaveResult> {
  io.ensureOpen();
  const { ops, saved, updated, marks } = await messageOps(io, messages);
  const stateId = stateIdOf(account, folder);
  const stateExists = (await existing(io, MAIL_STATE_SPACE, [stateId])).has(stateId);
  if (!stateExists) throw new Error('mail store: no synced state to import into');
  const data = {
    importNextUid: state.nextUid,
    importToUid: state.toUid,
    importUidValidity: state.uidValidity,
    importDone: state.done,
    importFailures: JSON.stringify(state.failures ?? {}),
    // The batch that is being written counts in the saved total: a restart after it sees it.
    importStored: (state.stored ?? 0) + saved,
    importSkipped: state.skipped ?? 0,
    ...(state.startedAt !== undefined ? { importStartedAt: state.startedAt } : {}),
    importUpdatedAt: state.updatedAt ?? io.now(),
  };
  ops.push({ op: 'update', space: MAIL_STATE_SPACE, id: stateId, data });
  await io.store.batch(io.ctx, ops);
  return { saved, updated, marks };
}

/**
 * Rows and marks of a message outside the pass — a search hit, a page beyond the folder's cap — in
 * one transaction. It inserts only what the store does not have: a saved row and its mark stay as
 * they are. The folder state must already be the epoch of these UIDs, or nothing is written: the
 * rows would point at another mailbox. No new mail: every row is notified and skipped for the model
 * and the rules, whatever the caller says.
 */
export async function writeWindow(io: StoreIo, account: string, folder: string, uidValidity: number, messages: MailStoredMessage[]): Promise<number> {
  io.ensureOpen();
  const folderState = await state(io, account, folder);
  if (folderState && folderState.uidValidity !== uidValidity) return 0;
  const safe = messages.map((m) => ({
    ...m, origin: 'window' as const, notified: true, classify: 'skipped' as const,
    preconnect: false, rules: null, reason: null, model: null,
  }));
  // The store takes at most a hundred operations at once: fifty messages give one row and one mark each.
  let saved = 0;
  for (let at = 0; at < safe.length; at += 50) {
    const part = await messageOps(io, safe.slice(at, at + 50), true);
    if (part.ops.length) await io.store.batch(io.ctx, part.ops);
    saved += part.saved;
  }
  return saved;
}

/**
 * The rows outside the pass (search hits and the pages beyond a cap) keep their own account cap,
 * oldest first, and never leave the folder's cap. A row with work waiting stays, as in any trim.
 */
export async function trimWindow(io: StoreIo, account: string, keep: number): Promise<number> {
  if (!Number.isInteger(keep) || keep < 0) return 0;
  io.ensureOpen();
  const where = [
    { field: 'account', op: 'eq' as const, value: account },
    { field: 'origin', op: 'eq' as const, value: 'window' },
  ];
  const total = await io.store.count(io.ctx, MAIL_MESSAGES_SPACE, { where });
  let remove = total - keep;
  if (remove <= 0) return 0;
  let removed = 0;
  let held = 0;
  for (let guard = 0; remove > 0 && guard < 1_000; guard++) {
    const rows = await io.store.find(io.ctx, MAIL_MESSAGES_SPACE, {
      where, order: [{ field: 'receivedAt' }, { field: 'uid' }], limit: 200, offset: held,
    });
    if (!rows.length) break;
    const protectedHere = await protectedIds(io, rows.map((r) => r.id));
    const ids = rows.filter((r) => !protectedHere.has(r.id)).map((r) => r.id).slice(0, remove);
    if (ids.length) {
      await io.store.batch(io.ctx, [
        { op: 'delete', space: MAIL_MESSAGES_SPACE, ids },
        { op: 'delete', space: MAIL_MARKS_SPACE, ids },
      ]);
      removed += ids.length;
      remove -= ids.length;
    }
    held += rows.length - ids.length;
  }
  return removed;
}

async function messageOps(io: StoreIo, messages: MailStoredMessage[], ignoreExisting = false): Promise<{ ops: StoreOp[]; saved: number; updated: number; marks: number }> {
  const ids = messages.map((m) => messageIdOf(m));
  const existingMessages = await existing(io, MAIL_MESSAGES_SPACE, ids);
  const existingMarks = await existing(io, MAIL_MARKS_SPACE, ids);
  const ops: StoreOp[] = [];
  let saved = 0;
  let updated = 0;
  let marks = 0;
  const seen = new Set<string>();
  for (const [i, m] of messages.entries()) {
    const id = ids[i]!;
    // Two messages with the same fingerprint in one window are one row: the first is the
    // newest (the sync sends them newest first).
    if (seen.has(id)) continue;
    seen.add(id);
    if (existingMessages.has(id)) {
      // A row outside the pass never touches one that is saved.
      if (ignoreExisting) continue;
      // A new epoch or a repeated window: the UID and epoch are the ones an attachment fetch
      // uses; the mark, the notified flag and the body stay as they are.
      ops.push({ op: 'update', space: MAIL_MESSAGES_SPACE, id, data: { uid: m.uid, uidValidity: String(m.uidValidity) } });
      updated++;
    } else {
      const mark = existingMarks.has(id);
      ops.push({ op: 'insert', space: MAIL_MESSAGES_SPACE, records: [recordOf(m, mark)], ...(ignoreExisting ? { ifExists: 'ignore' as const } : {}) });
      saved++;
    }
    if (!existingMarks.has(id)) {
      ops.push({ op: 'insert', space: MAIL_MARKS_SPACE, records: [markOf(m, id)], ...(ignoreExisting ? { ifExists: 'ignore' as const } : {}) });
      marks++;
    }
  }
  return { ops, saved, updated, marks };
}

/** The lowest UID stored in one folder, or null when it has no rows; an unlinked row (UID 0) does not count. */
export async function minUid(io: StoreIo, account: string, folder: string): Promise<number | null> {
  io.ensureOpen();
  const rows = await io.store.find(io.ctx, MAIL_MESSAGES_SPACE, {
    where: [{ field: 'account', op: 'eq', value: account }, { field: 'folder', op: 'eq', value: folder }, { field: 'uid', op: 'gt', value: 0 }],
    order: [{ field: 'uid' }], limit: 1,
  });
  return rows[0] ? Number(rows[0].data.uid) : null;
}

/** How many old imported rows the account keeps now, across its folders. */
export async function countImported(io: StoreIo, account: string): Promise<number> {
  io.ensureOpen();
  return await io.store.count(io.ctx, MAIL_MESSAGES_SPACE, {
    where: [
      { field: 'account', op: 'eq', value: account },
      { field: 'origin', op: 'eq', value: 'import' },
    ],
  });
}

/** Keeps the newest imported rows of one account, deleting their marks too. */
export async function trimImported(io: StoreIo, account: string, keep: number): Promise<number> {
  io.ensureOpen();
  if (!Number.isInteger(keep) || keep < 0) return 0;
  return await trimSpace(io, account, keep, 'import');
}

/** The saved state of one folder, or null. */
export async function state(io: StoreIo, account: string, folder: string): Promise<MailFolderState | null> {
  io.ensureOpen();
  const rows = await io.store.find(io.ctx, MAIL_STATE_SPACE, {
    where: [{ field: 'id', op: 'eq', value: stateIdOf(account, folder) }], limit: 1,
  });
  const row = rows[0];
  if (!row) return null;
  return {
    uidValidity: Number(row.data.uidValidity),
    lastUid: Number(row.data.lastUid),
    ...(typeof row.data.backfillBelow === 'number' && row.data.backfillBelow > 0 ? { backfillBelow: row.data.backfillBelow } : {}),
    ...(typeof row.data.baselineAt === 'number' ? { baselineAt: row.data.baselineAt } : {}),
    ...(typeof row.data.lastSyncAt === 'number' ? { lastSyncAt: row.data.lastSyncAt } : {}),
    ...(typeof row.data.importNextUid === 'number' ? { importNextUid: row.data.importNextUid } : {}),
    ...(typeof row.data.importToUid === 'number' ? { importToUid: row.data.importToUid } : {}),
    ...(typeof row.data.importUidValidity === 'number' ? { importUidValidity: row.data.importUidValidity } : {}),
    ...(typeof row.data.importDone === 'boolean' ? { importDone: row.data.importDone } : {}),
    ...(importFailuresOf(row.data.importFailures) ? { importFailures: importFailuresOf(row.data.importFailures) } : {}),
    ...(typeof row.data.importStored === 'number' ? { importStored: row.data.importStored } : {}),
    ...(typeof row.data.importSkipped === 'number' ? { importSkipped: row.data.importSkipped } : {}),
    ...(typeof row.data.importStartedAt === 'number' ? { importStartedAt: row.data.importStartedAt } : {}),
    ...(typeof row.data.importUpdatedAt === 'number' ? { importUpdatedAt: row.data.importUpdatedAt } : {}),
  };
}

/** The newest `keep` notified rows of one account; the mark goes with each row it trims. */
export async function trim(io: StoreIo, account: string, keep: number): Promise<number> {
  io.ensureOpen();
  return await trimSpace(io, account, keep, 'sync');
}

/**
 * The body of a message that was kept with its headers only, fetched when the reader opened it.
 * The message row and the copy the list shows (`snippet`) change together; the UID and the
 * Message-ID were checked by the caller.
 */
export async function saveBody(io: StoreIo, id: string, mail: ParsedMail): Promise<void> {
  io.ensureOpen();
  await io.store.batch(io.ctx, [
    {
      op: 'update', space: MAIL_MESSAGES_SPACE, id,
      data: {
        text: cleanMailText(mail.text, { lines: true }),
        html: cleanOptional(mail.html, { lines: true }),
        attachments: JSON.stringify(attachmentsOf(mail)),
        hasAttachments: mail.hasAttachments,
        bodyMissing: false,
      },
    },
    { op: 'update', space: MAIL_MARKS_SPACE, id, data: { snippet: cleanMailText(mail.snippet, { max: 240 }) } },
  ]);
}

/** The newest `keep` rows of one folder: the person's cap is per folder, not per account. */
export async function trimFolder(io: StoreIo, account: string, folder: string, keep: number): Promise<number> {
  io.ensureOpen();
  if (!Number.isInteger(keep) || keep < 0) return 0;
  return await trimSpace(io, account, keep, 'sync', folder);
}

/**
 * The rows of these ids that hold work not yet in the account: a mark that still has to be written
 * (`\Seen` or `\Flagged` waiting), a manual move inside its undo window, or a draft that is still
 * pending, being sent or of unknown result. A trim never deletes them: the person's click would be
 * lost with the row.
 */
export async function protectedIds(io: StoreIo, ids: string[]): Promise<Set<string>> {
  io.ensureOpen();
  const out = new Set<string>();
  for (let at = 0; at < ids.length; at += 200) {
    const part = ids.slice(at, at + 200);
    const marks = await io.store.find(io.ctx, MAIL_MARKS_SPACE, {
      where: [{ field: 'id', op: 'in', value: part }], limit: part.length,
    });
    for (const mark of marks) {
      const d = mark.data;
      if (d.seenPending === true || d.flaggedPending === true || d.flagsPending === true) out.add(mark.id);
      else if (typeof d.movePendingUntil === 'number' && d.movePendingUntil > 0) out.add(mark.id);
    }
    for (const id of await io.draftMessages(part)) out.add(id);
    for (const id of await io.tagMessages(part)) out.add(id);
  }
  return out;
}

async function trimSpace(io: StoreIo, account: string, keep: number, origin: 'sync' | 'import', folder?: string): Promise<number> {
  if (!Number.isInteger(keep) || keep < 0) return 0;
  const where = [
    { field: 'account', op: 'eq' as const, value: account },
    { field: 'origin', op: 'eq' as const, value: origin },
    { field: 'notified', op: 'eq' as const, value: true },
    ...(folder !== undefined ? [{ field: 'folder' as const, op: 'eq' as const, value: folder }] : []),
  ];
  const total = await io.store.count(io.ctx, MAIL_MESSAGES_SPACE, { where });
  let remove = total - keep;
  let removed = 0;
  // Rows with work waiting are skipped and stay: the trim goes on with the ones after them, in the
  // same order, never stopping at the first page that happens to be all protected.
  let held = 0;
  for (let guard = 0; remove > 0 && guard < 1_000; guard++) {
    const rows = await io.store.find(io.ctx, MAIL_MESSAGES_SPACE, {
      where, order: [{ field: 'receivedAt' }, { field: 'uid' }], limit: 200, offset: held,
    });
    if (!rows.length) break;
    const protectedHere = await protectedIds(io, rows.map((r) => r.id));
    const ids = rows.filter((r) => !protectedHere.has(r.id)).map((r) => r.id).slice(0, remove);
    if (ids.length) {
      await io.store.batch(io.ctx, [
        { op: 'delete', space: MAIL_MESSAGES_SPACE, ids },
        { op: 'delete', space: MAIL_MARKS_SPACE, ids },
      ]);
      await io.tagDropped(ids);
      removed += ids.length;
      remove -= ids.length;
    }
    held += rows.length - ids.length;
  }
  return removed;
}

/** Drops the UID state of an account, for a change of server, user or folders. */
export async function clearState(io: StoreIo, account: string): Promise<number> {
  io.ensureOpen();
  return await deleteSpace(io, MAIL_STATE_SPACE, account);
}

/** Drops the UIDLs an earlier version kept for an account it read by POP. */
export async function clearPop(io: StoreIo, account: string): Promise<number> {
  io.ensureOpen();
  return await deleteSpace(io, MAIL_POP_SPACE, account);
}

/**
 * Drops the POP UIDLs of every account that no longer reads by POP (passed to IMAP or removed), so
 * a stop between saving mail.json and clearing them is cleaned at the next start. Run it again and
 * it finds nothing.
 */
export async function clearPopExcept(io: StoreIo, popAccounts: Set<string>): Promise<number> {
  io.ensureOpen();
  let removed = 0;
  for (let offset = 0; ; ) {
    const rows = await io.store.find(io.ctx, MAIL_POP_SPACE, { order: [{ field: 'id' }], limit: 1_000, offset });
    const gone = rows.filter((r) => !popAccounts.has(String(r.data.account))).map((r) => r.id);
    if (gone.length) removed += await io.store.delete(io.ctx, MAIL_POP_SPACE, gone);
    if (rows.length < 1_000) return removed;
    offset += rows.length - gone.length;
  }
}

/**
 * Unlinks every row of an account from the server: UID 0 and epoch 0. An account an earlier version
 * read by POP saved the POP order number as UID and 1 as epoch, which an IMAP server with the same
 * epoch would take as another message; unlinked, an action answers `stale` or `not-found`. The first
 * IMAP window links again, UID and epoch together, the rows it finds by their id.
 */
export async function unlinkAccount(io: StoreIo, account: string): Promise<number> {
  io.ensureOpen();
  let unlinked = 0;
  for (let offset = 0; ; offset += 500) {
    const rows = await io.store.find(io.ctx, MAIL_MESSAGES_SPACE, {
      where: [{ field: 'account', op: 'eq', value: account }], order: [{ field: 'id' }], limit: 500, offset,
    });
    const linked = rows.filter((r) => Number(r.data.uid) !== 0 || String(r.data.uidValidity) !== '0');
    if (linked.length) await io.store.batch(io.ctx, linked.map((r) => ({ op: 'update' as const, space: MAIL_MESSAGES_SPACE, id: r.id, data: { uid: 0, uidValidity: '0' } })));
    unlinked += linked.length;
    if (rows.length < 500) return unlinked;
  }
}

/** Removing an account removes its messages, marks, state and the UIDLs of an earlier POP. */
export async function deleteAccount(io: StoreIo, account: string): Promise<{ messages: number; marks: number; state: number; pop: number }> {
  io.ensureOpen();
  // They are derived from the messages: they go with them, and asking again writes a new one.
  await deleteSpace(io, MAIL_SUMMARIES_SPACE, account);
  return {
    messages: await deleteSpace(io, MAIL_MESSAGES_SPACE, account),
    marks: await deleteSpace(io, MAIL_MARKS_SPACE, account),
    state: await deleteSpace(io, MAIL_STATE_SPACE, account),
    pop: await deleteSpace(io, MAIL_POP_SPACE, account),
  };
}
