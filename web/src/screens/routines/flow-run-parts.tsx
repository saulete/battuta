import { useId, useState } from 'preact/hooks';
import type { VNode } from 'preact';
import type { FlowCardView, FlowRegisterCard, FlowRegisterCase, FlowRegisterDecision, FlowRegisterStep } from '../../../../src/shared/api.ts';
import type { Lang } from '../../../../src/shared/i18n/t.ts';
import { StepFailure, failureWords } from './flow-failure.tsx';
import { ApiError, api } from '../../api.ts';
import { appState, t } from '../../store.ts';
import { elapsed, money } from '../../format.ts';
import { Button, Dialog, Field, Select, Sheet, StatusBadge, TextArea } from '../../design/primitives.tsx';
import { FlowCasesDetail } from '../../inbox/index.ts';
import { flowCardsView } from '../../flows-cards.ts';
import { runClock, runDayLabel } from './run-card.tsx';

/**
 * The parts of a flow run's register (flow-runs.tsx): its decisions and their change, the facts a
 * card shows, and each case with its steps. One run's sheet puts them together.
 */

const lang = (): Lang => appState.value?.lang ?? 'es';
type TrKey = Parameters<typeof t.value>[0];

/** A decision's words: its output's text, or «Revisada a mano» for the unreviewed card's empty one. */
export function decisionText(d: FlowRegisterDecision | null, tr: typeof t.value): string {
  if (!d) return '';
  return d.texto || tr('flows.register.manualReview');
}

export function DecisionBadge({ card }: { card: FlowRegisterCard }): VNode {
  const tr = t.value;
  if (card.status === 'waiting') return <StatusBadge tone="amber">{tr('flows.register.waiting')}</StatusBadge>;
  if (card.status === 'closed') return <StatusBadge tone="neutral">{tr('flows.register.closed')}</StatusBadge>;
  return <StatusBadge tone="accent">{decisionText(card.current, tr) || tr('flows.register.done')}</StatusBadge>;
}

export function whoWhen(d: FlowRegisterDecision | null, l: Lang): string {
  if (!d) return '—';
  return `${d.byName || d.by} · ${runDayLabel(l, d.at)} ${runClock(l, d.at)}`;
}

/** The decision this one corrects, in one line: its words, who and when. */
export function beforeLine(card: FlowRegisterCard, l: Lang): string | null {
  const current = card.current;
  if (!current?.replaces) return null;
  const before = card.decisions.find((d) => d.id === current.replaces);
  if (!before) return null;
  return t.value('flows.register.before', {
    decision: before.texto || before.salida,
    who: before.byName || before.by,
    when: `${runDayLabel(l, before.at)} ${runClock(l, before.at)}`,
  });
}

/** A decided card asks for a change only when it has another output to choose. */
export function canChange(card: FlowRegisterCard): boolean {
  return card.status === 'decided' && !!card.current && card.salidas.filter((s) => s.texto).length > 1;
}

/** A card's fields as label and value in the flow's words, numbers with two decimals; or why it could not be reviewed. */
export function CardFacts({ card, l }: { card: FlowRegisterCard; l: Lang }): VNode | null {
  if (card.failure) return <span class="meta">{failureWords(card.failure.error, null, t.value).line}</span>;
  if (!card.fields.length) return null;
  return (
    <dl class="rt-facts fr-facts">
      {card.fields.map((f, i) => <div key={`${i}-${f.nombre}`} class="rt-fact"><dt class="meta">{f.nombre}</dt><dd>{valueText(f.valor, f.nombre, l)}</dd></div>)}
    </dl>
  );
}

function valueText(value: unknown, name: string, l: Lang): string {
  if (typeof value === 'number' && Number.isFinite(value)) {
    const diff = /diferencia|delta|descuadre/i.test(name);
    const text = new Intl.NumberFormat(l, {
      minimumFractionDigits: diff ? 2 : 0,
      maximumFractionDigits: diff ? 2 : 2,
    }).format(value);
    return diff && value > 0 ? `+${text}` : text;
  }
  if (typeof value === 'string') return value;
  if (value === null || value === undefined) return '—';
  if (typeof value === 'boolean') return String(value);
  try { return JSON.stringify(value); } catch { return String(value); }
}

/** A case with its steps; each step's input and output only inside «Detalles», as text. */
export function CaseSheet({ item, l, onChanged }: { item: FlowRegisterCase; l: Lang; onChanged: () => void }): VNode {
  const tr = t.value;
  const [open, setOpen] = useState(false);
  // The case waits on its approval: the card is chosen here, with Te toca's own piece.
  const flowCard = open && item.card?.status === 'waiting' ? flowCardsView.value?.cards.find((c) => c.id === item.card!.id) ?? null : null;
  // A case closed by the person's decision is not «Bien»: it says what was chosen.
  const chosen = item.status === 'done' && item.card?.status === 'decided' ? decisionText(item.card.current, tr) || null : null;
  const tone = chosen ? 'neutral' : item.status === 'done' ? 'green' : item.status === 'waiting' || item.status === 'unreviewed' ? 'amber' : item.status === 'failed' ? 'red' : item.status === 'running' ? 'accent' : 'neutral';
  const word = item.status === 'done' ? 'caseDone' : item.status === 'waiting' ? 'caseWaiting' : item.status === 'failed' ? 'caseFailed'
    : item.status === 'unreviewed' ? 'caseUnreviewed' : item.status === 'running' ? 'caseRunning' : 'caseDeferred';
  const badge = chosen ? tr('flows.register.caseDecided', { salida: chosen }) : tr(`flows.register.${word}`);
  return (
    <Sheet
      class="fr-case"
      elevated={false}
      padded={false}
      title={<span class="fr-case-title">{item.name} <StatusBadge tone={tone}>{badge}</StatusBadge></span>}
      subtitle={item.failure ? <span class="fr-case-why">{failureWords(item.failure.error, item.steps.find((s) => s.step === item.failure!.step)?.label ?? null, tr).line}</span> : null}
      fold={{ open, onToggle: () => setOpen((v) => !v) }}
    >
      <div class="fr-case-body">
        {open && item.card && !item.failure ? <CardFacts card={item.card} l={l} /> : null}
        {open ? (item.steps.length ? <Steps steps={item.steps} card={item.card} flowCard={flowCard} onDecided={onChanged} /> : <p class="meta">{tr('flows.register.stepsEmpty')}</p>) : null}
      </div>
    </Sheet>
  );
}

export function Steps({ steps, card, flowCard = null, onDecided }: { steps: FlowRegisterStep[]; card: FlowRegisterCard | null; flowCard?: FlowCardView | null; onDecided?: () => void }): VNode {
  const tr = t.value;
  const l = lang();
  return (
    <ol class="fr-steps">
      {steps.map((s) => (
        <li key={s.id} class="fr-step">
          <div class="fr-step-head">
            <span class="fr-step-label">{s.label}</span>
            {s.kind === 'approval' && card
              ? <DecisionBadge card={card} />
              : s.status === 'ok' ? null : <StatusBadge tone={s.status === 'failed' ? 'red' : s.status === 'failed-continue' || s.status === 'cut' || s.status === 'running' ? 'amber' : 'neutral'}>{tr(stepWord(s.status))}</StatusBadge>}
          </div>
          <p class="fr-step-meta">{stepFacts(s, l)}</p>
          {s.kind === 'approval' && flowCard ? (
            <FlowCasesDetail key={flowCard.id} initial={[flowCard]} onDone={onDecided ? () => onDecided() : undefined} onDecided={onDecided} embedded keys={false} />
          ) : null}
          {s.error ? <StepFailure error={s.error} step="here" /> : null}
          <details class="fr-details">
            <summary>{tr('flows.register.details')}</summary>
            <h4>{tr('flows.register.detailsInput')}</h4>
            <pre class="fr-pre" tabIndex={0}>{s.input ?? tr('flows.register.detailsNone')}</pre>
            <h4>{tr('flows.register.detailsOutput')}</h4>
            <pre class="fr-pre" tabIndex={0}>{s.output ?? tr('flows.register.detailsNone')}</pre>
            {s.outputCut ? <p class="meta">{tr('flows.register.detailsCut')}</p> : null}
          </details>
        </li>
      ))}
    </ol>
  );
}

function stepWord(status: FlowRegisterStep['status']): TrKey {
  switch (status) {
    case 'failed': return 'flows.register.stepFailed';
    case 'failed-continue': return 'flows.register.stepFailedContinued';
    case 'cut': return 'flows.register.stepCut';
    case 'deferred': return 'flows.register.stepDeferred';
    case 'running': return 'flows.register.stepRunning';
    case 'skipped': return 'flows.register.stepSkipped';
    default: return 'flows.register.stepFailed';
  }
}

/** With what and how long: «con IA · model · 2 s · 0,0006 $», «código…». */
function stepFacts(s: FlowRegisterStep, l: Lang): string {
  const tr = t.value;
  const parts: string[] = [];
  if (s.kind === 'ai') parts.push(s.model ? tr('flows.register.stepAiModel', { model: s.model }) : tr('flows.register.stepAi'));
  else if (s.kind === 'python') parts.push(tr('flows.register.stepPython'));
  else if (s.kind === 'approval') parts.push(tr('flows.register.stepApproval'));
  else if (s.kind === 'place') parts.push(tr('flows.register.stepPlace'));
  else parts.push(tr('flows.register.stepOther'));
  if (s.attempt > 0) parts.push(tr('flows.register.stepAttempt', { n: s.attempt }));
  if (s.ms !== null && s.ms > 0) parts.push(elapsed(l, s.ms));
  if (s.model !== null || s.costUnknown) parts.push(s.costUnknown || s.costUsd === null ? tr('flows.register.stepCostUnknown') : money(l, s.costUsd));
  return parts.join(' · ');
}

/** «Cambiar»: a new decision that names the one the person saw; both stay in the register. */
export function ChangeDecision({ card, name, onClose, onSaved }: { card: FlowRegisterCard; name: string; onClose: () => void; onSaved: () => void }): VNode {
  const tr = t.value;
  const formId = useId();
  const current = card.current!;
  const [salida, setSalida] = useState(current.salida);
  const [comment, setComment] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const save = (e: Event) => {
    e.preventDefault();
    if (saving) return;
    setSaving(true);
    setError(null);
    void api.flowChangeDecision(card.id, { salida, ...(comment.trim() ? { comment } : {}), replaces: current.id }).then(
      () => onSaved(),
      (e2: unknown) => {
        setSaving(false);
        const code = e2 instanceof ApiError ? e2.message : '';
        setError(code === 'changed-elsewhere' ? tr('flows.register.changeStale') : code === 'already-decided' || code === 'not-found' ? tr('flows.register.changeGone') : tr('flows.register.changeFailed'));
      },
    );
  };
  return (
    <Dialog
      title={tr('flows.register.changeTitle')}
      onClose={onClose}
      actions={<>
        <Button onClick={onClose}>{tr('common.cancel')}</Button>
        <Button variant="primary" type="submit" form={formId} disabled={saving}>{tr('flows.register.changeSave')}</Button>
      </>}
    >
      <p class="meta">{name} · {tr('flows.register.changeBody')}</p>
      <form id={formId} onSubmit={save}>
        <Field label={tr('flows.register.changeOutput')}>
          <Select value={salida} onChange={(e) => setSalida((e.currentTarget as HTMLSelectElement).value)}>
            {card.salidas.filter((s) => s.texto).map((s) => <option key={s.id} value={s.id}>{s.texto}</option>)}
          </Select>
        </Field>
        <Field label={tr('flows.register.changeComment')}>
          <TextArea value={comment} maxLength={4000} onInput={(e) => setComment((e.currentTarget as HTMLTextAreaElement).value)} />
        </Field>
        {error ? <p class="fr-error" role="alert">{error}</p> : null}
      </form>
    </Dialog>
  );
}
