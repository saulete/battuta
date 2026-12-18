import { TASK_GROUPS, type TaskView } from '../../../src/shared/tasks.ts';
import { TASK_STAGE_ORDER, type OrderedTaskStage } from './task-stages.ts';

/**
 * Tareas' board (spec 6): the five stages as columns, «Cuándo» as a filter, and the moves a card
 * offers. It is a view of the list, never a second state machine: every move is one of the
 * transitions the panel already offers.
 */

/** The stages with a column; discarded is kept out, behind a disclosure. */
export const BOARD_STAGES = TASK_STAGE_ORDER;
export type BoardStage = OrderedTaskStage;

/** «Todas» plus the four groups a task's «Cuándo» may hold. */
export const WHEN_FILTERS = ['all', ...TASK_GROUPS] as const;
export type WhenFilter = (typeof WHEN_FILTERS)[number];

/** The tasks of one «Cuándo», or all of them. */
export function filterByWhen<T extends Pick<TaskView, 'group'>>(tasks: readonly T[], filter: WhenFilter): T[] {
  return filter === 'all' ? [...tasks] : tasks.filter((task) => task.group === filter);
}

/** The tasks of one column, after the «Cuándo» filter. */
export function inStage(tasks: readonly TaskView[], stage: BoardStage, filter: WhenFilter): TaskView[] {
  return filterByWhen(tasks.filter((task) => task.stage === stage), filter);
}

/** How a card reaches another column: the panel's own action, never a stage written by the board. */
export type MoveVia = 'done' | 'undo' | 'reopen' | 'deliver' | 'accept';

export interface StageMove {
  to: BoardStage;
  via: MoveVia;
}

/**
 * The moves a card offers. Only the safe ones: starting a session needs its project and agent, and
 * asking for changes needs a reason, so both stay in the panel. A failed turn offers Continue there,
 * never «En revisión».
 */
export function stageMoves(task: Pick<TaskView, 'stage' | 'isParent' | 'session'>): StageMove[] {
  if (task.isParent) {
    if (task.stage === 'backlog') return [{ to: 'done', via: 'done' }];
    if (task.stage === 'done') return [{ to: 'backlog', via: 'undo' }];
    if (task.stage === 'discarded') return [{ to: 'backlog', via: 'reopen' }];
    return [];
  }
  switch (task.stage) {
    case 'backlog': return [{ to: 'done', via: 'done' }];
    case 'running':
      // A failed turn still lets the person finish it by hand; it only hides «Pasar a revisión».
      return task.session?.lastTurnOk === false
        ? [{ to: 'done', via: 'done' }]
        : [{ to: 'done', via: 'done' }, { to: 'review', via: 'deliver' }];
    case 'waiting': return [{ to: 'done', via: 'done' }];
    // In review it can be accepted or simply marked done, keeping the delivery.
    case 'review': return [{ to: 'done', via: 'accept' }, { to: 'done', via: 'done' }];
    case 'done': return [{ to: 'backlog', via: 'undo' }];
    case 'discarded': return [{ to: 'backlog', via: 'reopen' }];
    default: return [];
  }
}

/** The task after or before this one in the same column, once the filter is applied; for the focus. */
export function neighbourInStage(tasks: readonly TaskView[], task: TaskView, filter: WhenFilter): TaskView | null {
  if (task.stage === 'discarded') return null;
  const shown = inStage(tasks, task.stage, filter);
  const i = shown.findIndex((x) => x.id === task.id);
  return i < 0 ? null : shown[i + 1] ?? shown[i - 1] ?? null;
}
