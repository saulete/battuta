import { Fragment, type ComponentChildren, type RefObject, type VNode } from 'preact';
import { useEffect, useId, useRef, useState } from 'preact/hooks';
import { ASSISTANT_NAMES } from '../../../src/shared/assistants.ts';
import { taskMatchesQuery, taskUndelivered, type TaskGroup, type TaskOldMatchesView, type TaskView, type TasksView } from '../../../src/shared/tasks.ts';
import type { Key } from '../../../src/shared/i18n/t.ts';
import { ActionMenu, Button, EmptyNotice } from '../design/primitives.tsx';
import { DesignIcon } from '../design/Icon.tsx';
import { untracked } from '@preact/signals';
import { projects, sessionById, sessionNamesTick } from '../sessions.ts';
import { appState, t } from '../store.ts';
import { lettersOn } from '../ui-prefs.ts';
import { hasBlockingOverlay, isTypingEvent } from '../list-keys.ts';
import { stageMoves } from './task-board.ts';
import { taskMenuItems } from './task-menu.ts';
import {
  TABLE_NO_PROJECT, activeTableFilters, expandAllAction, expandableTasks, orderTasks, projectChoices,
  projectFilterShown, tableRows, type TableFilters, type TableOrder, type TableRow,
} from './task-table.ts';
import { TaskFilterChips, type TaskFilterChip } from './TaskFilterChips.tsx';
import { TaskTableFold } from './TaskTableFold.tsx';
import { TaskTableTools } from './TaskTableTools.tsx';
import './task-table.css';

/** The project's name as the person reads it; a project that is gone keeps the last part of its path. */
function projectLabel(path: string | null): string {
  if (!path) return '';
  const known = projects.value.find((p) => p.path === path);
  if (known) return known.name;
  return path.split(/[\\/]/).filter(Boolean).at(-1) ?? path;
}

const assistantLabel = (value: string | null): string => {
  if (!value) return '';
  return (ASSISTANT_NAMES as Record<string, string>)[value] ?? value;
};

/**
 * Tareas' table (spec 6), the default view: the list with columns. A main task is a row with its
 * progress; its subtasks appear indented when its own «2/5» is unfolded, never by pressing the
 * title. The title opens the panel; marks, moves, «Programar», discard, remove and stopping the
 * session live behind «···». No checkbox: nothing is marked by opening it.
 */
export function TaskTable({ view, filters, order, expanded, showDiscarded, showDone, oldMatches, showOld, onToggleOld, root, viewSwitch, onFilters, onClearFilters, onOrder, onToggleExpand, onExpandAll, onToggleDiscarded, onToggleDone, onOpen, onMove, onGroup, onRemove, onDiscard, onStopSession }: {
  view: TasksView;
  /** Old done and discarded matches from the server; absent with no search or no result. */
  oldMatches?: TaskOldMatchesView | null;
  /** Whether the search's old matches fold is open (kept in `taskList` across the task page). */
  showOld: boolean;
  onToggleOld: () => void;
  root: RefObject<HTMLDivElement | null>;
  /** Tabla/Tablero, at the end of the table's line. */
  viewSwitch?: ComponentChildren;
  filters: TableFilters;
  order: TableOrder;
  expanded: ReadonlySet<string>;
  showDiscarded: boolean;
  showDone: boolean;
  onFilters: (filters: TableFilters) => void;
  onClearFilters: () => void;
  onOrder: (order: TableOrder) => void;
  onToggleExpand: (id: string) => void;
  /** Unfolds or folds at once the main tasks the table is drawing with their own «2/5». */
  onExpandAll: (ids: readonly string[], expand: boolean) => void;
  onToggleDiscarded: () => void;
  onToggleDone: () => void;
  onOpen: (task: TaskView) => void;
  onMove: (task: TaskView, move: ReturnType<typeof stageMoves>[number]) => void;
  onGroup: (task: TaskView, group: TaskGroup) => void;
  onRemove: (task: TaskView) => void;
  onDiscard: (task: TaskView) => void;
  onStopSession: (task: TaskView) => void;
}): VNode {
  const tr = t.value;
  const lang = appState.value?.lang ?? 'es';
  const ids = useId();
  const [expandSaid, setExpandSaid] = useState<{ text: string; n: number } | null>(null);
  const searchBox = useRef<HTMLInputElement>(null);
  const query = filters.query.trim();
  const all = [...view.open, ...view.done, ...view.discarded];
  // A project filter the select does not offer (no task names it) shows every project; the saved
  // value stays in ui.json, so it is there again when that project has tasks.
  const project = projectFilterShown(filters, all);
  const shownFilters: TableFilters = project === filters.project ? filters : { ...filters, project };
  // Hecha is the only stage the table keeps apart: with the stage filter on it, the same rows come
  // to the table itself; otherwise they wait, folded, and the main task decides where its subtasks
  // live, done ones included.
  const doneStage = filters.stage === 'done';
  const candidates = [...view.open, ...view.done];
  const main = doneStage ? view.done : candidates;
  const rows = tableRows(main, all, shownFilters, order, expanded, projectLabel, doneStage ? undefined : 'open', lang);
  const doneRows = filters.stage === 'all' ? tableRows(candidates, all, shownFilters, order, expanded, projectLabel, 'done', lang) : [];
  /** One <tbody> per main row and, unfolded, one for its subtasks: a control expands a real element. */
  const groupsOf = (list: TableRow[]) => {
    const groups: { head: TableRow; children: TableRow[] }[] = [];
    for (const entry of list) {
      if (entry.depth === 0) groups.push({ head: entry, children: [] });
      else groups[groups.length - 1]!.children.push(entry);
    }
    const lastGroup = groups.at(-1);
    const lastRowId = lastGroup ? (lastGroup.children.at(-1)?.task.id ?? lastGroup.head.task.id) : null;
    return { groups, lastRowId };
  };
  const mainGroups = groupsOf(rows);
  const doneGroups = groupsOf(doneRows);
  // One control for every main task the table draws with a «2/5»: the open table and, while its
  // fold is open, the done one. The hidden main tasks keep their own state as the person left it.
  const expandable = expandableTasks(showDone ? [...rows, ...doneRows] : rows);
  const expandAction = expandAllAction(expandable, expanded);
  /** A new node for each message, so a screen reader says it again even when the words repeat. */
  const sayExpand = (text: string) => setExpandSaid((s) => ({ text, n: (s?.n ?? 0) + 1 }));
  const expandAll = () => {
    const targets = expandable.map((task) => task.id);
    if (!targets.length) return;
    const expand = expandAction === 'expand';
    onExpandAll(targets, expand);
    const text = expand
      ? (targets.length === 1 ? 'tasks.expandedAllOne' : 'tasks.expandedAll')
      : (targets.length === 1 ? 'tasks.collapsedAllOne' : 'tasks.collapsedAll');
    sayExpand(tr(text, { n: targets.length }));
  };
  const choices = projectChoices(all, projectLabel);
  const personal = all.some((task) => !task.project);
  // The chips only summarise what the selectors and the search have on; each one takes away its own
  // filter through the same call the selector makes, so ui.json is saved exactly as it is there.
  const chipItems = activeTableFilters(filters, all).map((active): TaskFilterChip => {
    if (active.kind === 'stage') {
      const label = tr('tasks.chipStage', { name: tr(`tasks.stage.${active.value}` as Key) });
      return { key: 'stage', label, removeLabel: tr('tasks.chipRemove', { name: label }), onRemove: () => onFilters({ ...filters, stage: 'all' }) };
    }
    if (active.kind === 'project') {
      const name = active.value === TABLE_NO_PROJECT ? tr('tasks.projectNone') : projectLabel(active.value);
      const label = tr('tasks.chipProject', { name });
      return { key: 'project', label, removeLabel: tr('tasks.chipRemove', { name: label }), onRemove: () => onFilters({ ...filters, project: 'all' }) };
    }
    if (active.kind === 'when') {
      const label = tr('tasks.chipWhen', { name: tr(`tasks.group.${active.value}` as Key) });
      return { key: 'when', label, removeLabel: tr('tasks.chipRemove', { name: label }), onRemove: () => onFilters({ ...filters, when: 'all' }) };
    }
    return {
      key: 'query',
      label: tr('tasks.chipQuery', { q: active.value }),
      removeLabel: tr('tasks.chipRemoveQuery', { q: active.value }),
      onRemove: () => onFilters({ ...filters, query: '' }),
    };
  });
  /** «Quitar todos» touches only the filters with a chip: a saved project the select does not offer
   * has no chip and stays in ui.json, as changing any other selector leaves it. */
  const clearChips = () => {
    const next = { ...filters };
    for (const chip of chipItems) {
      if (chip.key === 'stage') next.stage = 'all';
      else if (chip.key === 'project') next.project = 'all';
      else if (chip.key === 'when') next.when = 'all';
      else next.query = '';
    }
    onFilters(next);
  };
  const discarded = orderTasks(view.discarded.filter((task) =>
    (shownFilters.project === 'all' || (shownFilters.project === TABLE_NO_PROJECT ? !task.project : task.project === shownFilters.project))
    && (shownFilters.when === 'all' || task.group === shownFilters.when)
    && taskMatchesQuery(task, shownFilters.query)), order, projectLabel, lang);
  const moreDone = view.doneCount > view.done.length;
  const hiddenDone = view.doneCount - view.done.length;
  const olderDoneNote = hiddenDone > 0 ? ` ${tr('tasks.doneNotLoaded', { n: hiddenDone })}` : '';
  const doneShown = (): VNode | null => moreDone
    ? <p class="ds-meta">{tr('tasks.doneShown', { shown: view.done.length, n: view.doneCount })}</p>
    : null;
  const filtered = shownFilters.stage !== 'all' || shownFilters.project !== 'all' || shownFilters.when !== 'all' || !!query;
  // With a filter or a search on, the fold counts what matches there; with none, every done task
  // the list knows (doneCount), loaded or not.
  const doneMatches = filters.stage === 'all' && filtered ? doneRows.length : 0;
  const foldCount = filtered ? doneMatches : view.doneCount;
  // It only exists when it has something to show (or done ones still to load): a done subtask of an
  // open main task lives in the table, not in an empty fold.
  const showDoneFold = filters.stage === 'all' && foldCount > 0 && (doneRows.length > 0 || hiddenDone > 0);

  // «/» takes the focus to the search from anywhere in the table. It is a one-letter shortcut: it
  // stays off with the letters (Ajustes › Atajos), in a field, and under an open menu or dialog.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== '/' || e.defaultPrevented || e.repeat) return;
      if (hasBlockingOverlay()) return;
      if (!lettersOn() || isTypingEvent(e) || e.metaKey || e.ctrlKey || e.altKey) return;
      e.preventDefault();
      searchBox.current?.focus();
      searchBox.current?.select();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, []);

  /** Clears the search: Esc goes back to the table; the button keeps the focus in the field. */
  const clearSearch = (toTable: boolean) => {
    if (filters.query) onFilters({ ...filters, query: '' });
    if (toTable) root.current?.querySelector<HTMLElement>('.tk-table-scroll')?.focus();
    else searchBox.current?.focus();
  };

  const menu = (task: TaskView): VNode => (
    <ActionMenu
      label={tr('tasks.actionsFor', { text: task.text })}
      items={taskMenuItems(task, tr, {
        onMove,
        onGroup,
        onDiscard,
        onRemove,
        onStopSession,
      })}
      class="tk-row-menu"
    />
  );

  const stageCell = (task: TaskView): VNode => (
    <span class={`tk-stage tk-stage--${task.stage}`}>{tr(`tasks.stage.${task.stage}` as Key)}</span>
  );

  const agent = (task: TaskView): VNode => {
    const assistant = assistantLabel(task.assistant ?? task.session?.assistant ?? null);
    if (!assistant && !task.model) return <span class="tk-table-empty">—</span>;
    return (
      <span class="tk-table-agent">
        {assistant ? <span>{assistant}</span> : null}
        {assistant && task.model ? <span aria-hidden="true"> · </span> : null}
        {task.model ? <span class="ds-mono tk-table-model">{task.model}</span> : null}
      </span>
    );
  };

  /** «Creada por …» for a task a session wrote; the session's name when the page knows it. */
  const createdBy = (task: TaskView): string | null => {
    if (!task.createdBySession) return null;
    // A new or renamed session redraws the marks; any other change of its state does not.
    sessionNamesTick.value;
    const id = task.originSessionId;
    const name = id ? untracked(() => sessionById(id)?.name ?? '').trim() : '';
    return name ? tr('tasks.createdBySession', { name }) : tr('tasks.createdBySomeSession');
  };

  const delivery = (task: TaskView): VNode => {
    if (taskUndelivered(task)) return <span class="tk-table-pending">{tr('tasks.undelivered')}</span>;
    if (task.delivery) {
      return task.stage === 'done'
        ? <span class="tk-table-done">{tr('tasks.event.accepted')}</span>
        : <span class="tk-table-delivery" title={task.delivery.summary}>{task.delivery.summary}</span>;
    }
    return <span class="tk-table-empty">—</span>;
  };

  const row = (entry: TableRow, flat = false, last = false): VNode => {
    const { task, depth, parent } = entry;
    const isParent = !!task.isParent;
    const total = task.sliceCount ?? 0;
    const done = task.slicesDone ?? 0;
    const open = expanded.has(task.id);
    const origin = createdBy(task);
    return (
      <tr
        key={task.id}
        class={`tk-table-row tk-table-row--${task.stage}${last ? ' tk-table-row--last' : ''}${task.isParent ? ' tk-table-row--parent tk-row--parent' : ''}${depth === 1 ? ' tk-table-row--child tk-row--slice' : ''}${task.stage === 'done' ? ' tk-row--done' : ''}${task.stage === 'discarded' ? ' tk-row--discarded' : ''}`}
        data-task={task.id}
        data-stage={task.stage}
        onClick={(e) => {
          if ((e.target as Element).closest('button, a, summary, details, select, input, label')) return;
          onOpen(task);
        }}
      >
        <th scope="row" class="tk-table-task">
          <span class="tk-table-title-line">
            {depth === 1 ? <span class="tk-table-branch" aria-hidden="true">↳</span> : null}
            <button type="button" class="tk-open tk-text tk-table-title" data-focus="title" aria-label={tr('tasks.openTask', { text: task.text })} onClick={() => onOpen(task)}>
              {task.text}
            </button>
          </span>
          {origin ? <span class="tk-table-origin ds-meta" title={origin}>{origin}</span> : null}
          {task.parentId && parent ? <span class="tk-table-parent">{tr('tasks.sliceParent', { text: parent.text })}</span> : null}
          {isParent && total > 0 ? (
            <span class="tk-table-progress-line">
              <progress class="tk-progress" max={Math.max(total, 1)} value={done} aria-label={tr('tasks.subtasksProgress', { done, total })} />
              <span class="tk-table-progress-count ds-tnum" aria-hidden="true">{done}/{total}</span>
            </span>
          ) : null}
        </th>
        <td class="tk-table-project">{task.project ? projectLabel(task.project) : <span class="tk-table-empty">{tr('tasks.projectNone')}</span>}</td>
        <td>{stageCell(task)}</td>
        <td>{agent(task)}</td>
        <td>{tr(`tasks.group.${task.group}` as Key)}</td>
        <td class="tk-table-subtasks">
          {isParent && total > 0 && !flat ? (
            <button
              type="button"
              class="tk-subtasks-toggle"
              aria-expanded={open}
              aria-controls={`${ids}-children-${task.id}`}
              aria-label={tr(open ? 'tasks.collapseSubtasks' : 'tasks.expandSubtasks', { text: task.text })}
              onClick={() => onToggleExpand(task.id)}
            >
              <span class="ds-tnum">{done}/{total}</span>
              <DesignIcon name={open ? 'chevron-down' : 'chevron-right'} size={14} />
            </button>
          ) : <span class="tk-table-empty">—</span>}
        </td>
        <td>{delivery(task)}</td>
        <td class="tk-table-actions">{menu(task)}</td>
      </tr>
    );
  };

  const body = (list: TableRow[], flat = false) => list.map((entry, i) => row(entry, flat, i === list.length - 1));

  /** The columns, the same in the table and in the two folds that show it again. */
  const columns = (): VNode => (
    <thead>
      <tr>
        <th scope="col">{tr('tasks.columnTask')}</th>
        <th scope="col">{tr('tasks.project')}</th>
        <th scope="col">{tr('tasks.stageColumn')}</th>
        <th scope="col">{tr('tasks.assistant')}</th>
        <th scope="col">{tr('tasks.when')}</th>
        <th scope="col">{tr('tasks.subtasks')}</th>
        <th scope="col">{tr('tasks.columnDelivery')}</th>
        <th scope="col" class="tk-table-actions"><span class="sr-only">{tr('tasks.actionsColumn')}</span></th>
      </tr>
    </thead>
  );

  /** A table's bodies: one per main task, and one per unfolded set of subtasks. */
  const tableBodies = (groups: { head: TableRow; children: TableRow[] }[], lastRowId: string | null): VNode => (
    <>
      {groups.map(({ head, children }) => (
        <Fragment key={head.task.id}>
          <tbody>{row(head, false, head.task.id === lastRowId)}</tbody>
          {head.task.isParent ? (
            <tbody id={`${ids}-children-${head.task.id}`} hidden={!expanded.has(head.task.id)}>
              {children.map((child) => row(child, false, child.task.id === lastRowId))}
            </tbody>
          ) : null}
        </Fragment>
      ))}
    </>
  );

  return (
    <div class="tk-table-wrap" ref={root}>
      <TaskTableTools
        filters={filters}
        project={shownFilters.project}
        order={order}
        choices={choices}
        personal={personal}
        searchBox={searchBox}
        onFilters={onFilters}
        onOrder={onOrder}
        onClearSearch={clearSearch}
        expand={{ label: tr(expandAction === 'expand' ? 'tasks.expandAll' : 'tasks.collapseAll'), off: expandable.length ? undefined : tr('tasks.expandAllOff'), run: expandAll }}
        expandSaid={expandSaid}
        shown={rows.length}
        viewSwitch={viewSwitch}
      />

      <TaskFilterChips
        chips={chipItems}
        groupLabel={tr('tasks.chips')}
        clearLabel={tr('tasks.chipsClear')}
        onClearAll={clearChips}
        root={root}
      />

      <div class="tk-table-scroll" tabIndex={0} role="region" aria-label={tr('tasks.tableRegion')}>
        <table class="tk-table">
          <caption class="sr-only">{tr('tasks.tableCaption')}</caption>
          {columns()}
          {tableBodies(mainGroups.groups, mainGroups.lastRowId)}
        </table>
        {rows.length ? null : filtered ? (
          <EmptyNotice status action={<Button variant="link" type="button" onClick={onClearFilters}>{tr('tasks.clearFilters')}</Button>}>
            {doneMatches && discarded.length
              ? tr('tasks.noMatchesOnlyBoth', { done: doneMatches, discarded: discarded.length })
              : doneMatches ? tr('tasks.noMatchesOnlyDone', { n: doneMatches })
                : discarded.length ? tr('tasks.noMatchesOnlyDiscarded', { n: discarded.length })
                  : query ? tr('tasks.noMatchesQuery', { q: query }) : tr('tasks.noMatches')}
            {doneStage ? olderDoneNote : null}
          </EmptyNotice>
        ) : <EmptyNotice>{tr('tasks.empty')}{doneStage ? olderDoneNote : null}</EmptyNotice>}
        {doneStage ? doneShown() : null}
      </div>

      {showDoneFold ? (
        <TaskTableFold id={`${ids}-done`} title={tr('tasks.doneFold')} count={foldCount} open={showDone} class="tk-done-fold" onToggle={onToggleDone}>
          {doneRows.length ? (
            <div class="tk-table-scroll" tabIndex={0} role="region" aria-label={tr('tasks.doneFold')}>
              <table class="tk-table">
                <caption class="sr-only">{tr('tasks.doneFold')}</caption>
                {columns()}
                {tableBodies(doneGroups.groups, doneGroups.lastRowId)}
              </table>
            </div>
          ) : (
            <EmptyNotice>
              {query ? tr('tasks.noMatchesQuery', { q: query })
                : filtered ? tr('tasks.noMatches') : tr('tasks.empty')}
              {olderDoneNote}
            </EmptyNotice>
          )}
          {doneShown()}
        </TaskTableFold>
      ) : null}

      {view.discarded.length ? (
        <TaskTableFold id={`${ids}-discarded`} title={tr('tasks.discarded')} count={view.discarded.length} open={showDiscarded} class="tk-discarded" onToggle={onToggleDiscarded}>
          {discarded.length ? (
            <div class="tk-table-scroll" tabIndex={0} role="region" aria-label={tr('tasks.discarded')}>
              <table class="tk-table">
                <caption class="sr-only">{tr('tasks.discarded')}</caption>
                {columns()}
                <tbody>{body(discarded.map((task) => ({ task, depth: 0, parent: null })), true)}</tbody>
              </table>
            </div>
          ) : <EmptyNotice>{query ? tr('tasks.noMatchesQuery', { q: query }) : tr('tasks.empty')}</EmptyNotice>}
        </TaskTableFold>
      ) : null}

      {oldMatches && oldMatches.total > 0 ? (() => {
        const loaded = new Set(all.map((task) => task.id));
        const items = oldMatches.items.filter((task) => !loaded.has(task.id));
        const line = tr(filters.stage === 'done' ? 'tasks.oldMatches' : 'tasks.oldMatchesBoth', { n: oldMatches.total });
        const cut = items.length < oldMatches.total;
        return (
          <TaskTableFold id={`${ids}-old`} title={line} open={showOld} class="tk-old-fold" onToggle={onToggleOld}>
            {items.length ? (
              <>
                <div class="tk-table-scroll" tabIndex={0} role="region" aria-label={line}>
                  <table class="tk-table">
                    <caption class="sr-only">{line}</caption>
                    {columns()}
                    <tbody>{body(items.map((task) => ({ task, depth: 0, parent: null })), true)}</tbody>
                  </table>
                </div>
                {cut ? <p class="ds-meta">{tr('tasks.oldMatchesShown', { shown: items.length, n: oldMatches.total })}</p> : null}
              </>
            ) : <EmptyNotice>{tr('tasks.noMatchesQuery', { q: query })}</EmptyNotice>}
          </TaskTableFold>
        );
      })() : null}
    </div>
  );
}
