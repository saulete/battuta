import type { Key } from '../../shared/i18n/t.ts';
import type { ProfileId } from '../../shared/modules.ts';
import type { FirstStepId } from '../../shared/first-steps.ts';

export type { FirstStepId } from '../../shared/first-steps.ts';

/** The tasks left in Mi Espacio the first time, by the name the tests and the claim use. */

/** One task of «Primeros pasos»: its words, and the parent when it is a subtask of «Configura Battuta». */
export interface FirstStepTask {
  id: FirstStepId;
  /** The one-line title. */
  title: string;
  /** What the person reads in the task, and what the session receives when it starts. */
  brief: string;
  /** The feature it is a slice of. */
  parent?: 'config';
}

export interface FirstStepCatalogDeps {
  profile: ProfileId;
  /** Whether a module is on now: mail, routines and recipes decide which tasks make sense. */
  on: (id: string) => boolean;
  t: (key: Key) => string;
}

/**
 * The tasks «Primeros pasos» says, in the language and with the profile's words. A task that only
 * teaches a module is left out when that module is off; the configuration's subtasks follow the same
 * rule, so a person without Correo never sees a step to connect it.
 */
export function firstStepCatalog(d: FirstStepCatalogDeps): FirstStepTask[] {
  const office = d.profile === 'office';
  const doItYourself = `\n\n${d.t('tasks.firstSteps.doItYourself')}`;
  const list: FirstStepTask[] = [
    { id: 'config', title: d.t('tasks.firstSteps.config.title'), brief: d.t('tasks.firstSteps.config.brief') },
    {
      id: 'assistant',
      parent: 'config',
      title: d.t('tasks.firstSteps.assistant.title'),
      brief: `${d.t(office ? 'tasks.firstSteps.assistant.brief.office' : 'tasks.firstSteps.assistant.brief.development')}${doItYourself}`,
    },
  ];
  if (d.on('mail')) {
    list.push({ id: 'mail', parent: 'config', title: d.t('tasks.firstSteps.mail.title'), brief: `${d.t('tasks.firstSteps.mail.brief')}${doItYourself}` });
  }
  list.push({
    id: 'notifications',
    parent: 'config',
    title: d.t(office ? 'tasks.firstSteps.notifications.title.office' : 'tasks.firstSteps.notifications.title.development'),
    brief: `${d.t(office ? 'tasks.firstSteps.notifications.brief.office' : 'tasks.firstSteps.notifications.brief.development')}${doItYourself}`,
  });
  list.push({
    id: 'project',
    title: d.t('tasks.firstSteps.project.title'),
    brief: `${d.t(office ? 'tasks.firstSteps.project.brief.office' : 'tasks.firstSteps.project.brief.development')}${doItYourself}`,
  });
  if (d.on('routines')) {
    list.push({
      id: 'routine',
      title: d.t('tasks.firstSteps.routine.title'),
      brief: d.t(office ? 'tasks.firstSteps.routine.brief.office' : 'tasks.firstSteps.routine.brief.development'),
    });
  }
  if (d.on('recipes')) {
    list.push({
      id: 'recipe',
      title: d.t('tasks.firstSteps.recipe.title'),
      brief: d.t(office ? 'tasks.firstSteps.recipe.brief.office' : 'tasks.firstSteps.recipe.brief.development'),
    });
  }
  return list;
}
