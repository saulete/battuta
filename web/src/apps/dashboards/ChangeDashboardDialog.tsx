import { useState } from 'preact/hooks';
import type { VNode } from 'preact';
import { api } from '../../api.ts';
import { Button, Dialog, Field, Input } from '../../design/primitives.tsx';
import { t } from '../../store.ts';
import { DASHBOARD_WANT_MAX, type DashboardItem } from '../../../../src/shared/api.ts';
import { projectName } from '../../sessions.ts';
import { launchFailed, launchSession } from './launch.ts';

/**
 * «Cambiar este panel» (spec 6): what to change, if the person says it here, then a session in the
 * panel's project that finds it, asks what is missing and writes the same panel again.
 */
export function ChangeDashboardDialog({ item, onClose }: { item: DashboardItem; onClose: () => void }): VNode {
  const tr = t.value;
  const [want, setWant] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const start = async () => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      const opened = await launchSession((folderTrust) => api.changeDashboard({
        id: item.row.id,
        ...(want.trim() ? { want: want.trim() } : {}),
        ...(folderTrust ? { folderTrust } : {}),
      }));
      if (opened) onClose();
    } catch (e) {
      setError(launchFailed(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog
      class="bt-dash-change"
      title={tr('dashboards.change.dialogTitle')}
      describedBy="bt-dash-change-intro"
      onClose={onClose}
      actions={<>
        <Button type="button" onClick={onClose}>{tr('dashboards.new.cancel')}</Button>
        <Button variant="primary" type="button" ai disabled={busy} onClick={() => void start()}>{tr('dashboards.new.start')}</Button>
      </>}
    >
      <p id="bt-dash-change-intro" class="ds-meta">{tr('dashboards.change.dialogIntro', { project: projectName(item.row.projectPath), title: item.title })}</p>
      <Field label={tr('dashboards.change.want')}>
        <Input
          value={want}
          maxLength={DASHBOARD_WANT_MAX}
          placeholder={tr('dashboards.change.wantPlaceholder')}
          onInput={(e) => setWant((e.target as HTMLInputElement).value)}
          onKeyDown={(e) => { if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); void start(); } }}
        />
      </Field>
      {error ? <p class="error" role="alert">{error}</p> : null}
    </Dialog>
  );
}
