import { test } from 'node:test';
import assert from 'node:assert/strict';
import { stateOf, summaryOf } from './web-dom.ts';
import type { RecipeView } from '../src/shared/api.ts';

/**
 * A recipe named without its layer (a proposal or a form that says only its name) is found in the
 * tab as the server finds it: the person's own first («Tuya»), then the included one. And a session's
 * own scheduled tasks carry their next run from the server, never worked out in the page's zone.
 */
const { appState } = await import('../web/src/store.ts');
appState.value = stateOf({ lang: 'es' });
const { recipeOfDraft } = await import('../web/src/builder/form-model.ts');
const { draftOfAutomation } = await import('../web/src/builder/routine-builder.ts');
const { entries } = await import('../web/src/routines.ts');

const recipe = (over: Partial<RecipeView>): RecipeView => ({
  layer: 'library', layerKind: 'library', name: 'informe', title: 'Informe', description: '', invocation: '/battuta:informe', writable: true, enabled: true, hint: false, canLaunch: true, fields: [], needsFiles: false, ...over,
} as RecipeView);
const own = recipe({ layer: 'library', layerKind: 'library', title: 'Mi informe' });
const kit = recipe({ layer: 'battuta-kit', layerKind: 'builtin', title: 'Informe incluido', writable: false });
const form = { projectPath: '/w/demo', name: 'Informe', kind: 'recipe' as const, recipe: { name: 'informe' }, schedule: '0 9 * * *', notify: 'files' as const, missed: 'once' as const, where: 'main' as const };

test('without a layer, the person\'s own recipe first', () => {
  const d = draftOfAutomation(form as never, '/w/demo');
  assert.equal(recipeOfDraft(d, [kit, own])?.title, 'Mi informe');
});

test('without a layer and none of their own, the included one', () => {
  const d = draftOfAutomation(form as never, '/w/demo');
  assert.equal(recipeOfDraft(d, [kit])?.title, 'Informe incluido');
});

test('with its layer, only that one', () => {
  const d = draftOfAutomation({ ...form, recipe: { layer: 'battuta-kit', name: 'informe' } } as never, '/w/demo');
  assert.equal(recipeOfDraft(d, [own, kit])?.title, 'Informe incluido');
  assert.equal(recipeOfDraft(d, [own]), undefined);
});

test('a session\'s scheduled task shows the next run the server worked out', () => {
  // An hour no zone gives for «0 9 * * *» here: it can only be the server's word.
  const at = Date.UTC(2026, 10, 20, 3, 7);
  const s = summaryOf({ id: 's1', crons: [{ id: 'c1', schedule: '0 9 * * *', recurring: true, prompt: 'vigilar', next: at }] });
  const e = entries({ routines: [], scheduled: [], proposals: [], attention: [] } as never, [s], Date.UTC(2026, 10, 19, 12));
  assert.equal(e.find((x) => x.cls === 'session')?.next, at);
});
