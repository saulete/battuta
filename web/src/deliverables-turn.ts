import { signal } from '@preact/signals';
import { api } from './api.ts';
import { isOn } from './modules.ts';
import { route, routeId, t } from './store.ts';
import { showToast } from './toast.ts';
import { userActed } from './user-acted.ts';
import type { DeliverableAction, DeliverableBefore, DeliverableRow, DeliverableTarget } from '../../src/shared/api.ts';

/**
 * Entregables in Te toca: what is new («Para ver») and what was set aside («Para luego»), once
 * per content, newest first. Read with the whole state and again on each `deliverables` event;
 * nothing with Entregables off.
 */
export const pendingDeliverables = signal<DeliverableRow[]>([]);

let reading: Promise<void> | null = null;
let again = false;
/** One read at a time: the events at the end of a turn come together, so one more read after it. */
export function loadPendingDeliverables(): Promise<void> {
  if (reading) { again = true; return reading; }
  reading = (async () => {
    try {
      do {
        again = false;
        if (!isOn('deliverables')) { pendingDeliverables.value = []; continue; }
        pendingDeliverables.value = (await api.deliverables('?pending=1')).delivered;
      } while (again);
    } catch { /* kept as it was: the next event reads again */ } finally { reading = null; }
  })();
  return reading;
}

/**
 * The trash entries a «Borrar» or «Descartar» made: one per copy of that content (also under another
 * name or in another project), so Deshacer brings them all back.
 */
export const discardedEntries = (r: { trashId: string | null; trashIds?: string[] }): string[] =>
  r.trashIds?.length ? r.trashIds : r.trashId ? [r.trashId] : [];

/**
 * Deshacer of «Borrar» or «Descartar»: every trash entry back, one that fails never stopping the
 * rest, then the row's state as it was (new, set aside), so an immediate Deshacer leaves it exactly
 * as it was. A «Restaurar» from the trash, later, brings it back seen. False: some entry failed.
 */
export async function undoDiscard(entries: string[], row: Pick<DeliverableRow, 'id' | 'state'>): Promise<boolean> {
  let ok = true;
  for (const id of entries) { try { await api.restoreTrash(id); } catch { ok = false; } }
  if (row.state) await restoreDeliverables([{ id: row.id, state: row.state }]).catch(() => { ok = false; });
  if (!ok) showToast(t.value('deliverables.restoreFailed'));
  return ok;
}

/** A move on where rows stand; what each was, for Deshacer. */
export const moveDeliverables = (target: DeliverableTarget, action: DeliverableAction): Promise<DeliverableBefore[]> =>
  api.deliverableState(target, action).then((r) => r.before);

/** Deshacer of a move. */
export const restoreDeliverables = (items: DeliverableBefore[]): Promise<unknown> =>
  items.length ? api.restoreDeliverableStates(items) : Promise.resolve();

/**
 * Opened, downloaded or enlarged, from anywhere: seen. A gesture, never in the way of what it does,
 * so a refusal (Entregables off, a file not delivered) is left unsaid.
 */
export function deliverableOpened(target: DeliverableTarget): void {
  void api.deliverableState(target, 'opened').catch(() => {});
}

/** For a row of Entregables: only one that still has something to end. */
export function rowOpened(row: Pick<DeliverableRow, 'id' | 'marked' | 'state'>): void {
  if (row.marked && (row.state === 'new' || row.state === 'glimpsed')) deliverableOpened({ ids: [row.id] });
}

/**
 * The `deliverables` event of a file shown, as it comes: with its chat on screen, the same
 * signal as a turn watched as it ends (Session.tsx: the chat in front, the page visible, and the
 * person acted in it), it is seen in the chat. Only live: never what is replayed after a reconnect
 * or applied after reading the whole state (`live` false), never by loading a chat's history.
 */
export function deliverableShown(data: unknown, live: boolean): void {
  const d = data as { id?: unknown; sessionId?: unknown };
  if (!live || typeof d.id !== 'string' || typeof d.sessionId !== 'string') return;
  if (document.hidden || !userActed.value || route.value !== 'session' || routeId.value !== d.sessionId) return;
  void api.deliverableState({ ids: [d.id] }, 'glimpsed').catch(() => {});
}
