import type { Key } from '../../../src/shared/i18n/t.ts';

/**
 * A code the server refuses with, in the words of the screen (the routine builder's routes). The
 * caller says what a code it does not know should read like: a message and a save fail differently.
 * It also needs to know whether a worktree was asked for, which is the only reason a
 * `module_disabled` speaks of worktrees.
 */
export function refusal(code: string, o: { fallback?: Key; worktree?: boolean; module?: string; notFound?: Key } = {}): Key {
  if (code === 'not-a-project') return 'routines.new.errNotProject';
  if (code === 'recipe-layer') return 'routines.new.errRecipeLayer';
  if (code === 'no-assistant') return 'routines.new.errNoAssistant';
  if (code === 'forbidden') return 'projects.forbidden';
  if (code === 'builder-busy') return 'builder.routine.locked';
  if (code === 'proposal-gone') return 'builder.change.proposalGone';
  // A script's trial: one that sends something is never tried; one with no order applied has nothing to try.
  if (code === 'trial-sends') return 'builder.trySends';
  if (code === 'trial-no-command') return 'builder.tryNoCommand';
  if (code === 'repo-untrusted') return 'builder.tryRepoUntrusted';
  if (code === 'invalid') return 'routines.new.invalid';
  if (code === 'recipe-cannot-launch') return 'recipes.run.cannot';
  if (code === 'recipe-name-taken') return 'recipes.run.nameTaken';
  if (code === 'bad-folder') return 'routines.new.errNotProject';
  if (code === 'no-prompt' || code === 'empty-prompt') return 'routines.new.errPrompt';
  if (code === 'already-saved') return 'routines.editForm.alreadySaved';
  if (code === 'editing') return 'routines.settings.locked';
  if (code === 'flow-moves') return 'routines.settings.flowMoves';
  if (code === 'not-found') return o.notFound ?? o.fallback ?? 'routines.editForm.failed';
  if (code === 'exists') return 'recipes.editor.err.exists';
  if (code === 'changed') return 'recipes.editor.err.changed';
  if (code === 'duplicate-title') return 'recipes.editor.err.duplicateTitle';
  if (code === 'bad-name') return 'recipes.editor.err.badName';
  if (code === 'kit-name') return 'recipes.editor.err.kitName';
  if (code === 'no-description') return 'recipes.editor.err.noDescription';
  if (code === 'long-description') return 'recipes.editor.err.longDescription';
  if (code === 'empty-instructions') return 'recipes.editor.err.emptyInstructions';
  if (code === 'too-long') return 'recipes.editor.err.tooLong';
  if (code === 'too-many-fields') return 'recipes.editor.err.tooManyFields';
  if (code === 'bad-field-title') return 'recipes.editor.err.badFieldTitle';
  if (code === 'bad-options') return 'recipes.editor.err.badOptions';
  if (code === 'long-title') return 'recipes.editor.err.longTitle';
  if (code === 'form-unsupported') return 'recipes.editor.err.formUnsupported';
  if (code === 'linked') return 'recipes.editor.err.linked';
  if (code.includes('bypass-off')) return 'routines.proposal.bypassOff';
  if (code.includes('assistant-model')) return 'routines.proposal.assistantModel';
  if (code.includes('assistant-off')) return 'routines.proposal.assistantOff';
  if (code.includes('not-a-repo')) return 'routines.proposal.notRepo';
  if (code.includes('module_disabled')) {
    if (o.module === 'worktrees' || o.worktree) return 'routines.editForm.worktreesOff';
    if (o.module === 'recipes') return 'recipes.run.off';
    if (o.module === 'library' || o.module === 'skills') return 'library.proposal.moduleOff';
  }
  if (code.startsWith('recipe-missing')) return 'routines.new.errRecipeMissing';
  if (code.startsWith('recipe-unknown')) return 'recipes.run.unknown';
  return o.fallback ?? 'routines.editForm.failed';
}

/** The module a `module_disabled` names, for `refusal` to say which one is off. */
export const moduleOf = (error: unknown): string | undefined => {
  const body = (error as { body?: unknown } | null | undefined)?.body;
  const module = body && typeof body === 'object' ? (body as { module?: unknown }).module : undefined;
  return typeof module === 'string' ? module : undefined;
};

/** A refusal's detail without the code in front of a recipe's missing data (`recipe-missing: Cliente`). */
export const refusalDetail = (code: string): string => code.replace(/^recipe-missing:\s*/, '');
