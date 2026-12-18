import type { Key } from '../../../../src/shared/i18n/t.ts';
import { api } from '../../api.ts';
import { loadMailUnread, refreshMail } from '../../mail.ts';
import type { t } from '../../store.ts';
import { showToast } from '../../toast.ts';

/** What a click changes on a thread: read or the star (archiving and the trash are relocate.ts). */
export type MailThreadPatch = { seen?: boolean; flagged?: boolean };

/** A thread as it was before the click: its id, and whether it was unread (for read and unread). */
export interface MailMarkedThread { id: string; unread?: boolean }

/**
 * How many threads go to the server at once: one request each (the route marks one thread), so a
 * big selection goes in tandas of this many, one after the other, never all together.
 */
export const MARK_BATCH = 10;

/** The same change undone: each field back to its other value. */
export const undoOf = (patch: MailThreadPatch): MailThreadPatch =>
  Object.fromEntries(Object.entries(patch).map(([key, value]) => [key, !value])) as MailThreadPatch;

/**
 * The threads the click really changed, the only ones «Deshacer» takes back: for read or unread,
 * those that were the other way before it (a read thread marked read stays read after the undo).
 */
export const changedBy = (threads: readonly MailMarkedThread[], patch: MailThreadPatch): MailMarkedThread[] =>
  patch.seen === undefined ? [...threads] : threads.filter((thread) => !!thread.unread === patch.seen);

/** What the bar says after marking `n` threads read or unread. */
export function markedText(tr: typeof t.value, patch: MailThreadPatch, n: number): string {
  const [one, many]: [Key, Key] = patch.seen ? ['mail.markedRead', 'mail.markedReadMany'] : ['mail.markedUnread', 'mail.markedUnreadMany'];
  return n === 1 ? tr(one) : tr(many, { n });
}

/** Sends one change to these threads in tandas of `MARK_BATCH`; it stops at the first refusal. */
async function send(ids: readonly string[], patch: MailThreadPatch): Promise<void> {
  for (let at = 0; at < ids.length; at += MARK_BATCH) {
    await Promise.all(ids.slice(at, at + MARK_BATCH).map((id) => api.mail.markThread(id, patch)));
  }
}

/**
 * Marks one or several threads, then the list, the tabs' numbers and the other panes read again,
 * and the bar says it with its «Deshacer» for 15 seconds, which takes back only what the click
 * changed. It throws when the server refused (the list reads again all the same, so it shows what
 * went): the caller says so in its own place.
 */
export async function markThreads(threads: readonly MailMarkedThread[], patch: MailThreadPatch, text: string): Promise<void> {
  const changed = changedBy(threads, patch).map((thread) => thread.id);
  try {
    await send(threads.map((thread) => thread.id), patch);
  } finally {
    refreshMail();
    void loadMailUnread();
  }
  const undo = undoOf(patch);
  showToast(text, async () => {
    try {
      await send(changed, undo);
    } finally {
      refreshMail();
      void loadMailUnread();
    }
  }, { ms: 15_000 });
}
