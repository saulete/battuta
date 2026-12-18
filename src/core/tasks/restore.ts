import type { Actor } from '../access.ts';
import { taskRemovable, type TaskRestoreView, type TaskView } from '../../shared/tasks.ts';
import { TaskError, type TaskStore } from './store.ts';
import { sliceParentFor, type SlicesDeps } from './slices.ts';

/** How long a removed task can be brought back with «Deshacer». */
const RESTORE_MS = 5 * 60_000;

/** What «Quitar» keeps in memory for a short time, so «Deshacer» restores the row it removed. */
export interface RemovedTask {
  at: number;
  text: string;
  group: TaskView['group'];
  done: boolean;
  project: string | null;
  /** The main task it was a slice of; null for a task of its own. */
  parentId: string | null;
  brief: string | null;
  criteria: string | null;
  assistant: string | null;
  model: string | null;
  /** The session it came from, kept so «Deshacer» brings back the same origin. */
  originSessionId: string | null;
  /** Whether its `created` event says a session wrote the text, also kept across «Deshacer». */
  textBySession: boolean;
}

/** The last rows «Quitar» removed, for a few minutes. No column and no file. */
export class RemovedTasks {
  private readonly rows = new Map<string, RemovedTask>();
  private readonly now: () => number;

  constructor(now: () => number) { this.now = now; }

  remember(task: TaskView): void {
    // A small memory: the newest ones, each for a few minutes.
    if (this.rows.size >= 50) {
      const oldest = [...this.rows.entries()].sort((a, b) => a[1].at - b[1].at)[0];
      if (oldest) this.rows.delete(oldest[0]);
    }
    this.rows.set(task.id, {
      at: this.now(), text: task.text, group: task.group, done: task.done, project: task.project,
      parentId: task.parentId, brief: task.brief, criteria: task.criteria, assistant: task.assistant, model: task.model,
      originSessionId: task.originSessionId, textBySession: task.createdBySession === true,
    });
  }

  /** The row if it can still be restored; an expired one is forgotten. */
  get(id: string): RemovedTask | null {
    const saved = this.rows.get(id);
    if (!saved || this.now() - saved.at > RESTORE_MS) {
      this.rows.delete(id);
      return null;
    }
    return saved;
  }

  /** Takes the row out of the map in one step, so two restores cannot both use it. */
  take(id: string): RemovedTask | null {
    const saved = this.get(id);
    if (saved) this.rows.delete(id);
    return saved;
  }

  /** Puts a taken row back when its creation fails, so a retry can still undo. */
  putBack(id: string, task: RemovedTask): void { this.rows.set(id, task); }
}

/** What «Quitar» and «Deshacer» take of the task service: its store, its lock and the saved rows. */
export interface TaskRestoreDeps {
  store: TaskStore;
  removed: RemovedTasks;
  personActor: () => Actor;
  locked: <T>(id: string, fn: () => Promise<T>) => Promise<T>;
  assert: (id: string, actor: Actor, action: 'remove') => Promise<TaskView>;
  withSession: (task: TaskView) => TaskView;
  /** The same parent checks «Añadir subtarea» uses, for a removed slice that comes back. */
  sliceDeps: () => SlicesDeps;
}

/** Quitar: only a task with no session or delivery, also when it is done; anything else is Descartar. */
export async function removeTask(d: TaskRestoreDeps, id: string, actor: Actor): Promise<void> {
  await d.locked(id, async () => {
    const task = await d.assert(id, actor, 'remove');
    // A feature with slices is Descartar: its slices are work of their own, never taken with it.
    if (task.isParent) throw new TaskError('has-children');
    const events = await d.store.events(id, d.personActor());
    const blocking = events.some((e) => !['created', 'stage', 'edited'].includes(e.action));
    if (!taskRemovable(task) || task.hasHistory || blocking) throw new TaskError('has-history');
    await d.store.remove(id, actor);
    // «Deshacer» brings it back with what it had, including a project no longer registered.
    d.removed.remember(task);
  });
}

/**
 * «Deshacer»: restores a row «Quitar» removed a few minutes ago, with its project as it was. A slice
 * comes back under its parent, with the same checks «Añadir subtarea» uses; if the parent is gone,
 * closed or does not admit another slice, it comes back as a main task and the answer says so.
 */
export async function restoreTask(d: TaskRestoreDeps, id: string, actor: Actor): Promise<TaskRestoreView> {
  if (actor.kind !== 'person' || actor.id !== d.personActor().id) throw new TaskError('forbidden');
  const saved = d.removed.take(id);
  if (!saved) throw new TaskError('restore-expired');
  const fields = {
    id,
    group: saved.group, stage: saved.done ? 'done' as const : 'backlog' as const,
    brief: saved.brief, criteria: saved.criteria, assistant: saved.assistant, model: saved.model,
    originSessionId: saved.originSessionId, textBySession: saved.textBySession,
  };
  let t: TaskView | null = null;
  let detached = false;
  if (saved.parentId) {
    try {
      // The parent's lock, as «Añadir subtarea»: the tope and the one level are checked and used
      // in one step, so two restores cannot both take the last place.
      t = await d.locked(saved.parentId, async () => {
        const parent = await sliceParentFor(d.sliceDeps(), saved.parentId!, actor);
        return d.store.add(saved.text, { ...fields, parentId: parent.parent.id, project: parent.project }, actor);
      });
    } catch (e) {
      if (!(e instanceof TaskError)) { d.removed.putBack(id, saved); throw e; }
      detached = true;
    }
  }
  if (!t) {
    try {
      t = await d.store.add(saved.text, { ...fields, project: saved.project }, actor);
    } catch (e) {
      d.removed.putBack(id, saved);
      throw e;
    }
  }
  await d.store.note(id, 'restored', actor);
  return { ...d.withSession(t), ...(detached ? { detached: true as const } : {}) };
}
