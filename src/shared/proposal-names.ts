import { nameFrom } from './session-name.ts';
import { recipeTitle } from './recipes.ts';
import type { SessionDraft, SkillDraft } from './api.ts';

/**
 * How a proposal is named, the same on its card, in «Pedir de nuevo», in «Preparando el reinicio»
 * and in the message that resumes the session after a restart.
 */
/** A session's: the proposed name, else from its first message (as a new session). */
export const sessionProposalName = (draft: Pick<SessionDraft, 'name' | 'prompt'>): string => draft.name ?? nameFrom(draft.prompt);

/** A skill's, as it is invoked; a recipe's, by its title. */
export const skillProposalName = (draft: Pick<SkillDraft, 'name' | 'recipe'>): string =>
  draft.recipe ? recipeTitle(draft.name, draft.recipe.title) : `/battuta:${draft.name}`;
