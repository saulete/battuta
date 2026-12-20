import { useState } from 'preact/hooks';
import type { VNode } from 'preact';
import type { TaskEditChangeView, TaskEventView, TaskKeptField, TaskView } from '../../../../src/shared/tasks.ts';
import { api } from '../../api.ts';
import { Button } from '../../design/primitives.tsx';
import { FIELD_KEY, TaskDiff } from '../../components/TaskDiff.tsx';
import { t } from '../../store.ts';
import type { TaskEdit } from './task-edit.ts';

/** The edit that puts one field's old text back: a title is never empty (the button is not offered then). */
export type TaskRecover = Pick<TaskEdit, 'text' | 'brief' | 'criteria'>;
const backTo = (field: TaskKeptField, value: string | null): TaskRecover =>
  field === 'text' ? { text: value ?? '' } : field === 'brief' ? { brief: value } : { criteria: value };

/** What the full history needs to show an edit and put its old text back. */
export interface TaskHistoryEdits {
  task: TaskView;
  busy: boolean;
  /** The fields the panel may write now: the same rule as its form. */
  may: Record<TaskKeptField, boolean>;
  /** A normal edit of one field, with what the panel read as `before`. */
  onRecover: (change: TaskRecover) => Promise<void>;
}

type Loaded = { state: 'loading' } | { state: 'failed' } | { state: 'ready'; view: TaskEditChangeView };

/**
 * An `edited` event of the history, opened on demand: the title, brief or criteria before and after
 * that edit, read from the server only now, and «Recuperar el anterior», which writes the old text
 * back as any edit does (the value the panel read goes as `before`, so a change meanwhile is stale).
 */
export function TaskEditChange({ event, edits }: { event: TaskEventView; edits: TaskHistoryEdits }): VNode {
  const tr = t.value;
  const [open, setOpen] = useState(false);
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const { task } = edits;
  const regionId = `tp-change-${event.id}`;
  const toggleId = `tp-change-toggle-${event.id}`;

  const toggle = () => {
    const next = !open;
    setOpen(next);
    if (!next || loaded?.state === 'ready' || loaded?.state === 'loading') return;
    setLoaded({ state: 'loading' });
    api.taskEditChange(task.id, event.id).then(
      (view) => setLoaded({ state: 'ready', view }),
      () => setLoaded({ state: 'failed' }),
    );
  };

  const recover = async (field: TaskKeptField, value: string | null) => {
    await edits.onRecover(backTo(field, value));
    // The button gives way to «Es el valor actual»: the focus stays on this edit's toggle.
    requestAnimationFrame(() => document.getElementById(toggleId)?.focus());
  };

  const action = (c: { field: TaskKeptField; before: string | null }): VNode | null => {
    if ((task[c.field] ?? null) === c.before) return <p class="ds-meta">{tr('tasks.historyChange.current')}</p>;
    if (!edits.may[c.field] || (c.field === 'text' && !c.before)) return null;
    const label = tr('tasks.historyChange.recoverLabel', { field: tr(FIELD_KEY[c.field]) });
    return (
      <Button size="sm" ariaLabel={label} disabled={edits.busy} onClick={() => void recover(c.field, c.before)}>
        {tr('tasks.historyChange.recover')}
      </Button>
    );
  };

  return (
    <div class="bt-task-change">
      <Button id={toggleId} variant="link" size="sm" class="bt-task-change-toggle" ariaExpanded={open} ariaControls={regionId} onClick={toggle}>
        {tr(open ? 'tasks.historyChange.hide' : 'tasks.historyChange.show')}
      </Button>
      {open ? (
        <div id={regionId} class="bt-task-change-body">
          {loaded?.state === 'ready' ? (
            <>
              {loaded.view.changes.length ? <TaskDiff changes={loaded.view.changes} action={action} /> : null}
              {loaded.view.cut.map((field) => (
                <p key={field} class="ds-meta">{tr('tasks.historyChange.cut', { field: tr(FIELD_KEY[field]) })}</p>
              ))}
            </>
          ) : (
            <p class="ds-meta" role="status">{tr(loaded?.state === 'failed' ? 'tasks.historyChange.failed' : 'tasks.historyChange.loading')}</p>
          )}
        </div>
      ) : null}
    </div>
  );
}
