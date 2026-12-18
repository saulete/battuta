import { t, openSession } from '../../../store.ts';
import { sessions } from '../../../sessions.ts';
import { api, ApiError } from '../../../api.ts';
import { askConfirm } from '../../../confirm.ts';
import { showToast } from '../../../toast.ts';
import { loadRoutines } from '../../../routines.ts';
import { Button } from '../../../design/primitives.tsx';
import { DesignIcon } from '../../../design/Icon.tsx';
import type { RoutineView } from '../../../../../src/shared/api.ts';

/**
 * The change with AI that is half done: it stays at the top of Ajustes while the fields the session
 * can change wait (the same draft, never written over). Its two ways out are the old Editar's.
 */
export function PendingBanner({ r }: { r: RoutineView }) {
  const tr = t.value;
  const editing = r.editing!;
  const session = sessions.value.find((x) => x.id === editing.sessionId);
  const open = () => openSession(editing.sessionId, { from: { kind: 'routines', key: `r-${r.id}` } });
  const discard = () => void askConfirm({
    title: tr('automate.edit.discard'),
    body: tr('automate.edit.discardConfirm', { name: r.name }),
    action: tr('automate.edit.discard'),
    danger: true,
    onYes: async () => {
      try {
        await api.automationDiscard(editing.sessionId, { kind: 'routine', id: r.id });
        showToast(tr('automate.edit.discarded'));
        void loadRoutines().catch(() => {});
      } catch (e) {
        showToast(e instanceof ApiError && e.status === 409 ? tr('automate.edit.draftMoved') : tr('files.failed', { detail: e instanceof Error ? e.message : '' }));
        void loadRoutines().catch(() => {});
      }
    },
  });
  return (
    <div class="rt-settings-banner" role="note">
      <DesignIcon name="sparkles" size={16} class="rt-settings-banner-mark" />
      <div class="rt-settings-banner-text">
        <b>{tr('routines.settings.pendingTitle')}</b>
        <p class="meta">{tr('routines.settings.pendingBody', { name: session?.name ?? editing.sessionId.slice(0, 8) })}</p>
      </div>
      <div class="actions">
        <Button size="sm" onClick={open}>{tr('routines.settings.pendingOpen')}</Button>
        <Button size="sm" variant="link" onClick={discard}>{tr('routines.settings.pendingDiscard')}</Button>
      </div>
    </div>
  );
}
