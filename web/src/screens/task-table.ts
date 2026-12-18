import { TASKS_TABLE_ORDERS, defaultTasksTableFilters, type TaskView, type TasksTableOrder } from '../../../src/shared/tasks.ts';
import type { Lang } from '../../../src/shared/i18n/t.ts';
import { norm } from '../text-match.ts';
import type { WhenFilter } from './task-board.ts';
import { stageRank, type OrderedTaskStage } from './task-stages.ts';

/**
 * Tareas' table (spec 6): the list with columns, the default view. The stages stay the five of the
 * loop; the table groups a main task with its subtasks and never invents a state of its own.
 */

/** How the person orders the table; the stage is the one that tells the work apart. */
export const TABLE_ORDERS = TASKS_TABLE_ORDERS;
export type TableOrder = TasksTableOrder;

/** No project is a choice of its own, not the empty value of the select. */
export const TABLE_NO_PROJECT = 'none';

export interface TableFilters {
  /** One of the five stages, or `all`. */
  stage: OrderedTaskStage | 'all';
  /** A project path, `none` for personal tasks, or `all`. */
  project: string;
  when: WhenFilter;
  /** What the person types in the search: the title and the brief, every word. */
  query: string;
}

export const defaultTableFilters = (): TableFilters => ({ ...defaultTasksTableFilters(), query: '' });

/**
 * Whether the task matches the search: every word, in its title or its brief, without capitals and
 * without accents. Empty or blank text matches everything.
 */
export function matchesQuery(task: TaskView, query: string): boolean {
  const terms = norm(query).split(/\s+/).filter(Boolean);
  if (!terms.length) return true;
  const text = norm(`${task.text}\n${task.brief ?? ''}`);
  return terms.every((term) => text.includes(term));
}

/** The rows the filters let through: stage, project, «Cuándo» and the search. */
export function filterForTable(tasks: readonly TaskView[], filters: TableFilters): TaskView[] {
  return tasks.filter((task) => {
    if (filters.stage !== 'all' && task.stage !== filters.stage) return false;
    if (filters.project === TABLE_NO_PROJECT) { if (task.project) return false; }
    else if (filters.project !== 'all' && task.project !== filters.project) return false;
    if (filters.when !== 'all' && task.group !== filters.when) return false;
    if (!matchesQuery(task, filters.query)) return false;
    return true;
  });
}

/** The newest activity first inside a stage or a project: where the person last put or moved it. */
const byActivity = (a: TaskView, b: TaskView): number => b.placedAt - a.placedAt || a.text.localeCompare(b.text);

/**
 * A title as the person's language reads it: capitals and accents do not decide, and a number
 * counts as one. A tie goes by stage and then by activity, as the other orders do.
 */
const byTitle = (lang: Lang) => {
  const collator = new Intl.Collator(lang, { sensitivity: 'base', numeric: true });
  return (a: TaskView, b: TaskView): number =>
    collator.compare(a.text, b.text) || stageRank(a.stage) - stageRank(b.stage) || byActivity(a, b);
};

/** Orders the tasks; a stage, a project or a title, with its newest first as the tie-break. */
export function orderTasks(tasks: readonly TaskView[], order: TableOrder, projectName: (path: string | null) => string, lang: Lang = 'es'): TaskView[] {
  const sorted = [...tasks];
  if (order === 'title') return sorted.sort(byTitle(lang));
  if (order === 'activity') return sorted.sort(byActivity);
  if (order === 'project') {
    // «Sin proyecto» goes after the named ones: it is a place of its own, not an empty name at the top.
    return sorted.sort((a, b) => {
      if (!a.project && b.project) return 1;
      if (a.project && !b.project) return -1;
      return projectName(a.project).localeCompare(projectName(b.project)) || stageRank(a.stage) - stageRank(b.stage) || byActivity(a, b);
    });
  }
  return sorted.sort((a, b) => stageRank(a.stage) - stageRank(b.stage) || byActivity(a, b));
}

/** One row as the table draws it: a main task, or a subtask indented under its main task. */
export interface TableRow {
  task: TaskView;
  /** 0 for a main task or a subtask whose main task is not on screen; 1 under its main task. */
  depth: 0 | 1;
  /** The main task a subtask belongs to, also when that one is not on screen. */
  parent: TaskView | null;
}

/** The two tables of Tareas: the open work, and the fold where the done tasks wait. */
export type TableSection = 'open' | 'done';

/**
 * The table a task belongs to, when the table is split: an open main task takes its subtasks with
 * it, done or not; a done main task takes its done ones to the fold; and an open subtask of a done
 * main task stays in the table, as a row of its own that names it.
 */
export function taskSection(task: TaskView, all: readonly TaskView[]): TableSection {
  const parent = task.parentId ? all.find((t) => t.id === task.parentId) : undefined;
  if (parent && parent.stage !== 'done' && parent.stage !== 'discarded') return 'open';
  return task.stage === 'done' ? 'done' : 'open';
}

/**
 * The rows of one table: main tasks in order, each expanded one followed by its subtasks. A subtask
 * whose main task the filters hide is a row of its own, and names it, so no work disappears. Closed,
 * a main task shows only itself; the «2/5» is its own control. With a section, only the tasks that
 * belong to that table are kept; without one, the list is drawn as it comes.
 */
export function tableRows(tasks: readonly TaskView[], all: readonly TaskView[], filters: TableFilters, order: TableOrder, expanded: ReadonlySet<string>, projectName: (path: string | null) => string, section?: TableSection, lang: Lang = 'es'): TableRow[] {
  const visible = filterForTable(tasks, filters).filter((task) => !section || taskSection(task, all) === section);
  const visibleIds = new Set(visible.map((task) => task.id));
  const byId = new Map(all.map((task) => [task.id, task]));
  const children = new Map<string, TaskView[]>();
  const mains: TaskView[] = [];
  for (const task of visible) {
    if (task.parentId && visibleIds.has(task.parentId)) {
      const list = children.get(task.parentId) ?? [];
      list.push(task);
      children.set(task.parentId, list);
    } else {
      mains.push(task);
    }
  }
  const rows: TableRow[] = [];
  for (const task of orderTasks(mains, order, projectName, lang)) {
    rows.push({ task, depth: 0, parent: task.parentId ? byId.get(task.parentId) ?? null : null });
    if (!task.isParent || !expanded.has(task.id)) continue;
    for (const child of orderTasks(children.get(task.id) ?? [], order, projectName, lang)) {
      rows.push({ task: child, depth: 1, parent: task });
    }
  }
  return rows;
}

/**
 * The main tasks a single control unfolds as a whole: the ones drawn with their own «2/5», also
 * when a filter hides every one of their subtasks (the row still says how many it has). A subtask
 * drawn as a row of its own is not one, and neither is a main task without subtasks.
 */
export function expandableTasks(rows: readonly TableRow[]): TaskView[] {
  const tasks: TaskView[] = [];
  for (const row of rows) {
    if (row.depth !== 0) continue;
    if (!row.task.isParent || (row.task.sliceCount ?? 0) <= 0) continue;
    tasks.push(row.task);
  }
  return tasks;
}

/**
 * The whole set at once: unfold every one when any is folded, else fold them all. With none, the
 * control is off and says «Expandir todas»: there is nothing it could fold.
 */
export function expandAllAction(tasks: readonly TaskView[], expanded: ReadonlySet<string>): 'expand' | 'collapse' {
  if (!tasks.length) return 'expand';
  return tasks.some((task) => !expanded.has(task.id)) ? 'expand' : 'collapse';
}

/**
 * The project filter that applies: a saved one only when the select offers it (a project some task
 * names, or «Sin proyecto» when there is one), else every project. A project with no tasks or no
 * longer registered shows every task without being written back to ui.json.
 */
export function projectFilterShown(filters: TableFilters, tasks: readonly TaskView[]): string {
  if (filters.project === 'all') return 'all';
  if (filters.project === TABLE_NO_PROJECT) return tasks.some((task) => !task.project) ? TABLE_NO_PROJECT : 'all';
  return tasks.some((task) => task.project === filters.project) ? filters.project : 'all';
}

/** The projects the filters can choose: the ones the tasks name, with their names. */
export function projectChoices(tasks: readonly TaskView[], projectName: (path: string | null) => string): { path: string; name: string }[] {
  const byPath = new Map<string, string>();
  for (const task of tasks) if (task.project) byPath.set(task.project, projectName(task.project));
  return [...byPath].map(([path, name]) => ({ path, name })).sort((a, b) => a.name.localeCompare(b.name) || a.path.localeCompare(b.path));
}

/** One filter that is on, as the chips above the table show it; the screen gives it its words. */
export type ActiveTableFilter =
  | { kind: 'stage'; value: OrderedTaskStage }
  | { kind: 'project'; value: string }
  | { kind: 'when'; value: Exclude<WhenFilter, 'all'> }
  | { kind: 'query'; value: string };

/**
 * The filters that are on, in the order the selectors have them: the stage, the project that applies
 * (a saved one the select does not offer is not on), «Cuándo» and the trimmed search. It is only a
 * summary: the selectors and the field remain the form that changes them.
 */
export function activeTableFilters(filters: TableFilters, tasks: readonly TaskView[]): ActiveTableFilter[] {
  const active: ActiveTableFilter[] = [];
  if (filters.stage !== 'all') active.push({ kind: 'stage', value: filters.stage });
  const project = projectFilterShown(filters, tasks);
  if (project !== 'all') active.push({ kind: 'project', value: project });
  if (filters.when !== 'all') active.push({ kind: 'when', value: filters.when });
  const query = filters.query.trim();
  if (query) active.push({ kind: 'query', value: query });
  return active;
}
