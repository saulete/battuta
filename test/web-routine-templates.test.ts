import { test, mock, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { button, fakeServer, failure, settle, stateOf, text, EMPTY_STATE_ROUTES } from './web-dom.ts';
import type { ProjectView, RecipeView, RoutinesView, RoutineView } from '../src/shared/api.ts';
import type { ComponentChild } from 'preact';

/**
 * «Incluidas en Battuta» in Rutinas: the four templates under «Cómo» when there is no
 * routine and at the end of the list otherwise, only with Recetas on; «Usar» and «Hacer mi copia»
 * open a labelled form that makes nothing until «Crear». Made-up data.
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
  'POST /api/routines/templates/*': (c: { path: string; body: { own?: boolean } }) => ({ routine: routine(), reused: !!c.body.own }),
});
const { appState, t } = await import('../web/src/store.ts');
const { projects } = await import('../web/src/sessions.ts');
const { routinesView } = await import('../web/src/routines.ts');
const { recipesView } = await import('../web/src/recipes.ts');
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
  appState.value = stateOf({ lang: 'es', modules: { profile: 'office', start: 'office', on, ask: false } });
  projects.value = [project({}), project({ id: 'pd', path: '/h/Battuta/demo-project', name: 'Proyecto demo', demo: true, starred: true, lastActivity: 1 })];
  recipesView.value = { recipes: [kit('kit-new-documents', [{ id: 'folder', title: 'Carpeta', required: false, description: 'Opcional.' }])], proposals: [], bridge };
  const full = { routines: [], scheduled: [], proposals: [], attention: [], templates: TEMPLATES, ...v };
  server.routes['GET /api/routines'] = full;
  routinesView.value = full;
  await act(async () => { render(null, box); });
  await act(async () => { render(node, box); });
  await act(() => settle(20));
}
async function click(el: Element): Promise<void> {
  await act(async () => { (el as HTMLElement).click(); });
  await act(() => settle(20));
}
const group = () => box.querySelector<HTMLElement>('section[aria-labelledby="rt-templates-title"]');
const card = (title: string) => [...group()!.querySelectorAll('.rt-template')].find((c) => text(c.querySelector('.rt-card-name')) === title)!;

afterEach(async () => {
  await act(async () => { render(null, box); });
  toast.value = null;
  server.calls.length = 0;
});

test('with no routine, the four templates under «Cómo», each with its title, its line and when it runs', async () => {
  await show(h(Routines, {}));
  const g = group()!;
  assert.ok(g, 'its own group');
  assert.equal(text(g.querySelector('h2')), `${tr('routines.templates.title')} · 4`, 'a group heading like every other: «NOMBRE · n»');
  assert.equal(g.querySelector<HTMLButtonElement>('.ds-group-heading .ds-infotip-btn')?.dataset.tip, tr('routines.templates.lead'), 'its sentence behind the ⓘ');
  assert.equal(g.querySelector('.rt-templates-lead'), null, 'not a line in the list');
  const empty = box.querySelector('.rt-empty')!;
  assert.ok(empty.compareDocumentPosition(g) & Node.DOCUMENT_POSITION_FOLLOWING, 'after «Cómo»');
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
  assert.equal(use.getAttribute('aria-expanded'), 'true');
  const form = c.querySelector('form')!;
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
  const form = c.querySelector('form')!;
  assert.match(text(form), new RegExp(tr('routines.templates.withCopy').slice(0, 30)));
  await click(button(form, tr('routines.templates.create')));
  assert.equal((server.to('POST /api/routines/templates/weekly-report/use').at(-1)?.body as { own?: boolean }).own, true);
  assert.equal(toast.value?.text, tr('routines.templates.reused'));
  await click(button(c, tr('routines.templates.use')));
  const again = c.querySelector('form')!;
  await act(async () => { again.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); });
  await act(() => settle(20));
  assert.equal(c.querySelector('form'), null);
});

test('closing the form gives the focus back to the button that opened it: Escape, «Cancelar» and after «Crear»', async () => {
  await show(h(Routines, {}));
  const c = card('Resumen de la mañana');
  const use = button(c, tr('routines.templates.use'));
  await click(use);
  await act(async () => { c.querySelector('form')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); });
  await act(() => settle(20));
  assert.equal(document.activeElement, use);
  const copy = button(c, tr('routines.templates.copy'));
  await click(copy);
  await click(button(c.querySelector('form')!, tr('routines.templates.cancel')));
  assert.equal(c.querySelector('form'), null);
  assert.equal(document.activeElement, copy);
  await click(use);
  await click(button(c.querySelector('form')!, tr('routines.templates.create')));
  assert.equal(c.querySelector('form'), null);
  assert.equal(document.activeElement, use);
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
    await click(button(c.querySelector('form')!, tr('routines.templates.create')));
    assert.equal(text(c.querySelector('[role="alert"]')), tr('routines.templates.nameTaken'));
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
