import { signal } from '@preact/signals';
import { defaultTasksTableFilters, type TaskProposalView, type TaskView, type TasksView } from '../../src/shared/tasks.ts';
import { api } from './api.ts';
import { appState, go, route, routeId } from './store.ts';
import { defaultTableFilters, type TableFilters, type TableOrder } from './screens/task-table.ts';
import type { WhenFilter } from './screens/task-board.ts';

/** Bumped by the `tasks` event: the person's tasks changed in another tab or device, read them again. */
export const tasksLive = signal<number>(0);

/** The person's tasks as Te toca and the rail read them; null until the first read. */
export const tasksModel = signal<TasksView | null>(null);

/** Tests a session proposed and the person has not answered yet; null until the first read. */
export const taskProposals = signal<TaskProposalView[] | null>(null);

/**
 * Tareas' list as it was left: filters, order, folds, the draft and where the list was scrolled.
 * The task page is another page and the list is unmounted, so what the screen kept in its own state
 * lives here, across a navigation (not across a reload, as before).
 */
export const taskList = {
  filters: signal<TableFilters>(defaultTableFilters()),
  order: signal<TableOrder>('stage'),
  showDiscarded: signal(false),
  showDone: signal(false),
  /** The search whose old matches fold is open; a new search starts closed, a task page keeps it. */
  openOld: signal<string | null>(null),
  expanded: signal<Set<string>>(new Set()),
  draft: signal(''),
  createProject: signal<string | null>(null),
  when: signal<WhenFilter>('all'),
  /** A link that asks for the table (the cover's steps): the next mount opens it, then clears it. */
  openTable: signal(false),
  scrollTop: 0,
};

/** The saved filters and order are read once per visit: navigating to a task and back keeps the
 * list as it is, and a reload reads ui.json again. */
let prefsLoaded = false;

/**
 * Opens the list where this person left it: the table's filters and order saved in ui.json. The
 * search is not there (it belongs to the visit); a project that is gone goes back to every project
 * (TasksScreen checks it once the projects are known).
 */
export function loadTaskListPrefs(): void {
  if (prefsLoaded) return;
  prefsLoaded = true;
  const saved = appState.value?.ui.tasks;
  taskList.filters.value = { ...(saved?.filters ?? defaultTasksTableFilters()), query: '' };
  taskList.order.value = saved?.order ?? 'stage';
}

/** Saves where the Tareas list is, before a route change takes it away. Only while the list is on
 * screen: the task page's own scroll must never overwrite it. */
export function rememberTaskListScroll(): void {
  if (route.value !== 'tasks' || routeId.value || typeof document === 'undefined') return;
  const panel = document.querySelector<HTMLElement>('main .screen');
  if (panel) taskList.scrollTop = panel.scrollTop;
}

/** Back to a fresh list. Tests start from it; the app keeps the person's state for the visit. */
export function resetTaskList(): void {
  taskList.filters.value = defaultTableFilters();
  taskList.order.value = 'stage';
  taskList.showDiscarded.value = false;
  taskList.showDone.value = false;
  taskList.openOld.value = null;
  taskList.expanded.value = new Set();
  taskList.draft.value = '';
  taskList.createProject.value = null;
  taskList.when.value = 'all';
  taskList.openTable.value = false;
  taskList.scrollTop = 0;
  focusTaskTitle = false;
  prefsLoaded = false;
}

let loading: Promise<void> | null = null;
let loadingProposals: Promise<void> | null = null;

/** Reads them again; a failure leaves the last view (a screen says why on its own). */
export function loadTasksModel(): Promise<void> {
  loading ??= api.tasks().then(
    (v) => { tasksModel.value = v; },
    () => {},
  ).finally(() => { loading = null; });
  return loading;
}

/** Reads the waiting proposals; a failure leaves the last list. */
export function loadTaskProposals(): Promise<void> {
  loadingProposals ??= api.taskProposals().then(
    (v) => { taskProposals.value = v; },
    () => {},
  ).finally(() => { loadingProposals = null; });
  return loadingProposals;
}

/** One move of the task's loop, as its panel and Te toca's card call it. */
export type TaskAction = () => Promise<TaskView>;

/** The next task page takes the title's focus: it was opened from inside the app, not by a reload. */
let focusTaskTitle = false;
export const takeTaskTitleFocus = (): boolean => {
  const take = focusTaskTitle;
  focusTaskTitle = false;
  return take;
};

/** The entry this screen pushed from the list: closing it goes back to the list, not to a copy. */
const TASK_ENTRY = 'battutaTaskEntry';
const isTaskEntry = () => !!(history.state as { [TASK_ENTRY]?: boolean } | null)?.[TASK_ENTRY];

/**
 * Opens a task in Tareas (spec 6). It is the only door: the address names it (`#/tasks/<id>`), so a
 * reload, a link and «atrás» open it. `fromList`: it was pushed over the list, and closing goes back
 * to it instead of leaving a second list in the history. `replace`: another task in the panel (its
 * main task, a subtask), one place and not a step per link.
 */
export const openTask = (id: string, opts: { fromList?: boolean; replace?: boolean } = {}): void => {
  // The list is about to be replaced by the page: its scroll is saved before the address moves.
  rememberTaskListScroll();
  // Arriving from the application: the page's title takes the focus, and a reader hears it. A
  // reload or a direct link never passes through here: the focus stays where the browser puts it.
  focusTaskTitle = true;
  go('tasks', id, undefined, undefined, { replace: opts.replace });
  if (!opts.fromList || opts.replace) return;
  try {
    history.replaceState({ ...(history.state ?? {}), [TASK_ENTRY]: true }, '', location.href);
  } catch { /* an address it will not take: closing replaces the entry */ }
};

/** Closes the page: back to the list it was pushed from, or the list in the same entry. Returns
 * whether it went back through the history, so a link can let that happen instead of navigating. */
export const closeTask = (): boolean => {
  if (isTaskEntry()) {
    history.back();
    return true;
  }
  go('tasks', undefined, undefined, undefined, { replace: true });
  return false;
};
