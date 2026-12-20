import { pageNamed } from '../core/pages/index.ts';
import { appendLine } from '../system/store.ts';
import { makeT, type Lang } from '../shared/i18n/t.ts';
import { HttpError, invalidFields } from '../server/http.ts';
import { MODULE_DISABLED, ModuleDisabled } from '../server/routes/modules.ts';
import { Routines, type Routine } from '../core/routines.ts';
import type { CodeView } from '../core/routine-code.ts';
import { aiRunOptionsIfReady } from '../core/routine-run.ts';
import { runResults, saidOf, shortSaid } from '../core/run-results.ts';
import { makeWorktree, type NewWorktreeDeps } from '../core/new-worktree.ts';
import { routineBeyond } from '../core/session-limits/index.ts';
import type { HeldLimits } from '../shared/session-limits.ts';
import { projectId } from '../core/projects.ts';
import { KIT_LAYER } from '../core/kit.ts';
import { startPython, type PythonDownload } from './python.ts';
import type { SessionManager } from '../core/sessions.ts';
import type { Usage } from '../core/usage.ts';
import type { Gate } from '../core/gate.ts';
import type { Providers } from '../core/providers/index.ts';
import type { Worktrees } from '../core/worktrees.ts';
import type { EventHub } from '../server/events.ts';
import type { RoutinesView } from '../shared/api.ts';
import type { AssistantId } from '../shared/assistants.ts';
import { parseRef, CLAUDE } from '../shared/models.ts';
import { forbiddenPlace } from '../system/changed-files.ts';
import { personEnv } from '../system/claude-cli.ts';
import { mainCheckout } from '../system/git.ts';
import type { GitShim } from '../system/git-shim.ts';
import { folderExists } from '../system/project-info.ts';
import { repoTrusted } from '../system/repo-runners.ts';
import { runScript, withPythonCache } from '../system/run-script.ts';
import { commandPrint } from '../core/program-code.ts';
import { readTail } from '../system/tail.ts';
import { runFailureNotices, type RunNotice, type RunNoticeTexts } from '../core/routine-notices.ts';
import type { createAccess } from './access.ts';
import type { AssistantDoors } from './assistant-registry.ts';
import type { createBackground } from './background.ts';
import type { Boot } from './boot.ts';
import type { createEngine } from './engine.ts';
import type { createLibrary } from './library.ts';
import { withScriptEnv, type PersonGit } from './person-git.ts';
import type { createProjects } from './projects.ts';
import type { createRecords } from './records.ts';
import type { StartSettings } from './settings.ts';
import type { createTrust } from './trust.ts';

type Phase<F extends (...a: never[]) => unknown> = Awaited<ReturnType<F>>;

/** What mounting the routines uses of the app: its parts as the app made them, and what comes later by lambda. */
export type RoutinesDeps = Pick<Boot, 'env' | 'paths' | 'serverHome' | 'extension'>
  & Pick<StartSettings, 'settings' | 'modules' | 'forbidden' | 'bypassAllowed'>
  & Pick<Phase<typeof createEngine>, 'freeModels' | 'defaultModelFor' | 'readiness'>
  & Pick<Phase<typeof createAccess>, 'onePerson'> & {
    personGit: PersonGit;
    gitShim: GitShim;
    hub: EventHub;
    providers: Providers;
    usage: Usage;
    gate: Gate;
    sessions: SessionManager;
    assistantRegister: AssistantDoors;
    recipes: Phase<typeof createLibrary>['recipes'];
    projects: Phase<typeof createProjects>['projects'];
    repoTrust: Phase<typeof createTrust>['repoTrust'];
    owners: Phase<typeof createRecords>['owners'];
    /** A worktree name for one run of a routine. */
    runWorktreeName: (routineName: string, runId: string) => string;
    /** Who is editing each routine (set once the builders are in reach): read at each call. */
    withRoutineEditing: (v: RoutinesView) => RoutinesView;
    // Made after the routines: read at each call.
    afterClose: (record: { cwd: string; projectPath: string }, waitParked?: boolean) => Promise<void>;
    defaultRoutineMode: Phase<typeof createBackground>['defaultRoutineMode'];
    getWorktrees: () => Worktrees;
    /** The app's routines from now on: set once they are loaded, before their places are checked. */
    setRoutinesRef: (routines: Routines) => void;
    /** Tests: where the routines' Python comes from. */
    pythonDownload?: PythonDownload | undefined;
    /** A flow routine's run (wiring/flow-routines.ts, made after the routines). */
    runFlow: NonNullable<import('../core/routines.ts').RoutineDeps['runFlow']>;
    /** The limits of a routine's project (null: none; throws when they cannot be told): each run keeps them. */
    heldLimits?: (projectPath: string) => Promise<HeldLimits | null>;
    /** «Confiar en lo que hago en mi ordenador» of the routine's owner for its script's code in `cwd` (`Access.trusted`); absent: never. */
    codeTrusted?: (r: Routine, cwd: string) => boolean;
    /** The interface's language, for the line a run's log gets. */
    getLang: () => Lang;
    /** A notice for this person (wiring/person-notice.ts): a scheduled run that failed is told by it. */
    notice: (n: RunNotice) => void;
    /** Its two bodies, in the person's language now. */
    noticeTexts: () => RunNoticeTexts;
  };

/**
 * The routines (spec 6, Battuta is the scheduler), made where the app made them: how a routine's
 * assistant and model go together, its scripts' environment, its runs, the checks of where a routine
 * may live (never a forbidden place), the worktrees Battuta makes for a run or a session, and the
 * runs that were going when Battuta stopped, set right against the live sessions.
 */
export async function mountRoutines(d: RoutinesDeps) {
  const { env, paths, extension, settings, modules, forbidden, bypassAllowed, freeModels, defaultModelFor, readiness, onePerson } = d;
  const { personGit, gitShim, hub, providers, usage, gate, sessions, assistantRegister, recipes, projects, repoTrust, owners } = d;
  const { runWorktreeName, withRoutineEditing, afterClose, defaultRoutineMode } = d;
  /**
   * A routine's assistant and model go together: OpenCode with a model of a provider that serves
   * it (or its own free ones), or none while its free models are on (it picks one); Claude Code
   * with none only OpenCode uses.
   */
  const routinesFit = (assistant: string, model: string | undefined): string | null => {
    const ref = model ? parseRef(model) : null;
    if (assistant === 'opencode') {
      if (!ref) return freeModels().on ? null : 'assistant-model';
      if (ref.provider === CLAUDE) return 'assistant-model';
      return ref.provider === 'opencode' || providers.serves(ref.provider, 'opencode') ? null : 'assistant-model';
    }
    // OpenCode's own free models are OpenCode's only.
    if (ref?.provider === 'opencode') return 'assistant-model';
    return ref && ref.provider !== CLAUDE && providers.has(ref.provider) && !providers.serves(ref.provider, 'claude-code') ? 'assistant-model' : null;
  };
  /**
   * A routine script's environment, the person's whole one (spec 6): its runs and its trials from the
   * «Automatizar» tab get exactly this, and nothing else of Battuta's does. With several people sharing
   * the process, its keys stay out.
   */
  const routineScriptEnv = async () => withPythonCache(withScriptEnv(personEnv(env, { pathPrefix: await gitShim.prefix(env), shared: !onePerson, noAgent: personGit.multiUser }), personGit), paths.battutaHome);
  /**
   * Who is editing each routine, for the page it asks from. An event goes to every connected tab:
   * with several people sharing the process, it carries no one's session (each tab reads its own).
   */
  const routinesForEvent = (v: RoutinesView): RoutinesView => extension?.auth
    ? { ...v, routines: v.routines.map((r) => ({ ...r, editing: null })) }
    : withRoutineEditing(v);
  /** `battuta page-refresh <panel>`, run inside Battuta: set by Entregables (wiring/deliverables.ts), made after the routines. */
  let pageRefresh: ((q: string) => Promise<{ ok: boolean; text: string }>) | null = null;
  /**
   * A script routine's code as it is in `cwd` (spec 6, «Rutinas»): what its approval is bound to and
   * what the card to approve it again shows. A panel brought up to date runs no program of the project.
   */
  const routineCode = async (command: string[], cwd: string) => pageNamed(command) !== null
    ? { ok: true as const, print: 'battuta-page-refresh', files: [] as string[] }
    : commandPrint(command, { cwd, projectPath: cwd }, forbidden, `${paths.battutaHome}/trash/files`);
  /** As the routines read it (core/routine-code.ts): the print, each file's own, the files named and the start of its program; or why not. */
  const routineCodeOf = async (r: Routine, cwd: string): Promise<CodeView | { error: string }> => {
    const c = await routineCode(r.command ?? [], cwd);
    return c.ok ? { print: c.print, files: c.files, ...('parts' in c && c.parts ? { parts: c.parts } : {}), ...('code' in c && c.code ? { code: c.code } : {}) } : { error: c.error };
  };
  /** Since this start: what failed before it was told then, or Battuta was not there to tell it. */
  const failures = runFailureNotices({ since: Date.now(), notice: d.notice, texts: d.noticeTexts });
  const routines = new Routines({
    home: paths.battutaHome,
    publish: (type, data) => {
      hub.publish(type, type === 'routines' ? routinesForEvent(data as RoutinesView) : data);
      // A run the clock started that failed or was refused: told once (spec 6), after the list shows it.
      if (type === 'routines') failures(data as RoutinesView);
    },
    // As chosen on the card (spec 6); an older routine runs as it did: Manual, Claude Code's model.
    // A routine with a recipe sends /battuta:<recipe> with its values instead of a prompt.
    // With the assistant chosen for it; its runs never fall back to Claude Code.
    runAi: async (r: Routine, runId: string, cwd: string) => sessions.create({ ...(await aiRunOptionsIfReady(r, cwd, { recipeLaunch: (x, dir) => recipes.runLaunch(x, dir), defaultModel: (a) => defaultModelFor(a) }, readiness().ready, routinesFit)), routineRunId: runId }),
    // Checked at every run against the recipe's form as it is now; Recetas off, it does not start and says so.
    check: async (r: Routine) => (!modules.on('recipes') ? { error: 'recipe-off' } : recipes.checkRun(r)),
    runFits: (assistant, model) => routinesFit(assistant, model),
    runFlow: (r, runId) => d.runFlow(r, runId),
    assistantOff: (assistant) => !assistantRegister.on(assistant),
    codeOf: routineCodeOf,
    ...(d.codeTrusted ? { codeTrusted: d.codeTrusted } : {}),
    runScript: async (r: Routine, runId: string, cwd: string, o?: { codeTrusted?: true }) => {
      // Never in a forbidden place (spec 6): a routine from before that check, say.
      if (await forbiddenPlace(cwd, forbidden)) throw new Error('forbidden');
      // A program has the web: never in a project whose limits do not allow it, whoever made the routine.
      let held: HeldLimits | null;
      try { held = (await d.heldLimits?.(r.projectPath)) ?? null; } catch { throw new Error('limits-unknown'); }
      const beyond = held ? routineBeyond({ kind: 'script' }, held) : null;
      if (beyond) throw new Error(beyond);
      const logPath = `${paths.battutaHome}/routines/${r.id}/runs/${runId}.log`;
      // A panel brought up to date is Battuta's own work: no program started, no key in a variable.
      const panel = pageNamed(r.command ?? []);
      if (panel !== null) {
        const t0 = Date.now();
        const said = pageRefresh ? await pageRefresh(panel) : { ok: false, text: 'Battuta is still starting.' };
        for (const line of said.text.split('\n')) await appendLine(logPath, line);
        return { exitCode: said.ok ? 0 : 1, durationMs: Date.now() - t0, logPath };
      }
      // Its code changed and the owner's trust took it (routine-code.ts): the log says so first.
      if (o?.codeTrusted) await appendLine(logPath, makeT(d.getLang())('routines.codeTrusted'));
      const x = await runScript(r.command ?? [], cwd, logPath, await routineScriptEnv());
      return { ...x, logPath };
    },
    // Worktrees off: the run fails and says so, rather than running in main, where it could collide.
    newWorktree: (r: Routine, runId: string) => (modules.on('worktrees') ? newRunWorktree(r.projectPath, runWorktreeName(r.name, runId)) : Promise.reject(new Error(MODULE_DISABLED))),
    afterWorktree: async (r: Routine, path: string) => { await afterClose({ projectPath: r.projectPath, cwd: path }, true); },
    // «Lo que dijo y lo que dejó»: the run's window in the folder it ran in, and what its
    // log's end or its last message names.
    results: async (x) => {
      const tail = x.logPath ? await readTail(x.logPath, 64 * 1024).catch(() => ({ lines: [] as string[] })) : null;
      const said = tail ? saidOf(tail.lines) : shortSaid(x.message);
      const look = await runResults({ cwd: x.cwd, start: x.start, end: x.end, text: tail ? tail.lines.join('\n') : x.message ?? '', forbidden });
      return { ...look, ...(said ? { said } : {}) };
    },
    defaultMode: (model) => defaultRoutineMode(model),
    allowBypass: bypassAllowed,
    // Never «now»: it would answer a pending permission or question with this text, or cut a turn that
    // starts meanwhile. With the session quiet, «Al acabar» goes at once.
    send: (sid, text) => sessions.send(sid, text, 'after').then(() => {}),
    limitedUntil: () => settings.claudeAuth === 'key' ? null : usage.limitedUntil(),
    // Claude's plan only holds its own sessions (spec 6): a message for another provider's goes.
    isClaudeSession: (id) => (sessions.view(id)?.summary.provider ?? CLAUDE) === CLAUDE,
    // A template without a model runs with its assistant's default: held by the limit only when that is Claude's.
    defaultModel: (a) => defaultModelFor(a),
    closedToNew: () => gate.closed(),
    // Rutinas off: no routine starts; the scheduled messages still go.
    enabled: () => modules.on('routines'),
    placeForbidden: routinePlaceForbidden,
  });
  await routines.load();
  d.setRoutinesRef(routines);
  /**
   * Never saved as a routine's project (spec 6): a folder in or under a forbidden place, or
   * one whose repository's main folder is in one (a worktree outside of it). git is only asked when
   * the folder itself is allowed.
   */
  async function routinePlaceForbidden(projectPath: string): Promise<boolean> {
    if (await forbiddenPlace(projectPath, forbidden)) return true;
    const root = await mainCheckout(projectPath);
    return !!root && await forbiddenPlace(root, forbidden);
  }
  /**
   * A folder a session or routine works in: a project of the list that is there, or a folder
   * outside every project (the home, its Downloads…) that is there, is no forbidden place, and that a
   * session or routine of this person uses. What a session's deliverables, its trust and its routines
   * take as their base when there is no project.
   */
  async function baseFolder(path: string): Promise<{ id: string; path: string } | null> {
    const p = await projects.find(projectId(path)).catch(() => null);
    if (p) return p.exists ? { id: p.id, path: p.path } : null;
    if (!(await projects.isLooseFolder(path).catch(() => false))) return null;
    const used = sessions.list().some((s) => s.projectPath === path || s.cwd === path) || routines.view().routines.some((r) => r.projectPath === path);
    return used && await folderExists(path) ? { id: projectId(path), path } : null;
  }

  /** The same, by id: a project's, or the id of a folder outside every project that is in use. */
  async function baseById(id: string): Promise<{ id: string; path: string } | null> {
    const p = await projects.find(id).catch(() => null);
    if (p) return p.exists ? { id: p.id, path: p.path } : null;
    const path = [...sessions.list().map((s) => s.projectPath), ...routines.view().routines.map((r) => r.projectPath)].find((x) => !!x && projectId(x) === id);
    return path ? baseFolder(path) : null;
  }

  /** A place for a routine from the page: a shown project of the person's, or a folder outside every project in use. */
  async function personsFolder(path: string): Promise<boolean> {
    const listed = (await projects.scan()).find((p) => p.path === path);
    if (listed) return listed.exists && !listed.hidden;
    return !!(await baseFolder(path));
  }

  /**
   * Where a routine is made, as «Crear» on a card and «Nueva rutina» look at it (spec 6): never a
   * forbidden place; a worktree only with Worktrees on and git; a recipe only with Recetas on and its
   * values complete. From the page (`fromPage`), also a project of the person's (as the templates) and a
   * recipe of «Tuya» or included in Battuta, never a project's skill or Claude Code's own: «Crear» on a
   * card does not ask these, so proposals accepted today still are.
   */
  async function checkRoutinePlace(projectPath: string, o: { where?: 'main' | 'worktree' | undefined; recipe?: import('../shared/api.ts').RoutineRecipeRef | undefined; assistant?: import('../shared/assistants.ts').AssistantId | undefined; fromPage?: boolean; partialRecipe?: boolean }): Promise<void> {
    if (await routinePlaceForbidden(projectPath)) throw new HttpError(400, 'forbidden');
    if (o.fromPage && !(await personsFolder(projectPath))) throw new HttpError(400, 'not-a-project');
    if (o.where === 'worktree' && !modules.on('worktrees')) throw new ModuleDisabled('worktrees');
    if (o.where === 'worktree' && !(await mainCheckout(projectPath))) throw new HttpError(400, 'not-a-repo');
    if (!o.recipe) return;
    if (!modules.on('recipes')) throw new ModuleDisabled('recipes');
    if (o.fromPage && o.recipe.layer) {
      // A layer named: only «Tuya»'s or the one included in Battuta. One that is not listed falls to
      // the check below, which says the recipe is unknown (404).
      const named = (await recipes.list()).recipes.find((x) => x.name === o.recipe!.name && x.layer === o.recipe!.layer);
      if (named && named.layerKind !== 'library' && o.recipe.layer !== KIT_LAYER) throw new HttpError(400, 'recipe-layer');
    }
    const problem = await recipes.check(o.recipe, projectPath, o.assistant);
    // A builder's message may carry the recipe before its data is filled: the assistant writes it.
    // The recipe itself (its layer, whether it can launch) is still checked.
    if (problem && !(o.partialRecipe && problem.error === 'recipe-missing')) throw new HttpError(problem.error === 'recipe-unknown' ? 404 : 400, problem.missing?.length ? `${problem.error}: ${problem.missing.join(', ')}` : problem.error);
  }
  /**
   * The assistant a routine made from the page runs with: the one chosen, or the first ready (as the
   * templates). None ready and none chosen, or the chosen one off: refused (409), never a routine that
   * cannot start.
   */
  const pageAssistant = (chosen: AssistantId | null | undefined): AssistantId => {
    const a = chosen ?? (readiness().ready[0] as AssistantId | undefined);
    if (!a) throw new HttpError(409, 'no-assistant');
    if (!assistantRegister.on(a)) throw new HttpError(409, 'assistant-off');
    return a;
  };
  /** The core's refusals of a routine, as the API says them. */
  const routineRefusal = (e: unknown): never => {
    // A routine the core cannot parse (a name or a schedule it does not take): the page needs the field.
    if (e instanceof Error && e.name === 'ZodError') {
      const issues = (e as { issues?: readonly { path: readonly PropertyKey[]; code: string }[] }).issues ?? [];
      throw new HttpError(400, 'invalid', { fields: invalidFields(issues) });
    }
    if (e instanceof Error && e.message === 'bypass-off') throw new HttpError(409, 'bypass-off');
    if (e instanceof Error && e.message === 'forbidden') throw new HttpError(400, 'forbidden');
    if (e instanceof Error && e.message === 'assistant-model') throw new HttpError(400, 'assistant-model');
    if (e instanceof Error && e.message === 'assistant-off') throw new HttpError(409, 'assistant-off');
    // A change saved by hand since this draft opened it: refused, never written over.
    if (e instanceof Error && e.message === 'rev-changed') throw new HttpError(409, 'changed');
    if (e instanceof Error && e.message === 'not-found') throw new HttpError(409, 'unknown-routine');
    throw e;
  };
  /**
   * The worktrees Battuta makes itself (spec 6): the same checks, place and mark for a routine's run
   * and a session's. A repository not trusted writes nothing, and says why («repo-untrusted»).
   */
  const newWorktreeDeps: NewWorktreeDeps = {
    forbidden: (p) => forbiddenPlace(p, forbidden),
    repoTrusted: (root) => repoTrusted(root, repoTrust),
    owners: { record: (p) => { void owners.record(p); }, forget: (p) => { void owners.forget(p); } },
    made: (p) => d.getWorktrees().onSessionStart(p),
  };
  /** A new worktree for one run (spec 6 «Dónde»), from the HEAD; only in a git repository (spec 6). */
  async function newRunWorktree(projectPath: string, name: string): Promise<string> {
    return (await makeWorktree(newWorktreeDeps, projectPath, name, 'head')).cwd;
  }
  // The Python of the steps of code (Flujos): swept at start, downloaded the first time it is needed.
  // «Los flujos pueden llegar a la red privada» (flowsPrivateNetworks), read each time: Ajustes changes it in place.
  const python = await startPython(d.serverHome, d.pythonDownload, () => settings.flowsPrivateNetworks);
  await routines.reconcile((sid) => { const st = sessions.view(sid)?.summary.state; return st === 'running' || st === 'starting' || st === 'requires_action'; });
  return {
    routinesFit, routineScriptEnv, routinesForEvent, routines, routinePlaceForbidden, baseFolder, baseById, personsFolder,
    checkRoutinePlace, pageAssistant, routineRefusal, newWorktreeDeps, newRunWorktree, python,
    setPageRefresh: (f: (q: string) => Promise<{ ok: boolean; text: string }>) => { pageRefresh = f; },
  };
}
