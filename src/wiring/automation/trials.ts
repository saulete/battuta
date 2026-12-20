import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { HttpError, invalidFields } from '../../server/http.ts';
import { ModuleDisabled } from '../../server/routes/modules.ts';
import { BUILDER_TRIAL_ASK_MS, type BuilderTrial, type Builders } from '../../core/builders.ts';
import { PageDraftSchema, PageChoiceSchema, type Routine, type Routines } from '../../core/routines.ts';
import { aiRunOptions, changeAssistant } from '../../core/routine-run.ts';
import { RecipeError } from '../../core/recipes.ts';
import { runResults, saidOf, shortSaid } from '../../core/run-results.ts';
import { forbiddenPlace } from '../../system/changed-files.ts';
import { listNames, removeFile } from '../../system/store.ts';
import { readTail } from '../../system/tail.ts';
import { runScript } from '../../system/run-script.ts';
import { LEGACY_ASSISTANT, savedAssistant, type AssistantId } from '../../shared/assistants.ts';
import { makeT, type Lang } from '../../shared/i18n/t.ts';
import { TRIAL_OPEN, TRIAL_CLOSE } from '../../shared/builder-text.ts';
import type { SessionSummary } from '../../shared/api.ts';
import type { LevelId } from '../../shared/levels.ts';
import type { BuilderTryInput } from '../../server/routes/automations.ts';
import type { SessionManager } from '../../core/sessions.ts';
import type { Paths } from '../../system/paths.ts';
import type { AppOptions } from '../../wiring.ts';
import type { StartSettings } from '../settings.ts';
import type { createLibrary } from '../library.ts';
import type { createTrust } from '../trust.ts';
import type { createDeliverables } from '../deliverables.ts';
import type { createAutomation } from './index.ts';
import type { AutomationViewDeps, createAutomationView } from './view.ts';
import type { TrialRules } from '../../core/trial-rules.ts';
import type { PermissionRules } from '../../core/permissions.ts';
import { argsRuleOf, exactOfferable, shellCommandOf } from '../../shared/command-rule.ts';

export type TrialsDeps =
  Pick<StartSettings, 'forbidden' | 'modules' | 'assertBypassAllowed'>
  & Pick<Awaited<ReturnType<typeof createLibrary>>, 'recipes'>
  & Pick<Awaited<ReturnType<typeof createTrust>>, 'trustGate'>
  & Pick<ReturnType<typeof createDeliverables>, 'asSessionError'>
  & Pick<ReturnType<typeof createAutomation>, 'scriptTrials' | 'interruptedTrials' | 'scriptTrialRuns' | 'scriptTrialRunOf' | 'builderEvictOrThrow'>
  & Pick<ReturnType<typeof createAutomationView>, 'inBuilderQueue' | 'publishLinkOf' | 'appliedRoutineProposal' | 'savedDrafts' | 'kindOn' | 'moduleOfKind'>
  & Pick<AutomationViewDeps, 'checkRoutinePlace' | 'pageAssistant'>
  & {
    opts: Pick<AppOptions, 'trialAskMs' | 'scriptTrialLimitMs'>;
    /** Whether Battuta is closing: read at each step, never kept. */
    shuttingDown: () => boolean;
    builders: Builders;
    sessions: SessionManager;
    routines: Routines;
    paths: Paths;
    getLang: () => Lang;
    /** A new worktree for one run, in the project's repository. */
    newRunWorktree: (projectPath: string, name: string) => Promise<string>;
    runWorktreeName: (routineName: string, runId: string) => string;
    /** What follows a run's end in its folder: its worktree let go, the parked ones refreshed. */
    afterClose: (record: { cwd: string; projectPath: string }, waitParked?: boolean) => Promise<void>;
    /** A routine script's environment: the person's whole one, shared by its runs and its trials. */
    routineScriptEnv: () => Promise<Parameters<typeof runScript>[3]>;
    /** The refusal code when a routine's assistant cannot run this model, or null when it can. */
    routinesFit: (assistant: string, model: string | undefined) => string | null;
    defaultModelFor: (assistant: AssistantId, level?: LevelId) => string | undefined;
    /** The orders each trial was allowed once, and where a rule is saved. */
    trialRules: TrialRules;
    rules: PermissionRules;
  };

/**
 * «Probar» in the «Automatizar» tab (spec 6, D8): a draft's trial, an AI one in its own session or a
 * script run by the server, its timers, the result the session gets back as data, «Cancelar» and
 * its log. The hooks the session manager calls (a trial's summary, a permission denied) are handed
 * back for createApp to set.
 */
export function createTrials(d: TrialsDeps) {
  const {
    opts, shuttingDown, builders, inBuilderQueue, sessions, publishLinkOf, getLang, forbidden, routines, appliedRoutineProposal, savedDrafts, modules, checkRoutinePlace,
    scriptTrials, newRunWorktree, runWorktreeName, afterClose, paths, routineScriptEnv, interruptedTrials, scriptTrialRuns, scriptTrialRunOf, pageAssistant, assertBypassAllowed, routinesFit, trustGate,
    recipes, defaultModelFor, asSessionError, builderEvictOrThrow, kindOn, moduleOfKind, trialRules, rules,
  } = d;
  /**
   * What the session gets back from a trial: data, never instructions (D8). Its marks are the shared
   * ones the page recognizes (`shared/builder-text.ts`).
   */
  const neutral = (x: string) => x.split(TRIAL_OPEN).join('[marca]').split(TRIAL_CLOSE).join('[marca]');
  // One timer per trial waiting for a permission: after the cap it is cut, never held for ever.
  // The id is the whole key: saving a draft moves the link and the timer must still find the trial.
  const trialAskMs = opts.trialAskMs ?? BUILDER_TRIAL_ASK_MS;
  const trialTimers = new Map<string, ReturnType<typeof setTimeout>>();
  const clearTrialTimer = (trialId: string): void => {
    const timer = trialTimers.get(trialId);
    if (timer) clearTimeout(timer);
    trialTimers.delete(trialId);
  };
  const expireTrial = async (trialId: string): Promise<void> => {
    if (shuttingDown()) return;
    const found = builders.trialById(trialId);
    if (!found) return;
    await inBuilderQueue(found.key, async () => {
      if (shuttingDown()) return;
      const cur = builders.trialById(trialId);
      if (!cur) return;
      const { key, trial } = cur;
      if (trial.endedAt || trial.status !== 'asked') return;
      const end = Date.now();
      if (!(await builders.beginTrialEnd(key, trialId, end))) return;
      await builders.finishTrial(key, trialId, { status: 'interrupted', endedAt: end, durationMs: Math.max(0, end - trial.startedAt), error: 'asked-timeout' });
      clearTrialTimer(trialId);
      await markTrialView(key);
      const s = trial.sessionId ? sessions.view(trial.sessionId)?.summary : null;
      if (s?.status === 'open') await sessions.close(trial.sessionId!).catch((e: unknown) => console.error('builder: the timed trial was not closed:', e));
      await sendTrialResult(key, trialId, true);
    });
  };
  const armTrialTimer = (trial: BuilderTrial): void => {
    clearTrialTimer(trial.id);
    if (shuttingDown() || trial.endedAt || trial.status !== 'asked') return;
    const at = trial.askedAt ?? Date.now();
    const delay = Math.max(0, at + trialAskMs - Date.now());
    const timer = setTimeout(() => {
      trialTimers.delete(trial.id);
      void expireTrial(trial.id).catch((e: unknown) => console.error('builder trial:', e));
    }, delay);
    (timer as { unref?: () => void }).unref?.();
    trialTimers.set(trial.id, timer);
  };
  const markTrialView = async (key: string): Promise<void> => {
    // A trial of a session's draft is the tab's: its event is `automation`.
    await publishLinkOf(key);
  };
  const sendTrialResult = async (key: string, trialId: string, queued = false): Promise<void> => {
    const link = builders.get(key);
    const trial = link?.trials.find((t) => t.id === trialId);
    if (!link?.sessionId || !trial) return;
    const summary = sessions.view(link.sessionId)?.summary;
    // A closed or archived chat is not opened again to read a result: nothing is queued for it.
    if (!summary || summary.status !== 'open' || summary.state === 'closed') return;
    const deliver = async () => {
      const now = builders.get(key)?.trials.find((t) => t.id === trialId);
      const chat = sessions.view(link.sessionId!)?.summary;
      if (!now || !chat || chat.status !== 'open' || chat.state === 'closed') return;
      const tr = makeT(getLang());
      const text = [
        tr('builder.prompt.trialIntro'),
        TRIAL_OPEN,
        `estado: ${now.status}`,
        ...(now.kind === 'script' && now.exitCode !== undefined ? [`código de salida: ${now.exitCode === null ? 'ninguno (parado)' : now.exitCode}`] : []),
        ...(now.error === 'timeout' ? ['se paró al agotar su tiempo'] : []),
        ...(now.error === 'refused' ? ['el modelo no quiso responder'] : []),
        ...(now.said ? [`dijo: ${neutral(now.said)}`] : []),
        ...(now.files?.length ? [`dejó: ${now.files.map((f) => neutral(f.path)).join(', ')}`] : []),
        TRIAL_CLOSE,
      ].join('\n');
      // «Al acabar» always: decided before an await, «now» could cut a turn that starts meanwhile; with the session quiet it goes at once.
      await sessions.send(link.sessionId!, text, 'after', undefined, { battuta: true })
        .catch((e: unknown) => console.error('builder: the trial result did not reach its chat:', e));
    };
    // A caller already inside the key's queue (a try that ended before it was written) delivers now:
    // asking for the queue again would wait on itself.
    if (queued) await deliver(); else await inBuilderQueue(key, deliver);
  };
  /** The end of a trial: what it said and left, the session closed, and the chat told if it went wrong. */
  const followTrial = async (s: SessionSummary, queued = false): Promise<void> => {
    // The link may have moved (a draft saved while it ran): the session is what identifies the trial.
    const found = builders.trialBySession(s.id);
    if (!found) return;
    const key = found.key;
    const trial = found.trial;
    if (trial.endedAt || trial.ending) return;
    if (shuttingDown()) {
      clearTrialTimer(trial.id);
      await builders.finishTrial(key, trial.id, { status: 'interrupted', endedAt: Date.now(), durationMs: Date.now() - trial.startedAt });
      if (s.status === 'open') await sessions.close(s.id).catch(() => {});
      return;
    }
    if (s.state === 'requires_action') {
      if (trial.status === 'running') {
        const link = await builders.patchTrial(key, s.id, { status: 'asked', askedAt: Date.now() });
        const now = link?.trials.find((t) => t.id === trial.id);
        if (now) armTrialTimer(now);
        await markTrialView(key);
      }
      return;
    }
    if (s.state === 'running' || s.state === 'starting') {
      if (trial.status === 'asked') {
        clearTrialTimer(trial.id);
        await builders.patchTrial(key, s.id, { status: 'running', askedAt: undefined });
        await markTrialView(key);
      }
      return;
    }
    const failedStart = !!s.startError || !!s.startup?.code;
    const finished = failedStart || ((s.state === 'idle' || s.state === 'dormant') && s.lastTurnOk !== null);
    const end = Date.now();
    if (!finished) {
      // Closed from outside without an ending of its turn: cut, not running. The chat hears it.
      if (s.status !== 'open') {
        if (!(await builders.beginTrialEnd(key, trial.id, end))) return;
        clearTrialTimer(trial.id);
        await builders.finishTrial(key, trial.id, { status: 'interrupted', endedAt: end, durationMs: Math.max(0, end - trial.startedAt) });
        await markTrialView(key);
        await sendTrialResult(key, trial.id, queued);
      }
      return;
    }
    // One ending per trial: taken before the result is looked at, so a second event does nothing.
    if (!(await builders.beginTrialEnd(key, trial.id, end))) return;
    clearTrialTimer(trial.id);
    const said = shortSaid(s.lastText);
    const look = await runResults({ cwd: trial.cwd, start: trial.startedAt, end, text: s.lastText ?? '', forbidden }).catch(() => null);
    const status = failedStart || s.lastTurnOk === false ? 'failed' as const : 'ok' as const;
    await builders.finishTrial(key, trial.id, {
      status, endedAt: end, durationMs: end - trial.startedAt,
      ...(said ? { said } : {}),
      ...(look?.files?.length ? { files: look.files } : {}),
      // The model declined to answer: failed (not done), said in its own words on the card.
      ...(s.lastTurnRefused ? { error: 'refused' } : s.startError ? { error: s.startError } : s.startup?.code ? { error: s.startup.code } : {}),
    });
    await markTrialView(key);
    if (s.status === 'open') {
      await sessions.close(s.id).catch((e: unknown) => console.error('builder: the trial session was not closed:', e));
      if (sessions.view(s.id)?.summary.status === 'open') await builders.markTrialOpen(key, trial.id, true).catch(() => {});
    }
    // Read again: a denial may have come while the result was being looked at.
    const after = builders.get(key)?.trials.find((t) => t.id === trial.id);
    if (status === 'failed' || after?.status === 'denied') await sendTrialResult(key, trial.id, queued);
  };
  const trialEvent = (s: SessionSummary): void => { void followTrial(s).catch((e: unknown) => console.error('builder trial:', e)); };
  const answerHook = (id: string, a: { kind: string; decision?: string }): void => {
    if (a.kind !== 'permission' || a.decision !== 'deny') return;
    const found = builders.trialBySession(id);
    if (!found) return;
    void builders.trialDenied(found.key, id).then((link) => { if (link) return markTrialView(found.key); }).catch((e: unknown) => console.error('builder trial:', e));
  };

  /**
   * The order a script's trial runs, decided by the server alone and bound as «Guardar» is: the
   * proposal the form shows applied (`proposalId`, which must still be the draft's own, or the one the
   * form applied and the server kept when a newer one came: else 409 `proposal-gone`), or, without one, the saved routine's own order in a change. Never the server's
   * last proposal by itself: one the person did not apply, or declined, is never tried. Where it runs:
   * in a change, the project its form says (its save moves the routine there); else the draft's folder.
   * `sends`: the order sends or publishes something, so it is never tried.
   */
  const scriptOrderOf = (key: string, routine: Routine | undefined, proposalId: string | undefined, formPath?: string): { command: string[] | null; sends: boolean; projectPath: string | null } => {
    const link = builders.get(key);
    const savedId = routine?.id ?? (link?.saved as { id?: unknown } | undefined)?.id;
    const saved = typeof savedId === 'string' ? routines.view().routines.find((r) => r.id === savedId) : undefined;
    // A change goes where its form says, as its save moves it (spec 6); a new draft's script stays where its draft was.
    const projectPath = saved ? formPath || saved.projectPath : link?.projectPath ?? null;
    if (proposalId !== undefined) {
      // Never one the person declined in the tab (kept with the form, E2), nor one that is not the draft's.
      // The draft's proposal, or the one the form applied and the server kept (a newer one came since).
      const p = appliedRoutineProposal(link, proposalId).draft;
      if (p.kind !== 'script' || !p.command?.length) return { command: null, sends: false, projectPath };
      return { command: p.command, sends: p.sends === true, projectPath };
    }
    // A saved routine's order: trying it is the same as «Lanzar ahora» (spec 6). A routine keeps no
    // `sends` of its own; one that says so (a record from elsewhere) is honoured.
    if (saved?.kind === 'script' && saved.command?.length) return { command: saved.command, sends: (saved as { sends?: unknown }).sends === true, projectPath };
    return { command: null, sends: false, projectPath };
  };
  /**
   * «Probar» of a script (spec 6): its order runs once, as «Lanzar ahora» runs it (no shell, its own
   * process group, the routine's environment, place and limit, a log), in the project or a new
   * worktree. Nothing of the page's names what runs. The result goes to the card; to the chat only if
   * it fails, as an AI trial's. It has no session of its own.
   */
  const runScriptTrial = async (key: string, input: BuilderTryInput, routine: Routine | undefined): Promise<{ trialId: string; sessionId: string }> => {
    const form = input.form;
    if (form.command !== undefined) throw new HttpError(400, 'command-by-proposal');
    if (key.startsWith('d-') && (savedDrafts.has(key) || !!builders.createdFromDraft(key))) throw new HttpError(409, 'already-saved');
    const order = scriptOrderOf(key, routine, input.proposalId, form.projectPath);
    if (order.sends) throw new HttpError(409, 'trial-sends');
    if (!order.command) throw new HttpError(409, 'trial-no-command');
    const cur = builders.get(key);
    if (!cur?.sessionId) throw new HttpError(404, 'not-found');
    // Where its save would put it (scriptOrderOf), checked below as one of the person's projects.
    const projectPath = order.projectPath ?? cur.projectPath;
    const parsedChoice = PageChoiceSchema.safeParse(input.choice);
    if (!parsedChoice.success) throw new HttpError(400, 'invalid', { fields: invalidFields(parsedChoice.error.issues) });
    // Where it runs is the person's choice (the card's, else the form's), as for a run.
    const where = parsedChoice.data.where ?? form.where ?? routine?.where ?? 'main';
    if (where === 'worktree' && !modules.on('worktrees')) throw new ModuleDisabled('worktrees');
    await checkRoutinePlace(projectPath, { where, fromPage: true });
    if (cur.trials.some((t) => !t.endedAt && (t.status === 'running' || t.status === 'asked') && (!t.sessionId || scriptTrials.has(t.id) || sessions.view(t.sessionId)?.summary.status === 'open'))) throw new HttpError(409, 'trial-busy');
    const cwd = where === 'worktree'
      ? await newRunWorktree(projectPath, runWorktreeName(`try-${form.name}`, randomUUID())).catch((e: unknown) => { throw new HttpError(e instanceof Error && e.message === 'repo-untrusted' ? 409 : 400, e instanceof Error ? e.message : 'worktree-failed'); })
      : projectPath;
    // Never in a forbidden place, as a run (spec 6).
    if (await forbiddenPlace(cwd, forbidden)) {
      if (cwd !== projectPath) await afterClose({ projectPath, cwd }, true).catch(() => {});
      throw new HttpError(400, 'forbidden');
    }
    const trialId = randomUUID();
    const startedAt = Date.now();
    const logPath = join(paths.battutaHome, 'routines', 'trials', `${trialId}.log`);
    await builders.addTrial(key, { id: trialId, kind: 'script', startedAt, cwd, status: 'running', logPath });
    await markTrialView(key);
    const stop = new AbortController();
    scriptTrials.set(trialId, stop);
    const ran = (async () => {
      // A run's limit (the tests give a shorter one).
      const x = await runScript(order.command!, cwd, logPath, await routineScriptEnv(), opts.scriptTrialLimitMs, { signal: stop.signal });
      scriptTrials.delete(trialId);
      const end = Date.now();
      try {
        const found = builders.trialById(trialId);
        // Let go while it ran (discarded, replaced, saved, the cap): nothing to write, and its log goes.
        if (!found) { await removeFile(logPath).catch(() => {}); return; }
        await inBuilderQueue(found.key, async () => {
        const now = builders.trialById(trialId);
        // A «Cancelar» already wrote its ending.
        if (!now || now.trial.endedAt) return;
        if (!(await builders.beginTrialEnd(now.key, trialId, end))) return;
        const tail = await readTail(logPath, 64 * 1024).catch(() => ({ lines: [] as string[] }));
        const said = saidOf(tail.lines);
        const look = await runResults({ cwd, start: startedAt, end, text: tail.lines.join('\n'), forbidden }).catch(() => null);
        const status = shuttingDown() || interruptedTrials.has(trialId) ? 'interrupted' as const : x.exitCode === 0 ? 'ok' as const : 'failed' as const;
        await builders.finishTrial(now.key, trialId, {
          status, endedAt: end, durationMs: x.durationMs, exitCode: x.exitCode,
          ...(said ? { said } : {}),
          ...(look?.files?.length ? { files: look.files } : {}),
          ...(x.timedOut ? { error: 'timeout' } : x.error ? { error: x.error.slice(0, 200) } : {}),
        });
        await markTrialView(now.key);
        if (status === 'failed') await sendTrialResult(now.key, trialId, true);
        });
      } finally {
        // Its worktree is let go whatever happened to the trial, with the worktree rules, as a run's.
        if (cwd !== projectPath) await afterClose({ projectPath, cwd }, true).catch((e: unknown) => console.error('script trial: its worktree was not let go:', e));
      }
    })().catch((e: unknown) => console.error('script trial:', e));
    scriptTrialRuns.add(ran);
    scriptTrialRunOf.set(trialId, ran);
    void ran.finally(() => { scriptTrialRuns.delete(ran); scriptTrialRunOf.delete(trialId); interruptedTrials.delete(trialId); });
    return { trialId, sessionId: '' };
  };

  /**
   * «Probar» (D8): a clean run of the draft as it will run, hidden, in the project or its worktree.
   * It follows the same checks as «Crear»; one trial at a time per link and five kept at most.
   */
  const runBuilderTry = async (key: string, input: BuilderTryInput): Promise<{ trialId: string; sessionId: string }> => {
    if (!modules.on('routines')) throw new ModuleDisabled('routines');
    const isRoutine = key.startsWith('r-');
    const routine = isRoutine ? routines.view().routines.find((r) => r.id === key.slice(2)) : undefined;
    if (isRoutine && !routine) throw new HttpError(404, 'not-found');
    const form = input.form;
    if (form.kind === 'script') return runScriptTrial(key, input, routine);
    if (form.command !== undefined) throw new HttpError(400, 'command-by-proposal');
    // A draft that already made its routine is not tried again: its routine is the one to try.
    if (key.startsWith('d-') && (savedDrafts.has(key) || !!builders.createdFromDraft(key))) throw new HttpError(409, 'already-saved');
    // Where its save would put it: a change moves to the project its form says (spec 6), as «Guardar» does.
    const projectPath = routine ? form.projectPath || routine.projectPath : form.projectPath;
    const page = { projectPath, name: form.name, schedule: form.schedule, ...(form.kind === 'recipe' ? { recipe: form.recipe } : { prompt: form.prompt ?? '' }) };
    const parsedDraft = PageDraftSchema.safeParse(page);
    if (!parsedDraft.success) throw new HttpError(400, 'invalid', { fields: invalidFields(parsedDraft.error.issues) });
    const pageDraft = parsedDraft.data;
    const parsedChoice = PageChoiceSchema.safeParse(input.choice);
    if (!parsedChoice.success) throw new HttpError(400, 'invalid', { fields: invalidFields(parsedChoice.error.issues) });
    const assistant = pageAssistant(form.assistant ?? changeAssistant(routine, routines.view().routines, builders.get(key)?.saved, input.proposalId ? appliedRoutineProposal(builders.get(key), input.proposalId)?.draft.replaces : undefined));
    const choice = { ...parsedChoice.data, assistant: assistant === LEGACY_ASSISTANT ? null : assistant };
    // Office, before anything is created: no Worktrees, a worktree is refused; no Recetas, its recipe is.
    if (choice.where === 'worktree' && !modules.on('worktrees')) throw new ModuleDisabled('worktrees');
    await checkRoutinePlace(projectPath, { where: choice.where, recipe: pageDraft.recipe, assistant, fromPage: true });
    assertBypassAllowed(choice.permissionMode);
    const run = routines.settingsOf({ id: 'page', sessionId: '', projectPath, createdAt: 0, draft: { name: form.name, kind: 'ai', schedule: form.schedule } }, choice);
    const bad = routinesFit(savedAssistant(run.assistant), run.model);
    if (bad) throw new HttpError(400, bad);
    const cur = builders.get(key);
    // Every trial is a session's draft's: no link, nothing to try (and no loose trial).
    if (!cur?.sessionId) throw new HttpError(404, 'not-found');
    // Only a trial whose session is really working blocks another: a lost ending does not.
    const busyTrial = cur.trials.some((t) => {
      // A script's trial running now (it has no session).
      if (!t.sessionId && scriptTrials.has(t.id)) return true;
      const s = t.sessionId ? sessions.view(t.sessionId)?.summary : null;
      return !!s && s.status === 'open' && (s.state === 'running' || s.state === 'starting' || s.state === 'requires_action');
    });
    if (busyTrial) throw new HttpError(409, 'trial-busy');
    await trustGate(projectPath, assistant, input.folderTrust);
    const cwd = run.where === 'worktree'
      ? await newRunWorktree(projectPath, runWorktreeName(`try-${form.name}`, randomUUID())).catch((e: unknown) => { throw new HttpError(400, e instanceof Error ? e.message : 'worktree-failed'); })
      : projectPath;
    const trialId = randomUUID();
    const startedAt = Date.now();
    const synthetic: Routine = {
      id: trialId, name: form.name, projectPath, kind: 'ai', schedule: form.schedule,
      missed: form.missed ?? 'once', notify: form.notify ?? 'files', paused: false, createdAt: startedAt, lastCheck: 0, rev: 0,
      ...(routine?.template ? { template: routine.template } : {}),
      ...(pageDraft.prompt !== undefined ? { prompt: pageDraft.prompt } : {}),
      ...(pageDraft.recipe ? { recipe: pageDraft.recipe } : {}),
      ...(run.assistant ? { assistant: run.assistant } : {}),
      ...(run.model ? { model: run.model } : {}),
      ...(run.effort ? { effort: run.effort } : {}),
      ...(run.permissionMode ? { permissionMode: run.permissionMode } : {}),
    };
    // The same options a real run would get, minus the routine: a trial is a session of its own.
    let opts: Awaited<ReturnType<typeof aiRunOptions>>;
    try {
      opts = await aiRunOptions(synthetic, cwd, { recipeLaunch: (x, dir) => recipes.runLaunch(x, dir), defaultModel: (a) => defaultModelFor(a) });
    } catch (e) {
      if (cwd !== projectPath) await afterClose({ projectPath, cwd }, true).catch((x: unknown) => console.error('builder trial: its worktree was not let go:', x));
      if (e instanceof RecipeError) throw new HttpError(400, e.missing.length ? `${e.message}: ${e.missing.join(', ')}` : e.message);
      throw e;
    }
    const { routineId: _routineId, ...launch } = opts;
    let sessionId = '';
    try {
      sessionId = await sessions.create({
        ...launch, name: makeT(getLang())('routine.tryName', { name: form.name }),
        // Its one mark: `automation`, what hides it and what the cleanup reads.
        automation: { kind: 'routine' as const, role: 'trial' as const, sessionId: cur.sessionId, trialId },
      }).catch(asSessionError);
      await builders.addTrial(key, {
        id: trialId, sessionId, kind: 'ai', startedAt, cwd, status: 'running',
        ...(input.folderTrust === 'without' ? { withoutSettings: true } : {}),
      });
      await markTrialView(key);
      // The session may have ended before its trial was written: catch up once.
      const now = sessions.view(sessionId)?.summary;
      if (now) await followTrial(now, true).catch((e: unknown) => console.error('builder trial:', e));
      return { trialId, sessionId };
    } catch (e) {
      if (sessionId) await builderEvictOrThrow(sessionId).catch((x: unknown) => console.error('builder trial: its session was not let go:', x));
      else if (cwd !== projectPath) await afterClose({ projectPath, cwd }, true).catch((x: unknown) => console.error('builder trial: its worktree was not let go:', x));
      throw e;
    }
  };
  /** Stops one trial of this link: closes its session, never another one, and sends nothing. */
  const runCancelTrial = async (key: string, trialId: string): Promise<void> => {
    const trial = builders.get(key)?.trials.find((t) => t.id === trialId);
    if (!trial || trial.endedAt) throw new HttpError(404, 'not-found');
    const end = Date.now();
    if (!(await builders.beginTrialEnd(key, trialId, end))) throw new HttpError(409, 'trial-ending');
    clearTrialTimer(trialId);
    await builders.finishTrial(key, trialId, { status: 'cancelled', endedAt: end, durationMs: Math.max(0, end - trial.startedAt) });
    // A script's trial: its whole process group stops; its own ending is already written.
    scriptTrials.get(trialId)?.abort();
    if (trial.sessionId) {
      const s = sessions.view(trial.sessionId)?.summary;
      if (s?.status === 'open') await sessions.close(trial.sessionId).catch((e: unknown) => console.error('builder: the cancelled trial was not closed:', e));
    }
    await markTrialView(key);
  };
  /** A trial of this session's draft, by its id: anything else is not found. */
  const trialOf = (sessionId: string, trialId: string): { key: string; trial: BuilderTrial } => {
    const open = builders.draftFor(sessionId);
    const found = builders.trialById(trialId);
    if (!found || open?.key !== found.key) throw new HttpError(404, 'not-found');
    return found;
  };
  /**
   * Saves one order a trial was allowed once as a rule: the rule's text is the server's (the ask's
   * own, from `ruleOf`), never the page's; the page only says which one and how. The project and the
   * assistant are the trial's session's, so a rule lives where the routine will run.
   */
  const saveTrialRule = async (sessionId: string, trialId: string, id: string, kind: 'exact' | 'args'): Promise<{ ruleId: string }> => {
    const { trial } = trialOf(sessionId, trialId);
    const s = trial.sessionId ? sessions.view(trial.sessionId)?.summary : null;
    if (!s) throw new HttpError(404, 'not-found');
    const entry = trialRules.list(trialId).find((r) => r.id === id);
    if (!entry) throw new HttpError(404, 'not-found');
    if (kind === 'args') {
      if (!argsRuleOf(entry.rule)) throw new HttpError(400, 'no-args');
    } else {
      // A shell rule whose command is compound or runs another one is not offered, even as exact.
      const command = shellCommandOf(entry.rule);
      if (command !== null && !exactOfferable(command)) throw new HttpError(400, 'too-broad');
    }
    const rule = kind === 'args'
      ? await rules.addArgs(s.projectPath, entry.rule, s.assistant)
      : await rules.add(s.projectPath, entry.rule, s.assistant);
    trialRules.markSaved(trialId, id, kind, rule.id);
    return { ruleId: rule.id };
  };
  /** «Ver el registro» of a script trial: only one of this session's draft, its end capped. */
  const automationTrialLog = async (sessionId: string, trialId: string): Promise<{ text: string; truncated: boolean }> => {
    const open = builders.draftFor(sessionId);
    const found = builders.trialById(trialId);
    if (!found || open?.key !== found.key || !found.trial.logPath) throw new HttpError(404, 'not-found');
    const x = await readTail(found.trial.logPath, 256 * 1024).catch(() => { throw new HttpError(404, 'not-found'); });
    return { text: x.lines.join('\n'), truncated: x.truncated };
  };
  /** The tab cancels by trial id: it must belong to this session's draft. */
  const automationCancel = async (sessionId: string, trialId: string): Promise<void> => {
    const open = builders.draftFor(sessionId);
    if (open && !kindOn(open.kind)) throw new ModuleDisabled(moduleOfKind(open.kind));
    const found = builders.trialById(trialId);
    if (!found || open?.key !== found.key) throw new HttpError(404, 'not-found');
    await inBuilderQueue(found.key, () => runCancelTrial(found.key, trialId));
  };
  return { runBuilderTry, markTrialView, followTrial, automationCancel, automationTrialLog, saveTrialRule, clearTrialTimer, trialTimers, trialEvent, answerHook, trialAskMs, expireTrial, armTrialTimer };
}

export type TrialsStartDeps = Pick<TrialsDeps, 'builders' | 'afterClose' | 'paths'> & Pick<ReturnType<typeof createTrials>, 'trialAskMs' | 'expireTrial' | 'armTrialTimer'>;

/** At start: the trials left waiting or running by the last one, and the script trials' stray logs. */
export async function resumeTrialsAtStart(d: TrialsStartDeps): Promise<void> {
  const { builders, afterClose, paths, trialAskMs, expireTrial, armTrialTimer } = d;
  // A trial left waiting when Battuta starts gets its remaining time, or is cut if it is already past.
  // A script's trial left running has no process any more (Battuta closing stopped it, or a crash):
  // interrupted, also one cut half way through its ending; its worktree is let go as a run's.
  for (const link of builders.all()) {
    for (const trial of link.trials) {
      if (trial.kind === 'script' && !trial.sessionId && (trial.status === 'running' || trial.status === 'asked')) {
        const end = trial.endedAt ?? Date.now();
        void builders.finishTrial(link.key, trial.id, { status: 'interrupted', endedAt: end, durationMs: Math.max(0, end - trial.startedAt) }).catch((e: unknown) => console.error('script trial:', e));
        if (trial.cwd !== link.projectPath) void afterClose({ projectPath: link.projectPath, cwd: trial.cwd }, true).catch((e: unknown) => console.error('script trial: its worktree was not let go:', e));
        continue;
      }
      if (trial.status !== 'asked' || trial.endedAt) continue;
      const at = trial.askedAt ?? Date.now();
      if (Date.now() - at >= trialAskMs) void expireTrial(trial.id).catch((e: unknown) => console.error('builder trial:', e));
      else armTrialTimer(trial);
    }
  }
  // Script trials' logs no trial names any more (let go while Battuta was stopped, a cut write):
  // swept on a clean start of builders.json only, where an absence proves something.
  if (builders.isSupported() && !builders.fileLostAtStart() && !builders.isDamaged()) {
    const named = new Set(builders.all().flatMap((l) => l.trials.map((t) => t.logPath).filter((p): p is string => !!p)));
    const dir = join(paths.battutaHome, 'routines', 'trials');
    for (const name of await listNames(dir).catch(() => [] as string[])) {
      const path = join(dir, name);
      if (name.endsWith('.log') && !named.has(path)) await removeFile(path).catch(() => {});
    }
  }
}
