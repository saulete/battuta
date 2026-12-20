/**
 * Tareas (spec 6): what a person writes down so as not to forget it, and the commission of a
 * session when it is started. Pure types and limits, for the server and the page.
 *
 * One source of truth for where a task stands: `stage`. `done` is derived from it (`stage: done`),
 * kept in the row only so a previous page still reads it. `group` is «Cuándo».
 */

/** Where an open task stands. `unsorted` is «Sin ordenar», where everything written falls first. */
export const TASK_GROUPS = ['unsorted', 'today', 'next', 'someday'] as const;
export type TaskGroup = (typeof TASK_GROUPS)[number];

/** The view Tareas opens with; `table` is the one for work, `board` the one for the stages at a glance. */
export type TasksViewMode = 'table' | 'board';
/** The stages the table filters by, or every one of them. */
export const TASKS_TABLE_STAGES = ['backlog', 'running', 'waiting', 'review', 'done', 'all'] as const;
export type TasksTableStage = (typeof TASKS_TABLE_STAGES)[number];
/** «Cuándo» in the table, or every group. */
export type TasksTableWhen = 'all' | TaskGroup;
/** How the table is ordered; the stage is the one that tells the work apart. */
export const TASKS_TABLE_ORDERS = ['stage', 'project', 'activity', 'title'] as const;
export type TasksTableOrder = (typeof TASKS_TABLE_ORDERS)[number];
/** The table's filters this person left: the search is this visit's, so it is never here. */
export interface TasksTableFilters {
  stage: TasksTableStage;
  project: string;
  when: TasksTableWhen;
}
/** Tareas as this person left it: the view, the table's filters and its order. */
export interface TasksPrefs {
  view: TasksViewMode;
  filters: TasksTableFilters;
  order: TasksTableOrder;
}
export const defaultTasksTableFilters = (): TasksTableFilters => ({ stage: 'all', project: 'all', when: 'all' });
export const defaultTasksPrefs = (): TasksPrefs => ({ view: 'table', filters: defaultTasksTableFilters(), order: 'stage' });

/** Backlog is «not started yet», not «some day»: «Cuándo» is the group. */
export const TASK_STAGES = ['backlog', 'running', 'waiting', 'review', 'done', 'discarded'] as const;
export type TaskStage = (typeof TASK_STAGES)[number];

/** One line, long enough for a sentence with a link. */
export const TASK_TEXT_MAX = 500;
export const TASK_BRIEF_MAX = 20_000;
export const TASK_CRITERIA_MAX = 10_000;
export const TASK_MODEL_MAX = 300;
export const TASK_EVENT_NOTE_MAX = 2_000;
/** What a delivery keeps of its summary, whole: who delivers (the person or a session) is held to it. */
export const TASK_SUMMARY_MAX = 20_000;

/** A line of the history: a longer text is cut, and the cut shows («…»), never in silence. */
export function taskEventNote(text: string, max = TASK_EVENT_NOTE_MAX): string {
  return text.length <= max ? text : `${text.slice(0, max - 1)}…`;
}
/** Deliverables one delivery names. */
export const TASK_DELIVERY_FILES_MAX = 50;
/** Open tasks one person may have; past that a new one is refused (a list, not a store). */
export const TASKS_OPEN_MAX = 1000;
/** Hecho shows the last ones done; the count says how many there are. */
export const TASKS_DONE_SHOWN = 200;
/** The old done and discarded matches a search's fold shows; `total` says how many there are. */
export const TASK_OLD_MATCHES_SHOWN = 50;
/** The history one task keeps: the oldest go when it passes (a task is worked on for days, not years). */
export const TASK_EVENTS_MAX = 500;
/** The long fields an `edited` event keeps as they were and as they became, to compare and to recover. */
export const TASK_KEPT_FIELDS = ['text', 'brief', 'criteria'] as const;
export type TaskKeptField = (typeof TASK_KEPT_FIELDS)[number];
/**
 * What one `edited` event keeps of those fields, before and after added up, in characters: a whole
 * brief rewritten (twice TASK_BRIEF_MAX) fits. A field that does not fit in what is left is not kept
 * (`cut`): never half a text. With TASK_EVENTS_MAX it bounds a task's history on disk.
 */
export const TASK_EDIT_KEPT_MAX = 40_000;
/** Slices a feature holds: one level, and no more than this (a work plan, not a backlog). */
export const TASK_CHILDREN_MAX = 20;
/** Slices of one feature that may hold a session at once, for cost; the team's own caps also apply. */
export const TASK_SLICES_RUNNING_MAX = 3;
/** Proposals one session may keep waiting: the newest stay. */
export const TASK_PROPOSALS_MAX = 20;

/** What the person did with a task, one row of its history. */
export const TASK_EVENT_ACTIONS = [
  'created', 'started', 'start-failed', 'taken', 'delivered', 'accepted', 'completed', 'changes', 'changes-failed', 'discarded', 'reopened', 'stage', 'edited', 'removed', 'restored', 'merged', 'merge-failed', 'coordinated',
] as const;
export type TaskEventAction = (typeof TASK_EVENT_ACTIONS)[number];

/** A file a delivery names: where it is, and what the session said it is. */
export interface TaskDeliveryFile {
  /** The entregable's row in Battuta's register, to open it; null for a delivery from before. */
  id: string | null;
  /** The session that handed it over: its document tab opens it. */
  sessionId: string | null;
  path: string;
  name: string | null;
  caption: string | null;
}

export interface TaskDeliveryView {
  summary: string;
  files: TaskDeliveryFile[];
  at: number;
}

/** The session of a task, as the list reads it now (never persisted: the session may be gone). */
export interface TaskSessionView {
  id: string;
  state: 'starting' | 'idle' | 'running' | 'requires_action' | 'dormant' | 'orphan' | 'closed';
  status: 'open' | 'closed' | 'archived';
  lastTurnOk: boolean | null;
  cwd: string;
  projectPath: string;
  /** The Battuta worktree it works in, by name; null or absent when it works in the project's folder. */
  worktree?: string | null;
  assistant: string;
  /** It has permissions, questions or plans waiting for the person. */
  asks: number;
  /** Why its assistant could not start it, when Battuta knows (a start that failed after saving). */
  startError: string | null;
}

export interface TaskEventView {
  id: string;
  action: TaskEventAction;
  at: number;
  note: string | null;
  /** Who did it: the person, or the session that works for them. */
  actor: { kind: string; id: string; for?: string };
  /** A `created` event whose text a session wrote (also a proposal the person accepted). */
  bySession?: boolean;
  /** An `edited` event: the long fields whose before and after it keeps (read apart), when any. */
  kept?: TaskKeptField[];
  /** An `edited` event: the long fields it changed but were too long to keep, when any. */
  cut?: TaskKeptField[];
}

/** One long field as an edit found it and left it. */
export interface TaskEditChange {
  field: TaskKeptField;
  before: string | null;
  after: string | null;
}

/** What an `edited` event keeps, read on demand: the fields kept whole and the ones left out. */
export interface TaskEditChangeView {
  changes: TaskEditChange[];
  cut: TaskKeptField[];
}

export interface TaskView {
  id: string;
  text: string;
  /** Its group, kept while it is done: unmarked, it goes back there. */
  group: TaskGroup;
  /** Where it stands; the one source of truth. */
  stage: TaskStage;
  /** Derived: `stage === 'done'`. Kept for a page from before stages. */
  done: boolean;
  doneAt: number | null;
  /** When it came into its group, or its stage: the newest first. */
  placedAt: number;
  createdAt: number;
  /** The project it is commissioned in; null for a personal task. */
  project: string | null;
  /** The agent it starts with, as chosen at Empezar. */
  assistant: string | null;
  model: string | null;
  brief: string | null;
  /** The acceptance criteria, as text (a list with boxes, written by the person). */
  criteria: string | null;
  sessionId: string | null;
  /** The session that proposed or lent the task, kept after the link is gone. */
  originSessionId: string | null;
  /**
   * The text was written by a session: with its tool, or as a proposal the person accepted (the
   * person's own conversion of a session, and their own task, are false). The reads that show a
   * task —the list, its detail, an add or a change— set it from its `created` event; a path that
   * only finds the row (`bySession`, `byOriginSession`, a change with nothing to write) leaves it
   * out. Never stored in the row.
   */
  createdBySession?: boolean;
  /** The feature it is a slice of; null for a task of its own. */
  parentId: string | null;
  /** Its slices, not counting discarded ones; derived on every read, never stored. */
  sliceCount?: number;
  slicesDone?: number;
  /** It holds slices, also discarded ones: a container, never a session of its own. */
  isParent?: boolean;
  /** What it delivered, once it went to review. */
  delivery: TaskDeliveryView | null;
  /** Why its start failed (the session's named error), to show in the panel; null once it starts. */
  startError: string | null;
  /** The session as it is now; null when there is none or it no longer exists. */
  session: TaskSessionView | null;
  /** It has a sessionId but the session is no longer known (after a restart, or deleted). */
  sessionMissing: boolean;
  /** Its history has more than the mark (a start, a delivery, a review): it is Descartar, not Quitar. */
  hasHistory: boolean;
}

/** What a session proposes for a task: the person accepts it, edits it or discards it. */
export interface TaskProposalDraft {
  /** Its title, one line. */
  text: string;
  brief: string | null;
  criteria: string | null;
  /** Why the session proposes it, one line. */
  why: string | null;
}

/** The fields of a task a session may propose to change: never its stage, session or delivery. */
export const TASK_PROPOSAL_FIELDS = ['text', 'brief', 'criteria', 'project', 'group'] as const;
export type TaskProposalField = (typeof TASK_PROPOSAL_FIELDS)[number];

/** One field as the task had it and as the session proposes it: the diff the person sees. */
export interface TaskProposalChange {
  field: TaskProposalField;
  before: string | null;
  after: string | null;
}

/** The fields a direct edit may send with the value it read: the same rule as a proposal's `before`. */
export const TASK_EDIT_FIELDS = ['text', 'brief', 'criteria', 'project', 'group', 'assistant', 'model', 'parentId'] as const;
export type TaskEditField = (typeof TASK_EDIT_FIELDS)[number];
/** What an edit read of each field it changes (null: it had none); a value that moved is `stale`. */
export type TaskEditBefore = Partial<Record<TaskEditField, string | null>>;

/** How a proposed task would leave the list: «Quitar» deletes it; «Descartar» keeps it apart. */
export type TaskProposalRemoval = 'remove' | 'discard';

/** The task's fields a removal proposal remembers, so a change meanwhile never goes unseen. */
export const TASK_PROPOSAL_SNAPSHOT_FIELDS = ['text', 'brief', 'criteria', 'project', 'group', 'stage'] as const;
export type TaskProposalSnapshotField = (typeof TASK_PROPOSAL_SNAPSHOT_FIELDS)[number];
export type TaskProposalSnapshot = Pick<TaskView, TaskProposalSnapshotField>;

/** The fields of a task a removal proposal keeps as it saw them. */
export function taskProposalSnapshot(task: TaskView): TaskProposalSnapshot {
  return {
    text: task.text, brief: task.brief, criteria: task.criteria,
    project: task.project, group: task.group, stage: task.stage,
  };
}

interface TaskProposalBase {
  id: string;
  /** The session that proposed it: its origin, not the session that would run it. */
  sessionId: string;
  projectPath: string;
  assistant: string;
  createdAt: number;
}

/** A task a session proposed to create; it is not a task until the person accepts it (then Backlog). */
export interface TaskProposalCreate extends TaskProposalBase {
  mode: 'create';
  draft: TaskProposalDraft;
  /** The main task it is proposed as a slice of; null for a task of its own. */
  parentId: string | null;
  parentText: string | null;
  /** The main task's project: a slice inherits it, and the card names that project. */
  parentProject: string | null;
}

/** A change a session proposed to a task that already exists; only the changed fields apply. */
export interface TaskProposalUpdate extends TaskProposalBase {
  mode: 'update';
  taskId: string;
  /** The task's title when it was proposed, to name it even when the title is one of the changes. */
  taskText: string;
  changes: TaskProposalChange[];
  why: string | null;
}

/** A task a session proposed to take out; the person accepts it or discards the proposal. */
export interface TaskProposalRemove extends TaskProposalBase {
  mode: 'remove';
  taskId: string;
  taskText: string;
  removal: TaskProposalRemoval;
  /** The task as it was when proposed: any later change in these fields makes it stale. */
  snapshot: TaskProposalSnapshot;
  why: string | null;
}

/** A proposal waiting for the person: a new task, changes to one, or taking it out. */
export type TaskProposalView = TaskProposalCreate | TaskProposalUpdate | TaskProposalRemove;

/** The fields a session may propose for a task in this stage, as the panel's own locks. */
export function taskProposalFieldAllowed(stage: TaskStage, field: TaskProposalField): boolean {
  if (stage !== 'backlog' && stage !== 'running' && stage !== 'waiting' && stage !== 'review') return false;
  return field === 'text' || field === 'group' ? true : stage === 'backlog';
}

/** What the page calls a proposal: its new title, or the task it would change or take out. */
export function taskProposalTitle(p: TaskProposalView): string {
  return p.mode === 'create' ? p.draft.text : p.taskText;
}

/** Why the session proposes it, one line; a create keeps it in its draft, as a proposal saved before. */
export function taskProposalWhy(p: TaskProposalView): string | null {
  return p.mode === 'create' ? p.draft.why : p.why;
}

/** The project the card names: a proposed subtask's main task inherits its own, not the session's. */
export function taskProposalProject(p: TaskProposalView): string {
  return p.mode === 'create' && p.parentId ? p.parentProject ?? '' : p.projectPath;
}

export interface TasksView {
  /** Open tasks (not done, not discarded), the newest placed first; the board groups them by stage. */
  open: TaskView[];
  /** The last done, the newest first, up to TASKS_DONE_SHOWN. */
  done: TaskView[];
  doneCount: number;
  /** The last discarded, for the board's fold; never counted as work. */
  discarded: TaskView[];
}

/** What a search finds among the done and discarded tasks the list did not load. */
export interface TaskOldMatchesView {
  /** The newest matches, up to TASK_OLD_MATCHES_SHOWN. */
  items: TaskView[];
  /** How many old matches there are in all, also past the ones shown. */
  total: number;
}

/** The table's filters a search of the old tasks also applies. */
export interface TaskOldSearchFilters {
  stage?: TasksTableStage;
  /** A project path, or `none` for personal tasks; absent: every project. */
  project?: string;
  when?: TasksTableWhen;
}

/** Tasks scan long briefs: lower-case and the combining marks of Latin accents, without the broad diacritic regex of `norm`. */
const taskSearchNorm = (s: string): string => s.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');

/**
 * The text a task is searched in: title, brief, criteria and delivery, without capitals or accents.
 * Every word of the search has to appear, as in the task's loaded table.
 */
export function taskSearchText(task: Pick<TaskView, 'text' | 'brief' | 'criteria' | 'delivery'>): string {
  const delivery = task.delivery
    ? [task.delivery.summary, ...task.delivery.files.flatMap((f) => [f.path, f.name ?? '', f.caption ?? ''])]
    : [];
  return taskSearchNorm([task.text, task.brief ?? '', task.criteria ?? '', ...delivery].join('\n'));
}

/** Whether a task matches the search: every word, in its title, brief, criteria or delivery. */
export function taskMatchesQuery(task: Pick<TaskView, 'text' | 'brief' | 'criteria' | 'delivery'>, query: string): boolean {
  const terms = taskSearchNorm(query).split(/\s+/).filter(Boolean);
  if (!terms.length) return true;
  const text = taskSearchText(task);
  return terms.every((term) => text.includes(term));
}

/** One task with its history and the tasks around it, for the panel. */
export interface TaskDetailView {
  task: TaskView;
  events: TaskEventView[];
  /** The slices of a feature, oldest first; empty for anything else. */
  slices: TaskView[];
  /** The feature a slice belongs to; null for a task of its own. */
  parent: TaskView | null;
}

/** What «Añadir rebanada» answers: the feature with its new progress, and the slice itself. */
export interface TaskSliceAddedView {
  parent: TaskView;
  slice: TaskView;
}

/** What «Coordinar» answers: the coordinator session, new or the one already open. */
export interface TaskCoordinateView {
  sessionId: string;
  createdSession: boolean;
}

/**
 * What «Deshacer» answers: the task, and whether a subtask came back as a main task because its
 * parent no longer exists, is closed or no longer admits it.
 */
export interface TaskRestoreView extends TaskView {
  detached?: true;
}

/**
 * A turn that ended and left no delivery is «Sin entregar»: an `idle` turn that finished (with or
 * without a result) or a closed/archived session. `dormant` is «En marcha», without a card.
 */
export function taskUndelivered(task: Pick<TaskView, 'stage' | 'delivery' | 'session'>): boolean {
  if (task.stage !== 'running' || task.delivery || !task.session) return false;
  const s = task.session;
  if (s.status !== 'open') return true;
  return s.state === 'idle' && s.lastTurnOk !== null;
}

/** It waits for the person in Te toca: delivered, or ended without delivering. */
export function taskInReview(task: Pick<TaskView, 'stage' | 'delivery' | 'session'>): boolean {
  return task.stage === 'review' || taskUndelivered(task);
}

/**
 * «Quitar» (with Deshacer) is for a task with no session, no delivery and no review, also when it is
 * done: its history is only the mark. Anything else is «Descartar».
 */
export function taskRemovable(task: Pick<TaskView, 'stage' | 'sessionId' | 'delivery' | 'isParent'>): boolean {
  return !task.isParent && !task.sessionId && !task.delivery && task.stage !== 'review' && task.stage !== 'discarded';
}

/**
 * The name of the Battuta worktree a slice works in: its words and a tail of its id, so two slices
 * never take each other's branch. Lower-case letters, digits and dashes, 41 at most.
 */
export function taskWorktreeName(text: string, id: string): string {
  const slug = text.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
    .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 28).replace(/-+$/g, '');
  return `${slug ? `${slug}-` : ''}${taskWorktreeKey(id)}`.slice(0, 41).replace(/-+$/g, '');
}

/** The tail of a task's id that its worktree name carries, whatever its title said afterwards. */
export function taskWorktreeKey(id: string): string {
  return id.toLowerCase().replace(/[^a-z0-9]/g, '').slice(-8) || 'slice';
}

/**
 * The Battuta worktree of a task, by the id in its name — also when its title changed after it
 * started — and any suffix; the most recent one, by when it stopped and then by suffix.
 */
export function taskWorktreeOf<T extends { path: string; owner?: 'ours' | 'foreign' | 'unknown' | null; stoppedSince?: number | null }>(
  task: { id: string }, list: readonly T[],
): T | null {
  const re = new RegExp(`(?:^|-)${taskWorktreeKey(task.id)}(?:-(\\d+))?$`);
  const found: { w: T; suffix: number }[] = [];
  for (const w of list) {
    if (w.owner !== 'ours') continue;
    const name = w.path.split(/[\\/]/).filter(Boolean).pop() ?? '';
    const m = re.exec(name);
    if (m) found.push({ w, suffix: Number(m[1] ?? 0) });
  }
  found.sort((a, b) => (b.w.stoppedSince ?? 0) - (a.w.stoppedSince ?? 0) || b.suffix - a.suffix);
  return found[0]?.w ?? null;
}

/** What the person can do from the panel and the task's row, by its stage. Pure. */
export type TaskTransition = 'start' | 'deliver' | 'accept' | 'complete' | 'changes' | 'discard' | 'reopen' | 'mark-done' | 'mark-open';

const FROM: Record<TaskTransition, readonly TaskStage[]> = {
  start: ['backlog'],
  deliver: ['running'],
  accept: ['review'],
  complete: ['backlog', 'running', 'waiting', 'review'],
  changes: ['review'],
  discard: ['backlog', 'running', 'waiting', 'review', 'done'],
  reopen: ['review', 'done', 'discarded'],
  'mark-done': ['backlog'],
  'mark-open': ['done'],
};

export const canTransition = (stage: TaskStage, action: TaskTransition): boolean => FROM[action].includes(stage);

/** The stage a transition leaves, or null when it does not belong here. */
export function stageAfter(stage: TaskStage, action: TaskTransition): TaskStage | null {
  if (!canTransition(stage, action)) return null;
  switch (action) {
    case 'start':
    case 'changes':
      return 'running';
    case 'deliver':
      return 'review';
    case 'accept':
    case 'complete':
    case 'mark-done':
      return 'done';
    case 'discard':
      return 'discarded';
    case 'reopen':
    case 'mark-open':
      return 'backlog';
  }
}
