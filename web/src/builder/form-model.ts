import { choiceOf } from '../models.ts';
import { recipesView } from '../recipes.ts';
import type { RecipeView, RoutineMode } from '../../../src/shared/api.ts';
import { savedAssistant, type AssistantId } from '../../../src/shared/assistants.ts';

/**
 * The assistant a routine's form runs with, as the server takes it: the one chosen there while it is
 * ready; else, for a change of a saved routine (`changes`), that routine's own (Claude Code for one
 * saved without), never another; else the first ready. Undefined: a new one with none ready.
 */
export function formAssistant(chosen: AssistantId | null | undefined, ready: readonly AssistantId[], changes?: { assistant?: AssistantId | undefined }): AssistantId | undefined {
  if (chosen && ready.includes(chosen)) return chosen;
  return changes ? savedAssistant(changes.assistant) : ready[0];
}

/** The fields of the form that can be marked as changed by the assistant (phase 1: routines). */
export type RoutineFormField =
  | 'projectPath' | 'name' | 'kind' | 'prompt' | 'recipe' | 'values' | 'attachments' | 'indications'
  | 'command' | 'schedule' | 'notify' | 'missed' | 'model' | 'effort' | 'permissionMode' | 'where' | 'assistant';

/**
 * What the form shows and changes: the draft «Nueva rutina» keeps, plus a script's order only so it
 * can be read (the server never takes it from here) and how it was tried, when a proposal says.
 */
export interface RoutineFormDraft {
  projectPath: string;
  name: string;
  kind: 'text' | 'recipe' | 'script';
  prompt: string;
  /** `${layer}\u0000${name}` of the chosen recipe, or ''. */
  recipe: string;
  values: Record<string, string>;
  attachments: { path: string; folder: boolean }[];
  indications: string;
  schedule: string;
  notify: 'problems' | 'files' | 'always';
  missed: 'once' | 'skip';
  model: string | null;
  effort: string | null;
  permissionMode: string | null;
  where: 'main' | 'worktree';
  assistant: 'claude-code' | 'opencode' | null;
  /** A script: its order, read only here. */
  command?: string[];
  /** A script: what its trial run did, or that it sends something and was not run. */
  tested?: string;
  sends?: boolean;
}

/** What the form hands back: what a person can change here (a script's order never is). */
export type RoutineFormChange = Partial<Omit<RoutineFormDraft, 'kind' | 'command' | 'tested' | 'sends'>> & { kind?: 'text' | 'recipe' };

const SEP = '\u0000';
export const recipeKeyOf = (r: Pick<RecipeView, 'layer' | 'name'>) => `${r.layer}${SEP}${r.name}`;
/** The recipes a routine may run from the page: «Tuya»'s and the included ones (never a project's). */
export const offeredRecipes = (): RecipeView[] =>
  (recipesView.value?.recipes ?? []).filter((r) => (r.layerKind === 'library' || r.layerKind === 'builtin') && r.enabled && r.canLaunch && !(r.layerKind === 'builtin' && r.replaced === 'copy'));
/**
 * The recipe the draft names, from the ones offered here. Named without its layer (a proposal or a
 * form that says only its name), as the server resolves it: the person's own first, then the included one.
 */
export const recipeOfDraft = (draft: Pick<RoutineFormDraft, 'recipe'>, list: RecipeView[] = offeredRecipes()): RecipeView | undefined => {
  const exact = list.find((r) => recipeKeyOf(r) === draft.recipe);
  if (exact || !draft.recipe.startsWith(SEP)) return exact;
  const name = draft.recipe.slice(SEP.length);
  return list.find((r) => r.name === name && r.layerKind === 'library') ?? list.find((r) => r.name === name && r.layerKind === 'builtin');
};

/** Auto if the model and the plan allow it, else Manual (spec 6), as the server decides at «Crear». */
export const defaultRoutineMode = (model: string | null): RoutineMode => (choiceOf(model)?.auto ? 'auto' : 'default');
