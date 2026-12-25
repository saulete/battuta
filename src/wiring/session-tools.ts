import { join, relative, resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { HttpError } from '../server/http.ts';
import type { AssistantId } from '../shared/assistants.ts';
import type { Effort } from '../shared/events.ts';
import type { BattutaTool } from '../engine/engine.ts';
import { connectorTools } from './connector-tools.ts';
import { fitEffort, type EffortSources } from '../core/opencode-effort.ts';
import { Files } from '../system/files.ts';
import { fileInfo } from '../system/deliverable-files.ts';
import { DraftSchema, ROUTINE_NOTIFY_NOTE, type Routines } from '../core/routines.ts';
import { writesProposer } from '../core/routine-run.ts';
import { parseRef, validModelRef, CLAUDE } from '../shared/models.ts';
import { libraryTools, recipeTools } from '../core/library-tools.ts';
import { proposeSessionTool } from '../core/session-proposals.ts';
import { proposalMark } from '../shared/proposal-cards.ts';
import { findModelTool, type assistantServesFor, type modelQueryFor } from '../core/model-choice/index.ts';
import { sendToSessionTool } from '../core/coordinator-tools.ts';
import { teamTools } from '../core/team/tools.ts';
import type { Team } from '../core/team/index.ts';
import { hasAutomation, isTrialSummary } from '../shared/automation-place.ts';
import { ROUTINE_TESTING } from './session-context.ts';
import { showFileTool, type KeptResult } from '../core/show-file.ts';
import { exportFileTool } from '../core/export-file.ts';
import { createPageTool, type KeptPage } from '../core/pages/index.ts';
import { askSources, pageApprovals, pageConnectors, pageScripts, pageWeb } from './page-sources.ts';
import { keptPagesOf } from './kept-pages.ts';
import { isPagePath } from '../shared/pages/types.ts';
import { readPlainBytes } from '../system/deliverable-files.ts';
import { MAX_FILE } from '../system/history.ts';
import { readDocumentTool } from '../core/read-document.ts';
import { flowErrorsText, flowGuideTool, loadFlow } from '../core/flows/index.ts';
import { mailDraftTool, mailDraftAuthorFor } from '../core/mail/index.ts';
import type { MailService } from '../core/mail/index.ts';
import { HELD_TEXT, heldPageCalls, holdTools, recipeBeyond, routineBeyond, type HeldCheck, type HeldNow } from '../core/session-limits/index.ts';
import type { HeldLimits } from '../shared/session-limits.ts';
import { appSessionOf, type MountedApps } from './apps.ts';
import type { Paths } from '../system/paths.ts';
import type { Modules } from '../core/modules.ts';
import type { Providers } from '../core/providers/index.ts';
import type { SessionManager } from '../core/sessions.ts';
import type { Builders } from '../core/builders.ts';
import type { Connectors } from '../core/connectors.ts';
import type { taskWiring } from '../server/task-wiring.ts';
import type { createLibrary } from './library.ts';
import type { createAssistants } from './assistants.ts';
import type { createRecords } from './records.ts';
import type { createAccess } from './access.ts';

const PROPOSE_ERRORS: Record<string, string> = {
  'invalid': 'The proposal is not valid: check the fields.',
  'bad-schedule': 'The schedule is not a valid five-field cron (minute hour day month weekday). Fix it and propose again.',
  'needs-prompt': 'An "ai" routine needs a prompt.',
  'needs-command': 'A "script" routine needs a command (program and arguments).',
  'unknown-routine': '`replaces` is not the id of a routine of this user.',
  'bypass-off': 'Skipping permissions is turned off in Battuta\'s settings: propose "auto" or "default" instead, or leave permissionMode out.',
  'forbidden': 'This project is in a place Battuta never touches (credentials, Claude\'s or Battuta\'s own folders): no routine can be saved for it.',
  'needs-flow': 'A "flow" routine needs `flujo`: the name of its folder in .battuta-project/flujos/ (and no prompt, command, recipe or worktree).',
  'flow-replaces': 'A "flow" cannot take the place of an AI or script routine through `replaces`: give that routine\'s id in `converts` instead.',
  'replaces-flow': '`replaces` names a routine with steps: it changes only with another "flow" proposal (its new version, tried with try_flow).',
  'bad-converts': '`converts` is only for a "flow" that takes the place of an AI routine of this project (its id), and never together with `replaces`.',
  'move-needs-routine': '`projectPath` moves an existing routine to another project: give it only in a change of that routine (`replaces`, or the routine this session is changing). A new routine is proposed from a session of its own project.',
  'not-a-project': '`projectPath` must be the full path of one of the projects the user has in Battuta (as Proyectos lists them), not a file or a folder inside one.',
  'flow-moves': 'A routine with steps ("flow") does not change project: leave `projectPath` out.',
};

type LibraryPhase = Awaited<ReturnType<typeof createLibrary>>;
type AssistantsPhase = Awaited<ReturnType<typeof createAssistants>>;

export type SessionToolsDeps =
  Pick<LibraryPhase, 'library' | 'recipes' | 'pieceIntoDraft' | 'sessionProposals' | 'coordinatorCap' | 'copiesFor'>
  & Pick<AssistantsPhase, 'exporter' | 'exportedFiles' | 'opencodeLevels' | 'assistantRegister'>
  & Pick<Awaited<ReturnType<typeof createRecords>>, 'deliverables'>
  & Pick<Awaited<ReturnType<typeof createAccess>>, 'trash' | 'access' | 'secrets'>
  & {
    modules: Modules;
    paths: Paths;
    forbidden: string[];
    tasks: ReturnType<typeof taskWiring>;
    providers: Providers;
    modelQuery: ReturnType<typeof modelQueryFor>;
    assistantServes: ReturnType<typeof assistantServesFor>;
    modelServed: (ref: string) => Promise<boolean>;
    // Set or made further down createApp: read when a tool runs, never when the tools are made.
    getSessions: () => SessionManager | null;
    getRoutines: () => Routines | null;
    getTeam: () => Team | null;
    getBuilders: () => Builders | null;
    getConnectors: () => Connectors | null;
    /** try_flow (wiring/flows.ts), made after the routines' Python. */
    getTryFlow: () => ((sessionId: string) => BattutaTool) | null;
    /** Whether a folder is one of the person's projects, as «Nueva rutina» checks it (wiring/routines.ts). */
    getPersonsFolder: () => ((path: string) => Promise<boolean>) | null;
    /** A flow's draft read once (wiring/flow-routines.ts): its fingerprint, or what is wrong with it. */
    getCheckFlow: () => ((cwd: string, name: string, model: string | null) => Promise<{ print: string } | { errors: { at: string; message: string; rule: string }[] }>) | null;
    routinesFit: (assistant: string, model: string | undefined) => string | null;
    inBuilderQueue: <T>(key: string, run: () => Promise<T>) => Promise<T>;
    publishAutomation: (sessionId: string) => Promise<void>;
    /** mail_draft: the mail module, and the person a session works for. */
    mail: Pick<MailService, 'leaveDraft'>;
    personId: string;
    /** The limits a project holds its sessions to (null: none); throws when they cannot be told. */
    heldLimits: (projectPath: string) => Promise<HeldLimits | null>;
    /** A model reference as the one that answers, to compare it with the limits. */
    canonModel?: (ref: string) => string;
    /** The installed apps: a session of a project one owns gets its tools (core/apps). */
    apps: Pick<MountedApps, 'toolsFor' | 'registry'>;
    /** Whether Battuta may reach the person's private network (Ajustes): a page's web sources too. */
    allowPrivate: () => boolean;
    /** A routine script's environment: a page's program runs in it. */
    scriptEnv: () => Promise<Record<string, string | undefined>>;
    /** Battuta's language now: how a page's sources read dates that do not say their order. */
    lang: () => string;
  };

/**
 * What a session sees from Battuta: its tools, served now by the
 * connector gateway over HTTP — the same list it used to get in-process.
 */
export function createSessionTools(d: SessionToolsDeps) {
  const { modules, paths, forbidden, library, recipes, pieceIntoDraft, sessionProposals, coordinatorCap, copiesFor, tasks, trash, deliverables, exporter, exportedFiles, opencodeLevels, assistantRegister, providers, modelQuery, assistantServes, modelServed } = d;
  const { getSessions, getRoutines, getTeam, getBuilders, getConnectors, getTryFlow, getCheckFlow, routinesFit, inBuilderQueue, publishAutomation } = d;
  /**
   * The limits a session's project holds it to now (spec 6, «Los límites de un proyecto»), asked on each
   * call of a tool that could take its text out: null when none, `unknown` when they cannot be told
   * (the store that keeps them is down, or the session is not known), which refuses.
   */
  const heldNow = async (sessionId: string): Promise<HeldNow> => {
    const v = getSessions()?.view(sessionId)?.summary;
    if (!v) return 'unknown';
    try { return await d.heldLimits(v.projectPath); } catch { return 'unknown'; }
  };
  /** The checks of the held tools whose arguments say where they go: another session, a page's sources. */
  const heldChecks = (sessionId: string): Record<string, HeldCheck> => {
    // A message or an answer goes only to a session of the same project (one that answers to this one
    // may have been hooked from anywhere).
    const toOwnProject: HeldCheck = async (args) => {
      const me = getSessions()?.view(sessionId)?.summary;
      if (!me) return HELD_TEXT.outside;
      const to = typeof args.to === 'string' ? args.to.trim() : '';
      const named = (getSessions()?.list() ?? []).filter((x) => x.parentId === sessionId && (x.id === to || x.name === to));
      return named.some((x) => resolve(x.projectPath) !== resolve(me.projectPath)) ? HELD_TEXT.outside : null;
    };
    return {
      send_to_session: toOwnProject,
      answer_ask: toOwnProject,
      close_session: toOwnProject,
      archive_session: toOwnProject,
      // What it would read (the recipe, or one source tried), and a page written back where it lives
      // only in this session's own project.
      create_page: async (args, limits) => {
        const beyond = recipeBeyond([args.recipe, args.try_source], limits);
        if (beyond) return beyond;
        if (typeof args.page !== 'string' || !args.page) return null;
        const me = getSessions()?.view(sessionId)?.summary;
        const page = (await keptPages()).find((p) => p.id === args.page || p.earlier?.includes(args.page as string));
        return !me || (page && resolve(page.projectPath) !== resolve(me.projectPath)) ? HELD_TEXT.outside : null;
      },
      // A routine runs later with no session to hold it: its kind, flow and model are judged now
      // (and again at each run, whoever made it).
      propose_routine: async (args, limits) => {
        const kind = args.kind === 'script' || args.kind === 'flow' ? args.kind : 'ai';
        const model = typeof args.model === 'string' ? args.model : null;
        const me = getSessions()?.view(sessionId)?.summary;
        let flow = null;
        if (kind === 'flow' && me && typeof args.flujo === 'string') {
          const read = await loadFlow(me.projectPath, args.flujo, { forbidden }).catch(() => null);
          flow = read?.ok ? read.flow.definition : null;
        }
        return routineBeyond({ kind, model: model ?? (kind === 'flow' ? me?.modelRef ?? null : null), flow }, limits, d.canonModel ? { canon: d.canonModel } : {});
      },
    };
  };
  /**
   * `projectPath` in a routine's proposal: the routine it changes moves to another of the person's
   * projects. Dropped when it is the routine's own project; refused for a new routine or a folder that
   * is not one of the person's projects (the check «Nueva rutina» uses, so never another person's).
   */
  const moveOf = async (args: Record<string, unknown>, routine: { projectPath: string } | undefined): Promise<{ args: Record<string, unknown> } | { error: string }> => {
    if (args.projectPath === undefined) return { args };
    const { projectPath: raw, ...rest } = args;
    // A `replaces` this session cannot change is refused further on, by its own reason.
    if (!routine) return typeof args.replaces === 'string' ? { args: rest } : { error: 'move-needs-routine' };
    const to = typeof raw === 'string' && raw ? resolve(raw) : '';
    if (to === routine.projectPath) return { args: rest };
    if (!to || !(await d.getPersonsFolder()?.(to))) return { error: 'not-a-project' };
    return { args: { ...rest, projectPath: to } };
  };
  const proposeRoutineTool = (sessionId: string) => ({
    name: 'propose_routine',
    description: [
      'Proposes a routine to the user in Battuta. The user sees it and decides whether to create it; nothing is created by this call. kind "ai" runs `prompt` in a new session of this project; kind "script" runs `command` (program and arguments, no shell) in the project folder. `schedule` is a five-field cron (minute hour day month weekday) in local time.',
      'How each run works is shown on the card and the user may change it before creating: for "ai", `model` (as `claude/<model>` or `<provider>/<model>`), `effort` and `permissionMode` ("default" asks for every permission, "acceptEdits", "auto", "bypassPermissions"; never "plan"); for both, `where`: "main" (the project folder, default) or "worktree" (a new git worktree for each run, so it never collides with a session working in main). Leave them out to take the defaults (Auto when the model allows it, else asking; main); suggest other values only with a reason in `why`, in one line.',
      ROUTINE_TESTING,
      ROUTINE_NOTIFY_NOTE,
      'A change may move its routine to another of the user\'s projects with `projectPath` (that project\'s full path, as Battuta lists it): the same routine, with its history, runs there from then on, and a script\'s code is approved again there when the user saves. Use it when a script runs a file of another project (it fails with «outside the project»). Never for a new routine or a flow.',
      'A routine that runs with another assistant than Claude Code keeps it in `assistant` (as the definition you were given says): keep it when you propose a change.',
      'For a script, put what the trial run did in `tested` (one line), or set `sends: true` if it sends or publishes something and so was not run.',
      'kind "flow" proposes the flow in `.battuta-project/flujos/<flujo>/` as a routine with steps (when each run brings many cases, or part of the work must come out exactly the same every time; the user\'s yes is optional; else "ai" or "script"; its format is in flow_guide): give `flujo` (no prompt, command or recipe); try it first with try_flow, since the card shows the result of its examples for this exact version. `model` is the model of its AI steps that have none of their own (default: this session\'s, as try_flow). Battuta reads the flow now and keeps exactly what the user creates; a later change needs another proposal.',
      'A flow that takes the place of an AI routine of this project gives that routine\'s id in `converts` (never `replaces`): the routine stays as it is until the user accepts, and Battuta pauses it then.',
      'A flow says who wrote what its examples should give in `answers`: "user" only when every answer is the user\'s (their sheet of past cases, or what they confirmed), else "session"; the card tells the user, and asks them to review answers the session wrote.',
    ].join(' '),
    shape: DraftSchema.shape,
    run: async (args: Record<string, unknown>) => {
      const routinesRef = getRoutines(); const buildersRef = getBuilders();
      const projectPath = getSessions()?.view(sessionId)?.summary.projectPath;
      if (!routinesRef || !projectPath) return { text: 'Battuta cannot take the proposal right now.', isError: true as const };
      if (args.converts !== undefined && args.kind !== 'flow') return { text: PROPOSE_ERRORS['bad-converts']!, isError: true as const };
      if (args.kind === 'flow' && args.projectPath !== undefined) return { text: PROPOSE_ERRORS['flow-moves']!, isError: true as const };
      if (args.kind === 'flow') return proposeFlow(sessionId, projectPath, args);
      // A routine that launches a recipe: only one Recetas lists, with Recetas on.
      const wanted = (args as { recipe?: { name?: unknown; layer?: unknown } }).recipe;
      if (wanted !== undefined) {
        if (!modules.on('recipes')) return { text: 'Recetas is turned off in this Battuta (Ajustes › Avanzado › Módulos y aplicaciones): propose the routine with a prompt instead.', isError: true as const };
        const list = (await recipes.list()).recipes;
        // Without a layer: «Tuya» first, then the recipes included in Battuta (as a run resolves it).
        const known = list.find((x) => x.name === wanted.name && (typeof wanted.layer === 'string' ? x.layer === wanted.layer : x.layerKind === 'library'))
          ?? (typeof wanted.layer === 'string' ? undefined : list.find((x) => x.name === wanted.name && x.layerKind === 'builtin'));
        if (!known) return { text: `There is no recipe named "${String(wanted.name)}" among the skills the user keeps in Battuta or those included in it. Recipes: ${list.filter((x) => x.layerKind === 'library' || x.layerKind === 'builtin').map((x) => x.name).join(', ') || 'none'}.`, isError: true as const };
      }
      // The proposer's assistant when it says none: an OpenCode session proposes OpenCode's.
      // Never for a change (`replaces`): it keeps its routine's own assistant. A model of Claude
      // Code's is not kept for OpenCode: OpenCode picks one of its own.
      // Only while that assistant is on: one turned off is never written into a new routine.
      // With no model said, the session's own when it is a provider's; none with OpenCode's free models,
      // which OpenCode picks from at each run.
      const summary = getSessions()?.view(sessionId)?.summary;
      const proposer = summary?.assistant;
      const a = args as { assistant?: unknown; replaces?: unknown; model?: unknown; kind?: unknown };
      const inject = proposer !== 'claude-code' && writesProposer(a, proposer, assistantRegister.on);
      // A model of Claude Code's, or one of OpenCode's free ones named (they come and go): not fixed.
      const dropped = typeof a.model === 'string' && validModelRef(a.model) && [CLAUDE, 'opencode'].includes(parseRef(a.model).provider);
      const own = summary?.modelRef && validModelRef(summary.modelRef) && !['opencode', CLAUDE].includes(parseRef(summary.modelRef).provider) && routinesFit('opencode', summary.modelRef) === null ? summary.modelRef : null;
      const base = dropped ? Object.fromEntries(Object.entries(args).filter(([k]) => k !== 'model')) : args;
      let withAssistant = inject ? { ...base, ...((dropped || a.model === undefined) && own ? { model: own } : {}), assistant: proposer } : args;
      // A draft's trial runs the draft and proposes nothing.
      if (isTrialSummary(summary)) return { text: 'This session is a builder trial: it runs the draft and proposes nothing.', isError: true as const };
      // A normal session: its tab's draft fills, or is made here when the person asked for a
      // proposal without opening one first (piece 2). Never a pending one, never a mark. One that
      // answers to another or coordinates others has its tab too.
      // A `replaces` that names a routine of this Battuta in the same project makes the draft a change
      // of it (decided at save, and only if the person applied this proposal); any other goes to the
      // pending ones («Esperan tu sí»), never a duplicate. A file this Battuta does not read has no tab.
      const replaces = (withAssistant as { replaces?: unknown }).replaces;
      // A draft that already changes one routine never takes a proposal for another one.
      const changingId = (d: { saved?: unknown } | undefined) => { const v = (d?.saved as { id?: unknown } | undefined)?.id; return typeof v === 'string' ? v : null; };
      const foreign = (d: { saved?: unknown } | undefined) => typeof replaces === 'string' && !!changingId(d) && changingId(d) !== replaces;
      if (buildersRef && foreign(buildersRef.draftFor(sessionId))) return { text: PROPOSE_ERRORS['unknown-routine']!, isError: true as const };
      const target = typeof replaces === 'string' ? routinesRef.view().routines.find((x) => x.id === replaces && x.projectPath === projectPath) : null;
      // Another project (spec 6): only a change moves, to one of the person's projects; its own is no move.
      const changed = target ?? routinesRef.view().routines.find((x) => x.id === changingId(buildersRef?.draftFor(sessionId)));
      const moved = await moveOf(withAssistant, changed);
      if ('error' in moved) return { text: PROPOSE_ERRORS[moved.error]!, isError: true as const };
      // A move names the routine it moves (the core refuses one without it), the draft's own when the session gave none.
      withAssistant = moved.args.projectPath !== undefined && moved.args.replaces === undefined && changed ? { ...moved.args, replaces: changed.id } : moved.args;
      const eligible = hasAutomation(summary) && summary?.status === 'open' && buildersRef
        && buildersRef.isSupported() && (replaces === undefined || !!target);
      if (eligible) {
        // Checked before any draft is made: a refused proposal leaves nothing behind.
        const checked = await routinesRef.checkDraft(projectPath, withAssistant);
        if (typeof checked === 'string') return { text: PROPOSE_ERRORS[checked] ?? 'The proposal is not valid.', isError: true as const };
        const first = buildersRef!.draftFor(sessionId) ?? await buildersRef!.ensureDraft(sessionId, projectPath);
        const proposal = { id: randomUUID(), draft: checked, at: Date.now() };
        const saved = await inBuilderQueue(first.key, async () => {
          const draft = buildersRef!.draftFor(sessionId) ?? await buildersRef!.ensureDraft(sessionId, projectPath);
          // Read again inside: «Pedir un cambio» may have made it another routine's change meanwhile.
          if (foreign(draft)) return 'foreign' as const;
          return buildersRef!.setProposal(draft.key, proposal);
        });
        if (saved === 'foreign') return { text: PROPOSE_ERRORS['unknown-routine']!, isError: true as const };
        if (!saved) return { text: 'Battuta cannot take the proposal right now.', isError: true as const };
        getSessions()?.note(sessionId, { type: 'proposal', id: proposal.id, routine: checked });
        await publishAutomation(sessionId);
        return `The form on the user's screen now has this routine. Nothing is saved: the user saves it with «Crear la rutina» or «Guardar». Tell the user in one line what you changed. ${proposalMark(proposal.id)}`;
      }
      const p = await routinesRef.propose(sessionId, projectPath, withAssistant);
      // An error says so (isError): the chat keeps the call as it is, never a card.
      if (typeof p === 'string') return { text: PROPOSE_ERRORS[p] ?? 'The proposal is not valid.', isError: true as const };
      getSessions()?.note(sessionId, { type: 'proposal', id: p.id, routine: p.draft });
      return `The proposal is in front of the user, who creates it or not. Do not create it any other way; tell the user in one line that it is waiting for their yes in Battuta. ${proposalMark(p.id)}`;
    },
  });
  /**
   * A flow (plan of Flujos, P8a): read once from the session's folder (its worktree, when it has
   * one), checked by the format, and proposed with the fingerprint read then; never through the
   * Automatizar tab's form, which has no flows. Its AI steps take the session's model when it names
   * none, as try_flow does, so the card's trial is the one the session ran.
   */
  const proposeFlow = async (sessionId: string, projectPath: string, args: Record<string, unknown>) => {
    const summary = getSessions()?.view(sessionId)?.summary;
    const check = getCheckFlow();
    if (!summary || !check) return { text: 'Battuta cannot take the proposal right now.', isError: true as const };
    if (isTrialSummary(summary)) return { text: 'This session is a builder trial: it runs the draft and proposes nothing.', isError: true as const };
    const model = typeof args.model === 'string' ? args.model : summary.modelRef && validModelRef(summary.modelRef) ? summary.modelRef : undefined;
    const input = { ...args, ...(model ? { model } : {}) };
    const checked = await getRoutines()!.checkDraft(projectPath, input);
    if (typeof checked === 'string') return { text: PROPOSE_ERRORS[checked] ?? 'The proposal is not valid.', isError: true as const };
    // «Pasarla a pasos»: an AI routine of this same project, and not a change of another routine at once.
    if (checked.converts !== undefined && (checked.replaces !== undefined
      || !getRoutines()!.view().routines.some((r) => r.id === checked.converts && r.kind === 'ai' && r.projectPath === projectPath))) {
      return { text: PROPOSE_ERRORS['bad-converts']!, isError: true as const };
    }
    const read = await check(summary.cwd, checked.flujo!, model ?? null);
    if ('errors' in read) return { text: flowErrorsText(checked.flujo!, read.errors, 'Not proposed'), isError: true as const };
    const p = await getRoutines()!.propose(sessionId, projectPath, input, { ...(summary.cwd !== projectPath ? { cwd: summary.cwd } : {}), flowPrint: read.print });
    if (typeof p === 'string') return { text: PROPOSE_ERRORS[p] ?? 'The proposal is not valid.', isError: true as const };
    getSessions()?.note(sessionId, { type: 'proposal', id: p.id, routine: p.draft });
    return `The proposal is in front of the user, who creates it or not; its card shows the steps and the result of the examples for this exact version. Do not create it any other way; tell the user in one line that it is waiting for their yes in Battuta. ${proposalMark(p.id)}`;
  };
  /**
   * Shown is handed over (show_file, export_file): copied into Battuta's data folder and marked in
   * Entregables, with its routine when the session is a run. With Entregables off it is only marked.
   * With a copy, which record it is: the tool's answer names it for the card.
   */
  const handOver = (sessionId: string) => async (x: { abs: string; cwd: string; projectPath: string; caption: string }): Promise<KeptResult> => {
    const s = getSessions()?.view(sessionId)?.summary; const routineId = s?.routineId;
    // From a git worktree (its `.git` is a file): the document may follow to the main folder once merged.
    const wt = resolve(x.cwd) !== resolve(x.projectPath) && !!(await fileInfo(join(x.cwd, '.git')))?.regular;
    const shown = { path: x.abs, sessionId, cwd: x.cwd, projectPath: x.projectPath, caption: x.caption, ...(routineId ? { routineId } : {}), ...(s?.recipe ? { recipe: s.recipe } : {}), ...(wt ? { wt } : {}) };
    if (!modules.on('deliverables')) { await deliverables.markQueued(shown); return 'off'; }
    const { kept, record } = await deliverables.keep(shown);
    return kept === 'saved' || kept === 'same' ? { kept: 'kept', id: record.id } : kept;
  };
  /**
   * mail_draft gets only the function that leaves a draft, bound to this session: its actor works for
   * the person, and the name the draft shows is the session's title (a routine's run: the routine's),
   * read by Battuta when it is called, never given by the caller.
   */
  const leaveMailDraft = (sessionId: string) => mailDraftTool({
    leave: (order) => {
      const s = getSessions()?.view(sessionId)?.summary;
      const routine = s?.routineId ? getRoutines()?.view().routines.find((r) => r.id === s.routineId)?.name : undefined;
      return d.mail.leaveDraft(order, mailDraftAuthorFor({
        sessionId, personId: d.personId, routineId: s?.routineId, routineName: routine, sessionName: s?.name,
      }));
    },
    trial: () => isTrialSummary(getSessions()?.view(sessionId)?.summary),
  });
  const keptPages = keptPagesOf(deliverables);
  /** The version a `replace` of export_file or create_page takes the place of: to Battuta's trash, as «Borrar» in Ficheros. */
  const trashReplaced = async (abs: string, root: string) => {
    const f = new Files(root, join(paths.battutaHome, 'trash', 'files'), forbidden, paths.userHome);
    const plan = await f.trashPlan(relative(root, abs), 'remove');
    await trash.keepFile(abs, [{ from: join(root, plan.path), to: plan.trashPath }], () => f.remove(plan.path, plan.trashPath), Date.now(), root);
  };
  /** A trial runs the draft: it never leaves a real proposal or a session behind. */
  const PROPOSE_TOOL_NAMES = new Set(['propose_routine', 'propose_session', 'propose_skill', 'propose_recipe', 'propose_task', 'propose_task_update', 'propose_task_removal']);
  const sessionTools = (sessionId: string) => {
  const all = [proposeRoutineTool(sessionId), ...libraryTools(library, sessionId, (id, input) => getSessions()?.note(id, input), pieceIntoDraft),
    // propose_recipe: Recetas', next to propose_skill.
    ...recipeTools(library, sessionId, (id, input) => getSessions()?.note(id, input), pieceIntoDraft),
    proposeSessionTool(
      sessionProposals, sessionId,
      () => { const v = getSessions()?.view(sessionId)?.summary; return v ? { projectPath: v.projectPath, open: v.status === 'open', routine: v.origin === 'routine', assistant: v.assistant, permissionMode: v.permissionMode } : null; },
      (id, input) => getSessions()?.note(id, input),
      modelQuery, assistantServes),
    ...teamTools({ team: getTeam()!, sessionId, me: () => getSessions()?.view(sessionId)?.summary ?? null, resolveModel: modelQuery, serves: assistantServes, served: modelServed, servesOpencode: (provider) => providers.serves(provider, 'opencode') }), findModelTool(modelQuery), sendToSessionTool({
      me: () => getSessions()?.view(sessionId)?.summary ?? null,
      list: () => (getSessions()?.list() ?? []).filter((x) => !isTrialSummary(x)),
      send: async (id, text, from, when) => { const sessionsRef = getSessions(); if (!sessionsRef) throw new Error('not ready'); return sessionsRef.send(id, text, when, from, { peerNow: when === 'now' }); },
      cap: coordinatorCap,
      takeCopies: () => copiesFor(sessionId),
    }),
    ...tasks.tools(sessionId), showFileTool(
      () => { const v = getSessions()?.view(sessionId)?.summary; return v ? { cwd: v.cwd, projectPath: v.projectPath } : null; },
      forbidden,
      handOver(sessionId),
      // «Sustituye a»: only this project's documents of this person's register.
      (x) => deliverables.supersede(x),
      // Option B: it looks like a version of another document of this session.
      (x) => deliverables.versionOf({ ...x, sessionId }),
    ), readDocumentTool({
      where: () => { const v = getSessions()?.view(sessionId)?.summary; return v ? { cwd: v.cwd, projectPath: v.projectPath, attachments: join(paths.battutaHome, 'attachments', sessionId), readable: getSessions()?.readableOf(sessionId) ?? [] } : null; },
      forbidden,
      attachmentsBase: join(paths.battutaHome, 'attachments'),
      exporter,
    }), exportFileTool({
      where: () => { const v = getSessions()?.view(sessionId)?.summary; return v ? { cwd: v.cwd, projectPath: v.projectPath, permissionMode: v.permissionMode } : null; },
      forbidden,
      exporter,
      registry: exportedFiles,
      trashDir: join(paths.battutaHome, 'trash', 'files'),
      toTrash: trashReplaced,
      deliver: handOver(sessionId),
    }), createPageTool({
      where: () => { const v = getSessions()?.view(sessionId)?.summary; return v ? { cwd: v.cwd, projectPath: v.projectPath, permissionMode: v.permissionMode } : null; },
      forbidden,
      lang: d.lang,
      trashDir: join(paths.battutaHome, 'trash', 'files'),
      now: Date.now,
      registry: exportedFiles,
      toTrash: trashReplaced,
      deliver: handOver(sessionId),
      pages: keptPages,
      // A page's new sources are approved by the person on one card in this session; a program this
      // session could run itself, with no card, said in its Activity.
      // Each call held to the project's limits too, whatever path reaches it (the recipe is checked first).
      ...heldPageCalls(() => heldNow(sessionId), {
        connectors: pageConnectors({ connectors: getConnectors, caller: sessionId }),
        web: pageWeb({ secrets: d.secrets ?? null, allowPrivate: d.allowPrivate }),
        scripts: pageScripts({ secrets: d.secrets ?? null, env: d.scriptEnv }),
      }),
      approvals: pageApprovals({
        access: d.access,
        who: { kind: 'session', id: sessionId, for: d.access.actor().id },
        card: (asked) => askSources(getSessions(), sessionId, asked),
        session: {
          canRun: async (command) => (await getSessions()?.couldRun(sessionId, command)) ?? false,
          approved: (asked) => getTeam()?.recordOwnApproval(sessionId, `${asked.tool} · ${asked.sources.map((x) => `«${x.label}»`).join(', ')}`),
        },
      }),
      // Each application's templates only with its module on.
      appOn: (app) => modules.on(app),
    }), leaveMailDraft(sessionId), flowGuideTool(), ...(() => { const tryFlow = getTryFlow(); return tryFlow ? [tryFlow(sessionId)] : []; })(),
      ...(() => { const s = appSessionOf(getSessions(), sessionId); return s ? d.apps.toolsFor(s) : []; })()];
    // A chat with a draft is a normal session: it keeps every tool it had. A trial still runs the
    // draft and proposes nothing.
    const given = isTrialSummary(getSessions()?.view(sessionId)?.summary) ? all.filter((t) => !PROPOSE_TOOL_NAMES.has(t.name)) : all;
    return modules.tools(holdTools(given, { limits: () => heldNow(sessionId), checks: heldChecks(sessionId), reach: (name) => d.apps.registry.reachOf(name) }));
  };
  /**
   * What the gateway serves one session: Battuta's own tools and the two connector tools, all of
   * them gated by their module. A session in another project gets its own connectors' tools only.
   */
  const gatewayTools = async (sessionId: string) => {
    const summary = getSessions()?.view(sessionId)?.summary;
    const where = { ...(summary?.projectPath ? { project: summary.projectPath } : {}), ...(summary?.cwd ? { cwd: summary.cwd } : {}) };
    // The connectors its project allows (null: every one on); none while its limits cannot be told.
    const allowed = async () => {
      const l = await heldNow(sessionId);
      return l === null ? null : l === 'unknown' ? [] : l.connectors ?? null;
    };
    const connectorsOf = holdTools(connectorTools({ getConnectors, sessionId, where, allowed }), { limits: () => heldNow(sessionId) });
    return [...sessionTools(sessionId), ...modules.tools(connectorsOf)];
  };
  // A routine or a proposed session of OpenCode is saved with the effort its model would take:
  // translated to the model's levels (the engine's when seen, else the provider's), or refused.
  const effortSources: EffortSources = {
    levels: () => opencodeLevels.view(),
    providerEfforts: async (provider, model) => {
      const m = (await providers.models(provider).catch(() => null))?.find((x) => x.id === model);
      return m ? { known: m.effortsKnown, efforts: m.efforts } : null;
    },
  };
  const fitChoiceEffort = async (assistant: string | null | undefined, model: string | null | undefined, effort: Effort | null | undefined): Promise<Effort | undefined> => {
    const f = await fitEffort(assistant as AssistantId | null | undefined, model, effort, effortSources);
    if ('refused' in f) throw new HttpError(409, 'effort-unavailable');
    return f.effort;
  };
  return { sessionTools, gatewayTools, fitChoiceEffort };
}
