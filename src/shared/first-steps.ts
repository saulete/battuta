/**
 * «Primeros pasos» (spec 6): the tasks a new install leaves in Mi Espacio. Their ids are the
 * catalog's, so Tareas and the Bandeja name the same step without matching its words.
 */
export const FIRST_STEP_IDS = ['config', 'assistant', 'mail', 'notifications', 'project', 'routine', 'recipe'] as const;
export type FirstStepId = (typeof FIRST_STEP_IDS)[number];

/** The four steps the person sees: the configuration, with its subtasks under it, and three more. */
export const FIRST_STEP_TOP_LEVEL = ['config', 'project', 'routine', 'recipe'] as const;
export type FirstStepTopLevelId = (typeof FIRST_STEP_TOP_LEVEL)[number];

/** The task id each step keeps in Tareas: long enough for the store, and without its words. */
export const FIRST_STEP_TASK_IDS: Record<FirstStepId, string> = {
  config: 'first-step-config',
  assistant: 'first-step-assistant',
  mail: 'first-step-mail',
  notifications: 'first-step-notifications',
  project: 'first-step-project',
  routine: 'first-step-routine',
  recipe: 'first-step-recipe',
};
