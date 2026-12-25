import { test, mock, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { button, fakeServer, failure, settle, stateOf, text, EMPTY_STATE_ROUTES } from './web-dom.ts';
import type { ProjectView, RecipeView, RoutinesView, RoutineView } from '../src/shared/api.ts';
import type { ComponentChild } from 'preact';

/**
 * «Incluidas en Battuta» in Rutinas: the four templates at the end of the list, also when there is
 * no routine, only with Recetas on; «Usar» and «Hacer mi copia» open a labelled form beside the list
 * (its own address), with what to know before creating it, that makes nothing until «Crear».
 * Made-up data.
 */
mock.timers.enable({ apis: ['setInterval'] });
const bridge = { state: 'ok' as const, claude: { version: '2.0.0', min: '1.0.0', tooOld: false, usingBundled: false } };
const routine = (over: Partial<RoutineView> = {}): RoutineView => ({
  id: 'r9', name: 'Resumen de la mañana', projectPath: '/w/tienda', kind: 'ai', schedule: '0 8 * * *', missed: 'once', notify: 'files',
  paused: false, createdAt: 1, lastCheck: 1, next: null, runs: [], ...over,
});
const server = fakeServer({
  ...EMPTY_STATE_ROUTES,
  'GET /api/deliverables': { delivered: [], suggested: [], projects: [] },
  'GET /api/flows/included': { flows: [] },
  'GET /api/routines/preview': (c: { query: URLSearchParams }) => ({ valid: true, next: [Date.now() + 864e5], asked: c.query.get('schedule') }),
  'POST /api/routines/templates/*': (c: { path: string; body: { own?: boolean } }) => ({ routine: routine(), reused: !!c.body.own }),
});
const { appState, t } = await import('../web/src/store.ts');
const { projects } = await import('../web/src/sessions.ts');
const { routinesView } = await import('../web/src/routines.ts');
const { recipePrefill, recipeProject, recipesView } = await import('../web/src/recipes.ts');
const { forgetAutomateDrafts } = await import('../web/src/automate-kept.ts');
const { toast } = await import('../web/src/toast.ts');
const { defaults, setProviders } = await import('../web/src/models.ts');
const { shownModelText } = await import('../web/src/model-names.ts');
const { render, h } = await import('preact');
const { act } = await import('preact/test-utils');
const { Routines } = await import('../web/src/screens/routines/index.ts');
const tr = t.value;

const box = document.createElement('div');
document.body.append(box);
const project = (over: Partial<ProjectView>): ProjectView => ({ id: 'p1', path: '/w/tienda', name: 'tienda', exists: true, hidden: false, starred: false, worktrees: [], transcripts: 1, lastActivity: 5, ...over });
const kit = (name: string, fields: RecipeView['fields']): RecipeView => ({
  layer: 'battuta-kit', layerKind: 'builtin', name, title: name, description: name, invocation: `/battuta:${name}`, writable: false, enabled: true, hint: false, modelMayUse: false, fields, needsFiles: false, problems: [], canLaunch: true,
});
const TEMPLATES: NonNullable<RoutinesView['templates']> = [
  { id: 'morning-summary', recipe: 'kit-morning-summary', schedule: '0 8 * * *', time: '08:00' },
  { id: 'weekly-report', recipe: 'kit-weekly-report', schedule: '0 9 * * 1', time: '09:00' },
  { id: 'due-dates', recipe: 'kit-due-dates', schedule: '30 8 * * 1', time: '08:30' },
  { id: 'new-documents', recipe: 'kit-new-documents', schedule: '0 9 * * *', time: '09:00' },
];
async function show(node: ComponentChild, v: Partial<RoutinesView> = {}, on = ['routines', 'recipes', 'library']): Promise<void> {
  forgetAutomateDrafts();
  appState.value = stateOf({ lang: 'es', modules: { profile: 'office', start: 'office', on, ask: false } });
  projects.value = [project({}), project({ id: 'pd', path: '/h/Battuta/demo-project', name: 'Proyecto demo', demo: true, starred: true, lastActivity: 1 })];
  recipesView.value = { recipes: [kit('kit-new-documents', [{ id: 'folder', title: 'Carpeta', required: false, description: 'Opcional.' }])], proposals: [], bridge };
  const full = { routines: [], scheduled: [], proposals: [], attention: [], templates: TEMPLATES, ...v };
  server.routes['GET /api/routines'] = full;
  routinesView.value = full;
  await act(async () => { render(null, box); });
  location.hash = '#/routines';
  await navigated();
  await act(async () => { render(node, box); });
  await act(() => settle(20));
}
async function click(el: Element): Promise<void> {
  await act(async () => { (el as HTMLElement).click(); });
  await navigated();
}
/** The browser tells the page that the address changed. */
async function navigated(): Promise<void> {
  await act(async () => { window.dispatchEvent(new HashChangeEvent('hashchange')); });
  await act(() => settle(20));
}
const group = () => box.querySelector<HTMLElement>('section[aria-labelledby="rt-templates-title"]');
/** The form of an included one: in the detail, never in the narrow column. */
const formOf = () => box.querySelector<HTMLFormElement>('.ds-md-detail form')!;
const card = (title: string) => [...group()!.querySelectorAll('.rt-template')].find((c) => text(c.querySelector('.rt-card-name')) === title)!;

afterEach(async () => {
  await act(async () => { render(null, box); });
  toast.value = null;
  location.hash = '';
  server.calls.length = 0;
});

test('with no routine, the four templates in the list, each with its title, its line and when it runs', async () => {
  await show(h(Routines, {}));
  const g = group()!;
  assert.ok(g, 'its own group');
  assert.equal(text(g.querySelector('h2')), `${tr('routines.templates.title')} · 4`, 'a group heading like every other: «NOMBRE · n»');
  assert.equal(g.querySelector<HTMLButtonElement>('.ds-group-heading .ds-infotip-btn')?.dataset.tip, tr('routines.templates.lead'), 'its sentence behind the ⓘ');
  assert.equal(g.querySelector('.rt-templates-lead'), null, 'not a line in the list');
  const empty = box.querySelector('.ds-md-list .rt-empty')!;
  assert.ok(empty.compareDocumentPosition(g) & Node.DOCUMENT_POSITION_FOLLOWING, 'after what is said of having none');
  assert.deepEqual([...g.querySelectorAll('.rt-card-name')].map((x) => text(x)), ['Resumen de la mañana', 'Informe de la semana', 'Vencimientos de la semana', 'Documentos nuevos de una carpeta']);
  const weekly = card('Informe de la semana');
  assert.match(text(weekly), new RegExp(tr('routines.templates.weekly-report.line')));
  assert.equal(button(weekly, tr('routines.templates.use')).getAttribute('aria-label'), tr('routines.templates.useLabel', { name: 'Informe de la semana' }));
  assert.equal(button(weekly, tr('routines.templates.copy')).getAttribute('aria-label'), tr('routines.templates.copyLabel', { name: 'Informe de la semana' }));
});

test('«Usar»: a labelled form, the demo project first; nothing made until «Crear», then the template with what was chosen', async () => {
  await show(h(Routines, {}));
  const c = card('Documentos nuevos de una carpeta');
  const use = button(c, tr('routines.templates.use'));
  await click(use);
  assert.equal(location.hash, '#/routines/tpl-new-documents', 'its own address');
  assert.equal(button(c, tr('routines.templates.use')).getAttribute('aria-pressed'), 'true');
  assert.equal(c.querySelector('form'), null, 'not in the narrow column');
  const form = formOf();
  assert.equal(form.getAttribute('aria-label'), tr('routines.templates.formTitle', { name: 'Documentos nuevos de una carpeta' }));
  const byLabel = (label: string) => [...form.querySelectorAll<HTMLInputElement | HTMLSelectElement>('input, select')].find((f) => !!f.labels?.[0] && text(f.labels[0]) === label)!;
  const select = byLabel(tr('routines.templates.project')) as HTMLSelectElement;
  assert.ok(select, 'the project field has its label');
  assert.equal(select.value, '/h/Battuta/demo-project', 'the demo project first');
  assert.equal(document.activeElement, select);
  const time = byLabel(tr('routines.templates.time')) as HTMLInputElement;
  assert.equal(time.value, '09:00');
  const folder = form.querySelector<HTMLInputElement>('#tpl-new-documents-folder')!;
  assert.equal(folder.labels?.[0] ? text(folder.labels[0]) : null, 'Carpeta');
  assert.equal(server.calls.filter((x) => x.method === 'POST').length, 0, 'nothing yet');
  await act(async () => {
    const f = form.querySelector<HTMLInputElement>('#tpl-new-documents-folder')!;
    f.value = 'inbox'; f.dispatchEvent(new Event('input', { bubbles: true }));
    time.value = '07:15'; time.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await click(button(form, tr('routines.templates.create')));
  assert.deepEqual(server.to('POST /api/routines/templates/new-documents/use').map((x) => x.body), [{ projectPath: '/h/Battuta/demo-project', time: '07:15', values: { folder: 'inbox' } }]);
  assert.equal(toast.value?.text, tr('routines.templates.created', { name: 'Resumen de la mañana' }));
});

test('«Hacer mi copia» says the copy goes to the Library and sends `own`; a copy already there is said; Escape closes the form', async () => {
  await show(h(Routines, {}));
  const c = card('Informe de la semana');
  await click(button(c, tr('routines.templates.copy')));
  const form = formOf();
  assert.match(text(form), new RegExp(tr('routines.templates.withCopy').slice(0, 30)));
  await click(button(form, tr('routines.templates.create')));
  assert.equal((server.to('POST /api/routines/templates/weekly-report/use').at(-1)?.body as { own?: boolean }).own, true);
  assert.equal(toast.value?.text, tr('routines.templates.reused'));
  await click(button(c, tr('routines.templates.use')));
  const again = formOf();
  await act(async () => { again.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); });
  await act(() => settle(20));
  assert.equal(formOf(), null);
});

test('closing the form gives the focus back to the button that opened it: Escape and «Cancelar»; after «Crear» it goes to the new routine', async () => {
  await show(h(Routines, {}));
  const c = card('Resumen de la mañana');
  const use = button(c, tr('routines.templates.use'));
  await click(use);
  await act(async () => { formOf().dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); });
  await act(() => settle(20));
  assert.equal(document.activeElement, use);
  const copy = button(c, tr('routines.templates.copy'));
  await click(copy);
  await click(button(formOf(), tr('routines.templates.cancel')));
  assert.equal(formOf(), null);
  assert.equal(document.activeElement, copy);
  await click(use);
  server.routes['GET /api/routines'] = { routines: [routine()], scheduled: [], proposals: [], attention: [], templates: TEMPLATES };
  await click(button(formOf(), tr('routines.templates.create')));
  await navigated();
  assert.equal(location.hash, '#/routines/r-r9');
  assert.equal(document.activeElement, box.querySelector('.ds-md-detail .ds-detail-title'), 'the new routine\'s name');
});

test('before «Crear» it says when it runs and its next time, that it spends AI, that Battuta must be running, and how to try it once', async () => {
  await show(h(Routines, {}));
  await click(button(card('Documentos nuevos de una carpeta'), tr('routines.templates.use')));
  const facts = () => text(formOf().querySelector('.rt-facts'));
  assert.match(facts(), /Cada día a las 09:00 · la próxima, mañana/);
  assert.ok(facts().includes(tr('routines.facts.aiYes')));
  assert.ok(facts().includes(tr('routines.facts.onlyRunning')));
  const time = formOf().querySelector<HTMLInputElement>('input[type="time"]')!;
  await act(async () => { time.value = '07:15'; time.dispatchEvent(new Event('input', { bubbles: true })); });
  await act(() => settle(20));
  assert.match(facts(), /Cada día a las 07:15/, 'at the time of the form');
  assert.equal(server.calls.filter((x) => x.path.includes('/routines/preview')).at(-1)?.query.get('schedule'), '15 7 * * *');
  // Trying it is the recipe's own form, filled with what is here: launched there, by the person.
  const folder = formOf().querySelector<HTMLInputElement>('#tpl-new-documents-folder')!;
  await act(async () => { folder.value = 'inbox'; folder.dispatchEvent(new Event('input', { bubbles: true })); });
  await click(button(formOf(), tr('routines.facts.tryTemplateGo')));
  assert.equal(location.hash, '#/recipes/kit-new-documents');
  assert.deepEqual(recipePrefill.value, { name: 'kit-new-documents', values: { folder: 'inbox' }, picked: [] });
  assert.equal(recipeProject.value, '/h/Battuta/demo-project');
  assert.equal(server.calls.filter((x) => x.method === 'POST').length, 0, 'nothing launched nor created');
  recipePrefill.value = null;
  recipeProject.value = null;
});

/** What the form says now: its project, its time and its field. */
const filled = () => { const f = formOf(); return [f.querySelector('select')!.value, f.querySelector<HTMLInputElement>('input[type="time"]')!.value, f.querySelector<HTMLInputElement>('#tpl-new-documents-folder')!.value]; };
async function fill(path: string, at: string, folder: string) {
  const f = formOf();
  const put = async (el: HTMLInputElement | HTMLSelectElement, value: string, event: string) => { await act(async () => { el.value = value; el.dispatchEvent(new Event(event, { bubbles: true })); }); };
  await put(f.querySelector('select')!, path, 'change');
  await put(f.querySelector<HTMLInputElement>('input[type="time"]')!, at, 'input');
  await put(f.querySelector<HTMLInputElement>('#tpl-new-documents-folder')!, folder, 'input');
}

test('what was filled comes back after trying it, with Back or opening it again; «Cancelar» and «Crear» empty it', async () => {
  await show(h(Routines, {}));
  const use = () => click(button(card('Documentos nuevos de una carpeta'), tr('routines.templates.use')));
  const START = ['/h/Battuta/demo-project', '09:00', ''];
  await use();
  await fill('/w/tienda', '07:15', 'cliente Acme');
  // The recipe's page takes the place of the whole tab; Back is the same address again.
  const away = async (back: string) => {
    await act(async () => { render(null, box); });
    location.hash = back;
    await navigated();
    await act(async () => { render(h(Routines, {}), box); });
    await act(() => settle(20));
  };
  await click(button(formOf(), tr('routines.facts.tryTemplateGo')));
  await away('#/routines/tpl-new-documents');
  assert.deepEqual(filled(), ['/w/tienda', '07:15', 'cliente Acme'], 'with Back');
  await away('#/routines');
  await use();
  assert.deepEqual(filled(), ['/w/tienda', '07:15', 'cliente Acme'], 'from the list');
  await click(button(formOf(), tr('routines.templates.cancel')));
  await use();
  assert.deepEqual(filled(), START, 'cancelled');
  await fill('/w/tienda', '07:15', 'inbox');
  await click(button(formOf(), tr('routines.templates.create')));
  location.hash = '#/routines/tpl-new-documents';
  await navigated();
  assert.deepEqual(filled(), START, 'created');
  recipePrefill.value = null;
  recipeProject.value = null;
});

test('filled in the project of a filter, it never comes back in another one', async () => {
  await show(h(Routines, {}));
  location.hash = '#/routines/tpl-new-documents?project=p1';
  await navigated();
  assert.equal(filled()[0], '/w/tienda');
  const time = formOf().querySelector<HTMLInputElement>('input[type="time"]')!;
  await act(async () => { time.value = '07:15'; time.dispatchEvent(new Event('input', { bubbles: true })); });
  location.hash = '#/routines';
  await navigated();
  await click(button(card('Documentos nuevos de una carpeta'), tr('routines.templates.use')));
  assert.deepEqual(filled(), ['/w/tienda', '07:15', '']);
});

test('on a phone, back from the form the focus goes to its «Usar», also when the example opened it', async () => {
  const was = globalThis.matchMedia;
  globalThis.matchMedia = ((q: string) => ({ matches: q.includes('max-width'), media: q, addEventListener() {}, removeEventListener() {} })) as never;
  try {
    await show(h(Routines, {}));
    const use = button(card('Informe de la semana'), tr('routines.templates.use'));
    for (const back of [() => button(formOf(), tr('routines.templates.cancel')), () => button(box, tr('automate.backTo', { name: tr('routines.title') }))]) {
      use.focus();
      await click(use);
      assert.notEqual(document.activeElement, use);
      await click(back());
      assert.equal(document.activeElement, use);
    }
  } finally { globalThis.matchMedia = was; }
});

test('an address of an included one that is not offered any more is the home; «Hacer mi copia» has its own', async () => {
  await show(h(Routines, {}));
  location.hash = '#/routines/tpl-gone';
  await navigated();
  assert.equal(formOf(), null);
  assert.ok(box.querySelector('.ah-home'));
  location.hash = '#/routines/tpl-weekly-report?project=p1&own=1';
  await navigated();
  assert.equal(formOf().querySelector('select')!.value, '/w/tienda', 'the project of the address, as the box');
  assert.ok(text(formOf()).includes(tr('routines.templates.withCopy')));
});

test('a routine made from a template says the model its runs use: the default one, never «claude/default»', async () => {
  defaults.value = { ...defaults.value, model: 'ollama-cloud/gpt-oss:120b' };
  // A provider the person has, serving Claude Code: its model is the one the runs use.
  setProviders([{ id: 'ollama-cloud', preset: 'ollama-cloud', name: 'Ollama Cloud', baseUrl: 'https://ollama.com', fastModel: null, models: [], needsKey: true, keyHint: 'ab12', flatRate: true, keyUrl: null, assistants: ['claude-code'] }]);
  // The model its runs use is in the routine's Ajustes tab, where a person changes it.
  const openSettings = async () => {
    const row = box.querySelector<HTMLElement>('.ds-md-list .ds-row');
    if (row) await click(row);
    const tab = [...box.querySelectorAll<HTMLButtonElement>('[role="tab"]')].find((b) => text(b) === tr('automate.canvas.settings'));
    assert.ok(tab, 'the Ajustes tab');
    await click(tab);
  };
  try {
    await show(h(Routines, {}), { routines: [routine({ template: 'morning-summary', permissionMode: 'acceptEdits' })] });
    await openSettings();
    const detail = text(box.querySelector('.ds-md-detail'));
    assert.ok(detail.includes(tr('routines.templates.defaultModelNamed', { model: shownModelText('ollama-cloud/gpt-oss:120b') })), detail);
    assert.doesNotMatch(detail, /claude\/default/);
    defaults.value = { ...defaults.value, model: null };
    await show(h(Routines, {}), { routines: [routine({ template: 'morning-summary', permissionMode: 'acceptEdits' })] });
    await openSettings();
    assert.ok(text(box.querySelector('.ds-md-detail')).includes(tr('routines.templates.defaultModel')));
  } finally { defaults.value = { ...defaults.value, model: null }; setProviders([]); }
});

test('a refusal is said in the form, and nothing else changes', async () => {
  await show(h(Routines, {}));
  const before = server.routes['POST /api/routines/templates/*'];
  server.routes['POST /api/routines/templates/*'] = failure(409, 'name-taken');
  try {
    const c = card('Vencimientos de la semana');
    await click(button(c, tr('routines.templates.copy')));
    await click(button(formOf(), tr('routines.templates.create')));
    assert.equal(text(formOf().querySelector('[role="alert"]')), tr('routines.templates.nameTaken'));
  } finally { server.routes['POST /api/routines/templates/*'] = before; }
});

test('with routines, the group is at the end of the list; with Recetas off there is none', async () => {
  await show(h(Routines, {}), { routines: [routine()] });
  const list = box.querySelector('.rt-list')!;
  assert.equal(list.lastElementChild, group());
  await show(h(Routines, {}), {}, ['routines']);
  assert.equal(group(), null);
});

test('a paused routine\'s row says it is paused where the schedule goes, never an hour it will not run at', async () => {
  const upcoming = new Date(2030, 0, 2, 3, 17).getTime();
  await show(h(Routines, {}), { routines: [routine({ paused: true, upcoming })] });
  const row = box.querySelector('.rt-item-facts');
  assert.ok(row, 'the row of the paused routine');
  assert.ok(text(row).startsWith(t.value('routines.groupName.paused')), 'paused, then its project');
  assert.ok(!text(row).includes(new Intl.DateTimeFormat('es', { hour: 'numeric', minute: '2-digit' }).format(upcoming)), text(row));
});
