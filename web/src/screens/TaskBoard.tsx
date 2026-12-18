import type { ComponentChildren, VNode, RefObject } from 'preact';
import type { Key } from '../../../src/shared/i18n/t.ts';
import { type TaskGroup, type TaskView, type TasksView } from '../../../src/shared/tasks.ts';
import { DesignIcon } from '../design/Icon.tsx';
import { EmptyNotice, SegmentedControl } from '../design/primitives.tsx';
import { t } from '../store.ts';
import { TaskCard } from './TaskCard.tsx';
import { BOARD_STAGES, WHEN_FILTERS, filterByWhen, inStage, type StageMove, type WhenFilter } from './task-board.ts';
import './task-board.css';

/** The Tareas board (spec 6): one column per stage, «Cuándo» as the filter, discarded behind a fold. */
export function TaskBoard({ view, filter, showDiscarded, expanded, root, viewSwitch, onFilter, onToggleDiscarded, onToggleExpand, onOpen, onGroup, onMove, onRemove, onDiscard, onStopSession }: {
  view: TasksView;
  filter: WhenFilter;
  showDiscarded: boolean;
  expanded: ReadonlySet<string>;
  root: RefObject<HTMLDivElement | null>;
  /** Tabla/Tablero, at the end of the board's line. */
  viewSwitch?: ComponentChildren;
  onFilter: (filter: WhenFilter) => void;
  onToggleDiscarded: () => void;
  onToggleExpand: (task: TaskView) => void;
  onOpen: (task: TaskView) => void;
  onGroup: (task: TaskView, group: TaskGroup) => void;
  onMove: (task: TaskView, move: StageMove) => void;
  onRemove: (task: TaskView) => void;
  onDiscard: (task: TaskView) => void;
  onStopSession: (task: TaskView) => void;
}): VNode {
  const tr = t.value;
  const all = [...view.open, ...view.done, ...view.discarded];
  const byId = new Map(all.map((task) => [task.id, task]));
  const children = new Map<string, TaskView[]>();
  for (const task of all) {
    if (!task.parentId) continue;
    const list = children.get(task.parentId) ?? [];
    list.push(task);
    children.set(task.parentId, list);
  }
  const visible = filterByWhen([...view.open, ...view.done], filter);
  const discarded = filterByWhen(view.discarded, filter);
  const moreDone = view.doneCount > view.done.length;

  const card = (task: TaskView): VNode => (
    <TaskCard
      key={task.id}
      task={task}
      parent={task.parentId ? byId.get(task.parentId) ?? null : null}
      subtasks={filterByWhen((children.get(task.id) ?? []).filter((child) => child.stage !== 'discarded'), filter)}
      expanded={expanded.has(task.id)}
      onOpen={onOpen}
      onGroup={onGroup}
      onMove={onMove}
      onToggleExpand={onToggleExpand}
      onRemove={onRemove}
      onDiscard={onDiscard}
      onStopSession={onStopSession}
    />
  );

  return (
    <div class="tk-board-wrap" ref={root}>
      <section class="tk-filter" aria-labelledby="tk-when">
        <h2 id="tk-when" class="tk-filter-title">{tr('tasks.when')}</h2>
        <SegmentedControl
          label={tr('tasks.when')}
          value={filter}
          onChange={onFilter}
          options={WHEN_FILTERS.map((option) => ({
            value: option,
            label: option === 'all' ? tr('tasks.whenAll') : tr(`tasks.group.${option}` as Key),
          }))}
        />
        <p class="sr-only" aria-live="polite">{tr('tasks.boardShown', { n: visible.length })}</p>
        {viewSwitch ? <div class="tk-board-view">{viewSwitch}</div> : null}
      </section>

      <div class="tk-board">
        {BOARD_STAGES.map((stage) => {
          const items = inStage(stage === 'done' ? view.done : view.open, stage, filter);
          return (
            <section key={stage} class={`tk-col tk-col--${stage}`} aria-labelledby={`tk-col-${stage}`}>
              <h2 id={`tk-col-${stage}`} class="tk-col-title">
                <span>{tr(`tasks.stage.${stage}` as Key)}</span>{' '}
                <span class="tk-count ds-tnum">{items.length}</span>
              </h2>
              {items.length ? <ul class="tk-list">{items.map(card)}</ul> : <EmptyNotice>{tr('tasks.empty')}</EmptyNotice>}
              {stage === 'done' && filter === 'all' && moreDone ? <p class="ds-meta">{tr('tasks.doneShown', { shown: view.done.length, n: view.doneCount })}</p> : null}
            </section>
          );
        })}
      </div>

      {view.discarded.length ? (
        <section class="tk-discarded" aria-labelledby="tk-discarded-h">
          <h2 id="tk-discarded-h" class="tk-col-title">
            <button
              type="button"
              class="tk-done-toggle tk-discarded-toggle"
              aria-expanded={showDiscarded}
              aria-controls="tk-discarded-list"
              onClick={onToggleDiscarded}
            >
              <DesignIcon name={showDiscarded ? 'chevron-down' : 'chevron-right'} size={16} />
              <span>{tr('tasks.discarded')}</span>{' '}
              <span class="tk-count ds-tnum">{view.discarded.length}</span>
            </button>
          </h2>
          <div id="tk-discarded-list" hidden={!showDiscarded}>
            {showDiscarded ? (
              discarded.length ? <ul class="tk-list">{discarded.map(card)}</ul> : <EmptyNotice>{tr('tasks.empty')}</EmptyNotice>
            ) : null}
          </div>
        </section>
      ) : null}
    </div>
  );
}
