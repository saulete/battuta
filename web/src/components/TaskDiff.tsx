import type { VNode } from 'preact';
import type { TaskGroup, TaskProposalField } from '../../../src/shared/tasks.ts';
import type { Key } from '../../../src/shared/i18n/t.ts';
import { t } from '../store.ts';
import './task-diff.css';

/** The label of each field a diff may name. */
export const FIELD_KEY: Record<TaskProposalField, Key> = {
  text: 'tasks.proposal.field.text',
  brief: 'tasks.proposal.field.brief',
  criteria: 'tasks.proposal.field.criteria',
  project: 'tasks.proposal.field.project',
  group: 'tasks.proposal.field.group',
};

function valueText(field: TaskProposalField, value: string | null | undefined, tr: (key: Key, vars?: Record<string, string | number>) => string): string {
  if (value === null || value === undefined || value === '') return tr('tasks.proposal.empty');
  if (field === 'group') return tr(`tasks.group.${value as TaskGroup}` as Key);
  return value;
}

/** One field as it was and as it is, side by side: a proposed change, or an edit kept in the history. */
export interface TaskDiffChange<F extends TaskProposalField = TaskProposalField> {
  field: F;
  before: string | null;
  after: string | null;
}

/** The before and after of a task's fields; `action` adds something under one field's row. */
export function TaskDiff<F extends TaskProposalField>({ changes, action }: {
  changes: readonly TaskDiffChange<F>[];
  action?: (change: TaskDiffChange<F>) => VNode | null;
}): VNode {
  const tr = t.value;
  return (
    <dl class="bt-task-diff" aria-label={tr('tasks.proposal.diffLabel')}>
      {changes.map((c) => {
        const extra = action?.(c) ?? null;
        return (
          <div class="bt-task-diff-row" key={c.field}>
            <dt class="bt-task-label">{tr(FIELD_KEY[c.field])}</dt>
            <dd>
              <div class="bt-task-diff-side">
                <span class="ds-meta">{tr('tasks.proposal.before')}</span>
                <DiffValue field={c.field} value={c.before} />
              </div>
              <div class="bt-task-diff-side">
                <span class="ds-meta">{tr('tasks.proposal.after')}</span>
                <DiffValue field={c.field} value={c.after} />
              </div>
            </dd>
            {extra ? <dd class="bt-task-diff-action">{extra}</dd> : null}
          </div>
        );
      })}
    </dl>
  );
}

function DiffValue({ field, value }: { field: TaskProposalField; value: string | null }): VNode {
  const tr = t.value;
  const text = valueText(field, value, tr);
  return field === 'brief' || field === 'criteria'
    ? <pre class="bt-task-diff-text">{text}</pre>
    : <span class={field === 'project' ? 'bt-task-diff-text ds-mono' : 'bt-task-diff-text'}>{text}</span>;
}
