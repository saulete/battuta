import { useEffect, useState } from 'preact/hooks';
import { t, routeQuery } from '../../store.ts';
import { api, type CloudRoutineView } from '../../api.ts';
import { shownCloud } from '../../usage.ts';
import { dayTime, CLOUD_ROUTINES_URL } from '../../routines.ts';
import { cloudRunStatus } from '../CloudRun.tsx';
import { AutomateCanvas, canvasAddress, canvasTabOf, type CanvasTab } from '../automate-canvas.tsx';
import { CloudRunVista, CloudVista } from '../automate-vista.tsx';
import { showToast } from '../../toast.ts';
import { askConfirm } from '../../confirm.ts';
import { ago } from '../../format.ts';
import { ActionMenu, Button, IconButton, PaperSheet, TypeLabel } from '../../design/primitives.tsx';
import type { CloudRunView } from '../../../../src/shared/api.ts';
import { lang } from './parts.tsx';

const CLOUD_URL = CLOUD_ROUTINES_URL;

interface CloudAction { (): Promise<void> }

export function CloudDetail({ c }: { c: CloudRoutineView }) {
  const tr = t.value;
  const l = lang();
  // The runs as Battuta last read them (its file, no service session); reading them again is a click.
  const [saved, setSaved] = useState<{ at: number; runs: CloudRunView[] } | null>(null);
  const [loadingRuns, setLoadingRuns] = useState(false);
  useEffect(() => {
    let on = true;
    void api.cloudSavedRuns(c.id).then((s) => { if (on) setSaved(s); }, () => {});
    return () => { on = false; };
  }, [c.id]);
  const busy = shownCloud.value.busy;
  const act = (title: string, action: string, fn: CloudAction) => askConfirm({ title, body: tr('cloud.where'), action, onYes: async () => {
    try { await fn(); showToast(tr('cloud.done')); } catch (e) { showToast(tr('files.failed', { detail: e instanceof Error ? e.message : '' })); }
  } });
  const loadRuns = () => { setLoadingRuns(true); void api.cloudRuns(c.id).then((runs) => setSaved({ at: Date.now(), runs }), () => showToast(tr('cloud.failed', { when: '' }))).finally(() => setLoadingRuns(false)); };
  const runs = saved?.runs ?? null;
  // RemoteTrigger can neither edit nor delete (spec 6): both open claude.ai.
  const openCloud = () => { window.open(CLOUD_URL, '_blank', 'noopener,noreferrer'); };
  const tabs: CanvasTab[] = ['vista', 'runs'];
  const tab = canvasTabOf(tabs);
  const openedRun = tab === 'runs' ? routeQuery.value.get('run') : null;
  const closeRun = () => canvasAddress({ tab: 'runs' }, { replace: true });
  return (
    <AutomateCanvas
      item={{
        kind: 'routine',
        title: c.name || c.id,
        meta: <><TypeLabel>{tr('cloud.cls')}</TypeLabel>{!c.enabled && <TypeLabel tone="amber">{tr('routines.pausedWord')}</TypeLabel>}</>,
        readOnly: true,
        tabs,
        runs: runs?.length,
      }}
      tab={tab}
      onTab={(x) => canvasAddress({ tab: x }, { replace: true })}
      actions={<>
        {openedRun && <IconButton icon="close" label={tr('automate.canvas.closeRun')} onClick={closeRun} />}
        <Button variant="primary" size="sm" icon="play" disabled={busy} onClick={() => act(tr('cloud.confirmRun', { name: c.name }), tr('cloud.runNow'), () => api.runCloud(c.id))}>{tr('cloud.runNow')}</Button>
        <ActionMenu label={tr('automate.moreActions')} items={[
          { label: tr(c.enabled ? 'cloud.pause' : 'cloud.resume'), icon: c.enabled ? 'stop' : 'play', disabled: busy, onClick: () => act(tr(c.enabled ? 'cloud.confirmPause' : 'cloud.confirmResume', { name: c.name }), tr(c.enabled ? 'cloud.pause' : 'cloud.resume'), () => api.enableCloud(c.id, !c.enabled)) },
          { label: tr('routines.askChange'), icon: 'external', onClick: openCloud },
          { label: tr('cloud.removeThere'), icon: 'external', danger: true, sep: true, onClick: openCloud },
        ]} />
      </>}
    >
      {tab === 'runs' ? (
        openedRun ? <CloudRunVista routineId={c.id} runId={openedRun} /> : (
          <PaperSheet>
            <div class="ac-runs">
              {runs ? (
                <>
                  {runs.length === 0 ? <p class="ac-runs-empty">{tr('routines.noRuns')}</p> : runs.map((x) => (
                    <div key={x.id} class="ac-run">
                      <span class="ac-run-when">{x.at ? dayTime(l, x.at, Date.now(), true) : '—'}</span>
                      <span class="ac-run-state">{cloudRunStatus(x.status)}</span>
                      <span class="ac-run-note" title={x.title}>{x.title}</span>
                      <span class="ac-run-docs" />
                      <button type="button" class="ac-run-open" onClick={() => canvasAddress({ tab: 'runs', run: x.id })}>{tr('automate.canvas.openRun')}</button>
                    </div>
                  ))}
                  <p class="ac-lead">{tr('cloudRun.readAgo', { when: ago(l, saved!.at) })} · <Button variant="link" type="button" disabled={busy || loadingRuns} onClick={loadRuns}>{tr(loadingRuns ? 'cloudRun.loading' : 'cloudRun.readAgain')}</Button></p>
                </>
              ) : <Button size="sm" class="rt-load-runs" disabled={busy || loadingRuns} onClick={loadRuns}>{tr(loadingRuns ? 'cloud.refreshing' : 'cloud.runs')}</Button>}
              <p class="ac-lead">{tr('cloud.runsNote')}</p>
            </div>
          </PaperSheet>
        )
      ) : <CloudVista c={c} />}
    </AutomateCanvas>
  );
}
