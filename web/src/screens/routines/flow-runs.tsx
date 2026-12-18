import { useEffect, useRef, useState } from 'preact/hooks';
import type { VNode } from 'preact';
import type { FlowRegisterCard, FlowRegisterFile, FlowRegisterNothing, FlowRegisterRun, FlowRegisterRunDetail } from '../../../../src/shared/api.ts';
import type { Lang } from '../../../../src/shared/i18n/t.ts';
import type { RoutineView } from '../../../../src/shared/api.ts';
import { RunFixActions } from '../../components/RunFixActions.tsx';
import { FlowHint } from './flow-hint.tsx';
import { StepFailure } from './flow-failure.tsx';
import { ApiError, api } from '../../api.ts';
import { appState, inboxHref, t } from '../../store.ts';
import { money } from '../../format.ts';
import { showToast } from '../../toast.ts';
import { Button, GroupHeading, Sheet, StatusBadge } from '../../design/primitives.tsx';
import { saveAs } from '../../panels/FileViews.tsx';
import { FlowLiveRun } from '../../components/FlowLiveRun.tsx';
import { FlowCasesDetail } from '../../inbox/index.ts';
import { flowCardsView, loadFlowCards } from '../../flows-cards.ts';
import { LIVE_POLL_FAILURES, LIVE_POLL_MS } from '../../live-poll.ts';
import { runClock, runDayLabel } from './run-card.tsx';
import { CardFacts, CaseSheet, ChangeDecision, DecisionBadge, Steps, beforeLine, canChange, whoWhen } from './flow-run-parts.tsx';
import './flow-runs.css';

const lang = (): Lang => appState.value?.lang ?? 'es';
type Tr = typeof t.value;

/** The runs of a flow routine, read for the section; `runs` is null while the first answer comes. */
export interface FlowRunList {
  runs: FlowRegisterRun[] | null;
  total: number;
  failed: boolean;
  loading: boolean;
  more: () => void;
  reload: () => void;
}

const PAGE = 20;

/**
 * The register of a routine's flow runs (Ejecuciones, P9b), read from the saved state: a page of
 * runs, opened one by one, and a reload after a decision changes. A routine with no flow runs gets
 * an empty list and draws nothing; a hidden failure does not take the rest of Ejecuciones down.
 * `active` (a run of the routine is going) keeps the list fresh, so the running one appears and its
 * live counts arrive without reloading the page. A hidden tab pauses the reads and a few failures in
 * a row stop them until the person retries. `runs` names the routine's own runs and their states: when
 * it changes (a run started, or one ended, however short) the list is read again.
 */
export function useFlowRuns(routineId: string, active = false, runs = ''): FlowRunList {
  const [state, setState] = useState<{ runs: FlowRegisterRun[]; total: number } | null>(null);
  const [failed, setFailed] = useState(false);
  const [limit, setLimit] = useState(PAGE);
  const [tick, setTick] = useState(0);
  const [loading, setLoading] = useState(true);
  const [stopped, setStopped] = useState(false);
  const wasActive = useRef(false);
  const failures = useRef(0);
  const seenRuns = useRef(runs);
  useEffect(() => {
    let on = true;
    setLoading(true);
    setFailed(false);
    void api.flowRuns(routineId, limit).then(
      (v) => {
        if (!on) return;
        failures.current = 0;
        setStopped(false);
        setState(v);
        setLoading(false);
      },
      () => {
        if (!on) return;
        failures.current++;
        setStopped(failures.current >= LIVE_POLL_FAILURES);
        setFailed(true);
        setLoading(false);
      },
    );
    return () => { on = false; };
  }, [routineId, limit, tick]);
  // A run of the routine started or ended since the list was read (one of a second may never be
  // seen going): read it again, so the new one and its end are there without leaving the tab.
  useEffect(() => {
    if (seenRuns.current === runs) return;
    seenRuns.current = runs;
    failures.current = 0;
    setStopped(false);
    setTick((n) => n + 1);
  }, [runs]);
  // A run that started after the list was read: read it once now, and then again while it goes. A
  // hidden tab pauses; a few failures in a row stop the reads until the person asks again.
  useEffect(() => {
    if (active && !wasActive.current) {
      failures.current = 0;
      setStopped(false);
      setTick((n) => n + 1);
    }
    wasActive.current = active;
    if (!active || stopped) return;
    const beat = () => {
      if (document.hidden || failures.current >= LIVE_POLL_FAILURES) return;
      setTick((n) => n + 1);
    };
    const id = setInterval(beat, LIVE_POLL_MS);
    const onVisible = () => { if (!document.hidden) beat(); };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      clearInterval(id);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [active, stopped]);
  const retry = () => {
    failures.current = 0;
    setStopped(false);
    setFailed(false);
  };
  return {
    runs: state?.runs ?? null,
    total: state?.total ?? 0,
    failed,
    loading,
    more: () => { retry(); setLimit((n) => n + PAGE); },
    reload: () => { retry(); setTick((n) => n + 1); },
  };
}

/** The cases of a run by their status, in words, for its subtitle. */
function countsOf(run: FlowRegisterRun, l: Lang, tr: Tr): VNode {
  const nombre = (n: number) => (n === 1 ? run.caseName?.uno ?? tr('flows.register.caseOne') : run.caseName?.varios ?? tr('flows.register.caseMany'));
  const c = run.counts;
  return (
    <span class="fr-counts">
      <span class="fr-cases">{`${c.done + c.waiting + c.failed + c.left} ${nombre(c.done + c.waiting + c.failed + c.left)}`}</span>
      {c.done > 0 ? <StatusBadge tone="green">{tr('flows.register.good', { n: c.done })}</StatusBadge> : null}
      {c.waiting > 0 ? <StatusBadge tone="amber">{tr('flows.register.forYou', { n: c.waiting })}</StatusBadge> : null}
      {c.failed > 0 ? <StatusBadge tone="red">{tr('flows.register.unreviewed', { n: c.failed })}</StatusBadge> : null}
      {c.left > 0 ? <StatusBadge tone="neutral">{tr('flows.register.leftRun', { n: c.left })}</StatusBadge> : null}
    </span>
  );
}

/**
 * The section: the runs of the flow, newest first, each a sheet that folds with its date, and above
 * them the fix the latest runs already show, when they show one.
 */
export function FlowRuns({ routine, flow }: { routine: RoutineView; flow: FlowRunList }): VNode | null {
  const tr = t.value;
  const routineId = routine.id;
  const [downloading, setDownloading] = useState(false);
  if (!flow.runs?.length) return null;
  const hasMore = flow.total > flow.runs.length;
  // The decisions of the whole flow, once for the section: not a sheet of one run.
  const download = () => {
    setDownloading(true);
    void api.flowDecisions(routineId).then(
      ({ blob, name }) => saveAs(blob, name),
      () => showToast(tr('flows.register.downloadFailed')),
    ).finally(() => setDownloading(false));
  };
  return (
    <section class="fr-runs" aria-labelledby="fr-runs-title">
      <GroupHeading id="fr-runs-title" label={tr('flows.register.title')} count={flow.total} info={tr('flows.register.intro')} infoLabel={tr('flows.register.title')} />
      <FlowHint routine={routine} stamp={`${flow.total}:${flow.runs.map((x) => `${x.id}-${x.status}`).join(',')}`} />
      {flow.runs.map((run, i) => (
        <div key={run.id} class="fr-run-slot" data-flow-run={run.id}>
          <FlowRun routine={routine} run={run} latest={i === 0} onChanged={flow.reload} />
        </div>
      ))}
      {hasMore ? (
        <p class="fr-more"><Button variant="link" size="sm" onClick={flow.more}>{tr('flows.register.loadMore')}</Button> <span class="meta">{tr('flows.register.hidden', { n: flow.total - flow.runs.length })}</span></p>
      ) : null}
      <p class="fr-download">
        <Button size="sm" variant="ghost" icon="download" disabled={downloading} tip={tr('flows.register.downloadNote')} onClick={download}>{tr('flows.register.download')}</Button>
      </p>
    </section>
  );
}

/** One run: its counts in the head; open, what it left first, what waits, then its steps and cases folded. */
function FlowRun({ routine, run, latest, onChanged }: { routine: RoutineView; run: FlowRegisterRun; latest: boolean; onChanged: () => void }): VNode {
  const tr = t.value;
  const routineId = routine.id;
  // The routine's row of this run (same id): «Arreglarla» hangs from it, as on any routine's run.
  const row = routine.runs.find((x) => x.id === run.id);
  const l = lang();
  // A run that is going opens on its own, and so does the latest: what it left is what the person came to see.
  const [open, setOpen] = useState(run.status === 'running' || latest);
  const [detail, setDetail] = useState<FlowRegisterRunDetail | null>(null);
  const [failed, setFailed] = useState(false);
  const [tick, setTick] = useState(0);
  useEffect(() => {
    if (!open) return;
    let on = true;
    setFailed(false);
    void api.flowRun(routineId, run.id).then(
      (v) => { if (on) setDetail(v); },
      () => { if (on) setFailed(true); },
    );
    return () => { on = false; };
  }, [open, routineId, run.id, tick]);
  const toggle = () => setOpen((v) => !v);
  const changed = () => { setTick((n) => n + 1); onChanged(); };
  const shown = detail ?? null;
  const tone: 'accent' | 'amber' | 'green' = run.status === 'running' ? 'accent' : run.status === 'stopped' ? 'amber' : 'green';
  return (
    <Sheet
      class="fr-run"
      elevated={false}
      padded={false}
      title={<span class="fr-run-title">{runDayLabel(l, run.startedAt)}, {runClock(l, run.startedAt)} <StatusBadge tone={tone}>{tr(run.status === 'running' ? 'flows.register.running' : run.status === 'stopped' ? 'flows.register.stopped' : 'flows.register.done')}</StatusBadge></span>}
      subtitle={countsOf(run, l, tr)}
      fold={{ open, onToggle: toggle }}
    >
      <div class="fr-run-body">
        {open && failed ? <p class="fr-error" role="alert">{tr('flows.register.failed')} <Button variant="link" size="sm" onClick={() => setTick((n) => n + 1)}>{tr('flows.register.retry')}</Button></p> : null}
        {open && !failed && !shown ? <p class="meta" role="status">{tr('flows.register.loading')}</p> : null}
        {open && run.status === 'running' ? <FlowLiveRun routineId={routineId} run={run} onEnded={onChanged} /> : null}
        {open && shown && row && run.status !== 'running' ? (
          <div class="fr-run-fix">
            <RunFixActions run={row} routine={routine} from={{ kind: 'routines', key: `r-${routine.id}` }} failed={run.counts.failed > 0 || !!run.error || row.status === 'failed'} />
          </div>
        ) : null}
        {open && shown ? <RunBody routineId={routineId} run={shown} onChanged={changed} /> : null}
      </div>
    </Sheet>
  );
}

function RunBody({ routineId, run, onChanged }: { routineId: string; run: FlowRegisterRunDetail; onChanged: () => void }): VNode {
  const tr = t.value;
  const l = lang();
  const [changing, setChanging] = useState<{ card: FlowRegisterCard; name: string } | null>(null);
  // What each step and each case did is for when something needs looking into: folded.
  const [stepsOpen, setStepsOpen] = useState(false);
  const [casesOpen, setCasesOpen] = useState(false);
  const cards = run.cases.filter((c) => c.card).map((c) => ({ card: c.card!, name: c.name }));
  // What still waits is decided here, with Te toca's own cards; who approved what lists only what was decided.
  const waiting = cards.filter((c) => c.card.status === 'waiting');
  const decided = cards.filter((c) => c.card.status !== 'waiting');
  const waitingCards = (flowCardsView.value?.cards ?? []).filter((c) => c.run === run.id);
  useEffect(() => { if (waiting.length) void loadFlowCards(); }, [run.id, waiting.length]);
  const casesCut = run.casesTotal > run.cases.length;
  const extra = [
    run.counts.repeated ? tr(run.counts.repeated === 1 ? 'flows.register.repeated' : 'flows.register.repeatedMany', { n: run.counts.repeated }) : null,
    run.counts.seen ? tr(run.counts.seen === 1 ? 'flows.register.seen' : 'flows.register.seenMany', { n: run.counts.seen }) : null,
    run.counts.recent ? tr('flows.register.recent', { n: run.counts.recent }) : null,
  ].filter((x): x is string => x !== null);
  return (
    <>
      {run.error ? <StepFailure run error={run.error} step={run.steps.find((s) => s.status === 'failed')?.label ?? null} /> : null}
      <section class="fr-block">
        <h3 class="fr-h3">{tr('flows.register.leftTitle')}</h3>
        {run.left.length ? (
          <ul class="fr-files">{run.left.map((f) => <li key={`${f.folder ?? ''}/${f.name}`}><span class="fr-file-name">{f.name}</span>{leftWhere(f, tr)}<LeftVersions routineId={routineId} file={f} onRestored={onChanged} /></li>)}</ul>
        ) : run.nothing ? <p class="meta">{nothingLine(run.nothing, tr)}</p> : <p class="meta">{tr('flows.register.leftEmpty')}</p>}
        <p class="fr-cost meta">{run.costUnknown ? tr('flows.register.costUnknown') : tr('flows.register.cost', { amount: money(l, run.costUsd) })}</p>
        {extra.length ? <p class="fr-extra meta">{extra.join(' · ')}</p> : null}
      </section>
      {waiting.length ? (
        <section class="fr-block fr-waiting">
          <div class="fr-block-head">
            <h3 class="fr-h3">{tr('flows.register.waitingTitle')}</h3>
            <a class="ds-btn ds-btn--link ds-btn--sm" href={inboxHref()}>{tr('flows.register.waitingGo')}</a>
          </div>
          {waitingCards.length ? (
            <FlowCasesDetail
              key={waitingCards.map((c) => c.id).join(',')}
              initial={waitingCards}
              onDone={onChanged}
              onDecided={onChanged}
              embedded
              keys={false}
            />
          ) : (
            <ul class="fr-waiting-list">
              {waiting.map(({ card, name }) => (
                <li key={card.id} class="fr-decision">
                  <div class="fr-decision-case"><b>{name}</b><CardFacts card={card} l={l} /></div>
                </li>
              ))}
            </ul>
          )}
        </section>
      ) : null}
      {decided.length > 0 ? (
        <section class="fr-block">
          <h3 class="fr-h3">{tr('flows.register.decisionsTitle')}</h3>
          <ul class="fr-decisions">
            {decided.map(({ card, name }) => (
              <li key={card.id} class="fr-decision">
                <div class="fr-decision-case"><b>{name}</b><CardFacts card={card} l={l} /></div>
                <div class="fr-decision-what">
                  <DecisionBadge card={card} />
                  <span class="meta">{whoWhen(card.current, l)}</span>
                  {beforeLine(card, l) ? <span class="meta">{beforeLine(card, l)}</span> : null}
                  {canChange(card) ? <Button size="sm" variant="ghost" onClick={() => setChanging({ card, name })}>{tr('flows.register.change')}</Button> : null}
                </div>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
      {run.steps.length ? (
        <Sheet class="fr-block fr-fold" elevated={false} title={tr('flows.register.stepsRunTitle')} fold={{ open: stepsOpen, onToggle: () => setStepsOpen((v) => !v) }}>
          <Steps steps={run.steps} card={null} />
        </Sheet>
      ) : null}
      <Sheet class="fr-block fr-fold" elevated={false} title={tr('flows.register.caseTitle')} fold={{ open: casesOpen, onToggle: () => setCasesOpen((v) => !v) }}>
        <div class="fr-cases">
          {run.cases.map((c) => <CaseSheet key={c.key} item={c} l={l} onChanged={onChanged} />)}
        </div>
        {casesCut ? <p class="meta">{tr('flows.register.casesCut', { shown: run.cases.length, total: run.casesTotal })}</p> : null}
      </Sheet>
      {changing ? (
        <ChangeDecision
          card={changing.card}
          name={changing.name}
          onClose={() => setChanging(null)}
          onSaved={() => { setChanging(null); onChanged(); }}
        />
      ) : null}
    </>
  );
}

/** A run that ended without a card or a file: what the code said, or the last step that ran and the ones that did not hold. */
function nothingLine(nothing: FlowRegisterNothing, tr: Tr): string {
  if (nothing.motivo) return tr('flows.register.nothingReason', { motivo: nothing.motivo });
  if (nothing.last) return tr('flows.register.nothingLast', { step: nothing.last });
  return tr('flows.register.nothing');
}

/** Where a file it left is: «en Facturas», «movido a Facturas», «en la carpeta elegida»; nothing for a run from before it was kept. */
function leftWhere(f: FlowRegisterFile, tr: Tr): VNode | null {
  if (f.folder === undefined) return null;
  const text = f.folder
    ? tr(f.moved ? 'flows.register.leftMovedTo' : 'flows.register.leftInFolder', { folder: f.folder })
    : tr(f.moved ? 'flows.register.leftMovedChosen' : 'flows.register.leftInChosen');
  return <> <span class="meta">{text}</span></>;
}

/**
 * How a file was written, past where it is (Flujos, tanda 2): replaced, under another name, taken to
 * the trash; and «Volver a esta versión» (the file as this run left it) or, when the person had
 * changed it, «Volver a la tuya». The file there now is kept first, so going back loses nothing.
 */
function LeftVersions({ routineId, file, onRestored }: { routineId: string; file: FlowRegisterFile; onRestored: () => void }): VNode | null {
  const tr = t.value;
  const [busy, setBusy] = useState(false);
  const notes = [
    file.replaced ? tr('flows.register.leftReplaced') : null,
    file.apart ? tr('flows.register.leftApart') : null,
    file.trashed ? tr('flows.register.leftTrashed') : null,
    file.kept ? tr('flows.register.leftKeptMine') : null,
  ].filter((x): x is string => x !== null);
  if (!notes.length && !file.version) return null;
  const restore = (id: string, mine: boolean) => {
    setBusy(true);
    void api.restoreFlowVersion(routineId, id).then(
      (r) => {
        showToast(tr(r.same ? 'flows.register.restoreSame' : r.kept ? 'flows.register.restoredKeptMine' : mine ? 'flows.register.restoredMine' : 'flows.register.restored'));
        // Read again: the person's version just kept is offered back from this run.
        if (!r.same) onRestored();
      },
      (e: unknown) => {
        const code = e instanceof ApiError ? e.message : '';
        showToast(tr(code === 'version-gone' ? 'flows.register.restoreGone' : code === 'version-place' ? 'flows.register.restorePlace' : code === 'version-not-kept' ? 'flows.register.restoreNotKept' : 'flows.register.restoreFailed'));
      },
    ).finally(() => setBusy(false));
  };
  return (
    <span class="fr-file-versions">
      {notes.length ? <span class="meta">{` · ${notes.join(' · ')}`}</span> : null}
      {file.version ? <Button variant="link" size="sm" type="button" disabled={busy} tip={tr('flows.register.restoreTip')} onClick={() => restore(file.version!, false)}>{tr('flows.register.restore')}</Button> : null}
      {file.kept ? <Button variant="link" size="sm" type="button" disabled={busy} tip={tr('flows.register.restoreTip')} onClick={() => restore(file.kept!, true)}>{tr('flows.register.restoreMine')}</Button> : null}
    </span>
  );
}
