import { ShortQuestions } from './core/short-question.ts';
import { shellLine } from './core/permissions.ts';
import { MailService } from './core/mail/index.ts';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { coreRouteList, type RouteInfo, type SeenRequest } from './server/http.ts';
import { EventHub } from './server/events.ts';
import { type Paths } from './system/paths.ts';
import { systemFolder } from './system/system-folders.ts';
import { writeJsonAtomic } from './system/store.ts';
import { localConversationReader } from './system/local-reader.ts';
import { runChecks, type Check } from './system/checks.ts';
import { type Settings } from './core/prefs.ts';
import { pickLang, type Lang } from './shared/i18n/t.ts';
import type { RoutinesView } from './shared/api.ts';
import { reapAgents } from './system/agent-process.ts';
import { PushJobs } from './core/push-jobs.ts';
import type { SessionManager } from './core/sessions.ts';
import { startGateway } from './mcp/gateway.ts';
import type { Connectors } from './core/connectors.ts';
import type { Principal } from './core/tenancy.ts';
import type { Team } from './core/team/index.ts';
import type { DocSearch } from './core/doc-search.ts';

import type { Routines } from './core/routines.ts';
import { ClaudeLibraryBridge } from './core/library-bridge.ts';
import { TrialPieces, TRIAL_PIECES_DIR } from './core/trial-pieces.ts';
import { RECIPE_FILES_DIR } from './system/recipe-files.ts';
import { createEngine } from './wiring/engine.ts';
import { Builders } from './core/builders.ts';
import { isTrialSummary } from './shared/automation-place.ts';

import { taskWiring } from './server/task-wiring.ts';
import { bootApp } from './wiring/boot.ts';
import { createAudit } from './wiring/audit.ts';
import { createDoor } from './wiring/door.ts';
import { createPage } from './wiring/page.ts';
import { createSettings } from './wiring/settings.ts';
import { firstRun } from './wiring/first-run.ts';
import { PersonGit, withGitEnv } from './wiring/person-git.ts';
import { createProjects } from './wiring/projects.ts';
import { createLibrary } from './wiring/library.ts';
import { createAssistants } from './wiring/assistants.ts';
import { createAppState } from './wiring/app-state.ts';
import { createHttpDeps, type AppServices } from './wiring/http/index.ts';
import { createBackground } from './wiring/background.ts';
import { createBackups } from './wiring/backups.ts';
import { createRecords } from './wiring/records.ts';
import { mountSessions } from './wiring/sessions.ts';
import { createPasses } from './wiring/passes.ts';
import { createServer } from './wiring/server.ts';
import { abortWithoutSaving, shutdown } from './wiring/shutdown.ts';
import { createAccess, sealSecrets } from './wiring/access.ts';
import { createMail } from './wiring/mail.ts';
import { createFlows, mountFlows } from './wiring/flows.ts';
import { trustRecorder } from './wiring/trust-recorder.ts';
import { appSessionOf, appsDeps, buildsOwnPage, heldLimitsOf, installsPlace, mountApps, prepareApps } from './wiring/apps.ts';
import { mountFlowRoutines } from './wiring/flow-routines.ts';
import { createFlowSessions } from './wiring/flow-sessions.ts';
import { flowDemoFolder, mountIncludedFlows } from './wiring/included-flows.ts';
import { FlowTrials } from './core/flows/index.ts';
import { parseRef, validModelRef } from './shared/models.ts';
import { createSessionTools } from './wiring/session-tools.ts';
import { createDeliverables } from './wiring/deliverables.ts';
import { createUpdates } from './wiring/updates.ts';
import { builtFrame } from './core/pages/index.ts';
import { createTrust } from './wiring/trust.ts';
import { mountRoutines } from './wiring/routines.ts';
import { mountWorktrees } from './wiring/worktrees.ts';
import { createAutomation, cleanAutomationAtStart, createAutomationView, createTrials, resumeTrialsAtStart, createRoutineChange, createPieces, createDrafts } from './wiring/automation/index.ts';
import { taskProjectDeps } from './server/task-project-deps.ts';
import type { ModulesView } from './shared/modules.ts';


import { sessionContext as makeSessionContext } from './wiring/session-context.ts';

/** A worktree name for one run of a routine: its name's first words and the run's id (spec 6 names). */
export function runWorktreeName(routineName: string, runId: string): string {
  const words = routineName.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  return `${(words || 'routine').slice(0, 30).replace(/-+$/, '')}-${runId.replace(/[^a-z0-9]/gi, '').slice(0, 8).toLowerCase()}`;
}
import { stopRunningScripts } from './system/run-script.ts';
import type { SessionSummary } from './shared/api.ts';
import { isDirectory, realPathNow } from './system/fsinfo.ts';
import { createRestart, restartKindOf } from './wiring/restart.ts';
import { drainWaitsFor } from './core/gate.ts';
import { describeWork } from './system/wait-free.ts';
import type { SelfUpdateWait } from './shared/api.ts';
import { resolveClaude, type ResolvedClaude } from './system/claude-cli.ts';
import { GitShim } from './system/git-shim.ts';
import { makeT, type Key } from './shared/i18n/t.ts';
import { personNotice } from './wiring/person-notice.ts';
import { firstReadyAssistant } from './shared/assistants.ts';
import { History, DEFAULT_DAYS } from './system/history.ts';
import { FileHistory } from './core/history.ts';
import { UnreadableFolders } from './core/unreadable.ts';
import type { AppOptions } from './wiring/app-options.ts';
export type { AppOptions } from './wiring/app-options.ts';

export interface App {
  port: number;
  token: string;
  paths: Paths;
  /** Who is acting: the person at start (one, on a computer), not a different one per request. */
  principal: Principal;
  hub: EventHub;
  settings: Settings;
  sessions: SessionManager;
  routines: Routines;
  /** The mail module: accounts, its state (newer or unreadable mail.json) and its sync. */
  mail: MailService;
  /** Historial: the versions kept, and their daily sweep. */
  history: { store: History; sweep(): Promise<{ dropped: number; removed: number }> };
  /** The worktrees' daily sweep now (tests; normally at start and every 24 h, spec 6). */
  cleanup: { sweep(): Promise<void> };
  /** One pass of the search index now (tests; normally it runs on its own). */
  reindex(): Promise<void>;
  /** Documental: its passes (tests run one with `pass()`) and its state. */
  documents: DocSearch;
  /**
   * SIGTERM with `BATTUTA_DRAIN_SECONDS`: nothing new starts from now on, and it resolves
   * when what was working has ended or after `maxMs`, with what was still working.
   */
  drain(maxMs: number): Promise<SelfUpdateWait[]>;
  /** The terminals held now, as `kind/id/n` (tests: none left behind). */
  terminals(): string[];
  /** Short questions to a model: direct or sealed, with its daily budget and its Uso line. */
  shortQuestions: ShortQuestions;
  /** The core's own routes, without the extension's (tests: the one-person door covers them all). */
  routes(): RouteInfo[];
  close(): Promise<void>; closeLost(): Promise<void>;
}

export const DEFAULT_WEB_ROOT = fileURLToPath(new URL('../web/dist/', import.meta.url));

export function systemLang(env: Record<string, string | undefined>): Lang {
  return pickLang([env.LC_ALL, env.LC_MESSAGES, env.LANG, Intl.DateTimeFormat().resolvedOptions().locale].filter((x): x is string => !!x));
}

export { loadSettings } from './wiring/settings.ts';

/**
 * A value that several parts of createApp write (`lang`, `checks`): each part reads and writes it
 * through the box, so a part moved to its own file still sees the value of now.
 */
function box<T>(value: T): { get(): T; set(next: T): void } {
  return { get: () => value, set: (next) => { value = next; } };
}

/** Wires every piece together. The only place that knows them all. */
export async function createApp(opts: AppOptions = {}): Promise<App> {
  const { env, container, selfRoot, packaged, install, selfStart, basePaths, core, extension, tenancy, principal, ownsRequest, administers, peopleOf, madeHome, paths, serverHome, restored, dataStore, dataStoreError, storeSnapshot, storeMade, notifyPerson } = await bootApp(opts);
  const auditLog = createAudit({ tenancy, principal, extension, peopleOf });
  const { writeAudit, personOf } = auditLog;
  // The installation's apps, read before the catalogue and the forbidden places are (wiring/apps.ts).
  const preparedApps = await prepareApps({ env, extensionApps: extension?.apps ?? [], outside: [paths.battutaHome, paths.cloneDir], extensionRoutes: extension?.routes ?? [], page: { webRoot: opts.webRoot ?? DEFAULT_WEB_ROOT, selfRoot, mayBuild: buildsOwnPage({ install, extension: !!extension, tenancy: !!opts.tenancy, webRoot: !!opts.webRoot }) }, installs: installsPlace(paths.battutaHome, !!extension) });
  const start = await createSettings({ opts, env, paths, basePaths, serverHome, madeHome, selfRoot, onModules, appFolders: preparedApps.folders });
  const { settings, forbidden, connectedFolders, token, sessionsSince, settingsFile, before, firstTimeParent, firstTimeParentHasContent, modules, bypassAllowed, assertBypassAllowed } = start;

  const page = await createPage({ env, paths });
  const { brand } = page;
  // One resolver for the whole app (spec 3): forced, PATH, bundled.
  // Tests and the demo pass a fake engine: do not probe the host's real CLI for them.
  const fakeEngine = !!opts.engine || env.BATTUTA_ENGINE === 'fake';
  const syntheticClaude: ResolvedClaude = { source: 'path', path: '/test/claude', version: 'test', ok: true, forced: false, needsShell: false, pathFailed: null, pathVersion: 'test', bundledVersion: 'test' };
  const claude = fakeEngine && !env.BATTUTA_CLAUDE_PATH ? syntheticClaude : await resolveClaude(env);
  // With several people, the commit author is the person's, in their folder; one person keeps the
  // process's global git config, as before.
  const personGit = await PersonGit.load(extension || opts.tenancy ? join(paths.battutaHome, 'git-author.json') : null);
  const checks = box<Check[]>(await runChecks(personGit.ghEnvFor(env), claude, personGit.checks));
  // The person's choice, the server's (a version before, or its default), the detected one, the system's.
  const lang = box<Lang>(page.ui.language ?? settings.language ?? page.ui.detectedLanguage ?? systemLang(env));
  // macOS without the command line tools: Battuta's own git first on the PATH of the sessions
  // and routines it launches, so /usr/bin/git never opens the offer to install them. Not the terminal.
  const gitShim = new GitShim({ home: paths.battutaHome, lang: () => (lang.get() === 'en' ? 'en' : 'es') });
  const door = createDoor({ opts, env, container, extension, settings, token, sessionsSince, fakeEngine, getLang: () => lang.get(), serverHome });
  const { hub, listen, auth, codes, othersSeen, canClose, localDialogAvailable, localSignIn, passkeys } = door;
  /** The team, once its store is loaded (before any session starts). */
  let teamRef!: Team | null;
  // The reader door is made here, once: every read of Claude Code's conversations and registry goes
  // through it, and nothing else builds one.
  const { reader, activity, transcriptOf, projects, historyRead, history, historyTail, transcriptSince } = await createProjects(withGitEnv(personGit, { reader: localConversationReader(paths.claudeHome), paths, settings, forbidden, firstTimeParent, getLang: () => lang.get(), teamActivity: (id) => teamRef?.activity(id) ?? [], ...(container || listen.publicOrigin || extension || opts.tenancy ? { systemFolders: { homes: [paths.userHome] } } : {}) }));
  const apps = await mountApps(preparedApps, appsDeps({ paths, dataStore, principal, projects, settings, modules, hub, sessions: () => sessionsRef, later: () => ({ deliverables, trash, exporter, mail, langOf: langFor, restartKind: () => restartKindOf(container, selfUpdate), pageFrame: async (script) => (await builtFrame(assets, script))?.html ?? null }) }));
  /** The limits a project holds its sessions to: its app's, when an app owns it. */
  const heldLimits = heldLimitsOf(apps);
  /** The user took part in `id` (spec 6): see sessionRoutes' UserTookPart. */
  const tookPart = (id: string, text?: string) => {
    const v = sessionsRef?.view(id)?.summary;
    coordinatorCap.reset(id);
    if (!v?.parentId) return;
    coordinatorCap.reset(v.parentId);
    if (text?.trim()) coordinatorCap.copy(v.parentId, id, v.name, text.trim());
  };
  // — Routines (spec 6): Battuta is the scheduler —
  let routinesRef: Routines | null = null;
  /** Session events the routines follow: a run's session asks, finishes or fails; a deleted one drops its scheduled messages. */
  const onPublished = (type: string, data: unknown) => {
    // «Retomar N sesiones» stays right by itself: one followed by hand, closed or deleted leaves it.
    if ((type === 'session' || type === 'session-removed') && restartPhase.closeOffer !== null) publishCloseResume();
    // propose_session (spec 6): a deleted or let-go proposer takes its proposals with it.
    if (type === 'session-removed') sessionProposals.dropForSession((data as { id: string }).id);
    // Its skill and recipe proposals too (they would come back after a restart otherwise),
    // and the task it proposed.
    if (type === 'session-removed') library.dropForSession((data as { id: string }).id);
    if (type === 'session-removed') tasks.proposals.dropForSession((data as { id: string }).id);
    // The cap and the copies (spec 6): nothing kept of a session deleted or let go.
    if (type === 'session-removed') { coordinatorCap.forget((data as { id: string }).id); teamRef?.forget((data as { id: string }).id); }
    // A pin goes with whatever takes the session out of «open»: one place for every way of closing.
    if (type === 'session-removed') void page.unpinGone((id) => id === (data as { id: string }).id, (kind, value) => hub.publish(kind, value));
    if (type === 'session' && (data as SessionSummary).status !== 'open') void page.unpinGone((id) => id === (data as SessionSummary).id, (kind, value) => hub.publish(kind, value));
    // What an app's session was told: forgotten when it closes or goes.
    const gone = type === 'session-removed' ? (data as { id: string }).id : type === 'session' && (data as SessionSummary).status !== 'open' ? (data as SessionSummary).id : null;
    if (gone) apps.registry.sessionGone(gone);
    const r = routinesRef;
    if (!r) return;
    if (type === 'session-removed') void r.dropForSession((data as { id: string }).id);
    if (type === 'session-removed') void drafts.set((data as { id: string }).id, '').catch(() => {});
    // Deleted or let go: nothing more of it to follow, nor its list to keep in memory.
    if (type === 'session-removed') generated.forget((data as { id: string }).id);
    if (type === 'session-removed') tasks.removed((data as { id: string }).id);
    if (type !== 'session') return;
    const s = data as SessionSummary; tasks.published(s);
    // A draft's trial has its own life (its result, its permission cards).
    if (isTrialSummary(s)) { builderTrialEvent?.(s); return; }
    if (!s.routineId) return;
    const finished = (s.state === 'idle' || s.state === 'dormant' || s.state === 'closed') && s.lastTurnOk !== null;
    // Worked in this Battuta: only such a run closes by itself (its outcome is kept across a restart,
    // But a run the person reopened before it must not close again after it).
    if (s.state === 'running' || s.state === 'starting' || s.state === 'requires_action') workedHere.add(s.id);
    // What the run said and left is looked at when it ends, before a worktree run closes.
    const settled = r.onSession(s.id, { asks: s.asks.length, finished, ok: s.lastTurnOk, unseen: s.unseen, ended: s.state === 'closed' || s.status !== 'open', lastText: s.lastText, ...(s.startError ? { failed: s.startError } : {}) }).catch((e: unknown) => console.error('routine run:', e));
    // «Al terminar», by the setting the run ended under (`run.notify`), never the routine's of now: a
    // run that went fine waits in Te toca only «siempre», or «si deja algo nuevo» when the look at its
    // end found something. Known once that look is over.
    const fine = finished && !!s.lastTurnOk;
    const quiet = async () => {
      await settled;
      await r.looked(s.id);
      const run = r.runOfSession(s.id);
      const n = run?.notify ?? r.view().routines.find((x) => x.id === s.routineId)?.notify;
      return n === 'problems' || (n === 'files' && !run?.files?.length);
    };
    if (fine && s.unseen) void quiet().then((yes) => { if (yes) void sessionsRef?.markSeen(s.id); });
    // A run in its own worktree that went fine, with nobody waiting to look at it, closes: the usual
    // rule of a closed worktree follows (spec 6): clean and merged to the trash, else «parado».
    const inWorktree = s.cwd !== s.projectPath && r.view().routines.some((x) => x.id === s.routineId && x.runs.some((run) => run.sessionId === s.id && run.worktree === s.cwd));
    // Once: a run reopened or written to afterwards is the user's, and stays open.
    if (inWorktree && fine && workedHere.has(s.id) && s.status === 'open' && s.state !== 'closed' && !s.asks.length && !s.queue.length && !autoClosedRuns.has(s.id)) {
      autoClosedRuns.add(s.id);
      void quiet().then((yes) => { if (yes) setImmediate(() => void sessionsRef?.close(s.id).catch(() => {})); });
    }
  };
  let sessionsRef: SessionManager | null = null; let buildersRef: Builders | null = null;
  /** The assistant phase's converter, read when «Exportar a Word» is asked (the tasks are wired first). */
  let taskExporter: import('./system/export/exporter.ts').Exporter | null = null;
  const tasks = taskWiring({
    exporter: () => taskExporter,
    store: dataStore, person: principal, sessions: () => sessionsRef, folderExists: isDirectory,
    publish: (t, d) => hub.publish(t, d), shown: () => deliverables.marked(), defaultMode: () => settings.defaults.permissionMode,
    texts: makeT(lang.get()) as unknown as import('./core/tasks/index.ts').TaskTexts,
    limits: { openChildren: () => settings.team.openChildren, activeChildren: () => teamRef?.activeCount() ?? 0 }, team: () => teamRef, worktrees: (projectPath) => worktrees.forProject(projectPath),
    persistProposals: () => proposalFile.write(),
    // A held project's sessions keep their tasks in it (its limits; unknown counts as held).
    heldProject: async (path) => (await heldLimits(path).catch(() => 'unknown' as const)) !== null,
    // A task a session creates or starts in another folder is only one of the person's projects,
    // never a system folder (the home, its Library…).
    ...taskProjectDeps(projects, paths.userHome, modules, { worktrees: () => worktrees, refreshParked: () => refreshParked(), refreshStartup: () => refreshStartup() }),
  });
  /** Battuta is closing: a trial turn cut now is interrupted, not failed. */
  let shuttingDown = false;
  let tryFlowRef: ((sessionId: string) => import('./engine/engine.ts').BattutaTool) | null = null;
  let checkFlowRef: ReturnType<typeof mountFlowRoutines>['check'] | null = null;
  /** Whether a folder is one of the person's projects (wiring/routines.ts), once the routines are made. */
  let personsFolderRef: ((path: string) => Promise<boolean>) | null = null;
  /** The builder's trial follow-up and its permission answers, once the builders are made. */
  let builderTrialEvent: ((s: SessionSummary) => void) | null = null;
  let builderAnswerHook: ((id: string, a: { kind: string; decision?: string }) => void) | null = null;
  const autoClosedRuns = new Set<string>();
  const workedHere = new Set<string>();
  // What every Battuta session is told at start, in the person's language (wiring/session-context.ts).
  const sessionContext = makeSessionContext({
    modules, lang: () => lang.get(), team: (id) => teamRef?.enabled(id) ?? false, container: !!container,
    appNote: (id) => { const s = appSessionOf(sessionsRef, id); return s ? apps.noteFor(s) : null; },
    parent: (id) => {
      const child = sessionsRef?.view(id)?.summary;
      if (!child?.parentId) return null;
      const parent = sessionsRef?.view(child.parentId)?.summary;
      return { id: child.parentId, ...(parent ? { name: parent.name } : {}) };
    },
  });
  // Biblioteca: Battuta's own folder of skills, and its bridge to Claude Code (see core/library-bridge.ts).
  const libraryPhase = await createLibrary({ paths, settings, modules, forbidden, projects, hub, getLang: () => lang.get(), getSessions: () => sessionsRef, getBuilders: () => buildersRef, inBuilderQueue: (key, run) => inBuilderQueue(key, run), publishAutomation: (id) => publishAutomation(id), tasks });
  const { library, ownPieces, refreshOwnPieces, creationOfPiece, pieceIntoDraft, slashMenu, recipes, sessionProposals, proposalFile, coordinatorCap, copiesFor } = libraryPhase;


  // A copy deleted from Entregables goes back into its folder of copies, inside the data folder.
  // A purged session takes its automation link with it, once it is really gone (D4). The purge at
  // start runs before the links are read: what it saw waits here and is applied after they are.
  const purgedBeforeLinks: string[] = [];
  let purgeAutomation: ((sessionId: string) => Promise<void>) | null = null;
  /** Stops the script trials of a session's draft (its session closed or went to the Trash); set below. */
  let stopDraftScripts: ((sessionId: string) => Promise<void>) | null = null;
  const accessPhase = await createAccess({ opts, env, paths, serverHome, principal, extension, reader, forbidden, onPurge: (id) => { if (purgeAutomation) return purgeAutomation(id); purgedBeforeLinks.push(id); } });
  const { trash, rules, access, secrets, onePerson } = accessPhase;
  /** The short questions are built further down, after the mail service: every draft resolves them then. */
  let shortQuestionsForMail: () => ShortQuestions | undefined = () => undefined;
  const { mail, allRules } = await createMail({ opts, paths, secrets, principal, dataStore, modules, access, rules, tenancy, hub, listen, auth, getShortQuestions: () => shortQuestions, getQuestions: () => shortQuestionsForMail(), getLang: () => lang.get(), notifyPerson, nativeOn: () => settings.notifications === 'on' && (!opts.engine || !!opts.nativeNotifications), routines: () => routinesRef, ...(container || extension || opts.tenancy ? { privateNetworks: () => settings.allowPrivateNetworks } : {}) });
  const { flowRecords, flowCards, flowRegister, onDecided } = createFlows({ dataStore, principal, tenancy, publish: (t, data) => hub.publish(t, data) });
  /** A flow routine's run (wiring/flow-routines.ts), made after the routines: read when a run starts. */
  let flowRunRef: import('./core/routines.ts').RoutineDeps['runFlow'] | null = null;
  const personChecks = { secrets, onePerson, get author() { return personGit.multiUser ? personGit.current : undefined; } };
  checks.set([...checks.get().filter((c) => c.id !== 'secrets'), await sealSecrets({ secrets, onePerson, env })]);
  // The engine and the start-up (wiring/engine.ts): what later phases write goes through enginePhase.
  const enginePhase = await createEngine({ env, container, extension, paths, serverHome, selfRoot, opts, listen, hub, settings, settingsFile, secrets, restored: restored !== null, checks, personGit, personChecks, fakeEngine, resolved: claude, syntheticClaude });
  const { opencodeRelease, opencodePlatform, isServer, providers, assistantSettings, assistantServes, freeModels, usage, drafts, claudeAuth, sdkStore, levels, defaultModelFor, startupFor, readiness, claudeView, answerPrepare, refreshStartup, recheckEngine, levelCatalogs, modelQuery, onCatalog, modelServed, engine, switches, canonModel } = enginePhase;
  /**
   * «Probar» a recipe or skill without saving it: its draft's piece, for its trial's session only, in
   * the person's own run folder (src/core/trial-pieces.ts).
   */
  // Which trial a session runs: its own mark, written before its process starts.
  const trialPieces = new TrialPieces(join(paths.battutaHome, 'run'), (sessionId) => sessionsRef?.view(sessionId)?.summary.automation?.trialId);
  // The claude Estado found; older than the bridge needs, the sessions use the SDK's own copy.
  const libraryBridge = new ClaudeLibraryBridge({
    // Biblioteca off: no package for the sessions; live ones lose it on the next refresh.
    inner: engine, runDir: join(paths.battutaHome, 'run'), source: async () => (modules.on('library') ? library.packageSource() : []), forbidden, allowed: [join(paths.claudeHome, 'skills')],
    // A trial's session sees its draft's piece; the trials' folder is looked at by the start below.
    overlay: (sessionId, winners) => trialPieces.overlay(sessionId, winners), keep: [TRIAL_PIECES_DIR, RECIPE_FILES_DIR],
    claudeVersion: claude.pathVersion, claudeForced: claude.forced,
    onStatus: (v) => { library.setBridge(v); hub.publish('settings', { library: v }); hub.publish('library', {}); },
    // A session started again without its package asks the same as every launch does.
    allowBypass: bypassAllowed,
  });
  library.setBridge(libraryBridge.view());
  // Before any session starts: what a crash left in run/ goes.
  await libraryBridge.start();
  // Once the open sessions have the new package, their «/» lists are asked again.
  const refreshPackage = () => libraryBridge.refresh().then(() => { sessions.commandsChanged(); hub.publish('commands', {}); });
  library.onChange((what) => { hub.publish('library', {}); if (what === 'pieces') void refreshPackage(); });
  // «Ficheros que escribió»: the files a command made.
  // Historial: its folder is a parameter.
  const historyStore = new History({ home: join(paths.battutaHome, 'history'), forbidden, env });
  // Project folders the system does not let Battuta read: Estado, Buscar and `battuta doctor`.
  const unreadable = new UnreadableFolders({
    save: (data) => writeJsonAtomic(join(paths.battutaHome, 'unreadable.json'), data),
    publish: () => hub.publish('settings', { unreadable: unreadableView() }),
  });
  const unreadableView = () => ({ mac: process.platform === 'darwin', folders: unreadable.list() });
  await unreadable.start();
  const fileHistory = new FileHistory({
    unreadable: { note: (root) => unreadable.note(root, 'history'), clear: (root) => unreadable.clear(root, 'history') },
    realPath: realPathNow,
    store: historyStore,
    on: () => modules.on('history'),
    session: (id) => { const v = sessionsRef?.view(id)?.summary; return v ? { cwd: v.cwd, name: v.name, projectPath: v.projectPath, temp: paths.temp } : null; },
    days: () => settings.historyDays ?? DEFAULT_DAYS,
  });
  // The agents (assistants that are not Claude Code) a Battuta that died left running end now, and
  // only those: their pid and start time are written down where each one starts (spec 5).
  const agentRegistry = join(paths.battutaHome, 'run', 'agents.json');
  void reapAgents(agentRegistry).catch(() => {});
  // Claude Code's engine as sessions use it: through the Library's bridge, with Historial's hook.
  const claudeEngine = fileHistory.engine(libraryBridge);
  // The trace of a short question is made with the sessions, further down; read when a question asks.
  let tracingRef: import('./core/tracing/index.ts').Tracing | null = null;
  const assistants = await createAssistants({ opts, env, paths, serverHome, container, extension, tenancy, principal, listen, settings, library, modules, forbidden, hub, providers, usage, trialPieces, fileHistory, libraryBridge, claudeEngine, sessionContext, ...switches, opencodeRelease, opencodePlatform, freeModels, readiness, getLang: () => lang.get(), getSessions: () => sessionsRef, onBinaryChange: () => enginePhase.onBinaryChange(), setReadyBinary: (binary) => { enginePhase.readyBinary = binary; }, limitsChanged, engine, claude, agentRegistry, getTracing: () => tracingRef, ...(personGit.multiUser ? { gitEnv: () => personGit.env } : {}) });
  const { viaLauncher, opencodeBinary, opencodeSkillsDir, opencodeRecipeFilesDir, opencodeRecipeFiles, opencodeModels, opencodeLevels, assistantRegister, programView, attachedRead, shortQuestions, exporter, exportedFiles } = assistants;
  taskExporter = exporter;
  shortQuestionsForMail = () => shortQuestions;



  const records = await createRecords({ env, paths, settings, modules, hub, forbidden, trash, projects, connectedFolders, fileHistory, multiUser: !!(opts.tenancy || extension), getSessions: () => sessionsRef, baseFolder: (path) => baseFolder(path) });
  const { generated, owners, sameFolder, ownWorktree, changing, copiesForbidden, deliverables, linked, turnTexts, linkedAnswer, restoreTrash, deliverableChecks, tracker } = records;



  // The prepared restart, the gate and the resume after it (wiring/restart.ts): sessions, routines and
  // whatWorks are made further down and read when used.
  const restartPhase = createRestart({
    container, principal, ownsRequest, administers, canClose, library, sessionProposals, proposalFile, opts, hub, modules, getLang: () => lang.get(),
    getSessionsRef: () => sessionsRef, getSessions: () => sessions, getRoutines: () => routines, whatWorks: () => whatWorks(),
  });
  const { gate, restartPrep, pendingNow, closeResumeView, publishCloseResume, resumeAtStart, restartRoutes } = restartPhase;
  /** The person's connectors, made after the sessions: the session tools read them when they run. */
  let connectors: Connectors | null = null;
  /**
   * The connector gateway: one MCP server, `battuta`, on
   * 127.0.0.1, started right before the server listens (a failure there closes it again). The key
   * lives in memory and each session gets its own credential; every call leaves its audit line, and
   * a tenancy that requires the record refuses it otherwise.
   */
  let gateway: Awaited<ReturnType<typeof startGateway>> | null = null;
  const { folderTrust, repoTrust, repoTrustStateOf, trustRouteDeps, trustGate } = await createTrust({ paths, forbidden, hub, readsFolderSettings: (assistant) => assistant === 'claude-code' });
  /** «Subir», every button's (the panel, after «Juntar con main»): one push at a time per repository. */
  const pushJobs = new PushJobs({ ...(personGit.multiUser ? { gitEnv: () => personGit.env } : {}) });
  const builders = new Builders(paths.battutaHome);
  buildersRef = builders;
  const { sessionTools, gatewayTools, fitChoiceEffort } = createSessionTools({
    modules, paths, forbidden, library, recipes, pieceIntoDraft, sessionProposals, coordinatorCap, copiesFor, tasks, trash, access, secrets, allowPrivate: () => settings.allowPrivateNetworks === true, scriptEnv: () => routineScriptEnv(), lang: () => lang.get(),
    deliverables, exporter, exportedFiles, opencodeLevels, assistantRegister, providers, modelQuery, assistantServes, modelServed,
    getSessions: () => sessionsRef, getRoutines: () => routinesRef, getTeam: () => teamRef, getBuilders: () => buildersRef,
    getConnectors: () => connectors,
    getTryFlow: () => tryFlowRef, getCheckFlow: () => checkFlowRef, getPersonsFolder: () => personsFolderRef,
    routinesFit: (assistant, model) => routinesFit(assistant, model),
    inBuilderQueue: (key, run) => inBuilderQueue(key, run),
    publishAutomation: (id) => publishAutomation(id), mail, personId: principal.id, heldLimits, canonModel, apps,
  });
  const { sessions, chatLog, tracing, setAllowedOnce } = await mountSessions({
    parts: {
      assistants: assistantRegister, attachedRead, builders, bypassAllowed, changing, claudeAuth, claudeEngine,
      coordinatorCap, copiesFor, creationOfPiece, drafts, env, folderTrust, forbidden, gate, generated, gitShim,
      historyRead, hub, levels, limitsChanged, linked, modules, notifyPerson, onCatalog, onPublished, opts, ownPieces,
      opencodeRecipeFiles, opencodeRecipeFilesDir,
      ownWorktree, paths, pendingNow, personGit, projects, providers, reader, readiness, recheckEngine, recipes, rules, secrets, sessionContext,
      sessionTools, settings, transcriptOf, transcriptSince, trash, trialPieces, turnTexts, usage, appsActivity: apps.observe,
      // A project's limits hold even with its app's module off: they protect its data. Known once its app has started.
      projectLimits: heldLimits, freeTools: () => apps.registry.freeTools(),
      trusted: (id, what) => access.trusted({ kind: 'session', id, for: access.actor().id }, what),
    },
    opts, extension, tenancy, principal, listen, auth, writeAudit, fakeEngine, access, proposalFile, deliverables, page, enginePhase,
    getLang: () => lang.get(), afterClose: (record) => afterClose(record),
    // Made or set after the sessions: read when used.
    getSessionsRef: () => sessionsRef, getTeamRef: () => teamRef, getGateway: () => gateway, getRoutines: () => routines,
    getWorktrees: () => worktrees, getNewWorktreeDeps: () => newWorktreeDeps, getPublishEditingViews: () => publishEditingViews,
    getStopDraftScripts: () => stopDraftScripts,
    setSessionsRef: (s) => { sessionsRef = s; }, setConnectors: (c) => { connectors = c; },
  });
  tracingRef = tracing;
  /** Decorates a routines view with who is editing each one (4B); set once the builders are in reach. */
  let withRoutineEditing: (v: RoutinesView) => RoutinesView = (v) => v;
  /** The routines and the Library say again who is editing what (a tab keeps, or drops, its «Descartar»). */
  let publishEditingViews: () => void = () => {};
  const routinesPhase = await mountRoutines({
    env, paths, serverHome, extension, pythonDownload: opts.pythonDownload, settings, modules, forbidden, bypassAllowed, freeModels, defaultModelFor, readiness, onePerson,
    personGit, gitShim, hub, providers, usage, gate, sessions, assistantRegister, recipes, projects, repoTrust, owners, runWorktreeName,
    withRoutineEditing: (v) => withRoutineEditing(v),
    // Made after the routines: read when used.
    afterClose: (record, waitParked) => afterClose(record, waitParked), defaultRoutineMode: (model) => defaultRoutineMode(model),
    getWorktrees: () => worktrees,
    setRoutinesRef: (r) => { routinesRef = r; },
    runFlow: (r, runId) => (flowRunRef ? flowRunRef(r, runId) : Promise.resolve({ status: 'failed' as const, error: 'no-flows' })),
    heldLimits,
    // A script's code that changed, through the one door of trust: its command where it runs, in its project.
    codeTrusted: (r, cwd) => access.trusted({ kind: 'routine', id: r.id, for: access.actor().id }, { kind: 'program', command: shellLine(r.command ?? []), cwd, roots: [...new Set([cwd, r.projectPath])], said: `${r.name} · ${shellLine(r.command ?? [])}`.slice(0, 300) }),
    getLang: () => lang.get(),
    notice: personNotice({ hub, settings, opts, notifyPerson }),
    noticeTexts: () => { const tr = makeT(lang.get()); return { failed: tr('notify.failed'), code: tr('notify.routineCode') }; },
  });
  const { routinesFit, routineScriptEnv, routinesForEvent, routines, routinePlaceForbidden, baseFolder, baseById, personsFolder, python, setPageRefresh } = routinesPhase;
  personsFolderRef = personsFolder;
  const { checkRoutinePlace, pageAssistant, routineRefusal, newWorktreeDeps, newRunWorktree } = routinesPhase;
  /** «Los flujos pueden llegar a la red privada», read each time: Ajustes changes it in place. */
  const flowsPrivate = () => settings.flowsPrivateNetworks === true;
  ({ tryFlow: tryFlowRef } = await mountFlows({
    forbidden, deny: [paths.battutaHome, serverHome], access, python, placeForbidden: routinePlaceForbidden, repoTrust, getSessions: () => sessionsRef,
    questions: shortQuestions, exporter, dataStore, principal, lang: () => lang.get(), closing: () => shuttingDown, onePerson, connectors: () => connectors, privateNetwork: flowsPrivate, heldLimits, canonModel,
  }));
  const flowSessions = createFlowSessions({
    modules, routines: () => routines, sessions: () => sessionsRef, getLang: () => lang.get(), readiness, placeForbidden: routinePlaceForbidden, trustGate,
    records: flowRecords, register: flowRegister, forbidden,
  });
  const flowRoutines = mountFlowRoutines({
    records: flowRecords, cards: flowCards, storeMade, trials: dataStore ? new FlowTrials({ store: dataStore, person: principal }) : null,
    python, forbidden, deny: [paths.battutaHome, serverHome], questions: shortQuestions, exporter, onePerson, principal, modules,
    routines: () => routines, sessions: () => sessionsRef, tryFlow: () => tryFlowRef, audit: (e) => tenancy.audit.record(e), convertsOf: flowSessions.convertsView, connectors: () => connectors, privateNetwork: flowsPrivate, mail, tracing, heldLimits, canonModel,
    // A routine's reach (web, connectors, private network) was chosen when it was created; trust only takes the box of the enclosure.
    trusted: (routineId, said) => access.trusted({ kind: 'routine', id: routineId, for: access.actor().id }, { kind: 'flow-code', goesOut: false, said }),
    serviceOf: (model) => {
      if (!validModelRef(model)) return null;
      const id = parseRef(model).provider;
      return { provider: id, name: providers.views().find((p) => p.id === id)?.name ?? id };
    },
    ...(container || listen.publicOrigin || extension || opts.tenancy ? { pickSystem: async (real: string) => systemFolder(real, { homes: [paths.userHome] }) } : {}),
    demoRoot: join(firstTimeParent, flowDemoFolder), kept: { battutaHome: paths.battutaHome, userHome: paths.userHome, trash },
    ...(opts.flowTest ? { test: opts.flowTest } : {}),
  });
  flowRunRef = flowRoutines.runFlow;
  onDecided((routine) => void flowRoutines.continueDecided(routine));
  checkFlowRef = flowRoutines.check;
  const worktreesPhase = await mountWorktrees({
    paths, settings, settingsFile, forbidden, owners, sameFolder, ownWorktree, personGit, hub, sessions, routines, projects, repoTrust, rules, coordinatorCap,
    getLang: () => lang.get(), getSessionsRef: () => sessionsRef, tracing,
    // Made after the worktrees: read when used.
    getLastLive: () => getLastLive(),
    setTeamRef: (t) => { teamRef = t; },
  });
  const { worktrees, team, routineRepos, refreshParked, afterCloseRule, afterClose } = worktreesPhase;
  // What «Confiar en lo que hago en mi ordenador» lets through: the session's Activity, else the audit.
  access.onTrusted = trustRecorder({ session: (id) => !!sessions.view(id), record: (id, said) => team.recordTrusted(id, said), audit: (e) => tenancy.audit.record(e), principal: principal.id });
  await builders.load();
  const automation = createAutomation({ builders, trialPieces, sessions, opencodeSkillsDir, rules });
  const { releaseTrialPiece, builderEvictOrThrow, scriptTrials, scriptTrialRuns, scriptTrialRunOf, interruptedTrials, letTrialGo } = automation;
  setAllowedOnce((id, o) => automation.noteAllowedOnce(id, o));
  stopDraftScripts = automation.stopDraftScripts;
  purgeAutomation = automation.purgeAutomation;
  await cleanAutomationAtStart({ purgeAutomation: automation.purgeAutomation, builderEvict: automation.builderEvict, releaseTrialPiece, builders, trialPieces, sessions, routines, trash, purgedBeforeLinks });
  // The demo project: this person's answer to its question lives in their data folder.
  // One whose folder had projects or routines from before this version is not asked.
  const background = await createBackground({ opts, env, paths, before, projects, firstTimeParent, getLang: () => lang.get(), sessions, routines, trash, deliverables, restoreTrash, forbidden, catalogModels: () => enginePhase.catalog.models, afterCloseRule, worktrees, settings, modules, hub, reader, unreadable, connectedFolders, claudeOn: switches.claudeOn, engine, gitShim, claude, notifyPerson, routineRepos, setLiveOutsideCwds: (next) => { worktreesPhase.liveOutsideCwds = next; }, setCloudRoutines: (next) => { enginePhase.cloudRoutinesRef = next; } });
  const { demoProject, defaultRoutineMode, sweep, external, projectDelete, pollLive, indexer, docs, docsPass, indexPass, mentionFiles, recentBranches, cloud, sizeCache, getLastLive, getLastShown } = background;
  // «Incluidos en Battuta» in Flujos: «Usar» and the real demo (plan of Flujos, C4).
  const includedFlows = mountIncludedFlows({
    projects, projectDelete, routines: () => routines, records: flowRecords, flow: flowRoutines, forbidden, deny: [paths.battutaHome, serverHome], onePerson,
    ...(container || listen.publicOrigin || extension || opts.tenancy ? { system: async (real: string) => systemFolder(real, { homes: [paths.userHome] }) } : {}),
    assistant: () => opts.includedFlowTest ? opts.includedFlowTest.assistant ?? undefined : firstReadyAssistant(readiness().ready),
    modelOf: (assistant) => opts.includedFlowTest ? opts.includedFlowTest.model ?? undefined : defaultModelFor(assistant),
    fits: (assistant, model) => routinesFit(assistant, model),
    title: (id) => makeT(lang.get())(`flows.included.${id}.title` as Key),
    demoName: () => makeT(lang.get())('flows.included.demoProject'),
    demoParent: firstTimeParent, principal,
    flowRemoved: (id, wasFlow) => flowRoutines.removed(id, wasFlow),
  });
  const firstTime = firstRun({ settings, settingsFile, projects, library, demo: demoProject, hub, parent: firstTimeParent, parentHasContent: firstTimeParentHasContent, blocked: () => readiness().blocked, ready: () => readiness().ready, modules, server: isServer(), recipes, openFirstSteps: () => page.openFirstSteps((kind, value) => hub.publish(kind, value)), program: { state: () => opencodeBinary?.status().state ?? null, peek: () => opencodeBinary?.peek() ?? Promise.resolve() } });
  // Remote Control comes back on for the sessions that had it (spec 5).
  void sessions.resumeRemote();
  // After «Cerrar Battuta», the offer of «Retomar»; after a prepared restart, the sessions it stopped go on.
  resumeAtStart();
  enginePhase.limitWas = usage.limitedUntil() !== null;
  if (!enginePhase.limitWas) sessions.releaseLimitHolds();
  /**
   * The plan limits changed (a notice, a good turn, limits.json reread): the pages hear it, the
   * start-up warning follows without probing the CLI again, and if nothing holds any more what a
   * limit held goes (spec 6).
   */
  function limitsChanged(): void {
    hub.publish('limits', settings.claudeAuth === 'key' ? [] : usage.currentLimits());
    enginePhase.startup = startupFor(enginePhase.resolvedClaude, enginePhase.authInfo, enginePhase.otherEngines);
    hub.publish('settings', { startup: enginePhase.startup });
    enginePhase.limitWas = usage.limitedUntil() !== null;
    if (!enginePhase.limitWas) sessions.releaseLimitHolds();
  }
  const { backups, restore, otherCopiesFolder } = await createBackups({ paths, serverHome, dataStore, extension, secrets, storeSnapshot, reader, sessions, hub, restored, deliverables, onServer: isServer(), forbidden, appFolders: apps.dataFolders });
  const erasing = { battutaHome: paths.battutaHome, sessions, externalLive: async () => (await external.live()).map((r) => ({ id: r.sessionId, name: r.name ?? r.sessionId.slice(0, 8), cwd: r.cwd })), assistants: assistantRegister, trash, deliverables, linked, builders, recipeFilesDir: opencodeRecipeFilesDir, projects, rules, access, folderTrust, usage, chatLog, indexPass, backups, store: dataStore?.backups ?? 'core' as const };
  apps.canErase(erasing);
  // Erasing a project for good (core/project-erase/), then each app's own start: a session of one of its projects resumed before waits for it.
  void apps.start();
  const { timers, add: addTimer } = createPasses({ opts, paths, settings, settingsFile, modules, hub, sessions, routines, trash, deliverables, linked, fileHistory, backups, external, gate, usage, reader, pollLive, sweep, refreshParked, transcriptOf, limitsChanged, getLimitWas: () => enginePhase.limitWas, getCloseOffer: () => restartPhase.closeOffer, indexPass, docsPass, flowsSweep: () => flowRoutines.sweepKept() });
  const { assets, pageBuild, whatWorks, selfUpdate, releaseCheck, releaseUpdate, releaseRoutes } = await createUpdates({
    env, selfRoot, selfStart, packaged, install, basePaths, extension, paths, serverHome,
    opts, webRoot: opts.webRoot ?? DEFAULT_WEB_ROOT, settings, settingsFile, hub, listen, sessions, routines, restartPrep, addTimer,
  });
  // The language of a page and a response, the app's state for the page and the assistants' switches in Ajustes.
  const appState = createAppState({
    env, paths, principal, dataStore, dataStoreError, settings, modules, firstTimeParent, firstTimeParentHasContent,
    isServer, switches, readiness, claudeView, answerPrepare, freeModels, opencodeRelease, opencodePlatform, assistantSettings, enginePhase, restartPhase,
    opencodeBinary, programView, viaLauncher, opencodeModels, gate, restartPrep, closeResumeView, opts, page, lang, checks, hub,
    library, libraryBridge, projects, builders, sessions, routines, folderTrust, backups, demoProject, pageBuild, unreadableView, appsView: apps.view,
  });
  const { browserLang, langFor, keepBrowserLang, state, opencodeSettings, refreshFreeList, oneSwitchAtATime, opencodeChanged, opencodeTurnOn, opencodeTurnOff, claudeCodeRoutesDeps } = appState;

  const { deliverablesView, deliverablesOpened, panelsOpened, refreshDeliverable, refreshPageRow, refreshPageNamed, changeDeliverable, rememberUpload, askLibrary, asSessionError, resolveScope, outside } = createDeliverables({
    projects, history, historyTail, transcriptOf, deliverables, generated, tracker, deliverableChecks, ownWorktree, restoreTrash, trash, recipes,
    sessions, routines, modules, hub, forbidden, external, outsideOn: switches.claudeOn, baseFolder, getLang: () => lang.get(),
    exportedFiles, battutaHome: paths.battutaHome, access, getConnectors: () => connectors, setPageRefresh, secrets: secrets ?? null, allowPrivate: () => settings.allowPrivateNetworks === true, scriptEnv: routineScriptEnv, heldLimits,
  });
  /** The API is what is audited: the page and its assets are not actions. */
  const auditRequest = async (r: SeenRequest): Promise<void> => {
    if (!r.path.startsWith('/api/')) return;
    const signed = r.signedIn && r.access !== 'public' && r.access !== 'page';
    const ok = await writeAudit(() => personOf(r), `${r.method} ${r.path}`, { wait: signed });
    if (!ok && tenancy.audit.required) throw new Error('audit required');
  };
  const { inBuilderQueue, publishAutomation, kindOn, moduleOfKind, switchKind, appliedProposalOf, appliedRoutineProposal, routineSnapshot, runBuilderSave, automationView, draftHolds, draftName, draftNames, formHash, publishLinkOf, savedDrafts } = createAutomationView({
    builders, modules, routines, checkRoutinePlace, assertBypassAllowed, routineRefusal, pageAssistant, library, creationOfPiece, sessions, getLang: () => lang.get(), letTrialGo, hub, trialRules: automation.trialRules, rules,
  });
  const { runAutomationMessage, automationSave, automationTry, automationTryPiece, automationKeepForm, automationForgetCreation, automationDraft, automationDiscard, dropClosedWaiting } = createDrafts({
    builders, routines, sessions, hub, trialPieces, getLang: () => lang.get(), library, recipes, assertBypassAllowed, trustGate, asSessionError,
    letTrialGo, builderEvictOrThrow, releaseTrialPiece, inBuilderQueue, publishAutomation, kindOn, moduleOfKind, switchKind,
    appliedRoutineProposal, routineSnapshot, runBuilderSave, automationView, draftHolds, draftName, draftNames,
    checkRoutinePlace, pageAssistant, routinesFit,
    runBuilderTry: (key, input) => runBuilderTry(key, input),
    markTrialView: (key) => markTrialView(key),
    followTrial: (s, queued) => followTrial(s, queued),
    publishEditingViews: () => publishEditingViews(),
  });

  const { automationChange, automationTryProposal } = createRoutineChange({
    builders, modules, routines, sessions, getLang: () => lang.get(), readiness, routinePlaceForbidden, trustGate, asSessionError, assertBypassAllowed,
    letTrialGo, inBuilderQueue, publishAutomation, kindOn, moduleOfKind, routineSnapshot, draftHolds, draftName,
    runBuilderTry: (key, input) => runBuilderTry(key, input),
  });

  const pieces = createPieces({
    builders, modules, routines, sessions, hub, projects, getLang: () => lang.get(), readiness, routinesForEvent, library, recipes, refreshOwnPieces,
    trustGate, asSessionError, letTrialGo, inBuilderQueue, publishAutomation, appliedProposalOf, draftHolds, draftName, formHash,
  });
  const { automationSavePiece, routineEditing, libraryViewWithEditing, recipesViewWithEditing, automationPieceChange } = pieces;
  withRoutineEditing = pieces.withRoutineEditing;
  publishEditingViews = pieces.publishEditingViews;

  const trials = createTrials({
    opts, shuttingDown: () => shuttingDown, builders, inBuilderQueue, sessions, publishLinkOf, getLang: () => lang.get(), forbidden, routines, appliedRoutineProposal, savedDrafts, modules, checkRoutinePlace,
    scriptTrials, newRunWorktree, runWorktreeName, afterClose, paths, routineScriptEnv, interruptedTrials, scriptTrialRuns, scriptTrialRunOf, pageAssistant, assertBypassAllowed, routinesFit, trustGate,
    recipes, defaultModelFor, asSessionError, builderEvictOrThrow, kindOn, moduleOfKind, trialRules: automation.trialRules, rules,
  });
  const { runBuilderTry, markTrialView, followTrial, automationCancel, automationTrialLog, saveTrialRule, clearTrialTimer, trialTimers } = trials;
  builderTrialEvent = trials.trialEvent;
  builderAnswerHook = trials.answerHook;
  // The flow runs a close or a cut left open go on now, not at the clock's next run.
  void flowRoutines.resumeAtStart().catch((e: unknown) => console.error('flows: runs not resumed:', e));
  await resumeTrialsAtStart({ builders, afterClose, paths, trialAskMs: trials.trialAskMs, expireTrial: trials.expireTrial, armTrialTimer: trials.armTrialTimer });
  // What the HTTP routes use, by zone (wiring/http/services.ts): the same objects; late or written state through getters, setters and boxes.
  const services: AppServices = {
    host: { env, container, extension, install, selfRoot, serverHome, paths, core, appVersion: packaged?.version ?? null, isServer },
    opts,
    door: { auth, hub, codes, listen, localSignIn, localDialogAvailable, passkeys, othersSeen, canClose, ownsRequest, administers, principal, writeAudit, auditRequest },
    config: { settings, settingsFile, modules, forbidden, connectedFolders, assertBypassAllowed, checks, lang, personGit, personChecks, firstTime },
    ui: { page, brand, state, langFor, browserLang, keepBrowserLang },
    engine: { enginePhase, switches, readiness, providers, usage, drafts, sdkStore, freeModels, levelCatalogs, modelServed, defaultModelFor, refreshStartup, assistantSettings, assistantServes, secrets },
    assistants: { assistantRegister, opencodeBinary, programView, opencodeModels, opencodeLevels, exporter, fitChoiceEffort, opencodeSettings, refreshFreeList, oneSwitchAtATime, opencodeChanged, opencodeTurnOn, opencodeTurnOff, claudeCodeRoutesDeps },
    sessions: { sessions, sessionsRef: () => sessionsRef, tookPart, connectors: () => connectors, tasks, activity, transcriptOf, reader, coordinatorCap, team, rules, access, allRules, mail, tracing },
    library: { library, recipes, sessionProposals, slashMenu, libraryViewWithEditing, recipesViewWithEditing, askLibrary },
    records: { deliverables, linked, linkedAnswer, generated, copiesForbidden, restoreTrash, trash, deliverablesView, deliverablesOpened, panelsOpened, changeDeliverable, refreshDeliverable, refreshPageRow, refreshPageNamed, rememberUpload, resolveScope, outside, asSessionError, fileHistory, historyStore, unreadable },
    projects: { projects, apps, projectDelete, external, demoProject, mentionFiles, recentBranches, sizeCache, pollLive, getLastLive, getLastShown, indexer, docs, cloud, baseById, baseFolder, personsFolder },
    automation: {
      builders, builderAnswerHook: () => builderAnswerHook, kindOn, automationView, publishAutomation, runAutomationMessage, automationSave, automationTry, automationTryPiece,
      automationKeepForm, automationForgetCreation, automationDraft, automationDiscard, dropClosedWaiting, automationChange, automationTryProposal, automationSavePiece,
      automationPieceChange, clearTrialTimer, automationCancel, automationTrialLog, saveTrialRule, scriptTrials,
    },
    routines: { routines, routineEditing, routinesFit, routinePlaceForbidden, checkRoutinePlace, routineRefusal, pageAssistant, python, flowCards, flowRegister, flowRoutines, flowSessions, includedFlows },
    trust: { folderTrust, repoTrust, repoTrustStateOf, trustRouteDeps, trustGate },
    worktrees: { worktrees, pushJobs, refreshParked },
    updates: { assets, whatWorks, selfUpdate, releaseUpdate, releaseRoutes, restartRoutes, restartPrep, gate },
    backups: { backups, restore, otherCopiesFolder },
    setAppToken: (t) => { app.token = t; },
  };
  const httpDeps = createHttpDeps(services);
  const serverPhase = await createServer({ httpDeps, auth, listen, opts, paths, modules, forbidden, onePerson, env, resolveScope, auditRequest, ownsRequest, gatewayTools, traceGateway: (call) => tracing.gateway(call), getSessions: () => sessionsRef, writeAudit, principal, tenancy, setGateway: (next) => { gateway = next; }, ...(personGit.multiUser ? { gitEnv: () => personGit.env } : {}) });
  const { server, terminals, sockets } = serverPhase;

  /** A module turned on or off: the page, the Library's package for live sessions, and the open terminals. */
  function onModules(view: ModulesView, changed: string[]): void {
    hub.publish('settings', { modules: view });
    if (changed.includes('library')) void refreshPackage();
    // Mail's life follows its module: off, it lets go; on, it reads its accounts again.
    if (changed.includes('mail')) void (modules.on('mail') ? mail.reload() : mail.stop()).catch((e: unknown) => console.error('mail:', e));
    // The kit is Recetas': on or off, it comes or goes from the Library and the sessions' packages.
    if (changed.includes('recipes')) library.kitChanged();
    // Terminal off closes the door now: every open shell ends, Estado's too.
    if (changed.includes('terminal') && !modules.on('terminal')) terminals.killAll();
    // Documental off: its worker goes now; on again, a pass soon (what changed meanwhile).
    // Historial off: nothing of it is said any more.
    if (changed.includes('history') && !modules.on('history')) unreadable.set('history', []);
    if (changed.includes('documents')) {
      if (modules.on('documents')) setTimeout(docsPass, 2000).unref();
      // Off: nothing of it is said any more.
      else { void docs.pause().catch(() => {}); unreadable.set('documents', []); }
    }
  }

  const app: App = {
    port: auth.port,
    token,
    paths,
    principal,
    hub,
    settings,
    sessions,
    routines,
    mail,
    history: { store: historyStore, sweep: () => fileHistory.sweep() },
    cleanup: { sweep: () => sweep() },
    reindex: () => indexer.pass(),
    documents: docs,
    // A deploy (SIGTERM with BATTUTA_DRAIN_SECONDS, spec 5): a prepared restart without a view, that
    // cuts at the end of the wait and resumes after, unless the person who runs the server turned it
    // off (BATTUTA_RESUME_AFTER_DEPLOY=0) or a restart is already being prepared.
    drain: async (maxMs) => {
      const phase = restartPrep.view().phase;
      if (env.BATTUTA_RESUME_AFTER_DEPLOY === '0' || phase === 'restarting') return gate.drain(maxMs);
      // Closed for good, as a drain: nothing reopens it, even if the preparing ends.
      gate.stop();
      // What it waits for, in the server's log as it changes (as a plain drain says it).
      let said = '';
      const say = () => {
        const list = drainWaitsFor(whatWorks());
        const key = JSON.stringify(list);
        if (key === said) return;
        said = key;
        if (list.length) console.log(describeWork(makeT(lang.get()), list).map((l) => `  ${l}`).join('\n'));
      };
      say();
      const looking = setInterval(say, 1000);
      looking.unref?.();
      try {
        await new Promise<void>((resolve) => {
          // One being prepared already becomes the deploy's; otherwise a new one. Either way it ends
          // this wait however it ends (it ran, or was stopped).
          if (restartPrep.adopt(() => resolve(), maxMs, resolve)) return;
          void restartPrep.prepare('drain', () => resolve(), { maxWaitMs: maxMs, askAtDeadline: false, markAsking: false, onAbort: resolve })
            .then((a) => { if (a !== 'ok') resolve(); }, () => resolve());
        });
      } finally { clearInterval(looking); }
      return drainWaitsFor(whatWorks());
    },
    terminals: () => terminals.keys(),
    shortQuestions,
    routes: () => coreRouteList(httpDeps),
    closeLost: () => { shuttingDown = true; return abortWithoutSaving({ shortQuestions, stopRunningScripts, restartPrep, gate, audit: auditLog, timers, selfUpdate, releaseCheck, releaseUpdate, sdkStore, terminals, sockets, sessions, gateway: gateway!, connectors, server }); }, close: async () => {
      shuttingDown = true;
      await flowRoutines.close();
      await apps.stop();
      await shutdown({ shortQuestions, stopRunningScripts, trialTimers, localSignIn, restartPrep, gate, audit: auditLog, timers, selfUpdate, releaseCheck, releaseUpdate, sdkStore, terminals, sockets, indexer, docs, exporter, scriptTrialRuns, mail, routines, drafts, worktrees, owners, sessions, tasks, chatLog, proposalFile, generated, historyStore, dataStore, extension, gateway: gateway!, connectors, server });
    },
  };
  return app;
}

