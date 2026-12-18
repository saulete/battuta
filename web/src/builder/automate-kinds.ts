import { go } from '../store.ts';
import { isOn } from '../modules.ts';
import type { AutomationKind } from '../../../src/shared/api.ts';
import type { Key } from '../../../src/shared/i18n/t.ts';
import type { IconName } from '../design/Icon.tsx';

/**
 * What the three kinds of «Automatizar» share wherever they are offered (the tab, the box's menu,
 * the header's «…», the marks of what a session made): one place, so they never say it differently.
 */

/** «Rutina nueva», «Receta nueva», «Skill nueva». */
export const NEW_WORD: Record<AutomationKind, Key> = { routine: 'session.automateNew', recipe: 'session.automateNewRecipe', skill: 'session.automateNewSkill' };
/** What each «nueva» says under it in a menu (none spends a turn). */
export const NEW_NOTE: Record<AutomationKind, Key> = { routine: 'session.automateNewNote', recipe: 'session.automateNewNote', skill: 'session.automateNewNote' };
/** The tab's line under each «nueva»: what it is, in plain words. */
export const NEW_LINE: Record<AutomationKind, Key> = { routine: 'builder.automate.newLine', recipe: 'builder.automate.newRecipeLine', skill: 'builder.automate.newSkillLine' };
/** The icon each kind is shown with (the bar's own: Rutinas, Recetas, Skills). */
export const KIND_ICON: Record<AutomationKind, IconName> = { routine: 'automate', recipe: 'recipes', skill: 'book' };

/**
 * Opens what a session made: a routine in Rutinas; a recipe in Recetas (with Recetas on, else in
 * Skills, where it is kept); a skill in Skills.
 */
export function openCreation(c: { kind: AutomationKind; id: string }): void {
  if (c.kind === 'routine') { go('routines', `r-${c.id}`); return; }
  if (c.kind === 'recipe' && isOn('recipes')) { go('recipes', c.id); return; }
  go('library', c.id);
}
