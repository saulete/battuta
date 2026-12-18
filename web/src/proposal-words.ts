import type { Key } from '../../src/shared/i18n/t.ts';
import type { PieceMissing, RoutineMissing } from '../../src/shared/proposal-staleness.ts';

/** The words of what a proposal still lacks, the ones its own card already uses for each field. */
export const ROUTINE_FIELD: Record<RoutineMissing, Key> = {
  kind: 'routines.proposal.kind',
  name: 'routines.proposal.nameLabel',
  schedule: 'routines.when',
  prompt: 'routines.what',
  command: 'routines.proposal.command',
  notify: 'routines.notify',
  missed: 'routines.missed',
  model: 'routines.modelPerms',
  effort: 'routines.modelPerms',
  permissionMode: 'routines.perms',
  where: 'routines.where',
  assistant: 'routines.modelPerms',
  recipe: 'recipes.run.recipe',
};

export const PIECE_FIELD: Record<PieceMissing, Key> = {
  title: 'recipes.editor.title',
  description: 'automate.canvas.description',
  instructions: 'automate.canvas.instructions',
  fields: 'recipes.proposal.fields',
  needsFiles: 'recipes.editor.needsFiles',
};
