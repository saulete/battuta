import type { MountedApps } from '../apps.ts';
import type { mountFlowRoutines } from '../flow-routines.ts';
import type { Tracing } from '../../core/tracing/index.ts';
import type { createFlowSessions } from '../flow-sessions.ts';
import type { mountIncludedFlows } from '../included-flows.ts';
import type { AppOptions } from '../../wiring.ts';
import type { SeenRequest } from '../../server/http.ts';
import type { Check } from '../../system/checks.ts';
import type { runChecks } from '../../system/checks.ts';
import type { Lang } from '../../shared/i18n/t.ts';
import type { SessionManager } from '../../core/sessions.ts';
import type { Connectors } from '../../core/connectors.ts';
import type { Builders } from '../../core/builders.ts';
import type { PushJobs } from '../../core/push-jobs.ts';
import type { FileHistory } from '../../core/history.ts';
import type { UnreadableFolders } from '../../core/unreadable.ts';
import type { History } from '../../system/history.ts';
import type { taskWiring } from '../../server/task-wiring.ts';
import type { Boot } from '../boot.ts';
import type { Audit } from '../audit.ts';
import type { Door } from '../door.ts';
import type { StartSettings } from '../settings.ts';
import type { Page } from '../page.ts';
import type { PersonGit } from '../person-git.ts';
import type { firstRun } from '../first-run.ts';
import type { createProjects } from '../projects.ts';
import type { createLibrary } from '../library.ts';
import type { createAccess } from '../access.ts';
import type { createMail } from '../mail.ts';
import type { createFlows } from '../flows.ts';
import type { createEngine } from '../engine.ts';
import type { createAssistants } from '../assistants.ts';
import type { createRecords } from '../records.ts';
import type { createRestart } from '../restart.ts';
import type { createTrust } from '../trust.ts';
import type { createSessionTools } from '../session-tools.ts';
import type { mountRoutines } from '../routines.ts';
import type { mountWorktrees } from '../worktrees.ts';
import type { createBackground } from '../background.ts';
import type { createBackups } from '../backups.ts';
import type { createUpdates } from '../updates.ts';
import type { createAppState } from '../app-state.ts';
import type { createDeliverables } from '../deliverables.ts';
import type { createAutomation, createAutomationView, createDrafts, createRoutineChange, createPieces, createTrials } from '../automation/index.ts';

/** What a phase of createApp hands back, made or awaited. */
type Made<F extends (...args: never[]) => unknown> = Awaited<ReturnType<F>>;
/** A value several parts write (createApp's `box`): read and written through it, never copied. */
type Box<T> = { get(): T; set(next: T): void };

/**
 * What the HTTP routes use of what createApp made, by zone: each zone a `Pick` of the phase that
 * makes it, so nothing the routes do not read is here. The same objects, by reference; what is set
 * after the routes are built, or written by them, goes as a getter, a setter or its box.
 */
export interface AppServices {
  /** Where this Battuta runs and how it started. */
  host: Pick<Boot, 'env' | 'container' | 'extension' | 'install' | 'selfRoot' | 'serverHome' | 'paths' | 'core'> & {
    appVersion: string | null;
    isServer: Made<typeof createEngine>['isServer'];
  };
  /** The options the routes read when a request comes (tests: their stand-ins). */
  opts: Pick<AppOptions, 'onRestart' | 'onShutdown' | 'tenancy' | 'localSignIn' | 'reveal' | 'openPath' | 'otherInstances' | 'fetch'>;
  /** The door: who asks, the events, signing in and the audit. */
  door: Pick<Door, 'auth' | 'hub' | 'codes' | 'listen' | 'localSignIn' | 'localDialogAvailable' | 'passkeys' | 'othersSeen' | 'canClose'>
    & Pick<Boot, 'ownsRequest' | 'administers' | 'principal'> & Pick<Audit, 'writeAudit'> & { auditRequest: (r: SeenRequest) => Promise<void> };
  /** The server's settings (changed in place) and what Estado and the language keep in their boxes. */
  config: Pick<StartSettings, 'settings' | 'settingsFile' | 'modules' | 'forbidden' | 'connectedFolders' | 'assertBypassAllowed'> & {
    checks: Box<Check[]>;
    lang: Box<Lang>;
    personGit: PersonGit;
    personChecks: Parameters<typeof runChecks>[2];
    firstTime: ReturnType<typeof firstRun>;
  };
  /** The page: its prefs and brand, the app's state and the language of a request. */
  ui: { page: Page; brand: Page['brand'] } & Pick<Made<typeof createAppState>, 'state' | 'langFor' | 'browserLang' | 'keepBrowserLang'>;
  /** The engine and the start-up: `enginePhase` is the phase's own object, its getters and the `claudeKey` setter. */
  engine: { enginePhase: Pick<Made<typeof createEngine>, 'catalog' | 'resolvedClaude' | 'startup' | 'claudeKey'> }
    & Pick<Made<typeof createEngine>, 'switches' | 'readiness' | 'providers' | 'usage' | 'drafts' | 'sdkStore' | 'freeModels' | 'levelCatalogs' | 'modelServed' | 'defaultModelFor' | 'refreshStartup' | 'assistantSettings' | 'assistantServes'>
    & Pick<Made<typeof createAccess>, 'secrets'>;
  /** The assistants: their register, programs and models, and their switches in Ajustes. */
  assistants: Pick<Made<typeof createAssistants>, 'assistantRegister' | 'opencodeBinary' | 'programView' | 'opencodeModels' | 'opencodeLevels' | 'exporter'>
    & Pick<Made<typeof createSessionTools>, 'fitChoiceEffort'>
    & Pick<Made<typeof createAppState>, 'opencodeSettings' | 'refreshFreeList' | 'oneSwitchAtATime' | 'opencodeChanged' | 'opencodeTurnOn' | 'opencodeTurnOff' | 'claudeCodeRoutesDeps'>;
  /** The sessions and what goes with them: activity, permissions, the team, mail, connectors and tasks. */
  sessions: {
    sessions: SessionManager;
    /** createApp's own reference, read when a request comes. */
    sessionsRef: () => SessionManager | null;
    /** The user took part in a session (spec 6): its cap and its coordinator's start again. */
    tookPart: (id: string, text?: string) => void;
    /** Set once the sessions are mounted: read when the routes are built and when a mode changes. */
    connectors: () => Connectors | null;
    tasks: ReturnType<typeof taskWiring>;
    /** Ajustes › Datos › Trazas: the traces of each turn. */
    tracing: Tracing;
  } & Pick<Made<typeof createProjects>, 'activity' | 'transcriptOf' | 'reader'>
    & Pick<Made<typeof createLibrary>, 'coordinatorCap'> & Pick<Made<typeof mountWorktrees>, 'team'>
    & Pick<Made<typeof createAccess>, 'rules' | 'access'> & Pick<Made<typeof createMail>, 'allRules' | 'mail'>;
  /** Biblioteca, Recetas and the sessions' proposals. */
  library: Pick<Made<typeof createLibrary>, 'library' | 'recipes' | 'sessionProposals' | 'slashMenu'>
    & Pick<Made<typeof createPieces>, 'libraryViewWithEditing' | 'recipesViewWithEditing'> & Pick<Made<typeof createDeliverables>, 'askLibrary'>;
  /** Entregables, the Trash, what sessions wrote, the scopes of the panels and Historial. */
  records: Pick<Made<typeof createRecords>, 'deliverables' | 'linked' | 'linkedAnswer' | 'generated' | 'copiesForbidden' | 'restoreTrash'>
    & Pick<Made<typeof createAccess>, 'trash'>
    & Pick<Made<typeof createDeliverables>, 'deliverablesView' | 'deliverablesOpened' | 'panelsOpened' | 'changeDeliverable' | 'refreshDeliverable' | 'refreshPageRow' | 'refreshPageNamed' | 'rememberUpload' | 'resolveScope' | 'outside' | 'asSessionError'>
    & { fileHistory: FileHistory; historyStore: History; unreadable: UnreadableFolders };
  /** Projects, the outside sessions, the search indexes and the cloud routines. */
  projects: Pick<Made<typeof createProjects>, 'projects'> & { apps: MountedApps }
    & Pick<Made<typeof createBackground>, 'projectDelete' | 'external' | 'demoProject' | 'mentionFiles' | 'recentBranches' | 'sizeCache' | 'pollLive' | 'getLastLive' | 'getLastShown' | 'indexer' | 'docs' | 'cloud'>
    & Pick<Made<typeof mountRoutines>, 'baseById' | 'baseFolder' | 'personsFolder'>;
  /** The automations: drafts, their pieces, changes and trials. */
  automation: { builders: Builders; builderAnswerHook: () => ((id: string, a: { kind: string; decision?: string }) => void) | null }
    & Pick<Made<typeof createAutomationView>, 'kindOn' | 'automationView' | 'publishAutomation'>
    & Pick<Made<typeof createDrafts>, 'runAutomationMessage' | 'automationSave' | 'automationTry' | 'automationTryPiece' | 'automationKeepForm' | 'automationForgetCreation' | 'automationDraft' | 'automationDiscard' | 'dropClosedWaiting'>
    & Pick<Made<typeof createRoutineChange>, 'automationChange' | 'automationTryProposal'>
    & Pick<Made<typeof createPieces>, 'automationSavePiece' | 'automationPieceChange'>
    & Pick<Made<typeof createTrials>, 'clearTrialTimer' | 'automationCancel' | 'automationTrialLog' | 'saveTrialRule'>
    & Pick<Made<typeof createAutomation>, 'scriptTrials'>;
  /** Rutinas: the routines and what checks a run's place, mode and assistant. */
  routines: Pick<Made<typeof mountRoutines>, 'routines' | 'routinesFit' | 'routinePlaceForbidden' | 'checkRoutinePlace' | 'routineRefusal' | 'pageAssistant' | 'python'>
    & Pick<Made<typeof createPieces>, 'routineEditing'> & Pick<Made<typeof createFlows>, 'flowCards' | 'flowRegister'> & { flowRoutines: ReturnType<typeof mountFlowRoutines>; flowSessions: ReturnType<typeof createFlowSessions>; includedFlows: ReturnType<typeof mountIncludedFlows> };
  /** Trust in folders and repositories. */
  trust: Pick<Made<typeof createTrust>, 'folderTrust' | 'repoTrust' | 'repoTrustStateOf' | 'trustRouteDeps' | 'trustGate'>;
  /** Worktrees and «Subir». */
  worktrees: Pick<Made<typeof mountWorktrees>, 'worktrees' | 'refreshParked'> & { pushJobs: PushJobs };
  /** The page's files, updates, versions and the prepared restart. */
  updates: Pick<Made<typeof createUpdates>, 'assets' | 'whatWorks' | 'selfUpdate' | 'releaseUpdate' | 'releaseRoutes'>
    & Pick<Made<typeof createRestart>, 'restartRoutes' | 'restartPrep' | 'gate'>;
  /** Copies of the data folder. */
  backups: Pick<Made<typeof createBackups>, 'backups' | 'restore' | 'otherCopiesFolder'>;
  /** `rotate-token` hands the app object its new token (it is made after the routes). */
  setAppToken: (token: string) => void;
}
