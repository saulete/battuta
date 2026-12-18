import { z } from 'zod';
import type { BattutaTool } from '../../engine/engine.ts';
import { cleanTaskBlock, TaskError, type TaskService } from './service.ts';
import { TaskBeforeSchema } from './change.ts';
import { TASK_GROUPS, TASK_STAGES, type TaskStage, type TaskView } from '../../shared/tasks.ts';
import { PERMISSION_MODES } from '../sessions-file.ts';

const Text = z.string().max(2_000);
const Block = z.string().max(40_000);
const Path = z.string().min(1).max(4_096);
const Id = z.string().min(1).max(200);

const CreateArgs = z.object({
  text: Text,
  brief: Block.nullable().optional(),
  /** A known project of the person (id or path); without it, the session's own. */
  project: Path.nullable().optional(),
  /** A main task: the new one is born as its subtask and inherits its project. */
  parentId: Id.nullable().optional(),
});
const ListArgs = z.object({ project: Path.nullable().optional(), stage: z.enum(TASK_STAGES).optional() });
const TaskArgs = z.object({ taskId: Id });
const UpdateArgs = z.object({
  taskId: Id,
  text: Text.optional(),
  brief: Block.nullable().optional(),
  criteria: Block.nullable().optional(),
  project: Path.nullable().optional(),
  parentId: Id.nullable().optional(),
  group: z.enum(TASK_GROUPS).optional(),
  assistant: z.string().max(40).nullable().optional(),
  model: z.string().max(300).nullable().optional(),
  before: TaskBeforeSchema.optional(),
}).refine((b) => Object.entries(b).some(([k, v]) => k !== 'taskId' && k !== 'before' && v !== undefined), { message: 'nothing to change' });
const StartArgs = z.object({
  taskId: Id,
  assistant: z.enum(['claude-code', 'opencode']).nullable().optional(),
  model: z.string().max(300).nullable().optional(),
  key: z.string().min(1).max(100).optional(),
  /** A daughter of this session: it answers to it, within its team's brakes. */
  parentSession: z.boolean().optional(),
  /** The daughter's permissions; without it, this session's own. */
  permissionMode: z.enum(PERMISSION_MODES).optional(),
});

/** Lines one list answer carries: a model reads it, and a thousand rows are a bill, not a list. */
const LIST_MAX = 200;
const BAD_CREATE = '`text` is the task\'s one-line title; `brief` is its context; `project` is a known project of this person; `parentId` is a main task.';
const BAD_LIST = '`project` is a known project of this person; `stage` is one of backlog, running, waiting, review, done or discarded.';
const BAD_TASK = '`taskId` is the task\'s id.';
const BAD_UPDATE = 'Give at least one of `text`, `brief`, `criteria`, `project`, `parentId`, `group`, `assistant` or `model`; `before` holds the value you read of each field you change.';
const BAD_START = '`taskId` is the task; `assistant` and `model` are optional, `key` settles a lost answer, and `parentSession` asks for a daughter of this session.';

export interface FreeTaskDeps {
  tasks: () => TaskService | null;
  sessionId: string;
  /** The person the session works for: its actor is a session `for` them. */
  person: string;
  /** The session's project and agent; null when the session is gone. */
  who: () => { projectPath: string; assistant: string } | null;
  /** A project id or path of this person, as its path; null when it is not one of theirs. */
  resolveProject?: (ref: string) => Promise<string | null>;
  /** A folder of the system (the home, its Library…): never a project a session writes a task into. */
  isSystemFolder?: (path: string) => boolean;
}

const actorOf = (d: FreeTaskDeps) => ({ kind: 'session' as const, id: d.sessionId, for: d.person });

function taskProblem(e: unknown): string {
  if (!(e instanceof TaskError)) return `The task could not be used (${e instanceof Error ? e.message : 'error'}).`;
  switch (e.code) {
    case 'not-found': return 'No task with that `taskId` that this session can see.';
    case 'forbidden':
      return e.detail === 'project-not-allowed' || e.detail === 'project-system'
        ? 'That folder is not one of this person\'s projects, or it is a system folder.'
        : 'This session cannot do that with that task: it is another project\'s, or another session works on it.';
    case 'not-startable': return 'The task is not in a stage where that is possible.';
    case 'has-children': return 'A task with subtasks is a container: start its subtasks, not it.';
    case 'project-required': return 'That task has no project: set one before starting it.';
    case 'project-inherited': return 'A subtask inherits its parent\'s project: it is not chosen here.';
    case 'empty': return '`text` is empty: write the task\'s title.';
    case 'too-long': return '`text` is too long: write one line.';
    case 'stale': return `\`${e.detail ?? 'a field'}\` changed since you read the task (another session or the person edited it): nothing was written. Read the task again with get_task and apply your change on what it has now.`;
    case 'team-off': return 'Your team is stopped: the person can do this from Tasks.';
    case 'start-failed':
      switch (e.detail) {
        case 'children': return 'The team\'s brakes do not allow another daughter for this session: the person can raise them in Settings.';
        case 'open-children': return 'The team\'s brakes do not allow another open daughter now: the person can raise them in Settings.';
        case 'depth': return 'This session is already at the deepest level the brakes allow: a daughter cannot be created.';
        case 'closed': return 'This session is closed: it cannot create a daughter.';
        case 'outside': return 'This session is open outside Battuta: it cannot create a daughter.';
        case 'bypass-limit': return 'This session is not in «Bypass permissions»: its daughter cannot be. Start it without `permissionMode`, or with a lower one.';
        case 'bypass-off': return '«Bypass permissions» is not allowed in Settings: start the daughter with another `permissionMode`.';
        default: return `The task could not start (${e.detail ?? e.code}).`;
      }
    default: return `The task could not be used (${e.code}${e.detail ? `: ${e.detail}` : ''}).`;
  }
}

/** The project a session names, checked against the person's; without one, the session's own. */
async function chooseProject(
  d: FreeTaskDeps, ref: string | null | undefined, fallback: string | null, validateFallback = false,
): Promise<{ path: string | null; error: string | null }> {
  const asked = ref ? cleanTaskBlock(ref) : '';
  if (!asked) {
    if (!fallback) return { path: null, error: null };
    if (!validateFallback) return { path: fallback, error: null };
    if (!d.resolveProject) return { path: null, error: 'That folder is not one of this person\'s projects.' };
    const path = await d.resolveProject(fallback);
    if (!path) return { path: null, error: 'That folder is not one of this person\'s projects.' };
    if (d.isSystemFolder?.(path)) return { path: null, error: 'That is a system folder: a session never uses it as a project.' };
    return { path, error: null };
  }
  if (!validateFallback && fallback && asked === fallback) return { path: fallback, error: null };
  if (!d.resolveProject) return { path: null, error: 'That folder is not one of this person\'s projects.' };
  const path = await d.resolveProject(asked);
  if (!path) return { path: null, error: 'That folder is not one of this person\'s projects.' };
  if (d.isSystemFolder?.(path)) return { path: null, error: 'That is a system folder: a session never uses it as a project.' };
  return { path, error: null };
}

const stageLabel = (s: TaskStage): string => s;

function lineOf(t: TaskView): string {
  const bits = [`- ${t.id} · «${t.text}» · ${stageLabel(t.stage)}`];
  if (t.project) bits.push(t.project);
  if (t.sessionId) bits.push(`session ${t.sessionId}`);
  if (t.parentId) bits.push(`subtask of ${t.parentId}`);
  if (t.isParent) bits.push(`subtasks ${t.slicesDone ?? 0}/${t.sliceCount ?? 0}`);
  return bits.join(' · ');
}

/**
 * create_task (spec 6): the row is created directly, with no proposal and no card. The person can
 * edit, discard or reopen it; the session that created it can keep working on it. Without
 * `project`, it is born in the session's own project. A `parentId` makes it a subtask, which
 * inherits its main task's project.
 */
export function createTaskTool(d: FreeTaskDeps): BattutaTool {
  return {
    name: 'create_task',
    description: 'Creates a Battuta task directly, with no proposal and no card. `text` is its one-line title; `brief` is the context; `project` is a known project of this person (id or path). Without it, the task is born in this session\'s project if that is a known project of the person and not a system folder; otherwise name one. `parentId` creates it as a subtask of that main task, inheriting its project. The person can edit, discard or reopen it; the session that created it can keep working on it.',
    shape: CreateArgs.shape,
    run: async (raw) => {
      const a = CreateArgs.safeParse(raw);
      if (!a.success) return { text: BAD_CREATE, isError: true };
      const tasks = d.tasks();
      const who = d.who();
      if (!tasks) return { text: 'Tareas is not available in this Battuta: there is no data store to create it in.', isError: true };
      if (!who) return { text: 'This session is no longer here: the task cannot be created.', isError: true };
      const actor = actorOf(d);
      try {
        if (a.data.parentId) {
          const parent = await tasks.detail(a.data.parentId, actor);
          const chosen = await chooseProject(d, a.data.project, null);
          if (chosen.error) return { text: chosen.error, isError: true };
          if (chosen.path && chosen.path !== (parent.task.project ?? null)) {
            return { text: 'A subtask inherits its main task\'s project: it is not chosen here.', isError: true };
          }
          const added = await tasks.addSlice(parent.task.id, a.data.text, {
            ...(a.data.brief !== undefined ? { brief: a.data.brief ? cleanTaskBlock(a.data.brief) : null } : {}),
            originSessionId: d.sessionId,
          }, actor);
          return `Created «${added.slice.text}» (${added.slice.id}) as a subtask of «${added.parent.text}» in ${added.slice.project ?? 'no project'}.`;
        }
        const chosen = await chooseProject(d, a.data.project, who.projectPath || null);
        if (chosen.error) return { text: chosen.error, isError: true };
        // Like list and take: a session with no project of its own names one to create the task.
        if (!chosen.path && !a.data.project) return { text: 'This session has no project: name one of this person\'s projects to create the task.', isError: true };
        const t = await tasks.add(a.data.text, {
          project: chosen.path,
          ...(a.data.brief !== undefined ? { brief: a.data.brief ? cleanTaskBlock(a.data.brief) : null } : {}),
          originSessionId: d.sessionId,
        }, actor);
        return `Created «${t.text}» (${t.id}) in ${t.project ?? 'no project'}, in ${t.stage}.`;
      } catch (e) {
        return { text: taskProblem(e), isError: true };
      }
    },
  };
}

/**
 * list_tasks (spec 6): the person's tasks this session may see. Without `project`, the session's
 * own; with another one of the person's, those. `stage` narrows to one stage.
 */
export function listTasksTool(d: FreeTaskDeps): BattutaTool {
  return {
    name: 'list_tasks',
    description: 'Lists the Battuta tasks this session may see, one per line, with its id, title, stage, project, session and subtask progress. Without `project`, the session\'s own project if it is a known project of the person and not a system folder; another known project of the same person may be named. `stage` narrows to backlog, running, waiting, review, done or discarded.',
    shape: ListArgs.shape,
    readOnly: true,
    run: async (raw) => {
      const a = ListArgs.safeParse(raw);
      if (!a.success) return { text: BAD_LIST, isError: true };
      const tasks = d.tasks();
      const who = d.who();
      if (!tasks) return { text: 'Tareas is not available in this Battuta: there is no data store to list.', isError: true };
      if (!who) return { text: 'This session is no longer here: the tasks cannot be listed.', isError: true };
      const chosen = await chooseProject(d, a.data.project, who.projectPath || null, true);
      if (chosen.error) return { text: chosen.error, isError: true };
      // A session with no project cannot see the whole store: it names one, or reads by id.
      if (!chosen.path && !a.data.project) return { text: 'This session has no project: name one of the person\'s projects to list its tasks.', isError: true };
      try {
        const v = await tasks.list(actorOf(d));
        const all = [...v.open, ...v.done, ...v.discarded]
          .filter((t) => !chosen.path || t.project === chosen.path)
          .filter((t) => !a.data.stage || t.stage === a.data.stage);
        if (!all.length) return `No tasks${a.data.stage ? ` in ${a.data.stage}` : ''}${chosen.path ? ` in ${chosen.path}` : ''}.`;
        // One answer is read by a model: a thousand rows are not a list, they are a bill.
        const shown = all.slice(0, LIST_MAX);
        const more = all.length - shown.length;
        return shown.map(lineOf).join('\n') + (more > 0 ? `\n… and ${more} more` : '');
      } catch (e) {
        return { text: taskProblem(e), isError: true };
      }
    },
  };
}

/**
 * get_task (spec 6): one task with its brief, delivery, session, parent, subtasks and history.
 * Reading does not move it; it is how a session follows a task it does not run.
 */
export function getTaskTool(d: FreeTaskDeps): BattutaTool {
  return {
    name: 'get_task',
    description: 'Reads one Battuta task of this person: its title, stage, project, session, parent, «Cuándo» (group), assistant, model, brief, criteria, delivery, subtasks and recent history. It changes nothing. Use it to follow a task another session runs.',
    shape: TaskArgs.shape,
    readOnly: true,
    run: async (raw) => {
      const a = TaskArgs.safeParse(raw);
      if (!a.success) return { text: BAD_TASK, isError: true };
      const tasks = d.tasks();
      const who = d.who();
      if (!tasks) return { text: 'Tareas is not available in this Battuta: there is no data store to read.', isError: true };
      if (!who) return { text: 'This session is no longer here: the task cannot be read.', isError: true };
      try {
        const v = await tasks.detail(a.data.taskId, actorOf(d), { reconcile: false });
        const t = v.task;
        // Reading is the person's own store: any task of theirs, whatever folder it names. The
        // project rule is for what a session writes, not for what it is allowed to see.
        const files = t.delivery?.files.map((f) => `  - ${f.path}${f.caption ? ` — ${f.caption}` : ''}`).join('\n') ?? '';
        const events = v.events.slice(0, 20).map((e) => `- ${new Date(e.at).toISOString()} ${e.action} ${e.actor.kind}:${e.actor.id}${e.note ? ` — ${e.note}` : ''}`).join('\n');
        return [
          `Task ${t.id} «${t.text}»`,
          `stage: ${t.stage}`,
          `project: ${t.project ?? 'none'}`,
          `session: ${t.sessionId ?? 'none'}${t.session ? ` (${t.session.status}${t.session.startError ? `, ${t.session.startError}` : ''})` : ''}`,
          `parent: ${v.parent ? `«${v.parent.text}» (${v.parent.id})` : 'none'}`,
          `subtasks: ${t.isParent ? `${t.slicesDone ?? 0}/${t.sliceCount ?? 0}` : '0'}`,
          `group: ${t.group}`,
          `assistant: ${t.assistant ?? 'none'}`,
          `model: ${t.model ?? 'none'}`,
          `brief:\n${t.brief ?? 'none'}`,
          `criteria:\n${t.criteria ?? 'none'}`,
          `delivery: ${t.delivery ? `${t.delivery.summary}${files ? `\n${files}` : ''}` : 'none'}`,
          `history:\n${events || 'none'}`,
        ].join('\n');
      } catch (e) {
        return { text: taskProblem(e), isError: true };
      }
    },
  };
}

/**
 * update_task (spec 6): the session edits the row directly, including moving it under a main task
 * or out of one. It never moves the stage: the stage moves with the actions.
 */
export function updateTaskTool(d: FreeTaskDeps): BattutaTool {
  return {
    name: 'update_task',
    description: 'Edits a Battuta task directly: `text`, `brief`, `criteria`, `project`, `parentId` (a main task to become its subtask, or null to detach), `group` («Cuándo»), `assistant` or `model`. Send `before` with the value you read with get_task of each field you change (null where it said none), for example `{ "brief": "new", "before": { "brief": "old" } }`: if somebody changed that field meanwhile, nothing is written and the answer names it, so your edit never overwrites a change you did not see. It never moves the stage: use start_task, complete_task, reopen_task or discard_task. A subtask inherits its main task\'s project; one level and 20 subtasks are checked, and a task with a session is not moved under a main task.',
    shape: UpdateArgs.shape,
    run: async (raw) => {
      const a = UpdateArgs.safeParse(raw);
      if (!a.success) return { text: BAD_UPDATE, isError: true };
      const tasks = d.tasks();
      const who = d.who();
      if (!tasks) return { text: 'Tareas is not available in this Battuta: there is no data store to edit.', isError: true };
      if (!who) return { text: 'This session is no longer here: the task cannot be edited.', isError: true };
      const actor = actorOf(d);
      try {
        const values: Parameters<TaskService['change']>[1] = {};
        if (a.data.text !== undefined) values.text = a.data.text;
        if (a.data.brief !== undefined) values.brief = a.data.brief;
        if (a.data.criteria !== undefined) values.criteria = a.data.criteria;
        if (a.data.group !== undefined) values.group = a.data.group;
        if (a.data.assistant !== undefined) values.assistant = a.data.assistant;
        if (a.data.model !== undefined) values.model = a.data.model;
        if (a.data.parentId !== undefined) values.parentId = a.data.parentId;
        if (a.data.before) values.before = a.data.before;
        if (a.data.project !== undefined) {
          const chosen = await chooseProject(d, a.data.project, null, true);
          if (chosen.error) return { text: chosen.error, isError: true };
          values.project = chosen.path;
        }
        const t = await tasks.change(a.data.taskId, values, actor);
        return `Updated «${t.text}» (${t.id}), in ${t.stage}.`;
      } catch (e) {
        return { text: taskProblem(e), isError: true };
      }
    },
  };
}

/**
 * start_task (spec 6): one session for the task, in the task's project. With `parentSession`, the
 * session is a daughter of the calling session: it answers to it, with the team's brakes and a
 * worktree of its own when the project has git. With the team off, it starts on its own and the
 * answer says so. The person's page uses the same service.
 */
export function startTaskTool(d: FreeTaskDeps): BattutaTool {
  return {
    name: 'start_task',
    description: 'Starts one session for a Battuta task, in the task\'s project (or the session\'s own if the task has none), and links it. `assistant` and `model` are optional; `key` settles a lost answer, so the same key answers the same start. `parentSession: true` starts it as a daughter of this session: it answers to this session, the team\'s brakes apply, and in a git project with the Worktrees and Control de versiones modules on it works in its own Battuta worktree (otherwise in the project\'s folder); it starts with this session\'s permissions, or with `permissionMode` (default, acceptEdits, plan, bypassPermissions or auto) when given; as with create_session, a session that is not in bypassPermissions cannot start a daughter in it. Without `parentSession` the session starts in default permissions and `permissionMode` is ignored. With the team off it starts on its own and the answer says so; a brake that refuses leaves it in Backlog with the team\'s error. A main task with subtasks does not start: its subtasks do.',
    shape: StartArgs.shape,
    run: async (raw) => {
      const a = StartArgs.safeParse(raw);
      if (!a.success) return { text: BAD_START, isError: true };
      const tasks = d.tasks();
      const who = d.who();
      if (!tasks) return { text: 'Tareas is not available in this Battuta: there is no data store to start.', isError: true };
      if (!who) return { text: 'This session is no longer here: the task cannot be started.', isError: true };
      const actor = actorOf(d);
      try {
        const v = await tasks.detail(a.data.taskId, actor, { reconcile: false });
        if (v.task.sessionId && (v.task.stage === 'running' || v.task.stage === 'waiting' || v.task.stage === 'review')) {
          return `«${v.task.text}» is already linked to session ${v.task.sessionId}, in ${v.task.stage}.`;
        }
        const projectRef = v.task.project ?? who.projectPath;
        if (!projectRef) return { text: 'That task has no project: set one before starting it.', isError: true };
        const chosen = await chooseProject(d, projectRef, null, true);
        if (chosen.error) return { text: chosen.error, isError: true };
        const t = await tasks.start(a.data.taskId, {
          project: chosen.path!,
          ...(a.data.assistant !== undefined ? { assistant: a.data.assistant } : {}),
          ...(a.data.model !== undefined ? { model: a.data.model } : {}),
          ...(a.data.key ? { key: a.data.key } : {}),
          ...(a.data.parentSession !== undefined ? { parentSession: a.data.parentSession } : {}),
          ...(a.data.permissionMode ? { permissionMode: a.data.permissionMode } : {}),
        }, actor);
        if (!t.sessionId) return `«${t.text}» is in ${t.stage}: no session was opened${t.startError ? ` (${t.startError})` : ''}.`;
        if (t.createdSession === false) return `«${t.text}» is already linked to session ${t.sessionId}, in ${t.stage}.`;
        const daughter = t.daughter ? ' as a daughter of this session' : '';
        const notice = t.startNotice === 'team-off'
          ? ' The team of this session is off: it started on its own, not as a daughter.' : '';
        return `Started «${t.text}» (${t.id}) in a new session (${t.sessionId})${daughter} in ${t.project ?? 'no project'}.${notice}`;
      } catch (e) {
        return { text: taskProblem(e), isError: true };
      }
    },
  };
}

/** complete_task (spec 6): done is done, with no review in between. */
export function completeTaskTool(d: FreeTaskDeps): BattutaTool {
  return {
    name: 'complete_task',
    description: 'Completes a Battuta task: it is done, with no review in between; a delivery, if there is one, stays as what it returned. The person\'s completion closes the task\'s session; a session completing its own task is not closed. The person can do the same from the table.',
    shape: TaskArgs.shape,
    run: async (raw) => {
      const a = TaskArgs.safeParse(raw);
      if (!a.success) return { text: BAD_TASK, isError: true };
      const tasks = d.tasks();
      if (!tasks) return { text: 'Tareas is not available in this Battuta: there is no data store to complete.', isError: true };
      try {
        const t = await tasks.complete(a.data.taskId, actorOf(d));
        return `Completed «${t.text}» (${t.id}).`;
      } catch (e) {
        return { text: taskProblem(e), isError: true };
      }
    },
  };
}

/** reopen_task (spec 6): back to Backlog, keeping the history and the delivery. */
export function reopenTaskTool(d: FreeTaskDeps): BattutaTool {
  return {
    name: 'reopen_task',
    description: 'Reopens a Battuta task: back to Backlog, keeping its history and its delivery, and with no live session behind it. The person can reopen a discarded task from the table.',
    shape: TaskArgs.shape,
    run: async (raw) => {
      const a = TaskArgs.safeParse(raw);
      if (!a.success) return { text: BAD_TASK, isError: true };
      const tasks = d.tasks();
      if (!tasks) return { text: 'Tareas is not available in this Battuta: there is no data store to reopen.', isError: true };
      try {
        const t = await tasks.reopen(a.data.taskId, actorOf(d));
        return `Reopened «${t.text}» (${t.id}) in ${t.stage}.`;
      } catch (e) {
        return { text: taskProblem(e), isError: true };
      }
    },
  };
}

/** discard_task (spec 6): out of the way with its history, never gone for good. */
export function discardTaskTool(d: FreeTaskDeps): BattutaTool {
  return {
    name: 'discard_task',
    description: 'Discards a Battuta task: it is kept apart with its history and can be reopened; nothing is deleted for good. The person can do the same from the table.',
    shape: TaskArgs.shape,
    run: async (raw) => {
      const a = TaskArgs.safeParse(raw);
      if (!a.success) return { text: BAD_TASK, isError: true };
      const tasks = d.tasks();
      if (!tasks) return { text: 'Tareas is not available in this Battuta: there is no data store to discard.', isError: true };
      try {
        const t = await tasks.discard(a.data.taskId, actorOf(d));
        return `Discarded «${t.text}» (${t.id}).`;
      } catch (e) {
        return { text: taskProblem(e), isError: true };
      }
    },
  };
}

/**
 * take_task (spec 6): the current session links itself to a task nobody works on and moves it to
 * En marcha. It is the session's own project; another project gets a session there with start_task.
 */
export function takeTaskTool(d: FreeTaskDeps): BattutaTool {
  return {
    name: 'take_task',
    description: 'Takes a Battuta task for this session: links it and moves it to En marcha (running). Only a task nobody works on yet, and not a main task with subtasks. It must be in this session\'s project if that is a known project of the person and not a system folder; a task with no project takes this session\'s when that condition holds, and otherwise cannot be taken. For a task in another project, use start_task, which opens a session there.',
    shape: TaskArgs.shape,
    run: async (raw) => {
      const a = TaskArgs.safeParse(raw);
      if (!a.success) return { text: BAD_TASK, isError: true };
      const tasks = d.tasks();
      const who = d.who();
      if (!tasks) return { text: 'Tareas is not available in this Battuta: there is no data store to take from.', isError: true };
      if (!who?.projectPath) return { text: 'This session has no project: set one before taking a task.', isError: true };
      try {
        const t = await tasks.take(a.data.taskId, { project: who.projectPath }, actorOf(d));
        return `You are now working on «${t.text}» (${t.id}), in ${t.stage}. Deliver what you did with deliver_task when it is ready.`;
      } catch (e) {
        return { text: taskProblem(e), isError: true };
      }
    },
  };
}
