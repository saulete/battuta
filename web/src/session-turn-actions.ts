import type { SessionSummary } from '../../src/shared/api.ts';
import { api } from './api.ts';
import { moveDeliverables, pendingDeliverables, restoreDeliverables } from './deliverables-turn.ts';
import { showToast } from './toast.ts';
import { t } from './store.ts';

/** What a session showed and still waits: its files move with the turn's decision. */
const shownDocsOf = (s: SessionSummary) => pendingDeliverables.value.filter((d) => d.sessionId === s.id);

/**
 * «Para luego» and «Listo» end the turn and what it showed (spec 6): a session's own banner, its
 * sheet and the chat all take the same two decisions, with Deshacer. `true`: the server took it.
 */
export async function sessionLater(s: SessionSummary): Promise<boolean> {
  const tr = t.value;
  const shownDocs = shownDocsOf(s);
  const before = shownDocs.length ? await moveDeliverables({ ids: shownDocs.map((d) => d.id) }, 'later').catch(() => []) : [];
  const r = await api.markSeen(s.id, true).catch(() => null);
  if (!r) { await restoreDeliverables(before); return false; }
  showToast(tr('card.laterToast', { name: s.name }), async () => {
    await api.restoreSeen(s.id, r.before, r.unanswered);
    await restoreDeliverables(before);
  });
  return true;
}

export async function sessionDone(s: SessionSummary): Promise<boolean> {
  const tr = t.value;
  const shownDocs = shownDocsOf(s);
  const before = shownDocs.length ? await moveDeliverables({ ids: shownDocs.map((d) => d.id) }, 'done').catch(() => []) : [];
  const r = await api.markSeen(s.id, false).catch(() => null);
  if (!r) { await restoreDeliverables(before); return false; }
  showToast(tr('card.doneToast', { name: s.name }), async () => {
    await api.restoreSeen(s.id, r.before, r.unanswered);
    await restoreDeliverables(before);
  });
  return true;
}

/** «Listo» of a chat already in «Para luego»: it ends the wait, not only the unseen turn. */
export async function sessionLaterDone(s: SessionSummary): Promise<boolean> {
  const tr = t.value;
  const shownDocs = shownDocsOf(s);
  const before = shownDocs.length ? await moveDeliverables({ ids: shownDocs.map((d) => d.id) }, 'done').catch(() => []) : [];
  const r = await api.unansweredDone(s.id).catch(() => null);
  if (!r) { await restoreDeliverables(before); return false; }
  const at = r.before;
  if (at !== null || before.length) {
    showToast(tr('card.doneToast', { name: s.name }), async () => {
      if (at !== null) await api.unansweredRestore({ [s.id]: at });
      await restoreDeliverables(before);
    });
  }
  return true;
}
