import type { TasksPrefs } from '../tasks.ts';

export type Theme = 'system' | 'light' | 'dark';
export type SkinId = 'warm' | 'corp' | 'terra';

export interface BrandConfig {
  name?: string;
  logoSvg?: string;
  lockedSkin?: SkinId;
  accent?: string;
  canvas?: string;
  chrome?: string;
  surface?: string;
  ink?: string;
  radius?: string;
}

/**
 * The context panel's blocks a person can unfold or fold, kept in ui.json: the tree and its
 * agents, «Programado», and the «N terminadas» line of the tree and of «Le responden». «Ver todas»
 * is not here: it lasts one visit, so a click on a list of 6 never leaves a list of 40 uncut.
 */
export const PANEL_FOLDS = ['tree', 'agents', 'scheduled', 'treeDone', 'answersDone'] as const;
export type PanelFold = (typeof PANEL_FOLDS)[number];
/** true: unfolded. A block not here has its default (context-lists.ts). */
export type PanelFolds = Partial<Record<PanelFold, boolean>>;

export interface UiPrefs {
  sidebar: { collapsed: boolean; width: number };
  /** The context panel's saved width (spec 6): 240 to 480, 280 by default. */
  context: { width: number };
  /** The context panel's folds. Absent from a server older than them. */
  folds?: PanelFolds;
  /** One-letter shortcuts on or off (WCAG 2.1.4). Absent from a server older than the setting: on. */
  keys?: { letters: boolean };
  /** Sessions pinned to the top, in the order they were pinned. Absent from an older server. */
  pins?: string[];
  /** «Recientes» in the rail: how many hours back. Absent from an older server. */
  recents?: { hours: number };
  /** Ficheros' «Ver ocultos e ignorados», remembered. Absent from an older server: off. */
  files?: { showHidden: boolean };
  /** Active visual skin. Absent from an older server: warm. */
  skin?: { id: SkinId };
  /**
   * The projects (ids) whose offer of developer tools this person answered: never offered again
   * there. Absent from an older server: none.
   */
  gitOfferDismissed?: string[];
  /** The folded panels of each project's page, for this person. Absent from an older server: none. */
  projectFolds?: ProjectFolds;
  /**
   * The projects this person folded (true) or unfolded (false) by hand in Sesiones' column; one not
   * here follows the column's rule (folded when nothing in it is alive). Absent from an older server: none.
   */
  sessionFolds?: SessionFolds;
  /** Tareas' view: the table or the board. Absent from an older server: the table. */
  tasks?: TasksPrefs;
  /** «Primeros pasos»: open or closed for this person. Absent: an install from before them, or an older server. */
  firstSteps?: 'open' | 'closed';
}

export type { TasksPrefs } from '../tasks.ts';

/** Per project id, folded (true) or unfolded (false) by hand in Sesiones' column. */
export type SessionFolds = Record<string, boolean>;

/** At most this many projects remembered as answered for the offer of developer tools. */
export const MAX_GIT_OFFERS = 500;

/** The panels of a project's page that can be folded. */
export const PROJECT_PANELS = ['waiting', 'sessions', 'worktrees', 'deliverables', 'dashboards', 'automation', 'versions', 'connectors'] as const;
export type ProjectPanel = (typeof PROJECT_PANELS)[number];
/** Per project id, the panels of its page this person folded; a project not here has them all unfolded. */
export type ProjectFolds = Record<string, ProjectPanel[]>;
/** At most this many projects remember their folded panels; the oldest go first. */
export const MAX_PROJECT_FOLDS = 500;
/**
 * An id the folded panels can be kept under: as Battuta writes project ids, and never a name every
 * object already has (`__proto__`, `constructor`…). The server refuses others; the page never sends them.
 */
export const isProjectFoldId = (id: string): boolean => /^[A-Za-z0-9_-]{1,64}$/.test(id) && !(id in Object.prototype);

export interface CheckView {
  id: 'node' | 'claude' | 'git' | 'gitAuthor' | 'gh' | 'terminal' | 'rclone' | 'secrets';
  ok: boolean;
  required: boolean;
  version: string | null;
  detail: string | null;
  /** Claude Code's: the other installs found besides the one in use, each with its version. */
  others?: import('../claude-installs.ts').ClaudeInstall[];
}

/** The git check's detail when only macOS's stand-in is there: the command line tools bring git. */
export const GIT_MAC_TOOLS = 'mac-tools';

/**
 * Estado's «Otras Battuta en este equipo»: none, the ones found (another account's never with its
 * folder), not known (the list of processes could not be read), or not looked for (the container,
 * several people, a public address).
 */
export type OtherInstancesView =
  | { state: 'none' } | { state: 'unknown' } | { state: 'hidden' }
  | { state: 'found'; items: { pid: number; mine: boolean; since: number | null; folder: string | null; version?: string }[] };

/** How this Battuta was installed: a checkout started from the terminal, the packaged app, a container. */
export type InstallKind = 'source' | 'app' | 'container';
/** The full `open --print` command for the sign-in page on this machine; `windows`: for PowerShell. */
export interface OpenCommand { text: string; windows: boolean }

/** The start-up state: one code for chat, session, Estado and routines. */
export type StartupCode =
  | 'engine-missing' | 'engine-broken' | 'engine-old'
  /** A container whose own copy of Claude Code is being downloaded, or could not be. */
  | 'engine-downloading' | 'engine-download-failed'
  | 'no-credentials' | 'other-engine' | 'server-login' | 'key-env-only'
  | 'ready-account' | 'ready-key' | 'ready-provider'
  | 'claude-key' | 'provider-key' | 'provider-unreachable' | 'model-unavailable'
  /** Another provider's usage limit (not Claude's plan), by its name; a turn that started and could not finish. */
  | 'limit' | 'provider-limit' | 'turn-failed' | 'generic';

/** A warning shown next to the main state: the app may still work, but this needs attention. */
export interface StartupWarning {
  code: 'engine-old' | 'engine-broken' | 'bundled' | 'unknown-auth' | 'limit';
  vars?: Record<string, string>;
  /** For `engine-old`: the install is below the minimum and the copy installed alongside Battuta runs instead. */
  usingCopy?: boolean;
  /** For `limit`: when it resets, in ms. */
  at?: number;
}

/** What the start-up needs, and what it found; computed once for the whole app. */
export interface StartupView {
  code: StartupCode;
  ready: boolean;
  /** True when no session can start until this is solved. */
  block: boolean;
  vars?: Record<string, string>;
  warnings: StartupWarning[];
  engine: {
    source: 'forced' | 'path' | 'bundled' | null;
    path: string | null;
    version: string | null;
    reference: string | null;
    forced: boolean;
    needsShell: boolean;
  };
  auth: { known: boolean; kind: 'account' | 'key' | 'cloud' | 'none'; method: string | null; provider: string | null };
  claudeAuth: 'account' | 'key';
  /** The Anthropic key is in the secret store (only meaningful with `claudeAuth: 'key'`, and for the UI). */
  claudeKey?: boolean;
  provider?: { id: string; name: string; preset: string } | null;
  server: boolean;
  secretsEnvOnly: boolean;
  terminal: boolean;
  limit?: { resetsAt: number | null } | null;
}

export interface ConnectedFolderView {
  id: string;
  name: string;
  remote: string;
  createdAt: number;
}

export interface RemoteEntryView {
  path: string;
  name: string;
  size: number;
  isDir: boolean;
  modTime: string | null;
}

export interface FoldersView {
  rclone: { ok: boolean; version: string | null };
  connections: ConnectedFolderView[];
}
