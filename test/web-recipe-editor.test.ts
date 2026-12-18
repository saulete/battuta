import { test, mock, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { fakeServer, failure, settle, stateOf, text, EMPTY_STATE_ROUTES } from './web-dom.ts';
import type { LibraryView, PageEditView, RoutinesView } from '../src/shared/api.ts';

/**
 * «Nueva receta» (spec 6): a recipe or a skill of «Tuya» by hand. The name follows the title; a new
 * field gets an id from its title; the preview shows the real form, the session's message and the
 * files; leaving with changes asks. Changing an existing piece is «Editar» in «Automatizar», not this
 * editor. Made-up data.
 */
mock.timers.enable({ apis: ['setInterval'] });
location.hash = '#/recipes/_new?tab=edit';
const library: LibraryView = {
  layers: [
    { id: 'user-local', kind: 'library', writable: true, folder: '/h/lib', pieces: [{ kind: 'skill', name: 'conciliar', description: 'Concilia.', enabled: true, recipe: true, problems: [], invocation: '/battuta:conciliar' }] },
    { id: 'project:/w/tienda', kind: 'project', writable: false, folder: '/w/tienda/.claude/skills', pieces: [{ kind: 'skill', name: 'informe', description: 'x', enabled: true, problems: [], invocation: '/informe' }] },
  ],
} as never;
const editView: PageEditView = {
  name: 'conciliar', kind: 'recipe', description: 'Concilia las facturas. Úsala al cerrar el mes.', instructions: 'Usa el Mes y el Banco.', etag: 'tag-1',
  recipe: { title: 'Conciliar', fields: [{ id: 'month', title: 'Mes', options: [{ value: 'oct', label: 'Octubre' }] }, { id: 'bank', title: 'Banco' }], needsFiles: false, modelMayUse: false },
};
const server = fakeServer({
  ...EMPTY_STATE_ROUTES,
  'GET /api/library': library,
  'GET /api/library/edit': () => editView,
  'GET /api/library/piece': { text: '---\nname: conciliar\ndescription: Concilia las facturas. Úsala al cerrar el mes.\nlicense: MIT\nmetadata:\n  battuta-kind: "recipe"\n---\n\nUsa el Mes y el Banco.\n', etag: 'tag-1', editable: true },
  'POST /api/library/save': (c: { body: { name: string } }) => ({ name: c.body.name }),
  'GET /api/recipes': { recipes: [], proposals: [], bridge: { state: 'ok', claude: { version: '2.0.0', min: '1.0.0', tooOld: false, usingBundled: false } } },
});
const { appState, t } = await import('../web/src/store.ts');
const { routinesView } = await import('../web/src/routines.ts');
const { libraryView } = await import('../web/src/library.ts');
const { confirmState } = await import('../web/src/confirm.ts');
const { render, h } = await import('preact');
const { act } = await import('preact/test-utils');
const { Recipes } = await import('../web/src/screens/Recipes.tsx');
const tr = () => t.value;

const box = document.createElement('div');
document.body.append(box);
async function show(hash = '#/recipes/_new?tab=edit', on = ['recipes', 'library', 'routines']) {
  location.hash = hash;
  await act(async () => { window.dispatchEvent(new HashChangeEvent('hashchange')); });
  appState.value = stateOf({ lang: 'es', modules: { profile: 'office', start: 'office', on, ask: false } });
  libraryView.value = library;
  const view = { routines: [{ id: 'r1', name: 'cierre', projectPath: '/w', kind: 'ai', schedule: '0 9 1 * *', missed: 'once', notify: 'files', paused: false, createdAt: 1, lastCheck: 1, next: null, runs: [], recipe: { name: 'conciliar', values: { month: 'oct' } } }], scheduled: [], proposals: [], attention: [] } as RoutinesView;
  server.routes['GET /api/routines'] = view;
  routinesView.value = view;
  await act(async () => { render(null, box); });
  await act(async () => { render(h(Recipes, {}), box); });
  await act(() => settle(30));
}
async function click(el: Element | undefined | null) { assert.ok(el, 'the control is there'); await act(async () => { (el as HTMLElement).click(); }); await act(() => settle(20)); }
async function type(el: Element | null | undefined, value: string) {
  assert.ok(el);
  await act(async () => { (el as HTMLInputElement).value = value; el.dispatchEvent(new Event(el.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true })); });
  await act(() => settle(20));
}
const button = (label: string) => [...box.querySelectorAll<HTMLButtonElement>('button')].find((b) => text(b) === label || b.getAttribute('aria-label') === label);
const saved = () => server.calls.filter((c) => c.method === 'POST' && c.path === '/api/library/save').at(-1)?.body as Record<string, unknown> | undefined;
const fieldInputs = (i: number) => box.querySelectorAll('fieldset.re-row')[i]!.querySelectorAll<HTMLInputElement>('input.ds-input');

afterEach(async () => {
  await act(async () => { render(null, box); });
  server.calls.length = 0;
  server.routes['POST /api/library/save'] = (c: { body: { name: string } }) => ({ name: c.body.name });
  confirmState.value = null;
});

test('a new recipe: the name follows the title, new fields get ids from their titles, a value is inserted in the instructions', async () => {
  await show();
  await type(box.querySelector('#re-title'), 'Conciliar las facturas');
  assert.equal(box.querySelector<HTMLInputElement>('#re-name')!.value, 'conciliar-las-facturas');
  await type(box.querySelector('#re-desc'), 'Cruza facturas y extracto. Úsala al cerrar el mes.');
  await click(button(tr()('recipes.editor.addField')));
  await type(fieldInputs(0)[0], 'Mes del cierre');
  await type(box.querySelector('fieldset.re-row select'), 'list');
  await click(button(tr()('recipes.editor.addOption')));
  await type(box.querySelector('.re-option input'), 'Octubre');
  await click(button(tr()('recipes.editor.addField')));
  await type(fieldInputs(1)[0], 'Banco');
  await type(box.querySelector('#re-instructions'), 'Cruza el ');
  await click([...box.querySelectorAll('.ab-examples button')].find((b) => text(b) === 'Banco'));
  assert.match(box.querySelector<HTMLTextAreaElement>('#re-instructions')!.value, /Banco/);
  await click(button(tr()('recipes.editor.save')));
  const b = saved()!;
  assert.equal(b.mode, 'new');
  assert.equal(b.name, 'conciliar-las-facturas');
  assert.deepEqual(b.fields, [{ id: 'mes_del_cierre', title: 'Mes del cierre', options: [{ value: 'Octubre', label: 'Octubre' }] }, { id: 'banco', title: 'Banco' }]);
  assert.equal(location.hash, '#/recipes/conciliar-las-facturas');
});

test('the preview: tabs that are tabs, the real form, the session\'s message and the SKILL.md as it will be written', async () => {
  await show();
  await type(box.querySelector('#re-title'), 'Presupuesto');
  await type(box.querySelector('#re-desc'), 'Hace un presupuesto. Úsala cuando lo pidan.');
  await click(button(tr()('recipes.editor.addField')));
  await type(fieldInputs(0)[0], 'Cliente');
  const tabs = box.querySelectorAll('[role="tab"]');
  assert.equal(tabs.length, 3);
  assert.equal(box.querySelector('[role="tabpanel"]')!.getAttribute('aria-labelledby'), 're-tab-form');
  await type(box.querySelector('[role="tabpanel"] input'), 'Hostal Brisa');
  await click([...tabs].find((x) => text(x) === tr()('recipes.editor.tab.message')));
  assert.match(text(box.querySelector('[role="tabpanel"]')), /\/battuta:presupuesto Cliente: Hostal Brisa/);
  await click([...box.querySelectorAll('[role="tab"]')].find((x) => text(x) === tr()('recipes.editor.tab.files')));
  const files = text(box.querySelector('[role="tabpanel"]'));
  assert.match(files, /name: presupuesto/);
  assert.match(files, /battuta-kind/);
  assert.match(files, /inputs\.schema\.json/);
});

test('the editor only creates: an old «?edit=» address opens an empty new recipe; Recetas off allows only a skill', async () => {
  // Changing a piece is «Editar» in «Automatizar» now; the editor never loads one.
  await show('#/recipes/_new?tab=edit&edit=conciliar');
  assert.equal(box.querySelector<HTMLInputElement>('#re-name')!.value, '');
  assert.equal(box.querySelector<HTMLInputElement>('#re-name')!.readOnly, false);
  assert.equal(server.calls.some((c) => c.path === '/api/library/edit'), false, 'nothing loaded');
  // Recetas off: the editor under Skills, «Receta» not offered.
  const { Library } = await import('../web/src/screens/Library.tsx');
  location.hash = '#/library/_new?tab=edit';
  await act(async () => { window.dispatchEvent(new HashChangeEvent('hashchange')); });
  appState.value = stateOf({ lang: 'es', modules: { profile: 'office', start: 'office', on: ['library'], ask: false } });
  await act(async () => { render(null, box); });
  await act(async () => { render(h(Library, {}), box); });
  await act(() => settle(20));
  const recipeRadio = [...box.querySelectorAll<HTMLButtonElement>('.re-kind [role="radio"]')].find((x) => text(x) === tr()('recipes.editor.kindRecipe'))!;
  assert.equal(recipeRadio.disabled, true);
});

test('what is wrong is said before sending: two fields with the same question, no description; the same name in another layer is pointed out', async () => {
  await show();
  await type(box.querySelector('#re-title'), 'Informe');
  assert.match(text(box), new RegExp(tr()('recipes.editor.sameNameElsewhere').slice(0, 25)));
  await click(button(tr()('recipes.editor.addField')));
  await type(fieldInputs(0)[0], 'Mes');
  await click(button(tr()('recipes.editor.addField')));
  await type(fieldInputs(1)[0], 'mes');
  await click(button(tr()('recipes.editor.save')));
  const said = [...box.querySelectorAll('[role="alert"]')].map((x) => text(x)).join(' ');
  assert.match(said, new RegExp(tr()('recipes.editor.err.duplicateTitle').slice(0, 20)));
  assert.match(said, new RegExp(tr()('recipes.editor.err.noDescription').slice(0, 20)));
  assert.equal(saved(), undefined);
});

test('leaving with unsaved changes asks; staying puts the address back', async () => {
  await show();
  await type(box.querySelector('#re-title'), 'Algo');
  const ask = mock.method(window, 'confirm', () => false);
  location.hash = '#/routines';
  await act(async () => { window.dispatchEvent(new HashChangeEvent('hashchange')); });
  await act(() => settle(10));
  assert.equal(ask.mock.callCount(), 1);
  assert.equal(location.hash, '#/recipes/_new?tab=edit');
  assert.equal(box.querySelector<HTMLInputElement>('#re-title')?.value, 'Algo', 'what was typed is still there');
  ask.mock.restore();
  // Saying yes goes.
  const yes = mock.method(window, 'confirm', () => true);
  location.hash = '#/routines';
  await act(async () => { window.dispatchEvent(new HashChangeEvent('hashchange')); });
  await act(() => settle(10));
  assert.equal(location.hash, '#/routines');
  yes.mock.restore();
});

test('a new skill shows a SKILL.md without the recipe marks', async () => {
  await show();
  await type(box.querySelector('#re-title'), 'Notas');
  await click([...box.querySelectorAll('.re-kind [role="radio"]')].find((x) => text(x) === tr()('recipes.editor.kindSkill')));
  const files = text(box.querySelector('[role="tabpanel"]'));
  assert.match(files, /name: notas/);
  assert.doesNotMatch(files, /battuta-kind/);
});

test('a 400 on a field title goes next to that field', async () => {
  server.routes['POST /api/library/save'] = failure(400, 'invalid', { fields: [{ path: 'fields.0.title', code: 'too_small' }] });
  await show('#/recipes/_new?tab=edit');
  await type(box.querySelector('#re-title'), 'Presupuesto dos');
  await type(box.querySelector('#re-desc'), 'Hace un presupuesto. Úsalo al cerrar el mes.');
  await type(box.querySelector('#re-instructions'), 'Usa el Mes y el Banco.');
  await click(button(tr()('recipes.editor.addField')));
  await type(box.querySelector('#re-field-0-title'), 'Cliente');
  await click(box.querySelector('form.rn-steps button[type=submit]'));
  assert.ok(saved(), 'the save went');
  const title = box.querySelector('#re-field-0-title')!;
  assert.equal(title.getAttribute('aria-invalid'), 'true');
  assert.equal(title.getAttribute('aria-describedby'), 're-field-0-title-help');
  assert.equal(text(box.querySelector('#re-field-0-title-help')!), tr()('api.invalid.tooSmall'));
  assert.equal(document.activeElement, title);
});

test('a 400 with fields in the editor puts the note next to the field and takes the focus there', async () => {
  server.routes['POST /api/library/save'] = failure(400, 'invalid', { fields: [{ path: 'title', code: 'too_small' }] });
  await show('#/recipes/_new?tab=edit');
  await type(box.querySelector('#re-title'), 'Presupuesto');
  await type(box.querySelector('#re-desc'), 'Hace un presupuesto. Úsalo al cerrar el mes.');
  await type(box.querySelector('#re-instructions'), 'Usa el Mes y el Banco.');
  await click(box.querySelector('form.rn-steps button[type=submit]'));
  assert.ok(saved(), 'the save went');
  const title = box.querySelector('#re-title')!;
  assert.equal(title.getAttribute('aria-invalid'), 'true');
  assert.equal(title.getAttribute('aria-describedby'), 're-title-help');
  assert.equal(text(box.querySelector('#re-title-help')!), tr()('api.invalid.tooSmall'));
  assert.equal(document.activeElement, title);
});

test('its checkboxes are the design piece, with their own label', async () => {
  await show();
  const boxes = [...box.querySelectorAll<HTMLInputElement>('.re-check input')];
  assert.equal(boxes.length, 2, 'files and the model, each its own box');
  for (const input of boxes) assert.ok(input.classList.contains('ds-checkbox'), 'a Checkbox, not a hand-written box');
});
