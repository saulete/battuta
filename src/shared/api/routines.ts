import type { Effort } from '../events.ts';
import type { RoutineRecipeRef } from './library.ts';

/** Rutinas (spec 6): what the server sends with GET /api/routines and the `routines` event. */
export interface RunView {
  id: string; routineId: string; at: number; status: 'running' | 'ok' | 'failed' | 'asked' | 'skipped'; recovered: boolean;
  sessionId?: string; logPath?: string; exitCode?: number | null; durationMs?: number; error?: string; seen: boolean; mark?: { verdict: 'ok' | 'bad'; note?: string; at: number }; fix?: { sessionId: string; at: number };
  /** Set aside from «Para ver» to «Para luego» (Te toca); it leaves with «Ya está». */
  later?: boolean;
  /** The routine's «Al terminar» when it ended. */
  notify?: 'problems' | 'files' | 'always';
  /** The worktree it ran in (spec 6 «Dónde»). */
  worktree?: string;
  /** The project it ran in (the routine may have moved since); absent in runs from before. */
  projectPath?: string;
  /** The clock started it (on time or recovered), not «Lanzar ahora». */
  byClock?: boolean;
  /** «Lo que dejó»: relative to the folder it ran in (`worktree`, else its project), newest first. */
  files?: { path: string; at: number }[];
  /** The look stopped at its limits: the list may miss something. */
  filesPartial?: boolean;
  /** «Lo que dijo»: a script's last log lines, an AI run's last message. */
  said?: string;
  /** A skipped row: how many times in a row, the last time, the run still going and its session. */
  skipped?: number; lastSkipAt?: number; skippedFor?: string; skippedSession?: string;
  /** A recipe's run that did not start: the titles of what its form needs and the routine lacks. */
  missing?: string[];
}
/** «Lanzar ahora» refused with 409: a run of it still goes, since `at`. */
export interface RunGoingView { error: 'running'; runId: string; at: number; sessionId: string | null }
/** How each run of a routine works (spec 6); a routine without them runs in Manual, in main. */
export type RoutineMode = 'default' | 'acceptEdits' | 'auto' | 'bypassPermissions';
/** `assistant`: absent, Claude Code. */
export interface RunSettings { level?: import('../levels.ts').LevelId; model?: string; effort?: Effort; permissionMode?: RoutineMode; where?: 'main' | 'worktree'; assistant?: 'claude-code' | 'opencode' }
/** What the card sends with «Crear» and «Probar»: null clears a model or an effort. */
export interface RunChoice {
  assistant?: 'claude-code' | 'opencode' | null; model?: string | null; effort?: Effort | null; permissionMode?: RoutineMode; where?: 'main' | 'worktree'; recipe?: Omit<RoutineRecipeRef, 'name' | 'layer'>;
  /** Changed on a proposal's card (spec 6): when it runs, an AI one's text and its name. */
  schedule?: string; prompt?: string; name?: string;
}
/** «Crear» on a routine proposal's card: how each run works, and the notice the person picked. */
export interface AcceptChoice extends RunChoice { notify?: 'problems' | 'files' | 'always'; missed?: 'once' | 'skip' }
/** «Editar» a skill or recipe of «Tuya» (spec 6): as the editor shows it. */
export interface PageEditView {
  name: string; kind: 'skill' | 'recipe'; description: string; instructions: string; etag: string;
  problems?: string[];
  recipe?: { title?: string; fields: import('../recipes.ts').FieldDraft[]; needsFiles: boolean; modelMayUse: boolean };
}
/** What «Nueva receta» and «Editar» send to POST /api/library/save. */
export interface PageSaveBody {
  mode: 'new' | 'change'; kind: 'skill' | 'recipe'; name: string; description: string; instructions: string; etag?: string;
  title?: string; fields?: import('../recipes.ts').FieldDraft[]; needsFiles?: boolean; modelMayUse?: boolean;
}
/** «Nueva rutina» (spec 6): what the page sends to POST /api/routines. */
export interface PageRoutineDraft {
  projectPath: string; name: string; schedule: string;
  /** Exactly one of a text and a recipe. */
  prompt?: string;
  recipe?: Omit<RoutineRecipeRef, 'attachments'> & { attachments?: { path: string; folder: boolean }[] };
}
export type PageRoutineChoice = Omit<AcceptChoice, 'name' | 'schedule' | 'prompt' | 'recipe'>;
export interface RoutineView extends RunSettings {
  id: string; name: string; projectPath: string; kind: 'ai' | 'script' | 'flow'; prompt?: string; command?: string[]; schedule: string;
  /** A flow: its folder's name and the fingerprint of the version that runs. */
  flow?: { name: string; version: string };
  missed: 'once' | 'skip'; notify: 'problems' | 'files' | 'always'; paused: boolean; createdAt: number; lastCheck: number;
  next: number | null;
  /** Its version: 0 for one written before versions, and one more at every change (a small setting, a
   * save from the tab). A save by hand says which one it read, so it never writes over a later change. */
  rev?: number;
  /**
   * The session with its draft of this routine open, if any: its change is being made there, so a
   * save by hand waits (or offers to open it or to let the draft go). Null: none.
   */
  editing?: { sessionId: string } | null;
  /** When it would run next if it were not paused, on the server's clock (the hour a paused row shows). */
  upcoming?: number | null;
  runs: RunView[];
  /** A recipe each run launches, as stored: read it with care, a newer Battuta may have written it. */
  recipe?: unknown;
  /** Made from a template of the Office kit: without a model, each run takes the default one. */
  template?: string;
}
export interface ScheduledView { id: string; sessionId: string; text: string; at: number; createdAt: number; attempts: number; lastError?: string; /** Going out now: it can be neither cancelled nor edited. */ sending?: boolean }
export interface ProposalView {
  id: string; sessionId: string; projectPath: string; draft: import('../chat.ts').RoutineDraft; createdAt: number;
  /** Its first run if created now, on the server's clock. */
  first?: number | null;
}
/** A routine template of the Office kit: its kit recipe and when it runs, at the time the form starts with. */
export interface RoutineTemplateView { id: string; recipe: string; schedule: string; time: string }
/** What a repository would run on a write of Battuta's, as the trust notices list it. */
export interface RepoRunnerView { kind: 'hook' | 'filter' | 'signing' | 'other'; name: string; detail?: string }
/**
 * Whether Battuta may write in a project's repository: trusted, or what it brings and the
 * fingerprint a «Confiar» answers for; `unchecked` when it could not be checked (nothing to trust).
 */
export interface RepoTrustStateView { trusted: boolean; fingerprint: string; items: RepoRunnerView[]; unchecked?: true }
/** Te toca: a repository whose routines run in a worktree and need its person's trust. */
export interface RepoTrustPendingView extends RepoTrustStateView { projectPath: string; routines: { id: string; name: string }[] }
/**
 * A script routine's code as it is now (spec 6, «Rutinas»), for the card that approves it again: its
 * print (what «Permitir» sends back), the files its command names, the start of its program and the
 * files that changed since it was approved (`changed`, when it kept them); or
 * why it cannot be watched.
 */
export type RoutineCodeView = { print: string; files: string[]; code?: { file: string; text: string }; changed?: string[] } | { error: string };

export interface RoutinesView {
  routines: RoutineView[]; scheduled: ScheduledView[]; proposals: ProposalView[];
  /** «Incluidas en Battuta»: only with Rutinas and Recetas on (GET /api/routines; not in the event). */
  templates?: RoutineTemplateView[];
  /** Runs in Te toca's «Te esperan» or «Para ver». */
  attention: RunView[];
  /** Runs set aside in «Para luego», newest first. */
  later?: RunView[];
}

/**
 * Rutinas en un calendario, GET /api/routines/calendar?from=&to=. Past: the runs Battuta
 * kept. To come: what the clock will start, projected with its own cron and its own catch-up rule.
 * `next` is «próxima»; the rest are a run's status.
 */
export type CalendarState = RunView['status'] | 'next';
/** The cell items are grouped by: the hour (the day view), the day (the week and the month). */
export type CalendarUnit = 'hour' | 'day';
export interface CalendarItem {
  /** The Rutinas row it belongs to, with that list's keys: `r-<routine>`, `s-<scheduled>`, `c-<session>-<cron>`, `n-<cloud>`. */
  key: string;
  at: number;
  state: CalendarState;
  /** A run that went (or will go, at the next look of the clock) late: «recuperada». */
  recovered?: boolean;
  /** A kept run: opened in Rutinas as it is. */
  run?: RunView;
  /** Several of one row in one hour (an every-minute cron), or a skipped streak: how many, and the last. */
  count?: number;
  until?: number;
}
export interface CalendarSource {
  key: string;
  cls: 'local' | 'scheduled' | 'session' | 'cloud';
  title: string;
  kind?: 'ai' | 'script' | 'flow';
  /**
   * A local routine's kept history: its oldest run, and whether older ones were let go (Battuta keeps
   * the last ones). Before `since`, an empty calendar is not «it did not run».
   */
  since?: number | null;
  trimmed?: boolean;
  /** A run of it still goes: the next one would be skipped if it does not end first. */
  going?: boolean;
  /** Its assistant is turned off here: its runs will not start, and are drawn so. */
  assistantOff?: boolean;
  /** Too many in the range: drawn up to here. */
  partialAfter?: number;
}
export interface CalendarView {
  from: number; to: number; now: number; unit: CalendarUnit; sources: CalendarSource[]; items: CalendarItem[];
  /** How many runs each routine keeps (the oldest go first). */
  kept: number;
  /** Too many items for one answer: those from here on were left out. */
  cutAfter?: number;
}

/**
 * The read-only link that feeds the routine calendar to other calendars (spec 6).
 * `createdAt` says there is one; `url` is null when there is none, or when the link was made by an
 * earlier run of Battuta (only its hash is kept, so the address cannot be rebuilt).
 */
export interface CalendarSubscriptionView {
  url: string | null;
  createdAt: number | null;
}

/**
 * A run of a cloud routine, as list_runs gave it (spec 6): its conversation stays on claude.ai.
 * Every text is plain and capped; the links are only https://claude.ai/… (`url`) and
 * https://github.com/… or https://claude.ai/… (`link`, a branch or pull request).
 */
export interface CloudRunView {
  id: string;
  title: string;
  status: string;
  at: number | null;
  url: string | null;
  /** The short result claude.ai gives, if it gives one. */
  summary: string | null;
  durationMs: number | null;
  branch: string | null;
  link: string | null;
}
/** The runs of a cloud routine as Battuta last read them, and when. */
export interface CloudRunsSaved { at: number; runs: CloudRunView[] }
/** One saved run, for its screen (#/routines/n-<id>/runs/<runId>): only from what was read, never a new reading. */
export interface CloudRunPage { routineId: string; routineName: string | null; readAt: number; run: CloudRunView }
/**
 * The Python Battuta brings for the routines' steps of code, as Estado shows it: downloaded the first
 * time it is needed, or now with «Descargar ahora». Never its path on disk. `received` and `total`:
 * while it downloads, the bytes of the package. `noexec`: its folder does not let programs run.
 */
export interface PythonRuntimeView {
  state: 'absent' | 'downloading' | 'ready' | 'failed' | 'unsupported';
  version: string;
  reason?: 'network' | 'damaged' | 'disk' | 'folder' | 'noexec' | 'other';
  received?: number;
  total?: number;
  /** Whether this computer encloses the steps of code (proved with this Python once it is there). */
  steps?: StepEnclosureView;
}

/**
 * How much of a step of code this computer encloses (plan of Flujos, §3): `full`, everything it
 * promises (Linux with bubblewrap); `partial`, enclosed but with something the system cannot close
 * (macOS: a step can read the environment of the person's other processes, where keys may be), so a
 * version needs the person's box and try_flow asks as a command; `none`, not enclosed at all.
 */
export type StepCoverage = 'full' | 'partial' | 'none';

/**
 * Whether the routines' steps of code run enclosed on this computer (plan of Flujos, §3). `install`:
 * Linux without bubblewrap, where installing it is the way to enclose them.
 */
export interface StepEnclosureView { coverage: StepCoverage; install?: 'bubblewrap' }
