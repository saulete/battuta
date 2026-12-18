import { connection, t, appState, go, pageUpdated, now } from '../store.ts';
import { Button } from '../design/primitives.tsx';
import { limitReached, limitHoldsClaude } from '../usage.ts';
import { when } from '../routines.ts';
import { retryNow } from '../events.ts';
import { api } from '../api.ts';
import { selfUpdate, updateFailed } from '../self-update.ts';
import type { RestartPrepView } from '../../../src/shared/api.ts';
import { useState } from 'preact/hooks';
import { showToast } from '../toast.ts';
import { askConfirm } from '../confirm.ts';
import { restartViewOpen } from './RestartPrepDialog.tsx';
import { slowLoads } from '../patient.ts';

/** «Battuta se ha actualizado · Recargar»: the tab still runs the page from before an update. */
export function UpdateBar() {
  if (!pageUpdated.value || connection.value.kind === 'lost') return null;
  return (
    <div class="connection-bar update-bar ds-ui" role="status" aria-live="polite">
      <span class="what">{t.value('connection.updated')}</span>
      <Button variant="primary" size="sm" type="button" onClick={() => location.reload()}>{t.value('connection.reload')}</Button>
    </div>
  );
}

/** An update that failed, said once at the top until looked at: the reason is in Ajustes. */
export function SelfUpdateBar() {
  if (!updateFailed.value || connection.value.kind === 'lost') return null;
  const l = selfUpdate.value!.last!;
  const seen = () => { selfUpdate.value = { ...selfUpdate.value!, last: { ...l, seen: true } }; void api.seenSelfUpdate().catch(() => {}); };
  return (
    <div class="connection-bar update-bar ds-ui" role="status" aria-live="polite">
      <span class="dot dot-yours" aria-hidden="true" />
      <span class="what">{t.value(l.relaunch ? 'selfUpdate.barRelaunch' : l.rolledBack && l.restarted !== false ? 'selfUpdate.bar' : 'selfUpdate.barDown')}</span>
      <Button size="sm" type="button" onClick={() => { seen(); go('settings', 'about'); }}>{t.value('selfUpdate.barSee')}</Button>
      <Button variant="ghost" size="sm" type="button" onClick={seen}>{t.value('selfUpdate.barOk')}</Button>
    </div>
  );
}

export function ConnectionBar() {
  const c = connection.value;
  // While Battuta does not answer, what would change something is disabled with the reason (spec 6).
  if (c.kind === 'lost') document.documentElement.dataset.offline = '1';
  else delete document.documentElement.dataset.offline;
  if (c.kind !== 'lost') return null;
  return (
    <div class="connection-bar ds-ui" role="status" aria-live="polite">
      <span class="dot dot-yours pulse" aria-hidden="true" />
      <span class="what">{t.value('connection.lostLine', { seconds: c.retryIn })}</span>
      <Button size="sm" type="button" onClick={retryNow}>{t.value('connection.retryNow')}</Button>
    </div>
  );
}

/**
 * «Battuta tarda en responder» (issue 117): a list the page asked for has not answered for a while, or
 * failed and is tried again. What is on screen stays; it goes when the answer comes.
 */
export function SlowBar() {
  if (slowLoads.value === 0 || connection.value.kind === 'lost') return null;
  return (
    <div class="connection-bar ds-ui" role="status" aria-live="polite">
      <span class="dot dot-yours pulse" aria-hidden="true" />
      <span class="what">{t.value('connection.slow')}</span>
    </div>
  );
}

/** Nothing new starts: held before a deploy, or stopping and letting what runs end. */
export function GateBar() {
  const g = appState.value?.gate;
  if (!g || connection.value.kind === 'lost') return null;
  const prep = appState.value?.restartPrep;
  // A deploy's wait is the server's: the plain «se está parando» line, nothing to cancel or cut.
  if (prep && prep.phase !== 'idle' && prep.kind !== 'drain') return <RestartPrepBar prep={prep} />;
  // A hold that ran out says so by itself too; the server's event may come a moment later.
  const held = g.heldUntil !== null && g.heldUntil > now.value;
  if (!g.draining && !held && prep?.kind !== 'drain') return null;
  return (
    <div class="connection-bar ds-ui" role="status" aria-live="polite">
      <span class="dot dot-yours" aria-hidden="true" />
      <span class="what">{t.value(g.draining || prep?.kind === 'drain' ? 'connection.gateDraining' : 'connection.gateHeld')}</span>
    </div>
  );
}

/**
 * A prepared restart under way (spec 5): how many lines it still waits for and, once the wait ran
 * out, when it restarts by itself; «Reiniciar ya» and «Cancelar». The full view comes later.
 */
function RestartPrepBar({ prep }: { prep: RestartPrepView }) {
  const tr = t.value;
  const lang = appState.value?.lang ?? 'es';
  const [busy, setBusy] = useState(false);
  const left = prep.rows.filter((r) => r.state !== 'stopped' && !r.skipped).length;
  const time = (at: number) => new Intl.DateTimeFormat(lang, { timeStyle: 'short' }).format(at);
  const asking = prep.phase === 'asking' && !!prep.goesAt;
  // A close is the same wait, said as a close.
  const close = prep.kind === 'close';
  const what = prep.phase === 'restarting' ? tr(close ? 'close.closing' : 'restartPrep.restarting')
    : asking ? tr(close ? 'close.asking' : 'restartPrep.asking', { time: time(prep.goesAt!) })
    : tr(close ? 'close.waiting' : 'restartPrep.waiting', { n: left });
  // Each button waits for its answer and says when it fails (a 409: it already went or was cancelled).
  const act = (f: typeof api.restartPrepNow) => async () => {
    setBusy(true);
    try { await f(); } catch { showToast(tr('restartPrep.failed')); } finally { setBusy(false); }
  };
  // «Reiniciar ya» cuts what still works: asked first, as «Reiniciar Battuta» does.
  const restartNow = () => askConfirm({ title: tr(close ? 'close.nowTitle' : 'restartPrep.nowTitle'), body: tr(close ? 'close.nowBody' : 'restartPrep.nowBody', { n: left }), action: tr(close ? 'close.now' : 'restartPrep.now'), danger: true, onYes: act(api.restartPrepNow) });
  return (
    <div class="connection-bar ds-ui">
      <span class="dot dot-yours pulse" aria-hidden="true" />
      {/* Its own live region, without the buttons: the end of the wait (it restarts by itself soon) is said at once. */}
      <span class="what" role={asking ? 'alert' : 'status'} aria-live={asking ? 'assertive' : 'polite'}>{what}</span>
      {prep.phase !== 'restarting' && <>
        {prep.phase === 'asking' && <Button size="sm" type="button" disabled={busy} onClick={act(api.restartPrepWaitMore)}>{tr('restartPrep.waitMore')}</Button>}
        <Button size="sm" type="button" disabled={busy} onClick={restartNow}>{tr(close ? 'close.now' : 'restartPrep.now')}</Button>
        <Button variant="ghost" size="sm" type="button" disabled={busy} onClick={act(api.restartPrepCancel)}>{tr('restartPrep.cancel')}</Button>
      </>}
      <Button variant="ghost" size="sm" type="button" ariaHaspopup="dialog" onClick={() => { restartViewOpen.value = true; }}>{tr('restartPrep.see')}</Button>
    </div>
  );
}

/**
 * «Battuta se reinició y retomó N sesiones» (spec 5): once, the next time the person looks, with
 * the names of their sessions; «Entendido» says it was seen.
 */
export function ResumedBar() {
  const r = appState.value?.restartResumed;
  if (!r || !r.sessions.length || connection.value.kind === 'lost') return null;
  const tr = t.value;
  const names = r.sessions.slice(0, 5).map((x) => x.name).join(', ') + (r.sessions.length > 5 ? '…' : '');
  return (
    <div class="connection-bar ds-ui" role="status" aria-live="polite">
      <span class="what">{tr(r.sessions.length === 1 ? 'restartPrep.resumedOne' : 'restartPrep.resumedN', { n: r.sessions.length, names })}</span>
      {/* Refused (not this Battuta's person): it goes from this tab anyway, it was read. */}
      <Button size="sm" type="button" onClick={() => void api.seenRestartResumed().catch(() => { if (appState.value) appState.value = { ...appState.value, restartResumed: null }; })}>{tr('restartPrep.seen')}</Button>
    </div>
  );
}

/**
 * After «Cerrar Battuta»: the sessions it stopped wait for the person, who may have closed to
 * stop for the day. «Retomar N sesiones» or «Dejarlas» (they keep their «Seguir» card); 12 h after
 * closing it is not offered any more.
 */
export function CloseResumeBar() {
  const r = appState.value?.closeResume;
  const [busy, setBusy] = useState(false);
  if (!r || !r.sessions.length || connection.value.kind === 'lost' || now.value - r.at > 12 * 3_600_000) return null;
  const tr = t.value;
  const n = r.sessions.length;
  const names = r.sessions.slice(0, 5).map((x) => x.name).join(', ') + (n > 5 ? '…' : '');
  const answer = (resume: boolean) => async () => {
    setBusy(true);
    try { await api.afterClose(resume); } catch { showToast(tr('close.resumeFailed')); }
    // Answered (or already gone): it leaves this tab either way; the server's event says so to the others.
    if (appState.value) appState.value = { ...appState.value, closeResume: null };
    setBusy(false);
  };
  return (
    <div class="connection-bar ds-ui">
      <span class="what" role="status" aria-live="polite">{tr(n === 1 ? 'close.waitingOne' : 'close.waitingN', { n, names })}</span>
      <Button variant="primary" size="sm" type="button" disabled={busy} onClick={answer(true)}>{n === 1 ? tr('close.resumeOne') : tr('close.resume', { n })}</Button>
      <Button variant="ghost" size="sm" type="button" disabled={busy} onClick={answer(false)}>{tr('close.leave')}</Button>
    </div>
  );
}

/** «Límite alcanzado · vuelve a las HH:MM» (spec 6), only while it holds something of Claude's (6.22). */
export function LimitBar() {
  const l = limitReached.value;
  if (!l || !limitHoldsClaude.value) return null;
  const lang = appState.value?.lang ?? 'es';
  return (
    <div class="limit-bar ds-ui" role="status" aria-live="polite">
      <span class="limit-title">{t.value(l.type === 'five_hour' ? 'limit.title5h' : 'limit.title')}</span>
      <span class="limit-text">{l.resetsAt === null ? t.value('limit.waitNoTime')
        : new Date(l.resetsAt).toDateString() === new Date().toDateString() ? t.value('limit.waitUntilTime', { time: new Intl.DateTimeFormat(lang, { timeStyle: 'short' }).format(l.resetsAt) })
        : t.value('limit.waitUntil', { when: when(lang, l.resetsAt) })}</span>
      <Button size="sm" type="button" onClick={() => go('usage')}>{t.value('limit.seeUsage')}</Button>
    </div>
  );
}
