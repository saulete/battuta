import type { Actor } from '../access.ts';
import { may, personActor, type TaskAction } from './access.ts';
import { cleanTaskBlock, cleanTaskText, TaskError, type TaskStore } from './store.ts';
import { taskProposalValue } from './proposals.ts';
import {
  stageAfter, taskProposalFieldAllowed, taskRemovable, TASK_BRIEF_MAX, TASK_CHILDREN_MAX, TASK_CRITERIA_MAX,
  TASK_GROUPS, TASK_PROPOSAL_SNAPSHOT_FIELDS, TASK_TEXT_MAX,
  type TaskProposalChange, type TaskProposalField, type TaskProposalRemoval, type TaskProposalSnapshot,
  type TaskProposalSnapshotField, type TaskView,
} from '../../shared/tasks.ts';

/** The first field a removal proposal saw that the task no longer has, or null. */
function snapshotChange(task: TaskView, snapshot: TaskProposalSnapshot): TaskProposalSnapshotField | null {
  for (const field of TASK_PROPOSAL_SNAPSHOT_FIELDS) if (task[field] !== snapshot[field]) return field;
  return null;
}

/** What a proposal's acceptance needs from the task service: its store, its person and its one lock. */
export interface TaskProposalChangesDeps {
  store: TaskStore;
  person: { id: string; name: string };
  now: () => number;
  /** The same lock as the rest of the task's loop, so a person's change and a proposal never race. */
  locked: <T>(id: string, fn: () => Promise<T>) => Promise<T>;
  closeTaskSession: (task: TaskView, actor: Actor) => Promise<void>;
  withSession: (task: TaskView) => TaskView;
}

/**
 * The session's side of Tareas (spec 6): reading a task a session may propose on, and applying an
 * accepted update or removal. Nothing here writes before «Aceptar», and an update applies only the
 * fields the proposal named; a task that changed meanwhile is `stale`, never overwritten.
 */
export class TaskProposalChanges {
  private readonly d: TaskProposalChangesDeps;

  constructor(d: TaskProposalChangesDeps) { this.d = d; }

  private personActor(): Actor { return personActor(this.d.person); }
  private sessionActor(sessionId: string): Actor { return { kind: 'session', id: sessionId, for: this.d.person.id }; }

  private async assert(id: string, actor: Actor, action: TaskAction): Promise<TaskView> {
    const task = await this.d.store.one(id, this.personActor());
    if (!task) throw new TaskError('not-found');
    if (may({ personId: this.d.person.id, actor, task, action }) !== 'yes') throw new TaskError('forbidden');
    return task;
  }

  /**
   * The task a session may propose on: its own, or one of its project's. Another project's task is
   * `not-found` for the session, so a proposal never names a task the session could not see.
   */
  async forProposal(id: string, sessionId: string, projectPath: string): Promise<TaskView> {
    const task = await this.d.store.one(id, this.personActor());
    if (!task) throw new TaskError('not-found');
    if (!this.proposalVisible(task, sessionId, projectPath)) throw new TaskError('not-found');
    return this.d.withSession(task);
  }

  /**
   * The main task a proposed slice would belong to: it has to be the same kind of container
   * «Añadir subtarea» asks for, checked before the card is shown and again when it is accepted.
   */
  async sliceParentForProposal(parentId: string, sessionId: string, projectPath: string): Promise<TaskView> {
    const parent = await this.d.store.one(parentId, this.personActor());
    if (!parent) throw new TaskError('not-found');
    if (may({
      personId: this.d.person.id, actor: this.sessionActor(sessionId), task: parent, action: 'add-slice', sessionProject: projectPath,
    }) !== 'yes') throw new TaskError('not-found');
    if (parent.parentId) throw new TaskError('too-deep');
    if (parent.sessionId || parent.stage !== 'backlog') throw new TaskError('not-container');
    const slices = await this.d.store.childrenOf(parentId, this.personActor());
    if (slices.length >= TASK_CHILDREN_MAX) throw new TaskError('too-many-children');
    return parent;
  }

  private proposalVisible(task: TaskView, sessionId: string, projectPath: string): boolean {
    return may({
      personId: this.d.person.id, actor: this.sessionActor(sessionId), task, action: 'propose', sessionProject: projectPath,
    }) === 'yes';
  }

  /**
   * «Aceptar» of an update: applies only the fields the proposal named, after checking that each is
   * still what the session saw and can still be edited in its stage. A person's change meanwhile is
   * never overwritten: the answer is `stale`, with the field.
   */
  async applyProposal(id: string, o: {
    changes: readonly TaskProposalChange[]; values: Partial<Record<TaskProposalField, string | null>>;
    sessionId: string; projectPath: string;
  }, actor: Actor = this.personActor()): Promise<TaskView> {
    return this.d.locked(id, async () => {
      const task = await this.assert(id, actor, 'change');
      if (!this.proposalVisible(task, o.sessionId, o.projectPath)) throw new TaskError('stale', 'project');
      const fields: Record<string, string | number | boolean | null> = {};
      const applied: TaskProposalField[] = [];
      for (const change of o.changes) {
        if (taskProposalValue(task, change.field) !== change.before) throw new TaskError('stale', change.field);
        if (!taskProposalFieldAllowed(task.stage, change.field)) throw new TaskError('stale', change.field);
        const given = o.values[change.field];
        const after = this.cleanProposalValue(change.field, given !== undefined ? given : change.after);
        if (change.field === 'project' && (task.isParent || task.parentId) && after !== task.project) throw new TaskError('project-inherited');
        if (after === taskProposalValue(task, change.field)) continue;
        fields[change.field] = after;
        applied.push(change.field);
      }
      if (!applied.length) return this.d.withSession(task);
      const t = await this.d.store.update(id, fields, {
        actor, action: 'edited', note: applied.join(', '), placed: fields.group !== undefined,
        eventActor: this.sessionActor(o.sessionId),
      });
      return this.d.withSession(t);
    });
  }

  private cleanProposalValue(field: TaskProposalField, raw: string | null): string | null {
    if (field === 'text') {
      const text = cleanTaskText(raw ?? '').slice(0, TASK_TEXT_MAX);
      if (!text) throw new TaskError('empty');
      return text;
    }
    if (field === 'group') {
      if (!(TASK_GROUPS as readonly string[]).includes(raw ?? '')) throw new TaskError('invalid-field', 'group');
      return raw!;
    }
    const max = field === 'brief' ? TASK_BRIEF_MAX : field === 'criteria' ? TASK_CRITERIA_MAX : 4_096;
    return cleanTaskBlock(raw ?? '').slice(0, max) || null;
  }

  /**
   * «Aceptar» of a removal: «Descartar» keeps the task and its history; «Quitar» deletes it, only
   * while it still has no session, delivery, review or history. A task that changed any of the
   * fields the proposal saw does not fit any more.
   */
  async acceptRemovalProposal(id: string, o: {
    removal: TaskProposalRemoval; snapshot: TaskProposalSnapshot; sessionId: string; projectPath: string;
  }, actor: Actor = this.personActor()): Promise<{ removed: boolean; task: TaskView | null }> {
    return this.d.locked(id, async () => {
      const task = await this.assert(id, actor, o.removal === 'remove' ? 'remove' : 'discard');
      if (!this.proposalVisible(task, o.sessionId, o.projectPath)) throw new TaskError('stale', 'project');
      const changed = snapshotChange(task, o.snapshot);
      if (changed) throw new TaskError('stale', changed);
      if (o.removal === 'discard') {
        const next = stageAfter(task.stage, 'discard');
        if (!next) throw new TaskError('stale', 'stage');
        const t = await this.d.store.update(id, { stage: next, done: false, doneAt: this.d.now() }, {
          actor, action: 'discarded', note: task.text, placed: true, eventActor: this.sessionActor(o.sessionId),
        });
        await this.d.closeTaskSession(task, actor);
        return { removed: false, task: this.d.withSession(t) };
      }
      // A feature with slices, a session, a delivery or history is Descartar, never Quitar.
      if (task.isParent) throw new TaskError('has-children');
      const events = await this.d.store.events(id, this.personActor());
      const blocking = events.some((e) => !['created', 'stage', 'edited'].includes(e.action));
      if (!taskRemovable(task) || task.hasHistory || blocking) throw new TaskError('stale', 'remove');
      await this.d.store.remove(id, actor);
      return { removed: true, task: null };
    });
  }
}
