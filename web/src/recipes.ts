import { signal, computed, effect } from '@preact/signals';
import { api, ApiError } from './api.ts';
import { go, t } from './store.ts';
import { demoView } from './demo-project.ts';
import { libraryTick } from './library.ts';
import { routinesView } from './routines.ts';
import type { RecipesView, RecipeView, RoutineRecipeRef, RunView } from '../../src/shared/api.ts';
import type { Picked } from './components/RecipeForm.tsx';

/** A routine's recipe as this page reads it: its attachments always with their kind. */
export type RecipeRefView = Omit<RoutineRecipeRef, 'attachments'> & { attachments?: Picked[] };
import type { Key } from '../../src/shared/i18n/t.ts';

/** Recetas: the last view read, shared by the screen, Nueva sesión's row and the routine cards. */
export const recipesView = signal<RecipesView | null>(null);

let reading: Promise<void> | null = null;
export function loadRecipes(): Promise<void> {
  reading ??= api.recipes.view().then((v) => { recipesView.value = v; }).finally(() => { reading = null; });
  return reading;
}
// Recipes are skills of the Library: what changes it changes them. Only once someone has looked.
effect(() => { if (libraryTick.value > 0 && recipesView.peek()) void loadRecipes().catch(() => {}); });

/** The project a launch from Nueva sesión or a project's box takes to Recetas (its path). */
export const recipeProject = signal<string | null>(null);

/**
 * What a recipe's form opens with, once («Prueba esto»): its fields and the project's files
 * already attached. Taken by the form of that recipe and cleared; the person still presses «Lanzar».
 */
export const recipePrefill = signal<{ name: string; values: Record<string, string>; picked: { path: string; folder: boolean }[]; indications?: string } | null>(null);

/** A routine's recipe as stored (it may come from a newer Battuta): what this page can read of it, or null. */
export function recipeRef(raw: unknown): RecipeRefView | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  if (typeof r.name !== 'string' || !r.name) return null;
  const values = r.values && typeof r.values === 'object' ? Object.fromEntries(Object.entries(r.values as Record<string, unknown>).filter((e): e is [string, string] => typeof e[1] === 'string')) : undefined;
  // A plain path (older files) or with its kind.
  const attachments = Array.isArray(r.attachments) ? r.attachments.flatMap((x): Picked[] => (typeof x === 'string' ? [{ path: x, folder: false }] : x && typeof x === 'object' && typeof (x as Picked).path === 'string' ? [{ path: (x as Picked).path, folder: (x as Picked).folder === true }] : [])) : undefined;
  return { name: r.name, ...(typeof r.layer === 'string' ? { layer: r.layer } : {}), ...(values ? { values } : {}), ...(attachments ? { attachments } : {}), ...(typeof r.indications === 'string' ? { indications: r.indications } : {}) };
}

/** The recipe a routine's ref names, among those Recetas lists. */
export const recipeOf = (ref: Pick<RoutineRecipeRef, 'name' | 'layer'> | null | undefined, list: RecipeView[] | undefined): RecipeView | undefined => {
  const r = ref ? list?.find((x) => x.name === ref.name && (ref.layer ? x.layer === ref.layer : x.layerKind === 'library')) : undefined;
  // A kit recipe the person copied: the copy is what runs, as the server does.
  return r?.replaced === 'copy' ? list?.find((x) => x.layerKind === 'library' && x.name === r.name) ?? r : r;
};

/** The recipe a session's first line launches with `/battuta:…` from the `/` menu; null for other words. */
export function launchedRecipe(text: string, list: readonly RecipeView[] | undefined): { name: string; layer: string } | null {
  const first = text.trimStart().split('\n', 1)[0]?.trim() ?? '';
  const r = list?.find((x) => x.invocation === first && x.canLaunch);
  return r ? { name: r.name, layer: r.layer } : null;
}

/** Runs of a routine with a recipe that could not start: they wait in Te toca in their own card. */
export const recipeRunCards = computed(() => routinesView.value.attention.filter((r) => isRecipeRun(r)));
export const isRecipeRun = (r: Pick<RunView, 'sessionId' | 'error'>): boolean => !r.sessionId && !!r.error && r.error.startsWith('recipe-');

/** Why a recipe's run did not start, in words. */
export function recipeRunText(run: Pick<RunView, 'error' | 'missing'>): string {
  const tr = t.value;
  const list = run.missing?.join(', ') ?? '';
  if (run.error === 'recipe-missing') return tr('recipes.run.missing', { list });
  if (run.error === 'recipe-unknown') return tr('recipes.run.unknown');
  if (run.error === 'recipe-off') return tr('recipes.run.off');
  if (run.error === 'recipe-name-taken') return tr('recipes.run.nameTaken');
  if (run.error === 'recipe-claude-only') return tr('recipes.run.claudeOnly');
  return tr('recipes.run.cannot');
}

/** A launch's refusal, in words (the server's code, maybe followed by what is missing). */
export function launchError(e: unknown, project?: string): string {
  const tr = t.value;
  const code = e instanceof ApiError ? e.message.split(':')[0]! : '';
  const known = ['missing-values', 'missing-files', 'bad-attachment', 'other-project', 'cannot-launch', 'assistant-unavailable', 'not-for-assistant', 'claude-only'];
  if (known.includes(code)) return tr(`recipes.error.${code}` as Key, { project: project ?? '' });
  if (code === 'stopping') return tr('session.stoppingNew');
  return tr('recipes.error.generic', { detail: e instanceof Error ? e.message : '' });
}

/** Where a recipe comes from, on screen: «Tuya», a project's, or Claude Code's own. */
export function recipeSource(r: Pick<RecipeView, 'layerKind' | 'project'>): string {
  const tr = t.value;
  if (r.layerKind === 'library') return tr('recipes.mine');
  if (r.layerKind === 'project') return tr('library.layer.project', { name: r.project?.name ?? '' });
  if (r.layerKind === 'builtin') return tr('recipes.kit.source');
  return tr('library.layer.claudeUser');
}

/** What a recipe asks for, in one line: its fields' titles and files, or «Un clic». */
export function asksText(r: Pick<RecipeView, 'fields' | 'needsFiles'>): string {
  const tr = t.value;
  const parts = r.fields.filter((f) => f.required).map((f) => f.title);
  if (r.needsFiles) parts.push(tr('recipes.asksFiles'));
  return parts.length ? tr('recipes.asks', { list: parts.join(' · ') }) : tr('recipes.oneClick');
}

/** «Probar una receta» (empty screens): Recetas, on the example project when there is one. */
export function tryRecipe(): void {
  const demo = demoView.value;
  go('recipes', undefined, undefined, demo?.state === 'there' && demo.projectId ? { project: demo.projectId } : undefined);
}
