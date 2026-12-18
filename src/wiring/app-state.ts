import type { IncomingMessage } from 'node:http';
import pkg from '../../package.json' with { type: 'json' };
import { tryOpencodeView, turnOffProblem } from '../core/assistant-settings.ts';
import type { DataStoreErrorCode } from '../core/data-store.ts';
import type { Library } from '../core/library.ts';
import type { ClaudeLibraryBridge } from '../core/library-bridge.ts';
import { opencodeListEnv } from '../core/opencode-launch.ts';
import type { Routines } from '../core/routines.ts';
import { type SessionManager, turnOffImpact } from '../core/sessions.ts';
import type { Builders } from '../core/builders.ts';
import type { EventHub } from '../server/events.ts';
import type { AppState } from '../shared/api.ts';
import { pageCapabilities, savedAssistant } from '../shared/assistants.ts';
import { browserLangs, matchLang, pickLang, type Lang } from '../shared/i18n/t.ts';
import { sourceUrl } from '../shared/source-url.ts';
import { agentEnv } from '../system/agent-process.ts';
import type { Check } from '../system/checks.ts';
import { listFreeModels } from '../system/opencode-models.ts';
import { writeJsonAtomic } from '../system/store.ts';
import type { AppOptions } from '../wiring.ts';
import type { createAssistants } from './assistants.ts';
import type { createBackground } from './background.ts';
import type { createBackups } from './backups.ts';
import type { Boot } from './boot.ts';
import type { createEngine } from './engine.ts';
import { opencodeSwitch } from './opencode-switch.ts';
import type { Page } from './page.ts';
import type { createProjects } from './projects.ts';
import type { createRestart } from './restart.ts';
import type { StartSettings } from './settings.ts';
import type { createTrust } from './trust.ts';
import type { createUpdates } from './updates.ts';

type Phase<F extends (...a: never[]) => unknown> = Awaited<ReturnType<F>>;
type Engine = Phase<typeof createEngine>;
type Assistants = Phase<typeof createAssistants>;
type Restart = ReturnType<typeof createRestart>;

/** What the app's state and the assistants' switches use of the app: its parts as the app made them, and its changing values by getter. */
export type AppStateDeps = Pick<Boot, 'env' | 'paths' | 'principal' | 'dataStore' | 'dataStoreError'>
  & Pick<StartSettings, 'settings' | 'modules' | 'firstTimeParent' | 'firstTimeParentHasContent'>
  & Pick<Engine, 'isServer' | 'switches' | 'readiness' | 'claudeView' | 'answerPrepare' | 'freeModels' | 'opencodeRelease' | 'opencodePlatform' | 'assistantSettings'>
  & Pick<Assistants, 'opencodeBinary' | 'programView' | 'viaLauncher' | 'opencodeModels'>
  & Pick<Restart, 'gate' | 'restartPrep' | 'closeResumeView'> & {
    opts: AppOptions;
    page: Page;
    /** The app's language: read and written through its box, so every part sees the value of now. */
    lang: { get(): Lang; set(next: Lang): void };
    checks: { get(): Check[] };
    hub: EventHub;
    library: Library;
    libraryBridge: ClaudeLibraryBridge;
    projects: Phase<typeof createProjects>['projects'];
    builders: Builders;
    sessions: SessionManager;
    routines: Routines;
    folderTrust: Phase<typeof createTrust>['folderTrust'];
    backups: Phase<typeof createBackups>['backups'];
    demoProject: Phase<typeof createBackground>['demoProject'];
    pageBuild: Phase<typeof createUpdates>['pageBuild'];
    unreadableView: () => AppState['unreadable'];
    /** The installation's apps, for Estado and Ajustes › Módulos. */
    appsView: () => AppState['apps'];
    /**
     * The engine as the app made it: its start-up warning read through its getter at each call, and
     * its two hooks (what a change of OpenCode's program publishes, OpenCode as the page keeps it)
     * written through its setters.
     */
    enginePhase: Pick<Engine, 'startup' | 'opencodeSupported' | 'onBinaryChange' | 'opencodeForPage'>;
    /** What the last start resumed by itself, read through its getter at each call. */
    restartPhase: Pick<Restart, 'restartResumed'>;
  };

/**
 * The language a page and a response take, the app's state for the page (`/api/state`), and the
 * switches of Claude Code and OpenCode in Ajustes, made where the app made them.
 */
export function createAppState(d: AppStateDeps) {
  const { env, paths, principal, dataStore, dataStoreError, settings, modules, firstTimeParent, firstTimeParentHasContent } = d;
  const { isServer, switches, readiness, claudeView, answerPrepare, freeModels, opencodeRelease, opencodePlatform, assistantSettings } = d;
  const { opencodeBinary, programView, viaLauncher, opencodeModels, gate, restartPrep, closeResumeView, opts, page, lang, checks, hub } = d;
  const { library, libraryBridge, projects, builders, sessions, routines, folderTrust, backups, demoProject, pageBuild, unreadableView } = d;
  const { enginePhase, restartPhase } = d;
  const { brand } = page;
  // Where to get the source of this version (AGPL §13); a modified copy names its own repository.
  const source = sourceUrl((pkg as { repository?: unknown }).repository);
  // On a server, until the person chooses a language in Ajustes, the page follows the
  // browser (the system's language is the server's, not the person's). The person's first signed-in
  // request that names one keeps it in their ui.json, so a restart and the other browsers agree; the
  // desktop keeps the system's.
  const browserLang = (req?: IncomingMessage): Lang | null => { const tags = browserLangs(req?.headers['accept-language']); return tags.length ? pickLang(tags) : null; };
  const followsBrowser = () => isServer() && !page.ui.language && !settings.language && !page.ui.detectedLanguage;
  /** The language of a response: the browser's while it decides, else the app's. */
  const langFor = (req?: IncomingMessage): Lang => (followsBrowser() && browserLang(req)) || lang.get();
  // Only a language Battuta has is kept: a browser in another one gets English for now, not for good.
  const keepBrowserLang = async (req: IncomingMessage) => {
    const found = followsBrowser() ? matchLang(browserLangs(req.headers['accept-language'])) : null;
    if (!found) return;
    page.ui = { ...page.ui, detectedLanguage: found };
    await writeJsonAtomic(page.file, page.ui).catch((e: unknown) => console.error('ui:', e));
    // A choice made meanwhile rules: the detected one never takes its place.
    if (page.ui.language || settings.language || found === lang.get()) return;
    lang.set(found);
    library.kitChanged();
    // Mi Espacio's and the demo's names are said in the language of now.
    projects.invalidate();
    hub.publish('settings', { lang: lang.get(), theme: settings.theme });
  };
  const state = (): AppState => ({
    version: pkg.version,
    source,
    assistants: pageCapabilities(),
    boot: hub.bootId,
    page: pageBuild(),
    seq: hub.lastSeq,
    person: principal.id,
    lang: lang.get(),
    // The clock routines run by (TZ honoured): the page says it when its own zone differs.
    timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    theme: settings.theme,
    notifications: settings.notifications,
    ui: page.view(),
    ...(brand ? { brand } : {}),
    checks: checks.get(),
    startup: enginePhase.startup,
    ...(builders.isSupported() ? {} : { buildersUnread: true as const }),
    // An installation from before, still in test mode nobody chose: Estado offers the real mode once.
    ...(settings.cleanupMode === 'test' && !settings.cleanupChosen && modules.on('worktrees') ? { cleanupOffer: true as const } : {}),
    ...((n) => (n.sessions || n.routines ? { dataAside: n } : {}))({ sessions: sessions.keptAsideSessionIds().size, routines: routines.keptAsideRoutineIds().size }),
    counts: { yourTurn: 0, running: 0, routines: 0 },
    gate: gate.state(),
    restartPrep: restartPrep.view().phase === 'idle' ? null : restartPrep.view(),
    // The update's one-time list of folders already used, until it is answered.
    folderTrustReview: folderTrust.review().map((r) => r.folder),
    restartResumed: restartPhase.restartResumed,
    closeResume: closeResumeView(),
    library: libraryBridge.view(),
    sessionsDamage: sessions.damage(),
    sessionsNotSaved: sessions.saveFailure(),
    ...(opts.lockTakenFrom ? { lockTakenFrom: opts.lockTakenFrom } : {}),
    ...(opts.testFailScreens?.length ? { testFailScreens: [...opts.testFailScreens] } : {}),
    backup: backups.status(),
    dataStore: {
      available: dataStore !== null, engine: dataStore?.kind ?? null, backups: dataStore?.backups ?? null,
      ...((): { error?: DataStoreErrorCode } => { const e = dataStoreError ?? dataStore?.error?.() ?? null; return e ? { error: e } : {}; })(),
    },
    unreadable: unreadableView(),
    apps: d.appsView(),
    firstTime: { ask: settings.firstTime === 'pending', parent: firstTimeParent, parentHasContent: firstTimeParentHasContent, ...(settings.firstTime === 'pending' && settings.firstRunOrder ? { order: settings.firstRunOrder } : {}) },
    prepare: settings.prepare === 'pending' && readiness().blocked,
    claudeCode: claudeView(),
    ready: readiness().ready,
    blocked: readiness().blocked,
    demoProject: { ask: demoProject.asks() },
    opencode: opencodeState(),
  });

  /** Ajustes › OpenCode: on for this person and may be, its program, how many of its sessions run, its free models. */
  const opencodeSettings = async () => ({
    opencode: switches.opencodeNow(),
    program: opencodeBinary ? await programView(opencodeBinary.status()) : null,
    running: sessions.assistantRunning('opencode'),
    sizes: enginePhase.opencodeSupported ? { download: opencodeRelease.assets[opencodePlatform!]!.size, disk: opencodeRelease.assets[opencodePlatform!]!.binarySize } : null,
    freeModels: freeModels(),
  });
  /** OpenCode as the page keeps it: on, may be, and whether its free models are on (a model to offer). */
  const opencodeState = () => ({ ...switches.opencodeNow(), freeModels: freeModels().on, canTry: tryOpencodeView({ opencode: switches.opencodeNow(), freeModels: freeModels() }).allowed, ready: readiness().ready.includes('opencode') });
  /**
   * The free models' names from the first moment: `opencode models --standalone`, once its program
   * is there and with the free models on. Not with the teams launcher (OpenCode runs as each person's own
   * user there): its first session brings them. A failure keeps the list there was.
   */
  const refreshFreeList = async (): Promise<void> => {
    const st = opencodeBinary?.status();
    if (viaLauncher || !switches.opencodeOn() || !freeModels().on || st?.state !== 'ready') return;
    try {
      // The same base as a session's process (its allowed variables: the system's, a proxy, certificates),
      // in a folder of its own, never a project.
      const own = await opencodeListEnv(paths.battutaHome, freeModels());
      const list = await listFreeModels(st.path, agentEnv(env, own), 20_000, own.TMPDIR);
      // Turned off meanwhile: not kept.
      if (switches.opencodeOn() && freeModels().on) await opencodeModels.save(list, Date.now());
    } catch (e) { console.error('opencode models:', e instanceof Error ? e.message : e); }
  };
  /**
   * The two switches change one after the other: two tabs turning off one each never both pass
   * the «at least one on» check before either is written.
   */
  let switching: Promise<unknown> = Promise.resolve();
  const oneSwitchAtATime = <T>(fn: () => Promise<T>): Promise<T> => {
    const next = switching.then(fn, fn);
    switching = next.catch(() => {});
    return next;
  };
  /** Why Claude Code cannot be turned off now: the last one on, or OpenCode cannot answer yet. */
  const claudeOffProblem = () => turnOffProblem('claude-code', { claudeOn: switches.claudeOn(), opencodeOn: switches.opencodeOn(), opencodeReady: readiness().ready.includes('opencode') });
  /** Ajustes › Claude Code: on, as chosen; what turning it off would cut; why it cannot be now. */
  const claudeSettings = () => ({
    claudeCode: claudeView(),
    impact: { ...turnOffImpact(sessions.list(), 'claude-code'), scheduled: routines.view().routines.filter((r) => r.kind === 'ai' && !r.paused && savedAssistant(r.assistant) === 'claude-code').length },
    problem: claudeOffProblem(),
  });
  /** Every open tab hears Claude Code turned on or off: the selector, the defaults, Estado. */
  const claudeChanged = (): void => {
    hub.publish('settings', { claudeCode: claudeView(), opencode: opencodeState(), ready: readiness().ready, blocked: readiness().blocked });
    void answerPrepare().then((answered) => { if (answered) hub.publish('settings', { prepare: false }); });
  };
  /** Every open tab hears OpenCode turned on or off at once: the selector, the providers, Estado. */
  const opencodeChanged = (): void => {
    hub.publish('settings', { opencode: opencodeState(), claudeCode: claudeView(), ready: readiness().ready, blocked: readiness().blocked });
    void answerPrepare().then((answered) => { if (answered) hub.publish('settings', { prepare: false }); });
  };
  // Its program found on disk after a restart, downloaded or failed: every tab hears it.
  enginePhase.onBinaryChange = opencodeChanged;
  enginePhase.opencodeForPage = opencodeState;
  void opencodeBinary?.peek().then(opencodeChanged, () => {});
  // OpenCode's switch in Ajustes: on (its program first), off (its sessions let go).
  const { turnOn: opencodeTurnOn, turnOff: opencodeTurnOff } = opencodeSwitch({ binary: opencodeBinary, settings: assistantSettings, sessions, changed: opencodeChanged, refreshFreeList });

  /** What Ajustes › Claude Code's routes use, as the routes' mount gave it. */
  const claudeCodeRoutesDeps = { view: claudeSettings, offProblem: claudeOffProblem, settings: assistantSettings, sessions, changed: claudeChanged, oneAtATime: oneSwitchAtATime };
  return { browserLang, langFor, keepBrowserLang, state, opencodeSettings, refreshFreeList, oneSwitchAtATime, opencodeChanged, opencodeTurnOn, opencodeTurnOff, claudeCodeRoutesDeps };
}
