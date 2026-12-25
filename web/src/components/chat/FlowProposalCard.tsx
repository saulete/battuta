import { useEffect, useRef, useState } from 'preact/hooks';
import type { ChatItem } from '../../../../src/shared/chat.ts';
import type { FlowAcceptChoice, FlowChangedView, FlowProposalView } from '../../../../src/shared/api.ts';
import { ApiError, api } from '../../api.ts';
import { appState, go, t } from '../../store.ts';
import { projects } from '../../sessions.ts';
import { offText } from '../../builder/RunFacts.tsx';
import { loadRoutines, routinesLoaded, routinesView, scheduleText, when } from '../../routines.ts';
import { showToast } from '../../toast.ts';
import { BannerBar, Button, Sheet, StatusBadge } from '../../design/primitives.tsx';
import { StepEnclosureNotice } from '../StepEnclosure.tsx';
import { FlowExamplesNote, FlowSteps, FlowTrial, librariesText, servicesOf, stepsSummary } from '../FlowSteps.tsx';
import { reachByStep } from '../../../../src/shared/flow-reach.ts';
import { FlowChoices, FlowSafety, asksAnything, carriedChoice, choiceBody, choiceProblem, emptyChoice, entriesOf, hasChoices, indexesOf, missingCount, trialBody, type ChoiceProblem, type FlowChoiceValue } from '../flow-choices/index.ts';
import { FlowSwap } from './FlowSwap.tsx';
import { FlowCardPointer, drawnBeside } from '../flow-draft/index.ts';
import './flow-proposal.css';

/**
 * The card of a routine with steps that a session proposed (plan of Flujos, P8b): what the server
 * says of this exact version (its steps, examples, what it reads and leaves, what asks for a click
 * and this computer's enclosure), the fichas of what the person chooses for it with the picker (what
 * it reads, where it leaves files, «mover», the tops: «Crear» stays off until they are complete; a
 * change of a routine starts them with what the routine has), and
 * «Crear», which sends back the fingerprints the card showed with those choices.
 * Nothing here decides what is safe: the server refuses another version or a missing box, and the
 * card paints that answer. Everything that
 * comes from the flow's files is text.
 */

const lang = () => appState.value?.lang ?? 'es';

/** What changed between the card the person saw and the one the server now has, in words. */
function changedWords(before: FlowProposalView, now: FlowProposalView, tr: typeof t.value): string[] {
  const words: string[] = [];
  if (JSON.stringify(before.steps) !== JSON.stringify(now.steps)) words.push(tr('flows.flowCard.changedSteps'));
  if (JSON.stringify([before.cases, before.reads, before.writes, before.inputs, before.output]) !== JSON.stringify([now.cases, now.reads, now.writes, now.inputs, now.output])) words.push(tr('flows.flowCard.changedFiles'));
  if ((before.examples?.count ?? null) !== (now.examples?.count ?? null)) words.push(tr('flows.flowCard.changedExamples', { before: before.examples?.count ?? 0, now: now.examples?.count ?? 0 }));
  else if ((before.examples?.print ?? null) !== (now.examples?.print ?? null)) words.push(tr('flows.flowCard.changedAnswers'));
  else if (before.print !== now.print) words.push(tr('flows.flowCard.changedFlow'));
  return words.length ? words : [tr('flows.flowCard.changedFlow')];
}

/** The flow in the project no longer passes its rules: the server says `flow-invalid` with what is wrong. */
const isInvalid = (e: unknown) => e instanceof ApiError && e.message === 'flow-invalid';

type CardProps = {
  item: Extract<ChatItem, { kind: 'proposal' }>;
  sessionId?: string;
  /** In the drawing beside the chat of «Nuevo flujo»: the whole card there, never a pointer to itself. */
  column?: boolean;
};

/** In the chat, a proposal the drawing beside it carries is only a pointer there: one card, in one place. */
export function FlowProposalCard(props: CardProps) {
  if (!props.column && drawnBeside(props.item, props.sessionId)) return <FlowCardPointer item={props.item} sessionId={props.sessionId!} />;
  return <FlowProposalBody {...props} />;
}

function FlowProposalBody({ item, sessionId }: CardProps) {
  const tr = t.value;
  const proposal = routinesView.value.proposals.find((p) => p.id === item.id && (!sessionId || p.sessionId === sessionId));
  const d = proposal?.draft ?? item.routine;
  const live = item.status === 'waiting' && !!proposal;
  const unknown = item.status === 'waiting' && !proposal && !routinesLoaded.value;
  useEffect(() => { if (unknown) void loadRoutines().catch(() => {}); }, [unknown]);

  const [card, setCard] = useState<FlowProposalView | null>(null);
  // `invalid`: the flow in the project no longer passes its rules (422 flow-invalid); said in words.
  const [loadFailed, setLoadFailed] = useState<false | 'invalid' | 'other'>(false);
  const [tick, setTick] = useState(0);
  const [checked, setChecked] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [changed, setChanged] = useState<string[] | null>(null);
  const [creating, setCreating] = useState(false);
  const [trying, setTrying] = useState(false);
  const [tryError, setTryError] = useState<string | null>(null);
  // What the person picks on the fichas; kept while the card is read again («Probar»), emptied when the flow asks for other things.
  const [picked, setPicked] = useState<FlowChoiceValue | null>(null);
  const [problem, setProblem] = useState<ChoiceProblem | null>(null);
  // A change of a routine: what its fichas came with from it, and whether the person touched them before that arrived.
  const [carried, setCarried] = useState<Record<string, string> | undefined>(undefined);
  const touched = useRef(false);
  const alive = useRef(true);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);

  useEffect(() => {
    if (!live) return;
    let on = true;
    setLoadFailed(false);
    void api.flowProposal(item.id).then((v) => { if (on) setCard(v); }, (e: unknown) => { if (on) setLoadFailed(isInvalid(e) ? 'invalid' : 'other'); });
    return () => { on = false; };
  }, [live, item.id, tick]);

  // Another version: the box of the earlier one does not count (the server asks again too).
  useEffect(() => { setChecked(false); }, [card?.print]);
  const asksKey = card ? JSON.stringify([entriesOf(card), card.output ?? null, card.libraries]) : '';
  useEffect(() => {
    setPicked(card ? emptyChoice(card) : null);
    setProblem(null);
    setCarried(undefined);
    touched.current = false;
    // A change of a routine already created starts with what it has: the person chose it, never the session.
    if (!card || !d.replaces || !asksAnything(card)) return;
    let on = true;
    void api.flowRoutine(d.replaces).then((had) => {
      if (!on || touched.current) return;
      const got = carriedChoice(card, had);
      setPicked(got.value);
      setCarried(got.carried);
    }, () => {});
    return () => { on = false; };
  }, [asksKey, d.replaces]);

  const project = projects.value.find((p) => p.path === proposal?.projectPath);
  const first = proposal?.first ?? null;
  const needsBox = card?.enclosure.needsConfirmation === true;
  const missing = card && picked ? missingCount(card, picked) : 0;
  const canCreate = !!card && !!proposal && (!needsBox || checked) && missing === 0 && !creating && !trying;

  const create = async () => {
    if (!canCreate || !card || !proposal) return;
    setCreating(true);
    setNotice(null);
    setChanged(null);
    const choice: FlowAcceptChoice = {
      flowPrint: card.print,
      ...(card.examples ? { examplesPrint: card.examples.print } : {}),
      ...(needsBox ? { confirm: checked } : {}),
      ...(picked && hasChoices(card) ? choiceBody(card, picked) : {}),
    };
    setProblem(null);
    try {
      const made = await api.acceptProposal(item.id, choice);
      const swapped = d.converts ? card.converts : undefined;
      // «Pasarla a pasos»: the AI routine was paused by «Crear»; «Deshacer» takes the flow away and resumes it.
      showToast(swapped ? tr('flows.toSteps.done', { name: swapped.name }) : d.replaces ? tr('flows.change.applied', { name: made.name }) : tr('flows.created'), swapped ? async () => {
        await api.removeRoutine(made.id);
        if (!swapped.paused) await api.updateRoutine(swapped.id, { paused: false });
      } : undefined);
      go('flows', `r-${made.id}`);
    } catch (e) {
      if (e instanceof ApiError && e.status === 409 && e.message === 'flow-changed' && e.body && typeof e.body === 'object' && 'card' in e.body) {
        const next = (e.body as FlowChangedView).card;
        setChanged(changedWords(card, next, tr));
        setCard(next);
        setChecked(false);
        setNotice(tr('flows.flowCard.changedBody'));
      } else if (e instanceof ApiError && e.status === 400 && e.message === 'needs-confirmation') {
        setNotice(tr('flows.flowCard.needsBox'));
        setTick((n) => n + 1);
      } else if (choiceProblem(e, card)) {
        setProblem(choiceProblem(e, card));
      } else if (isInvalid(e)) {
        setNotice(tr('flows.flowCard.invalid'));
      } else {
        setNotice(tr('flows.flowCard.createFailed', { detail: e instanceof Error ? e.message : '' }));
      }
    } finally {
      setCreating(false);
    }
  };

  const tryIt = async () => {
    if (trying || !card?.examples) return;
    // Another index is the person's: with its brake on here, nothing is tried (the server says the same).
    if (indexesOf(card).length && !picked?.allow.otherIndex) { setProblem({ at: 'brakes', text: 'flows.brakes.errIndex' }); return; }
    setTrying(true);
    setTryError(null);
    const before = card.examples.trial?.at ?? 0;
    try {
      // What the card has now is what is tried: the brakes the person turned off, and the tops.
      await api.tryFlowProposal(item.id, picked && hasChoices(card) ? trialBody(card, picked) : {});
    } catch (e) {
      if (alive.current) {
        setTrying(false);
        setTryError(e instanceof ApiError && e.message === 'session-closed'
          ? tr('flows.flowCard.tryClosed')
            : e instanceof ApiError && (e.message === 'try-unavailable' || e.message === 'busy') ? tr('flows.flowCard.tryBusy') : tr('flows.flowCard.tryFailed'));
      }
      return;
    }
    // The answer of «Probar» is 202: the trial goes on in the proposal's session and does not notify.
    // The card asks again until the server says it is no longer trying, and keeps what it finds.
    for (let i = 0; i < 200; i++) {
      await new Promise((done) => setTimeout(done, 2500));
      if (!alive.current) return;
      try {
        const next = await api.flowProposal(item.id);
        if (!alive.current) return;
        setCard(next);
        if (!next.trying) {
          if ((next.examples?.trial?.at ?? 0) <= before) setTryError(tr('flows.flowCard.tryFailed'));
          break;
        }
      } catch {
        if (alive.current) setTryError(tr('flows.flowCard.tryFailed'));
        break;
      }
    }
    if (alive.current) setTrying(false);
  };

  const discard = () => void api.discardProposal(item.id).catch(() => showToast(tr('files.failed', { detail: '' })));

  if (item.status !== 'waiting') {
    return (
      <Sheet class="flow-card flow-card--status" title={d.name}>
        <StatusBadge tone={item.status === 'created' ? 'green' : 'neutral'}>{tr(item.status === 'created' ? 'routines.proposal.created' : 'routines.proposal.discarded')}</StatusBadge>
        {item.status === 'created' && <p><Button variant="link" type="button" onClick={() => go('flows')}>{tr('flows.seeInFlows')}</Button></p>}
      </Sheet>
    );
  }

  if (!proposal) {
    return (
      <Sheet class="flow-card flow-card--status" title={d.name}>
        {unknown
          ? <p class="fv-step-meta" role="status">{tr('flows.flowCard.loading')}</p>
          : <p class="fv-step-meta">{tr('routines.proposal.gone')}</p>}
      </Sheet>
    );
  }

  if (!card) {
    return (
      <Sheet class="flow-card flow-card--status" title={d.name}>
        {loadFailed === 'invalid'
          ? <p class="bad-text" role="alert">{tr('flows.flowCard.invalid')}</p>
          : loadFailed
          ? <><p class="bad-text" role="alert">{tr('flows.flowCard.loadFailed')}</p><Button type="button" onClick={() => setTick((n) => n + 1)}>{tr('flows.flowCard.retry')}</Button></>
          : <p class="fv-step-meta" role="status">{tr('flows.flowCard.loading')}</p>}
      </Sheet>
    );
  }

  const busy = trying || card.trying;
  const action = card.examples
    ? busy ? tr('flows.flowCard.trying')
      : card.examples.trial ? tr('flows.flowCard.tryAgain') : tr('flows.flowCard.try')
    : null;
  const open = asksAnything(card);
  // All that is missing is the brake of another index: said as that, not as a ficha to complete.
  const onlyIndex = missing === 1 && indexesOf(card).length > 0 && !picked?.allow.otherIndex;
  const boxHint = missing > 0 ? tr(onlyIndex ? 'flows.brakes.indexHint' : 'flows.choices.missingHint') : needsBox && !checked ? tr('flows.flowCard.boxFirst') : null;
  const services = servicesOf(card.steps);
  // The steps first and open: what the flow does is what the person reads before anything else.
  const steps = (
    <Sheet class="flow-card-steps" elevated={false} title={tr('flows.flowCard.steps')} subtitle={stepsSummary(card.steps)}>
      <FlowSteps steps={card.steps} noun={card.noun} variant="inline" />
    </Sheet>
  );
  // How the code steps are enclosed: in «Seguridad» when it is only said; out in sight when it asks for the box.
  const enclosure = card.enclosure.hasCode && (
    <StepEnclosureNotice
      steps={card.enclosure}
      cases={open ? tr('flows.choices.casesChosen') : tr('flows.flowCard.caseFolder', { folder: card.cases.folder })}
      {...(needsBox ? { confirm: { checked, onChange: setChecked } } : {})}
      online={card.enclosure.online === true}
      sharedOnline={card.enclosure.sharedOnline === true}
    />
  );

  return (
    <Sheet
      class="flow-card"
      title={<><span>{d.name}</span> <StatusBadge tone="accent">{tr('flows.flowCard.proposal')}</StatusBadge>{missing > 0 && <> <StatusBadge tone="amber">{tr(missing === 1 ? 'flows.choices.missingOne' : 'flows.choices.missingMany', { n: missing })}</StatusBadge></>}</>}
      subtitle={<>{tr('flows.flowCard.kind')}{project ? ` · ${project.name}` : ''}</>}
    >
      {card.changedSinceProposed && <BannerBar tone="amber">{tr('flows.flowCard.changedSinceProposed')}</BannerBar>}
      {changed && (
        <BannerBar tone="amber">
          <strong>{tr('flows.flowCard.changedTitle')}</strong>
          <ul class="flow-card-changed">{changed.map((x, i) => <li key={i}>{x}</li>)}</ul>
        </BannerBar>
      )}
      {notice && <p class="flow-card-notice" role="note">{notice}</p>}
      {!!card.reachAdded?.length && (
        <BannerBar tone="amber">
          <strong>{tr('flows.flowCard.reachAdded')}</strong>
          <ul class="flow-card-changed">{reachByStep(card.steps, tr, card.reachAdded).map((x, i) => <li key={i}>{x}</li>)}</ul>
        </BannerBar>
      )}
      {steps}

      <dl class="flow-card-facts">
        <dt>{tr('routines.when')}</dt>
        <dd>
          {scheduleText(d.schedule, tr)}
          {first !== null && !d.replaces && <> · {tr('routines.proposal.first', { when: when(lang(), first) })}</>}
        </dd>
        <dt>{tr('routines.missed')}</dt>
        <dd>{offText(d.missed)}</dd>
        {/* A flow of the open form says what it reads and leaves on its fichas; here, only the project's own files. */}
        {(!open || card.reads.length > 0) && <>
          <dt>{tr(open ? 'flows.choices.readsProject' : 'flows.flowCard.reads')}</dt>
          <dd>
            {!open && tr('flows.flowCard.readsCases', { folder: card.cases.folder, pattern: card.cases.pattern })}
            {card.reads.length > 0 && <>{open ? '' : ' · '}{card.reads.join(' · ')}</>}
          </dd>
        </>}
        {(!open || card.writes.length > 0) && <>
          <dt>{tr('flows.flowCard.writes')}</dt>
          <dd>{card.writes.length > 0 ? card.writes.join(' · ') : tr('flows.flowCard.writesNone')}</dd>
        </>}
        {services.length > 0 && <>
          <dt>{tr('flows.flowCard.sendsTo')}</dt>
          <dd>{tr('flows.flowCard.sendsToText', { noun: card.noun.one, services: services.join(', ') })}</dd>
        </>}
        {card.steps.some((s) => s.reach) && <>
          <dt>{tr('flows.flowCard.reachTitle')}</dt>
          <dd><ul class="flow-card-changed">{reachByStep(card.steps, tr).map((x, i) => <li key={i}>{x}</li>)}</ul></dd>
        </>}
      </dl>

      {d.why && <p class="fv-step-meta">{tr('routines.proposal.why', { why: d.why })}</p>}

      {hasChoices(card) && picked && (
        <FlowChoices
          asks={card}
          value={picked}
          onChange={(v) => { touched.current = true; setPicked(v); setProblem(null); }}
          {...(carried ? { carried } : {})}
          idPrefix={`flow-${item.id}`}
          start={proposal.projectPath}
          problem={problem}
          disabled={creating}
          safety={false}
        />
      )}

      <section class="flow-card-sec" aria-label={tr('flows.flowCard.examples')}>
        <h3 class="flow-card-h">{tr('flows.flowCard.examples')}</h3>
        {card.examples
          ? <FlowTrial examples={card.examples} lang={lang()} />
          : <p class="fv-step-meta">{card.examplesProblem ? tr('flows.flowCard.examplesProblem') : tr('flows.flowCard.noExamples')}</p>}
        {card.examples && <FlowExamplesNote noun={card.noun} by={card.examples.by} />}
        {card.examples?.changed && (
          <p class="fv-step-meta fv-step-warn">
            {tr('flows.flowCard.examplesChanged', { before: card.examples.changed.before, now: card.examples.changed.now })}
            {card.examples.changed.answersChanged > 0 ? ` ${tr('flows.flowCard.answersChanged', { n: card.examples.changed.answersChanged })}` : ''}
          </p>
        )}
        {card.examples && (
          <div class="actions">
            <Button type="button" disabled={busy} onClick={() => void tryIt()}>{action}</Button>
          </div>
        )}
        {tryError && <p class="bad-text" role="alert">{tryError}</p>}
      </section>

      <FlowSwap card={card} lang={lang()} />

      {picked && (
        <FlowSafety asks={card} value={picked} onChange={(v) => { touched.current = true; setPicked(v); setProblem(null); }} idPrefix={`flow-${item.id}`} problem={problem} disabled={creating}>
          {card.libraries.length > 0 && (
            <p class="fc-ficha-hint">{tr('flows.choices.installs')}: {librariesText(card.libraries)} · {tr('flows.choices.installsNote')}</p>
          )}
          {!needsBox && enclosure}
        </FlowSafety>
      )}
      {needsBox && enclosure}
      {card.enclosure.sharedOnline && <BannerBar tone="amber">{tr('flows.flowCard.sharedOnline')}</BannerBar>}
      {boxHint && <p id={`flow-box-${item.id}`} class="fv-step-meta">{boxHint}</p>}

      <div class="flow-card-actions">
        <Button variant="primary" type="button" disabled={!canCreate} ariaDescribedby={boxHint ? `flow-box-${item.id}` : undefined} onClick={() => void create()}>
          {tr(creating ? 'flows.flowCard.creating' : d.converts ? 'flows.toSteps.create' : d.replaces ? 'flows.change.apply' : 'flows.flowCard.create')}
        </Button>
        <span class="spacer" />
        <Button variant="ghost" type="button" onClick={discard}>{tr('routines.proposal.discard')}</Button>
      </div>
      <p class="fv-step-meta">{tr('flows.flowCard.createNote')}</p>
    </Sheet>
  );
}
