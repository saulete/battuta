import type { TaskStage } from '../../../src/shared/tasks.ts';

/**
 * The five stages in the order work walks them: the board's columns, the table's filter and its
 * order read them from here, so a stage added or moved is one change and not three.
 */
export const TASK_STAGE_ORDER = ['backlog', 'running', 'waiting', 'review', 'done'] as const;
export type OrderedTaskStage = (typeof TASK_STAGE_ORDER)[number];

/** Where a stage sits in that order; discarded, which has no column, goes last. */
export function stageRank(stage: TaskStage): number {
  const i = (TASK_STAGE_ORDER as readonly TaskStage[]).indexOf(stage);
  return i < 0 ? TASK_STAGE_ORDER.length : i;
}
