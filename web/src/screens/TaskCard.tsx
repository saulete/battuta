import { useId } from 'preact/hooks';
import type { VNode } from 'preact';
import { taskUndelivered, type TaskGroup, type TaskView } from '../../../src/shared/tasks.ts';
import type { Key } from '../../../src/shared/i18n/t.ts';
import { ActionMenu } from '../design/primitives.tsx';
import { DesignIcon } from '../design/Icon.tsx';
import { t } from '../store.ts';
import type { StageMove } from './task-board.ts';
import { taskMenuItems } from './task-menu.ts';

/**
 * The task's own card in its column (spec 6): the title opens the panel and does nothing else, the
 * «···» holds the actions, and a main task's «2/5» with its chevron unfolds its subtasks. There is
 * no checkbox and no × in the body: nothing is marked by opening or unfolding.
 */
export function TaskCard({ task, parent, subtasks, expanded, onOpen, onGroup, onMove, onToggleExpand, onRemove, onDiscard, onStopSession }: {
  task: TaskView;
  parent: TaskView | null;
  subtasks: readonly TaskView[];
  expanded: boolean;
  onOpen: (task: TaskView) => void;
  onGroup: (task: TaskView, group: TaskGroup) => void;
  onMove: (task: TaskView, move: StageMove) => void;
  onToggleExpand: (task: TaskView) => void;
  onRemove: (task: TaskView) => void;
  onDiscard: (task: TaskView) => void;
  onStopSession: (task: TaskView) => void;
}): VNode {
  const tr = t.value;
  const listId = useId();
  const isParent = !!task.isParent;
  const total = task.sliceCount ?? 0;
  const done = task.slicesDone ?? 0;
  const hasSubtasks = isParent && total > 0;
  // The column already says the stage: a card repeats only what it adds.
  const note = !isParent && taskUndelivered(task) ? tr('tasks.undelivered') : null;
  const stageClass = `tk-row tk-card tk-row--${task.stage}${task.done ? ' is-done' : ''}${isParent ? ' tk-row--parent' : ''}${task.parentId ? ' tk-row--slice' : ''}`;

  return (
    <li class={stageClass} data-task={task.id} data-stage={task.stage}>
      <div class="tk-card-head">
        <button
          type="button"
          class="tk-open tk-text tk-card-title"
          data-focus="title"
          aria-label={tr('tasks.openTask', { text: task.text })}
          onClick={() => onOpen(task)}
        >
          {task.text}
        </button>
        {hasSubtasks ? (
          <button
            type="button"
            class="tk-subtasks-toggle tk-card-subtasks"
            aria-expanded={expanded}
            aria-controls={expanded ? listId : undefined}
            aria-label={tr(expanded ? 'tasks.collapseSubtasks' : 'tasks.expandSubtasks', { text: task.text })}
            onClick={() => onToggleExpand(task)}
          >
            <span class="ds-tnum">{done}/{total}</span>
            <DesignIcon name={expanded ? 'chevron-down' : 'chevron-right'} size={14} />
          </button>
        ) : null}
        <ActionMenu
          label={tr('tasks.actionsFor', { text: task.text })}
          items={taskMenuItems(task, tr, { onMove, onGroup, onDiscard, onRemove, onStopSession })}
          class="tk-card-menu"
        />
      </div>

      {note || task.parentId || parent ? (
        <div class="tk-card-meta">
          {note ? <span class="tk-stage tk-stage--running">{note}</span> : null}
          {task.parentId ? <span class="tk-slice-mark">{tr('tasks.slice')}</span> : null}
          {parent ? <span class="tk-slice-parent">{tr('tasks.sliceParent', { text: parent.text })}</span> : null}
        </div>
      ) : null}

      {hasSubtasks && expanded ? (
        <ul id={listId} class="tk-card-children">
          {subtasks.length ? subtasks.map((child) => (
            <li key={child.id}>
              <button type="button" class="bt-task-slice-open tk-card-child" onClick={() => onOpen(child)}>
                <span class="tk-text">{child.text}</span>
                <span class="ds-meta">{tr(`tasks.stage.${child.stage}` as Key)}</span>
              </button>
            </li>
          )) : <li class="ds-meta">{tr('tasks.slicesEmpty')}</li>}
        </ul>
      ) : null}
    </li>
  );
}
