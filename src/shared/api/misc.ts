/** Buscar (spec 6): the best match of each conversation. The snippet marks matches with \u0002…\u0003. */
export interface SearchHit {
  sessionId: string;
  name: string;
  projectPath: string | null;
  kind: 'battuta' | 'outside' | 'automatic';
  status: 'open' | 'closed' | 'archived' | 'outside';
  role: string;
  at: number;
  snippet: string;
  hits: number;
}

/**
 * `GET /api/search`. `indexing`: no whole pass has ended on the index yet (its first one, or after a
 * new schema made it again): the hits may lack the oldest conversations, and the page says so.
 */
export interface SearchResponse { hits: SearchHit[]; indexing: boolean }

/**
 * Documental (spec 6): a document of a project with every word, its best passage
 * marked with \u0002…\u0003 (plain text: the page never reads it as Markdown or HTML).
 */
export interface DocHit {
  projectId: string;
  projectPath: string;
  /** From the project's folder, with «/». */
  path: string;
  name: string;
  /** The file's modification time. */
  at: number;
  snippet: string;
  /** Passages that match. */
  hits: number;
}

/** Estado's line of Documental: what the index takes and when its last pass ended. */
export interface DocsStatusView {
  bytes: number;
  documents: number;
  /** Left out: too big, damaged, too slow to read. */
  skipped: number;
  lastPass: number | null;
  running: boolean;
}

/**
 * Historial (spec 6): one kept version of a file. `why`: after a session's turn, right
 * before a session's tool changed it, the person's save and the version right before it, the one
 * there was before «Volver a esta» and the one it brought back (`from`). `by`: «tú», or the session
 * by its name now (as it was, when it is gone).
 */
export interface HistoryVersionView {
  id: string; path: string; size: number; at: number; mtimeMs: number;
  why: 'turn' | 'before-tool' | 'save' | 'before-save' | 'before-restore' | 'restore';
  from?: string;
  by: { kind: 'user' } | { kind: 'session'; id: string; name: string | null };
}
/** What the history takes (Estado, Ajustes › Historial): per folder by its real path, and how long it keeps. */
export interface HistoryUsageView { days: number; bytes: number; complete: boolean; folders: { path: string; name: string | null; bytes: number; versions: number }[] }

/**
 * One folder of this computer in the folder browser of «Carpeta de este equipo» (spec
 * 6.10): its folders by name, never files nor forbidden places (spec 6).
 */
export interface FolderListingView {
  /** The folder listed, as asked for (resolved, not through its links). */
  path: string;
  /** The folder above it; null at the root of the disk. */
  parent: string | null;
  /** Whether this folder is a project already. */
  isProject: boolean;
  entries: {
    name: string; path: string;
    /** A folder, or a plain file when the picker asked for files. */
    kind?: 'dir' | 'file';
    /** A file's size in bytes. */
    size?: number;
    isProject: boolean; isRepo: boolean; link?: true;
  }[];
  /** More folders there than were answered (or than were read). */
  truncated: boolean;
  /** The system does not let Battuta read it: `mac-privacy` (macOS privacy) or `denied`. */
  unreadable?: true;
  reason?: 'mac-privacy' | 'denied';
}

/** What a prepared restart is for; `close` is Battuta closing, the same steps without starting again. */
export type RestartKind = 'relaunch' | 'update' | 'server-restart' | 'drain' | 'close';

export type RestartPhase = 'idle' | 'waiting' | 'asking' | 'restarting';

/** One line of the wait (spec 5): a session or a routine's run, and how it is. */
export interface RestartRow {
  id: string;
  name: string;
  kind: 'session' | 'routine';
  state: 'working' | 'asking' | 'tasks' | 'stopped';
  skipped: boolean;
}

export interface RestartPrepView {
  phase: RestartPhase;
  kind: RestartKind | null;
  restartId: string | null;
  /** When the wait runs out (wall time, ms), and, once it asked, when it goes on by itself. */
  deadline: number | null;
  goesAt: number | null;
  rows: RestartRow[];
  /**
   * Proposals still waiting for an answer that the restart would lose: none while
   * proposals.json is written; all of them while it cannot be. Of sessions, skills and
   * recipes. Also while idle, for the confirmation before restarting.
   */
  proposals: PendingAtRestart[];
}

/** A proposal a restart would lose: its card's id, the session that proposed it, and its name. */
export interface PendingAtRestart { id: string; sessionId: string; sessionName: string; name: string }

/** «Battuta se reinició y retomó N sesiones» (spec 5): shown once to the person, with their sessions. */
export interface RestartResumedView { at: number; sessions: { id: string; name: string }[] }
/** When Battuta was closed and the sessions that close stopped. */
export interface CloseResumeView { at: number; sessions: { id: string; name: string }[] }

/** The longest description of a project: a note, not a document. */
export const DESCRIPTION_MAX = 4000;

/** Ajustes › Copia de seguridad: never the password, never what a copy holds. */
export interface BackupView {
  onServer: boolean;
  folder: string | null;
  /** The chosen folder is the data folder: lost with its disk. */
  folderIsData: boolean;
  passwordSaved: boolean;
  /** `BATTUTA_SECRETS=env`: the password only comes from `BATTUTA_SECRET_BACKUP_PASSWORD`. */
  passwordFromVariable: boolean;
  daily: boolean;
  hour: number;
  minute: number;
  keepDaily: number;
  keepWeekly: number;
  running: boolean;
  /** The daily copy is due and waits for the sessions working now. */
  waiting: boolean;
  last: { at: number; ok: boolean; error?: string; name?: string; size?: number; parts?: Record<string, number>; files?: number; excluded?: number; notIncluded?: string[]; madeBusy?: boolean } | null;
  /** The last copy is past 2 GB. */
  big: boolean;
  /** Who copies the data store: this Battuta (SQLite) or whoever administers the Postgres. */
  storeBackups: 'core' | 'admin';
  parts: readonly string[];
  copies?: { name: string; size: number; at: number }[];
}
/** «Guardar en la carpeta de datos»: chosen on purpose, with its warning. */
export const DATA_FOLDER_CHOICE = ':data-folder:';
/** A cloud folder found on this computer: only that it is there; it is tested when chosen. */
export interface CloudFolderView { kind: 'dropbox' | 'google-drive' | 'icloud' | 'onedrive'; label: string; path: string }

/** Restaurar una copia: counts only, never content, never the password. */
export type RestoreProblemCode = 'not-a-copy' | 'newer' | 'wrong-password' | 'damaged' | 'unsafe' | 'no-room' | 'not-found' | 'failed';

/**
 * A connection that needs its key again after a restore. `why`: the copy brings it with another
 * destination, or it was not in this Battuta. `scope`: its key's name in the store, never its value.
 */
export interface KeyAgainView { scope: string; kind: 'provider' | 'mail' | 'connector' | 'tracing' | 'page'; name: string; why: 'changed' | 'new' }

export interface RestoreSummaryView {
  copyAt: number;
  battutaVersion: string;
  bytes: number;
  brings: { projects: number; sessions: number; routines: number; deliverables: number; libraryFiles: number; historyFiles: number };
  now: { projects: number; sessions: number; routines: number; deliverables: number };
  conversations: { total: number; toWrite: number; existing: number; noProject: number };
  notIncluded: string[];
  keys: KeyAgainView[];
}
export interface RestoreDoneView { at: number; copyAt: number; keys: KeyAgainView[]; conversations: { written: number; existing: number; noProject: number; failed?: number } }

export type RestoreView =
  | { phase: 'idle'; done: RestoreDoneView | null }
  | { phase: 'checking'; name: string; done: RestoreDoneView | null }
  | { phase: 'ready'; name: string; summary: RestoreSummaryView; done: RestoreDoneView | null }
  | { phase: 'failed'; name: string; code: RestoreProblemCode; done: RestoreDoneView | null }
  | { phase: 'pending'; name: string; summary: RestoreSummaryView; done: RestoreDoneView | null };


/** A store that could not be written since `at`, and why: an errno code (`ENOSPC`, `EACCES`…) or `other`. */
export interface SaveFailure { at: number; code: string }
