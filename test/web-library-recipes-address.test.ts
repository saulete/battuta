import { test, mock, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { fakeServer, settle, stateOf, text, EMPTY_STATE_ROUTES } from './web-dom.ts';
import type { LibraryLayerView, LibraryPieceView, ProjectView, RecipeView } from '../src/shared/api.ts';

/**
 * Biblioteca and Recetas opened from a project's panel: the project lives in the address
 * (`#/library?project=<id>`, `#/recipes/<name>?project=<id>`), so the screen shows that project's own
 * layer or recipes, a reload keeps it, «atrás» goes back and «todas» takes the piece away. Made-up
 * data only.
 */
mock.timers.enable({ apis: ['setInterval'] });
// The tab opens on the project's panel link: a reload of what its «Ver todas» left behind.
location.hash = '#/library?project=p1';
const server = fakeServer({
  ...EMPTY_STATE_ROUTES,
  'GET /api/deliverables': { delivered: [], suggested: [], projects: [] },
  'GET /api/library/piece': { text: '# Una skill' },
  'GET /api/panel/project/p1/git/status': { writable: true, branch: 'main', upstream: null, ahead: 0, behind: 0, files: [] },
});
const { appState, t, routeId, routeQuery } = await import('../web/src/store.ts');
const { projects, sessions } = await import('../web/src/sessions.ts');
const { libraryView } = await import('../web/src/library.ts');
const { recipesView } = await import('../web/src/recipes.ts');
const { routinesView } = await import('../web/src/routines.ts');
const { cloudView } = await import('../web/src/usage.ts');
const { render, h } = await import('preact');
const { act } = await import('preact/test-utils');
const { Library } = await import('../web/src/screens/Library.tsx');
const { Recipes } = await import('../web/src/screens/Recipes.tsx');
appState.value = stateOf({ lang: 'es' });
const tr = t.value;

const box = document.createElement('div');
document.body.append(box);
const bridge = { state: 'ok' as const, claude: { version: '2.0.0', min: '1.0.0', tooOld: false, usingBundled: false } };
const project = (id: string, path: string, name: string): ProjectView => ({ id, path, name, exists: true, hidden: false, starred: false, worktrees: [], transcripts: 1, lastActivity: Date.now() });
const piece = (name: string): LibraryPieceView => ({ kind: 'skill', name, description: '', enabled: true, recipe: false, modelMayUse: true, problems: [], invocation: `/${name}`, sameNameIn: [] });
const layer = (id: string, kind: LibraryLayerView['kind'], names: string[], p?: { path: string; name: string }): LibraryLayerView => ({
  id, kind, writable: kind === 'library', folder: `/lib/${id}`, pieces: names.map(piece), ...(p ? { project: p } : {}),
});
const recipe = (name: string, title: string, p?: { path: string; name: string }): RecipeView => ({
  layer: p ? `project:${p.path}` : 'user-local', ...(p ? { layerKind: 'project' as const, project: p } : { layerKind: 'library' as const }),
  name, title, description: '', invocation: p ? `/${name}` : `/battuta:${name}`, writable: !p, enabled: true, hint: false, modelMayUse: true,
  fields: [], needsFiles: false, problems: [], canLaunch: true,
});
const p1 = project('p1', '/w/tienda', 'tienda');
const p2 = project('p2', '/w/blog', 'blog');
const p4 = project('p4', '/w/sin', 'sin skills');
const tienda = { path: '/w/tienda', name: 'tienda' };
const blog = { path: '/w/blog', name: 'blog' };
const library = () => ({
  layers: [
    layer('user-local', 'library', ['resumen']),
    layer('project:/w/tienda', 'project', ['pedidos'], tienda),
    layer('project:/w/blog', 'project', ['blog-semanal'], blog),
    layer('claude-user', 'claude-user', ['claude-propia']),
  ],
  proposals: [], bridge,
});
const recipes = () => ({
  recipes: [
    recipe('resumen', 'Resumen semanal'),
    recipe('pedidos', 'Pedidos del día', tienda),
    recipe('blog-semanal', 'Blog semanal', blog),
  ],
  proposals: [], bridge,
});
async function flush() { for (let i = 0; i < 6; i++) await act(async () => { await settle(); }); }
/** The address changed: the browser tells the page, as it does after a reload or «atrás». */
async function navigated() { await act(async () => { window.dispatchEvent(new HashChangeEvent('hashchange')); }); await flush(); }
/** The tab opens on `hash`, as after a reload of a link. */
async function at(hash: string) { location.hash = hash; await navigated(); }
async function show(screen: 'library' | 'recipes') {
  server.routes['GET /api/library'] = library();
  server.routes['GET /api/recipes'] = recipes();
  libraryView.value = library();
  recipesView.value = recipes();
  await act(async () => { render(h(screen === 'library' ? Library : Recipes, {}), box); });
  await flush();
}
afterEach(async () => {
  await act(async () => { render(null, box); });
  location.hash = '';
  routeQuery.value = new URLSearchParams();
  routeId.value = null;
  projects.value = [];
  sessions.value = [];
  libraryView.value = null;
  recipesView.value = null;
  cloudView.value = { routines: [], at: null, busy: false, incomplete: false };
  routinesView.value = { routines: [], scheduled: [], proposals: [], attention: [] };
  server.calls.length = 0;
});

/** The filter of the tab's head: its trigger, and the options of «Proyecto» once open. */
const filterTrigger = () => box.querySelector<HTMLButtonElement>('.ds-col-actions .ds-filter-trigger');
/** Opened if it is not (a choice leaves it open, as in Rutinas). */
async function openFilters(): Promise<HTMLInputElement[]> {
  if (!box.querySelector('.ds-filter-pop')) await act(async () => { filterTrigger()!.click(); });
  return [...box.querySelectorAll<HTMLInputElement>('.ds-filter-pop fieldset input[type="radio"]')];
}
const optionText = (i: HTMLInputElement) => text(i.closest('label'));
const chip = () => box.querySelector<HTMLElement>('.ds-col-head .ds-col-chips .ds-chip');

// First: it reads the address the page loaded with.
test('a link with the project opens Biblioteca on that project’s layer', async () => {
  assert.equal(routeQuery.value.get('project'), 'p1', 'the address read at load keeps its project');
  projects.value = [p1, p2];
  await show('library');
  const page = text(box);
  assert.match(page, /pedidos/, 'its own layer');
  assert.doesNotMatch(page, /resumen\b/, '«Tuya» stays out');
  assert.doesNotMatch(page, /blog-semanal/, 'another project’s stays out');
  assert.doesNotMatch(page, /claude-propia/, 'and Claude Code’s own too');
  assert.match(page, /tienda/, 'it says which project it is');
});

for (const [screen, route, first, other] of [['recipes', 'recipes', 'Pedidos del día', 'Resumen semanal'], ['library', 'library', 'pedidos', 'resumen']] as const) {
  test(`${screen}: Filtros › Proyecto lists «Todos los proyectos» and the projects with pieces of their own; picking one scopes the list and shows its chip`, async () => {
    projects.value = [p1, p2, p4];
    await at(`#/${route}`);
    await show(screen);
    assert.ok(filterTrigger(), 'Filtros, beside the title');
    const options = await openFilters();
    assert.equal(text(box.querySelector('.ds-filter-pop fieldset legend')), tr('routines.projectLabel'));
    assert.deepEqual(options.map(optionText), [tr('routines.projectAll'), 'blog', 'tienda'], 'all, then the projects with something (not «sin skills»), by name');
    assert.equal(options[0]!.checked, true);
    await act(async () => { options[2]!.click(); });
    await navigated();
    assert.equal(location.hash, `#/${route}?project=p1`);
    assert.match(text(box.querySelector('.ds-md-list')), new RegExp(first));
    assert.doesNotMatch(text(box.querySelector('.ds-md-list')), new RegExp(`${other}\\b`));
    assert.equal(text(chip()?.querySelector('.ds-chip-label')), 'tienda', 'its chip, under the tools');
    assert.match(text(filterTrigger()), /\(1\)/, 'Filtros says one is on');
    assert.doesNotMatch(text(box), /Solo las recetas de|Solo la capa de/, 'no notice any more: the chip says it');
    // Its ×: back to all.
    await act(async () => { chip()!.querySelector<HTMLButtonElement>('.ds-chip-remove')!.click(); });
    await navigated();
    assert.equal(location.hash, `#/${route}`);
    assert.equal(chip(), null);
    assert.match(text(box.querySelector('.ds-md-list')), new RegExp(other));
  });

  test(`${screen}: opened with ?project= it is the same state, and the chosen piece stays chosen when the filter goes`, async () => {
    projects.value = [p1, p2];
    await at(`#/${route}/pedidos?project=p1`);
    await show(screen);
    assert.equal(text(chip()?.querySelector('.ds-chip-label')), 'tienda');
    const options = await openFilters();
    assert.equal(options.find((o) => optionText(o) === 'tienda')!.checked, true);
    // «Todos los proyectos»: the piece is in the whole list too, so it stays in the address.
    await act(async () => { options[0]!.click(); });
    await navigated();
    assert.equal(location.hash, `#/${route}/pedidos`);
    // Another project: «pedidos» is not there, so it is let go.
    await openFilters();
    await act(async () => { [...box.querySelectorAll<HTMLInputElement>('.ds-filter-pop fieldset input')].find((o) => optionText(o) === 'blog')!.click(); });
    await navigated();
    assert.equal(location.hash, `#/${route}?project=p2`);
  });
}

test('the same name in «Tuya» and in a project: the one chosen stays open when the filter goes', async () => {
  projects.value = [p1, p2];
  // Recetas: «pedidos» of «Tuya» and of tienda.
  const both = { recipes: [recipe('pedidos', 'Pedidos Tuya'), recipe('pedidos', 'Pedidos de tienda', tienda), recipe('blog-semanal', 'Blog semanal', blog)], proposals: [], bridge };
  await at('#/recipes?project=p1');
  server.routes['GET /api/recipes'] = both;
  recipesView.value = both;
  await act(async () => { render(h(Recipes, {}), box); });
  await flush();
  await act(async () => { [...box.querySelectorAll<HTMLElement>('.ds-md-list .ds-row')].find((r) => text(r).includes('Pedidos de tienda'))!.click(); });
  await flush();
  await act(async () => { chip()!.querySelector<HTMLButtonElement>('.ds-chip-remove')!.click(); });
  await navigated();
  assert.equal(location.hash, '#/recipes/pedidos');
  assert.match(text(box.querySelector('.ds-md-detail .ds-detail-title')), /Pedidos de tienda/, 'tienda\'s, not «Tuya»\'s of the same name');
  await act(async () => { render(null, box); });
  // Skills: «pedidos» of «Tuya» and of tienda.
  const layers = { layers: [layer('user-local', 'library', ['pedidos']), layer('project:/w/tienda', 'project', ['pedidos'], tienda), layer('project:/w/blog', 'project', ['blog-semanal'], blog)], proposals: [], bridge };
  await at('#/library?project=p1');
  server.routes['GET /api/library'] = layers;
  libraryView.value = layers;
  await act(async () => { render(h(Library, {}), box); });
  await flush();
  await act(async () => { box.querySelector<HTMLElement>('.ds-md-list .ds-row')!.click(); });
  await flush();
  server.calls.length = 0;
  await act(async () => { chip()!.querySelector<HTMLButtonElement>('.ds-chip-remove')!.click(); });
  await navigated();
  assert.equal(location.hash, '#/library/pedidos');
  const read = server.to('GET /api/library/piece');
  assert.ok(read.every((c) => c.query.get('layer') === 'project:/w/tienda'), `tienda's piece stays open, «Tuya»'s is never read: ${read.map((c) => c.query.get('layer')).join(', ')}`);
});

test('Skills: a piece the chosen project hides is not left open, nor «Nueva skill»\'s box', async () => {
  projects.value = [p1, p2];
  await at('#/library');
  await show('library');
  // «Tuya»'s «resumen», open; then only tienda's.
  await act(async () => { [...box.querySelectorAll<HTMLElement>('.ds-md-list .ds-row')].find((r) => text(r).includes('resumen'))!.click(); });
  await flush();
  assert.ok(box.querySelector('.ds-md-detail .ac-canvas'), 'its detail');
  let options = await openFilters();
  await act(async () => { options.find((o) => optionText(o) === 'tienda')!.click(); });
  await navigated();
  assert.equal(box.querySelector('.ds-md-detail .ac-canvas'), null, 'a piece of «Tuya» is not shown inside a project');
  assert.ok(box.querySelector('.ds-md-detail .ah-home'), 'Automatizar\'s home');
  // «✦ Nueva skill» opens the new canvas; a project's screen offers neither it nor a box.
  options = await openFilters();
  await act(async () => { options[0]!.click(); });
  await navigated();
  await act(async () => { [...box.querySelectorAll<HTMLButtonElement>('.ds-col-tools button')].find((b) => text(b) === tr('library.new'))!.click(); });
  await flush();
  assert.equal(location.hash, '#/library/_new', 'the new skill canvas');
  await at('#/library');
  await show('library');
  options = await openFilters();
  await act(async () => { options.find((o) => optionText(o) === 'tienda')!.click(); });
  await navigated();
  assert.equal([...box.querySelectorAll<HTMLButtonElement>('.ds-col-tools button')].some((b) => text(b) === tr('library.new')), false, 'it writes to «Tuya»: not offered inside a project');
});

test('Recetas and Skills with no piece of any project: no Filtros', async () => {
  projects.value = [p1, p2];
  server.routes['GET /api/recipes'] = { recipes: [recipe('resumen', 'Resumen semanal')], proposals: [], bridge };
  recipesView.value = { recipes: [recipe('resumen', 'Resumen semanal')], proposals: [], bridge };
  await act(async () => { render(h(Recipes, {}), box); });
  await flush();
  assert.equal(filterTrigger(), null, 'nothing to filter by');
  await act(async () => { render(null, box); });
  const only = { layers: [layer('user-local', 'library', ['resumen'])], proposals: [], bridge };
  server.routes['GET /api/library'] = only;
  libraryView.value = only;
  await act(async () => { render(h(Library, {}), box); });
  await flush();
  assert.equal(filterTrigger(), null);
});


test('the projects arrive after the page opened: the address still picks the layer', async () => {
  // A reload: the address is read before the list of projects, which arrives a moment later.
  await at('#/library?project=p1');
  await show('library');
  assert.match(text(box), /resumen/, 'nothing to filter by yet');
  await act(async () => { projects.value = [p1, p2]; });
  await flush();
  assert.match(text(box), /pedidos/, 'its own layer, once the project is known');
  assert.doesNotMatch(text(box), /blog-semanal/, 'another project’s stays out');
});

test('the project\'s chip takes the project out of the address and shows every layer', async () => {
  projects.value = [p1, p2];
  await at('#/library?project=p1');
  await show('library');
  const clear = chip()!.querySelector<HTMLButtonElement>('.ds-chip-remove')!;
  await act(async () => { clear.click(); });
  await navigated();
  assert.equal(location.hash, '#/library', 'the piece of the project is gone');
  const page = text(box);
  assert.match(page, /pedidos/);
  assert.match(page, /resumen/);
  assert.match(page, /blog-semanal/);
});

test('a piece in the address is chosen in the project’s layer', async () => {
  projects.value = [p1, p2];
  await at('#/library/pedidos?project=p1');
  await show('library');
  assert.equal(server.to('GET /api/library/piece').at(-1)?.query.get('layer'), 'project:/w/tienda', 'read from that layer');
  assert.equal(server.to('GET /api/library/piece').at(-1)?.query.get('name'), 'pedidos');
  assert.match(text(box.querySelector('.lb-detail') ?? box), /pedidos/, 'its detail is open');
});

test('a link with the project opens Recetas on that project’s', async () => {
  projects.value = [p1, p2];
  await at('#/recipes?project=p1');
  await show('recipes');
  const page = text(box);
  assert.match(page, /Pedidos del día/, 'its own');
  assert.doesNotMatch(page, /Resumen semanal/, '«Tuya» stays out');
  assert.doesNotMatch(page, /Blog semanal/, 'another project’s stays out');
});

test('the project\'s chip takes the project out of the address of Recetas', async () => {
  projects.value = [p1, p2];
  await at('#/recipes?project=p1');
  await show('recipes');
  const clear = chip()!.querySelector<HTMLButtonElement>('.ds-chip-remove')!;
  await act(async () => { clear.click(); });
  await navigated();
  assert.equal(location.hash, '#/recipes');
  const page = text(box);
  assert.match(page, /Pedidos del día/);
  assert.match(page, /Resumen semanal/);
  assert.match(page, /Blog semanal/);
});

test('a project’s Biblioteca offers no new, export or import: those write to «Tuya», which it hides', async () => {
  projects.value = [p1, p2];
  await at('#/library?project=p1');
  await show('library');
  assert.equal(text(box).includes('Nueva skill'), false, 'no «Nueva skill»');
  assert.equal(text(box).includes('Exportar'), false, 'no «Exportar»');
  assert.equal(text(box).includes('Importar'), false, 'no «Importar»');
});

test('a piece the project’s layer does not have is said, and no other piece is opened in its place', async () => {
  projects.value = [p1, p2];
  await at('#/library/resumen?project=p1');
  await show('library');
  const side = box.querySelector('.ds-md-detail')!;
  assert.match(text(side), new RegExp(tr('library.notInProject', { name: 'resumen', project: 'tienda' })), 'said as it is');
  assert.deepEqual(server.to('GET /api/library/piece'), [], 'nothing of «Tuya» was read');
  assert.equal(box.querySelectorAll('.ds-col-chips .ds-chip').length, 1, 'one door back, the project\'s chip');
  await act(async () => { chip()!.querySelector<HTMLButtonElement>('.ds-chip-remove')!.click(); });
  await navigated();
  assert.equal(location.hash, '#/library/resumen', 'the piece keeps its address');
  assert.equal(server.to('GET /api/library/piece').at(-1)?.query.get('layer'), 'user-local', 'and now it opens from «Tuya»');
});

test('a project with no layer says so, with one door back', async () => {
  projects.value = [p1, p2, p4];
  await at('#/library?project=p4');
  await show('library');
  assert.match(text(box), new RegExp(tr('library.noneInProject', { name: 'sin skills' })));
  assert.equal(text(chip()?.querySelector('.ds-chip-label')), 'sin skills', 'its chip, the door back');
  const options = await openFilters();
  assert.ok(options.some((o) => optionText(o) === 'sin skills' && o.checked), 'offered in Filtros, to unchoose it');
});

test('a recipe the project does not have is said, never another in its place', async () => {
  projects.value = [p1, p2];
  await at('#/recipes/resumen?project=p1');
  await show('recipes');
  const side = box.querySelector('.ds-md-detail')!;
  assert.match(text(side), new RegExp(tr('recipes.notInProject', { name: 'resumen', project: 'tienda' })));
  assert.doesNotMatch(text(box), /Resumen semanal/, '«Tuya»’s stays out, not opened as if it were this project’s');
  assert.equal(box.querySelectorAll('.ds-col-chips .ds-chip').length, 1, 'one door back, the project\'s chip');
  await act(async () => { chip()!.querySelector<HTMLButtonElement>('.ds-chip-remove')!.click(); });
  await navigated();
  assert.equal(location.hash, '#/recipes/resumen', 'the recipe keeps its address');
  assert.match(text(box.querySelector('.lb-detail') ?? box), /Resumen semanal/, 'and it opens now');
});

test('the header says the project’s own recipes launch there, and chooses nothing', async () => {
  projects.value = [p1, p2];
  await at('#/recipes?project=p1');
  await show('recipes');
  const header = box.querySelector('.rc-project')!;
  assert.equal(header.querySelector('select'), null, 'no selector that would not change anything');
  assert.match(text(header.querySelector('.pill')!), /tienda/, 'it says the project');
});

test('a project with no recipes says so, with one door back', async () => {
  projects.value = [p1, p2, p4];
  await at('#/recipes?project=p4');
  await show('recipes');
  assert.match(text(box), new RegExp(tr('recipes.noneInProject', { name: 'sin skills' })));
  assert.equal(text(chip()?.querySelector('.ds-chip-label')), 'sin skills', 'its chip, the door back');
});
