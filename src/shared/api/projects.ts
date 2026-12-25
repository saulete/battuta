export interface ProjectView {
  id: string;
  /** The main checkout. */
  path: string;
  name: string;
  exists: boolean;
  /** Not known to be gone: the system would not read its folder now (`exists` is false too). */
  unreadable?: true;
  hidden: boolean;
  starred: boolean;
  /** Worktrees and other folders joined to it. */
  worktrees: string[];
  /** Conversations Claude Code keeps for it (all sources). */
  transcripts: number;
  lastActivity: number;
  /**
   * When it was made with «Nuevo» or added by hand. It is also `lastActivity` while the project has
   * no conversations; the page says «recién añadido» from it, never from
   * `lastActivity` alone, so an old one without it is not called new.
   */
  addedAt?: number;
  /**
   * Deleted with «Borrar el proyecto…»: where its folder went, and its Papelera entry
   * when it went to Battuta's trash. Listed in «Quitados» as deleted while the folder is not back.
   */
  deleted?: { to: 'system-trash' | 'battuta-trash'; trashId: string | null };
  /** «Mi Espacio»: the project the guided first time makes for what is not any project's. */
  space?: true;
  /** A system folder (the home, its Library…) the person kept as a project: Documental never indexes it. */
  system?: true;
  /** The demo project of the Office kit: its name is said in the language of the page. */
  demo?: true;
  /**
   * The application it belongs to: an app's project (its sessions, files and Entregables) that
   * Proyectos and the rail leave out and the app lists.
   */
  app?: ProjectApp;
}

/** An app's id (core/apps): Proyectos, the rail and Nueva sesión leave its projects out. */
export type ProjectApp = string;

/**
 * The demo project, GET /api/demo-project: whether the first-start question still waits
 * for this person, and the folder: not there, Battuta's demo, or a `demo-project` that is someone
 * else's. With it there, what «Dejar como nuevo» and «Quitarlo» would leave behind.
 */
export interface DemoProjectView {
  offer: 'ask' | 'answered';
  /** `unknown`: this person's demo-project.json could not be read; nothing is touched until it can. */
  state: 'none' | 'there' | 'foreign' | 'unknown';
  path: string;
  projectId: string | null;
  /** Open sessions in it, how many of them are working now, and the routines that run in it. */
  sessions: number;
  working: number;
  routines: number;
  /** The demo's language, from its mark: the one of its file names and of «Prueba esto». */
  lang?: 'es' | 'en';
  /** «Prueba esto»: the tries whose files are there; absent when closed or with none. */
  tries?: import('../demo-tries.ts').DemoTryFound[];
}

/**
 * The guided first time: a new install that has not made Mi Espacio nor
 * skipped it. `parent` is where its folder is proposed; the folder itself comes from the name.
 */
export interface FirstTimeView {
  ask: boolean;
  parent: string;
  /**
   * The parent is already there with something in it: the guide asks before using it. `order`:
   * «Empezar» kept on the server while OpenCode downloads. `land`: where «Empezar» said to go, in
   * the event that answers it (the demo's first session, the demo or Mi Espacio).
   */
  parentHasContent: boolean; order?: { demo: boolean }; land?: { land: string | null; session?: string };
}

/** What the guided first time found in Claude Code, only said, never copied: projects and skills. */
export interface FirstTimeFound {
  projects: number;
  skills: number;
}

/**
 * The projects left out of the list because they are in a forbidden place (spec 6 and 6.11):
 * said in one quiet line of Proyectos, never openable, with no actions.
 */
export interface ForbiddenProjectsView {
  count: number;
  /** The name set by hand or the folder's, never read from inside it; the outermost of nested ones only. */
  projects: { name: string; path: string }[];
}

/**
 * A folder with sessions that is no project: the person's home or another system folder,
 * which a session alone never makes a project. Its sessions show under «Fuera de proyecto».
 */
export interface LooseFolderView {
  id: string;
  path: string;
  /** Its Claude Code conversations, and Battuta's sessions there (an OpenCode one has no conversation). */
  transcripts: number;
  sessions: number;
  lastActivity: number;
}

/** Why «Borrar el proyecto…» will not delete a folder (spec 6): the server checks each. */
export type DeleteRefusal = 'missing' | 'link' | 'forbidden' | 'home' | 'ancestor' | 'top-level' | 'projects-folder' | 'contains-projects' | 'outside-running';

/** What «Borrar el proyecto…» would lose, told before confirming. */
export interface DeletePlanView {
  id: string;
  name: string;
  path: string;
  refused: DeleteRefusal | null;
  /** For `contains-projects`: some of the projects inside (at most 5). */
  inside: string[];
  /** Where the folder goes: the Mac's Trash, or Battuta's for 7 days (a server). */
  to: 'system-trash' | 'battuta-trash';
  /** A git repository of its own; without it, everything in the folder goes. */
  git: boolean;
  /** Changes not committed, in the folder and in each worktree (an untracked folder counts once). */
  dirty: { path: string; files: number }[];
  /** Commits not pushed, per branch: against its upstream, or not on any remote when it has none. */
  unpushed: { branch: string; commits: number; upstream: string | null }[];
  /** Checkouts on no branch (detached HEAD) with commits no branch nor remote has. */
  detached: { path: string; commits: number }[];
  /** Its other worktrees: the ones inside go with the folder; the ones outside stay without their repository. */
  worktrees: { path: string; branch: string | null; inside: boolean }[];
  /** How many stashes go with the repository. */
  stashes: number;
  /** More branches than were looked at: there may be more commits not pushed. */
  branchesCut: boolean;
  /** Parts git could not answer (missing, a corrupt repository, a lock, too slow): said, never taken for «nothing». */
  unchecked: ('git' | 'dirty' | 'unpushed' | 'stashes')[];
  /** Battuta's open sessions: closed first (a working one is cut). */
  sessions: { id: string; name: string; working: boolean }[];
  /** All of Battuta's sessions of the project, open or not: they go to Battuta's trash. */
  total: number;
  /** Routines of the project's folder that are not paused: paused by the delete (restoring the folder does not resume them). */
  routines: { id: string; name: string }[];
  /** Sessions alive in it that Battuta cannot close (the IDE, a terminal, one finishing outside): `outside-running`. */
  outside: { id: string; name: string }[];
  /** This list as it is now: the delete is refused (`plan-changed`) if it no longer matches. */
  fingerprint: string;
}

/** «Borrar el proyecto…» done: where the folder went and how many sessions went to the trash. */
export interface DeleteDoneView {
  to: 'system-trash' | 'battuta-trash';
  /** The Papelera entry of the folder (Battuta's trash only). */
  trashId: string | null;
  sessions: number;
  /** Sessions that could not go to the trash: they stay closed. */
  sessionsLeft: number;
  /** Routines paused. */
  paused: number;
}

/** A session that is not Battuta's (spec 5): read only. */
export interface ExternalView {
  id: string;
  cwd: string;
  projectPath: string;
  name: string;
  entrypoint: string | null;
  /** Launched by a script or the SDK (entrypoint sdk-*): grouped as «Automáticas». */
  automatic: boolean;
  /** Let go by Battuta: one of the human ones even if born in the SDK, «De Battuta». */
  handedOut: boolean;
  /** The provider Battuta ran it with, when not Claude: `claude --resume` goes on with Claude. */
  provider: string | null;
  alive: boolean;
  /** From Claude Code's registry when alive; 'stopped' when no process runs it. */
  status: 'idle' | 'busy' | 'waiting' | 'shell' | 'unknown' | 'stopped';
  pid: number | null;
  lastActivity: number;
  /**
   * Its folder is in or under a forbidden place (spec 6): listed and readable, never a
   * project, and nothing runs in its folder («Seguir en Battuta», «Pararla desde aquí», the panels).
   */
  forbidden?: true;
  /**
   * Archived by the person (spec 5 and 6.5): hidden from the lists, its page still
   * says so. Battuta cannot close it (it is not Battuta's); new activity brings it back.
   */
  archived?: true;
  archivedAt?: number;
}

/** A live outside session as the registry shows it. */
export interface ExternalLive { id: string; pid: number; status: string; cwd: string; name: string | null; entrypoint: string | null; pending: { name: string; input: Record<string, unknown>; toolCall?: import('../events.ts').ToolCallView } | null }
