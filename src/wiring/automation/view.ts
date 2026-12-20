import { createHash } from 'node:crypto';
import { HttpError, invalidFields } from '../../server/http.ts';
import { ModuleDisabled } from '../../server/routes/modules.ts';
import type { TrialRule, TrialRules } from '../../core/trial-rules.ts';
import { BuilderMessageForm, PieceForm, createLinkedRoutine, type AutomationKind, type BuilderLink, type BuilderPage, type Builders } from '../../core/builders.ts';
import { diffRoutine } from '../../core/builder-prompts.ts';
import { PageDraftSchema, PageChoiceSchema, type Routine, type Routines } from '../../core/routines.ts';
import { LEGACY_ASSISTANT, savedAssistant, type AssistantId } from '../../shared/assistants.ts';
import { makeT, type Lang } from '../../shared/i18n/t.ts';
import type { AutomationElement, AutomationView, RoutineRecipeRef } from '../../shared/api.ts';
import type { BuilderSaveInput } from '../../server/routes/automations.ts';
import type { EventHub } from '../../server/events.ts';
import type { SessionManager } from '../../core/sessions.ts';
import type { PermissionRules } from '../../core/permissions.ts';
import type { StartSettings } from '../settings.ts';
import type { createLibrary } from '../library.ts';
import type { createAutomation } from './index.ts';

export type AutomationViewDeps =
  Pick<StartSettings, 'modules' | 'assertBypassAllowed'>
  & Pick<Awaited<ReturnType<typeof createLibrary>>, 'library' | 'creationOfPiece'>
  & Pick<ReturnType<typeof createAutomation>, 'letTrialGo'>
  & {
    builders: Builders;
    routines: Routines;
    sessions: SessionManager;
    hub: EventHub;
    getLang: () => Lang;
    /** The orders each trial was allowed once, to offer as rules when it ends. */
    trialRules: TrialRules;
    /** The rules saved, to say which of a trial's orders already has one — or no longer has it. */
    rules: PermissionRules;
    /** Whether a routine may live in this folder, as «Crear» checks it (the routes' 400s). */
    checkRoutinePlace: (projectPath: string, o: { where?: 'main' | 'worktree' | undefined; recipe?: RoutineRecipeRef | undefined; assistant?: AssistantId | undefined; fromPage?: boolean; partialRecipe?: boolean }) => Promise<void>;
    /** The core's refusals of a routine, as the API says them. */
    routineRefusal: (e: unknown) => never;
    /** The assistant a page's draft runs with: the one chosen, else the first ready; refused if it is off. */
    pageAssistant: (chosen: AssistantId | null | undefined) => AssistantId;
  };

/**
 * The «Automatizar» tab's view and its saving (spec 6): one queue per link, the tab's view and
 * its publishing, «Crear la rutina» / «Guardar», and what a draft holds and names.
 */
export function createAutomationView(d: AutomationViewDeps) {
  const { builders, modules, routines, checkRoutinePlace, assertBypassAllowed, routineRefusal, pageAssistant, library, creationOfPiece, sessions, getLang, letTrialGo, hub, trialRules, rules } = d;
  /** The routine as the form sees it, kept in the link to say later what changed behind the person. */
  const routineSnapshot = (r: Routine) => ({
    name: r.name, prompt: r.prompt ?? null, schedule: r.schedule, notify: r.notify, missed: r.missed,
    model: r.model ?? null, effort: r.effort ?? null, permissionMode: r.permissionMode ?? null,
    where: r.where ?? 'main', assistant: r.assistant ?? null, recipe: r.recipe ?? null,
    // The version the draft opened with: its save is refused if the routine changed since (409).
    rev: r.rev ?? 0,
  });
  /**
   * One turn at a time per link: a double click, two tabs or a retry wait for the one before, so two
   * sessions are never opened for the same key with one of them left hidden.
   */
  const builderQueues = new Map<string, Promise<unknown>>();
  const inBuilderQueue = <T>(key: string, run: () => Promise<T>): Promise<T> => {
    const before = builderQueues.get(key) ?? Promise.resolve();
    const job = before.catch(() => {}).then(run);
    builderQueues.set(key, job);
    return job.finally(() => { if (builderQueues.get(key) === job) builderQueues.delete(key); });
  };
  /** A link changed: the tab of the session it belongs to hears it (`automation`). */
  const publishLinkOf = async (key: string): Promise<void> => {
    const link = builders.get(key);
    if (link?.sessionId) await publishAutomation(link.sessionId);
  };
  /** Draft keys already made into a routine in this run: a second save of one is refused, never repeated. */
  const savedDrafts = new Map<string, string>();
  /**
   * The proposal a draft's form applied, the one «Guardar» saves and «Probar» tries (spec 6). The
   * server is the authority: only the proposal its copy of the tab's form says was applied
   * (`page.appliedFrom`), whether it is still the draft's current one or the one kept when a newer one
   * came since. A pending proposal not applied (even the current one), a declined one or one the server
   * never held: 409 `proposal-gone`, and nothing is saved or run. One rule for a routine's proposals
   * and a recipe's or skill's. The page keeps its form (with what it applied) before it saves or tries.
   */
  const appliedProposalOf = <P extends { id: string }>(current: P | undefined, kept: P | undefined, page: BuilderPage | undefined, proposalId: string): P => {
    if (page?.appliedFrom !== proposalId || (page.declined ?? []).includes(proposalId)) throw new HttpError(409, 'proposal-gone');
    const held = current?.id === proposalId ? current : kept?.id === proposalId ? kept : undefined;
    if (!held) throw new HttpError(409, 'proposal-gone');
    return held;
  };
  /** The routine proposal a draft's form applied (appliedProposalOf). */
  const appliedRoutineProposal = (link: BuilderLink | undefined, proposalId: string) => appliedProposalOf(link?.proposal, link?.page?.applied, link?.page, proposalId);
  /**
   * «Crear la rutina» / «Guardar» (spec 6, D7): the same queue as the messages, so a double click or
   * two tabs make one routine, and the second hears `builder-busy`. Nothing of the form is trusted
   * for a script: its order comes from the stored proposal. Creating a draft and moving its link are
   * two or none.
   */
  const runBuilderSave = async (key: string, input: BuilderSaveInput, o: { applied?: NonNullable<BuilderLink['proposal']> } = {}): Promise<{ id: string; name: string }> => {
    if (!modules.on('routines')) throw new ModuleDisabled('routines');
    const isRoutine = key.startsWith('r-');
    const routine = isRoutine ? routines.view().routines.find((r) => r.id === key.slice(2)) : undefined;
    const link = builders.get(key);
    if (isRoutine && !routine) throw new HttpError(404, 'not-found');
    // One draft, one routine: a second save of the same draft (same run) is refused, not repeated.
    if (!isRoutine && !link && savedDrafts.has(key)) throw new HttpError(409, 'builder-busy');
    // Every save is a session's: its draft's link, or the routine's link of a change.
    if (!link) throw new HttpError(404, 'not-found');
    // A session's draft is saved while its turn runs («Crear» stays alive, spec 6 piece 2): the form
    // is the page's and the turn never writes the routine.
    const form = input.draft;
    // A script's order is never taken from the page.
    if (form.command !== undefined) throw new HttpError(400, 'command-by-proposal');
    // `replaces` only for the routine being changed, and only its own id.
    if (isRoutine) {
      if (form.replaces !== undefined && form.replaces !== routine!.id) throw new HttpError(400, 'unknown-routine');
    } else if (form.replaces !== undefined) throw new HttpError(400, 'unknown-routine');
    // A script is made where its draft was; an AI routine where the form now says, checked as «Crear».
    // A saved routine goes where the form says: another of the person's projects moves it (spec 6).
    const projectPath = routine ? form.projectPath || routine.projectPath : form.kind === 'script' ? link?.projectPath ?? form.projectPath : form.projectPath;
    // A script's draft never moves to another folder: the page cannot point it anywhere else.
    if (!isRoutine && form.kind === 'script' && link && form.projectPath !== link.projectPath) throw new HttpError(400, 'not-a-project');
    // The same draft after a restart, or after a trial recreated its link: the routine it made, never another.
    if (!isRoutine) {
      const made = builders.createdFromDraft(key, (id) => routines.view().routines.some((x) => x.id === id));
      if (made) {
        const r = routines.view().routines.find((x) => x.id === made.key.slice(2));
        if (r) return { id: r.id, name: r.name };
        throw new HttpError(409, 'builder-busy');
      }
    }
    // The proposal named must be the one the form applied, as «Probar» takes it: the draft's own, or the
    // one kept as applied when a newer one came. Never a declined one; one used by a save is gone.
    // A change's save brings the proposal its draft applied, already checked there (`o.applied`).
    const held = o.applied ?? (input.proposalId !== undefined ? appliedRoutineProposal(link, input.proposalId) : undefined);
    // The version this change opened with: its save is refused if the routine changed meanwhile.
    const openedRev = (link?.saved as { rev?: number } | undefined)?.rev;
    const consumed: Partial<BuilderLink> = !held ? {}
      : held.id === link?.proposal?.id ? { proposal: undefined }
      : link?.page ? { page: { ...link.page, applied: undefined } } : {};
    // A routine changes its kind only with a proposal of the kind it takes.
    const wantKind = form.kind === 'script' ? 'script' : 'ai';
    if (isRoutine && routine!.kind !== wantKind && (!held || held.draft.kind !== wantKind)) throw new HttpError(409, 'proposal-gone');
    // A script's routine saved without a new proposal (its name, schedule, notice and place): the
    // command it already has stays; nothing of the page's is taken for it.
    if (isRoutine && form.kind === 'script' && routine!.kind === 'script' && input.proposalId === undefined) {
      const parsedChoice = PageChoiceSchema.safeParse(input.choice);
      if (!parsedChoice.success) throw new HttpError(400, 'invalid', { fields: invalidFields(parsedChoice.error.issues) });
      const choice = parsedChoice.data;
      await checkRoutinePlace(projectPath, { where: choice.where ?? routine!.where, fromPage: true });
      assertBypassAllowed(choice.permissionMode);
      try {
        await routines.update(routine!.id, {
          name: form.name, schedule: form.schedule, projectPath,
          notify: choice.notify ?? routine!.notify, missed: choice.missed ?? routine!.missed,
          where: choice.where ?? routine!.where,
          // The version this change opened with, as an AI routine's save: a tab from before a change elsewhere is refused.
          ...(openedRev !== undefined ? { rev: openedRev } : {}),
        });
      } catch (e) {
        // A name or a schedule the routine cannot take: a refusal of this call, not a crash.
        if (e instanceof Error && e.name === 'ZodError') {
          const issues = (e as { issues?: readonly { path: readonly PropertyKey[]; code: string }[] }).issues ?? [];
          throw new HttpError(400, 'invalid', { fields: invalidFields(issues) });
        }
        routineRefusal(e);
        throw e;
      }
      const saved = routines.view().routines.find((x) => x.id === routine!.id)!;
      await builders.patch(key, { saved: routineSnapshot(saved), savedAt: Date.now() });
      return { id: saved.id, name: saved.name };
    }
    // A script only when the form says so and the stored proposal is the one saved: never from the page's text.
    const script = form.kind === 'script' && !!held && held.draft.kind === 'script';
    if (form.kind === 'script' && !script) throw new HttpError(409, 'proposal-gone');
    if (script) {
      const parsedChoice = PageChoiceSchema.safeParse(input.choice);
      if (!parsedChoice.success) throw new HttpError(400, 'invalid', { fields: invalidFields(parsedChoice.error.issues) });
      const choice = parsedChoice.data;
      await checkRoutinePlace(projectPath, { where: choice.where, recipe: held!.draft.recipe, assistant: held!.draft.assistant, fromPage: true });
      assertBypassAllowed(choice.permissionMode);
      // The page only picks the name, the schedule, the notice, «si se pierde» and the place.
      const scriptChoice = { name: form.name, schedule: form.schedule, notify: choice.notify, missed: choice.missed, where: choice.where };
      // Its proposal approves its code where its card said it goes; a project picked by hand on the form
      // is a move by hand, made after it, which approves nothing (spec 6).
      const { projectPath: proposed, ...heldDraft } = held!.draft;
      const byHand = isRoutine && projectPath !== routine!.projectPath && proposed !== projectPath;
      const proposal = {
        id: 'page', sessionId: '', projectPath, createdAt: Date.now(),
        draft: { ...heldDraft, name: form.name, schedule: form.schedule, ...(isRoutine ? { replaces: routine!.id, ...(byHand ? {} : { projectPath }) } : {}) },
      };
      const accepted = await routines.acceptDraft(proposal, scriptChoice, openedRev).catch(routineRefusal);
      if (byHand) await routines.update(routine!.id, { projectPath }).catch(routineRefusal);
      // What the tab keeps is the routine as it is now, moved and with its version.
      const saved = byHand ? routines.view().routines.find((x) => x.id === accepted.id) ?? accepted : accepted;
      if (isRoutine) {
        if (saved.id !== routine!.id) throw new HttpError(409, 'unknown-routine');
        await builders.patch(key, { saved: routineSnapshot(saved), savedAt: Date.now(), ...consumed });
      } else {
        // The routine already exists (acceptDraft made it); only its draft's link moves.
        try { await builders.move(key, `r-${saved.id}`, { fromDraft: key }); }
        catch (e) {
          await routines.remove(saved.id).catch((x: unknown) => console.error('builder: the routine of a save that could not be linked was not removed:', x));
          throw e;
        }
        savedDrafts.set(key, saved.id);
        await builders.patch(`r-${saved.id}`, { saved: routineSnapshot(saved), savedAt: Date.now(), ...consumed }).catch(() => {});
        await publishLinkOf(`r-${saved.id}`);
      }
      return { id: saved.id, name: saved.name };
    }
    // An AI routine: the page's draft and choice, checked as «Crear» does.
    const page = { projectPath, name: form.name, schedule: form.schedule, ...(form.kind === 'recipe' ? { recipe: form.recipe } : { prompt: form.prompt ?? '' }) };
    const parsedDraft = PageDraftSchema.safeParse(page);
    if (!parsedDraft.success) throw new HttpError(400, 'invalid', { fields: invalidFields(parsedDraft.error.issues) });
    const pageDraft = parsedDraft.data;
    // The choice saves with the assistant that was checked: the page's, else the routine's own (Claude Code for one saved without), else the first ready.
    const parsedChoice = PageChoiceSchema.safeParse(input.choice);
    if (!parsedChoice.success) throw new HttpError(400, 'invalid', { fields: invalidFields(parsedChoice.error.issues) });
    const assistant = pageAssistant(form.assistant ?? (routine ? savedAssistant(routine.assistant) : null));
    const choice = { ...parsedChoice.data, assistant: assistant === LEGACY_ASSISTANT ? null : assistant };
    await checkRoutinePlace(projectPath, { where: choice.where, recipe: pageDraft.recipe, assistant, fromPage: true });
    assertBypassAllowed(choice.permissionMode);
    if (isRoutine) {
      const proposal = { id: 'page', sessionId: '', projectPath, createdAt: Date.now(), draft: { ...pageDraft, kind: 'ai' as const, replaces: routine!.id } };
      const saved = await routines.acceptDraft(proposal, choice, openedRev).catch(routineRefusal);
      if (saved.id !== routine!.id) throw new HttpError(409, 'unknown-routine');
      if (link) await builders.patch(key, { saved: routineSnapshot(saved), savedAt: Date.now(), ...consumed });
      return { id: saved.id, name: saved.name };
    }
    const created = await createLinkedRoutine(key, {
      create: () => routines.create(pageDraft, choice).catch(routineRefusal),
      // The draft's link moves to the routine, with the draft it came from: a restart knows the draft
      // was already made and never makes a second one.
      move: (to) => builders.move(key, to, { fromDraft: key }),
      remove: (id) => routines.remove(id).then(() => {}),
    });
    savedDrafts.set(key, created.id);
    const made = routines.view().routines.find((r) => r.id === created.id);
    if (made) await builders.patch(`r-${created.id}`, { saved: routineSnapshot(made), savedAt: Date.now(), ...consumed }).catch(() => {});
    await publishLinkOf(`r-${created.id}`);
    return { id: created.id, name: created.name };
  };

  /**
   * The «Automatizar» tab (spec 6, piece 1): one session's draft. The session is a normal one; the
   * form goes with the message as data and the server composes it. It carries no mark: only its
   * trials do (`automation`).
   */
  /** The tab's kept state, its form read again as any form: one that no longer fits comes back as null. */
  const pageOf = (p: BuilderPage): NonNullable<NonNullable<AutomationView['draft']>['page']> => {
    const f = BuilderMessageForm.safeParse(p.form);
    // A recipe's or skill's form is not a routine's: it goes in `pagePieceForm` (see automationView).
    return {
      form: f.success ? f.data : null, at: p.at,
      ...(p.replaces ? { replaces: p.replaces } : {}), ...(p.handled ? { handled: p.handled } : {}),
      ...(p.appliedFrom ? { appliedFrom: p.appliedFrom } : {}), ...(p.touched ? { touched: p.touched } : {}), ...(p.declined ? { declined: p.declined } : {}),
      // The proposal kept as applied sends or publishes something: the page greys out «Probar» for it
      // (its order itself never goes to the page).
      ...(p.appliedFrom && p.applied?.id === p.appliedFrom && p.applied.draft.sends === true ? { appliedSends: true as const } : {}),
    };
  };
  /** A short hash of a recipe's or skill's form: whether the tab's form still is the one loaded. */
  const formHash = (f: unknown): string => createHash('sha256').update(JSON.stringify(f ?? null)).digest('hex').slice(0, 16);
  /** The form a recipe or skill draft holds, as the tab edits it: its page's when kept, else the last sent. */
  const pieceFormOf = (raw: unknown) => { const f = PieceForm.safeParse(raw); return f.success ? f.data : null; };
  /** A recipe's or skill's part of the tab's view: its form, proposal and the piece it changes. */
  const pieceViewOf = async (draft: BuilderLink | null | undefined): Promise<Partial<NonNullable<AutomationView['draft']>>> => {
    if (!draft) return {};
    const out: Partial<NonNullable<AutomationView['draft']>> = {};
    if (draft.kind !== 'routine') out.pieceForm = pieceFormOf(draft.form);
    if (draft.page && PieceForm.safeParse(draft.page.form).success) out.pagePieceForm = pieceFormOf(draft.page.form);
    if (draft.pieceProposal) out.pieceProposal = draft.pieceProposal;
    // The pieces of «Tuya» its proposals named, to read only: the page says «Guardar» over one of them,
    // and the server alone keeps their fingerprints.
    if (draft.piecesOffered?.length) out.pieceOffers = draft.piecesOffered.map((o) => ({ name: o.name, kind: o.kind }));
    if (draft.piece) {
      out.pieceName = draft.piece.name;
      // What it was when the change loaded it: the page says a conversion from this, never from its own lists.
      const was = draft.piece.kind ?? (await library.editView(draft.piece.name).catch(() => null))?.kind;
      if (was) out.pieceKind = was;
      // Saved from elsewhere since it was loaded (or removed): never undone in silence.
      const now = await library.pieceEtag(draft.piece.name).catch(() => null);
      if (now !== draft.piece.etag) {
        const held = draft.page && PieceForm.safeParse(draft.page.form).success ? draft.page.form : draft.form;
        out.pieceChanged = { edited: !!draft.piece.loaded && formHash(held) !== draft.piece.loaded };
      }
    }
    return out;
  };
  /**
   * The orders a trial was allowed once, each with whether it has a rule now. What counts is the rule
   * itself, not the mark taken when it was saved: that one can be gone — «Deshacer» of the toast, or
   * Ajustes › Permisos — and the order is offered again. A trial whose session is gone keeps its mark.
   */
  const trialRulesView = (trial: { id: string; sessionId?: string }): TrialRule[] => {
    const list = trialRules.list(trial.id);
    const s = trial.sessionId ? sessions.view(trial.sessionId)?.summary : null;
    if (!s) return list;
    return list.map((r) => {
      const saved = rules.has(s.projectPath, r.rule, s.assistant) ? 'exact' as const
        : rules.hasArgsForRule(s.projectPath, r.rule, s.assistant) ? 'args' as const : undefined;
      return { ...r, saved };
    });
  };
  const automationView = async (sessionId: string): Promise<AutomationView | null> => {
    const summary = sessions.view(sessionId)?.summary;
    if (!summary) return null;
    const found = builders.automationFor(sessionId);
    const draft = found?.draft;
    const form = draft?.form ? BuilderMessageForm.safeParse(draft.form) : null;
    const routinesNow = routines.view().routines;
    const pieces = await pieceViewOf(draft);
    // «Tuya» as it is now, read only when this session made a recipe or skill (the cache may be a moment behind).
    const madePieces = (found?.creations ?? []).some((l) => l.key.startsWith('l-'));
    const tuya = new Map(madePieces ? (await library.layerPieces().catch(() => [])).filter((p) => p.kind === 'skill').map((p) => [p.name, { recipe: p.recipe, ...(p.title ? { title: p.title } : {}) }] as const) : []);
    // A change whose routine was saved from elsewhere since: never undone in silence.
    const savedId = (draft?.saved as { id?: unknown } | undefined)?.id;
    const changed = typeof savedId === 'string' ? routinesNow.find((r) => r.id === savedId) : undefined;
    const tr = makeT(getLang());
    const moved = !!changed && diffRoutine(draft!.saved, routineSnapshot(changed), tr).length > 0;
    const f = (draft?.form ?? {}) as Record<string, unknown>;
    const asSnapshot = {
      name: f.name, prompt: f.prompt ?? null, schedule: f.schedule, notify: f.notify, missed: f.missed, model: f.model ?? null,
      effort: f.effort ?? null, permissionMode: f.permissionMode ?? null, where: f.where ?? 'main', assistant: f.assistant ?? null, recipe: f.recipe ?? null,
    };
    return {
      sessionId,
      draft: draft ? {
        id: draft.key,
        form: form?.success ? form.data : null,
        proposal: draft.proposal ? { id: draft.proposal.id, draft: draft.proposal.draft, at: draft.proposal.at } : null,
        savedAt: draft.savedAt ?? null,
        // Where a script trial's log is kept stays on the server: the page reads it through its route.
        // The orders it let through once go with it, so its card can offer them as rules.
        trials: draft.trials.map(({ logPath: _logPath, ...t }) => {
          const list = trialRulesView(t);
          return { ...t, ...(list.length ? { rules: list } : {}) };
        }),
        ...(typeof savedId === 'string' ? { routineId: savedId } : {}),
        ...(moved ? { routineChanged: { edited: !!draft.form && diffRoutine(draft.saved, asSnapshot, tr).length > 0 } } : {}),
        ...(draft.page ? { page: pageOf(draft.page) } : {}),
        kind: draft.kind,
        ...pieces,
      } : null,
      creations: (found?.creations ?? []).map((l) => {
        const id = l.key.slice(2);
        if (l.key.startsWith('l-')) return creationOfPiece(l, tuya.get(id));
        const routine = routinesNow.find((r) => r.id === id);
        const savedName = (l.saved as { name?: unknown } | undefined)?.name;
        return {
          kind: 'routine' as const,
          id,
          name: routine?.name ?? (typeof savedName === 'string' ? savedName : ''),
          ...(routine ? {} : { missing: true as const }),
        };
      }),
    };
  };

  /** Each kind follows its module: Rutinas, Recetas, Biblioteca (skills). */
  const moduleOfKind = (kind: AutomationKind) => (kind === 'routine' ? 'routines' : kind === 'recipe' ? 'recipes' : 'library');
  const kindOn = (kind: AutomationKind): boolean => modules.on(moduleOfKind(kind));
  /**
   * The draft becomes one of another kind (the person switched; the page asked before). What it was
   * changing goes. What its proposals offered stays only for the kind it becomes (the proposal the
   * person is applying may be one of them); a save still goes over a piece only as its own kind. Its
   * trials go too. A draft that holds something of a kind whose module is off is left as it is: like
   * «Descartar», nothing of it is undone while its module is off.
   */
  const switchKind = async (d: BuilderLink, kind: AutomationKind): Promise<BuilderLink> => {
    if (!kindOn(d.kind) && draftHolds(d)) throw new ModuleDisabled(moduleOfKind(d.kind));
    for (const trial of d.trials) await letTrialGo(trial).catch((e: unknown) => console.error('automation: a trial of the other kind was not let go:', e));
    const pageFits = !!d.page && (kind === 'routine' ? BuilderMessageForm.safeParse(d.page.form).success : PieceForm.safeParse(d.page.form).success);
    const offers = (d.piecesOffered ?? []).filter((o) => o.kind === kind);
    // A recipe turned into a skill, or a skill into a recipe (the person switched the kind in its form):
    // still the change of that piece of «Tuya», saved over it with its fingerprint, as the Library's
    // editor converted it. Any other switch leaves the piece behind.
    const converting = !!d.piece && d.kind !== 'routine' && kind !== 'routine';
    return (await builders.patch(d.key, {
      kind, form: undefined, saved: undefined, ...(converting ? {} : { piece: undefined }), formUnsent: undefined, trials: [],
      ...(kind === 'routine' ? { piecesOffered: undefined } : { replacesOffered: undefined, piecesOffered: offers.length ? offers : undefined }),
      ...(pageFits ? {} : { page: undefined }),
    })) ?? d;
  };
  /** A session's tab changed: its view, and its summary (the cards mark an open draft). */
  const publishAutomation = async (sessionId: string): Promise<void> => {
    const view = await automationView(sessionId);
    if (view) hub.publish('automation', { sessionId, view });
    const summary = sessions.view(sessionId)?.summary;
    if (summary) hub.publish('session', summary);
  };
  /** Whether a session's draft holds something a replacement would lose: a form, a proposal or trials. */
  // What the person typed in the tab (`page`) counts too: a replacement would lose it.
  const draftHolds = (d: { form?: unknown; page?: { form?: unknown }; proposal?: unknown; pieceProposal?: unknown; piece?: unknown; trials: unknown[] }): boolean => !!d.form || !!d.page?.form || !!d.proposal || !!d.pieceProposal || !!d.piece || d.trials.length > 0;
  /** The name a draft goes by, to name it when asking before replacing it. */
  const draftName = (d: { form?: unknown; page?: { form?: unknown }; proposal?: { draft: { name?: string } }; pieceProposal?: { draft: { name: string } }; piece?: { name: string }; saved?: unknown }): string => {
    const typed = (d.page?.form as { name?: unknown } | undefined)?.name;
    if (typeof typed === 'string' && typed.trim()) return typed.trim();
    const form = (d.form as { name?: unknown } | undefined)?.name;
    const saved = (d.saved as { name?: unknown } | undefined)?.name;
    return (typeof form === 'string' && form.trim()) || d.proposal?.draft.name?.trim() || d.pieceProposal?.draft.name.trim() || d.piece?.name || (typeof saved === 'string' ? saved : '');
  };
  /**
   * Whether a draft is a change of this element: the routine it saves or replaces, or the piece its
   * form, its page or a proposal names. An empty draft names none.
   */
  const draftNames = (d: BuilderLink, x: AutomationElement): boolean => {
    const saved = d.saved as { id?: unknown } | undefined;
    const page = d.page as { replaces?: unknown; form?: { name?: unknown } } | undefined;
    const form = d.form as { name?: unknown } | undefined;
    const proposal = d.proposal as { draft?: { replaces?: unknown } } | undefined;
    if (x.kind === 'routine') return saved?.id === x.id || page?.replaces === x.id || proposal?.draft?.replaces === x.id;
    return d.piece?.name === x.name || form?.name === x.name || page?.form?.name === x.name || d.pieceProposal?.draft.name === x.name;
  };
  return { inBuilderQueue, publishAutomation, kindOn, moduleOfKind, switchKind, appliedProposalOf, appliedRoutineProposal, routineSnapshot, runBuilderSave, automationView, draftHolds, draftName, draftNames, formHash, publishLinkOf, savedDrafts };
}
