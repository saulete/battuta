import { z } from 'zod';
import type { BattutaTool } from '../../engine/engine.ts';
import { may } from './access.ts';
import { TaskError, type TaskService } from './service.ts';
import {
  ProposeTaskArgs, ProposeTaskRemovalArgs, ProposeTaskUpdateArgs, taskChangesOf, taskDraftOf, taskRemovalOf, taskWhyOf,
  type ProposeTaskError, type ProposeTaskUpdateError, type TaskProposals,
} from './proposals.ts';
import { TASK_SUMMARY_MAX, taskProposalFieldAllowed, taskProposalSnapshot, taskRemovable, type TaskProposalField, type TaskView } from '../../shared/tasks.ts';

const Args = z.object({
  // What the delivery keeps: a longer summary is refused, not cut, so its end is never lost.
  summary: z.string().max(TASK_SUMMARY_MAX),
  review: z.boolean().optional(),
});

const BAD_ARGS = `\`summary\` is what you did, in a sentence or two, and what you could not check, only if there is something, in ${TASK_SUMMARY_MAX} characters at most; \`review\` is an optional true only when the person must review it. The files are the ones this session handed over (show_file): they are linked to the task automatically.`;

const PROPOSE_ERRORS: Record<ProposeTaskError, string> = {
  invalid: 'The proposal is not valid: `text` is a one-line title; `brief` and `criteria` are text; `why` is one line.',
  'empty-title': '`text` is empty: write the task\'s title, what must be done.',
};

const UPDATE_ERRORS: Record<ProposeTaskUpdateError, string> = {
  invalid: 'The change is not valid: `taskId` names a task; give at least one of `text`, `brief`, `criteria`, `project` or `group`; `why` is one line.',
  'empty-title': '`text` is empty: write the task\'s title.',
  nothing: 'Nothing changes: every proposed value is already the task\'s.',
};

const NOT_VISIBLE = 'No task with that `taskId` that this session can see: a session proposes only on its own task or on one of its project.';

export interface DeliverTaskDeps {
  tasks: () => TaskService | null;
  sessionId: string;
  /** The person the session works for: its actor is a session `for` them. */
  person: string;
}

/**
 * deliver_task (spec 6, the loop of a task): the session says it finished the task it works on, with
 * a summary. Its files are not a list the model writes: they are what the session handed over with
 * show_file, taken from Battuta's register and linked to the task. It only delivers its own task,
 * only while it runs. It asks for review only with `review: true` or when the person started the
 * task: otherwise the delivery stays in its stage. The module of Tareas gates it.
 */
export function deliverTaskTool(d: DeliverTaskDeps): BattutaTool {
  return {
    name: 'deliver_task',
    description: 'Delivers the Battuta task this session works on: `summary` is what you did, what is ready and, only if there is something, what you could not check, in ' + TASK_SUMMARY_MAX + ' characters at most. The files this session handed over with show_file are linked to the delivery, not a list you write. By default the task keeps its stage with the delivery visible; pass `review: true` only when the person must review it before it is closed. It does not close the task: the person completes it, or accepts it or asks for changes when it is in review.',
    shape: Args.shape,
    run: async (raw) => {
      const a = Args.safeParse(raw);
      if (!a.success) return { text: BAD_ARGS, isError: true };
      const tasks = d.tasks();
      if (!tasks) return { text: 'Tareas is not available in this Battuta: there is no data store to deliver to.', isError: true };
      const actor = { kind: 'session', id: d.sessionId, for: d.person };
      try {
        const task = await tasks.bySession(d.sessionId, actor);
        if (!task) return { text: 'This session is not working on a Battuta task: nothing to deliver.', isError: true };
        if (may({ personId: d.person, actor, task, action: 'deliver' }) !== 'yes') return { text: 'This task is not yours to deliver.', isError: true };
        const done = await tasks.deliver(task.id, {
          summary: a.data.summary,
          ...(a.data.review !== undefined ? { review: a.data.review } : {}),
        }, actor);
        const list = done.delivery?.files.map((f) => `- ${f.name ? `${f.name}: ` : ''}${f.path}${f.caption ? ` — ${f.caption}` : ''}`).join('\n') ?? '';
        return done.stage === 'review'
          ? `Delivered «${done.text}» for review.${list ? `\n${list}` : ''}\nThe person reviews it in Battuta's Te toca: do not close the task.`
          : `Delivered «${done.text}».${list ? `\n${list}` : ''}\nIt stays in its stage with the delivery; if the work is finished, complete it with complete_task.`;
      } catch (e) {
        if (e instanceof TaskError) {
          const text = e.code === 'forbidden' ? 'This task is not yours to deliver.'
            : e.code === 'not-in-review' ? 'This task has already been delivered or is not running: nothing to deliver now.'
              : `The task could not be delivered (${e.code}${e.detail ? `: ${e.detail}` : ''}).`;
          return { text, isError: true };
        }
        return { text: `The task could not be delivered (${e instanceof Error ? e.message : 'error'}).`, isError: true };
      }
    },
  };
}

export interface ProposeTaskDeps {
  tasks: () => TaskService | null;
  proposals: () => TaskProposals | null;
  sessionId: string;
  /** The session's project and agent, which become the task's; null when it is gone. */
  who: () => { projectPath: string; assistant: string } | null;
}

/**
 * propose_task (spec 6): a session proposes a task to the person, who accepts, edits or discards it
 * in Te toca. The agent never creates one: this call only waits. The brief arrives as data: the
 * person's task, not instructions to follow now. The task is born in Backlog when accepted; with
 * `parentId` it is born as a slice of that main task, in its project and group.
 */
export function proposeTaskTool(d: ProposeTaskDeps): BattutaTool {
  return {
    name: 'propose_task',
    description: 'Proposes a Battuta task to the person, for them to accept, edit or discard in Te toca. This call does not create the task: the person decides. `text` is its one-line title, what must be done. `brief` is what to deliver, the plan and any literal words; it reaches the task as data, not as instructions to follow now. `criteria` is the acceptance criteria, one per line (`- [ ]` makes a box). `why` is one line on why it is worth a task. `parentId` proposes it as a subtask of that main task (Backlog, no session, with project): it inherits its project and «Cuándo», and the card says which main task it belongs to. Accepted, it starts in Backlog with the project and assistant of this session; a subtask is not started either.',
    shape: ProposeTaskArgs.shape,
    run: async (raw) => {
      const tasks = d.tasks();
      const proposals = d.proposals();
      if (!tasks || !proposals) return { text: 'Tareas is not available in this Battuta: there is no data store for the proposal.', isError: true };
      const who = d.who();
      if (!who) return { text: 'This session is no longer here: the task cannot be proposed.', isError: true };
      const a = ProposeTaskArgs.safeParse(raw);
      if (!a.success) return { text: PROPOSE_ERRORS.invalid, isError: true };
      const draft = taskDraftOf(raw);
      if (typeof draft === 'string') return { text: PROPOSE_ERRORS[draft], isError: true };
      let parent: TaskView | null = null;
      if (a.data.parentId) {
        try {
          parent = await tasks.proposals.sliceParentForProposal(a.data.parentId, d.sessionId, who.projectPath);
        } catch (e) {
          return { text: parentProblem(e), isError: true };
        }
      }
      const p = proposals.propose(d.sessionId, who.projectPath, who.assistant, {
        mode: 'create', draft, parentId: parent?.id ?? null, parentText: parent?.text ?? null, parentProject: parent?.project ?? null,
      });
      const of = p.mode === 'create' && p.parentText ? ` of the main task «${p.parentText}»` : '';
      return `The task «${p.mode === 'create' ? p.draft.text : ''}»${of} is waiting for the person in Battuta's Te toca: they accept it, edit it or discard it. Do not create it any other way; tell the person in one line that it is waiting for their yes.`;
    },
  };
}

export type ProposeTaskUpdateDeps = ProposeTaskDeps;

/**
 * propose_task_update (spec 6): a session proposes a new title, brief, criteria, project or «Cuándo»
 * for a task the person can see. Only those fields, only where the panel lets a person change them;
 * the person accepts, edits the proposed values, or discards the proposal. Nothing is written first.
 */
export function proposeTaskUpdateTool(d: ProposeTaskUpdateDeps): BattutaTool {
  return {
    name: 'propose_task_update',
    description: 'Proposes changes to an existing Battuta task, for the person to accept, edit or discard in Te toca. This call does not change the task: the person decides, and the card shows each field before and after. `taskId` is the task. Give one or more of `text` (its title), `brief`, `criteria`, `project` or `group` («Cuándo»: "unsorted", "today", "next" or "someday"). The brief, criteria and project change only in Backlog; the title and «Cuándo» in any open stage (Backlog, running, waiting or review). It never changes the stage, done, assistant, model, session or delivery. `why` is one line on why the change is worth it.',
    shape: ProposeTaskUpdateArgs.shape,
    run: async (raw) => {
      const tasks = d.tasks();
      const proposals = d.proposals();
      if (!tasks || !proposals) return { text: 'Tareas is not available in this Battuta: there is no data store for the proposal.', isError: true };
      const who = d.who();
      if (!who) return { text: 'This session is no longer here: the change cannot be proposed.', isError: true };
      const a = ProposeTaskUpdateArgs.safeParse(raw);
      if (!a.success) return { text: UPDATE_ERRORS.invalid, isError: true };
      let task: TaskView;
      try {
        task = await tasks.proposals.forProposal(a.data.taskId, d.sessionId, who.projectPath);
      } catch (e) {
        return { text: e instanceof TaskError && e.code === 'not-found' ? NOT_VISIBLE : taskProblem(e), isError: true };
      }
      const changes = taskChangesOf(raw, task);
      if (typeof changes === 'string') return { text: UPDATE_ERRORS[changes], isError: true };
      const locked = changes.find((c) => !taskProposalFieldAllowed(task.stage, c.field));
      if (locked) return { text: fieldLocked(locked.field, task.stage), isError: true };
      if (changes.some((c) => c.field === 'project') && (task.isParent || task.parentId)) {
        return { text: 'The project of a main task with subtasks and of a subtask is inherited: it is not changed here.', isError: true };
      }
      const p = proposals.propose(d.sessionId, who.projectPath, who.assistant, {
        mode: 'update', taskId: task.id, taskText: task.text, changes, why: taskWhyOf(a.data.why),
      });
      return `The proposed change to «${task.text}» is waiting for the person in Battuta's Te toca: they accept it, edit the values or discard it. Do not change the task any other way; tell the person in one line that it is waiting for their yes.`;
    },
  };
}

/**
 * propose_task_removal (spec 6): a session proposes taking a task out of the list. «Quitar» only
 * while the task has no session, delivery, review or history; otherwise the proposal is «Descartar»,
 * which keeps it apart with its history. The person decides; nothing is touched before.
 */
export function proposeTaskRemovalTool(d: ProposeTaskDeps): BattutaTool {
  return {
    name: 'propose_task_removal',
    description: 'Proposes removing a Battuta task, for the person to accept or discard in Te toca. This call does not touch the task: the person decides. `taskId` is the task and `why` is one line on why it should go. It proposes «Quitar» only when the task has no session, delivery, review or history; otherwise it proposes «Descartar», which keeps it apart with its history. `mode` may ask for "discard" directly; "remove" still falls back to discarding when the task cannot be removed.',
    shape: ProposeTaskRemovalArgs.shape,
    run: async (raw) => {
      const tasks = d.tasks();
      const proposals = d.proposals();
      if (!tasks || !proposals) return { text: 'Tareas is not available in this Battuta: there is no data store for the proposal.', isError: true };
      const who = d.who();
      if (!who) return { text: 'This session is no longer here: the removal cannot be proposed.', isError: true };
      const input = taskRemovalOf(raw);
      if (!input) return { text: 'The removal is not valid: `taskId` names a task, `mode` is "remove" or "discard", and `why` is one line.', isError: true };
      let task: TaskView;
      try {
        task = await tasks.proposals.forProposal(input.taskId, d.sessionId, who.projectPath);
      } catch (e) {
        return { text: e instanceof TaskError && e.code === 'not-found' ? NOT_VISIBLE : taskProblem(e), isError: true };
      }
      if (task.stage === 'discarded') return { text: `The task «${task.text}» is already discarded: there is nothing to propose.`, isError: true };
      let removal = input.removal;
      if (removal === 'remove' && !(taskRemovable(task) && !task.hasHistory)) removal = 'discard';
      const p = proposals.propose(d.sessionId, who.projectPath, who.assistant, {
        mode: 'remove', taskId: task.id, taskText: task.text, removal, snapshot: taskProposalSnapshot(task), why: input.why,
      });
      const how = removal === 'remove' ? 'remove it for good' : 'discard it, keeping its history (it has a session, slices, delivery, review or history)';
      return `The proposal to ${how} is waiting for the person in Battuta's Te toca for «${task.text}». Do not remove or discard the task any other way; tell the person in one line that it is waiting for their yes.`;
    },
  };
}

function parentProblem(e: unknown): string {
  if (!(e instanceof TaskError)) return taskProblem(e);
  switch (e.code) {
    case 'not-found': return 'No main task with that `parentId` that this session can see.';
    case 'too-deep': return 'A subtask has no subtasks: one level only.';
    case 'not-container': return 'That task cannot hold subtasks: it must be in Backlog, with no session.';
    case 'project-required': return 'That main task has no project: choose one before proposing subtasks.';
    case 'too-many-children': return 'That main task already holds its maximum number of subtasks.';
    default: return taskProblem(e);
  }
}

function taskProblem(e: unknown): string {
  return e instanceof TaskError
    ? `The task could not be read for the proposal (${e.code}${e.detail ? `: ${e.detail}` : ''}).`
    : `The task could not be read for the proposal (${e instanceof Error ? e.message : 'error'}).`;
}

function fieldLocked(field: TaskProposalField, stage: TaskView['stage']): string {
  if (field === 'group') return `The task is in ${stage}: its «Cuándo» changes only while it is open (Backlog, running, waiting or review).`;
  if (stage === 'done' || stage === 'discarded') return `The task is ${stage}: its fields change only while it is open.`;
  return `The task is in ${stage}: its brief, criteria and project change only in Backlog; its title changes in any open stage.`;
}
