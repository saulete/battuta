import type { z } from 'zod';
import { HttpError } from '../../server/http.ts';
import { ModuleDisabled } from '../../server/routes/modules.ts';
import type { BuilderLink, Builders } from '../../core/builders.ts';
import { AcceptChoiceSchema, DraftSchema, NEW_ROUTINE_NOTIFY, type Routine, type Routines } from '../../core/routines.ts';
import { isDirectory } from '../../system/fsinfo.ts';
import { firstReadyAssistant, savedAssistant } from '../../shared/assistants.ts';
import { hasAutomation } from '../../shared/automation-place.ts';
import { makeT, type Lang } from '../../shared/i18n/t.ts';
import type { BuilderTryInput } from '../../server/routes/automations.ts';
import type { SessionManager } from '../../core/sessions.ts';
import type { StartSettings } from '../settings.ts';
import type { createTrust } from '../trust.ts';
import type { createDeliverables } from '../deliverables.ts';
import type { createAutomation } from './index.ts';
import type { createAutomationView } from './view.ts';
import type { createTrials } from './trials.ts';

export type RoutineChangeDeps =
  Pick<StartSettings, 'modules' | 'assertBypassAllowed'>
  & Pick<Awaited<ReturnType<typeof createTrust>>, 'trustGate'>
  & Pick<ReturnType<typeof createDeliverables>, 'asSessionError'>
  & Pick<ReturnType<typeof createAutomation>, 'letTrialGo'>
  & Pick<ReturnType<typeof createAutomationView>, 'inBuilderQueue' | 'publishAutomation' | 'kindOn' | 'moduleOfKind' | 'routineSnapshot' | 'draftHolds' | 'draftName'>
  & {
    builders: Builders;
    routines: Routines;
    sessions: SessionManager;
    getLang: () => Lang;
    /** The assistants ready now: a new session with none chosen opens with the first of them. */
    readiness: () => { ready: Parameters<typeof firstReadyAssistant>[0] };
    /** Whether a routine may never work in this folder (a forbidden place). */
    routinePlaceForbidden: (projectPath: string) => Promise<boolean>;
    /** The tab's «Probar», built after this: read at each call. */
    runBuilderTry: ReturnType<typeof createTrials>['runBuilderTry'];
  };

/**
 * The change of a saved routine from the «Automatizar» tab (spec 6): «Editar» opens it in the
 * session that made it, or in a new one that waits; «Probar ahora una vez» on a proposal's card tries
 * it in this session's draft.
 */
export function createRoutineChange(d: RoutineChangeDeps) {
  const {
    builders, modules, routines, sessions, getLang, readiness, routinePlaceForbidden, trustGate, asSessionError, assertBypassAllowed,
    letTrialGo, inBuilderQueue, publishAutomation, kindOn, moduleOfKind, routineSnapshot, draftHolds, draftName, runBuilderTry,
  } = d;
  /** The form a saved routine shows in the tab, to start a change from it. */
  const routineFormOf = (r: Routine) => ({
    projectPath: r.projectPath, name: r.name,
    kind: r.kind === 'script' ? 'script' : r.recipe ? 'recipe' : 'text',
    ...(r.prompt ? { prompt: r.prompt } : {}),
    ...(r.recipe ? { recipe: r.recipe } : {}),
    ...(r.command ? { command: r.command } : {}),
    schedule: r.schedule, notify: r.notify, missed: r.missed,
    ...(r.model ? { model: r.model } : {}), ...(r.effort ? { effort: r.effort } : {}),
    ...(r.permissionMode ? { permissionMode: r.permissionMode } : {}),
    where: r.where ?? 'main', ...(r.assistant ? { assistant: r.assistant } : {}),
  });
  /**
   * The session a routine's change would reuse: the one that made it, or one where its change is
   * already open. None: a new one that waits for the person's first message (nothing spent).
   */
  const changeSessionOf = (id: string): string | undefined => {
    const old = builders.get(`r-${id}`);
    // A change already open in a normal session (its draft carries the routine's id) reuses it.
    const changing = builders.all().find((l) => l.sessionId && (l.saved as { id?: unknown } | undefined)?.id === id);
    return (old?.sessionId && sessions.view(old.sessionId) ? old.sessionId : undefined)
      ?? (changing?.sessionId && sessions.view(changing.sessionId) ? changing.sessionId : undefined);
  };
  /**
   * «Editar» of a routine: the session that made it, with the routine's form in its draft; or, when
   * there is none, a new session in the routine's project that waits for the person's first message.
   * Nothing is spent either way; the person's next message carries the form whole. A different draft
   * open there is never overwritten unasked: 409 `draft-open` names both, and `replace` (the page's
   * «sí») replaces it, its proposal and its trials with it.
   */
  const automationChange = async (id: string, o: { replace?: boolean; reload?: boolean; folderTrust?: 'without' } = {}): Promise<{ sessionId: string; continued?: true }> => {
    if (!modules.on('routines')) throw new ModuleDisabled('routines');
    if (!builders.isSupported()) throw new HttpError(409, 'automation-unread');
    const r = routines.view().routines.find((x) => x.id === id);
    if (!r) throw new HttpError(404, 'not-found');
    // A routine with steps is changed by its own session (wiring/flow-sessions.ts), with the flow,
    // its runs and `replaces`: never the form of an AI routine, which has no flows.
    if (r.kind === 'flow') throw new HttpError(409, 'flow-change');
    // One «Editar» of this routine at a time (two tabs, two people, a double click): the second finds
    // the session the first opened, never a second one.
    return inBuilderQueue(`edit:r-${id}`, () => automationChangeOnce(r, o));
  };
  const automationChangeOnce = async (r: Routine, o: { replace?: boolean; reload?: boolean; folderTrust?: 'without' }): Promise<{ sessionId: string; continued?: true }> => {
    const id = r.id;
    const reuse = changeSessionOf(id);
    const tr = makeT(getLang());
    const form = routineFormOf(r);
    const refuseOpen = (d: BuilderLink | undefined) => {
      if (d && (d.saved as { id?: unknown } | undefined)?.id !== r.id && draftHolds(d) && !o.replace) {
        throw new HttpError(409, 'draft-open', { mine: draftName(d) || tr('builder.automate.untitled'), theirs: r.name });
      }
    };
    let sessionId = reuse;
    // Asked before anything is opened or written.
    if (reuse) refuseOpen(builders.draftFor(reuse));
    if (!sessionId) {
      // Its folder gone or in a forbidden place: no session can open there (nor can the routine run).
      // Said with the folder and the kind, so the page tells what to do and offers a new one elsewhere.
      const out = await routinePlaceForbidden(r.projectPath) ? 'forbidden' : !(await isDirectory(r.projectPath)) ? 'gone' : null;
      if (out) throw new HttpError(409, 'routine-folder', { reason: out, path: r.projectPath, kind: r.kind });
      // A new session that waits for the person's first message: nothing starts and nothing is spent.
      await trustGate(r.projectPath, r.assistant ?? firstReadyAssistant(readiness().ready), o.folderTrust);
      sessionId = await sessions.createWaiting({
        cwd: r.projectPath, permissionMode: 'default',
        ...(r.assistant ? { assistant: r.assistant } : {}), name: tr('routine.changeSessionName', { name: r.name }),
      }).catch(asSessionError);
    }
    const sid = sessionId;
    const key = builders.draftFor(sid)?.key ?? (await builders.ensureDraft(sid, r.projectPath)).key;
    let same = false;
    await inBuilderQueue(key, async () => {
      // Read again inside: a message, a proposal or a discard may have changed it while this waited.
      const cur = builders.draftFor(sid) ?? await builders.ensureDraft(sid, r.projectPath);
      same = (cur.saved as { id?: unknown } | undefined)?.id === r.id;
      // The same change continues as it is: what the person did in it stays, unless the page asks to
      // reload it from the routine (saved from elsewhere since: the page's «Recargar»).
      if (same && !o.reload) return;
      refuseOpen(cur);
      for (const trial of cur.trials) await letTrialGo(trial).catch((e: unknown) => console.error('automation: a trial of the replaced draft was not let go:', e));
      // The id inside `saved` is what tells a save of this draft to replace that routine, not make another.
      await builders.patch(cur.key, {
        form, saved: { ...routineSnapshot(r), id: r.id }, savedAt: Date.now(), proposal: undefined, trials: [],
        // The routine is what the tab shows now: the old form and offers go with the old draft, and so
        // does a recipe's or skill's change it held (a save of it must never go over that piece).
        page: undefined, replacesOffered: undefined,
        kind: 'routine', piece: undefined, piecesOffered: undefined, pieceProposal: undefined,
        // The session has not seen the form: the person's next message carries it whole.
        formUnsent: true,
      });
    });
    // The chat gets the row of what is being changed, without spending a turn (kept across a restart
    // while the session waits for its first message).
    if (!same) sessions.noteChangeRow(sid, tr('routine.changePrompt', { name: r.name }));
    await publishAutomation(sid);
    // `continued`: the same change was already open there; the page keeps what is being typed.
    return { sessionId: sid, ...(same && !o.reload ? { continued: true as const } : {}) };
  };

  /**
   * «Probar ahora una vez» on a proposal's card in the chat: the proposal, as the card left it, goes
   * into this session's «Automatizar» draft and is tried there as the tab tries (`runBuilderTry`: the
   * folder's trust, the place, the assistant and model, permissions). Nothing moves until the trial
   * starts: a refusal, a «no» to replacing another draft, or a failed start leaves the proposal waiting
   * as it was. A session without the tab gets no loose trial: 409 `automation-unavailable`.
   */
  const automationTryProposal = async (pid: string, input: z.infer<typeof AcceptChoiceSchema> & { replace?: boolean; folderTrust?: 'without' }): Promise<{ sessionId: string; trialId: string }> => {
    if (!modules.on('routines')) throw new ModuleDisabled('routines');
    const p = routines.proposal(pid);
    if (!p) throw new HttpError(404, 'not-found');
    if (p.draft.kind !== 'ai') throw new HttpError(409, 'not-ai');
    const { replace, folderTrust, ...choice } = input;
    // What the card changed is checked first: a refused edit is the same 400 anywhere.
    let e: ReturnType<typeof routines.edited>;
    try { e = routines.edited(p.draft, choice); } catch (x) { throw new HttpError(400, x instanceof Error ? x.message : 'invalid'); }
    // The safety refusals come first, in any session: skipping permissions while it is off, and a
    // place a routine may never work in (the trial would open a session there).
    assertBypassAllowed(routines.settingsOf(p, choice).permissionMode);
    if (await routinePlaceForbidden(p.projectPath)) throw new HttpError(400, 'forbidden');
    if (!builders.isSupported()) throw new HttpError(409, 'automation-unread');
    const summary = sessions.view(p.sessionId)?.summary;
    // A change of a routine this Battuta does not know (why it waits here) has no draft to go to.
    if (!summary || !hasAutomation(summary) || summary.status !== 'open' || p.draft.replaces) {
      throw new HttpError(409, 'automation-unavailable');
    }
    const run = routines.settingsOf(p, choice);
    const recipe = p.draft.recipe ? { ...p.draft.recipe, ...(choice.recipe ?? {}) } : undefined;
    const notify = choice.notify ?? p.draft.notify ?? NEW_ROUTINE_NOTIFY;
    const missed = choice.missed ?? p.draft.missed ?? 'once';
    // What the tab shows and what is tried: the proposal as the card left it.
    const draft = {
      ...p.draft, name: e.name, schedule: e.schedule, notify, missed, where: run.where,
      ...(recipe ? { recipe } : { prompt: e.prompt ?? p.draft.prompt }),
      model: run.model, effort: run.effort, permissionMode: run.permissionMode, assistant: run.assistant,
    };
    const form: BuilderTryInput['form'] = {
      projectPath: p.projectPath, name: e.name, schedule: e.schedule, kind: recipe ? 'recipe' : 'text', notify, missed,
      ...(recipe ? { recipe } : { prompt: e.prompt ?? p.draft.prompt ?? '' }),
      ...(run.model ? { model: run.model } : {}), ...(run.effort ? { effort: run.effort } : {}),
      ...(run.permissionMode ? { permissionMode: run.permissionMode } : {}), where: run.where ?? 'main',
      // Claude Code when it names none, as the routine would run: never the first assistant ready.
      assistant: savedAssistant(run.assistant),
    };
    const pageChoice = {
      ...(run.assistant ? { assistant: run.assistant } : {}), ...(run.model ? { model: run.model } : {}), ...(run.effort ? { effort: run.effort } : {}),
      ...(run.permissionMode ? { permissionMode: run.permissionMode } : {}), where: run.where ?? 'main', notify, missed,
    };
    const tr = makeT(getLang());
    const refuseOpen = (d: BuilderLink | undefined) => {
      if (d && d.proposal?.id !== pid && draftHolds(d) && !replace) {
        throw new HttpError(409, 'draft-open', { mine: draftName(d) || tr('builder.automate.untitled'), theirs: e.name });
      }
    };
    // Asked before anything is opened or written.
    refuseOpen(builders.draftFor(p.sessionId));
    const key = (builders.draftFor(p.sessionId) ?? await builders.ensureDraft(p.sessionId, p.projectPath)).key;
    const out = await inBuilderQueue(key, async () => {
      // Read again inside: a message, a proposal, a discard or another try of this same proposal (a
      // second click, another tab) may have changed it while this waited. Tried once: it is gone.
      if (!routines.proposal(pid)) throw new HttpError(409, 'proposal-gone');
      const cur = builders.draftFor(p.sessionId);
      if (!cur || cur.key !== key) throw new HttpError(409, 'draft-moved');
      refuseOpen(cur);
      // A recipe or skill draft whose module is off is not replaced from here either.
      if (draftHolds(cur) && cur.kind !== 'routine' && !kindOn(cur.kind)) throw new ModuleDisabled(moduleOfKind(cur.kind));
      // The trial first, on the draft as it is: until it has started nothing is written, so a refusal,
      // a failed start or a cut leaves the draft and the proposal exactly as they were.
      let trial: { trialId: string; sessionId: string };
      try {
        trial = await runBuilderTry(key, { form, choice: pageChoice, ...(folderTrust ? { folderTrust } : {}) });
      } catch (x) {
        // A draft made only for this try, still empty, goes again.
        const now = builders.draftFor(p.sessionId);
        if (now && !draftHolds(now)) await builders.remove(now.key).catch((y: unknown) => console.error('automation: an empty draft for a card\'s trial was not let go:', y));
        throw x;
      }
      // Now the proposal is the draft's, with this trial alone; the old draft's trials go.
      const old = cur.trials.filter((x) => x.id !== trial.trialId);
      await builders.patch(key, {
        form: undefined, page: undefined, saved: undefined, savedAt: Date.now(), proposal: undefined,
        trials: (builders.get(key)?.trials ?? []).filter((x) => x.id === trial.trialId),
        replacesOffered: undefined, kind: 'routine', piece: undefined, piecesOffered: undefined, pieceProposal: undefined,
      });
      await builders.setProposal(key, { id: pid, draft: DraftSchema.parse(draft), at: Date.now() });
      // No longer waiting for a yes elsewhere (inside the queue: a second try finds it gone).
      await routines.discard(pid).catch((x: unknown) => console.error('automation: the proposal tried in the tab stayed pending:', x));
      for (const t of old) await letTrialGo(t).catch((y: unknown) => console.error('automation: a trial of the replaced draft was not let go:', y));
      return trial;
    });
    await publishAutomation(p.sessionId);
    return { sessionId: p.sessionId, trialId: out.trialId };
  };
  return { automationChange, automationTryProposal };
}
