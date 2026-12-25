import { test, mock, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { fakeServer, failure, settle, stateOf, text, EMPTY_STATE_ROUTES } from './web-dom.ts';
import { makeT } from '../src/shared/i18n/t.ts';
import type { ProjectView, RecipeView, RoutinesView } from '../src/shared/api.ts';

/**
 * «Rellenarla yo» (spec 6, piece 3): the form alone at #/routines/new, without a session and without
 * spending; a text or a recipe, the schedule picker, the notice and how it runs; «Así queda» and the
 * next runs; «Crear la rutina» sends the draft and the choice through the routines' route and opens
 * the routine, where «Lanzar ahora» runs it once; the draft stays in the browser and goes when the
 * routine is made. Made-up data.
 */
mock.timers.enable({ apis: ['setInterval'] });
location.hash = '#/routines/new?project=p1&tab=edit';
const server = fakeServer({
  ...EMPTY_STATE_ROUTES,
  'GET /api/deliverables': { delivered: [], suggested: [], projects: [] },
  'GET /api/projects/p1/placement': { busyBy: null, existing: [], git: true },
  'GET /api/projects/p2/placement': { busyBy: null, existing: [], git: true },
  'GET /api/routines/preview': { valid: true, next: [new Date(2030, 0, 3, 9, 0).getTime(), new Date(2030, 0, 4, 9, 0).getTime(), new Date(2030, 0, 7, 9, 0).getTime()] },
  'POST /api/routines': () => ({ id: 'r-new', name: 'resumen' }),
  'POST /api/recipes/launch': () => ({ sessionId: 's-rec' }),
});
const { appState, t } = await import('../web/src/store.ts');
const { projects } = await import('../web/src/sessions.ts');
const { routinesView } = await import('../web/src/routines.ts');
const { recipesView } = await import('../web/src/recipes.ts');
const { toast } = await import('../web/src/toast.ts');
const { readRoutineDraft, ROUTINE_DRAFT_KEY, routineDraftKey, forgetRoutineDraft } = await import('../web/src/routine-draft.ts');
const { render, h } = await import('preact');
const { act } = await import('preact/test-utils');
const { Routines, RoutinesScreen } = await import('../web/src/screens/routines/index.ts');
const tr = () => t.value;

const box = document.createElement('div');
document.body.append(box);
const p1: ProjectView = { id: 'p1', path: '/w/tienda', name: 'tienda', exists: true, hidden: false, starred: false, worktrees: [], transcripts: 1, lastActivity: 5 };
const p2: ProjectView = { ...p1, id: 'p2', path: '/w/blog', name: 'blog', lastActivity: 9 };
const quote: RecipeView = {
  layer: 'battuta-kit', layerKind: 'builtin', name: 'kit-quote', title: 'Presupuesto', description: 'Hace un presupuesto', invocation: '/battuta:kit-quote',
  writable: false, enabled: true, hint: false, modelMayUse: false, needsFiles: false, problems: [], canLaunch: true,
  fields: [{ id: 'client', title: 'Cliente', required: true }],
};
const projectSkill: RecipeView = { ...quote, layer: 'project:p1', layerKind: 'project', name: 'cierre', title: 'Cierre del mes' } as RecipeView;
async function show(on = ['routines', 'recipes', 'library', 'worktrees']): Promise<void> {
  appState.value = stateOf({ lang: 'es', ready: ['claude-code'], modules: { profile: 'office', start: 'office', on, ask: false } });
  projects.value = [p1, p2];
  recipesView.value = { recipes: [quote, projectSkill], proposals: [], bridge: { state: 'ok', claude: { version: '2.0.0', min: '1.0.0', tooOld: false, usingBundled: false } } } as never;
  routinesView.value = { routines: [], scheduled: [], proposals: [], attention: [] } as RoutinesView;
  await act(async () => { render(null, box); });
  await act(async () => { render(h(Routines, {}), box); });
  await act(() => settle(20));
}
async function click(el: Element | undefined | null) { assert.ok(el, 'the control is there'); await act(async () => { (el as HTMLElement).click(); }); await act(() => settle(20)); }
async function type(el: Element | null, value: string) {
  assert.ok(el);
  await act(async () => { (el as HTMLInputElement).value = value; el.dispatchEvent(new Event(el.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true })); });
  await act(() => settle(20));
}
const button = (label: string) => [...box.querySelectorAll<HTMLButtonElement>('button')].find((b) => text(b) === label);
const post = (path: string) => server.calls.filter((c) => c.method === 'POST' && c.path === path).at(-1)?.body as Record<string, unknown> | undefined;
const projectField = () => [...box.querySelectorAll<HTMLSelectElement>('select')].find((s) => !!s.labels?.[0] && text(s.labels[0]) === 'Proyecto')!;

afterEach(async () => {
  await act(async () => { render(null, box); });
  toast.value = null;
  server.calls.length = 0;
  forgetRoutineDraft();
  location.hash = '#/routines/new?project=p1&tab=edit';
});

test('the screen at its address: the project of the address, the steps and how it will look', async () => {
  await show();
  assert.ok(box.querySelector('form.rn-steps'), 'the steps');
  assert.equal(projectField().value, '/w/tienda', 'the project of the address');
  assert.ok(box.querySelector('.builder-project'), 'the project has its own panel');
  assert.ok(box.querySelector('form.rn-steps #rn-name'), 'the name is inside the form');
  assert.equal(box.querySelectorAll('section.rn-step h2').length, 3);
  assert.match(text(box.querySelector('.rn-side')), /De lunes a viernes a las 09:00/);
  assert.equal(box.querySelectorAll('.rn-next li').length, 3, 'the next runs the server worked out');
  const side = text(box.querySelector('.rn-side'));
  for (const key of ['routines.facts.aiYes', 'routines.facts.onlyRunning', 'routines.facts.offOnce', 'routines.facts.tryAfter'] as const) assert.ok(side.includes(tr()(key)), `before creating: ${key}`);
});

test('what happens to a run missed while it was off has one name, in both languages: the field and «Así queda» say the same', async () => {
  await show();
  const named = [...box.querySelectorAll('dt, legend, label, .rc-label')].filter((x) => text(x).startsWith(tr()('routines.missed')));
  assert.equal(tr()('routines.missed'), 'Si está apagado');
  assert.ok(named.some((x) => x.tagName === 'DT') && named.some((x) => x.tagName !== 'DT'), 'in both places');
  assert.doesNotMatch(text(box), /Si se pierde/);
  assert.equal(makeT('en')('routines.missed'), 'If it is off');
});


test('«Rellenarla yo» only creates: no «Probar», no assistant box; «Crear» goes through the routines\' route and offers the routine to run it once', async () => {
  await show();
  assert.equal(button(tr()('routines.proposal.try')), undefined, 'no «Probar ahora una vez»: a trial is the routine\'s «Lanzar ahora»');
  assert.equal(box.querySelector('#rn-what-assist'), null, 'no «Descríbelo y te la monto»');
  assert.equal([...box.querySelectorAll('button')].some((b) => /Móntamela|Montármela|Montar con el asistente|Descríbelo/i.test(text(b))), false, 'no «Montar con el asistente»');
  assert.match(text(box), new RegExp(tr()('routines.new.createFree')));
  await type(box.querySelector('#rn-name'), 'resumen');
  await type(box.querySelector('#rn-prompt'), 'Resume lo de ayer');
  await click(button(tr()('routines.new.create')));
  const sent = post('/api/routines') as { draft: { prompt: string; name: string; projectPath: string }; choice: Record<string, unknown> };
  assert.deepEqual([sent.draft.name, sent.draft.prompt, sent.draft.projectPath], ['resumen', 'Resume lo de ayer', '/w/tienda']);
  assert.equal(server.calls.some((c) => c.path.startsWith('/api/routines/builder')), false, 'never the old builder\'s routes');
  assert.equal(location.hash, '#/routines/r-r-new', 'the routine, where «Lanzar ahora» is');
  assert.match(String(toast.value?.text ?? ''), new RegExp(tr()('routines.new.createdRunOnce', { name: 'resumen' }).slice(0, 15)));
  assert.equal(readRoutineDraft(), null, 'the draft goes once made');
});

test('an old address of the new routine with its chat goes to a new session with «Automatizar», in place of itself', async () => {
  location.hash = '#/routines/new?chat=1&project=p2&from=aviso';
  await act(async () => { window.dispatchEvent(new HashChangeEvent('hashchange')); });
  await show();
  // As the app draws Rutinas: its screen, which knows the old addresses.
  const before = history.length;
  await act(async () => { render(null, box); });
  await act(async () => { render(h(RoutinesScreen, {}), box); });
  await act(() => settle(20));
  assert.equal(location.hash, '#/new/p2?from=aviso&automate=routine', 'its project and the rest go with it');
  assert.equal(history.length, before, 'replaced, so «atrás» does not land on it again');
  assert.equal(box.querySelector('form.rn-steps'), null, 'nothing of the old screen is drawn');
});

test('an old address of a routine\'s change goes to the routine\'s detail, touching no draft', async () => {
  location.hash = '#/routines/r-r1/change';
  await act(async () => { window.dispatchEvent(new HashChangeEvent('hashchange')); });
  await show();
  await act(async () => { render(null, box); });
  await act(async () => { render(h(RoutinesScreen, {}), box); });
  await act(() => settle(20));
  assert.equal(location.hash, '#/routines/r-r1');
  assert.equal(server.calls.some((c) => c.method === 'POST'), false, 'nothing sent: an address never changes a session\'s draft');
});
test('the draft comes back after a reload; a broken one is dropped; Recetas off offers only a text', async () => {
  localStorage.setItem(ROUTINE_DRAFT_KEY, JSON.stringify({ v: 1, projectPath: '/w/blog', name: 'guardada', kind: 'text', prompt: 'lo de ayer', recipe: '', values: {}, attachments: [], indications: '', schedule: '30 7 * * *', notify: 'files', missed: 'skip', model: null, effort: null, permissionMode: null, where: 'main' }));
  await show();
  assert.equal(box.querySelector<HTMLInputElement>('#rn-name')!.value, 'guardada');
  assert.equal(projectField().value, '/w/blog');
  assert.match(text(box.querySelector('.rn-side')), /Cada día a las 07:30/);
  await act(async () => { render(null, box); });
  localStorage.setItem(routineDraftKey('new'), '{not json');
  await show(['routines', 'library', 'worktrees']);
  assert.equal(box.querySelector<HTMLInputElement>('#rn-name')!.value, '');
  assert.equal(box.querySelector('.rn-kind'), null, 'no «recipe» with Recetas off');
});

test('«Nueva rutina» in Rutinas opens the empty canvas, in that project', async () => {
  location.hash = '#/routines?project=p2';
  await act(async () => { window.dispatchEvent(new HashChangeEvent('hashchange')); });
  await show();
  await click(button(tr()('routines.new.title')));
  assert.equal(location.hash, '#/routines/new?project=p2');
});

test('the projects arriving after the screen: the first one is taken; the schedule\'s legend is said once', async () => {
  location.hash = '#/routines/new?tab=edit';
  await act(async () => { window.dispatchEvent(new HashChangeEvent('hashchange')); });
  appState.value = stateOf({ lang: 'es', modules: { profile: 'office', start: 'office', on: ['routines', 'recipes'], ask: false } });
  projects.value = [];
  await act(async () => { render(h(Routines, {}), box); });
  await act(async () => { projects.value = [p1, p2]; });
  await act(() => settle(20));
  assert.equal(projectField().value, '/w/blog', 'the most recent project');
  assert.ok(box.querySelector('.sp-picker legend.sr-only'), 'under its own heading «Cuándo»');
});

test('an old #/routines/new?from=… is ignored and the screen still opens', async () => {
  location.hash = '#/routines/new?project=p1&from=vieja&tab=edit';
  await act(async () => { window.dispatchEvent(new HashChangeEvent('hashchange')); });
  await show();
  assert.ok(box.querySelector('form.rn-steps'), 'the screen');
  assert.equal(box.querySelector('.error'), null);
  assert.equal(server.calls.some((c) => c.path === '/api/routines/assist' || c.path === '/api/routines/try'), false);
});

test('a recipe is created with its values and the assistant through the routines\' route; «Descartar» forgets the draft', async () => {
  location.hash = '#/routines/new?project=p1&tab=edit';
  await act(() => settle(5));
  await show();
  await type(box.querySelector('#rn-name'), 'presupuesto');
  await click([...box.querySelectorAll<HTMLButtonElement>('.rn-kind [role="radio"]')].find((b) => text(b) === tr()('routines.new.kindRecipe')));
  await type(box.querySelector('#rn-recipe'), `battuta-kit\u0000kit-quote`);
  await type([...box.querySelectorAll<HTMLInputElement>('.rt-edit-recipe input')].find((i) => i.type === 'text')!, 'Hostal Brisa');
  await click(button(tr()('routines.new.create')));
  const sent = post('/api/routines') as { draft: { recipe: { name: string; values: Record<string, string> } }; choice: { assistant?: string } };
  assert.deepEqual([sent.draft.recipe.name, sent.draft.recipe.values.client], ['kit-quote', 'Hostal Brisa']);
  assert.equal(sent.choice.assistant, 'claude-code');
  assert.equal(server.calls.some((c) => c.path === '/api/recipes/launch' || c.path.startsWith('/api/routines/builder')), false, 'nothing launched');
  location.hash = '#/routines/new?project=p1&tab=edit';
  await show();
  await type(box.querySelector('#rn-name'), 'algo');
  assert.ok(readRoutineDraft());
  await click(button(tr()('routines.new.discard')));
  assert.equal(readRoutineDraft(), null);
});
test('what is missing is said, never a button that does nothing; an untouched screen keeps no draft', async () => {
  await show();
  assert.equal(readRoutineDraft(), null, 'nothing typed: nothing kept, the address\'s project rules');
  await click(button(tr()('routines.new.create')));
  const name = box.querySelector('#rn-name')!;
  assert.equal(name.getAttribute('aria-invalid'), 'true');
  assert.equal(name.getAttribute('aria-describedby'), 'rn-name-help');
  assert.equal(text(box.querySelector('#rn-name-help')!), tr()('builder.form.name'));
  assert.equal(document.activeElement, name, 'the first field that stops it takes the focus');
  assert.equal(post('/api/routines'), undefined);
});
