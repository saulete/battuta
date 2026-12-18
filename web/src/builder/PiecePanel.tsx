import { useEffect, useRef, useState } from 'preact/hooks';
import type { ComponentChildren } from 'preact';
import { t, appState } from '../store.ts';
import { api, ApiError } from '../api.ts';
import { showToast, showToastActions } from '../toast.ts';
import { isOn } from '../modules.ts';
import { launchWithTrust } from '../folder-trust.ts';
import { projects } from '../sessions.ts';
import { loadLibrary } from '../library.ts';
import { loadRecipes } from '../recipes.ts';
import { SkillForm, draftsOf, viewField, type SkillFormState } from '../components/SkillForm.tsx';
import { Button, Field, Input } from '../design/primitives.tsx';
import { RecipeAttachments, RecipeFields, missingFields, type Picked } from '../components/RecipeForm.tsx';
import { TrialCard } from './TrialCard.tsx';
import { focusFirstInvalid } from './form-note.tsx';
import { refusal, refusalDetail, moduleOf } from './refusal.ts';
import { appliedRoutineDraft, draftOfAutomation } from './routine-builder.ts';
import { offeredRecipes } from './form-model.ts';
import { openCreation } from './automate-kinds.ts';
import { conversionWarnings, fieldChanges, nameElsewhere, routinesFilling, routinesOfOtherLayers, routinesUsing } from './piece-convert.ts';
import { keepForUndo } from './piece-save.ts';
import { loadRoutines } from '../routines.ts';
import { askConfirm } from '../confirm.ts';
import {
  automationCreated, automationLocked, automationPieces, loadAutomation, markAutomationSeen, pieceFormView, pieceNameOf, pieceStateOf,
  setAutomationDraft, setPieceDraft, takeServerDraft, newAutomationDraft, automateWords, appliedPieceDraft, automationRedecide, keepFormNow, announceSaved, type PieceDraftState,
} from '../automation.ts';
import { checkFields } from '../../../src/shared/recipes.ts';
import { MAX_DESCRIPTION, validSkillName } from '../../../src/shared/skill-format.ts';
import { declinedMarks, editedFields, offerFor, ownPieceContent, proposalStep, sameName, touchedAfter, tryBlock } from './draft-rules.ts';
import { askAboutProposal, isAsking, leftUnanswered, proposalQuestions } from './proposal-question.ts';
import { OfferProposal } from './OfferProposal.tsx';
import { TryButton, TryNote } from './TryButton.tsx';
import { RunOptions, useRunOptions, type RunMenu } from '../components/RunOptions.tsx';
import { sessionModelRef } from '../models.ts';
import { markTrialStarted } from './trial-sight.ts';
import { ASSISTANT_NAMES } from '../../../src/shared/assistants.ts';
import type { AutomationView, SessionSummary } from '../../../src/shared/api.ts';
import type { Key } from '../../../src/shared/i18n/t.ts';

/** The tab's own words for what the server refuses a recipe's or skill's save or trial with. */
const PIECE_CODES: Record<string, Key> = {
  gone: 'builder.automate.pieceGone',
  'name-fixed': 'builder.automate.pieceNameFixed',
  'kind-fixed': 'builder.automate.pieceKindFixed',
  'unknown-piece': 'builder.automate.pieceUnknown',
  'task-required': 'builder.automate.taskRequired',
  'trial-busy': 'builder.automate.trialBusy',
  'draft-moved': 'builder.automate.draftMoved',
};

/**
 * A recipe's or skill's draft in a session's «Automatizar» tab (spec 6, phases 2 and 3): the Library
 * editor's own form (`SkillForm`), its proposals applied as a routine's are, «Probar» without saving
 * it (a hidden trial, its card here), «Crear» or «Guardar» through the Library's save, «Descartar».
 * The same for Claude Code and OpenCode. No new style: the routine panel's classes.
 */
export function PiecePanel({ s, view, after }: { s: SessionSummary; view: AutomationView; /** «Creado en esta sesión», under the form. */ after?: ComponentChildren }) {
  const tr = t.value;
  const draft = view.draft!;
  const kind = draft.kind === 'recipe' ? 'recipe' : 'skill';
  const fixed = draft.pieceName;
  const d: PieceDraftState = automationPieces.value[s.id] ?? { form: pieceStateOf(draft.pagePieceForm ?? draft.pieceForm, kind), nameTouched: !!fixed };
  const f = d.form;
  const name = pieceNameOf(d, fixed);
  const isRecipe = f.kind === 'recipe';
  const recipesOn = isOn('recipes');
  const drafts = isRecipe ? draftsOf(f.fields) : [];
  const fieldsShown = drafts.map(viewField);
  const locked = !!automationLocked.value[s.id];
  const proposal = draft.pieceProposal ?? null;
  const routineProposal = draft.proposal ?? null;
  const offers = draft.pieceOffers ?? [];
  const archived = s.status === 'archived';
  const ready = appState.value?.ready ?? [];
  // The trial starts with the session's own assistant, model and effort, and Manual permissions,
  // followed while the person has not touched the row; the same rule as Recetas' launch. One that is
  // not ready here is said, never swapped in silence.
  const run = useRunOptions({ assistant: s.assistant, model: sessionModelRef(s), effort: s.effort, mode: 'default' }, { trial: true });
  const [runMenu, setRunMenu] = useState<RunMenu | null>(null);
  const liveTrial = draft.trials.some((x) => x.status === 'running' || x.status === 'asked');
  const [busy, setBusy] = useState<'save' | 'try' | 'draft' | null>(null);
  const [tried, setTried] = useState<'save' | 'try' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [task, setTask] = useState('');
  const [values, setValues] = useState<Record<string, string>>({});
  const [files, setFiles] = useState<File[]>([]);
  const [picked, setPicked] = useState<Picked[]>([]);
  const [focusToken, setFocusToken] = useState(0);
  const panel = useRef<HTMLDivElement>(null);
  useEffect(() => { if (focusToken) focusFirstInvalid(panel.current); }, [focusToken]);

  // The same checks as the Library's editor, said before the server says them.
  const titles = drafts.map((x) => x.title.normalize('NFC').toLowerCase());
  const fieldProblem = isRecipe ? checkFields(drafts) : null;
  const problems: Key[] = [
    ...(!validSkillName(name) ? ['recipes.editor.err.badName' as Key] : []),
    ...(!f.description.trim() ? ['recipes.editor.err.noDescription' as Key] : []),
    ...(f.description.trim().length > MAX_DESCRIPTION ? ['recipes.editor.err.longDescription' as Key] : []),
    ...(!f.instructions.trim() ? ['recipes.editor.err.emptyInstructions' as Key] : []),
    ...(fieldProblem ? [refusal(fieldProblem)] : []),
    ...(new Set(titles).size !== titles.length ? ['recipes.editor.err.duplicateTitle' as Key] : []),
  ];
  const missing = isRecipe ? missingFields(fieldsShown, values) : [];
  const noFiles = isRecipe && f.needsFiles && !files.length && !picked.length;
  // Why «Probar» cannot go now (draft-rules.ts, the same for the three kinds): what «Crear» also asks
  // for, the trial's own data, then the rest.
  const tryOff = tryBlock({
    problems: problems.map((k) => tr(k, { detail: '' })),
    task: !isRecipe && !task.trim(),
    missing: [...fieldsShown.filter((x) => missing.includes(x.id)).map((x) => x.title), ...(noFiles ? [tr('recipes.attachments')] : [])],
    assistant: ready.length > 0, ...(run.ready ? {} : { unready: ASSISTANT_NAMES[run.assistant] }), liveTrial, locked, archived,
  });

  const setD = (next: PieceDraftState) => setPieceDraft(s.id, next);
  /** The draft as it is now, never this render's copy (an answer to a question comes later). */
  const current = (): PieceDraftState => automationPieces.peek()[s.id] ?? d;
  const set = (x: Partial<SkillFormState>) => {
    setError(null);
    // Only what really changes is the person's: a value set again is not.
    const edited = editedFields(f, x);
    if (!edited.length) return;
    setD({ ...d, form: { ...f, ...x }, touched: touchedAfter(d.touched, edited) });
  };
  const decline = (id: string) => {
    const cur = current();
    // Applied meanwhile (here, or in another tab whose decision this tab took): that stands.
    if (cur.appliedFrom === id) return;
    setD({ ...cur, ...declinedMarks(cur, id) });
    markAutomationSeen(s.id);
  };
  const say = (e: unknown) => {
    const code = e instanceof ApiError ? e.message : '';
    if (PIECE_CODES[code]) { setError(tr(PIECE_CODES[code]!)); return; }
    if (code.startsWith('missing-values') || code.startsWith('missing-files')) { setError(tr('recipes.missing', { list: refusalDetail(code.replace(/^missing-(values|files):?\s*/, '')) || tr('recipes.attachments') })); return; }
    const known = refusal(code, { fallback: 'builder.automate.failed', module: moduleOf(e) });
    setError(known === 'builder.automate.failed' ? automateWords(e) : tr(known, { detail: refusalDetail(code) }));
  };

  // A proposal fills the form once, as a routine's: unasked when nothing was changed by hand or it is
  // the same piece; else the person says, naming both. A «no» is kept with the draft.
  const apply = (p: NonNullable<typeof proposal>) => {
    // Over a piece of «Tuya» only when a proposal of this draft named it, as that kind (the server keeps which).
    const over = offers.some((o) => o.name === p.draft.name && o.kind === p.kind);
    setError(null);
    setD(appliedPieceDraft(p, { declined: current().declined, ...(over && !fixed ? { replaces: p.draft.name } : {}) }));
    markAutomationSeen(s.id);
  };
  const pieceFit = (p: NonNullable<typeof proposal>) => ({ content: ownPieceContent(f), sameName: sameName(name, p.draft.name) });
  const askPiece = (p: NonNullable<typeof proposal>) => askAboutProposal({ id: p.id, mine: name, theirs: p.draft.name, onYes: () => apply(p), onNo: () => decline(p.id) });
  useEffect(() => {
    if (!proposal || isAsking(proposal.id)) return;
    const step = proposalStep(d, proposal.id, pieceFit(proposal));
    if (step === 'skip') return;
    if (step === 'apply') { apply(proposal); return; }
    askPiece(proposal);
  }, [proposal?.id, automationRedecide.value[s.id]]);
  // A routine's proposal in this draft: the person says whether the draft becomes that routine (one
  // draft per session); with nothing written here, it does unasked.
  const routineFit = { content: ownPieceContent(f), otherKind: { fixed: !!fixed } };
  const toRoutine = (p: NonNullable<typeof routineProposal>) => {
    // What the person declined goes with the draft into its new kind.
    setAutomationDraft(s.id, appliedRoutineDraft({ ...draftOfAutomation(null, s.projectPath), declined: current().declined }, p, offeredRecipes()), { switchKind: true });
    markAutomationSeen(s.id);
  };
  const askRoutine = (p: NonNullable<typeof routineProposal>) => askAboutProposal({ id: p.id, mine: name, theirs: p.draft.name, onYes: () => toRoutine(p), onNo: () => decline(p.id) });
  useEffect(() => {
    const p = routineProposal;
    if (!p || isAsking(p.id)) return;
    const step = proposalStep(d, p.id, routineFit);
    if (step === 'skip') return;
    if (step === 'apply') { toRoutine(p); return; }
    askRoutine(p);
  }, [routineProposal?.id, automationRedecide.value[s.id]]);
  // A proposal the tab will not apply by itself and is not asking about: offered with «Aplicarla».
  void proposalQuestions.value;
  const now = (id: string) => ({ asking: isAsking(id), unanswered: leftUnanswered(id) });
  const offerPiece = proposal ? offerFor(d, proposal.id, pieceFit(proposal), now(proposal.id)) : null;
  const offerRoutine = routineProposal ? offerFor(d, routineProposal.id, routineFit, now(routineProposal.id)) : null;
  const offeredProposal = proposal && offerPiece ? { name: proposal.draft.name, run: () => (offerPiece === 'apply' ? apply(proposal) : askPiece(proposal)) }
    : routineProposal && offerRoutine ? { name: routineProposal.draft.name, run: () => (offerRoutine === 'apply' ? toRoutine(routineProposal) : askRoutine(routineProposal)) }
    : null;

  // The piece of this change was saved from elsewhere since: with nothing changed here it is taken
  // again; with edits, the head says so and «Recargar» takes it. Never in silence.
  const moved = draft.pieceChanged;
  const reload = async () => {
    if (!fixed || busy) return;
    setBusy('draft'); setError(null);
    try {
      await api.changePiece(fixed, { reload: true });
      takeServerDraft(await api.automation(s.id));
    } catch (e) { say(e); } finally { setBusy(null); }
  };
  useEffect(() => { if (moved && !moved.edited && !(d.touched ?? []).length) void reload(); }, [moved?.edited, fixed]);

  // The change of a piece of «Tuya» whose kind the person switched in the form: a conversion, said
  // before it goes when it loses something (the editor's warnings, piece-convert.ts) and undoable.
  // What the piece was when the change loaded it, as the server keeps it: never the page's own lists,
  // which may be missing or old.
  const stored = fixed ? (view?.draft?.pieceKind ?? null) : null;
  const converting = !!fixed && !!stored && stored !== f.kind;
  const save = async () => {
    setTried('save');
    if (problems.length || busy || archived) { setFocusToken((n) => n + 1); return; }
    if (converting && fixed) {
      // A conversion always asks first. Its counts read the Library and the routines as they are now.
      await Promise.all([loadLibrary().catch(() => {}), loadRoutines().catch(() => {})]);
      const usedBy = f.kind === 'skill' ? routinesUsing(fixed) : 0;
      const takesOver = f.kind === 'recipe' ? routinesOfOtherLayers(fixed) : 0;
      const warnings = conversionWarnings(tr, { toSkill: f.kind === 'skill', usedBy, takesOver, elsewhere: nameElsewhere(fixed, f.kind) });
      askConfirm({
        title: tr('recipes.editor.warnTitle'),
        body: [tr(f.kind === 'skill' ? 'recipes.editor.convertToSkill' : 'recipes.editor.convertToRecipe', { name: fixed }), ...warnings].join(' '),
        action: tr('recipes.editor.save'), danger: usedBy > 0, onYes: () => void doSave(),
      });
      return;
    }
    // A change of a recipe that takes a field away or changes its type, by hand or as the assistant
    // proposed it: said first, naming the routines that launch it with a value for that field. Measured
    // against the recipe as it is saved now, never the page's own lists.
    if (fixed && stored === 'recipe' && isRecipe) {
      const now = await api.library.edit(fixed).catch(() => null);
      if (now?.recipe) {
        await loadRoutines().catch(() => {});
        const { removed, retyped } = fieldChanges(now.recipe.fields, drafts);
        const routines = routinesFilling(fixed, [...removed, ...retyped].map((x) => x.id));
        if (routines.length) {
          askConfirm({
            title: tr('recipes.editor.warnTitle'),
            body: conversionWarnings(tr, { removed: removed.map((x) => x.title), retyped: retyped.map((x) => x.title), routines }).join(' '),
            action: tr('recipes.editor.save'), danger: true, onYes: () => void doSave(),
          });
          return;
        }
      }
    }
    await doSave();
  };
  const doSave = async () => {
    setBusy('save'); setError(null);
    try {
      // «Deshacer» of a conversion: the piece as it is now, saved back if the person asks, only over
      // exactly what the conversion wrote.
      const undo = converting && fixed ? await keepForUndo(fixed).catch(() => undefined) : undefined;
      // The form (and the proposal it applied) kept first: the server saves only what it knows applied.
      await keepFormNow(s.id);
      const r = await api.automationSavePiece(s.id, {
        form: pieceFormView(d, fixed),
        // The proposal the form applied, as a routine's: the draft's own, or the one the server kept as
        // applied when a newer one came.
        ...(d.appliedFrom && ((proposal && d.appliedFrom === proposal.id) || view?.draft?.page?.appliedFrom === d.appliedFrom) ? { proposalId: d.appliedFrom } : {}),
        ...(d.replaces && !fixed ? { replaces: d.replaces } : {}),
        // The person confirmed turning it into the other kind: the server converts only then.
        ...(converting ? { convert: true as const } : {}),
      });
      // «Deshacer» goes back only over the fingerprint this save left: a save since is never undone.
      const after = r.etag;
      // The person stays here; «Ver la receta/skill» is there if they want it.
      announceSaved({
        kind: r.kind, name: r.name, change: !!(fixed || d.replaces), view: () => openCreation(r),
        ...(undo && after ? {
          undo: async () => {
            try { await undo(after); } catch (e) {
              // Saved again since (another tab, the editor): never written over.
              showToast(tr(e instanceof ApiError && e.message === 'changed' ? 'recipes.editor.undoChanged' : 'builder.automate.failed'));
              return;
            }
            void loadLibrary().catch(() => {});
            if (recipesOn) void loadRecipes().catch(() => {});
          },
          undoChange: true,
        } : {}),
      });
      const { [s.id]: _done, ...rest } = automationPieces.value;
      automationPieces.value = rest;
      automationCreated.value = s.id;
      void loadLibrary().catch(() => {});
      if (recipesOn) void loadRecipes().catch(() => {});
      await loadAutomation(s.id);
    } catch (e) { say(e); } finally { setBusy(null); }
  };
  const tryOnce = async () => {
    setTried('try');
    if (tryOff || busy) { setFocusToken((n) => n + 1); return; }
    setBusy('try'); setError(null);
    try {
      // The files picked for this trial are uploaded first, as «Lanzar» does; then only their paths go.
      const uploaded: string[] = [];
      for (const file of files) uploaded.push((await api.attachNew(file)).path);
      const attachments = uploaded.length || picked.length ? { attachments: { ...(uploaded.length ? { uploaded } : {}), ...(picked.length ? { project: picked.map((p) => p.path) } : {}) } } : {};
      // The form kept first, as before «Guardar».
      await keepFormNow(s.id);
      const started = await launchWithTrust((folderTrust) => api.automationTryPiece(s.id, {
        form: pieceFormView(d, fixed),
        ...(isRecipe ? { values, ...attachments } : { task: task.trim() }),
        // Always what the person sees chosen: the assistant, its model and effort, the permissions.
        choice: { assistant: run.assistant, model: run.model, effort: run.effort, permissionMode: run.mode as 'default' | 'acceptEdits' | 'auto' | 'bypassPermissions' },
        ...(folderTrust ? { folderTrust } : {}),
      }));
      // Started from here: its card comes into view when it is drawn.
      if (started) markTrialStarted(started.trialId);
      await loadAutomation(s.id);
    } catch (e) { say(e); } finally { setBusy(null); }
  };
  const discard = async () => {
    const keep = d;
    const was = kind;
    setBusy('draft'); setError(null);
    try {
      await api.automationDiscard(s.id);
      const { [s.id]: _gone, ...rest } = automationPieces.value;
      automationPieces.value = rest;
      // «Deshacer» only where it works: an open session, and not a change (it would be another one).
      if (fixed || s.status !== 'open') showToast(tr('builder.automate.discarded'));
      else showToast(tr('builder.automate.discarded'), async () => {
        if (await newAutomationDraft(s, was)) setPieceDraft(s.id, keep);
      });
      await loadAutomation(s.id);
    } catch (e) { say(e); } finally { setBusy(null); }
  };

  const project = projects.value.find((p) => p.path === s.projectPath);
  const head = tr(fixed ? (kind === 'recipe' ? 'builder.automate.changeRecipe' : 'builder.automate.changeSkill') : (kind === 'recipe' ? 'builder.automate.draftRecipe' : 'builder.automate.draftSkill'));
  return (
    <div class="automate" ref={panel}>
      <div class="automate-body">
        <div class="automate-head">
          <h2 class="automate-title">{head}</h2>
          <span class="meta">{tr('builder.automate.unsaved')}</span>
        </div>
        {moved && (moved.edited || !!(d.touched ?? []).length) && (
          <p class="meta automate-note" role="status">{tr('builder.automate.pieceMoved')} <Button variant="link" disabled={busy !== null} onClick={() => void reload()}>{tr('builder.automate.reload')}</Button></p>
        )}
        {offeredProposal && (
          <OfferProposal name={offeredProposal.name} disabled={locked || busy !== null} onApply={offeredProposal.run} />
        )}
        {archived && <p class="meta automate-note" role="status">{tr('builder.automate.archived')}</p>}
        {!archived && s.status !== 'open' && <p class="meta automate-note">{tr('builder.automate.closed')}</p>}
        {locked && <p id="automate-locked" class="meta automate-note automate-waiting" role="status"><span class="dot dot-running pulse" aria-hidden="true" />{tr('builder.piece.locked')}</p>}
        {/* A trial first: «Probar» is at the foot, and its card is what the person looks for next. */}
        {[...draft.trials].reverse().map((trial) => (
          <TrialCard compact key={trial.id} trial={trial} onChanged={() => void loadAutomation(s.id)} onCancel={() => api.automationCancelTrial(s.id, trial.id)} />
        ))}
        <form id="automate-form" noValidate aria-label={head} onSubmit={(e) => { e.preventDefault(); void save(); }}>
          <fieldset class="rn-fields rn-compact" disabled={locked} aria-label={head} aria-describedby={locked ? 'automate-locked' : undefined}>
            <SkillForm form={f} onChange={set} name={name} nameFixed={!!fixed} drafts={drafts} recipesOn={recipesOn} tried={tried !== null} serverErrors={{}}
              onKind={(k) => { if (!d.nameTouched && !fixed && name) setD({ ...d, nameTouched: true, form: { ...f, kind: k, name } }); else set({ kind: k }); }}
              onName={(n) => setD({ ...d, nameTouched: true, form: { ...f, name: n }, touched: touchedAfter(d.touched, editedFields(f, { name: n })) })} />
          </fieldset>
          {tried !== null && problems.length > 0 && <div class="error field-note" role="alert"><ul>{problems.map((k) => <li key={k}>{tr(k, { detail: '' })}</li>)}</ul></div>}
          <section class="panel rn-step" aria-labelledby="automate-try-title">
            <h3 class="h3" id="automate-try-title">{tr('builder.piece.tryTitle')}</h3>
            {isRecipe ? (
              <>
                <span class="meta">{tr('builder.piece.tryRecipeLine')}</span>
                <RecipeFields fields={fieldsShown} values={values} onChange={setValues} missing={tried === 'try' ? missing : []} idPrefix={`automate-try-${s.id}`} />
                {f.needsFiles && (
                  <RecipeAttachments projectId={project?.id ?? null} projectName={project?.name ?? ''} files={files} onFiles={setFiles} picked={picked} onPicked={setPicked}
                    upload required bad={tried === 'try' && noFiles} />
                )}
              </>
            ) : (
              <Field
                label={tr('builder.piece.task')}
                hint={tr('builder.piece.taskHint')}
                error={tried === 'try' && !task.trim() ? tr('builder.automate.taskRequired') : undefined}
              >
                <Input data-field="task" value={task} placeholder={tr('builder.piece.taskPlaceholder')} maxLength={2000}
                  onInput={(e) => setTask((e.target as HTMLInputElement).value)} />
              </Field>
            )}
            <Field group label={tr('builder.piece.run')}>
              <RunOptions trial run={run} labelId={`automate-run-${s.id}-assistant`} menu={runMenu} onMenu={setRunMenu} />
            </Field>
          </section>
          {error && <p class="error field-note" role="alert">{error}</p>}
          {!ready.length && <p class="meta">{tr('builder.automate.noAssistant')}</p>}
        </form>
        {after}
      </div>
      <div class="automate-actions">
        <div class="automate-buttons">
          <Button type="submit" form="automate-form" variant="primary" size="sm" disabled={busy === 'save' || archived}>{tr(fixed || d.replaces ? 'builder.automate.save' : isRecipe ? 'builder.automate.createRecipe' : 'builder.automate.createSkill')}</Button>
          <span class="spacer" />
          <TryButton block={tryOff} busy={busy !== null} onTry={() => void tryOnce()} />
          <Button variant="ghost" size="sm" disabled={busy === 'draft'} onClick={() => void discard()}>{tr('builder.automate.discard')}</Button>
        </div>
        <TryNote block={tryOff} />
      </div>
    </div>
  );
}
