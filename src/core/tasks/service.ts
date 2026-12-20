import type { PermissionMode } from '../../shared/events.ts';
import type { Actor } from '../access.ts';
import { cleanTaskBlock, cleanTaskText, filesOf, TaskError, TaskStore } from './store.ts';
import { may, personActor, type TaskAction } from './access.ts';
import { changesPrompt, defaultTexts, type TaskTexts } from './prompt.ts';
import { SESSION_ENDED, TaskRunnerError, type TaskLimits, type TaskRunner, type TaskSessionInfo, type TaskTeam } from './runner.ts';
import { TaskProposalChanges } from './proposal-changes.ts';
import { startTask, type StartDeps, type StartOptions, type TaskStartView } from './start.ts';
import { mergeDepsOf, mergeTask, type TaskMergeDeps, type TaskMergeOutcome, type TaskMergePorts } from './merge.ts';
import { coordinateTask } from './coordinate.ts';
import { changeTask, type ChangeDeps, type ChangeInput } from './change.ts';
import { requestChangesTask, continueTask, type ChangesDeps } from './changes.ts';
import { deliverTask, acceptTask, completeTask, type ReviewLoopDeps } from './review-loop.ts';
import { addFromSessionTask, type FromSessionDeps } from './from-session.ts';
import { RemovedTasks, removeTask, restoreTask, type TaskRestoreDeps } from './restore.ts';
import { missingSession, sessionRemoved, sessionStartFailed, type LostSessionDeps } from './lost-session.ts';
import {
  addSlice as addSliceTask, assertOpenRoom as assertOpenRoomTask, assertSliceRoom as assertSliceRoomTask,
  projectToTake, type SlicesDeps,
} from './slices.ts';
import {
  stageAfter, TASK_BRIEF_MAX,
  TASK_CRITERIA_MAX, TASK_MODEL_MAX,
  type TaskDeliveryFile, type TaskDetailView, type TaskEditChangeView, type TaskOldMatchesView, type TaskOldSearchFilters, type TaskSliceAddedView, type TaskStage, type TaskView, type TasksView,
  type TaskCoordinateView, type TaskRestoreView,
} from '../../shared/tasks.ts';

export { TASKS_SPACE, TASKS_SPEC, TASKS_EVENTS_SPACE, TASKS_EVENTS_SPEC, TaskError, TaskStore, cleanTaskBlock, cleanTaskText, stageOf } from './store.ts';
export type { TaskErrorCode } from './store.ts';
export { may } from './access.ts';
export type { TaskAction } from './access.ts';
export { changesPrompt, startPrompt } from './prompt.ts';
export type { TaskTexts } from './prompt.ts';
export { TaskRunnerError } from './runner.ts';
export type { TaskRunner, TaskSessionInfo, TaskLimits } from './runner.ts';

export interface TaskServiceDeps {
  store: TaskStore;
  runner: TaskRunner;
  person: { id: string; name: string };
  now?: () => number;
  /** The person's words for the session: the page's language. */
  texts?: TaskTexts;
  /** What the task's session handed over (its Entregables rows), linked to the delivery. */
  filesOf?: (sessionId: string) => Promise<TaskDeliveryFile[]>;
  /** The team's brakes for a slice's or a daughter's session; without them, only the task's own cap. */
  limits?: TaskLimits;
  /** A known project of this person, as its path; without it a session does not write a project. */
  projectAllowed?: (ref: string) => Promise<string | null>;
  /** A folder of the system (the home, its Library…): never a task's project, also for the person. */
  isSystemFolder?: (path: string) => boolean;
  /** The team's door: a task started with `parentSession` asks it for a daughter. */
  team?: TaskTeam;
  /** The person's default permission mode (Ajustes), for «Coordinar»; Manual without it. */
  defaultMode?: () => PermissionMode;
  /** The task's merge: its worktrees and the one merge path; absent when Tareas does not offer it. */
  merge?: TaskMergePorts;
  log?: (e: unknown) => void;
}

/**
 * The loop of a task (spec 6): Empezar, deliver, accept, request changes, discard and reopen, with
 * one lock per task, the transitions in `shared/tasks.ts`, and the history in `tasks.events`.
 * The stage is the only source; the session is an execution of it, never another state. No session
 * stays alive when the person closes, discards, reopens or unmarks the task.
 */
export class TaskService {
  private readonly store: TaskStore;
  private readonly runner: TaskRunner;
  private readonly person: { id: string; name: string };
  private readonly now: () => number;
  private readonly tr: TaskTexts;
  private readonly handOver: (sessionId: string) => Promise<TaskDeliveryFile[]>;
  private readonly limits: TaskLimits;
  private readonly projectAllowed: (ref: string) => Promise<string | null>;
  private readonly isSystemFolder: (path: string) => boolean;
  private readonly team: TaskTeam | null;
  private readonly defaultMode: () => PermissionMode;
  private readonly mergeDeps: TaskMergeDeps;
  private readonly changeDeps: ChangeDeps;
  private readonly changesDeps: ChangesDeps;
  private readonly reviewDeps: ReviewLoopDeps;
  private readonly fromSessionDeps: FromSessionDeps;
  private readonly log: (e: unknown) => void;
  /** The session's proposals: reading a task it may see, and applying an accepted change or removal. */
  readonly proposals: TaskProposalChanges;
  private readonly locks = new Map<string, Promise<unknown>>();
  /** The last rows «Quitar» removed, for «Deshacer», for a few minutes. */
  private readonly removed: RemovedTasks;
  private readonly restoreDeps: TaskRestoreDeps;
  /** The sessions of tasks this Battuta has read or started: an event of another one is not looked at. */
  private readonly watched = new Set<string>();
  /** The old-search scan running now for this person: a new one aborts it, so only one scans at a time. */
  private oldSearch: AbortController | null = null;

  constructor(d: TaskServiceDeps) {
    this.store = d.store;
    this.runner = d.runner;
    this.person = d.person;
    this.now = d.now ?? Date.now;
    this.tr = d.texts ?? defaultTexts;
    this.handOver = d.filesOf ?? (async () => []);
    this.limits = d.limits ?? { openChildren: () => Number.POSITIVE_INFINITY, activeChildren: () => 0 };
    this.projectAllowed = d.projectAllowed ?? (async () => null);
    this.isSystemFolder = d.isSystemFolder ?? (() => false);
    this.team = d.team ?? null;
    this.defaultMode = d.defaultMode ?? (() => 'default');
    this.mergeDeps = mergeDepsOf(this.store, this.runner, d.merge);
    this.removed = new RemovedTasks(this.now);
    this.restoreDeps = {
      store: this.store, removed: this.removed,
      personActor: () => this.personActor(),
      locked: (id, fn) => this.locked(id, fn),
      assert: (id, actor, action) => this.assert(id, actor, action),
      withSession: (task) => this.withSession(task),
      sliceDeps: () => this.sliceDeps(),
    };
    this.changeDeps = {
      store: this.store, now: this.now,
      personActor: () => this.personActor(),
      assert: (id, actor, action) => this.assert(id, actor, action),
      checkedProject: (project, actor) => this.checkedProject(project, actor),
      sliceDeps: () => this.sliceDeps(),
      mayClose: (task, actor) => this.mayClose(task, actor),
      closeTaskSession: (task, actor) => this.closeTaskSession(task, actor),
      withSession: (task) => this.withSession(task),
      daughterOf: (task, actor) => this.daughterOf(task, actor),
      locked: (id, fn) => this.locked(id, fn),
    };
    this.log = d.log ?? ((e) => console.error('tasks:', e));
    this.changesDeps = {
      store: this.store, runner: this.runner, tr: this.tr, now: this.now,
      personActor: () => this.personActor(),
      assert: (id, actor, action) => this.assert(id, actor, action),
      locked: (id, fn) => this.locked(id, fn),
      closeTaskSession: (task, actor) => this.closeTaskSession(task, actor),
      withSession: (task) => this.withSession(task),
      assertSliceRoom: (task) => this.assertSliceRoom(task),
      watched: this.watched,
      log: this.log,
    };
    this.reviewDeps = {
      store: this.store, tr: this.tr, now: this.now, handOver: this.handOver,
      personActor: () => this.personActor(),
      assert: (id, actor, action) => this.assert(id, actor, action),
      locked: (id, fn) => this.locked(id, fn),
      mayClose: (task, actor) => this.mayClose(task, actor),
      daughterOf: (task, actor) => this.daughterOf(task, actor),
      closeTaskSession: (task, actor) => this.closeTaskSession(task, actor),
      withSession: (task) => this.withSession(task),
    };
    this.fromSessionDeps = {
      store: this.store, runner: this.runner, tr: this.tr, personId: this.person.id,
      personActor: () => this.personActor(),
      locked: (id, fn) => this.locked(id, fn),
      withSession: (task) => this.withSession(task),
      watched: this.watched,
    };
    this.proposals = new TaskProposalChanges({
      store: this.store,
      person: this.person,
      now: this.now,
      locked: (id, fn) => this.locked(id, fn),
      closeTaskSession: (task, actor) => this.closeTaskSession(task, actor),
      withSession: (task) => this.withSession(task),
    });
  }

  private personActor(): Actor {
    return personActor(this.person);
  }

  private sessionActor(sessionId: string): Actor {
    return { kind: 'session', id: sessionId, for: this.person.id };
  }

  /** Where a session works, for the project part of the permission rule; null for the person. */
  private projectOf(actor: Actor): string | null {
    return actor.kind === 'session' ? this.runner.session(actor.id)?.projectPath ?? null : null;
  }

  /**
   * The project a person or a session chooses: a known project of the person, never a folder of the
   * system. The session's own project is checked too: a session outside every project may work in a
   * folder of the system, and a task is never written into one.
   */
  private async checkedProject(project: string | null | undefined, _actor: Actor): Promise<string | null> {
    const clean = project ? cleanTaskBlock(project) : '';
    if (!clean) return null;
    const allowed = await this.projectAllowed(clean);
    if (!allowed) {
      if (this.isSystemFolder(clean)) throw new TaskError('forbidden', 'project-system');
      throw new TaskError('forbidden', 'project-not-allowed');
    }
    return allowed;
  }

  /**
   * A project a task already has, when the person is not choosing it: an old task keeps working
   * with a folder that is no longer a registered project. Only a system folder is refused; a folder
   * that is gone fails later, as it does today.
   */
  private checkedExistingProject(project: string | null | undefined): string | null {
    const clean = project ? cleanTaskBlock(project) : '';
    if (!clean) return null;
    if (this.isSystemFolder(clean)) throw new TaskError('forbidden', 'project-system');
    return clean;
  }

  private async locked<T>(id: string, fn: () => Promise<T>): Promise<T> {
    const before = this.locks.get(id) ?? Promise.resolve();
    const run = before.then(() => fn());
    const tail = run.then(() => undefined, () => undefined);
    this.locks.set(id, tail);
    try {
      return await run;
    } finally {
      if (this.locks.get(id) === tail) this.locks.delete(id);
    }
  }

  private async assertSliceRoom(task: TaskView): Promise<void> {
    return assertSliceRoomTask(this.sliceDeps(), task);
  }

  private async assertOpenRoom(): Promise<void> {
    return assertOpenRoomTask(this.sliceDeps());
  }

  /** What the slices take of the facade: its store, sessions and checks. */
  private sliceDeps(): SlicesDeps {
    return {
      store: this.store,
      runner: this.runner,
      personActor: () => this.personActor(),
      limits: this.limits,
      checkedProject: (project, actor) => this.checkedProject(project, actor),
      checkedExistingProject: (project) => this.checkedExistingProject(project),
      projectOf: (actor) => this.projectOf(actor),
      assert: (id, actor, action) => this.assert(id, actor, action),
      withSession: (task) => this.withSession(task),
      locked: (id, fn) => this.locked(id, fn),
    };
  }

  /** What the lost-session paths take of the facade: its store, sessions and lock. */
  private lostSessionDeps(): LostSessionDeps {
    return {
      store: this.store,
      runner: this.runner,
      personActor: () => this.personActor(),
      locked: (id, fn) => this.locked(id, fn),
    };
  }

  /** A session the person is done with: it is closed, never left working for a task that moved. */
  private async closeSession(id: string | null): Promise<void> {
    if (!id) return;
    await this.runner.close(id).catch((e: unknown) => this.log(e));
  }

  private async assert(id: string, actor: Actor, action: TaskAction): Promise<TaskView> {
    const task = await this.store.one(id, this.personActor());
    if (!task) throw new TaskError('not-found');
    const daughterOf = this.daughterOf(task, actor);
    if (may({ personId: this.person.id, actor, task, action, sessionProject: this.projectOf(actor), daughterOf }) !== 'yes') throw new TaskError('forbidden');
    return task;
  }

  /** Whether the task's session is a daughter of this session, while its team is on. */
  private daughterOf(task: Pick<TaskView, 'sessionId'>, actor: Actor): boolean {
    if (actor.kind !== 'session' || !task.sessionId) return false;
    return this.runner.session(task.sessionId)?.parentId === actor.id && (this.team?.enabled(actor.id) ?? false);
  }

  /**
   * The one rule before closing a task's session. A session may only close a daughter of its own
   * that is still open while its team is on; with the team stopped it is `team-off`, as
   * `close_session` says. The person may always; a daughter already closed is not a close.
   */
  private mayClose(task: Pick<TaskView, 'sessionId'>, actor: Actor): void {
    if (actor.kind !== 'session' || !task.sessionId) return;
    const s = this.runner.session(task.sessionId);
    if (!s || s.parentId !== actor.id || s.status !== 'open') return;
    if (!(this.team?.enabled(actor.id) ?? false)) throw new TaskError('team-off');
  }

  /** Closes the task's session through the one rule above; every task path uses this. */
  private async closeTaskSession(task: Pick<TaskView, 'sessionId'>, actor: Actor): Promise<void> {
    this.mayClose(task, actor);
    await this.closeSession(task.sessionId);
  }

  /** A task as the page reads it now: with its session, or saying the session is no longer known. */
  private withSession(task: TaskView): TaskView {
    if (!task.sessionId) return task;
    this.watched.add(task.sessionId);
    const s = this.runner.session(task.sessionId);
    return { ...task, session: s, sessionMissing: !s };
  }

  /** Whether this session is one of a task (or was): an event of any other is not looked at. */
  knowsSession(sessionId: string): boolean {
    return this.watched.has(sessionId);
  }

  async list(actor: Actor = this.personActor()): Promise<TasksView> {
    if (may({ personId: this.person.id, actor, task: null, action: 'see' }) !== 'yes') throw new TaskError('forbidden');
    let v = await this.store.list(this.personActor());
    // Every open task with a session is looked at again: after a restart `watched` is empty and the
    // session may have answered, closed or failed while Battuta was off. Not only failures.
    let changed = false;
    for (const task of v.open) {
      if (!task.sessionId || task.stage !== 'running' && task.stage !== 'waiting') continue;
      const s = this.runner.session(task.sessionId);
      if (s) { this.watched.add(s.id); changed = (await this.onSession(s)) || changed; }
      else changed = (await missingSession(this.lostSessionDeps(), task)) || changed;
    }
    if (changed) v = await this.store.list(this.personActor());
    const enrich = (t: TaskView): TaskView => this.withSession(t);
    return { open: v.open.map(enrich), done: v.done.map(enrich), doneCount: v.doneCount, discarded: v.discarded.map(enrich) };
  }

  /**
   * The done and discarded tasks the list did not load that match the search and its filters. One
   * scan runs per person: a new search aborts the previous one, and a request that goes away
   * (`signal`) stops it too.
   */
  async searchOlder(query: string, filters: TaskOldSearchFilters = {}, actor: Actor = this.personActor(), signal?: AbortSignal): Promise<TaskOldMatchesView> {
    if (may({ personId: this.person.id, actor, task: null, action: 'see' }) !== 'yes') throw new TaskError('forbidden');
    this.oldSearch?.abort();
    const stop = new AbortController();
    this.oldSearch = stop;
    const relay = (): void => { stop.abort(); };
    if (signal?.aborted) stop.abort();
    else signal?.addEventListener('abort', relay, { once: true });
    try {
      if (stop.signal.aborted) throw new TaskError('cancelled');
      const found = await this.store.searchOlder(query, filters, this.personActor(), stop.signal);
      if (stop.signal.aborted) throw new TaskError('cancelled');
      return { total: found.total, items: found.items.map((t) => this.withSession(t)) };
    } finally {
      signal?.removeEventListener('abort', relay);
      if (this.oldSearch === stop) this.oldSearch = null;
    }
  }

  async detail(id: string, actor: Actor = this.personActor(), o: { reconcile?: boolean } = {}): Promise<TaskDetailView> {
    await this.assert(id, actor, 'see');
    let d = await this.store.detail(id, this.personActor());
    if (!d) throw new TaskError('not-found');
    // A read that promises to change nothing does not reconcile the task with its session: only
    // the page's read (and the list) does that, because it has to show where the task really is.
    if (o.reconcile === false) return { ...d, task: this.withSession(d.task) };
    if (d.task.sessionId && d.task.stage !== 'review') {
      const s = this.runner.session(d.task.sessionId);
      if (s && (d.task.stage === 'running' || d.task.stage === 'waiting')) {
        this.watched.add(s.id);
        if (await this.onSession(s)) {
          d = await this.store.detail(id, this.personActor());
          if (!d) throw new TaskError('not-found');
        }
      } else if (!s && (await missingSession(this.lostSessionDeps(), d.task))) {
        d = await this.store.detail(id, this.personActor());
        if (!d) throw new TaskError('not-found');
      }
    }
    return { ...d, task: this.withSession(d.task) };
  }

  /** What one `edited` event of the task keeps, read apart from its history: whoever may see the task. */
  async editChange(id: string, eventId: string, actor: Actor = this.personActor()): Promise<TaskEditChangeView> {
    await this.assert(id, actor, 'see');
    const change = await this.store.editChange(id, eventId, this.personActor());
    if (!change) throw new TaskError('not-found');
    return change;
  }

  /** The task a session works on, for `deliver_task`; null when it works on none. */
  async bySession(sessionId: string, actor: Actor = this.personActor()): Promise<TaskView | null> {
    const t = await this.store.bySession(sessionId, this.personActor());
    if (!t) return null;
    if (may({ personId: this.person.id, actor, task: t, action: 'deliver', sessionProject: this.projectOf(actor) }) !== 'yes') throw new TaskError('forbidden');
    return this.withSession(t);
  }

  async add(text: string, o: {
    group?: TaskView['group']; done?: boolean; project?: string | null; brief?: string | null;
    criteria?: string | null; assistant?: string | null; model?: string | null;
    /** Only the loop's own doors set these: a task made from a session, or from an accepted proposal. */
    sessionId?: string | null; originSessionId?: string | null; stage?: TaskStage;
    /** The text was written by a session (an accepted proposal), keeping the person's actor. */
    textBySession?: boolean;
  } = {}, actor: Actor = this.personActor()): Promise<TaskView> {
    if (may({ personId: this.person.id, actor, task: null, action: 'add' }) !== 'yes') throw new TaskError('forbidden');
    const project = o.project !== undefined ? await this.checkedProject(o.project, actor) : undefined;
    const t = await this.store.add(text, {
      ...o,
      ...(project !== undefined ? { project: project ? project.slice(0, 4_096) : null } : {}),
      ...(o.brief !== undefined ? { brief: o.brief ? cleanTaskBlock(o.brief).slice(0, TASK_BRIEF_MAX) : null } : {}),
      ...(o.criteria !== undefined ? { criteria: o.criteria ? cleanTaskBlock(o.criteria).slice(0, TASK_CRITERIA_MAX) : null } : {}),
      ...(o.assistant !== undefined ? { assistant: o.assistant ? cleanTaskBlock(o.assistant).slice(0, 40) : null } : {}),
      ...(o.model !== undefined ? { model: o.model ? cleanTaskBlock(o.model).slice(0, TASK_MODEL_MAX) : null } : {}),
      ...(o.done !== undefined ? { stage: o.done ? 'done' as const : 'backlog' as const } : {}),
    }, actor);
    return this.withSession(t);
  }

  async addSlice(parentId: string, text: string, o: {
    group?: TaskView['group']; brief?: string | null; criteria?: string | null; assistant?: string | null; model?: string | null;
    /** The session that proposed it, kept after the link is gone, as a task of its own. */
    originSessionId?: string | null;
    /** The text was written by a session (an accepted proposal), keeping the person's actor. */
    textBySession?: boolean;
  } = {}, actor: Actor = this.personActor()): Promise<TaskSliceAddedView> {
    return addSliceTask(this.sliceDeps(), parentId, text, o, actor);
  }

  /** «Convertir esta sesión en tarea»: in from-session.ts. */
  async addFromSession(o: { sessionId: string; text: string; brief?: string | null; criteria?: string | null }, actor: Actor = this.personActor()): Promise<TaskView> {
    return addFromSessionTask(this.fromSessionDeps, o, actor);
  }

  /** The person's own edit, with its transitions and its one lock, in change.ts. */
  async change(id: string, o: ChangeInput, actor: Actor = this.personActor()): Promise<TaskView> {
    return changeTask(this.changeDeps, id, o, actor);
  }

  /**
   * Empezar: one session for the task, linked before its first turn. With `parentSession` it is a
   * daughter of the calling session, within the team's switch and brakes. The key settles a lost
   * answer: the same key on the same task answers the session already made, never a second one.
   */
  async start(id: string, o: StartOptions, actor: Actor = this.personActor()): Promise<TaskStartView> {
    return startTask(this.startDeps(), id, o, actor);
  }

  /** What Empezar needs of the facade, built here so the loop keeps one copy of its rules. */
  private startDeps(): StartDeps {
    return {
      store: this.store,
      runner: this.runner,
      tr: this.tr,
      ...(this.team ? { team: this.team } : {}),
      personActor: () => this.personActor(),
      assert: (id, actor, action) => this.assert(id, actor, action),
      checkedProject: (project, actor) => this.checkedProject(project, actor),
      checkedExistingProject: (project) => this.checkedExistingProject(project),
      projectOf: (actor) => this.projectOf(actor),
      locked: (id, fn) => this.locked(id, fn),
      withSession: (task) => this.withSession(task),
      sessionActor: (id) => this.sessionActor(id),
      assertSliceRoom: (task) => this.assertSliceRoom(task),
      assertOpenRoom: () => this.assertOpenRoom(),
      watched: this.watched,
      log: this.log,
    };
  }

  /**
   * «La hago yo»: the session links itself to a task nobody works on and moves it to En marcha.
   * In its own project, or a task with no project (it takes the session's); another project gets
   * its own session with `start`. A container is started by its slices, never taken. The same
   * session taking it again is not a second move.
   */
  async take(id: string, o: { project: string }, actor: Actor = this.personActor()): Promise<TaskView> {
    return this.locked(id, async () => {
      const task = await this.assert(id, actor, 'take');
      if (task.sessionId) {
        if (task.sessionId === actor.id) return this.withSession(task);
        throw new TaskError('not-startable');
      }
      if (task.isParent) throw new TaskError('has-children');
      if (task.stage !== 'backlog') throw new TaskError('not-startable');
      // A session takes a task of its own in its own project, never in one the caller names; the
      // person chooses. A slice only takes its main task's project: it never gets the session's.
      const project = await projectToTake(this.sliceDeps(), task, o, actor);
      const t = await this.store.update(id, {
        sessionId: actor.id, stage: 'running', done: false, doneAt: null, delivery: null, startError: null,
        ...(task.project ? {} : { project }),
      }, { actor, action: 'taken', note: project, placed: true });
      return this.withSession(t);
    });
  }

  /** Delivered: in review-loop.ts. */
  async deliver(id: string, o: { summary?: string; review?: boolean }, actor: Actor = this.personActor()): Promise<TaskView> {
    return deliverTask(this.reviewDeps, id, o, actor);
  }

  /** Aceptar: in review-loop.ts. */
  async accept(id: string, actor: Actor = this.personActor()): Promise<TaskView> {
    return acceptTask(this.reviewDeps, id, actor);
  }

  /** Completar: in review-loop.ts. */
  async complete(id: string, actor: Actor = this.personActor()): Promise<TaskView> {
    return completeTask(this.reviewDeps, id, actor);
  }

  /** Pedir cambios: same session or a new one, in changes.ts. */
  async requestChanges(id: string, note: string, actor: Actor = this.personActor()): Promise<TaskView> {
    return requestChangesTask(this.changesDeps, id, note, actor);
  }

  /** Continuar: the person sends a failed turn on, in changes.ts. */
  async continueTask(id: string, actor: Actor = this.personActor()): Promise<TaskView> {
    return continueTask(this.changesDeps, id, actor);
  }

  /** Descartar: it stays with its history, out of the way, and its session does not keep working. */
  async discard(id: string, actor: Actor = this.personActor()): Promise<TaskView> {
    return this.locked(id, async () => {
      const task = await this.assert(id, actor, 'discard');
      const next = stageAfter(task.stage, 'discard');
      if (!next) throw new TaskError('not-in-review');
      this.mayClose(task, actor);
      const t = await this.store.update(id, { stage: next, done: false, doneAt: this.now() }, { actor, action: 'discarded', note: task.text, placed: true });
      await this.closeTaskSession(task, actor);
      return this.withSession(t);
    });
  }

  /** Reabrir: back to Backlog, with the history and the delivery kept and no live session behind it. */
  async reopen(id: string, actor: Actor = this.personActor()): Promise<TaskView> {
    return this.locked(id, async () => {
      const task = await this.assert(id, actor, 'reopen');
      const next = stageAfter(task.stage, 'reopen');
      if (!next) throw new TaskError('not-in-review');
      this.mayClose(task, actor);
      const t = await this.store.update(id, { stage: next, done: false, doneAt: null, sessionId: null, startError: null }, { actor, action: 'reopened', placed: true });
      await this.closeTaskSession(task, actor);
      return this.withSession(t);
    });
  }

  /**
   * «Juntar con main» from the task: the worktree is read from the task (its session, or the id in
   * the name of one it had), never from the caller; the merge is the one worktree path, and its
   * result is the task's history event. Only the person.
   */
  async merge(id: string, actor: Actor = this.personActor()): Promise<TaskMergeOutcome> {
    return mergeTask({
      ...this.mergeDeps,
      locked: (id, fn) => this.locked(id, fn),
      assert: (id, actor, action) => this.assert(id, actor, action),
    }, id, actor);
  }

  /** «Coordinar» a main task: one coordinator session, its team on, through the one team switch. */
  async coordinate(id: string, actor: Actor = this.personActor()): Promise<TaskCoordinateView> {
    return coordinateTask({
      store: this.store, runner: this.runner,
      team: this.team, tr: this.tr, defaultMode: this.defaultMode,
      personActor: () => this.personActor(), checkedExistingProject: (project) => this.checkedExistingProject(project),
      locked: (id, fn) => this.locked(id, fn), assert: (id, actor, action) => this.assert(id, actor, action),
    }, id, actor);
  }

  /** Quitar: only a task with no session or delivery, also when it is done; anything else is Descartar. */
  async remove(id: string, actor: Actor = this.personActor()): Promise<void> {
    return removeTask(this.restoreDeps, id, actor);
  }

  /** «Deshacer»: restores a row «Quitar» removed a few minutes ago, with its project as it was. */
  async restore(id: string, actor: Actor = this.personActor()): Promise<TaskRestoreView> {
    return restoreTask(this.restoreDeps, id, actor);
  }

  /**
   * Its session was removed: a task that was running comes back to Backlog with why, or to review
   * with its delivery when it had already delivered.
   */
  async onSessionRemoved(sessionId: string): Promise<boolean> {
    return sessionRemoved(this.lostSessionDeps(), sessionId);
  }

  /**
   * A session event, followed from the task (spec 6), inside the same lock as the person's moves: a
   * late event never revives a task that was accepted or discarded. A start that failed after being
   * linked puts the task back in Backlog with its error, not in «Sin entregar»; if it had already
   * delivered, it goes to review with the delivery, so the work is never lost.
   */
  async onSession(s: TaskSessionInfo): Promise<boolean> {
    if (!this.watched.has(s.id)) return false;
    const actor = this.sessionActor(s.id);
    const found = await this.store.bySession(s.id, this.personActor());
    if (!found) return false;
    return this.locked(found.id, async () => {
      // Read again inside the lock: accept, discard or reopen may have moved it meanwhile.
      const task = await this.store.bySession(s.id, this.personActor());
      if (!task || task.stage !== 'running' && task.stage !== 'waiting') return false;
      const startFailed = !!s.startError || (s.status !== 'open' && s.lastTurnOk === null);
      if (startFailed) return sessionStartFailed(this.lostSessionDeps(), task, actor, s.startError ?? 'session-closed');
      const ended = SESSION_ENDED.has(s.state) || s.status !== 'open';
      const next: TaskStage = s.status === 'open' && s.asks > 0 ? 'waiting' : 'running';
      const marker = `${s.state}:${s.status}:${String(s.lastTurnOk)}:${s.asks > 0}`;
      const previous = await this.store.marker(task.id, this.personActor());
      if (previous === marker && next === task.stage) return false;
      const note = ended ? `${s.state}${s.status !== 'open' ? ` (${s.status})` : ''} · ${s.lastTurnOk === false ? 'failed' : 'ok'}` : s.state;
      await this.store.update(task.id, { stage: next, agentNote: marker, done: false, startError: null }, { actor, ...(previous !== marker ? { action: 'stage' as const, note } : {}) });
      return true;
    });
  }
}
