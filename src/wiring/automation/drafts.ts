import { randomUUID } from 'node:crypto';
import { HttpError } from '../../server/http.ts';
import { ModuleDisabled } from '../../server/routes/modules.ts';
import { PieceForm, formKind, pieceKey, type AutomationKind, type AutomationMessageForm, type Builders } from '../../core/builders.ts';
import { composeBuilderMessage, diffForm, diffPieceForm } from '../../core/builder-prompts.ts';
import { RecipeError } from '../../core/recipes.ts';
import { SessionError, type SessionManager } from '../../core/sessions.ts';
import { hasAutomation } from '../../shared/automation-place.ts';
import { validSkillName } from '../../shared/skill-format.ts';
import { makeT, type Lang } from '../../shared/i18n/t.ts';
import type { AssistantId } from '../../shared/assistants.ts';
import type { AutomationElement, AutomationView } from '../../shared/api.ts';
import type { AutomationFormInput, BuilderSaveInput, BuilderTryInput, PieceTryInput } from '../../server/routes/automations.ts';
import type { EventHub } from '../../server/events.ts';
import type { Routines } from '../../core/routines.ts';
import type { TrialPieces } from '../../core/trial-pieces.ts';
import type { StartSettings } from '../settings.ts';
import type { createLibrary } from '../library.ts';
import type { createTrust } from '../trust.ts';
import type { createDeliverables } from '../deliverables.ts';
import type { createAutomation } from './index.ts';
import type { AutomationViewDeps, createAutomationView } from './view.ts';
import type { TrialsDeps, createTrials } from './trials.ts';

export type DraftsDeps =
  Pick<StartSettings, 'assertBypassAllowed'>
  & Pick<Awaited<ReturnType<typeof createLibrary>>, 'library' | 'recipes'>
  & Pick<Awaited<ReturnType<typeof createTrust>>, 'trustGate'>
  & Pick<ReturnType<typeof createDeliverables>, 'asSessionError'>
  & Pick<ReturnType<typeof createAutomation>, 'letTrialGo' | 'builderEvictOrThrow' | 'releaseTrialPiece'>
  & Pick<ReturnType<typeof createAutomationView>, 'inBuilderQueue' | 'publishAutomation' | 'kindOn' | 'moduleOfKind' | 'switchKind' | 'appliedRoutineProposal' | 'routineSnapshot' | 'runBuilderSave' | 'automationView' | 'draftHolds' | 'draftName' | 'draftNames'>
  & Pick<AutomationViewDeps, 'checkRoutinePlace' | 'pageAssistant'>
  & Pick<TrialsDeps, 'routinesFit'>
  /** The tab's trials, built after this: read at each call. */
  & Pick<ReturnType<typeof createTrials>, 'runBuilderTry' | 'markTrialView' | 'followTrial'>
  & {
    builders: Builders;
    routines: Routines;
    sessions: SessionManager;
    hub: EventHub;
    trialPieces: TrialPieces;
    getLang: () => Lang;
    /** The element's page says who is editing it: set after this is built, so read at each call. */
    publishEditingViews: () => void;
  };

/**
 * A session's draft in the «Automatizar» tab (spec 6): its messages with the form, «Crear la rutina»
 * / «Guardar», «Probar» (a routine's, a recipe's or a skill's), the form kept as the person edits it,
 * «Rutina nueva» and its kind, «Descartar», and a waiting session closed with nothing in it.
 */
export function createDrafts(d: DraftsDeps) {
  const {
    builders, routines, sessions, hub, trialPieces, getLang, library, recipes, assertBypassAllowed, trustGate, asSessionError,
    letTrialGo, builderEvictOrThrow, releaseTrialPiece, inBuilderQueue, publishAutomation, kindOn, moduleOfKind, switchKind,
    appliedRoutineProposal, routineSnapshot, runBuilderSave, automationView, draftHolds, draftName, draftNames,
    checkRoutinePlace, pageAssistant, routinesFit, runBuilderTry, markTrialView, followTrial, publishEditingViews,
  } = d;
  /** Sends a normal message with the draft's form: the same session, never one opened elsewhere. */
  const runAutomationMessage = async (sessionId: string, text: string, mode: 'now' | 'after', form: AutomationMessageForm): Promise<void> => {
    const kind = formKind(form);
    if (!kindOn(kind)) throw new ModuleDisabled(moduleOfKind(kind));
    // The draft is read inside the queue: a save, a discard or another message may change it first.
    const key = builders.draftFor(sessionId)?.key;
    if (!key) {
      // No draft: it is a normal message, never a 409 and never a form lost in the way.
      await sessions.send(sessionId, text, mode).catch((e: unknown) => {
        if (e instanceof SessionError) throw new HttpError(e.code === 'not-found' ? 404 : 409, e.code);
        throw e;
      });
      return;
    }
    await inBuilderQueue(key, async () => {
      const summary = sessions.view(sessionId)?.summary;
      if (!summary) throw new HttpError(404, 'not-found');
      const found = builders.draftFor(sessionId);
      if (!found) { await sessions.send(sessionId, text, mode); return; }
      // A form of another kind: the person switched (the page asked first); the old change goes.
      const draft = found.kind === kind ? found : await switchKind(found, kind);
      if (!('projectPath' in form)) {
        const tr = makeT(getLang());
        const sent = draft.form && PieceForm.safeParse(draft.form).success ? draft.form : null;
        const userChanged = sent ? diffPieceForm(sent, form, tr) : [];
        const changed = !sent || !!draft.formUnsent || userChanged.length > 0;
        const composed = composeBuilderMessage({
          tr, text, ...(changed ? { form } : {}), kind, nonce: randomUUID().replace(/-/g, '').slice(0, 12),
          piece: draft.piece && draft.kind !== 'routine' ? { kind: draft.kind, name: draft.piece.name } : null, userChanged,
        });
        await sessions.send(sessionId, composed, mode).catch((e: unknown) => {
          if (e instanceof SessionError) throw new HttpError(e.code === 'not-found' ? 404 : 409, e.code);
          throw e;
        });
        await builders.patch(draft.key, {
          ...(changed ? { form } : {}), lastMessageAt: Date.now(), messages: (builders.get(draft.key)?.messages ?? 0) + 1, formUnsent: undefined,
        });
        return;
      }
      const assistant = pageAssistant(form.assistant ?? summary.assistant ?? null);
      await checkRoutinePlace(summary.projectPath, { where: form.where, recipe: form.recipe, assistant, fromPage: true, partialRecipe: true });
      const tr = makeT(getLang());
      const userChanged = draft.form ? diffForm(draft.form, form, tr) : [];
      // A form loaded by «Pedir un cambio» goes whole with the first message: the assistant has not seen it.
      const changed = !draft.form || !!draft.formUnsent || userChanged.length > 0;
      // A change names its routine in the data, so the assistant knows what it is changing.
      const saved = draft.saved as { id?: unknown; name?: unknown } | undefined;
      const routineId = typeof saved?.id === 'string' ? saved.id : null;
      const composed = composeBuilderMessage({
        tr, text, ...(changed ? { form } : {}), nonce: randomUUID().replace(/-/g, '').slice(0, 12),
        routineName: routineId && typeof saved?.name === 'string' ? saved.name : null, routineId,
        userChanged, savedChanged: [],
      });
      await sessions.send(sessionId, composed, mode).catch((e: unknown) => {
        if (e instanceof SessionError) throw new HttpError(e.code === 'not-found' ? 404 : 409, e.code);
        throw e;
      });
      await builders.patch(draft.key, {
        ...(changed ? { form } : {}), lastMessageAt: Date.now(), messages: (builders.get(draft.key)?.messages ?? 0) + 1, formUnsent: undefined,
      });
    });
    await publishAutomation(sessionId);
  };

  const automationSave = async (sessionId: string, input: BuilderSaveInput): Promise<{ id: string; name: string }> => {
    const key = builders.draftFor(sessionId)?.key;
    if (!key) throw new HttpError(404, 'not-found');
    const draft = builders.draftFor(sessionId);
    // A draft started by «Pedir un cambio» carries the routine it changes; saving replaces that one,
    // with the same id, through the routine's own route (the form is the same).
    // Or the proposal the person applied (it comes with its id) replaces one of theirs (D2).
    // Or the routine the applied proposal replaces, as the page says it (it follows what was applied,
    // not the server's last proposal), only when a proposal of this very draft offered it (E1): the
    // server wrote that list as each proposal came; a routine the page names by itself is never
    // replaced, and the routine's own route refuses the save (`unknown-routine`).
    const savedId = (draft?.saved as { id?: unknown } | undefined)?.id;
    // The proposal the form applied (the draft's own, or the one kept since a newer one came): never a declined one.
    const used = input.proposalId ? appliedRoutineProposal(draft, input.proposalId) : undefined;
    // With the applied proposal named, it alone says what is replaced: a `replaces` the page still
    // carries from another one (a new routine's proposal, a script's) is refused, never followed.
    if (used && input.draft.replaces !== undefined && input.draft.replaces !== (typeof savedId === 'string' ? savedId : used.draft.replaces)) {
      throw new HttpError(409, 'proposal-gone');
    }
    const asked = !used && input.draft.replaces && (draft?.replacesOffered ?? []).includes(input.draft.replaces)
      && routines.view().routines.some((r) => r.id === input.draft.replaces && r.projectPath === draft?.projectPath) ? input.draft.replaces : undefined;
    const changing = typeof savedId === 'string' ? savedId : used ? used.draft.replaces : asked;
    // A proposal for another routine than the one being changed is never saved into it.
    if (used?.draft.replaces && used.draft.replaces !== changing) throw new HttpError(409, 'proposal-gone');
    if (typeof changing === 'string' && routines.view().routines.some((r) => r.id === changing)) {
      return inBuilderQueue(key, async () => {
        const current = builders.draftFor(sessionId);
        if (!current) throw new HttpError(404, 'not-found');
        const target = `r-${changing}`;
        const before = builders.get(target);
        if (!before) {
          const routine = routines.view().routines.find((r) => r.id === changing);
          const saved = current.saved ?? (routine ? { ...routineSnapshot(routine), id: changing } : undefined);
          // Born this session's (E6): a first save that fails still leaves the change here, so the
          // next «Pedir un cambio» reuses this session instead of opening (and spending) another.
          // Until a save works it is not this session's creation (`unsaved`).
          await builders.put({ key: target, kind: 'routine', sessionId, unsaved: true, projectPath: current.projectPath, createdAt: Date.now(), messages: 0, trials: [], saved: saved as never, savedAt: Date.now() });
        }
        // The proposal belongs to the change's draft; the routine's link takes it for this save: the one
        // the form applied, also when a newer one came since (never that newer one in its place).
        const applied = input.proposalId ? appliedRoutineProposal(current, input.proposalId) : undefined;
        const carried = applied ?? current.proposal;
        if (carried) await builders.patch(target, { proposal: carried });
        const saved = await runBuilderSave(target, input, applied ? { applied: carried } : {});
        for (const trial of current.trials) await letTrialGo(trial).catch((e: unknown) => console.error('automation: a trial of the change was not let go:', e));
        await builders.remove(current.key);
        // The routine's link is this session's creation now.
        await builders.patch(target, { sessionId, unsaved: undefined }).catch(() => {});
        const view = await automationView(sessionId);
        if (view) hub.publish('automation', { sessionId, view });
        const summary = sessions.view(sessionId)?.summary;
        if (summary) hub.publish('session', summary);
        return saved;
      });
    }
    return inBuilderQueue(key, async () => {
      // Read again inside: a discard may have taken it while this waited.
      const now = builders.draftFor(sessionId);
      if (!now) throw new HttpError(404, 'not-found');
      const saved = await runBuilderSave(now.key, input);
      // The draft is now what it created: what the tab was editing and the offers stay with no one.
      await builders.patch(`r-${saved.id}`, { page: undefined, replacesOffered: undefined }).catch(() => {});
      const summary = sessions.view(sessionId)?.summary;
      if (summary) hub.publish('session', summary);
      return saved;
    });
  };
  const automationTry = async (sessionId: string, input: BuilderTryInput): Promise<{ trialId: string; sessionId: string }> => {
    const key = builders.draftFor(sessionId)?.key;
    if (!key) throw new HttpError(404, 'not-found');
    return inBuilderQueue(key, () => {
      const draft = builders.draftFor(sessionId);
      if (!draft) throw new HttpError(404, 'not-found');
      return runBuilderTry(draft.key, input);
    });
  };
  /**
   * «Probar» a recipe or skill without saving it (spec 6, phases 2 and 3): a hidden trial in the
   * project of the draft's session, with its card in the tab and the same follow-up as a routine's
   * (permissions on the card, 30 minutes waiting at most, «Cancelar», a failure told to the chat).
   * The draft passes the checks of a save; nothing is written to «Tuya». Its piece is written for this
   * trial only (src/core/trial-pieces.ts) and goes when the trial ends. A skill runs the one-line task
   * the person wrote; a recipe launches with their example values, as «Lanzar» does. It runs with the
   * permissions the person chose, Manual unless said.
   */
  const automationTryPiece = async (sessionId: string, input: PieceTryInput): Promise<{ trialId: string; sessionId: string }> => {
    const key = builders.draftFor(sessionId)?.key;
    if (!key) throw new HttpError(404, 'not-found');
    return inBuilderQueue(key, async () => {
      const draft = builders.draftFor(sessionId);
      const summary = sessions.view(sessionId)?.summary;
      if (!draft || !summary) throw new HttpError(404, 'not-found');
      const f = input.form;
      // The form of the draft the tab holds: one of another kind is switched to first (the page asks).
      if (draft.kind !== f.piece) throw new HttpError(409, 'draft-moved');
      const args = { name: f.name, description: f.description, instructions: f.instructions };
      const checked = f.piece === 'recipe'
        ? await library.checkRecipe({ ...args, ...(f.title !== undefined ? { title: f.title } : {}), fields: f.fields ?? [], needsFiles: f.needsFiles === true, modelMayUse: f.modelMayUse === true })
        : await library.check(args);
      if (typeof checked === 'string') throw new HttpError(400, checked);
      if (checked.recipe) {
        const titles = checked.recipe.fields.map((x) => x.title.normalize('NFC').toLowerCase());
        if (new Set(titles).size !== titles.length) throw new HttpError(400, 'duplicate-title');
      }
      if (!checked.recipe && !input.task) throw new HttpError(400, 'task-required');
      const assistant = pageAssistant(input.choice.assistant ?? (summary.assistant as AssistantId | undefined) ?? null);
      // Manual unless the person chose another; «Saltarse los permisos» only when Ajustes allows it.
      const permissionMode = input.choice.permissionMode ?? 'default';
      assertBypassAllowed(permissionMode);
      // The same checks as a routine's trial: a model its assistant does not serve, a place that is not
      // a project of this Battuta (or a forbidden one), refused before anything is written or started.
      const bad = routinesFit(assistant, input.choice.model ?? undefined);
      if (bad) throw new HttpError(400, bad);
      await checkRoutinePlace(summary.projectPath, { where: 'main', assistant, fromPage: true });
      // Only a trial whose session is really working blocks another: a lost ending does not.
      const busy = draft.trials.some((t) => {
        const s = t.sessionId ? sessions.view(t.sessionId)?.summary : null;
        return !!s && s.status === 'open' && (s.state === 'running' || s.state === 'starting' || s.state === 'requires_action');
      });
      if (busy) throw new HttpError(409, 'trial-busy');
      const projectPath = summary.projectPath;
      await trustGate(projectPath, assistant, input.folderTrust);
      // Its first message, checked before anything is written or started.
      let launch: { text: string; readable?: { path: string; folder: boolean }[] };
      try {
        launch = checked.recipe
          ? await recipes.trialLaunch({ name: checked.name, fields: checked.recipe.fields, needsFiles: checked.recipe.needsFiles }, input, projectPath)
          : { text: `/battuta:${checked.name} ${input.task!.replace(/\s+/g, ' ')}` };
      } catch (e) {
        if (e instanceof RecipeError) throw new HttpError(400, e.missing.length ? `${e.message}: ${e.missing.join(', ')}` : e.message);
        throw e;
      }
      const trialId = randomUUID();
      await trialPieces.write(trialId, { name: checked.name, description: checked.description, instructions: checked.instructions, ...(checked.recipe ? { recipe: checked.recipe } : {}) });
      const startedAt = Date.now();
      let trialSession = '';
      try {
        trialSession = await sessions.create({
          cwd: projectPath, text: launch.text, permissionMode, assistant,
          ...(input.choice.model ? { model: input.choice.model } : {}), ...(input.choice.effort ? { effort: input.choice.effort } : {}),
          ...(launch.readable?.length ? { readable: launch.readable } : {}),
          name: makeT(getLang())('routine.tryName', { name: checked.recipe?.title || checked.name }),
          // The mark is what hides it, tells the cleanup it is a trial and gives it its draft's piece.
          automation: { kind: 'routine' as const, role: 'trial' as const, sessionId, trialId },
        }).catch(asSessionError);
        await builders.addTrial(draft.key, {
          id: trialId, sessionId: trialSession, kind: 'ai', startedAt, cwd: projectPath, status: 'running',
          ...(input.folderTrust === 'without' ? { withoutSettings: true } : {}),
        });
        await markTrialView(draft.key);
        // The session may have ended before its trial was written: catch up once.
        const now = sessions.view(trialSession)?.summary;
        if (now) await followTrial(now, true).catch((e: unknown) => console.error('trial:', e));
        return { trialId, sessionId: trialSession };
      } catch (e) {
        if (trialSession) await builderEvictOrThrow(trialSession).catch((x: unknown) => console.error('trial: its session was not let go:', x));
        await releaseTrialPiece(trialId, trialSession || undefined);
        throw e;
      }
    });
  };
  /**
   * The tab keeps its form as the person edits it (E2): a reload or another device finds it. Only the
   * page's own state is written; which routine a save may replace stays the proposals' (E1). Two
   * tabs writing: the last one wins. No event: the tab that wrote it already shows it.
   */
  const automationKeepForm = async (sessionId: string, input: AutomationFormInput): Promise<{ at: number | null }> => {
    let at: number | null = null;
    if (!sessions.view(sessionId)) throw new HttpError(404, 'not-found');
    const key = builders.draftFor(sessionId)?.key;
    if (!key) throw new HttpError(404, 'not-found');
    await inBuilderQueue(key, async () => {
      // Read again inside: a save or a discard may have taken it while this waited.
      const now = builders.draftFor(sessionId);
      if (!now) throw new HttpError(404, 'not-found');
      // Only onto the draft the page was editing: a late write never lands on a change loaded since,
      // or on another draft opened after a save or a discard.
      if (input.draft.id !== now.key || input.draft.savedAt !== (now.savedAt ?? null)) throw new HttpError(409, 'draft-moved');
      // Only onto the form the page last read: another tab or device saved it since, so this copy is
      // older and never writes over it; the page reads the draft again and decides anew.
      if (input.pageAt !== (now.page?.at ?? null)) throw new HttpError(409, 'page-moved', { at: now.page?.at ?? null });
      const kind = formKind(input.form);
      if (kind !== 'routine') {
        // The piece it replaces only when this draft may: its own change, or one its proposals offered
        // as this same kind (a proposal of another kind than the draft's is still applied here).
        const may = [...(now.kind === kind && now.piece ? [now.piece.name] : []), ...(now.piecesOffered ?? []).filter((p) => p.kind === kind).map((p) => p.name)];
        if (input.replaces !== undefined && !may.includes(input.replaces)) throw new HttpError(400, 'unknown-piece');
      } else {
        // The routine it replaces only when this draft may: its own change, or one its proposals offered.
        const savedId = now.kind === 'routine' ? (now.saved as { id?: unknown } | undefined)?.id : undefined;
        const offered = now.replacesOffered ?? [];
        if (input.replaces !== undefined && input.replaces !== savedId && !offered.includes(input.replaces)) {
          throw new HttpError(400, 'unknown-routine');
        }
      }
      // A recipe's or skill's draft becomes a routine's only when the page says the person did it
      // (`switchKind`): a routine form kept by itself (default permissions, a stale tab) would wipe
      // the piece's change and its form.
      // (With its module off, the module's refusal comes first, as for any switch.)
      if (now.kind !== 'routine' && kind === 'routine' && input.switchKind !== true && kindOn(now.kind)) throw new HttpError(409, 'kind-fixed');
      // The person switched kinds (the page asked first): the draft is of that kind from now on.
      if (now.kind !== kind) await switchKind(now, kind);
      // The routine proposal the form applied, kept as it is now: the draft's own (the one it shows),
      // or the one already kept. Never one the page names that the server never held.
      const applied = !input.appliedFrom ? undefined
        : now.proposal?.id === input.appliedFrom ? now.proposal
        : now.page?.applied?.id === input.appliedFrom ? now.page.applied : undefined;
      // The same for a recipe's or skill's proposal: «Guardar» still takes it after a newer one came.
      const appliedPiece = !input.appliedFrom ? undefined
        : now.pieceProposal?.id === input.appliedFrom ? now.pieceProposal
        : now.page?.appliedPiece?.id === input.appliedFrom ? now.page.appliedPiece : undefined;
      const saved = await builders.setPage(now.key, {
        form: input.form,
        ...(appliedPiece ? { appliedPiece } : {}),
        ...(input.replaces ? { replaces: input.replaces } : {}),
        ...(input.handled ? { handled: input.handled } : {}),
        ...(input.appliedFrom ? { appliedFrom: input.appliedFrom } : {}),
        ...(applied ? { applied } : {}),
        ...(input.touched?.length ? { touched: input.touched } : {}),
        ...(input.declined?.length ? { declined: input.declined } : {}),
      });
      at = saved?.page?.at ?? null;
    });
    // The person's other tabs and devices see it at once (they would otherwise keep an older copy).
    await publishAutomation(sessionId);
    return { at };
  };
  /** «Quitar de la lista»: only a creation whose routine is gone, and only this session's. */
  const automationForgetCreation = async (sessionId: string, routineId: string, kind: 'routine' | 'piece' = 'routine'): Promise<void> => {
    if (kind === 'piece' && !validSkillName(routineId)) throw new HttpError(404, 'not-found');
    const key = kind === 'piece' ? pieceKey(routineId) : `r-${routineId}`;
    const link = builders.get(key);
    if (!link || link.sessionId !== sessionId) throw new HttpError(404, 'not-found');
    if (kind === 'routine' && routines.view().routines.some((r) => r.id === routineId)) throw new HttpError(409, 'still-there');
    if (kind === 'piece' && (await library.pieceEtag(routineId)) !== null) throw new HttpError(409, 'still-there');
    await builders.remove(key);
    const view = await automationView(sessionId);
    if (view) hub.publish('automation', { sessionId, view });
    const summary = sessions.view(sessionId)?.summary;
    if (summary) hub.publish('session', summary);
  };
  /**
   * «Rutina nueva», «Receta nueva», «Skill nueva»: an empty draft of that kind in this session,
   * nothing spent. One draft per session: an open one of the same kind is followed; one of another
   * kind that holds something is never replaced unasked (409 `draft-open`, the page asks); an empty
   * one becomes this kind.
   */
  const automationDraft = async (sessionId: string, kind: AutomationKind = 'routine'): Promise<AutomationView> => {
    if (!kindOn(kind)) throw new ModuleDisabled(moduleOfKind(kind));
    const summary = sessions.view(sessionId)?.summary;
    if (!summary) throw new HttpError(404, 'not-found');
    // A builders.json this Battuta does not read: nothing could be kept, so there is no draft.
    if (!builders.isSupported()) throw new HttpError(409, 'automation-unread');
    // A routine's run, a trial or one from outside do not automate their own session (one that
    // answers to another or coordinates others does); one that is not open waits, as
    // propose_routine does. Its error is its own, not a missing session.
    if (!hasAutomation(summary) || summary.status !== 'open') {
      throw new HttpError(409, 'automation-unavailable');
    }
    // No `builder` mark: this is a normal session, visible and with every tool of one.
    const cur = builders.draftFor(sessionId);
    if (cur && cur.kind !== kind) {
      await inBuilderQueue(cur.key, async () => {
        const now = builders.draftFor(sessionId);
        if (!now || now.kind === kind) return;
        if (draftHolds(now)) throw new HttpError(409, 'draft-open', { mine: draftName(now) || makeT(getLang())('builder.automate.untitled'), kind: now.kind });
        await switchKind(now, kind);
      });
    }
    if (!cur) await builders.ensureDraft(sessionId, summary.projectPath, kind);
    const view = (await automationView(sessionId))!;
    hub.publish('automation', { sessionId, view });
    // A draft open changes who is editing the element: its page says so, and offers to discard it.
    publishEditingViews();
    return view;
  };
  /** «Descartar»: the draft and its trials go; the chat becomes a normal session again. */
  const automationDiscard = async (sessionId: string, expected?: AutomationElement): Promise<void> => {
    const open = builders.draftFor(sessionId);
    if (!open) throw new HttpError(404, 'not-found');
    // The page says which element's draft it discards: one that changed to another element meanwhile stays.
    if (expected && !draftNames(open, expected)) throw new HttpError(409, 'changed');
    // A draft follows its kind's module: one of a module turned off waits until it is on again.
    if (!kindOn(open.kind)) throw new ModuleDisabled(moduleOfKind(open.kind));
    const key = open.key;
    await inBuilderQueue(key, async () => {
      const draft = builders.draftFor(sessionId);
      if (!draft) throw new HttpError(404, 'not-found');
      // Read again inside: a draft that changed to another element while this waited stays.
      if (expected && !draftNames(draft, expected)) throw new HttpError(409, 'changed');
      for (const trial of draft.trials) await letTrialGo(trial).catch((e: unknown) => console.error('automation: a discarded trial was not let go:', e));
      await builders.remove(draft.key);
    });
    // The element's page says again that no draft is editing it.
    publishEditingViews();
    // A session «Editar» opened that never got a word of the person's has nothing left: it goes too.
    if (await sessions.dropWaiting(sessionId).catch(() => false)) return;
    await publishAutomation(sessionId);
  };
  /**
   * A session «Editar» opened, closed before the person wrote a word: it goes, with its draft (nothing
   * of the person's is in it). Run once its close has finished. Says whether it went: only one that
   * waited, with nothing of the person's in it.
   */
  const dropClosedWaiting = async (sessionId: string): Promise<boolean> => {
    try {
      const draft = builders.draftFor(sessionId);
      // Anything of the person's in its draft keeps it: the form as they left it (the page keeps it
      // before closing), a proposal or a trial.
      if (draft && (draft.trials.length > 0 || draft.page || draft.proposal || draft.pieceProposal)) return false;
      if (!(await sessions.dropWaiting(sessionId, { waitMs: 5000 }))) return false;
      if (draft) await builders.remove(draft.key).catch((e: unknown) => console.error('automation: the draft of a dropped session stayed:', e));
      return true;
    } finally {
      // Closed (and maybe gone): the element's page says again who is editing it.
      publishEditingViews();
    }
  };
  return { runAutomationMessage, automationSave, automationTry, automationTryPiece, automationKeepForm, automationForgetCreation, automationDraft, automationDiscard, dropClosedWaiting };
}
