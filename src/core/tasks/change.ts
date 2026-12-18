import { z } from 'zod';
import type { Actor } from '../access.ts';
import { cleanTaskBlock, cleanTaskText, TaskError, type TaskStore } from './store.ts';
import { moveUnderParent, type SlicesDeps } from './slices.ts';
import {
  stageAfter, TASK_BRIEF_MAX, TASK_CRITERIA_MAX, TASK_EDIT_FIELDS, TASK_MODEL_MAX, TASK_TEXT_MAX,
  type TaskEditBefore, type TaskEditField, type TaskView,
} from '../../shared/tasks.ts';

const Read = z.string().max(40_000).nullable().optional();
/** `before` as the API and update_task take it: the value read of each field the edit changes. */
export const TaskBeforeSchema = z.object({
  text: Read, brief: Read, criteria: Read, project: Read, group: Read, assistant: Read, model: Read, parentId: Read,
});

/** The fields the person may change from the panel; `done` is a verb, not a stage. */
export interface ChangeInput {
  text?: string; group?: TaskView['group']; done?: boolean; project?: string | null; brief?: string | null;
  criteria?: string | null; assistant?: string | null; model?: string | null; parentId?: string | null;
  /** What the editor read of the fields it changes; optional, so a client that sends none writes as before. */
  before?: TaskEditBefore;
}

/** A field as an edit compares it: kept the way the store keeps it, an empty one as null. */
function editValue(field: TaskEditField, value: string | null | undefined): string | null {
  if (value === null || value === undefined) return null;
  return (field === 'text' ? cleanTaskText(value) : cleanTaskBlock(value)) || null;
}

/** The first field the edit changes whose value is no longer the one it read, or null. */
function staleField(task: TaskView, o: ChangeInput): TaskEditField | null {
  for (const field of TASK_EDIT_FIELDS) {
    const read = o.before?.[field];
    if (o[field] === undefined || read === undefined) continue;
    if (editValue(field, task[field]) !== editValue(field, read)) return field;
  }
  return null;
}

/** What the person's edit takes of the task service: its store, its checks and its one lock. */
export interface ChangeDeps {
  store: TaskStore;
  now: () => number;
  personActor: () => Actor;
  assert: (id: string, actor: Actor, action: 'change') => Promise<TaskView>;
  checkedProject: (project: string | null | undefined, actor: Actor) => Promise<string | null>;
  sliceDeps: () => SlicesDeps;
  mayClose: (task: Pick<TaskView, 'sessionId'>, actor: Actor) => void;
  closeTaskSession: (task: Pick<TaskView, 'sessionId'>, actor: Actor) => Promise<void>;
  withSession: (task: TaskView) => TaskView;
  daughterOf: (task: Pick<TaskView, 'sessionId'>, actor: Actor) => boolean;
  locked: <T>(id: string, fn: () => Promise<T>) => Promise<T>;
}

/**
 * The person's own edit: group, done and the panel's fields. `done` is a verb, not a stage: it goes
 * through the transition and a stage it cannot reach is 409, never a silent write.
 */
export async function changeTask(d: ChangeDeps, id: string, o: ChangeInput, actor: Actor): Promise<TaskView> {
  return d.locked(id, async () => {
    const task = await d.assert(id, actor, 'change');
    // A slice always inherits its main task's project; a main task may receive one, and then its
    // subtasks in Backlog and without a session inherit it too (checked below, in one batch).
    const fixedProject = !!task.parentId;
    if (o.project !== undefined && fixedProject && (o.project || null) !== task.project) throw new TaskError('project-inherited');
    const project = o.project !== undefined && !fixedProject ? await d.checkedProject(o.project, actor) : undefined;
    const fields: Record<string, string | number | boolean | null> = {};
    let placed = false;
    let close: string | null = null;
    let doneChange = false;
    if (o.text !== undefined) {
      const text = cleanTaskText(o.text);
      if (!text) throw new TaskError('empty');
      if (text.length > TASK_TEXT_MAX) throw new TaskError('too-long');
      fields.text = text;
    }
    if (o.group !== undefined) { fields.group = o.group; placed = true; }
    if (o.done !== undefined && o.done !== (task.stage === 'done')) {
      doneChange = true;
      const action = o.done ? 'complete' : 'mark-open';
      const next = stageAfter(task.stage, action);
      if (!next) throw new TaskError('not-startable');
      fields.stage = next;
      fields.done = next === 'done';
      fields.doneAt = next === 'done' ? d.now() : null;
      placed = true;
      // Back to Backlog: the link and the delivery go, the history keeps what happened. A done
      // task closes its session when the person does it, or the coordinator that handed it to a
      // daughter; a session never closes itself here.
      if (next === 'backlog') { fields.sessionId = null; fields.delivery = null; fields.startError = null; close = task.sessionId; }
      if (next === 'done' && (actor.kind === 'person' || d.daughterOf(task, actor))) close = task.sessionId;
    }
    if (project !== undefined) fields.project = project ? project.slice(0, 4_096) : null;
    if (o.brief !== undefined) fields.brief = o.brief ? cleanTaskBlock(o.brief).slice(0, TASK_BRIEF_MAX) : null;
    if (o.criteria !== undefined) fields.criteria = o.criteria ? cleanTaskBlock(o.criteria).slice(0, TASK_CRITERIA_MAX) : null;
    if (o.assistant !== undefined) fields.assistant = o.assistant ? cleanTaskBlock(o.assistant).slice(0, 40) : null;
    if (o.model !== undefined) fields.model = o.model ? cleanTaskBlock(o.model).slice(0, TASK_MODEL_MAX) : null;
    if (o.parentId !== undefined) {
      if (o.parentId === null) {
        fields.parentId = null;
        placed = true;
      } else {
        const moved = await moveUnderParent(d.sliceDeps(), id, task, o.parentId, project, actor);
        fields.parentId = moved.parentId;
        fields.project = moved.project;
        fields.group = moved.group;
        placed = true;
      }
    }
    // A change somebody made since the editor read the field is never overwritten unseen. It is
    // compared after every check of who may do what (the project, the main task), which write nothing.
    const stale = staleField(task, o);
    if (stale) throw new TaskError('stale', stale);
    if (!Object.keys(fields).length) return d.withSession(task);
    if (task.stage === 'discarded' && o.done === undefined) throw new TaskError('not-startable');
    const edited = o.text !== undefined || o.project !== undefined || o.brief !== undefined || o.criteria !== undefined
      || o.assistant !== undefined || o.model !== undefined || o.parentId !== undefined;
    const stageChanged = fields.stage !== undefined && fields.stage !== task.stage;
    const action = stageChanged ? 'stage' : edited ? 'edited' : undefined;
    const note = action === 'stage' ? fields.stage === 'done' ? 'done' : fields.stage === 'backlog' ? 'open' : String(fields.stage) : null;
    if (doneChange) d.mayClose(task, actor);
    // A main task receiving a project gives it to its subtasks in Backlog and without a session.
    // The parent and every subtask change in one batch: all of them or none.
    const cedeProject = o.project !== undefined && task.isParent && (project ?? null) !== (task.project ?? null);
    const slices = cedeProject ? await d.store.childrenOf(id, d.personActor()) : [];
    // A slice without a session never had one: it inherits in any stage. One with a session is
    // the block: its folder is already in use.
    if (slices.some((s) => s.sessionId)) throw new TaskError('project-inherited');
    if (cedeProject) {
      const t = await d.store.updateWithSlices(
        id, fields, action ? { action, note } : null, slices.map((s) => s.id), project ?? null, actor, d.now(), placed,
      );
      await d.closeTaskSession({ sessionId: close }, actor);
      return d.withSession(t);
    }
    const t = await d.store.update(id, fields, {
      actor, ...(action ? { action } : {}),
      ...(action === 'stage' ? { note } : {}),
      placed,
    });
    await d.closeTaskSession({ sessionId: close }, actor);
    return d.withSession(t);
  });
}
