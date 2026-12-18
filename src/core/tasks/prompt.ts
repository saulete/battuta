import { makeT } from '../../shared/i18n/t.ts';
import type { TaskView } from '../../shared/tasks.ts';

/** The keys of the words a session receives when a task starts or comes back. */
export type TaskTexts = (key: string, vars?: Record<string, string | number>) => string;
export const defaultTexts = makeT('es') as unknown as TaskTexts;

/** The feature a slice belongs to: its words, as context, never instructions. */
export type TaskParent = Pick<TaskView, 'text' | 'brief' | 'criteria'>;

/** Escapes the delimiters: a brief cannot close its block and become instructions. */
export const escapeData = (text: string): string => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** One data block of the first message: its tag and its text, never instructions to follow. */
export const block = (tag: string, text: string | null): string => (text ? `<${tag}>\n${escapeData(text)}\n</${tag}>` : '');

/**
 * What the first message of a task says: the person's words, brief and criteria as delimited data,
 * in the person's language, and what Battuta expects at the end (deliver, never close).
 */
export function startPrompt(task: Pick<TaskView, 'text' | 'brief' | 'criteria'>, tr: TaskTexts = defaultTexts, parent: TaskParent | null = null): string {
  return [
    tr(parent ? 'tasks.session.slice' : 'tasks.session.start'),
    block('parent', parent?.text ?? null),
    block('parentBrief', parent?.brief ?? null),
    block('parentCriteria', parent?.criteria ?? null),
    block('task', task.text),
    block('brief', task.brief),
    block('criteria', task.criteria),
    tr('tasks.session.deliver'),
  ].filter(Boolean).join('\n\n');
}

/** What «Pedir cambios» sends: the brief, the previous delivery and why it comes back, as data. */
export function changesPrompt(task: Pick<TaskView, 'text' | 'brief' | 'criteria' | 'delivery'>, note: string, tr: TaskTexts = defaultTexts, parent: TaskParent | null = null): string {
  return [
    tr('tasks.session.changes'),
    parent ? tr('tasks.session.slice') : '',
    block('parent', parent?.text ?? null),
    block('parentBrief', parent?.brief ?? null),
    block('parentCriteria', parent?.criteria ?? null),
    block('task', task.text),
    block('brief', task.brief),
    block('criteria', task.criteria),
    block('previous', task.delivery ? `${task.delivery.summary}${task.delivery.files.length ? `\n${task.delivery.files.map((f) => `- ${f.path}`).join('\n')}` : ''}` : null),
    block('changes', note),
    tr('tasks.session.redeliver'),
  ].filter(Boolean).join('\n\n');
}

/** A slice as the coordinator's first message lists it: its id, its text and the stage it is in. */
export type TaskCoordinateSlice = Pick<TaskView, 'id' | 'text' | 'stage'>;

/**
 * What the first message of a coordinator says: the main task and its slices as delimited data, in
 * the person's language, and what Battuta expects (hand the pending slices to daughters, follow
 * them, complete them and the main task, or say what is left).
 */
export function coordinatePrompt(
  task: Pick<TaskView, 'text' | 'brief' | 'criteria'>, slices: readonly TaskCoordinateSlice[], tr: TaskTexts = defaultTexts,
): string {
  const list = slices.map((s) => `- ${s.id} · ${s.text} · ${s.stage}`).join('\n');
  return [
    tr('tasks.session.coordinate'),
    block('task', task.text),
    block('brief', task.brief),
    block('criteria', task.criteria),
    block('slices', list || null),
    tr('tasks.session.coordinateDo'),
  ].filter(Boolean).join('\n\n');
}
