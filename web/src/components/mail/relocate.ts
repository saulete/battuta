import type { Key } from '../../../../src/shared/i18n/t.ts';
import type { MailRelocateFrom, MailRelocateTarget, MailRelocateView } from '../../../../src/shared/mail.ts';
import { api } from '../../api.ts';
import { loadMailUnread, mailFilter, mailFolder, refreshMail } from '../../mail.ts';
import { t } from '../../store.ts';
import { showToast } from '../../toast.ts';
import { isInboxTab } from './folders.tsx';

/**
 * «Archivar», «Papelera» and «Mover a», done in the account itself: the list reads again, and the
 * bar says what moved with its «Deshacer» for 15 seconds, which takes back only what moved.
 */

export const ARCHIVE: MailRelocateTarget = { kind: 'archive' };
export const TRASH: MailRelocateTarget = { kind: 'trash' };

/** Threads per request: the route takes up to 500. */
const BATCH = 500;

/** Which copies of the chosen threads move: the folder on screen, the inbox's, or the copy shown. */
export function relocateFrom(): MailRelocateFrom {
  const folder = mailFolder.value;
  if (mailFilter.value === 'folder' && folder) return { kind: 'folder', folder: folder.name };
  return isInboxTab(mailFilter.value) ? { kind: 'inbox' } : { kind: 'copies' };
}

const FAILED: Partial<Record<NonNullable<MailRelocateView['error']>, Key>> = {
  'no-trash': 'mail.noTrash',
  unsupported: 'mail.moveUnsupported',
  unconfirmed: 'mail.moveUnconfirmed',
  stale: 'mail.moveStale',
  denied: 'mail.moveDenied',
};

/** What the bar says after a move: what moved, what did not and why, and a made Archive. */
export function relocatedText(tr: typeof t.value, view: MailRelocateView, to: MailRelocateTarget): string {
  if (!view.moved) {
    if (view.error) return tr(FAILED[view.error] ?? 'mail.moveFailed');
    return tr('mail.nothingToMove');
  }
  const n = view.moved;
  const done = view.failed
    ? tr('mail.movedPartial', { moved: n, failed: view.failed })
    : to.kind === 'archive' ? (n === 1 ? tr('mail.archived') : tr('mail.archivedMany', { n }))
      : to.kind === 'trash' ? (n === 1 ? tr('mail.trashed') : tr('mail.trashedMany', { n }))
        : n === 1 ? tr('mail.movedOne', { label: view.target ?? to.folder }) : tr('mail.movedMany', { n, label: view.target ?? to.folder });
  return view.created ? `${done} ${tr('mail.archiveCreated')}` : done;
}

/** Moves these threads in their account; the bar says it, with «Deshacer» when something moved. */
export async function relocateThreads(ids: readonly string[], to: MailRelocateTarget): Promise<MailRelocateView | null> {
  const tr = t.value;
  const from = relocateFrom();
  const views: MailRelocateView[] = [];
  try {
    for (let at = 0; at < ids.length; at += BATCH) {
      const view = await api.mail.relocate(ids.slice(at, at + BATCH), from, to);
      views.push(view);
      if (view.error && view.failed) break;
    }
  } catch {
    showToast(tr(views.length ? 'mail.movedPartial' : 'mail.moveFailed', { moved: views.reduce((n, v) => n + v.moved, 0), failed: ids.length }), undefined, { alert: true });
    return null;
  } finally {
    refreshMail();
    void loadMailUnread();
  }
  const view = views.reduce<MailRelocateView>((sum, v) => ({
    ...sum, moved: sum.moved + v.moved, failed: sum.failed + v.failed, skipped: sum.skipped + v.skipped,
    target: sum.target ?? v.target, created: sum.created || v.created, ...(sum.error ?? v.error ? { error: sum.error ?? v.error } : {}),
  }), { id: null, moved: 0, failed: 0, skipped: 0, target: null, created: false, expiresAt: 0 });
  const handles = views.flatMap((v) => (v.id ? [v.id] : []));
  const undo = handles.length ? async (): Promise<void> => {
    let failed = 0;
    try {
      for (const id of handles) failed += (await api.mail.relocateUndo(id)).failed;
    } catch {
      failed = Math.max(failed, 1);
    } finally {
      refreshMail();
      void loadMailUnread();
    }
    if (failed) showToast(tr('mail.undoPartial', { n: failed }), undefined, { alert: true });
  } : undefined;
  showToast(relocatedText(tr, view, to), undo, { ms: 15_000, ...(view.moved ? {} : { alert: true }) });
  return view;
}
