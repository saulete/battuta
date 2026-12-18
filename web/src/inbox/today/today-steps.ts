import { useEffect } from 'preact/hooks';
import type { ProjectView } from '../../../../src/shared/api.ts';
import type { Key } from '../../../../src/shared/i18n/t.ts';
import type { TaskView, TasksView } from '../../../../src/shared/tasks.ts';
import { FIRST_STEP_IDS, FIRST_STEP_TOP_LEVEL, FIRST_STEP_TASK_IDS, type FirstStepId, type FirstStepTopLevelId } from '../../../../src/shared/first-steps.ts';
import { projects } from '../../sessions.ts';
import { loadTaskListPrefs, loadTasksModel, taskList, tasksLive, tasksModel } from '../../tasks.ts';
import { go } from '../../store.ts';

/** The one-line description of each step, with the words of the first-step catalog. */
export const FIRST_STEP_LINE: Record<FirstStepId, Key> = {
  config: 'inbox.today.firstSteps.line.config',
  assistant: 'inbox.today.firstSteps.line.assistant',
  mail: 'inbox.today.firstSteps.line.mail',
  notifications: 'inbox.today.firstSteps.line.notifications',
  project: 'inbox.today.firstSteps.line.project',
  routine: 'inbox.today.firstSteps.line.routine',
  recipe: 'inbox.today.firstSteps.line.recipe',
};

/** The next first step, with the id that names its line, and the task Tareas knows. */
export interface TodayFirstStep {
  id: FirstStepId;
  task: TaskView;
}

export interface TodayFirstSteps {
  /** The Mi Espacio the tasks belong to. */
  space: ProjectView;
  /** The four steps that can be read: done over the ones that still exist in the space. */
  done: number;
  total: number;
  /** The first one still open, whether it is the configuration or one of its subtasks. */
  next: TodayFirstStep;
}

/** One task of each first step, from the three lists Tareas sends. */
function firstStepsIn(tasks: TasksView, space: ProjectView): Map<string, TaskView> {
  const byId = new Map<string, TaskView>();
  for (const task of [...tasks.open, ...tasks.done, ...(tasks.discarded ?? [])]) {
    if (task.project !== space.path || byId.has(task.id)) continue;
    const step = FIRST_STEP_IDS.find((id) => FIRST_STEP_TASK_IDS[id] === task.id);
    if (!step) continue;
    byId.set(step, task);
  }
  return byId;
}

/** Whether a step is done: the task is done and, for the configuration, its open subtasks too. */
function stepDone(id: FirstStepTopLevelId, byId: ReadonlyMap<string, TaskView>): boolean {
  const task = byId.get(id);
  if (!task || task.stage !== 'done') return false;
  if (id !== 'config') return true;
  return ['assistant', 'mail', 'notifications'].every((child) => {
    const step = byId.get(child);
    return !step || step.stage === 'done' || step.stage === 'discarded';
  });
}

/**
 * «Primeros pasos» in the cover: the four steps left in Mi Espacio, their progress and the first one
 * still open. The ids are the catalog's, so a task renamed by the person is still its step; without
 * any of those tasks (another install, or all of them gone) there is no block.
 */
export function todayFirstSteps(): TodayFirstSteps | null {
  const space = projects.value.find((p) => p.space === true && p.exists && !p.hidden);
  const tasks = tasksModel.value;
  if (!space || !tasks) return null;
  const byId = firstStepsIn(tasks, space);
  const top = FIRST_STEP_TOP_LEVEL.flatMap((id) => (byId.has(id) ? [id] : []));
  if (!top.length) return null;
  const next = FIRST_STEP_IDS.flatMap((id): TodayFirstStep[] => {
    const task = byId.get(id);
    return task && task.stage !== 'done' && task.stage !== 'discarded' ? [{ id, task }] : [];
  })[0];
  if (!next) return null;
  return {
    space,
    done: top.filter((id) => stepDone(id, byId)).length,
    total: top.length,
    next,
  };
}

/** Reads the tasks again when this tab hears that one changed; once at first sight if the page has not. */
export function useTodayFirstSteps(): void {
  const live = tasksLive.value;
  useEffect(() => {
    if (live > 0 || tasksModel.value === null) void loadTasksModel();
  }, [live]);
}

/** «Ver los pasos» and the phone's part: Tareas, its table filtered by Mi Espacio. */
export function openFirstSteps(projectPath: string): void {
  loadTaskListPrefs();
  taskList.filters.value = { ...taskList.filters.value, project: projectPath, stage: 'all', when: 'all', query: '' };
  taskList.openTable.value = true;
  go('tasks');
}
