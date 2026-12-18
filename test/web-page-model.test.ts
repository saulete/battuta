import './web-dom.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { RecipeView } from '../src/shared/api.ts';

/**
 * The page's pure model behind the address and the routine form: the origin as it goes in `?from=`
 * and comes back, and the recipes and mode a new routine is offered. The address behavior itself
 * (tabs, reload, «atrás») is in `test/web-session-origin.test.ts`; the form and its reload are in
 * `test/web-routine-form.test.ts`, `test/web-routine-new.test.ts` and `test/web-automation-tab.test.ts`.
 */

const { parseOrigin, originParam } = await import('../web/src/origin.ts');
const { offeredRecipes, recipeKeyOf, recipeOfDraft, defaultRoutineMode } = await import('../web/src/builder/form-model.ts');
const { recipesView } = await import('../web/src/recipes.ts');
const { catalog } = await import('../web/src/catalog.ts');

const recipe = (over: Partial<RecipeView>): RecipeView => ({
  layer: 'library', layerKind: 'library', name: 'informe', title: 'Informe', description: '',
  invocation: '/battuta:informe', writable: true, enabled: true, hint: false, canLaunch: true,
  fields: [], needsFiles: false, ...over,
} as RecipeView);

test('the origin goes to the address and comes back, also with a colon, an accent or an emoji', () => {
  for (const o of [
    { kind: 'routines' as const, key: 'r-ñ:1' },
    { kind: 'recipes' as const, name: 'a:b c' },
    { kind: 'library' as const, name: 'emoji-🙂' },
    { kind: 'deliverables' as const, id: 'd/../x' },
    { kind: 'project' as const, id: 'p#?' },
  ]) assert.deepEqual(parseOrigin(originParam(o)), o, JSON.stringify(o));

  assert.deepEqual(parseOrigin('recipes:a:b'), { kind: 'recipes', name: 'a:b' }, 'only the first colon separates');
  assert.deepEqual(parseOrigin('project:p-1 '), { kind: 'project', id: 'p-1 ' }, 'a value is taken as it is');
  const max = 'x'.repeat(512);
  assert.deepEqual(parseOrigin(`project:${max}`), { kind: 'project', id: max });
  assert.equal(parseOrigin(`project:${max}x`), null, 'one over the limit is not one of ours');
  assert.equal(parseOrigin(`routines:${'x'.repeat(600)}`), null, 'nor a value that makes the whole string too long');
  for (const raw of ['project:a\u0000b', 'project:a\nb', 'project:a\u007fb', ' project:p-1']) {
    assert.equal(parseOrigin(raw), null, `${JSON.stringify(raw)} is no origin`);
  }
});

test('a routine is offered only the recipes it may run: the person’s and the included ones', () => {
  const own = recipe({ name: 'propia', title: 'Propia' });
  const kit = recipe({ layer: 'battuta-kit', layerKind: 'builtin', name: 'kit', title: 'Del kit', writable: false });
  recipesView.value = {
    recipes: [
      own, kit,
      recipe({ layer: 'battuta-kit', layerKind: 'builtin', name: 'copia', replaced: 'copy' }),
      recipe({ name: 'apagada', enabled: false }),
      recipe({ name: 'sin-lanzar', canLaunch: false }),
      recipe({ layer: 'proyecto', layerKind: 'project', name: 'del-proyecto' }),
    ],
    proposals: [],
  } as never;
  assert.deepEqual(offeredRecipes().map((r) => r.name), ['propia', 'kit']);
  assert.equal(recipeKeyOf(own), `library\u0000propia`);
  assert.equal(recipeOfDraft({ recipe: recipeKeyOf(kit) })?.title, 'Del kit');
  recipesView.value = null;
  assert.deepEqual(offeredRecipes(), [], 'nothing read yet: nothing offered');
});

test('a new routine starts Auto only with a model that takes it', () => {
  catalog.value = { models: [], account: null };
  assert.equal(defaultRoutineMode(null), 'default', 'no model: the plan’s default');
  assert.equal(defaultRoutineMode('claude/opus'), 'default', 'a model with no auto: Manual');

  catalog.value = {
    models: [{ value: 'opus', displayName: 'Opus', description: '', efforts: [], auto: true }],
    account: null,
  };
  assert.equal(defaultRoutineMode('claude/opus'), 'auto');
  assert.equal(defaultRoutineMode(null), 'default', 'no model is still the default, not the first auto one');
  catalog.value = { models: [], account: null };
});
