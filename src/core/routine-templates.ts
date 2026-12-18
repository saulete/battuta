import type { AssistantId } from '../shared/assistants.ts';
import { ROUTINE_TEMPLATES, templateOf, templateSchedule } from '../kit/routines.ts';
import { KIT_LAYER } from '../shared/recipes.ts';
import { NEW_ROUTINE_NOTIFY, type Routine, type Routines } from './routines.ts';
import type { RoutineRecipeRef, RoutineTemplateView } from '../shared/api.ts';

/**
 * «Incluidas en Battuta» in Rutinas: a template becomes a routine only with «Crear» on
 * its form, with the project, the time and the recipe's values the person chose. Its runs launch the
 * kit's recipe (or the person's copy of it). No model and no mode only Claude has: each run uses the
 * default model of the moment, whichever assistant serves it (`template` on the routine), and
 * «Aceptar ediciones», so it can write its document without anybody there to say yes.
 */

export class TemplateError extends Error {
  readonly status: number;
  constructor(code: string, status: number) {
    super(code);
    this.status = status;
  }
}

export interface TemplateUseDeps {
  routines: Pick<Routines, 'add'>;
  /** A folder that is one of the person's projects in Battuta, there and not taken out. */
  isProject: (path: string) => Promise<boolean>;
  /** In or under a forbidden place, or its repository's main folder is (spec 6). */
  placeForbidden: (path: string) => Promise<boolean>;
  /** The recipe and its values as a run would check them; null when a run can start. */
  check: (ref: RoutineRecipeRef, projectPath: string) => Promise<{ error: string; missing?: string[] } | null>;
  /** «Hacer mi copia»: the kit's recipe into «Tuya»; `exists` when the person already has one by that name. */
  copyToOwn: (name: string) => Promise<'made' | 'exists'>;
  /** The layer of «Tuya». */
  ownLayer: string;
  /** The assistant a new routine runs with: the first one ready; Claude Code without it. */
  assistant?: () => AssistantId;
  /** Why that assistant cannot run a template (no model of its own to pick): null when it can. */
  fits?: (assistant: AssistantId) => string | null;
  /** The routine's name: the template's title in the language of now. */
  title: (id: string) => string;
}

export interface TemplateUse { projectPath: string; time: string; values?: Record<string, string>; own?: boolean }

/** What Rutinas lists: every template, at the time its form starts with. */
export function templatesView(): RoutineTemplateView[] {
  return ROUTINE_TEMPLATES.map((t) => ({ id: t.id, recipe: t.recipe, time: t.time, schedule: templateSchedule(t, t.time)! }));
}

/** «Crear» on a template's form: the routine, and whether an own copy that was already there is what it uses. */
export async function useTemplate(d: TemplateUseDeps, id: string, x: TemplateUse): Promise<{ routine: Routine; reused: boolean }> {
  const t = templateOf(id);
  if (!t) throw new TemplateError('not-found', 404);
  const schedule = templateSchedule(t, x.time);
  if (!schedule) throw new TemplateError('bad-time', 400);
  // Never a routine in a forbidden place, nor in a folder that is not one of the person's projects.
  if (await d.placeForbidden(x.projectPath)) throw new TemplateError('forbidden', 400);
  if (!(await d.isProject(x.projectPath))) throw new TemplateError('not-a-project', 400);
  const values = Object.fromEntries(Object.entries(x.values ?? {}).map(([k, v]) => [k, v.trim()]).filter(([, v]) => v));
  const refuse = (problem: { error: string; missing?: string[] }): never => {
    throw new TemplateError(problem.missing?.length ? `${problem.error}: ${problem.missing.join(', ')}` : problem.error, problem.error === 'recipe-unknown' ? 404 : 400);
  };
  const fill = Object.keys(values).length ? { values } : {};
  // The values against the kit's form first: «Hacer mi copia» copies nothing for a form that is refused.
  const kit = await d.check({ layer: KIT_LAYER, name: t.recipe, ...fill }, x.projectPath);
  // A skill of «Tuya» that takes the kit's name is said as such below, once the copy is asked for.
  if (kit && !(x.own && kit.error === 'recipe-name-taken')) refuse(kit);
  // With the first assistant ready: another one than Claude Code is written; Claude Code, as before.
  const assistant = d.assistant?.();
  // OpenCode with no free models (only a provider with a key): a template has no model to give it.
  if (assistant && assistant !== 'claude-code' && d.fits?.(assistant)) throw new TemplateError('assistant-model', 409);
  let reused = false;
  if (x.own) reused = (await d.copyToOwn(t.recipe)) === 'exists';
  const recipe: RoutineRecipeRef = { layer: x.own ? d.ownLayer : KIT_LAYER, name: t.recipe, ...fill };
  const problem = x.own ? await d.check(recipe, x.projectPath) : null;
  if (problem) {
    // A skill of «Tuya» with the recipe's name that is not a recipe: never run with form values.
    if (reused && problem.error === 'recipe-unknown') throw new TemplateError('name-taken', 409);
    refuse(problem);
  }
  const routine = await d.routines.add({
    name: d.title(t.id), projectPath: x.projectPath, kind: 'ai', schedule, missed: 'once', notify: NEW_ROUTINE_NOTIFY,
    permissionMode: 'acceptEdits', where: 'main', recipe, template: t.id, ...(assistant && assistant !== 'claude-code' ? { assistant } : {}),
  }).catch((e: unknown) => { throw e instanceof Error && e.message === 'forbidden' ? new TemplateError('forbidden', 400) : e; });
  return { routine, reused };
}
