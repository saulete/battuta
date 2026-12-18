import type { TaskEditBefore, TaskEditField, TaskGroup, TaskView } from '../../../../src/shared/tasks.ts';
import type { TaskFields } from './TaskForm.tsx';
import type { Key } from '../../../../src/shared/i18n/t.ts';

/** What the panel sends to `POST /api/tasks/:id`: only what the person changed, with what they read. */
export interface TaskEdit {
  text?: string; group?: TaskGroup; project?: string | null; assistant?: string | null; model?: string | null;
  brief?: string | null; criteria?: string | null; before?: TaskEditBefore;
}

/** The form's fields of a task, as the person reads them. */
export const fieldsOf = (task: TaskView): TaskFields => ({
  text: task.text,
  project: task.project ?? '',
  assistant: task.assistant ?? '',
  model: task.model ?? '',
  brief: task.brief ?? '',
  criteria: task.criteria ?? '',
  group: task.group,
});

/**
 * The edit of the form against what the person read when they opened it: a field they did not
 * touch is not sent, so a change another tab or a session made to it meanwhile stays; each field
 * they did change carries its read value as `before`, and the server refuses it if it moved.
 */
export function editOf(read: TaskFields, draft: TaskFields, can: { project: boolean; fields: boolean; agent: boolean }): TaskEdit {
  const edit: Record<string, string | null> = {};
  const before: TaskEditBefore = {};
  const put = (field: TaskEditField, now: string | null, was: string | null) => {
    if (now === was) return;
    edit[field] = now;
    before[field] = was;
  };
  put('text', draft.text.trim(), read.text);
  put('group', draft.group, read.group);
  if (can.project) put('project', draft.project || null, read.project || null);
  if (can.fields) {
    put('brief', draft.brief || null, read.brief || null);
    put('criteria', draft.criteria || null, read.criteria || null);
  }
  if (can.fields && can.agent) {
    put('assistant', draft.assistant || null, read.assistant || null);
    put('model', draft.model || null, read.model || null);
  }
  return Object.keys(edit).length ? { ...(edit as TaskEdit), before } : {};
}

/**
 * The form after a `stale` answer: the fields the person did not touch take the task's new values;
 * the ones they wrote keep their words, to save again on top of the new value or to copy.
 */
export function rebase<T extends object>(read: T, fresh: T, draft: T): T {
  const out = { ...draft };
  for (const k of Object.keys(draft) as (keyof T)[]) {
    if (draft[k] === read[k]) out[k] = fresh[k];
  }
  return out;
}

/**
 * What the panel reads and shows after the task changed under it: only `keys` move, by `rebase`'s
 * rule. The side column moves just the field it saved, so an open form keeps what the person is
 * writing and the `before` of every other field stays the value they read when it opened.
 */
export function moveFields(read: TaskFields, fresh: TaskFields, draft: TaskFields, keys: readonly (keyof TaskFields)[]): { read: TaskFields; draft: TaskFields } {
  const pick = (f: TaskFields) => Object.fromEntries(keys.map((k) => [k, f[k]])) as Record<string, string>;
  return {
    read: { ...read, ...pick(fresh) },
    draft: { ...draft, ...rebase(pick(read), pick(fresh), pick(draft)) },
  };
}

/** What the side column read of the field it changes, from the task it shows. */
export function beforeOf(task: TaskView, change: Partial<Record<TaskEditField, unknown>>): TaskEditBefore {
  const before: TaskEditBefore = {};
  for (const k of Object.keys(change) as TaskEditField[]) before[k] = task[k] ?? null;
  return before;
}

/** The name of each field a `stale` answer can name, as the panel shows it. */
export const STALE_LABEL: Partial<Record<TaskEditField, Key>> = {
  text: 'tasks.taskTitle', project: 'tasks.project', assistant: 'tasks.assistant', model: 'tasks.model',
  brief: 'tasks.brief', criteria: 'tasks.criteria', group: 'tasks.when',
};
