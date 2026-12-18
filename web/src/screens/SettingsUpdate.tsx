import { useEffect, useState } from 'preact/hooks';
import { t, appState } from '../store.ts';
import { Button } from '../design/primitives.tsx';
import { api, ApiError } from '../api.ts';
import { askConfirm } from '../confirm.ts';
import { showToast } from '../toast.ts';
import { dayTime } from '../routines.ts';
import { selfUpdate, loadSelfUpdate, short, waitGroups } from '../self-update.ts';
import { userActed } from '../user-acted.ts';
import { restartViewOpen } from '../components/RestartPrepDialog.tsx';
import { lossLine, withLoss } from '../restart-loss.ts';
import type { SelfUpdateCommit, SelfUpdateResult, SelfUpdateView } from '../../../src/shared/api.ts';

const lang = () => appState.value?.lang ?? 'es';
/** Opening the block looks at the origin again if the last look is older than this. */
const STALE_MS = 10 * 60_000;
/** Up to five changed files, then «…»: what keeps «Volver a main» from being offered. */
const listFiles = (files: string[]) => files.slice(0, 5).join(', ') + (files.length > 5 ? ' …' : '');

function LastResult({ last, log }: { last: SelfUpdateResult; log: string | null }) {
  const tr = t.value;
  const [open, setOpen] = useState(false);
  const vars = { from: short(last.from), to: short(last.to), when: dayTime(lang(), last.at) };
  if (last.ok) return <span class="meta">{tr('selfUpdate.lastOk', vars)}</span>;
  // «Reiniciar con la versión de la carpeta» that did not come back: nothing was applied, nothing to undo.
  if (last.relaunch) return <div class="banner su-failed" role="status"><span class="grow">{tr('selfUpdate.relaunchDown', vars)}</span></div>;
  const key = last.reason === 'no-answer' && last.restarted === false ? 'down' : last.reason ?? 'no-answer';
  // It could not fully go back by itself: how to do it by hand, in Battuta's folder.
  const byHand = last.reason === 'rollback-failed' || last.restarted === false;
  // The same as the automatic way back: `reset --keep` while the commit is on the branch, detached when not.
  const manual = last.detached ? 'checkout --detach' : 'reset --keep';
  return (
    <div class="banner su-failed" role="status">
      <span class="grow">{tr(`selfUpdate.failed.${key}`, vars)}</span>
      {last.detail && <Button variant="link" type="button" ariaExpanded={open} onClick={() => setOpen(!open)}>{tr(open ? 'selfUpdate.hideDetail' : 'selfUpdate.seeDetail')}</Button>}
      {byHand && (
        <span class="su-detail">
          {tr('selfUpdate.byHand')}
          <pre class="code">{`git update-ref refs/battuta/saved/manual HEAD && git ${manual} ${last.from} && npm ci && npm run build:web`}</pre>
          {tr('selfUpdate.byHandAfter', { log: log ?? 'update.log' })}
        </span>
      )}
      {open && <pre class="code su-detail">{last.detail}</pre>}
    </div>
  );
}

/** Up to five commits, the newest first, and how many more. */
function Commits({ list, n }: { list: SelfUpdateCommit[]; n: number }) {
  return (
    <ul class="su-commits">
      {list.slice(0, 5).map((c) => <li key={c.sha}><span class="mono">{short(c.sha)}</span> {c.subject}</li>)}
      {n > 5 && <li class="meta">{t.value('selfUpdate.more', { n: n - 5 })}</li>}
    </ul>
  );
}

/**
 * «Reiniciar con la versión de la carpeta»: the way out of «started-dirty», «started-gone» and
 * «started-unknown». With work under way, the confirmation says what gets cut, as «Reiniciar ya» does.
 */
function Relaunch({ v }: { v: SelfUpdateView }) {
  const tr = t.value;
  // Being prepared already (spec 5): its wait, not a second restart.
  if (appState.value?.restartPrep?.kind === 'drain') return null;
  if (appState.value?.restartPrep) return <Button type="button" ariaHaspopup="dialog" onClick={() => { restartViewOpen.value = true; }}>{tr('restartPrep.title')}</Button>;
  const groups = waitGroups(tr, v.waitingFor);
  const go = (force: boolean) => async () => {
    try { selfUpdate.value = await api.relaunchSelfUpdate(force) ?? selfUpdate.value; } catch (e) {
      showToast(e instanceof ApiError && e.message === 'busy' ? tr('server.busy') : tr('selfUpdate.relaunchFailed', { detail: e instanceof ApiError ? e.message : '' }));
    }
  };
  // Something working: the sessions are told to stop at a safe point and go on after it (spec 5).
  const prepare = async () => { try { await api.prepareRestart('relaunch'); } catch (e) { showToast(tr('selfUpdate.relaunchFailed', { detail: e instanceof ApiError ? e.message : '' })); } };
  // What waits for an answer is lost too; with nothing working there is no wait to show it.
  const ask = async () => {
    const loss = await lossLine();
    askConfirm(groups.length
      ? { title: tr('restartPrep.confirmTitle'), body: withLoss(`${tr('restartPrep.confirmBody', { list: groups.map((g) => g.line).join('; ') })} ${tr('selfUpdate.relaunchManual')}`, loss), action: tr('restartPrep.prepare'), onYes: prepare }
      : { title: tr('selfUpdate.relaunchTitle'), body: withLoss(`${tr('selfUpdate.relaunchBody')} ${tr('selfUpdate.relaunchManual')}`, loss), action: tr('selfUpdate.relaunch'), onYes: go(false) });
  };
  return <Button type="button" onClick={() => void ask()}>{tr('selfUpdate.relaunch')}</Button>;
}

function Waiting({ v }: { v: SelfUpdateView }) {
  const tr = t.value;
  const groups = waitGroups(tr, v.waitingFor);
  const restart = async () => askConfirm({
    title: tr('selfUpdate.restartTitle'),
    body: withLoss(tr('selfUpdate.restartBody', { list: groups.map((g) => g.line).join('; ') }), await lossLine()),
    action: tr('selfUpdate.restartNow'), danger: true,
    onYes: async () => { try { selfUpdate.value = await api.restartSelfUpdate() ?? selfUpdate.value; } catch { showToast(tr('files.failed', { detail: '' })); } },
  });
  return (
    <>
      <span>{tr('selfUpdate.waiting')}</span>
      {v.gaveUp && <span class="su-refusal">{tr('selfUpdate.gaveUp', { n: v.undos })}</span>}
      {groups.length > 0 && (
        <div class="panel st-list">
          {groups.map((g) => (
            <div key={g.key} class="st-row">
              <span class={`dot ${g.asking ? 'dot-yours' : 'dot-running'}`} aria-hidden="true" />
              <span class="grow">{g.line}</span>
            </div>
          ))}
        </div>
      )}
      {appState.value?.restartPrep?.kind === 'drain' ? null : appState.value?.restartPrep ? (
        // Being prepared: its wait, not a second way to restart.
        <div class="st-line"><Button type="button" ariaHaspopup="dialog" onClick={() => { restartViewOpen.value = true; }}>{tr('restartPrep.title')}</Button></div>
      ) : <div class="st-line">
        {/* Spec 5: the sessions stop at a safe point and go on after the update; «Reiniciar ya» cuts them. */}
        {v.phase === 'waiting' && groups.length > 0 && <Button variant="primary" type="button" onClick={() => void api.prepareRestart('update').catch(() => showToast(tr('files.failed', { detail: '' })))}>{tr('restartPrep.prepare')}</Button>}
        <Button variant="danger" type="button" onClick={() => void restart()}>{tr('selfUpdate.restartNow')}</Button>
        {v.phase === 'waiting' && <Button variant="ghost" type="button" onClick={() => void api.cancelSelfUpdate().then((x) => { selfUpdate.value = x; }, () => {})}>{tr('selfUpdate.dontWait')}</Button>}
      </div>}
    </>
  );
}

/**
 * Ajustes › Acerca de › «Actualizar Battuta»: what main has that this Battuta does not, and
 * what the folder already has that it does not use yet, with one button for both.
 * Hidden in a container, where a deploy updates it.
 */
export function SelfUpdateBlock() {
  const tr = t.value;
  const v = selfUpdate.value;
  const [asking, setAsking] = useState(false);
  const [backing, setBacking] = useState(false);
  const [backError, setBackError] = useState('');
  const check = async () => {
    setAsking(true);
    try { selfUpdate.value = await api.checkSelfUpdate(); } catch { /* the view says what it can */ } finally { setAsking(false); }
  };
  // «Volver a main»: only the branch, then a look; never an update nor a restart.
  const back = async () => {
    setBackError('');
    setBacking(true);
    try {
      selfUpdate.value = await api.backToMainSelfUpdate();
      showToast(tr('selfUpdate.backDone'));
    } catch (e) {
      const body = e instanceof ApiError ? (e.body as { error?: string; detail?: string } | null) : null;
      const detail = body?.detail ?? (e instanceof ApiError ? e.message : '');
      setBackError(body?.error === 'in-progress'
        ? tr('selfUpdate.inProgress')
        : tr(body?.error === 'dirty' ? 'selfUpdate.backDirty' : 'selfUpdate.backFailed', { detail }));
    } finally {
      setBacking(false);
    }
  };
  // Opening looks again when the last look is old, but never because of the address alone (spec
  // 4.3): a page that boots here waits for the user to act in it, or «Buscar ahora».
  useEffect(() => {
    void loadSelfUpdate().then(() => {
      const x = selfUpdate.value;
      if (userActed.value && x?.enabled && x.phase === 'idle' && x.refusal !== 'not-git' && (!x.checkedAt || Date.now() - x.checkedAt > STALE_MS)) void check();
    });
  }, []);
  // The app is not a checkout: its version, and how it is updated (by installing the new one).
  const caps = appState.value?.capabilities;
  if (!v?.enabled && caps?.install === 'app') {
    return (
      <div class="st-section su-block" role="group" aria-labelledby="su-title">
        <span id="su-title" class="label st-sub">{tr('selfUpdate.title')}</span>
        <span class="meta">{caps.appVersion ? tr('selfUpdate.appVersion', { version: caps.appVersion }) : tr('selfUpdate.appNoVersion')}</span>
      </div>
    );
  }
  if (!v?.enabled) return null;
  const target = v.target;
  // Nothing new in main: only what the folder already has and Battuta does not use yet.
  const onlyHere = !!target && target.behind === 0;
  const update = () => {
    if (!target) return;
    const n = target.behind;
    const sha = short(v.running?.sha ?? v.head?.sha ?? '');
    const body = (onlyHere
      ? tr(target.install ? 'selfUpdate.confirmApplyInstall' : target.restart ? 'selfUpdate.confirmApplyRestart' : 'selfUpdate.confirmApplyWeb', { sha })
      : tr(target.install ? 'selfUpdate.confirmInstall' : target.restart ? 'selfUpdate.confirmRestart' : 'selfUpdate.confirmWeb', { n })
        + (target.unapplied > 0 ? ` ${tr('selfUpdate.confirmAlso')}` : ''))
      + (target.restart && v.waitingFor.length ? ` ${tr('selfUpdate.confirmBusy')}` : '');
    askConfirm({
      title: tr(onlyHere ? 'selfUpdate.confirmApplyTitle' : 'selfUpdate.confirmTitle'), body, action: tr(onlyHere ? 'selfUpdate.apply' : 'selfUpdate.update'),
      onYes: async () => {
        try { await api.applySelfUpdate(target.sha); } catch (e) {
          const why = e instanceof ApiError ? e.message : '';
          showToast(why === 'changed' ? tr('selfUpdate.changed') : why === 'in-progress' ? tr('selfUpdate.inProgress') : tr('files.failed', { detail: '' }));
        }
        await loadSelfUpdate();
      },
    });
  };
  const busyNow = v.phase !== 'idle';
  // What runs is no commit main has: a restart first.
  const restartFirst = v.refusal === 'started-dirty' || v.refusal === 'started-gone' || v.refusal === 'started-unknown';
  return (
    <div class="st-section su-block" role="group" aria-labelledby="su-title">
      <span id="su-title" class="label st-sub">{tr('selfUpdate.title')}</span>
      {v.refusal === 'not-git' ? <span class="meta">{tr('selfUpdate.refusal.not-git')}</span> : (
        <>
          {v.head && <span class="meta">{tr('selfUpdate.current', { sha: short(v.head.sha), subject: v.head.subject })}</span>}
          {v.head && v.running && v.running.sha !== v.head.sha && <span class="meta">{tr('selfUpdate.running', { sha: short(v.running.sha), subject: v.running.subject })}</span>}
          {v.last && <LastResult last={v.last} log={v.log} />}
          {v.saved.length > 0 && (
            <div class="banner su-failed" role="status">
              <span class="grow">{tr('selfUpdate.saved')}</span>
              <pre class="code su-detail">{v.saved.map((s) => `git cherry-pick ${s.base.slice(0, 12)}..${s.ref}\ngit update-ref -d ${s.ref}`).join('\n\n')}</pre>
            </div>
          )}
          {v.phase === 'applying' && v.step && <div class="st-line"><span class="dot dot-running pulse" aria-hidden="true" /><span>{tr(`selfUpdate.applying.${v.step}`)}</span></div>}
          {v.phase === 'restarting' && <div class="st-line"><span class="dot dot-running pulse" aria-hidden="true" /><span>{tr('selfUpdate.restarting')}</span></div>}
          {v.phase === 'waiting' && <Waiting v={v} />}
          {v.phase === 'idle' && target && (
            <div class="panel su-new">
              <span class="su-new-title"><span class="dot dot-running" aria-hidden="true" />{tr(onlyHere ? 'selfUpdate.unappliedTitle' : 'selfUpdate.available')}</span>
              {onlyHere ? (
                target.unapplied > 0 ? (
                  <>
                    <span class="meta">{target.unapplied === 1 ? tr('selfUpdate.unappliedOne') : tr('selfUpdate.unappliedMany', { n: target.unapplied })}</span>
                    <Commits list={target.unappliedCommits} n={target.unapplied} />
                  </>
                ) : <span class="meta">{tr('selfUpdate.unappliedPage')}</span>
              ) : (
                <>
                  <span class="meta">{target.behind === 1 ? tr('selfUpdate.commitsOne') : tr('selfUpdate.commitsMany', { n: target.behind })}</span>
                  <Commits list={target.commits} n={target.behind} />
                  {target.unapplied > 0 && <span class="meta">{tr('selfUpdate.unappliedAlso', { n: target.unapplied })}</span>}
                </>
              )}
              <span>{tr(target.install ? 'selfUpdate.needsInstall' : target.restart ? 'selfUpdate.needsRestart' : target.build ? 'selfUpdate.needsWeb' : 'selfUpdate.needsNothing')}</span>
              {target.restart && <span class="meta">{tr('selfUpdate.rollbackNote')}</span>}
              {v.refusal === 'offline'
                ? <span class="su-refusal">{tr('selfUpdate.offlineKnown')}</span>
                : v.refusal && <span class="su-refusal">{tr(`selfUpdate.refusal.${v.refusal}`, { detail: v.detail ?? '' })}</span>}
              <div class="st-line">
                {/* Without network the forward is local: what the last fetch brought can still be applied. */}
                <Button variant="primary" type="button" disabled={(!!v.refusal && v.refusal !== 'offline') || v.checking} onClick={update}>{tr(v.last && !v.last.ok && v.last.to === target.sha ? 'selfUpdate.retry' : onlyHere ? 'selfUpdate.apply' : 'selfUpdate.update')}</Button>
                {restartFirst && <Relaunch v={v} />}
              </div>
            </div>
          )}
          {v.phase === 'idle' && !target && (
            v.refusal
              ? (
                <>
                  <span class="su-refusal">{tr(`selfUpdate.refusal.${v.refusal}`, { detail: v.detail ?? '' })}</span>
                  {v.refusal === 'branch' && v.switchTo && (
                    v.switchTo.dirty.length > 0
                      ? <span class="su-refusal">{tr('selfUpdate.backDirty', { detail: listFiles(v.switchTo.dirty) })}</span>
                      : (
                        <div class="st-line">
                          <span class="meta">{tr('selfUpdate.backHint')}</span>
                          {!v.switchTo.merged && <span class="su-refusal">{tr('selfUpdate.backNotMerged')}</span>}
                          <Button type="button" disabled={backing} onClick={back}>{tr(backing ? 'selfUpdate.backing' : 'selfUpdate.backToMain')}</Button>
                        </div>
                      )
                  )}
                  {backError && <span class="su-refusal">{backError}</span>}
                  {restartFirst && <div class="st-line"><Relaunch v={v} /></div>}
                </>
              )
              : v.checkedAt && <span>{tr('selfUpdate.upToDate')}</span>
          )}
          {!busyNow && (
            <div class="st-line">
              <span class="meta">{v.checkedAt ? tr('selfUpdate.checked', { when: dayTime(lang(), v.checkedAt) }) : tr('selfUpdate.neverChecked')}</span>
              <Button variant="link" type="button" disabled={asking || v.checking} onClick={() => void check()}>{tr(asking || v.checking ? 'selfUpdate.checking' : 'selfUpdate.checkNow')}</Button>
            </div>
          )}
        </>
      )}
    </div>
  );
}
