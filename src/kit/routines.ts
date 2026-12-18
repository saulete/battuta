/**
 * The routine templates of the Office kit: each one is a recipe of the kit plus how
 * often it runs. Data only: their titles and lines are in the language chunks
 * (`src/shared/i18n/messages/{es,en}/`, `routines.templates.<id>`), their instructions in the recipe
 * itself, so «Hacer mi copia» copies them whole. The same for every person and read-only; the
 * routines made from them are each person's.
 */

export const TEMPLATE_IDS = ['morning-summary', 'weekly-report', 'due-dates', 'new-documents'] as const;
export type TemplateId = (typeof TEMPLATE_IDS)[number];

export interface RoutineTemplate {
  id: TemplateId;
  /** The kit recipe each run launches (`src/kit/recipes/<lang>/<recipe>`). */
  recipe: string;
  /** The cron's day of the week: every day (`*`) or Mondays (`1`). */
  days: '*' | '1';
  /** The time the form starts with, `HH:MM`. */
  time: string;
}

export const ROUTINE_TEMPLATES: readonly RoutineTemplate[] = [
  { id: 'morning-summary', recipe: 'kit-morning-summary', days: '*', time: '08:00' },
  { id: 'weekly-report', recipe: 'kit-weekly-report', days: '1', time: '09:00' },
  { id: 'due-dates', recipe: 'kit-due-dates', days: '1', time: '08:30' },
  // Every day until a folder can start a routine by itself.
  { id: 'new-documents', recipe: 'kit-new-documents', days: '*', time: '09:00' },
];

export const templateOf = (id: string): RoutineTemplate | undefined => ROUTINE_TEMPLATES.find((t) => t.id === id);

/** A time of the form, `HH:MM` in 24 hours. */
export const TIME = /^([01]\d|2[0-3]):([0-5]\d)$/;

/** The routine's schedule at `time`; null when the time is not one. */
export function templateSchedule(t: Pick<RoutineTemplate, 'days'>, time: string): string | null {
  const m = TIME.exec(time);
  if (!m) return null;
  return `${Number(m[2])} ${Number(m[1])} * * ${t.days}`;
}
