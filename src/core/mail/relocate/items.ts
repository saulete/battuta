import type { MailRelocateFrom } from '../../../shared/mail.ts';
import { listedCopiesOnce, type MailListedMessage } from '../store.ts';
import { writeOf } from '../service/flags.ts';
import type { RelocateItem } from './engine.ts';

/** The copies of one thread a move takes, by what is on screen. */
export function chosen(items: MailListedMessage[], from: MailRelocateFrom): MailListedMessage[] {
  if (from.kind === 'folder') return items.filter((one) => String(one.message.data.folder ?? '') === from.folder);
  if (from.kind === 'inbox') return items.filter((one) => one.mark?.data.inbox === true);
  return listedCopiesOnce(items);
}

/**
 * A row as the engine takes it; null for a row not linked to the account (no UID to move), unless
 * `loose` (the old marks), where the engine looks for it by its Message-ID.
 */
export function itemOf(one: MailListedMessage, loose = false): RelocateItem | null {
  const d = one.message.data;
  const uid = Number(d.uid ?? 0);
  const uidValidity = Number(d.uidValidity ?? 0);
  if (!loose && (!(uid > 0) || !(uidValidity > 0))) return null;
  const mark = one.mark?.data ?? {};
  return {
    id: one.message.id,
    folder: String(d.folder ?? 'INBOX'),
    uid,
    uidValidity,
    messageId: typeof d.messageId === 'string' && d.messageId ? d.messageId : null,
    size: Number(d.size ?? 0),
    receivedAt: Number(d.receivedAt ?? 0),
    allMail: mark.allMail === true,
    pending: mark.flagsPending === true && uid > 0 ? writeOf(one.message.id, uid, mark) : null,
  };
}
