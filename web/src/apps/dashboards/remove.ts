import { api } from '../../api.ts';
import { confirmed } from '../../confirm.ts';
import { deliverablesTick } from '../../deliverables.ts';
import { undoDiscard } from '../../deliverables-turn.ts';
import { appState, t } from '../../store.ts';
import { showToast } from '../../toast.ts';
import type { DashboardItem } from '../../../../src/shared/api.ts';

/**
 * «Borrar el panel» (spec 6), from its row or from the panel opened: asked once, with its name, the
 * trash and the routines that will stop finding it; then its file to Battuta's trash, with
 * «Deshacer». True once it is gone.
 */
export async function removeDashboard(item: DashboardItem): Promise<boolean> {
  const tr = t.value;
  // The routines not known (a request that failed): the question goes without that line, never held by it.
  const routines = await api.dashboardRoutines(item.row.id).then((r) => r.routines, () => [] as string[]);
  const names = new Intl.ListFormat(appState.value?.lang ?? 'es', { type: 'conjunction' }).format(routines.map((n) => `«${n}»`));
  const body = routines.length
    ? `${tr('dashboards.remove.body')} ${tr(routines.length === 1 ? 'dashboards.remove.routine' : 'dashboards.remove.routines', { names })}`
    : tr('dashboards.remove.body');
  if (!(await confirmed({ title: tr('dashboards.remove.title', { title: item.title }), body, action: tr('dashboards.remove.button'), danger: true }))) return false;
  let ids: string[];
  try {
    ids = (await api.removeDashboard(item.row.id)).trashIds;
  } catch (e) {
    showToast(tr('files.failed', { detail: e instanceof Error ? e.message : '' }), undefined, { alert: true });
    return false;
  }
  deliverablesTick.value++;
  showToast(tr('dashboards.remove.done', { title: item.title }), ids.length ? async () => {
    await undoDiscard(ids, item.row);
    deliverablesTick.value++;
  } : undefined);
  return true;
}
