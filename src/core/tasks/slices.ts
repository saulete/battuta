import type { Actor } from '../access.ts';
import { cleanTaskBlock, TaskError, type TaskStore } from './store.ts';
import type { TaskLimits, TaskRunner } from './runner.ts';
import {
  TASK_BRIEF_MAX, TASK_CHILDREN_MAX, TASK_CRITERIA_MAX, TASK_MODEL_MAX, TASK_SLICES_RUNNING_MAX,
  type TaskSliceAddedView, type TaskView,
} from '../../shared/tasks.ts';

/** What the slices share with the task facade: its store, its sessions and its checks. */
export interface SlicesDeps {
  store: TaskStore;
  runner: TaskRunner;
  personActor: () => Actor;
  limits: TaskLimits;
  checkedProject: (project: string | null | undefined, actor: Actor) => Promise<string | null>;
  checkedExistingProject: (project: string | null | undefined) => string | null;
  projectOf: (actor: Actor) => string | null;
  assert: (id: string, actor: Actor, action: 'change' | 'add-slice') => Promise<TaskView>;
  withSession: (task: TaskView) => TaskView;
  locked: <T>(id: string, fn: () => Promise<T>) => Promise<T>;
}

/**
 * The checks «Añadir subtarea» and «Deshacer» share: the parent is one level and a container with
 * room, and the slice takes the parent's project (or none). It throws the same named errors.
 */
export async function sliceParentFor(d: SlicesDeps, parentId: string, actor: Actor): Promise<{ parent: TaskView; project: string | null }> {
  const parent = await d.assert(parentId, actor, 'add-slice');
  if (parent.parentId) throw new TaskError('too-deep');
  if (parent.sessionId || parent.stage !== 'backlog') throw new TaskError('not-container');
  // A personal main task has no project: its subtasks inherit that, as a list of steps.
  const project = actor.kind === 'session' ? await d.checkedProject(parent.project, actor) : d.checkedExistingProject(parent.project);
  const slices = await d.store.childrenOf(parentId, d.personActor());
  if (slices.length >= TASK_CHILDREN_MAX) throw new TaskError('too-many-children');
  return { parent, project };
}

/**
 * «Añadir rebanada»: a slice is a task of its own that inherits the feature's project and group.
 * A feature is a container without a session: its brief and criteria are context, and its progress
 * is read from its slices. One level, and no more than TASK_CHILDREN_MAX.
 */
export async function addSlice(d: SlicesDeps, parentId: string, text: string, o: {
  group?: TaskView['group']; brief?: string | null; criteria?: string | null; assistant?: string | null; model?: string | null;
  /** The session that proposed it, kept after the link is gone, as a task of its own. */
  originSessionId?: string | null;
  /** The text was written by a session (an accepted proposal), keeping the person's actor. */
  textBySession?: boolean;
}, actor: Actor): Promise<TaskSliceAddedView> {
  return d.locked(parentId, async () => {
    const { parent, project } = await sliceParentFor(d, parentId, actor);
    const slice = await d.store.add(text, {
      ...o,
      parentId,
      project,
      group: o.group ?? parent.group,
      ...(o.brief !== undefined ? { brief: o.brief ? cleanTaskBlock(o.brief).slice(0, TASK_BRIEF_MAX) : null } : {}),
      ...(o.criteria !== undefined ? { criteria: o.criteria ? cleanTaskBlock(o.criteria).slice(0, TASK_CRITERIA_MAX) : null } : {}),
      ...(o.assistant !== undefined ? { assistant: o.assistant ? cleanTaskBlock(o.assistant).slice(0, 40) : null } : {}),
      ...(o.model !== undefined ? { model: o.model ? cleanTaskBlock(o.model).slice(0, TASK_MODEL_MAX) : null } : {}),
      ...(o.originSessionId !== undefined ? { originSessionId: o.originSessionId } : {}),
    }, actor);
    const fresh = await d.store.one(parentId, d.personActor());
    if (!fresh) throw new TaskError('not-found');
    return { parent: d.withSession(fresh), slice: d.withSession(slice) };
  });
}

/**
 * The brakes of a slice: its feature may have TASK_SLICES_RUNNING_MAX sessions at once, and every
 * slice in progress, of any feature, counts on the team's openChildren beside its daughters (not
 * only this feature's: three features would otherwise pass the same cap). A slice started as a
 * daughter is already counted by the team's own brake: `openChildren` is skipped there so it is
 * not counted twice, and its own cap stays. AssistantSlots are kept by the session manager every
 * start goes through, so a wait or a cap there is answered as always.
 */
export async function assertSliceRoom(d: SlicesDeps, task: TaskView): Promise<void> {
  if (!task.parentId) return;
  const slices = await d.store.childrenOf(task.parentId, d.personActor());
  // A subtask without a project cannot have a session: it never takes room while it waits.
  const running = slices.filter((s) => s.id !== task.id && (s.project || s.sessionId)
    && (s.stage === 'running' || s.stage === 'waiting')).length;
  if (running >= TASK_SLICES_RUNNING_MAX) throw new TaskError('too-many-running');
  await assertOpenRoom(d);
}

/**
 * The openChildren brake, one count for every way a task starts: active daughters of the team,
 * plus the running slices whose session is not a daughter. A daughter is never counted twice.
 */
export async function assertOpenRoom(d: SlicesDeps): Promise<void> {
  const sessions = await d.store.runningChildSessions(d.personActor());
  const own = sessions.filter((id) => !id || !d.runner.session(id)?.parentId).length;
  if (d.limits.activeChildren() + own >= d.limits.openChildren()) throw new TaskError('open-children');
}

/** What a task gets when it moves under a main task: its parent, project and Cuándo. */
export interface ParentMove {
  parentId: string;
  project: string | null;
  group: TaskView['group'];
}

/**
 * A task becomes a slice of a main task: one level, a main task in Backlog and without a session,
 * and the main task's project. The project the caller names, if any, has to be the same one.
 */
export async function moveUnderParent(d: SlicesDeps, id: string, task: TaskView, parentId: string, project: string | null | undefined, actor: Actor): Promise<ParentMove> {
  const parent = await d.assert(parentId, actor, 'add-slice');
  // One level only: a task that holds slices cannot become a slice, nor a slice hold one.
  if (parent.id === id || task.isParent || parent.parentId) throw new TaskError('too-deep');
  if (parent.sessionId || parent.stage !== 'backlog') throw new TaskError('not-container');
  // A task already running keeps its folder and session: it cannot become a subtask now.
  if (task.sessionId) throw new TaskError('not-startable');
  const parentProject = actor.kind === 'session' ? await d.checkedProject(parent.project, actor) : d.checkedExistingProject(parent.project);
  if (project !== undefined && (project || null) !== (parentProject ?? null)) throw new TaskError('project-inherited');
  if (task.project && task.project !== parentProject) throw new TaskError('project-inherited');
  const siblings = (await d.store.childrenOf(parent.id, d.personActor())).filter((s) => s.id !== id);
  if (siblings.length >= TASK_CHILDREN_MAX) throw new TaskError('too-many-children');
  return { parentId: parent.id, project: parentProject, group: parent.group };
}

/**
 * The project a task takes: a slice its main task's, a session its own, the person the one chosen.
 * A slice whose main task has no project asks for one; it never takes the session's.
 */
export async function projectToTake(d: SlicesDeps, task: TaskView, o: { project: string }, actor: Actor): Promise<string> {
  const parent = task.parentId ? await d.store.one(task.parentId, d.personActor()) : null;
  if (task.parentId && !parent) throw new TaskError('not-found');
  const chosen = parent ? parent.project : actor.kind === 'session' ? d.projectOf(actor) : o.project ?? '';
  const project = await d.checkedProject(chosen, actor);
  if (!project) throw new TaskError('project-required');
  if (task.project) {
    await d.checkedProject(task.project, actor);
    if (task.project !== project) throw new TaskError('forbidden');
  }
  return project;
}
