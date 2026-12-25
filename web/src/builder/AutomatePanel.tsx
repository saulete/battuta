import { useEffect, useRef, useState } from 'preact/hooks';
import { t, appState, go } from '../store.ts';
import { api, ApiError } from '../api.ts';
import { isBusy } from '../sessions.ts';
import { showToast, showToastActions } from '../toast.ts';
import { isOn } from '../modules.ts';
import { can, assistantOff } from '../assistants.ts';
import { launchWithTrust } from '../folder-trust.ts';
import { missingFields } from '../components/RecipeForm.tsx';
import { DesignIcon } from '../design/Icon.tsx';
import { Button } from '../design/primitives.tsx';
import { AutomateOption } from '../components/AutomateOption.tsx';
import { formProjects } from './ProjectPick.tsx';
import { RoutineForm } from '../components/RoutineForm.tsx';
import { defaultRoutineMode, formAssistant, offeredRecipes, recipeOfDraft, type RoutineFormChange, type RoutineFormField } from './form-model.ts';
import { ChangeCard } from './ChangeCard.tsx';
import { TrialCard } from './TrialCard.tsx';
import { markTrialStarted } from './trial-sight.ts';
import { appliedRoutineDraft, draftOfAutomation, fieldError, formOf, labelsOf, neededFields, routineServerErrors, saveFormOf } from './routine-builder.ts';
import { focusFirstInvalid } from './form-note.tsx';
import { declinedMarks, editedFields, offerFor, ownRoutineContent, proposalStep, routineProposalStep, sameName, touchedAfter, tryBlock } from './draft-rules.ts';
import { askAboutProposal, isAsking, leftUnanswered, proposalQuestions } from './proposal-question.ts';
import { OfferProposal } from './OfferProposal.tsx';
import { TryButton, TryNote } from './TryButton.tsx';
import { choiceOf, effortToSend } from '../models.ts';
import { catalog } from '../catalog.ts';
import { automationAsked, automationProposing, markProposing, automationDrafts, automationLocked, loadAutomation, markAutomationSeen, setAutomationDraft, automationCreated, sendProposeRequest, automateWords, takeServerDraft, automationKeepRefused, automationProposingSince, kindsOn, kindModule, pieceKindOf, setPieceDraft, newAutomationDraft, KIND_WORD, appliedPieceDraft, automationRedecide, keepFormNow, announceSaved } from '../automation.ts';
import { KIND_ICON, NEW_LINE, NEW_WORD, openCreation } from './automate-kinds.ts';
import { PiecePanel } from './PiecePanel.tsx';
import type { AutomationKind, AutomationView, PageRoutineChoice, RoutineMode, SessionSummary } from '../../../src/shared/api.ts';
import type { Key } from '../../../src/shared/i18n/t.ts';
import { DEFAULT_ASSISTANT } from '../../../src/shared/assistants.ts';
import { routinesView } from '../routines.ts';

/*
 * Proposals the person said «no» to (or undid) live in the draft itself (`declined`), kept on the
 * server with it: never applied unasked, also after a reload or on another device (decision 5, U1);
 * the tab offers them with «Aplicarla». The question itself is proposal-question.ts, for all kinds.
 */

/**
 * «Automatizar» in a session (spec 6, piece 2): the empty state with «Proponme qué automatizar» and
 * «Rutina nueva», the open draft with the routine's own form, its changes and its clean trials, and
 * «Creado en esta sesión». It reuses the form, the cards and the panel's classes; no new style.
 */
export function AutomatePanel({ s, view, loading }: { s: SessionSummary; view: AutomationView | null; loading: boolean }) {
  const tr = t.value;
  const [attempt, setAttempt] = useState<'create' | 'try' | null>(null);
  const [busy, setBusy] = useState<'create' | 'try' | 'draft' | 'propose' | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [generalErrors, setGeneralErrors] = useState<string[]>([]);
  const [serverErrors, setServerErrors] = useState<Partial<Record<RoutineFormField, string>>>({});
  const [focusToken, setFocusToken] = useState(0);
  const panel = useRef<HTMLDivElement>(null);
  const lockRef = useRef<HTMLParagraphElement>(null);
  const wasLocked = useRef(false);
  const applying = useRef<string | null>(null);
  const d = automationDrafts.value[s.id] ?? draftOfAutomation(view?.draft?.form ?? null, s.projectPath);
  const proposal = view?.draft?.proposal ?? null;
  const locked = !!automationLocked.value[s.id];
  const offered = offeredRecipes();
  const recipe = recipeOfDraft(d, offered);
  const kind = d.kind;
  const missing = kind === 'recipe' && recipe ? missingFields(recipe.fields, d.values) : [];
  const noFiles = kind === 'recipe' && !!recipe?.needsFiles && !d.attachments.length;
  const ready_ = appState.value?.ready ?? [];
  // A change of a saved routine (started by «Pedir un cambio», or a proposal that replaces it applied
  // here) keeps that routine's assistant when none is chosen (the server's rule).
  const changedId = view?.draft?.routineId ?? d.replaces;
  const changes = changedId ? routinesView.value.routines.find((r) => r.id === changedId) : undefined;
  const sent = formAssistant(d.assistant, ready_, changes);
  // The same rule as the form and «Nueva rutina»: OpenCode's engine translates the level.
  const assistant = sent ?? DEFAULT_ASSISTANT;
  const choiceModel = assistant === 'claude-code' || d.model ? choiceOf(d.model, assistant) : null;
  const mode = (d.permissionMode ?? defaultRoutineMode(d.model)) as RoutineMode;
  const effortOk = effortToSend(choiceModel, d.effort, assistant);
  // «Cuándo» starts unchosen in the panel: «Crear» and «Probar» say so next to it.
  const needed: RoutineFormField[] = [...neededFields(d, kind, !!recipe), ...(d.schedule.trim() ? [] : ['schedule' as const])];
  const hasWhat = kind === 'text' ? !!d.prompt.trim() : kind === 'recipe' ? !!recipe : !!d.command?.length;
  const readyToCreate = !!d.name.trim() && !!d.schedule && hasWhat;
  const liveTrial = (view?.draft?.trials ?? []).some((x) => x.status === 'running' || x.status === 'asked');
  // What «Crear» also asks for, in the form's words: «Probar» says it while it is missing.
  const tryMissing = [
    ...(needed.length ? [labelsOf(needed, tr)] : []),
    ...(recipe ? recipe.fields.filter((f) => missing.includes(f.id)).map((f) => f.title) : []),
    ...(noFiles ? [tr('recipes.attachments')] : []),
  ];
  // A change: loaded from a routine, or an applied proposal replaces one of the person's (D2). It
  // follows what was applied, never the server's last proposal.
  const editing = !!view?.draft?.savedAt || !!d.replaces;
  // Worktrees only where the project is a repository; the form must not offer what the server refuses.
  const [git, setGit] = useState<boolean | null>(null);
  // The form's project: a change may move its routine to another one (spec 6).
  const project = formProjects().find((p) => p.path === d.projectPath);
  useEffect(() => {
    if (!project) { setGit(null); return; }
    let live = true;
    void api.placement(project.id).then((x) => { if (live) setGit(x.git !== false); }, () => { if (live) setGit(null); });
    return () => { live = false; };
  }, [project?.id]);
  const archived = s.status === 'archived';
  const writing = s.status === 'open' && s.state !== 'orphan' && !s.alsoOutside;
  const noAssistant = kind !== 'script' && !sent;
  // A script is tried with the order its proposal (or its routine, for a change) brings: the server
  // alone runs it. One that sends or publishes something is never tried.
  // Only what the form shows runs: the script proposal applied to it (the draft's own, or the one the
  // server kept as applied when a newer one came, also in a change), or, in a change with none
  // applied, the routine's saved order, which the form then shows (the same as «Lanzar ahora»). A
  // proposal not applied, or declined, is never tried.
  const script = kind === 'script';
  const current = !!proposal && d.appliedFrom === proposal.id;
  // The proposal the form applied, as «Guardar» and «Probar» both name it: the draft's own, or the one
  // the server kept as applied when a newer one came.
  const heldId = d.appliedFrom && (current || view?.draft?.page?.appliedFrom === d.appliedFrom) ? d.appliedFrom : undefined;
  const appliedId = script && heldId && (!current || proposal!.draft.kind === 'script') ? heldId : undefined;
  const applied = !!appliedId;
  const changing = !!view?.draft?.routineId;
  // An order that sends or publishes something, whichever proposal it came from: the draft's own, or
  // the one kept as applied (the server says so without its order).
  const sends = applied && (current ? proposal!.draft.sends === true : view?.draft?.page?.appliedSends === true);
  const notApplied = script && !applied && !changing && !!proposal && proposal.draft.kind === 'script';
  // Nothing to try: no order, or one that came neither from an applied proposal nor from the routine.
  const noCommand = script && (!d.command?.length || (!applied && !changing));
  const tryOff = tryBlock({ sends, notApplied, noCommand, missing: tryMissing, assistant: !noAssistant, liveTrial, locked, archived });
  const choice = (): PageRoutineChoice => ({
    notify: d.notify, missed: d.missed, where: d.where, permissionMode: mode,
    ...(sent ? { assistant: sent } : {}), ...(d.model ? { model: d.model } : {}),
    ...(effortOk ? { effort: effortOk as PageRoutineChoice['effort'] } : {}),
  });
  const setD = (next: typeof d) => setAutomationDraft(s.id, next);
  const apply = (p: NonNullable<typeof proposal>) => {
    const base = automationDrafts.value[s.id] ?? d;
    if (base.appliedFrom === p.id) return;
    applying.current = p.id;
    setServerErrors({});
    setGeneralErrors([]);
    setFormError(null);
    // The routine it replaces is the proposal's own (E1), set by applyProposal: never inherited. The
    // form, appliedFrom and handled go to the server in the same save.
    setD(appliedRoutineDraft(base, p, offeredRecipes()));
  };
  // A proposal fills the form once. It asks first (naming both) only when the person changed fields by
  // hand since the last proposal and this one is another routine; a refinement of the same routine
  // (its name, or a change being made) fills it unasked. A «no» is remembered: that proposal is never
  // applied nor asked again, and «Crear» saves what the form shows (spec 6, U8; decision 5).
  const routineFit = (p: NonNullable<typeof proposal>) => ({ content: ownRoutineContent(d), sameName: sameName(d.name, p.draft.name) });
  const askRoutine = (p: NonNullable<typeof proposal>) => askAboutProposal({ id: p.id, mine: d.name, theirs: p.draft.name, onYes: () => apply(p), onNo: () => decline(p.id) });
  useEffect(() => {
    // The last proposal the tab dealt with (kept with the form, E2) is never applied by itself again:
    // after a reload, a hand edit made since stays. Decided again when the tab took the server's form
    // in place of its own (another tab saved it).
    if (!proposal || applying.current === proposal.id || isAsking(proposal.id)) return;
    // The same rule inside a change: hand edits are never overwritten unasked; a form with nothing
    // of the person's never holds a proposal back (draft-rules.ts, the same for the three kinds).
    const step = routineProposalStep(d, proposal);
    if (step === 'skip') return;
    if (step === 'apply') { apply(proposal); return; }
    askRoutine(proposal);
  }, [proposal?.id, editing, automationRedecide.value[s.id]]);
  /** The person's «Cancelar» to a proposal: dealt with and declined, on the form as it is now. */
  function decline(id: string) {
    const cur = automationDrafts.value[s.id] ?? d;
    // Applied meanwhile (here, or in another tab whose decision this tab took): that stands.
    if (cur.appliedFrom === id) return;
    setD({ ...cur, ...declinedMarks(cur, id) });
    markAutomationSeen(s.id);
  }
  useEffect(() => {
    if (locked && !wasLocked.current && panel.current?.contains(document.activeElement)) lockRef.current?.focus();
    wasLocked.current = locked;
  }, [locked]);
  useEffect(() => { if (focusToken) focusFirstInvalid(panel.current); }, [focusToken]);
  // The routine of this change was saved from elsewhere since: with nothing changed here, it is taken
  // again; with edits, the head says so and «Recargar» takes it when the person wants. Never in silence.
  const moved = view?.draft?.routineChanged;
  const routineId = view?.draft?.routineId;
  const reload = async () => {
    if (!routineId || busy) return;
    setBusy('draft'); setFormError(null);
    try {
      await api.changeRoutine(routineId, { reload: true });
      takeServerDraft(await api.automation(s.id));
    } catch (e) { say(e); } finally { setBusy(null); }
  };
  useEffect(() => { if (moved && !moved.edited && !(d.touched ?? []).length) void reload(); }, [moved?.edited, routineId]);
  // «Esperando la propuesta…» lasts until the turn it waits for has run and ended (U2): seen working
  // and then not, or a turn that ended after the click even if it was never seen working (a quick
  // one, or one that proposed nothing). Never a wait without a way out.
  const sawBusy = useRef(false);
  useEffect(() => {
    if (!automationProposing.value[s.id]) { sawBusy.current = false; return; }
    if (isBusy(s)) { sawBusy.current = true; return; }
    const ended = (s.lastTurnAt ?? 0) > (automationProposingSince[s.id] ?? Infinity);
    if (sawBusy.current || ended) { sawBusy.current = false; markProposing(s.id, false); }
  }, [s.id, s.state, s.lastTurnAt, automationProposing.value[s.id]]);
  // The permissions a draft starts with are fixed once the models are known (U8; automation.ts keeps
  // doing it when they arrive later): a default that followed the catalog would change by itself.
  useEffect(() => {
    // The form as it is now, never this render's copy: a proposal applied in the same pass stays.
    const cur = automationDrafts.peek()[s.id] ?? d;
    // A recipe's or skill's draft has no routine form: keeping one on it would turn it into a routine's.
    if (!view?.draft || pieceKindOf(view) || !catalog.peek().models.length || cur.permissionMode) return;
    setD({ ...cur, permissionMode: defaultRoutineMode(cur.model) });
  }, [view?.draft?.id, !!d.permissionMode]);
  useEffect(() => { if (automationCreated.value === s.id) document.getElementById('automate-created-section')?.scrollIntoView({ block: 'nearest' }); }, [automationCreated.value, s.id]);
  useEffect(() => { if (view) markAutomationSeen(s.id); }, [view?.draft, view?.draft?.proposal?.id, view?.draft?.trials.length, s.id]);
  const errorsOf = (a: 'create' | 'try' | null): Partial<Record<RoutineFormField, string>> => {
    if (!a) return {};
    const out: Partial<Record<RoutineFormField, string>> = {};
    for (const f of needed) out[f] = fieldError(f, tr);
    return out;
  };
  const applyServerFields = (e: unknown): boolean => {
    const got = routineServerErrors(e, tr);
    if (!Object.keys(got.fields).length && !got.general.length) return false;
    setServerErrors((x) => ({ ...x, ...got.fields }));
    setGeneralErrors(got.general);
    setFocusToken((n) => n + 1);
    setFormError(null);
    return true;
  };
  const say = (e: unknown) => {
    if (applyServerFields(e)) return;
    setFormError(automateWords(e));
  };
  // A form the server would not keep (E2): said by its fields, as a refused «Crear» would.
  const refusedKeep = automationKeepRefused.value[s.id];
  useEffect(() => {
    if (!refusedKeep) return;
    say(refusedKeep);
    const { [s.id]: _shown, ...rest } = automationKeepRefused.value;
    automationKeepRefused.value = rest;
  }, [refusedKeep]);
  const propose = async () => {
    if (busy || locked) return;
    setBusy('propose'); setFormError(null);
    try {
      const went = await sendProposeRequest(s);
      showToast(tr(went === 'queued' ? 'routines.convertQueued' : 'routines.convertSent', { name: s.name }));
    } catch (e) { say(e); } finally { setBusy(null); }
  };
  const newDraft = async (k: AutomationKind) => {
    if (busy) return;
    if (s.status !== 'open') { setFormError(tr('builder.automate.closed')); return; }
    setBusy('draft'); setFormError(null);
    try {
      await newAutomationDraft(s, k);
    } catch (e) { say(e); } finally { setBusy(null); }
  };
  const create = async () => {
    setAttempt('create');
    if (!readyToCreate || missing.length || noFiles || noAssistant || busy || archived) { setFocusToken((n) => n + 1); return; }
    setBusy('create'); setFormError(null); setServerErrors({}); setGeneralErrors([]);
    try {
      // The form (and the proposal it applied) kept first: the server saves only what it knows applied.
      await keepFormNow(s.id);
      const r = await api.automationSave(s.id, { draft: { ...saveFormOf(d), ...(d.replaces && !view?.draft?.routineId ? { replaces: d.replaces } : {}) }, choice: choice(), ...(heldId ? { proposalId: heldId } : {}) });
      // The person stays here; «Ver la rutina» is there if they want it.
      announceSaved({ kind: 'routine', name: r.name, change: editing, view: () => go('routines', `r-${r.id}`), undo: () => api.removeRoutine(r.id) });
      setD(draftOfAutomation(null, s.projectPath));
      automationCreated.value = s.id;
      await loadAutomation(s.id);
    } catch (e) { say(e); } finally { setBusy(null); }
  };
  const tryOnce = async () => {
    setAttempt('try');
    if (tryOff || busy) { setFocusToken((n) => n + 1); return; }
    setBusy('try'); setFormError(null); setServerErrors({}); setGeneralErrors([]);
    try {
      // A script's order is never sent from the page: the server takes it from the proposal.
      // The proposal applied in the form names it, as «Guardar» does; without one, a change's saved order.
      const { command: _command, ...form } = formOf(d);
      // The form (and the proposal it applied) kept first: the server tries only what it knows applied.
      await keepFormNow(s.id);
      const started = await launchWithTrust((folderTrust) => api.automationTry(s.id, { form, choice: choice(), ...(appliedId ? { proposalId: appliedId } : {}), ...(folderTrust ? { folderTrust } : {}) }));
      // Started from here: its card comes into view when it is drawn.
      if (started) markTrialStarted(started.trialId);
      await loadAutomation(s.id);
    } catch (e) { say(e); } finally { setBusy(null); }
  };
  const discard = async () => {
    const keep = d;
    setBusy('draft'); setFormError(null);
    try {
      await api.automationDiscard(s.id);
      setD(draftOfAutomation(null, s.projectPath));
      // «Deshacer» only where it works (E11): an open session (a new draft needs one) and not a
      // script, whose order went with its proposal and would not come back.
      if (editing || s.status !== 'open' || keep.kind === 'script') showToast(tr('builder.automate.discarded'));
      else showToast(tr('builder.automate.discarded'), async () => {
        await api.automationDraft(s.id);
        setD(keep);
        await loadAutomation(s.id);
      });
      await loadAutomation(s.id);
    } catch (e) { say(e); } finally { setBusy(null); }
  };
  const onChange = (patch: RoutineFormChange) => {
    setServerErrors((prev) => { const next = { ...prev }; for (const k of Object.keys(patch)) delete next[k as RoutineFormField]; return next; });
    setGeneralErrors([]);
    setFormError(null);
    // Only what really changes is the person's: the option already chosen, clicked again, is not.
    const edited = editedFields(d, patch as Partial<typeof d>);
    if (!edited.length) return;
    setD({ ...d, ...patch, changed: (d.changed ?? []).filter((f) => !edited.includes(f)), touched: touchedAfter(d.touched, edited) });
  };
  const canCreate = (kind === 'script' || !!sent) && !archived;
  const creations = (view?.creations ?? []).filter((c) => isOn(kindModule(c.kind)));
  // A recipe's or skill's proposal in this routine draft: the person says whether the draft becomes
  // that piece (one draft per session); with nothing written here, it does unasked.
  const pieceProposal = !pieceKindOf(view) ? view?.draft?.pieceProposal ?? null : null;
  const pieceFit = { content: ownRoutineContent(d), otherKind: { fixed: editing } };
  const toPiece = (p: NonNullable<typeof pieceProposal>) => {
    const over = (view?.draft?.pieceOffers ?? []).some((o) => o.name === p.draft.name && o.kind === p.kind);
    // What the person declined goes with the draft into its new kind.
    const cur = automationDrafts.value[s.id] ?? d;
    setPieceDraft(s.id, appliedPieceDraft(p, { declined: cur.declined, ...(over ? { replaces: p.draft.name } : {}) }));
    markAutomationSeen(s.id);
  };
  const askPiece = (p: NonNullable<typeof pieceProposal>) => askAboutProposal({ id: p.id, mine: d.name, theirs: p.draft.name, onYes: () => toPiece(p), onNo: () => decline(p.id) });
  useEffect(() => {
    const p = pieceProposal;
    if (!p || isAsking(p.id)) return;
    const step = proposalStep(d, p.id, pieceFit);
    if (step === 'skip') return;
    if (step === 'apply') { toPiece(p); return; }
    askPiece(p);
  }, [pieceProposal?.id, automationRedecide.value[s.id]]);
  // A proposal the tab will not apply by itself and is not asking about (declined, dealt with, or its
  // question closed unanswered): offered with «Aplicarla», of either kind (draft-rules.ts).
  void proposalQuestions.value;
  const now = (id: string) => ({ asking: isAsking(id), unanswered: leftUnanswered(id) });
  const offerRoutine = proposal ? offerFor(d, proposal.id, routineFit(proposal), now(proposal.id)) : null;
  const offerPiece = pieceProposal ? offerFor(d, pieceProposal.id, pieceFit, now(pieceProposal.id)) : null;
  const offeredProposal = proposal && offerRoutine ? { name: proposal.draft.name, run: () => (offerRoutine === 'apply' ? apply(proposal) : askRoutine(proposal)) }
    : pieceProposal && offerPiece ? { name: pieceProposal.draft.name, run: () => (offerPiece === 'apply' ? toPiece(pieceProposal) : askPiece(pieceProposal)) }
    : null;
  if (!kindsOn().length) return <p class="meta">{tr('builder.automate.off')}</p>;
  if (loading) return <p class="meta">{tr('session.startingLine')}</p>;
  const proposeOff = busy !== null || locked || archived || s.status !== 'open' || !can(s, 'routines') || assistantOff(s);
  const waiting = !!automationAsked.value[s.id] && (isBusy(s) || !!automationProposing.value[s.id]);
  const created = (
    <section class="panel-block automate-created" aria-labelledby="automate-created" id="automate-created-section">
      <div class="ctx-title"><DesignIcon name="automate" size={13} class="group-mark" /><h2 class="h2" id="automate-created">{tr('builder.automate.createdTitle')}</h2>{creations.length > 0 && <span class="pill-count">{creations.length}</span>}</div>
      {creations.length === 0
        ? <p class="meta">{tr('builder.automate.nothing')}</p>
        : <ul class="automate-created-list">
          {creations.map((c) => (
            <li key={c.id}>
              {c.missing
                ? <span class="ctx-deliv automate-gone"><DesignIcon name={KIND_ICON[c.kind]} size={12} class="group-mark" /><span class="grow">{tr('builder.automate.gone', { name: c.name || c.id })}</span><Button variant="link" class="automate-gone-link" onClick={() => void api.automationForget(s.id, c.id, c.kind === 'routine' ? 'routine' : 'piece').then(() => loadAutomation(s.id)).catch(say)}>{tr('builder.automate.remove')}</Button></span>
                : <button type="button" class="ctx-deliv" title={c.name} onClick={() => openCreation(c)}><DesignIcon name={KIND_ICON[c.kind]} size={12} class="group-mark" /><span class="sr-only">{tr(KIND_WORD[c.kind])} </span><span class="grow">{c.name}</span></button>}
            </li>
          ))}
        </ul>}
    </section>
  );
  // A recipe's or skill's draft: its own panel (the Library editor's form), with what this session made.
  if (view?.draft && pieceKindOf(view)) return <PiecePanel s={s} view={view} after={creations.length > 0 ? created : null} />;
  return (
    <div class="automate" ref={panel}>
      {view?.draft ? (
        <>
          <div class="automate-body">
            {/* The draft's head: a level above the form's small section titles. */}
            <div class="automate-head">
              <h2 class="automate-title">{tr(editing ? 'builder.automate.changeRoutine' : 'builder.automate.draftRoutine')}</h2>
              <span class="meta">{tr('builder.automate.unsaved')}</span>
              <ChangeCard compact draft={d} onDraft={setD} title={tr('builder.automate.changed')} />
            </div>
            {moved && (moved.edited || !!(d.touched ?? []).length) && (
              <p class="meta automate-note" role="status">{tr('builder.automate.routineMoved')} <Button variant="link" disabled={busy !== null} onClick={() => void reload()}>{tr('builder.automate.reload')}</Button></p>
            )}
            {offeredProposal && (
              <OfferProposal name={offeredProposal.name} disabled={locked || busy !== null} onApply={offeredProposal.run} />
            )}
            {archived && <p class="meta automate-note" role="status">{tr('builder.automate.archived')}</p>}
            {!archived && s.status !== 'open' && <p class="meta automate-note">{tr('builder.automate.closed')}</p>}
            {!archived && s.status === 'open' && !writing && <p class="meta automate-note">{tr('builder.automate.outside')}</p>}
            {locked && <p id="automate-locked" ref={lockRef} class="meta automate-note automate-waiting" role="status" tabIndex={-1}><span class="dot dot-running pulse" aria-hidden="true" />{tr('builder.routine.locked')}</p>}
            {/* A trial first: «Probar» is at the foot, and its card is what the person looks for next. */}
            {[...(view?.draft?.trials ?? [])].reverse().map((trial) => (
              <TrialCard compact key={trial.id} trial={trial} onChanged={() => void loadAutomation(s.id)}
                onCancel={() => api.automationCancelTrial(s.id, trial.id)} onLog={() => api.automationTrialLog(s.id, trial.id)} />
            ))}
            <form id="automate-form" noValidate aria-label={tr('builder.automate.title')} onSubmit={(e) => { e.preventDefault(); void create(); }}>
              <RoutineForm compact draft={d} onChange={onChange} git={git} tried={attempt !== null} changes={changes} projects={editing ? formProjects() : undefined}
                errors={attempt !== null || Object.keys(serverErrors).length ? { ...errorsOf(attempt), ...serverErrors } : undefined}
                label={tr('builder.automate.title')} locked={locked} lockedNote={locked ? 'automate-locked' : undefined} changed={(d.changed ?? []) as RoutineFormField[]} />
              {formError && <p class="error field-note" role="alert">{formError}</p>}
              {generalErrors.length > 0 && <p class="error field-note" role="status">{generalErrors.join(' · ')}</p>}
              {attempt !== null && (missing.length > 0 || noFiles) && recipe && <p class="error field-note" role="alert">{tr('recipes.missing', { list: [...recipe.fields.filter((f) => missing.includes(f.id)).map((f) => f.title), ...(noFiles ? [tr('recipes.attachments')] : [])].join(', ') })}</p>}
              {noAssistant && <p class={attempt === 'create' ? 'error field-note' : 'meta'} role={attempt === 'create' ? 'alert' : undefined}>{tr('builder.automate.noAssistant')}</p>}
            </form>
            {creations.length > 0 && created}
          </div>
          {/* Always in sight at the foot of the tab. «Crear» and «Descartar» stay alive while the
              assistant answers; only the form waits. */}
          <div class="automate-actions">
            <div class="automate-buttons">
              <Button type="submit" form="automate-form" variant="primary" size="sm" disabled={busy === 'create' || !canCreate}>{tr(editing ? 'builder.automate.save' : 'builder.automate.create')}</Button>
              <span class="spacer" />
              <TryButton block={tryOff} busy={busy !== null} onTry={() => void tryOnce()} />
              <Button variant="ghost" size="sm" disabled={busy === 'draft'} onClick={() => void discard()}>{tr('builder.automate.discard')}</Button>
            </div>
            <TryNote block={tryOff} />
            <span class="meta tiny">{tr(d.kind === 'script' ? 'routines.facts.lineScript' : 'routines.facts.lineAi')}</span>
          </div>
        </>
      ) : (
        <>
          {archived && <p class="meta automate-note">{tr('builder.automate.archived')}</p>}
          {!archived && s.status !== 'open' && <p class="meta automate-note">{tr('builder.automate.closed')}</p>}
          {!archived && s.status === 'open' && (s.alsoOutside || s.state === 'orphan') && <p class="meta automate-note">{tr('builder.automate.outside')}</p>}
          <section class="panel-block automate-start" aria-labelledby="automate-start">
            <div class="ctx-title"><DesignIcon name="sparkles" size={13} class="group-mark" /><h2 class="h2" id="automate-start">{tr('builder.automate.start')}</h2></div>
            {/* While the proposal is on its way, the wait takes the options' place. */}
            <p class="meta automate-waiting" role="status">{waiting && <><span class="dot dot-running pulse" aria-hidden="true" />{tr('builder.automate.waiting')}</>}</p>
            {!waiting && (
              <div class="automate-options">
                <AutomateOption icon="sparkles" name={tr('builder.automate.propose')} line={tr('builder.automate.proposeLine')} cost={tr('builder.automate.cost')}
                  disabled={proposeOff} onClick={() => void propose()} />
                {kindsOn().map((k) => (
                  <AutomateOption key={k} icon={KIND_ICON[k]} name={tr(NEW_WORD[k])} line={tr(NEW_LINE[k])}
                    disabled={busy !== null || locked} onClick={() => void newDraft(k)} />
                ))}
                <p class="meta tiny automate-or-chat">{tr('builder.automate.orChat')}</p>
              </div>
            )}
            {(!can(s, 'routines') || assistantOff(s)) && <p class="meta">{tr('builder.automate.noPropose')}</p>}
            {formError && <p class="error field-note" role="alert">{formError}</p>}
          </section>
          {created}
        </>
      )}
    </div>
  );
}

