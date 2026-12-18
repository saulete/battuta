import { useRef, useState } from 'preact/hooks';
import { effect, signal } from '@preact/signals';
import { anchorToChat, appState, openSession, now, t } from '../store.ts';
import { Button, Dialog } from '../design/primitives.tsx';
import { api } from '../api.ts';
import { askConfirm, confirmState } from '../confirm.ts';
import { showToast } from '../toast.ts';
import type { RestartRow } from '../../../src/shared/api.ts';

/** The wait of a prepared restart (spec 5) is on screen. */
export const restartViewOpen = signal(false);
// Over (it restarted, was cancelled): the next one does not open by itself.
// A deploy's wait has no view (nothing in it can be done from the page).
effect(() => { const p = appState.value?.restartPrep; if (!p || p.kind === 'drain') restartViewOpen.value = false; });

const DOT: Record<RestartRow['state'], string> = { working: 'dot-running', asking: 'dot-yours', tasks: 'dot-running', stopped: 'dot-idle' };

/**
 * «Preparando el reinicio» (spec 5): each session and routine run with how it is, «No esperar»
 * on each one still holding it, the time left, «Esperar más» once it asked, «Reiniciar ya» and
 * «Cancelar». Esc or «Cerrar» only closes the view: the restart goes on.
 */
export function RestartPrepDialog() {
  const prep = appState.value?.restartPrep;
  const open = restartViewOpen.value && !!prep && prep.phase !== 'idle' && prep.kind !== 'drain';
  const close = useRef<HTMLButtonElement>(null);
  const [busy, setBusy] = useState(false);
  if (!open || !prep) return null;
  const tr = t.value;
  const lang = appState.value?.lang ?? 'es';
  const left = prep.rows.filter((r) => r.state !== 'stopped' && !r.skipped).length;
  const clock = (ms: number) => { const s = Math.max(0, Math.ceil(ms / 1000)); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; };
  const time = (at: number) => new Intl.DateTimeFormat(lang, { timeStyle: 'short' }).format(at);
  // What changes (it asked, it is restarting) is said; the clock ticking every second is only shown.
  // A close is the same wait, said as a close.
  const isClose = prep.kind === 'close';
  const status = prep.phase === 'restarting' ? tr(isClose ? 'close.closing' : 'restartPrep.restarting')
    : prep.phase === 'asking' && prep.goesAt ? tr(isClose ? 'close.asking' : 'restartPrep.asking', { time: time(prep.goesAt) })
    : tr(isClose ? 'close.waiting' : 'restartPrep.waiting', { n: left });
  const remaining = prep.phase === 'waiting' && prep.deadline ? tr('restartPrep.left', { time: clock(prep.deadline - now.value) }) : '';
  const act = (f: typeof api.restartPrepNow) => async () => {
    setBusy(true);
    try { await f(); } catch { showToast(tr('restartPrep.failed')); } finally { setBusy(false); }
  };
  const proposalsLabel = tr(prep.proposals.length === 1 ? 'restartPrep.proposalsOne' : 'restartPrep.proposalsMany', { n: prep.proposals.length });
  const restartNow = () => askConfirm({ title: tr(isClose ? 'close.nowTitle' : 'restartPrep.nowTitle'), body: tr(isClose ? 'close.nowBody' : 'restartPrep.nowBody', { n: left }), action: tr(isClose ? 'close.now' : 'restartPrep.now'), danger: true, onYes: act(api.restartPrepNow) });
  return (
    <Dialog
      class="restart-dialog"
      title={tr(isClose ? 'close.prepTitle' : 'restartPrep.title')}
      onClose={() => { restartViewOpen.value = false; }}
      initialFocus={() => close.current}
      actions={<>
        <Button ref={close} type="button" onClick={() => { restartViewOpen.value = false; }}>{tr('restartPrep.close')}</Button>
        {prep.phase !== 'restarting' && <>
          {prep.phase === 'asking' && <Button type="button" disabled={busy} onClick={act(api.restartPrepWaitMore)}>{tr('restartPrep.waitMore')}</Button>}
          <Button variant="ghost" type="button" disabled={busy} onClick={act(api.restartPrepCancel)}>{tr('restartPrep.cancel')}</Button>
          <Button variant="danger" type="button" disabled={busy} onClick={restartNow}>{tr(isClose ? 'close.now' : 'restartPrep.now')}</Button>
        </>}
      </>}
    >
      <p role="status" aria-live="polite">{status}</p>
      {remaining && <p class="meta">{remaining}</p>}
      <ul class="st-list restart-rows" aria-label={tr('restartPrep.listLabel')}>
        {prep.rows.map((r) => (
          <li key={r.id} class="st-row">
            <span class={`dot ${DOT[r.state]}`} aria-hidden="true" />
            {r.kind === 'session'
              ? <Button variant="link" class="grow" type="button" onClick={() => { restartViewOpen.value = false; openSession(r.id); }}>{r.name}</Button>
              : <span class="grow">{r.name}</span>}
            <span class="meta">{tr(r.skipped ? 'restartPrep.state.skipped' : `restartPrep.state.${r.state}`)}</span>
            {!r.skipped && r.state !== 'stopped' && prep.phase !== 'restarting' && (
              <Button variant="ghost" type="button" disabled={busy} ariaLabel={tr('restartPrep.skipLabel', { name: r.name })} onClick={act(() => api.restartPrepSkip(r.id))}>{tr('restartPrep.skip')}</Button>
            )}
          </li>
        ))}
      </ul>
      {prep.proposals.length > 0 && <>
        <p id="restart-proposals-title">{proposalsLabel}</p>
        <p class="meta">{tr(prep.proposals.length === 1 ? 'restartPrep.proposalsHintOne' : 'restartPrep.proposalsHint')}</p>
        <ul class="st-list restart-rows restart-proposals" aria-labelledby="restart-proposals-title">
          {prep.proposals.map((p) => (
            <li key={p.id} class="st-row">
              <Button variant="link" class="grow restart-proposal-link" type="button" ariaLabel={tr('restartPrep.proposalLabel', { name: p.name, session: p.sessionName })} onClick={() => { restartViewOpen.value = false; anchorToChat(p.sessionId, p.id); }}>
                {p.name}
              </Button>
              <span class="meta">{p.sessionName}</span>
            </li>
          ))}
        </ul>
      </>}
    </Dialog>
  );
}
