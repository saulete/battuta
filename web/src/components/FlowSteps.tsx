import { useEffect, useId, useRef, useState } from 'preact/hooks';
import type { VNode } from 'preact';
import { t } from '../store.ts';
import { Dialog, IconButton, StatusBadge, useMedia } from '../design/primitives.tsx';
import { NARROW_QUERY } from '../design/layout.ts';
import { overlayOpen } from '../overlay.ts';
import type { FlowCardExamples, FlowCardLibrary, FlowCardStep } from '../../../src/shared/api.ts';
import type { Lang } from '../../../src/shared/i18n/t.ts';
import { dayTime } from '../routines.ts';
import { money } from '../format.ts';
import { shownModelText } from '../model-names.ts';
import { conditionPlain, conditionText } from './flow-condition.ts';
import { reachLines } from '../../../src/shared/flow-reach.ts';
import { StepAsk, StepModel, type FlowStepEdit } from './flow-step/index.ts';
import './flow-views.css';

/**
 * The steps of a routine with steps, as one vertical drawing that is also a list (plan of Flujos,
 * C2): every step a box with its sentence, who does it and, while a run goes, how many cases are in
 * it; a branch indented under the step it depends on; and the box pressed opens its card, to the
 * right on a desk and from the bottom on a phone. The proposal's card and «Qué hace» share it, so
 * both say the same. Everything the flow's own files say is data: it is painted as text, never as
 * Markdown, HTML or a link.
 */

export interface FlowStepLive {
  done: number;
  running: number;
  waiting: number;
  failed: number;
  skipped: number;
  pending: number;
  /** A step that runs once for the whole run, instead of once for each case. */
  run?: 'pending' | 'running' | 'done' | 'failed';
}

export interface FlowLive {
  status: 'running' | 'done' | 'stopped';
  steps: Record<string, FlowStepLive>;
  total: number;
}

interface FlowStepsProps {
  steps: FlowCardStep[];
  noun: { one: string; many: string };
  /** A run going: its counts in each box and the screen goes to the step that is running. */
  live?: FlowLive | null;
  /**
   * `aside`: the column and the card of the pressed step, to the right on a desk and as a sheet from
   * the bottom on a phone (the routine's «Qué hace»). `inline`: the card opens under its step, for a
   * narrow place of its own (the proposal's card).
   */
  variant?: 'aside' | 'inline';
  /**
   * The routine the card belongs to, for what changes it from the card itself: the model of an AI
   * step and «Cambiar este paso» (plan of Flujos, tanda 3). Absent on a proposal's card or a draft,
   * where there is no routine yet: the card then only says what the flow says.
   */
  edit?: FlowStepEdit;
}

/** Why a step runs or not, in the person's words: the condition names its step, field and comparison. */
export function FlowSteps({ steps, noun, live = null, variant = 'aside', edit }: FlowStepsProps): VNode {
  const tr = t.value;
  const [selected, setSelected] = useState<string | null>(null);
  const narrow = useMedia(NARROW_QUERY);
  const detailId = useId();
  const refs = useRef(new Map<string, HTMLButtonElement>());
  const selectedIndex = steps.findIndex((s) => s.id === selected);
  const selectedStep = selectedIndex >= 0 ? steps[selectedIndex]! : null;
  const runningId = live?.status === 'running' ? steps.find((s) => (live.steps[s.id]?.running ?? 0) > 0)?.id ?? null : null;
  const rootRef = useRef<HTMLDivElement>(null);
  const lastRunning = useRef<string | null>(null);
  /** The person has not moved since this run opened: the drawing may follow the step that runs. */
  const follow = useRef(true);
  /** Our own jump's scroll event is not the person moving. */
  const ignoreScrollUntil = useRef(0);

  const close = () => {
    const id = selected;
    setSelected(null);
    if (id) requestAnimationFrame(() => refs.current.get(id)?.focus());
  };
  // Always the step pressed, never a toggle: Enter may reach here twice (the key and its click) and
  // the card must stay open; its ×, Esc or another step close it.
  const activate = (id: string) => setSelected(id);

  // Esc closes the card on a desk (on a phone the sheet has its own, and keeps the focus inside).
  useEffect(() => {
    if (!selected) return;
    if (variant === 'aside' && narrow) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented || overlayOpen()) return;
      e.preventDefault();
      close();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [selected, variant, narrow]);

  // A run that starts (or a panel that opens on one) follows its running step from the first read.
  useEffect(() => {
    if (live?.status !== 'running') {
      lastRunning.current = null;
      return;
    }
    lastRunning.current = null;
    follow.current = true;
  }, [live?.status]);

  // The person moving is a scroll anywhere or the focus inside the column; the card open stops it too.
  // Once stopped, the drawing stays where the person left it until another run starts.
  useEffect(() => {
    const stop = () => { follow.current = false; };
    const onScroll = () => {
      if (Date.now() < ignoreScrollUntil.current) return;
      stop();
    };
    const root = rootRef.current;
    document.addEventListener('scroll', onScroll, { capture: true, passive: true });
    root?.addEventListener('focusin', stop);
    return () => {
      document.removeEventListener('scroll', onScroll, { capture: true });
      root?.removeEventListener('focusin', stop);
    };
  }, []);
  useEffect(() => {
    if (selected) follow.current = false;
  }, [selected]);

  // Go to the step that runs when the panel opens, and after it only while the person has not moved;
  // never a slide, so «reduce motion» has nothing to turn off.
  useEffect(() => {
    if (!runningId || lastRunning.current === runningId) return;
    const first = lastRunning.current === null;
    if (!first && !follow.current) return;
    lastRunning.current = runningId;
    const step = refs.current.get(runningId)?.closest<HTMLElement>('[data-flow-step]');
    if (!step) return;
    ignoreScrollUntil.current = Date.now() + 300;
    step.scrollIntoView?.({ block: 'center', behavior: 'auto' });
  }, [runningId]);

  return (
    <div ref={rootRef} class={`fv-flow fv-flow--${variant}`}>
      <div class="fv-flow-main">
        <ol class="fv-steps" aria-label={tr('flows.steps.list')}>
          {steps.map((step, i) => {
            const open = selected === step.id;
            const isRunning = runningId === step.id;
            const item = live?.steps[step.id];
            return (
              <li key={step.id} class={`fv-step${step.when ? ' fv-step--branch' : ''}`} data-flow-step={step.id}>
                {step.when && <p class="fv-branch">{tr('flows.flowCard.onlyWhen', { condition: conditionPlain(steps, step.when, tr) })}</p>}
                <button
                  type="button"
                  class={`fv-step-btn fv-step-btn--${step.kind}${open ? ' is-selected' : ''}${isRunning ? ' is-running' : ''}`}
                  aria-expanded={open}
                  aria-controls={open && variant === 'aside' && !narrow ? detailId : undefined}
                  aria-current={isRunning ? 'step' : undefined}
                  ref={(el) => { if (el) refs.current.set(step.id, el); else refs.current.delete(step.id); }}
                  onClick={() => activate(step.id)}
                  onKeyDown={(e) => {
                    if (e.key !== 'Enter' && e.key !== ' ') return;
                    e.preventDefault();
                    activate(step.id);
                  }}
                >
                  <span class="fv-step-num" aria-hidden="true">{i + 1}</span>
                  <span class="fv-step-body">
                    <span class="fv-step-text">{step.explica}</span>
                    <span class="fv-step-badges">
                      <KindBadges step={step} />
                      {isRunning && <StatusBadge tone="accent">{tr('flows.live.here')}</StatusBadge>}
                      {item && <LiveBadges item={item} />}
                    </span>
                  </span>
                </button>
                {variant === 'inline' && open && <StepCard steps={steps} step={step} index={i + 1} noun={noun} live={item} onClose={close} {...(edit ? { edit } : {})} />}
              </li>
            );
          })}
        </ol>
        {steps.some((s) => s.when) && <p class="fv-step-meta">{tr('flows.flowCard.conditions')}</p>}
      </div>
      {variant === 'aside' && !narrow && (
        <aside class="fv-detail-aside" id={detailId} aria-label={tr('flows.steps.detail')} aria-live="polite">
          {selectedStep
            ? <StepCard steps={steps} step={selectedStep} index={selectedIndex + 1} noun={noun} live={live?.steps[selectedStep.id]} onClose={close} {...(edit ? { edit } : {})} />
            : <p class="fv-step-meta">{tr('flows.steps.pick')}</p>}
        </aside>
      )}
      {variant === 'aside' && narrow && selectedStep && (
        <Dialog
          title={tr('flows.steps.step', { n: selectedIndex + 1 })}
          onClose={close}
          closeLabel={tr('flows.steps.close')}
          size="wide"
          class="fv-step-dialog"
        >
          <StepCard steps={steps} step={selectedStep} index={selectedIndex + 1} noun={noun} live={live?.steps[selectedStep.id]} head={false} plain {...(edit ? { edit } : {})} />
        </Dialog>
      )}
    </div>
  );
}

/** Who does this step: code (or Battuta leaving the case in its folder), the AI with its model, a click of the person, and once per run. */
function KindBadges({ step }: { step: FlowCardStep }): VNode {
  const tr = t.value;
  const ai = step.ai;
  return (
    <>
      {step.kind === 'code' && !step.reach?.call && <StatusBadge tone="green">{tr(step.place ? 'flows.flowCard.place' : 'flows.flowCard.code')}</StatusBadge>}
      {step.reach?.call && step.reach.tools?.[0] && <StatusBadge tone="green">{tr('flows.flowCard.uses', { connector: step.reach.tools[0].connector })}</StatusBadge>}
      {step.kind === 'ai' && <StatusBadge tone="accent">{ai?.model ? tr('flows.flowCard.aiModel', { model: shownModelText(ai.model) }) : tr('flows.flowCard.ai')}</StatusBadge>}
      {step.kind === 'approval' && <StatusBadge tone="amber">{tr('flows.flowCard.approval')}</StatusBadge>}
      {step.perRun && <StatusBadge>{tr('flows.flowCard.perRun')}</StatusBadge>}
      {step.reach && <StatusBadge tone="amber">{tr('flows.flowCard.online')}</StatusBadge>}
    </>
  );
}

/** How many cases of the run are in this step now: the ones that ended, wait, failed or are to come. */
function LiveBadges({ item }: { item: FlowStepLive }): VNode {
  const tr = t.value;
  if (item.run) {
    if (item.run === 'running') return <StatusBadge tone="accent">{tr('flows.register.running')}</StatusBadge>;
    if (item.run === 'done') return <StatusBadge tone="green">{tr('flows.live.runDone')}</StatusBadge>;
    if (item.run === 'failed') return <StatusBadge tone="red">{tr('flows.register.stepFailed')}</StatusBadge>;
    return <StatusBadge>{tr('flows.live.atEnd')}</StatusBadge>;
  }
  const seen = item.done + item.running + item.waiting + item.failed;
  return (
    <>
      {item.running > 0 && <StatusBadge tone="accent">{tr('flows.live.now', { n: item.running })}</StatusBadge>}
      {item.waiting > 0 && <StatusBadge tone="amber">{tr('flows.live.waiting', { n: item.waiting })}</StatusBadge>}
      {item.failed > 0 && <StatusBadge tone="red">{tr('flows.live.failed', { n: item.failed })}</StatusBadge>}
      {item.done > 0 && <StatusBadge tone="green">{tr('flows.live.done', { n: item.done })}</StatusBadge>}
      {seen === 0 && item.skipped > 0 && <StatusBadge>{tr('flows.live.skipped', { n: item.skipped })}</StatusBadge>}
      {seen === 0 && item.skipped === 0 && item.pending > 0 && <StatusBadge>{tr('flows.live.pending', { n: item.pending })}</StatusBadge>}
    </>
  );
}

/** The card of one step: what it does, who does it, where its text goes, what it reads and leaves. */
export function StepCard({ steps, step, index, noun, live, onClose, edit, head = true, plain = false }: {
  steps: FlowCardStep[];
  step: FlowCardStep;
  index: number;
  noun: { one: string; many: string };
  live?: FlowStepLive;
  onClose?: () => void;
  edit?: FlowStepEdit;
  /** Its own head with the step's number and the ×; the sheet from the bottom already has both. */
  head?: boolean;
  /** Directly on the sheet of the bottom card, with no paper of its own inside it. */
  plain?: boolean;
}): VNode {
  const tr = t.value;
  const ai = step.ai;
  const service = ai?.service?.name ?? null;
  // A click of the person neither fails nor is asked of a session: it waits for them.
  const canFail = step.kind !== 'approval';
  // `si_falla` lands with the engine's own change; reading it as it comes lets the two land in either
  // order. Take the cast out (read step.si_falla) once FlowCardStep has the field.
  const siFalla = (step as FlowCardStep & { si_falla?: 'parar' | 'seguir' }).si_falla;
  return (
    <div class={`fv-detail${plain ? ' fv-detail--plain' : ''}`}>
      {head && (
        <div class="fv-detail-head">
          <h3 class="fv-detail-title">{tr('flows.steps.step', { n: index })}</h3>
          {onClose && <IconButton icon="close" size="sm" label={tr('flows.steps.close')} onClick={onClose} />}
        </div>
      )}
      <dl class="fv-facts">
        <div class="fv-fact">
          <dt>{tr('flows.steps.what')}</dt>
          <dd>{step.explica}</dd>
        </div>
        <div class="fv-fact">
          <dt>{tr('flows.steps.who')}</dt>
          <dd>
            <span class="fv-step-badges"><KindBadges step={step} /></span>
            {step.kind === 'ai' && !ai?.model && <span class="fv-step-meta fv-step-warn">{tr('flows.flowCard.noModel')}</span>}
          </dd>
        </div>
        {step.kind === 'ai' && edit && (
          <div class="fv-fact">
            <dt>{tr('flows.steps.model')}</dt>
            <dd><StepModel step={step} routineId={edit.routineId} assistant={edit.assistant} defaultModel={edit.defaultModel} onSaved={edit.onSaved} /></dd>
          </div>
        )}
        {step.kind === 'ai' && service && (
          <div class="fv-fact">
            <dt>{tr('flows.steps.where')}</dt>
            <dd>{tr(ai?.mode === 'read' ? 'flows.flowCard.serviceRead' : 'flows.flowCard.serviceWrite', { noun: noun.one, service })}</dd>
          </div>
        )}
        {step.kind === 'code' && !step.reach?.call && (
          <div class="fv-fact">
            <dt>{tr('flows.steps.reads')}</dt>
            <dd>{step.reads?.length ? step.reads.join(' · ') : tr('flows.steps.readsNone')}</dd>
          </div>
        )}
        {step.kind === 'code' && !step.reach?.call && (
          <div class="fv-fact">
            <dt>{tr('flows.steps.writes')}</dt>
            <dd>{step.writes ?? tr('flows.steps.writesNone')}</dd>
          </div>
        )}
        {step.reach && (
          <div class="fv-fact">
            <dt>{tr('flows.steps.reach')}</dt>
            <dd>{reachLines(step.reach, tr).join(' · ')}</dd>
          </div>
        )}
        {!!step.fields?.length && (
          <div class="fv-fact">
            <dt>{tr('flows.flowCard.sees')}</dt>
            <dd>{step.fields.join(' · ')}</dd>
          </div>
        )}
        {!!step.outputs?.length && (
          <div class="fv-fact">
            <dt>{tr('flows.flowCard.chooses')}</dt>
            <dd>{step.outputs.map((x) => x.text).join(' · ')}</dd>
          </div>
        )}
        {step.when && (
          <div class="fv-fact">
            <dt>{tr('flows.steps.when')}</dt>
            <dd>{conditionText(steps, step.when, tr)}</dd>
          </div>
        )}
        {canFail && (
          <div class="fv-fact">
            <dt>{tr('flows.steps.ifFails')}</dt>
            <dd>
              {tr(siFalla === 'seguir' ? 'flows.steps.ifFailsGo' : 'flows.steps.ifFailsStop')}
              {step.reach && <><br />{tr('flows.steps.ifFailsRetry')}</>}
            </dd>
          </div>
        )}
        {live && (
          <div class="fv-fact">
            <dt>{tr('flows.live.title')}</dt>
            <dd><span class="fv-step-badges"><LiveBadges item={live} /></span></dd>
          </div>
        )}
      </dl>
      {canFail && edit && <StepAsk routineId={edit.routineId} step={step.id} />}
    </div>
  );
}

/** What the examples say of this exact version, or that it has not been tried; never what a session remembers. */
export function FlowTrial({ examples, lang }: { examples: FlowCardExamples; lang: Lang }): VNode {
  const tr = t.value;
  const trial = examples.trial;
  if (!trial) return <p class="fv-trial-untried">{tr('flows.flowCard.untried')}</p>;
  const all = trial.passed === trial.total;
  return (
    <div class="fv-trial">
      <div class="fv-trial-line">
        <StatusBadge tone={all ? 'green' : 'amber'}>{tr('flows.flowCard.trialResult', { passed: trial.passed, total: trial.total })}</StatusBadge>
        {trial.approvals > 0 && <StatusBadge tone="amber">{tr('flows.flowCard.trialApprovals', { n: trial.approvals })}</StatusBadge>}
      </div>
      <p class="fv-step-meta">
        {tr('flows.flowCard.trialAt', { when: dayTime(lang, trial.at) })}
        {' · '}
        {trial.costUnknown ? tr('flows.flowCard.costUnknown') : tr('flows.flowCard.trialCost', { cost: money(lang, trial.costUsd) })}
      </p>
    </div>
  );
}

/**
 * What the examples compare with: the answers the person already gave («ya conoces»), or answers the
 * session wrote, which the person should review. Nothing when it is not known who wrote them.
 */
export function FlowExamplesNote({ noun, by }: { noun: { many: string }; by: FlowCardExamples['by'] }): VNode | null {
  if (by === 'user') return <p class="fv-step-meta">{t.value('flows.flowCard.compares', { many: noun.many })}</p>;
  if (by === 'session') return <p class="fv-step-meta">{t.value('flows.flowCard.sessionAnswers')}</p>;
  return null;
}

/**
 * Who does the steps, counted: «Con IA: 2 · Código: 2 · Te pide un clic: 1» (the kinds there are). A
 * step that only leaves the case in its folder (`dejar`) or calls a connector is Battuta's own, not
 * code: it is not counted (the connector says itself on its step and under «Fuera de este equipo»).
 */
export function stepsSummary(steps: FlowCardStep[]): string {
  const tr = t.value;
  const n = (kind: FlowCardStep['kind']) => steps.filter((s) => s.kind === kind && !s.place && !s.reach?.call).length;
  return ([['ai', 'flows.flowCard.summaryAi'], ['code', 'flows.flowCard.summaryCode'], ['approval', 'flows.flowCard.summaryApproval']] as const)
    .filter(([kind]) => n(kind) > 0)
    .map(([kind, key]) => tr(key, { n: n(kind) }))
    .join(' · ');
}

/** The Python libraries a flow installs, as «Instala: …» says them: «python-docx 1.1.2 · openpyxl 3.1.5». */
/** «python-docx 1.1.2 · propia 1.0.0 (indice.ejemplo.com)»: one from another index than PyPI says its host. */
export const librariesText = (libs: readonly FlowCardLibrary[]): string => libs.map((l) => `${l.name} ${l.version}${l.index ? ` (${hostOf(l.index)})` : ''}`).join(' · ');
const hostOf = (url: string) => { try { return new URL(url).host; } catch { return url; } };

/** The services the AI steps send a case's text to, each once, by name; empty: none is known. */
export function servicesOf(steps: FlowCardStep[]): string[] {
  return [...new Set(steps.flatMap((s) => (s.ai?.service ? [s.ai.service.name] : [])))];
}
