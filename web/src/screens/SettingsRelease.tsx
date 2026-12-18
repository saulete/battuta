import { useEffect, useState } from 'preact/hooks';
import { t, appState } from '../store.ts';
import { Button, Switch } from '../design/primitives.tsx';
import { api, ApiError } from '../api.ts';
import { dayTime } from '../routines.ts';
import { release, loadRelease, confirmUpdate } from '../release.ts';
import { showToast } from '../toast.ts';
import { waitGroups } from '../self-update.ts';
import { restartViewOpen } from '../components/RestartPrepDialog.tsx';
import type { ReleaseUpdateView } from '../../../src/shared/api.ts';

const lang = () => appState.value?.lang ?? 'es';

/** How the last switch ended, until «Entendido». */
function LastSwitch({ last }: { last: NonNullable<ReleaseUpdateView['last']> }) {
  const tr = t.value;
  const seen = async () => { try { release.value = await api.seenRelease(); } catch { /* stays */ } };
  return (
    <div class={`banner${last.ok ? '' : ' su-failed'}`} role={last.ok ? 'status' : 'alert'}>
      <span class="grow">{last.ok ? tr('release.updated', { version: last.to }) : last.reason === 'interrupted' ? tr('release.interrupted', { to: last.to, from: last.from }) : tr('release.wentBack', { to: last.to, from: last.from })}</span>
      <Button variant="link" type="button" onClick={() => void seen()}>{tr('release.understood')}</Button>
    </div>
  );
}

/**
 * Ajustes › Acerca de: published versions. The app and a container look for a newer one; a
 * checkout with git follows main in «Actualizar Battuta» and sees nothing here. A build without
 * trusted keys never looks: it says so, and how to update, never «could not check». The status line
 * always exists and changes its words, so a screen reader hears the result of «Buscar ahora». In the
 * app of one person, «Actualizar» takes the version, waits until Battuta is free and switches.
 */
export function ReleaseBlock() {
  const tr = t.value;
  const v = release.value;
  const [asking, setAsking] = useState(false);
  useEffect(() => { void loadRelease(); }, []);
  if (!v?.mode) return null;
  const check = async () => {
    setAsking(true);
    try { release.value = await api.checkRelease(); } catch { /* the view says what it can */ } finally { setAsking(false); }
  };
  const setOn = async (on: boolean) => {
    try { release.value = await api.setReleaseCheck(on); } catch { /* unchanged */ }
  };
  const a = v.available;
  const u = v.update;
  const busy = asking || v.checking;
  const when = v.checkedAt ? dayTime(lang(), v.checkedAt) : '';
  const updating = !!u && u.phase !== 'idle';
  const canUpdate = !!a && a.action === 'update' && !!u?.enabled && u.phase === 'idle';
  const status = !v.enabled ? (v.off === 'unsigned' ? tr(v.mode === 'container' ? 'release.unsignedContainer' : 'release.unsignedApp') : v.off === 'env' ? tr('release.offEnv') : '')
    : u?.phase === 'downloading' ? tr('release.downloading', { version: u.version ?? '' })
    : u?.phase === 'waiting' ? tr('release.waiting', { version: u.version ?? '', list: waitGroups(tr, u.waitingFor).map((g) => g.line).join('; ') })
    : u?.phase === 'restarting' ? tr('release.restarting', { version: u.version ?? '' })
    : busy ? tr('release.checking')
    : a ? `${tr('release.available', { version: a.version })} ${tr(a.action === 'notify' ? 'release.askAdmin' : a.action === 'installer' ? 'release.useInstaller' : 'release.canUpdate')}`
    : v.failedHere ? tr('release.failedHere', { version: v.failedHere, running: v.running })
    : v.result === 'none' ? tr('release.none', { when })
    : v.result === 'failed' ? tr('release.failed', { when })
    : '';
  const update = () => { if (a) void confirmUpdate(a); };
  const cancel = async () => { try { release.value = await api.cancelRelease(); } catch { /* the view says */ } };
  return (
    <div class="st-section rl-block" role="group" aria-labelledby="rl-title">
      <span id="rl-title" class="label st-sub">{tr('release.title')}</span>
      {/* The app says its version just above, in «Actualizar Battuta». */}
      {v.mode === 'container' && <span class="meta">{tr('release.running', { version: v.running })}</span>}
      {u?.last && !u.last.seen && <LastSwitch last={u.last} />}
      <div class={a || updating ? 'banner' : 'meta'} role="status" aria-live="polite">
        <span class="grow">{status}</span>
        {a && <a class="ds-btn ds-btn--link" href={a.url} target="_blank" rel="noopener noreferrer">{tr('release.notes')}</a>}
      </div>
      {u?.error && <div class="banner su-failed" role="alert"><span class="grow">{tr(`release.error.${u.error}`)}</span></div>}
      {canUpdate && <div class="st-line"><Button variant="primary" type="button" onClick={update}>{tr('release.updateTo', { version: a!.version })}</Button></div>}
      {u?.phase === 'waiting' && (
        <div class="st-line">
          {appState.value?.restartPrep
            ? <Button type="button" ariaHaspopup="dialog" onClick={() => { restartViewOpen.value = true; }}>{tr('restartPrep.title')}</Button>
            : <Button variant="primary" type="button" onClick={() => void api.prepareRestart('update').catch(() => showToast(tr('files.failed', { detail: '' })))}>{tr('restartPrep.prepare')}</Button>}
          <Button type="button" onClick={() => void cancel()}>{tr('release.cancel')}</Button>
        </div>
      )}
      {v.damaged && <div class="banner su-failed" role="alert"><span class="grow">{tr('release.damaged', { version: v.damaged })}</span></div>}
      {v.enabled && !updating && <Button variant="link" type="button" disabled={busy} onClick={() => void check()}>{tr('release.checkNow')}</Button>}
      {v.canSwitch && (
        <div class="st-inline">
          <Switch checked={v.off !== 'setting'} onChange={() => void setOn(v.off === 'setting')} aria-labelledby="rl-switch" />
          <span id="rl-switch" class="label">{tr('release.switch')}</span>
        </div>
      )}
      {v.mode === 'app' && v.off !== 'unsigned' && <span class="meta">{tr('release.privacy')}</span>}
    </div>
  );
}
