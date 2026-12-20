import { TASK_OLD_MATCHES_SHOWN, taskMatchesQuery, type TaskOldMatchesView, type TaskOldSearchFilters, type TaskView } from '../../shared/tasks.ts';

/**
 * The old tasks' search (spec 6): the done and discarded rows the list did not load, filtered by
 * the same words and filters as the loaded table. Pure, so the store and its tests share one rule.
 */
export const oldSearchScansDone = (f: TaskOldSearchFilters): boolean => !f.stage || f.stage === 'all' || f.stage === 'done';
export const oldSearchScansDiscarded = (f: TaskOldSearchFilters): boolean => !f.stage || f.stage === 'all' || (f.stage as string) === 'discarded';

function matchesFilters(task: TaskView, f: TaskOldSearchFilters): boolean {
  if (f.stage && f.stage !== 'all' && task.stage !== f.stage) return false;
  if (f.project && f.project !== 'all') {
    // `none` is the table's «Sin proyecto»; a project is always an absolute path.
    if (f.project === 'none' ? !!task.project : task.project !== f.project) return false;
  }
  if (f.when && f.when !== 'all' && task.group !== f.when) return false;
  return true;
}

/** How many old tasks match and the newest ones to show, up to TASK_OLD_MATCHES_SHOWN. */
export function oldSearchMatches(tasks: readonly TaskView[], query: string, filters: TaskOldSearchFilters): TaskOldMatchesView {
  const found = tasks.filter((task) => matchesFilters(task, filters) && taskMatchesQuery(task, query));
  const at = (task: TaskView): number => task.doneAt ?? task.placedAt;
  found.sort((a, b) => at(b) - at(a) || (a.id < b.id ? 1 : a.id > b.id ? -1 : 0));
  return { items: found.slice(0, TASK_OLD_MATCHES_SHOWN), total: found.length };
}
