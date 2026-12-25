import { signal } from '@preact/signals';
import { api, ApiError } from './api.ts';
import { keepFormNow } from './automation.ts';
import { dropDraft, flushDraft } from './catalog.ts';
import { forgetKeptTabsFor } from './panels/FilesPanel.tsx';
import { forgetSession, sessionById } from './sessions.ts';

/** What a session's list and its menu do to it: Cerrar, Archivar, Borrar and Retomar. */
export type LifeAction = 'close' | 'archive' | 'delete' | 'reopen';

/**
 * Why it was not done: what was typed could not be saved (nothing else was asked), it was closed but
 * not deleted, a process has it open, nobody can tell whether one does, the trash could not note it
 * down, it is not there any more, or anything else.
 */
export type LifeWhy = 'draft' | 'closedOnly' | 'running' | 'unknown' | 'trash' | 'gone' | 'failed';

/** `removed`: it only waited for its first message and went as it was closed: nothing to undo. */
export type LifeResult = { done: true; removed?: true } | { done: false; why: LifeWhy; error?: unknown };

/** The sessions with an action going on, by id: their buttons wait and their row says so. */
export const lifeBusy = signal<ReadonlyMap<string, LifeAction>>(new Map());

function setBusy(id: string, action: LifeAction | null): void {
  const next = new Map(lifeBusy.peek());
  if (action) next.set(id, action); else next.delete(id);
  lifeBusy.value = next;
}

const WHY: Readonly<Record<string, LifeWhy>> = { 'still-running': 'running', unknown: 'unknown', 'trash-unsaved': 'trash' };
function whyOf(e: unknown): LifeWhy {
  if (!(e instanceof ApiError)) return 'failed';
  if ((e.body as { closed?: unknown } | null)?.closed === true) return 'closedOnly';
  return e.status === 404 ? 'gone' : WHY[e.message] ?? 'failed';
}

async function ask(action: LifeAction, id: string): Promise<LifeResult> {
  if (action === 'reopen') { await api.reopen(id); return { done: true }; }
  if (action === 'archive') { await api.archive(id); return { done: true }; }
  if (action === 'close') {
    // The «Automatizar» form as it is now, kept before the close: a session that only waited for its
    // first message is kept by the server when its form holds the person's changes.
    await keepFormNow(id).catch(() => {});
    return (await api.closeSession(id))?.removed ? { done: true, removed: true } : { done: true };
  }
  // An open one is closed first, by the server and in the same operation: a tab closed halfway
  // leaves nothing half done.
  await api.removeSession(id, sessionById(id)?.status === 'open')
    // Deleted meanwhile, from another tab: what was asked for is done.
    .catch((e: unknown) => { if (whyOf(e) !== 'gone') throw e; });
  forgetKeptTabsFor('session', id);
  dropDraft(id);
  forgetSession(id);
  return { done: true };
}

/**
 * One action on one session, with no question and no notice: whoever asks for it says what happened.
 * What is typed in its box is saved first (closing joins the queue after it, a delete keeps it in the
 * trash); if it cannot be saved, nothing else is asked.
 */
export async function runLife(action: LifeAction, id: string): Promise<LifeResult> {
  setBusy(id, action);
  try {
    if (action !== 'reopen' && !(await flushDraft(id))) return { done: false, why: 'draft' };
    return await ask(action, id);
  } catch (error) {
    return { done: false, why: whyOf(error), error };
  } finally {
    setBusy(id, null);
  }
}
