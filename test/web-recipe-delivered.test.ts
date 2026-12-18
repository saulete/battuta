import { test, afterEach, mock } from 'node:test';
import assert from 'node:assert/strict';
import { button, fakeServer, settle, stateOf, text, EMPTY_STATE_ROUTES } from './web-dom.ts';
import { until } from './until.ts';
import type { DeliverableRow, ProjectView, RecipeView } from '../src/shared/api.ts';

/**
 * «Ver lo que ha entregado» on a recipe's card (issue 105): Entregables filtered by the recipe's name
 * and layer, which says whose deliveries it shows and goes back to everything in one click. Not
 * offered with Entregables off. Made-up data only.
 */
mock.timers.enable({ apis: ['setInterval'] });
const server = fakeServer({ ...EMPTY_STATE_ROUTES, 'GET /api/deliverables': { delivered: [], deliveredTotal: 0, suggested: [], projects: [] } });
const { appState, t, routeId, route, routeQuery } = await import('../web/src/store.ts');
const { projects, sessions } = await import('../web/src/sessions.ts');
const { recipesView } = await import('../web/src/recipes.ts');
const { render, h } = await import('preact');
const { act } = await import('preact/test-utils');
const { Recipes } = await import('../web/src/screens/Recipes.tsx');
const { DeliverablesScreen } = await import('../web/src/screens/DeliverablesScreen.tsx');
const tr = t.value;

const box = document.createElement('div');
document.body.append(box);
const flush = async () => { for (let i = 0; i < 6; i++) await act(async () => { await settle(); }); };

const shop: ProjectView = { id: 'p1', path: '/w/tienda', name: 'tienda', exists: true, hidden: false, starred: false, worktrees: [], transcripts: 1, lastActivity: Date.now() };
const recipe: RecipeView = {
  layer: 'user-local', layerKind: 'library', name: 'informe', title: 'Informe semanal', description: 'Resume la semana.',
  invocation: '/battuta:informe', writable: true, enabled: true, hint: false, modelMayUse: false, fields: [], needsFiles: false,
  problems: [], canLaunch: true,
};
const bridge = { state: 'ok' as const, claude: { version: '2.0.0', min: '1.0.0', tooOld: false, usingBundled: false } };
const row: DeliverableRow = {
  id: 'd1', marked: true, path: '/w/tienda/informe.pdf', rel: 'informe.pdf', kind: 'pdf', at: Date.now(), caption: 'El informe',
  origin: 'session', sessionId: 's1', sessionName: null, handedOut: null, routineId: null, routineName: null,
  recipe: { name: 'informe', layer: 'user-local' }, projectPath: '/w/tienda', exists: true, kept: true, notKept: null, state: null,
  open: { kind: 'deliverable', id: 'tienda', path: '2026-11-22 informe.pdf' },
};
server.routes['GET /api/deliverables'] = { delivered: [row], deliveredTotal: 1, suggested: [], projects: ['/w/tienda'] };

async function card(on: string[]) {
  appState.value = stateOf({ lang: 'es', ready: ['claude-code'], modules: { profile: 'office', start: 'office', on, ask: false } });
  projects.value = [shop];
  sessions.value = [];
  recipesView.value = { recipes: [recipe], proposals: [], bridge };
  server.routes['GET /api/recipes'] = recipesView.value;
  route.value = 'recipes';
  routeId.value = 'informe';
  await act(async () => { render(h(Recipes, {}), box); });
  await flush();
}
afterEach(async () => {
  await act(async () => { render(null, box); });
  location.hash = '';
  routeQuery.value = new URLSearchParams();
  routeId.value = null;
  recipesView.value = null;
  server.calls.length = 0;
});

test('the recipe\'s card offers «Ver lo que ha entregado»: Entregables by its name and layer', async () => {
  await card(['recipes', 'deliverables']);
  const item = button(box, tr('routines.seeDelivered'));
  assert.ok(item, 'the action, in its «···»');
  await act(async () => { item!.click(); });
  await flush();
  assert.equal(route.value, 'deliverables');
  assert.equal(routeQuery.value.get('recipe'), 'informe');
  assert.equal(routeQuery.value.get('recipeLayer'), 'user-local');
});

test('with Entregables off the card does not offer it', async () => {
  await card(['recipes']);
  assert.ok(box.querySelector('.rc-launch'), 'the card is drawn');
  assert.equal([...box.querySelectorAll('button')].find((b) => b.textContent?.trim() === tr('routines.seeDelivered')), undefined);
});

test('Entregables by a recipe asks the server by its name and layer, says whose deliveries they are, and «Ver todo» goes back', async () => {
  appState.value = stateOf({ lang: 'es', ready: ['claude-code'], modules: { profile: 'office', start: 'office', on: ['recipes', 'deliverables'], ask: false } });
  recipesView.value = { recipes: [recipe], proposals: [], bridge };
  location.hash = '#/deliverables?recipe=informe&recipeLayer=user-local';
  await flush();
  await act(async () => { render(h(DeliverablesScreen, {}), box); });
  // The banner comes with the address; the list is asked for in a timer after it: wait for both.
  await until(async () => {
    await flush();
    const q = server.to('GET /api/deliverables').at(-1)?.query;
    return box.querySelector('.ds-col-head .ds-banner') && q?.get('recipe') === 'informe' && q?.get('recipeLayer') === 'user-local';
  }, 'the banner and the list asked for by the recipe');
  assert.match(box.querySelector('.ds-col-head .ds-banner')?.textContent ?? '', /Lo que ha entregado «Informe semanal»/);
  // Its rows are all a recipe's: no origin to choose, which would only leave an empty list.
  assert.equal(box.querySelector(`[role="tablist"][aria-label="${tr('deliverables.filterLabel')}"]`), null);
  assert.equal(server.to('GET /api/deliverables').at(-1)?.query.get('origin'), null);
  await act(async () => { button(box, tr('deliverables.routineFilterClear'))!.click(); });
  await flush();
  assert.equal(routeQuery.value.get('recipe'), null);
  assert.equal(routeQuery.value.get('recipeLayer'), null);
  await flush();
  assert.ok(box.querySelector(`[role="tablist"][aria-label="${tr('deliverables.filterLabel')}"]`), 'back to everything: the origin again');
});

test('a recipe that is no longer there says so, and its filter still goes back', async () => {
  appState.value = stateOf({ lang: 'es', ready: ['claude-code'], modules: { profile: 'office', start: 'office', on: ['deliverables', 'recipes'], ask: false } });
  recipesView.value = { recipes: [], proposals: [], bridge };
  location.hash = '#/deliverables?recipe=gone&recipeLayer=user-local';
  await flush();
  await act(async () => { render(h(DeliverablesScreen, {}), box); });
  await until(async () => {
    await flush();
    return box.querySelector('.ds-col-head .ds-banner');
  }, 'the banner of the recipe');
  assert.match(text(box.querySelector('.ds-col-head .ds-banner')!), /una receta que ya no está/);
});
