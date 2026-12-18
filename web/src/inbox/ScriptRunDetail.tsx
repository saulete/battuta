import type { VNode } from 'preact';
import type { RunView } from '../../../src/shared/api.ts';
import { api } from '../api.ts';
import { appState, go, inboxOrigin, now, openSession, t } from '../store.ts';
import { showToast } from '../toast.ts';
import { Button, Sheet, StatusBadge } from '../design/primitives.tsx';
import { ago } from '../format.ts';
import { projectName } from '../sessions.ts';
import { errorText, launchRoutine, macFolderBlocked, routinesView } from '../routines.ts';
import { RunLeft, runFileOpener } from '../components/RunLeft.tsx';
import { RunFixActions } from '../components/RunFixActions.tsx';
import { RoutineCodeApproval } from '../components/RoutineCodeApproval.tsx';
import { failedToast } from './run-toast.ts';

const clock = (at: number) =>
  new Intl.DateTimeFormat(appState.value?.lang ?? 'es', {
    hour: '2-digit',
    minute: '2-digit',
  }).format(at);

export function ScriptRunDetail({
  run,
  others = [],
  later,
  onDone,
}: {
  run: RunView;
  /** The older runs of the same routine in the same row (spec 6): «Listo» and «Para luego» take them too. */
  others?: RunView[];
  later?: boolean;
  onDone?: () => void;
}): VNode {
  const tr = t.value;
  const lang = appState.value?.lang ?? 'es';
  const r = routinesView.value.routines.find((x) => x.id === run.routineId);
  const name = r?.name ?? '—';
  const project = r ? projectName(r.projectPath) : '—';
  const said = run.said
    ?.split('\n')
    .map((x) => x.trim())
    .filter(Boolean)
    .join(' · ');
  const all = [run, ...others];
  const times = others.length ? ` · ${tr('yourTurn.routineTimes', { n: all.length })}` : '';
  const each = (f: (id: string) => unknown) => Promise.all(all.map((x) => f(x.id)));

  const markSeen = async () => {
    if ((await each((id) => api.runSeen(id, true)).then(() => true, failedToast)) !== true) return;
    showToast(tr('card.doneToast', { name }), async () => {
      await each((id) => api.runSeen(id, false));
    });
    onDone?.();
  };

  if (run.status === 'skipped') {
    const n = run.skipped ?? 1;
    const open = () =>
      // Something of Te toca: the session opens with the Bandeja's list beside it.
      run.skippedSession ? openSession(run.skippedSession, { from: inboxOrigin() }) : go('routines', `r-${run.routineId}`);
    return (
      <Sheet
        title={name}
        subtitle={`${project} · ${tr('card.kind.runSkipped')}${times} · ${ago(lang, run.at, now.value)}`}
        actions={<StatusBadge tone="amber">{tr('card.kind.runSkipped')}</StatusBadge>}
      >
        <p class="ds-ui">
          {tr(n > 1 ? 'routines.card.skippedMany' : 'routines.card.skipped', { n })}
        </p>
        <div class="bt-turn-actions">
          <Button variant="primary" size="sm" onClick={open}>
            {tr('routines.card.skippedOpen')}
          </Button>
          <Button variant="ghost" size="sm" onClick={() => void markSeen()}>
            {tr('card.done')}
          </Button>
        </div>
      </Sheet>
    );
  }

  if (run.status === 'ok' || later) {
    const first = run.files?.[0];
    const open = () => {
      // Opening the newest takes the row out of «Para ver», with the older runs it holds.
      if (!later) void each((id) => api.runSeen(id, true)).catch(() => {});
      const opener = first ? runFileOpener(run, r, first.path) : null;
      if (opener) opener();
      else go('routines', `r-${run.routineId}`);
    };
    const setAside = async () => {
      if ((await each((id) => api.runLater(id, true)).then(() => true, failedToast)) !== true) return;
      showToast(tr('card.laterToast', { name }), async () => {
        await each((id) => api.runLater(id, false));
        await each((id) => api.runSeen(id, false));
      });
      onDone?.();
    };
    const over = async () => {
      if ((await each((id) => api.runLater(id, false)).then(() => true, failedToast)) !== true) return;
      showToast(tr('card.doneToast', { name }), async () => {
        await each((id) => api.runSeen(id, false));
        await each((id) => api.runLater(id, true));
      });
      onDone?.();
    };
    return (
      <Sheet
        title={name}
        subtitle={`${project} · ${tr('card.kind.runDone')}${times} · ${ago(lang, run.at, now.value)}`}
        actions={<StatusBadge tone={later ? 'neutral' : 'green'}>{tr('card.kind.runDone')}</StatusBadge>}
      >
        <p class="ds-ui">{said || tr('routines.card.ok')}</p>
        <p class="ds-meta ds-num">
          <span class="ds-mono">{clock(run.at)}</span>
          {!!run.files?.length ? (
            <>
              {' · '}
              <RunLeft
                run={run}
                r={r}
                max={5}
                onOpen={() => {
                  if (!later) void api.runSeen(run.id, true).catch(() => {});
                }}
              />
            </>
          ) : null}
        </p>
        <RunFixActions run={run} routine={r} from={inboxOrigin()} />
        <div class="bt-turn-actions">
          <Button variant="primary" size="sm" onClick={open}>
            {tr('card.openLeft')}
          </Button>
          {later ? (
            <Button variant="ghost" size="sm" onClick={() => void over()}>
              {tr('card.done')}
            </Button>
          ) : (
            <>
              <Button variant="secondary" size="sm" onClick={() => void setAside()}>
                {tr('card.later')}
              </Button>
              <Button variant="ghost" size="sm" onClick={() => void markSeen()}>
                {tr('card.done')}
              </Button>
            </>
          )}
        </div>
      </Sheet>
    );
  }

  const detail =
    run.exitCode != null
      ? tr('routines.exit', { code: run.exitCode })
      : run.error
        ? errorText(run.error)
        : '—';
  return (
    <Sheet
      title={name}
      subtitle={`${project} · ${tr('card.kind.runFailed')}${times} · ${ago(lang, run.at, now.value)}`}
      actions={<StatusBadge tone="red">{tr('card.kind.runFailed')}</StatusBadge>}
    >
      <p class="ds-ui">{tr('routines.card.failed', { detail })}</p>
      {macFolderBlocked(run.error) && <p class="ds-ui">{tr('routines.card.macFolder')}</p>}
      {r && (run.error === 'code-changed' || run.error === 'code-unapproved') ? (
        <RoutineCodeApproval routine={r} isNew={run.error === 'code-unapproved'} onAllowed={async () => { await each((id) => api.runSeen(id, true)).catch(() => {}); onDone?.(); }} />
      ) : null}
      {said ? <pre class="bt-turn-code">{said}</pre> : null}
      {!!run.files?.length ? (
        <div class="ds-meta">
          <RunLeft run={run} r={r} max={5} />
        </div>
      ) : null}
      <RunFixActions run={run} routine={r} from={inboxOrigin()} />
      <div class="bt-turn-actions">
        <Button variant="primary" size="sm" onClick={() => go('routines', `r-${run.routineId}`)}>
          {tr(run.logPath ? 'routines.viewLog' : 'routines.viewRoutine')}
        </Button>
        {r ? (
          <Button
            variant="secondary"
            size="sm"
            onClick={() => void launchRoutine(r, 'card.runAgainToast')}
          >
            {tr('card.runAgain')}
          </Button>
        ) : null}
        <Button variant="ghost" size="sm" onClick={() => void markSeen()}>
          {tr('card.done')}
        </Button>
      </div>
    </Sheet>
  );
}

