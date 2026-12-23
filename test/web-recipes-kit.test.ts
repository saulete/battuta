import { test, mock, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { fakeServer, failure, settle, stateOf, text, EMPTY_STATE_ROUTES } from './web-dom.ts';
import type { LibraryLayerView, LibraryPieceView, ProjectView, RecipeView } from '../src/shared/api.ts';

/**
 * Recetas with the Office kit: its own group «Incluidas en Battuta», «Usar» and «Hacer mi copia»,
 * «Usas tu copia» once the person has one, and the warning when a plain skill of theirs has its
 * name; the lists show their labels. Biblioteca shows the kit as a read-only layer. Made-up data.
 */
mock.timers.enable({ apis: ['setInterval'] });
const server = fakeServer({
  ...EMPTY_STATE_ROUTES,
  'GET /api/deliverables': { delivered: [], suggested: [], projects: [] },
  'GET /api/library/piece': { text: '# Resumir un documento' },
  'POST /api/recipes/copy': {},
  'POST /api/recipes/keep-mine': {},
});
const { appState, t, routeId, routeQuery } = await import('../web/src/store.ts');
const { projects } = await import('../web/src/sessions.ts');
const { libraryView } = await import('../web/src/library.ts');
const { recipesView, launchedRecipe } = await import('../web/src/recipes.ts');
const { render, h } = await import('preact');
const { act } = await import('preact/test-utils');
const { Library } = await import('../web/src/screens/Library.tsx');
const { Recipes } = await import('../web/src/screens/Recipes.tsx');
appState.value = stateOf({ lang: 'es' });

const box = document.createElement('div');
document.body.append(box);
const bridge = { state: 'ok' as const, claude: { version: '2.0.0', min: '1.0.0', tooOld: false, usingBundled: false } };
const shop: ProjectView = { id: 'p1', path: '/w/tienda', name: 'tienda', exists: true, hidden: false, starred: false, worktrees: [], transcripts: 1, lastActivity: Date.now() };
const length = { id: 'length', title: 'Extensión', required: true, options: ['brief', 'detailed'], optionLabels: ['Breve', 'Detallado'] };
const kitRecipe = (name: string, title: string, x: Partial<RecipeView> = {}): RecipeView => ({
  layer: 'battuta-kit', layerKind: 'builtin', name, title, description: `${title}. Se lanza desde Recetas.`, invocation: `/battuta:${name}`,
  writable: false, enabled: true, hint: false, modelMayUse: false, fields: [length], needsFiles: true, problems: [], canLaunch: true, ...x,
});
const view = () => ({
  recipes: [
    { ...kitRecipe('kit-translate-document', 'Traducir un documento'), layer: 'user-local', layerKind: 'library' as const, writable: true, title: 'Mi traducción', description: 'La mía.' },
    kitRecipe('kit-summarize-document', 'Resumir un documento'),
    kitRecipe('kit-translate-document', 'Traducir un documento', { replaced: 'copy', canLaunch: false }),
    kitRecipe('kit-quote', 'Presupuesto', { replaced: 'taken', canLaunch: false }),
  ],
  proposals: [], bridge,
});
async function flush() { for (let i = 0; i < 6; i++) await act(async () => { await settle(); }); }
async function show(screen: 'library' | 'recipes') {
  projects.value = [shop];
  recipesView.value = view();
  server.routes['GET /api/recipes'] = view();
  const piece: LibraryPieceView = { kind: 'skill', name: 'kit-summarize-document', title: 'Resumir un documento', description: 'Resume un documento.', enabled: true, recipe: true, modelMayUse: false, problems: [], invocation: '/battuta:kit-summarize-document', sameNameIn: [] };
  const layers: LibraryLayerView[] = [
    { id: 'user-local', kind: 'library', writable: true, folder: '/home/.battuta/library/user-local', pieces: [] },
    { id: 'battuta-kit', kind: 'builtin', writable: false, folder: '', pieces: [piece] },
    { id: 'claude-user', kind: 'claude-user', writable: false, folder: '/home/.claude/skills', pieces: [] },
  ];
  libraryView.value = { layers, proposals: [], bridge };
  server.routes['GET /api/library'] = libraryView.value;
  await act(async () => { render(h(screen === 'library' ? Library : Recipes, {}), box); });
  await flush();
}
const buttons = (root: Element, label: string) => [...root.querySelectorAll<HTMLButtonElement>('button')].filter((b) => text(b).trim() === label);
const cardOf = (title: string) => [...box.querySelectorAll<HTMLButtonElement>('.rc-item')].find((c) => text(c.querySelector('.ds-row-title')!) === title)!;
/** The chosen recipe's canvas (its bar and the Vista or the form under it). */
const detailOf = () => box.querySelector('.ds-md-detail .ac-canvas')!;
/** Its «···»: the actions that are not «Lanzar». */
const menuOf = () => detailOf().querySelector('.ds-canvas-bar .ds-action-menu')!;
const launchOf = () => detailOf().querySelector<HTMLButtonElement>('.rc-launch');
afterEach(async () => {
  await act(async () => { render(null, box); });
  location.hash = '';
  routeQuery.value = new URLSearchParams();
  routeId.value = null;
  recipesView.value = null;
  libraryView.value = null;
  server.calls.length = 0;
});

test('Recetas: the kit in its own group after the person\'s recipes; its detail launches it or makes a copy', async () => {
  await show('recipes');
  const group = box.querySelector<HTMLElement>('section[aria-labelledby="rc-group-builtin"]')!;
  assert.ok(group, 'its own section');
  assert.match(text(group.querySelector('h2')!), /^Incluidas en Battuta · \d+$/);
  // The person's own come first, in their own group.
  const mine = cardOf('Mi traducción');
  assert.equal(group.contains(mine), false);
  const summarize = cardOf('Resumir un documento');
  assert.ok(group.contains(summarize));
  assert.equal(summarize.querySelectorAll('button').length, 0, 'the row only chooses');
  await act(async () => { summarize.click(); });
  await flush();
  assert.ok(launchOf(), '«Lanzar», the main action of its detail');
  assert.equal(detailOf().querySelector('.ds-canvas-bar .ds-btn--primary'), null, 'only once: at the end of its form');
  assert.equal(buttons(menuOf(), 'Hacer mi copia').length, 1);
  // «Hacer mi copia» asks the server to copy that one.
  await act(async () => { buttons(menuOf(), 'Hacer mi copia')[0]!.click(); });
  await flush();
  assert.deepEqual(server.to('POST /api/recipes/copy').at(-1)?.body, { layer: 'battuta-kit', name: 'kit-summarize-document' });
  // It opens on its form: the fields, with the list's labels (never its values).
  const field = detailOf().querySelector('.rc-form select')!;
  const options = [...field.querySelectorAll('option')].map((o) => [o.getAttribute('value'), text(o)]);
  assert.deepEqual(options.filter(([v]) => v), [['brief', 'Breve'], ['detailed', 'Detallado']]);
  const form = detailOf().querySelector('.rc-form')!;
  assert.equal([...form.querySelectorAll('button')].at(-1), launchOf(), 'the button ends the form');
  // The instructions and the command are for whoever looks for them: folded under the form, and read there.
  assert.doesNotMatch(text(detailOf()), /\/battuta:/);
  const fold = detailOf().querySelector<HTMLButtonElement>('.rc-instructions .ds-sheet-fold')!;
  assert.equal(text(fold), t.value('automate.canvas.instructions'));
  assert.equal(fold.getAttribute('aria-expanded'), 'false');
  await act(async () => { fold.click(); });
  await flush();
  assert.match(text(detailOf().querySelector('.rc-instructions')), /\/battuta:kit-summarize-document/);
  assert.ok(detailOf().querySelector('.rc-form'), 'the form stays');
  assert.deepEqual([...detailOf().querySelectorAll('[role="tab"]')].map((x) => text(x)), [t.value('automate.canvas.vista'), t.value('automate.canvas.runs')], 'its runs, even before the first launch');
});

test('Recetas: a kit recipe the person copied says «Usas tu copia»; one whose name a skill of theirs takes says so, never that', async () => {
  await show('recipes');
  const copied = cardOf('Traducir un documento');
  assert.match(text(copied), /Usas tu copia/);
  await act(async () => { copied.click(); });
  await flush();
  assert.equal(launchOf(), null, 'the copy is what runs: nothing to launch here');
  assert.equal(buttons(menuOf(), 'Ver la mía').length, 1);
  const taken = cardOf('Presupuesto');
  assert.match(text(taken), /Nombre ocupado/);
  assert.doesNotMatch(text(taken), /Usas tu copia/);
  // Its detail: the warning, and «Hacer mi copia» off (it would never write over the person's skill).
  await act(async () => { taken.click(); });
  await flush();
  const detail = detailOf();
  assert.match(text(detail), /Una skill tuya se llama igual/);
  assert.equal(detail.querySelector('.ds-canvas-bar .ds-btn--primary'), null, 'nothing to launch');
  // Off but reachable, saying why (the rule of menus).
  const copy = buttons(menuOf(), 'Hacer mi copia')[0]!;
  assert.equal(copy.getAttribute('aria-disabled'), 'true');
  assert.match(copy.getAttribute('data-tip') ?? '', /Una skill tuya se llama igual/);
  assert.equal(buttons(menuOf(), 'Ver la incluida').length, 1);
});

test('Skills: the kit\'s recipes live in Recetas, said in Tuyas\' ⓘ, and the address still opens one, read only', async () => {
  await show('library');
  assert.equal([...box.querySelectorAll('.lb-item')].filter((c) => text(c).includes('/battuta:kit-summarize-document')).length, 0, 'no row of a recipe of the kit here');
  // With nothing of the kit listed here, no «Incluidas en Battuta» group: where they are is said in Tuyas' ⓘ.
  const headings = [...box.querySelectorAll('.ds-group-heading h2')].map((h) => text(h));
  assert.ok(!headings.some((h) => h.startsWith('Incluidas en Battuta')), `no empty group: ${headings.join(' | ')}`);
  const mine = box.querySelector<HTMLButtonElement>('.ds-group-heading .ds-infotip-btn')!;
  assert.match(mine.dataset.tip ?? '', /La receta incluida en Battuta está en Recetas/);
  assert.equal(buttons(box, 'La receta incluida en Battuta está en Recetas.').length, 0, 'no line that leads there any more');
  // A search that only finds a recipe of the kit says where it is, never a bare «nothing».
  const search = box.querySelector<HTMLInputElement>('.ds-col-tools input.ds-col-search')!;
  await act(async () => { search.value = 'resume'; search.dispatchEvent(new Event('input', { bubbles: true })); });
  await flush();
  const lead = buttons(box, 'La receta incluida en Battuta está en Recetas.')[0];
  assert.ok(lead, 'where it lives, with the way there');
  await act(async () => { lead!.click(); });
  assert.equal(location.hash, '#/recipes');
  await act(async () => { search.value = ''; search.dispatchEvent(new Event('input', { bubbles: true })); });
  await flush();
  assert.equal(buttons(box, 'La receta incluida en Battuta está en Recetas.').length, 0, 'only while searching');
  // «Ver la incluida» from Recetas: the address opens it; on a phone, the detail in place of the list, with «Volver».
  await act(async () => { render(null, box); });
  routeId.value = 'kit-summarize-document';
  routeQuery.value = new URLSearchParams('layer=battuta-kit');
  await show('library');
  const md = box.querySelector('.ds-md')!;
  assert.equal(md.getAttribute('data-pane'), 'detail', 'opened in place of the list on a phone');
  const detail = md.querySelector('.ds-md-detail .ac-canvas')!;
  assert.match(text(detail), /Incluida en Battuta/);
  assert.match(text(detail), /Solo lectura|solo lectura/i);
  assert.equal(detail.querySelector('[role="tab"]'), null, 'read only: Vista, with no other tab');
  assert.equal(buttons(detail, 'Quitar').length, 0, 'nothing to remove or switch off');
  assert.equal(detail.querySelector('.ds-action-menu'), null, 'nor a menu for it');
  await act(async () => { buttons(md.querySelector('.ds-md-back')!, t.value('automate.backTo', { name: t.value('library.title') }))[0]!.click(); });
  await flush();
  assert.equal(location.hash, '#/library', '«Volver» clears the address too, so a reload does not open it again');
  assert.equal(md.getAttribute('data-pane'), 'list');
});

test('a 400 with fields in «Lanzar» puts each one next to its value and takes the focus there', async () => {
  server.routes['POST /api/recipes/launch'] = failure(400, 'invalid', { fields: [{ path: 'values.length', code: 'invalid_value' }] });
  await show('recipes');
  const onlyField = { ...kitRecipe('kit-only-field', 'Solo un dato'), needsFiles: false };
  recipesView.value = { ...recipesView.value!, recipes: [onlyField] };
  server.routes['GET /api/recipes'] = recipesView.value;
  await flush();
  const card = cardOf('Solo un dato');
  await act(async () => { card.click(); });
  await flush();
  // «▶ Lanzar» opens its form; the same button then sends it.
  await act(async () => { launchOf()!.click(); });
  await flush();
  const select = detailOf().querySelector<HTMLSelectElement>('.rc-form select')!;
  await act(async () => { select.value = 'brief'; select.dispatchEvent(new Event('change', { bubbles: true })); });
  await flush();
  const launch = launchOf()!;
  await act(async () => { launch.click(); });
  await flush();
  const value = box.querySelector('#rc-kit-only-field-length')!;
  assert.equal(value.getAttribute('aria-invalid'), 'true');
  assert.equal(value.getAttribute('aria-describedby'), 'rc-kit-only-field-length-help');
  assert.equal(text(box.querySelector('#rc-kit-only-field-length-help')!), t.value('api.invalid.value'));
  assert.equal(document.activeElement, value);
});

test('a first line that is a recipe from «/» is the recipe the session keeps; other words are not', async () => {
  const recipes = view().recipes;
  assert.deepEqual(launchedRecipe('/battuta:kit-translate-document\n\nTraduce esto', recipes), { name: 'kit-translate-document', layer: 'user-local' }, 'the copy, which is what runs');
  assert.deepEqual(launchedRecipe('  /battuta:kit-summarize-document  ', recipes), { name: 'kit-summarize-document', layer: 'battuta-kit' });
  assert.equal(launchedRecipe('/battuta:kit-quote', recipes), null, 'one that cannot launch is not marked');
  assert.equal(launchedRecipe('Resume esto', recipes), null);
  assert.equal(launchedRecipe('/battuta:kit-summarize-document', undefined), null);
});

test('a copy whose included recipe changed says so, shows both and can keep the copy as it is', async () => {
  await show('recipes');
  const changed = { ...kitRecipe('kit-summarize-document', 'Resumir un documento'), layer: 'user-local', layerKind: 'library' as const, writable: true, kitChanged: true as const };
  recipesView.value = { ...recipesView.value!, recipes: [changed, kitRecipe('kit-summarize-document', 'Resumir un documento')] };
  server.routes['GET /api/recipes'] = recipesView.value;
  await flush();
  await act(async () => { cardOf('Resumir un documento').click(); });
  await flush();
  const detail = detailOf();
  assert.match(text(detail), /La incluida ha cambiado/);
  assert.equal(buttons(detail, 'Ver qué cambió').length, 1);
  assert.equal(buttons(detail, 'Quedarme con la mía').length, 1);
  // «Ver qué cambió»: the included one now and the copy, line by line, in a dialog that closes.
  server.routes['GET /api/library/piece'] = (c: { query: URLSearchParams }) => ({ text: c.query.get('layer') === 'user-local' ? '# Mío' : '# Incluido' });
  await act(async () => { buttons(detail, 'Ver qué cambió')[0]!.click(); });
  await flush();
  const dialog = box.querySelector('[role="dialog"]')!;
  assert.match(text(dialog), /La incluida y tu copia/);
  assert.match(text(dialog), /- # Incluido/);
  assert.match(text(dialog), /\+ # Mío/);
  await act(async () => { buttons(dialog, 'Cerrar')[0]!.click(); });
  await flush();
  assert.equal(box.querySelector('[role="dialog"]'), null);
  // «Quedarme con la mía»: the server moves the mark; the copy is not touched by the page.
  await act(async () => { buttons(detail, 'Quedarme con la mía')[0]!.click(); });
  await flush();
  assert.deepEqual(server.to('POST /api/recipes/keep-mine').at(-1)?.body, { name: 'kit-summarize-document' });
});

test('the copy warning says what changed when the instructions are the same: the form', async () => {
  await show('recipes');
  const included = kitRecipe('kit-summarize-document', 'Resumir un documento');
  const copy = { ...included, layer: 'user-local', layerKind: 'library' as const, writable: true, kitChanged: true as const, fields: [] };
  recipesView.value = { ...recipesView.value!, recipes: [copy, included] };
  server.routes['GET /api/recipes'] = recipesView.value;
  await flush();
  await act(async () => { cardOf('Resumir un documento').click(); });
  await flush();
  server.routes['GET /api/library/piece'] = { text: '# Las mismas instrucciones' };
  await act(async () => { buttons(detailOf(), 'Ver qué cambió')[0]!.click(); });
  await flush();
  const dialog = box.querySelector('[role="dialog"]')!;
  assert.match(text(dialog), /Las instrucciones no cambian; sí el formulario de la receta/);
});

test('Recetas: a recipe whose form cannot be read says what to do, with its file folded under «Detalle técnico»', async () => {
  const broken = { ...kitRecipe('presupuesto', 'Presupuesto roto'), layer: 'user-local', layerKind: 'library' as const, writable: true, problems: ['schema-unreadable'], canLaunch: false };
  const v = { recipes: [broken], proposals: [], bridge };
  projects.value = [shop];
  recipesView.value = v;
  server.routes['GET /api/recipes'] = v;
  await act(async () => { render(h(Recipes, {}), box); });
  await flush();
  await act(async () => { cardOf('Presupuesto roto').click(); });
  await flush();
  const detail = detailOf();
  assert.ok(text(detail).includes(t.value('recipes.problem.schema-unreadable')), 'the plain sentence');
  const fold = detail.querySelector('details.tech-detail')!;
  assert.ok(fold, 'the detail is there');
  assert.equal(fold.hasAttribute('open'), false, 'folded');
  assert.equal(text(fold.querySelector('summary')!), t.value('common.techDetail'));
  assert.match(text(fold.querySelector('pre')!), /inputs\.schema\.json/);
});
