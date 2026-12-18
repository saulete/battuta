import type { FirstStepTask } from './catalog.ts';
import { FIRST_STEP_TASK_IDS } from '../../shared/first-steps.ts';

/** A task of the person's, with the id and parent the guide needs to leave them in display order. */
export type FirstStepsAdd = (
  text: string,
  o: { id?: string; project: string; brief: string },
) => Promise<unknown>;

/** A subtask of a task made here: its parent may be inserted after it, so only its id is needed. */
export type FirstStepsAddSlice = (
  parentId: string,
  text: string,
  o: { id?: string; project: string; brief: string },
) => Promise<unknown>;

/**
 * Leaves the tasks in Mi Espacio. Tareas lists the newest first, so they are created from the last
 * one to the first: the configuration's parent is written last, after its subtasks, and the list
 * reads «Configura Battuta», its three steps, the project, the routine and the recipe. Each task
 * keeps the catalog's id, so the page can find the first steps without matching their words. The
 * parent's id is known before it exists; nothing reads the list until this returns.
 */
export async function createFirstSteps(
  add: FirstStepsAdd,
  addSlice: FirstStepsAddSlice,
  project: string,
  list: readonly FirstStepTask[],
  log: (e: unknown) => void,
): Promise<void> {
  for (const item of [...list].reverse()) {
    try {
      const o = { id: FIRST_STEP_TASK_IDS[item.id], project, brief: item.brief };
      if (item.parent) await addSlice(FIRST_STEP_TASK_IDS[item.parent], item.title, o);
      else await add(item.title, o);
    } catch (e) {
      log(e);
    }
  }
}
