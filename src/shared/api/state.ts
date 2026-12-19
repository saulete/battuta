import type { Lang } from '../i18n/t.ts';
import type { BrandConfig, CheckView, InstallKind, StartupView, Theme, UiPrefs } from './ui.ts';
import type { BackupView, CloseResumeView, RestartPrepView, RestartResumedView, SaveFailure } from './misc.ts';
import type { FirstTimeView } from './projects.ts';
import type { ClaudeCodeView, OpencodeView } from './assistants.ts';
import type { LibraryBridgeView } from './library.ts';

/**
 * The apps of this installation (docs/spec.md, «Aplicaciones»), for Estado and Ajustes › Módulos: the
 * installed ones and how far each got, the folders named that were not taken, the apps this data
 * folder had that are not installed now (their projects stay closed, their data where it is), and
 * whether `apps.json` cannot be read (then every project inside a subfolder of the projects folder
 * stays closed until it is repaired).
 */
export interface AppsView {
  installed: { id: string; names: { es: string; en: string }; descriptions?: { es: string; en: string }; state: 'loading' | 'ready' | 'failed'; problem: string | null }[];
  refused: { folder: string; problem: string }[];
  missing: string[];
  record: string | null;
  /** The apps installed from the page (absent from an older server). */
  installs?: InstallsView;
}

/**
 * The apps installed from the page, as copies (docs/spec.md, «Aplicaciones»): whether this
 * installation installs from the page (never with an extension), each copy with the folder it came
 * from and when, what changed since this start (it applies when Battuta restarts), and how the page
 * restarts it (the prepared restart; null: the person restarts it).
 */
export interface InstallsView {
  installable: boolean;
  copies: { id: string; source: string; copiedAt: string; names?: { es: string; en: string } }[];
  pending: string[];
  restart?: 'relaunch' | 'server-restart' | null;
}

/** Why an app was not installed, updated or removed from the page: said in plain words by the page. */
export const INSTALL_PROBLEMS = [
  'not-there', 'no-manifest', 'newer-contract', 'invalid', 'already', 'link', 'too-big', 'needs-page-build',
  'inside-battuta', 'source-gone', 'other-app', 'record', 'busy', 'not-installed', 'extension',
] as const;
export type InstallProblem = typeof INSTALL_PROBLEMS[number];

export interface AppState {
  /** The apps of this installation; absent from an older server. */
  apps?: AppsView;
  version: string;
  /** The source code of this version (AGPL §13), from `repository` in package.json; null without one. */
  source?: string | null;
  /** Changes on every start of the server. */
  boot: string;
  /** The person this page works for, when the server says it; a mail move notice is theirs only. */
  person?: string;
  /**
   * A fingerprint of the page this server hands out (its app.js and app.css), or null when it is
   * not built. A tab that loaded another one offers to reload after an update.
   */
  page: string | null;
  /** Last event number when this state was taken. */
  seq: number;
  lang: Lang;
  /** The server's IANA time zone, the clock routines run by; absent from an older server. */
  timeZone?: string;
  theme: Theme;
  notifications: 'ask' | 'on' | 'off';
  ui: UiPrefs;
  /** Optional server-locked branding (BATTUTA_BRAND_JSON). */
  brand?: BrandConfig;
  checks: CheckView[];
  /** The start-up state: what is missing, if anything. */
  startup?: StartupView;
  /** `builders.json` is of a version this Battuta does not read: it stays as it is, and Estado says so. */
  buildersUnread?: true;
  /** The worktree cleanup is in a test mode nobody chose (an installation from before): Estado offers the real one. */
  cleanupOffer?: boolean;
  /** Records kept aside in sessions.json and routines.json (they do not validate): Estado says how many. */
  dataAside?: { sessions: number; routines: number };
  /** The adaptive «Prepara Battuta» step waits: after Mi Espacio, before the profile question. */
  prepare?: boolean;
  counts: { yourTurn: number; running: number; routines: number };
  /** Nothing new starts: held before a deploy until `heldUntil`, or draining on SIGTERM. */
  gate: { heldUntil: number | null; draining: boolean; preparing?: boolean };
  /** A prepared restart under way (spec 5), or null. */
  restartPrep?: RestartPrepView | null;
  /** The update's one-time list of folders already used whose settings wait for review. */
  folderTrustReview?: string[];
  /** What the last start resumed by itself after a prepared restart, until seen (spec 5). */
  restartResumed?: RestartResumedView | null;
  /** After «Cerrar Battuta»: the sessions it stopped, waiting for «Retomar» (at most 12 h after closing). */
  closeResume?: CloseResumeView | null;
  /** Extras that need the browser on this machine (spec 9, point 7); off through a tunnel. */
  /** `platform`: Battuta's system, for what a local-only button says («Mostrar en el Finder» or «en el Explorador»). */
  /** `install`: a checkout, the packaged app or a container; `appVersion`: the app's, from packaged.json. */
  /** What each assistant can do, the page's part (spec 5): the page asks it, never an assistant's name. */
  assistants?: Record<string, Record<import('../assistants.ts').PageCapability, boolean>>;
  /** OpenCode for this person: on, whether they may turn it on, and why not; sent again when it changes. */
  opencode?: OpencodeView & {
    /** Its free models on for this person: «Nueva sesión» offers one. */ freeModels?: boolean;
    /** «Probar sin cuenta ni clave»: whether OpenCode and its free models may both be turned on here. */ canTry?: boolean;
    /** It can answer now: on, its program checked, and a model to use. */ ready?: boolean;
  };
  /** Claude Code for this person: on, as chosen, and whether it is on only because no other one is. */
  claudeCode?: ClaudeCodeView;
  /** The assistants that can work now, the first one first: «Nueva sesión» starts with it; none: it says how to start. */
  ready?: import('../assistants.ts').AssistantId[];
  /** No session can start: Claude Code blocked and OpenCode not ready. «Prepara Battuta» waits; Estado counts it. */
  blocked?: boolean;
  capabilities?: { openLocal: boolean; server?: boolean; platform?: string; install?: InstallKind; appVersion?: string | null; /** «Cerrar Battuta»: only from this machine, never on a server, through a tunnel or with an extension. */ close?: boolean; };
  /** The Library's bridge to Claude Code, for Estado. */
  library?: LibraryBridgeView;
  /** Ajustes › Módulos: which are on, the profile, and whether the first-start question waits. */
  modules?: import('../modules.ts').ModulesView;
  /** The guided first time: whether it waits, and where Mi Espacio goes. */
  firstTime?: FirstTimeView;
  /** The demo project's question, asked once to each person after the profile. */
  demoProject?: { ask: boolean };
  /**
   * sessions.json could not be read on a start of the last 7 days: Battuta started
   * without it and kept it as `copy`. Estado says so.
   */
  sessionsDamage?: { copy: string; at: number } | null;
  /** sessions.json could not be written since `at`: Battuta tries again on its own. */
  sessionsNotSaved?: SaveFailure | null;
  /**
   * This start took the data folder's lock from another machine or container that did not answer:
   * if that one still runs on the same volume, both write the same data. Estado says so.
   */
  lockTakenFrom?: { host: string; at: number };
  /** Tests only (createApp's option in code): screens that break while drawing. Never in a real Battuta. */
  testFailScreens?: string[];
  /** Copia de seguridad: Estado says the last one, and warns when it failed. */
  backup?: BackupView | null;
  /** The person's data store: whether modules have one, its engine and who copies its data. */
  dataStore?: {
    available: boolean;
    engine: 'sqlite' | 'postgres' | null;
    backups: 'core' | 'admin' | null;
    error?: import('../data-store.ts').DataStoreErrorCode;
  };
  /** Project folders the system does not let Battuta read: Estado and Buscar say so. */
  unreadable?: UnreadableView;
}

/** A project folder Battuta could not read (no permission), who found it and since when. */
export interface UnreadableFolderView { path: string; by: ('documents' | 'files' | 'history')[]; since: number }
/** `mac`: the server runs on a Mac, so the fix is in Ajustes del Sistema › Privacidad y seguridad. */
export interface UnreadableView { mac: boolean; folders: UnreadableFolderView[] }

export interface ServerEvent<T = unknown> {
  seq: number;
  type: string;
  data: T;
}

export interface AskView {
  id: string;
  ask: 'permission' | 'question' | 'plan';
  toolName: string;
  input: Record<string, unknown>;
  /** The neutral view of the call (spec 3); absent only in a view an older Battuta made. */
  toolCall?: import('../events.ts').ToolCallView;
  /** The exact rule «Permitir siempre» would save, or null when it is not offered. */
  rule: string | null;
  /** A change to files offers «Aceptar ediciones en esta sesión» instead. */
  acceptEdits: boolean;
  /** The files of a change outside the session's folder, which Historial cannot undo; absent when none. */
  outside?: string[];
  createdAt: number;
  /**
   * A connector's tool waiting for the person: the tool that will run and the fingerprint its
   * approval is bound to. Absent for an engine's own permission.
   */
  connector?: { name: string; tool: string; fingerprint: string };
  /** A page's source as an earlier card asked for it: drawn folded only. */
  source?: import('../chat.ts').PageSourceCard;
  /** A page's new sources to approve, on one card: what each reads before what calls it. */
  sources?: import('../chat.ts').PageSourceGroup[];
}

export interface QueuedView { id: string; text: string; held: boolean; heldBy?: 'stop' | 'limit' | 'cap' | 'restart' | 'outside'; createdAt: number; from?: string; battuta?: true; afterResume?: true }
