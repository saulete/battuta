/**
 * The close of a manual label move's undo window, which moves a Spam move to the account's spam
 * folder or returns it, with its audit line. Archive, the trash and «Mover a» are relocate/; read
 * and the star are service/flags.ts.
 */
import { MailActionError, type MailSpamRef } from '../actions.ts';
import type { MailMoveCommitted } from '../moves.ts';
import type { MailIo } from './deps.ts';

/**
 * The undo window closed. The label is already in Battuta; this moves the received messages of a
 * Spam move to the account's spam folder, and returns only what Battuta moved there when the new
 * label is not Spam. R4/B3: only the ids of that move, and only while each mark still carries its
 * `moveId`, so a message that arrived during the window or a thread changed by another move is
 * never touched. The inbox-only rule keeps Sent and Archive out.
 */
export async function moveCommitted(io: MailIo, move: MailMoveCommitted): Promise<void> {
  try { await io.d.onMoveCommitted?.(move); }
  catch (e) { io.d.log?.(`mail move hook: ${e instanceof Error ? e.message : String(e)}`); }
  if (!io.started() || !io.store?.isOpen()) return;
  const groups = new Map<string, { to: 'spam' | 'inbox'; refs: MailSpamRef[] }>();
  for (const id of move.messages) {
    const row = await io.store.message(id);
    const mark = await io.store.mark(id);
    if (!row || !mark) continue;
    if (mark.data.moveId !== move.id || mark.data.manualLabel !== move.label) continue;
    const accountId = String(row.data.account ?? '');
    const account = io.accounts.account(accountId);
    if (!account?.imap) continue;
    const threadKey = String(row.data.threadKey ?? '');
    const thread = move.threads.find((one) => one.account === accountId
      && (threadKey ? one.thread === threadKey : one.root === id));
    if (!thread) continue;
    const rowFolder = String(row.data.folder ?? '');
    const uid = Number(row.data.uid ?? 0);
    const uidValidity = Number(row.data.uidValidity ?? 0);
    const messageId = typeof row.data.messageId === 'string' && row.data.messageId ? row.data.messageId : null;
    const size = Number(row.data.size ?? 0);
    const receivedAt = Number(row.data.receivedAt ?? 0);
    if (move.label === 'spam') {
      // Only the inbox: never a Sent copy, an archive row or another folder of the account.
      if (rowFolder.trim().toLowerCase() !== 'inbox') continue;
      if (!Number.isInteger(uid) || uid < 1 || !Number.isInteger(uidValidity) || uidValidity < 1) continue;
    } else {
      // Out of spam only when the move started in Spam, and only the copies Battuta put there.
      if (thread.from !== 'spam') continue;
      const movedFolder = typeof mark.data.moveFolder === 'string' ? mark.data.moveFolder : '';
      const movedId = typeof mark.data.moveMessageId === 'string' ? mark.data.moveMessageId : null;
      if (!movedFolder || !movedId) continue;
    }
    const to = move.label === 'spam' ? 'spam' as const : 'inbox' as const;
    const group = groups.get(accountId) ?? { to, refs: [] };
    group.refs.push({
      id,
      folder: move.label === 'spam' ? rowFolder : String(mark.data.moveFolder ?? ''),
      uid: move.label === 'spam' ? uid : 0,
      uidValidity: move.label === 'spam' ? uidValidity : 0,
      messageId: move.label === 'spam' ? messageId : String(mark.data.moveMessageId ?? ''),
      size: move.label === 'spam' ? size : Number(mark.data.moveSize ?? 0),
      receivedAt: move.label === 'spam' ? receivedAt : Number(mark.data.moveReceivedAt ?? 0),
    });
    groups.set(accountId, group);
  }
  for (const [accountId, group] of groups) {
    try {
      // In the account's turn, like archiving: no round of read and star writes beside the move.
      const write = () => io.actions.moveSpam(accountId, group.refs, group.to, { kind: 'person', id: move.by.id });
      const writer = io.flags();
      const result = writer ? await writer.exclusive(accountId, write) : await write();
      if (result.moved.length) {
        // A move in another tab may have replaced a mark while the server was moving: it is that
        // move's now, and this one does not write its folder or clear its fields.
        const updates = [];
        for (const one of result.moved) {
          const current = await io.store.mark(one.ref.id);
          if (!current || current.data.moveId !== move.id) continue;
          updates.push({
            id: one.ref.id,
            data: group.to === 'spam'
              ? {
                moveFolder: result.folder,
                moveMessageId: one.ref.messageId,
                moveSize: one.ref.size,
                moveReceivedAt: one.ref.receivedAt,
              }
              : { moveFolder: null, moveMessageId: null, moveSize: 0, moveReceivedAt: 0, moveUid: 0, moveUidValidity: 0 },
          });
        }
        if (updates.length) await io.store.markMany(updates);
      }
      await auditMove(io, move, accountId, result.moved.length, result.failed.length);
      if (result.failed.length) {
        io.d.publish?.('mail-move-failed', {
          person: move.by.id, account: accountId, label: move.label,
          moved: result.moved.length, failed: result.failed.length,
          error: result.failed[0]!.error.code,
        });
      }
    } catch (e) {
      const error = e instanceof MailActionError ? e.code : 'imap';
      io.d.log?.(`mail spam move ${accountId}: ${e instanceof Error ? e.message : String(e)}`);
      await auditMove(io, move, accountId, 0, group.refs.length);
      io.d.publish?.('mail-move-failed', {
        person: move.by.id, account: accountId, label: move.label,
        moved: 0, failed: group.refs.length, error,
      });
    }
  }
  io.d.publish?.('mail', {});
}

/** The audit line of a committed move: the person, the account and how many moved; never an address. */
async function auditMove(io: MailIo, move: MailMoveCommitted, accountId: string, moved: number, failed: number): Promise<void> {
  try {
    await io.d.audit?.({
      at: (io.d.now ?? Date.now)(),
      principal: move.by.id,
      action: 'mail.spam-move',
      detail: `${accountId}: ${moved} moved, ${failed} failed`,
    });
  } catch (e) {
    io.d.log?.(`mail spam audit: ${e instanceof Error ? e.message : String(e)}`);
  }
}
