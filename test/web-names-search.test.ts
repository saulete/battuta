import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import { fakeServer, later, settle, stateOf, text, EMPTY_STATE_ROUTES } from './web-dom.ts';
import { MODULES } from '../src/shared/modules.ts';
import type { ProjectView, RecipesView, SearchHit } from '../src/shared/api.ts';
import type { TaskView, TasksView } from '../src/shared/tasks.ts';

/**
 * ⌘K and Buscar find tasks, routines and flows, recipes and deliverables by their name, and what
 * matches by name goes first. Only with their module on. Made-up data, drawn in jsdom.
 */
mock.timers.enable({ apis: ['setInterval'] });
const server = fakeServer(EMPTY_STATE_ROUTES);
const { appState } = await import('../web/src/store.ts');
const { projects } = await import('../web/src/sessions.ts');
const { tasksModel } = await import('../web/src/tasks.ts');
const { routinesView } = await import('../web/src/routines.ts');
const { recipesView } = await import('../web/src/recipes.ts');
const { render, h } = await import('preact');
const { act } = await import('preact/test-utils');
const { Palette, paletteOpen } = await import('../web/src/components/Palette.tsx');
const { Search } = await import('../web/src/screens/Search.tsx');

const built = MODULES.map((m) => m.id);
const withModules = (on: string[], lang: 'es' | 'en' = 'es') => stateOf({ lang, modules: { profile: 'custom', start: 'development', on, ask: false } });
const project = { id: 'p1', path: '/w/bufete', name: 'bufete', exists: true, hidden: false } as ProjectView;
const task = (id: string, name: string, more: Partial<TaskView> = {}) => ({ id, text: name, stage: 'backlog', project: null, placedAt: 1000, brief: null, criteria: null, delivery: null, ...more }) as TaskView;
const model = (open: TaskView[], done: TaskView[] = [], doneCount = done.length): TasksView => ({ open, done, doneCount, discarded: [task('gone', 'Martínez descartada', { stage: 'discarded' })] });
const deliverable = { id: 'd1', rel: 'contrato-martinez.docx', path: '/w/bufete/contrato-martinez.docx', name: 'contrato-martinez.docx', projectPath: '/w/bufete', at: Date.now() - 60_000, sessionId: 's9', sessionName: 'Contratos', kind: 'document', exists: true, kept: true, open: true };
const hit: SearchHit = { sessionId: 's1', name: 'Una charla', projectPath: '/w/bufete', kind: 'battuta', status: 'open', role: 'user', at: Date.now() - 60_000, snippet: 'llama a \u0002martinez\u0003', hits: 1 } as SearchHit;

function world(on = built, lang: 'es' | 'en' = 'es') {
  appState.value = withModules(on, lang);
  projects.value = [project];
  tasksModel.value = model([task('t1', 'Llamar a Martínez'), task('t2', 'Otra cosa')], [task('t3', 'Martínez: cerrar el caso', { stage: 'done', project: '/w/bufete' })]);
  routinesView.value = { ...routinesView.value, routines: [
    { id: 'r1', name: 'martinez-los-lunes', kind: 'ai', projectPath: '/w/bufete', createdAt: 1, runs: [] },
    { id: 'f1', name: 'martinez-facturas', kind: 'flow', projectPath: '/w/bufete', createdAt: 1, runs: [] },
  ] as never };
  recipesView.value = null;
  server.routes['GET /api/recipes'] = { recipes: [
    { name: 'resumir-martinez', title: 'Resumir lo de Martínez', layer: 'user-local', layerKind: 'library', enabled: true, fields: [] },
    { name: 'otra', title: 'Otra receta', layer: 'user-local', layerKind: 'library', enabled: true, fields: [] },
  ], proposals: [], bridge: {} } as unknown as RecipesView;
  server.routes['GET /api/search'] = { hits: [hit], indexing: false };
  server.routes['GET /api/search/documents'] = [];
  server.routes['GET /api/projects/p1/find'] = { files: [], branches: [] };
  server.routes['GET /api/tasks/search'] = { items: [], total: 0 };
  server.routes['GET /api/deliverables'] = (c: { query: URLSearchParams }) => ({ delivered: c.query.get('q') ? [deliverable] : [], suggested: [], deliveredTotal: 1, suggestedTotal: 0, supersededTotal: 0, projects: ['/w/bufete'] });
  server.calls.length = 0;
}

const box = document.createElement('div');
document.body.append(box);
const rows = () => [...box.querySelectorAll('.palette-row')] as HTMLElement[];
const labels = () => rows().map((r) => text(r.querySelector('.palette-label')));
const groupsShown = () => [...box.querySelectorAll('.palette-group')].map((g) => text(g));
async function calm() { for (let i = 0; i < 5; i++) await act(async () => { await settle(); }); }
async function openPalette() {
  await act(async () => { render(h(Palette, {}), box); });
  await act(async () => { paletteOpen.value = true; });
  await calm();
}
async function typeIn(sel: string, q: string, wait = 320) {
  const input = box.querySelector(sel) as HTMLInputElement;
  await act(async () => { input.value = q; input.dispatchEvent(new Event('input', { bubbles: true })); });
  await new Promise((r) => setTimeout(r, wait));
  await calm();
}
async function shut() {
  await act(async () => { paletteOpen.value = false; });
  await act(async () => { render(null, box); });
}

test('⌘K: tasks, routines, flows, recipes and deliverables by name, before what was said; without accents', async () => {
  world();
  await openPalette();
  await typeIn('.palette-input', 'martinez');
  assert.deepEqual(groupsShown(), ['Tareas', 'Rutinas', 'Recetas', 'Entregables', 'En las conversaciones']);
  assert.deepEqual(labels().slice(0, 6), [
    // The open ones before the done ones, whatever they start with.
    'Llamar a Martínez', 'Martínez: cerrar el caso',
    'martinez-los-lunes', 'martinez-facturas', 'Resumir lo de Martínez', 'contrato-martinez.docx',
  ]);
  assert.ok(!labels().includes('Martínez descartada'), 'a discarded task is not offered');
  assert.equal(rows()[0]!.getAttribute('aria-selected'), 'true', 'Intro opens what was looked for, not a new session');
  assert.match(text(rows()[0]), /Por empezar/);
  assert.match(text(rows()[1]), /bufete · Hecha/);
  assert.deepEqual(labels().slice(-2), ['Nueva sesión', 'Buscar «martinez» en todo, con filtros'], 'the ways on stay, last');
  const asked = server.to('GET /api/deliverables');
  assert.equal(asked.length, 1);
  assert.equal(asked[0]!.query.get('q'), 'martinez');
  assert.equal(asked[0]!.query.get('group'), '1');
  assert.equal(asked[0]!.query.get('brief'), '1');
  await shut();
});

test('⌘K: each one opens where it lives', async () => {
  const go: [string, string][] = [
    ['Llamar a Martínez', '#/tasks/t1'], ['martinez-los-lunes', '#/routines/r-r1'], ['martinez-facturas', '#/flows/r-f1'],
    ['Resumir lo de Martínez', '#/recipes/resumir-martinez'], ['contrato-martinez.docx', '#/deliverables?doc=d1'],
  ];
  for (const [name, address] of go) {
    world();
    await openPalette();
    await typeIn('.palette-input', 'martinez');
    await act(async () => { rows().find((r) => text(r.querySelector('.palette-label')) === name)!.click(); });
    assert.equal(location.hash, address);
    await shut();
  }
});

test('⌘K: a module that is off offers nothing and asks nothing', async () => {
  world(built.filter((id) => !['tasks', 'routines', 'recipes', 'deliverables'].includes(id)));
  await openPalette();
  await typeIn('.palette-input', 'martinez');
  assert.deepEqual(groupsShown(), ['En las conversaciones']);
  assert.equal(server.to('GET /api/deliverables').length + server.to('GET /api/recipes').length, 0);
  await shut();
});

test('⌘K with nothing typed is as it was: «Nueva sesión» first, nothing by name asked', async () => {
  world();
  await openPalette();
  assert.equal(labels()[0], 'Nueva sesión');
  assert.ok(!groupsShown().includes('Tareas'));
  assert.equal(server.to('GET /api/deliverables').length, 0);
  // Its own name keeps it first; and a screen by its name is above everything.
  await typeIn('.palette-input', 'nueva');
  assert.equal(labels()[0], 'Nueva sesión');
  await typeIn('.palette-input', 'tareas');
  assert.equal(labels()[0], 'Ir a Tareas');
  await shut();
});

test('⌘K: the deliverables that come late do not take the row chosen, and an answer to an older text is not shown', async () => {
  world();
  const slow = later<unknown>();
  server.routes['GET /api/deliverables'] = () => slow.promise;
  await openPalette();
  await typeIn('.palette-input', 'martinez');
  const input = box.querySelector('.palette-input') as HTMLInputElement;
  await act(async () => { input.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true })); });
  assert.equal(text(box.querySelector('.palette-row.on .palette-label')), 'Martínez: cerrar el caso');
  slow.resolve({ delivered: [deliverable], suggested: [], deliveredTotal: 1, projects: [] });
  await calm();
  assert.ok(labels().includes('contrato-martinez.docx'));
  assert.equal(text(box.querySelector('.palette-row.on .palette-label')), 'Martínez: cerrar el caso');
  server.routes['GET /api/deliverables'] = () => later<unknown>().promise;
  await typeIn('.palette-input', 'martinez xyz', 0);
  assert.ok(!labels().includes('contrato-martinez.docx'));
  await shut();
});

test('⌘K in English', async () => {
  world(built, 'en');
  await openPalette();
  await typeIn('.palette-input', 'martinez');
  assert.deepEqual(groupsShown(), ['Tasks', 'Routines', 'Recipes', 'Deliverables', 'In conversations']);
  await shut();
});

const sections = () => [...box.querySelectorAll('.bt-search-group')].map((x) => text(x));
const titles = () => [...box.querySelectorAll('.search-title')].map((x) => text(x));
async function openSearch() {
  history.replaceState(null, '', '#/search');
  await act(async () => { render(h(Search, {}), box); });
  await calm();
}

test('Buscar: by name first, each with its group and its count; a kind shows only its own', async () => {
  world();
  await openSearch();
  await typeIn('input[type=search]', 'martinez');
  assert.deepEqual(sections(), ['Tareas', 'Rutinas', 'Recetas', 'Entregables', 'En las conversaciones']);
  assert.deepEqual(titles(), ['Llamar a Martínez', 'Martínez: cerrar el caso', 'martinez-los-lunes', 'martinez-facturas', 'Resumir lo de Martínez', 'contrato-martinez.docx', 'Una charla']);
  const kinds = () => [...box.querySelectorAll('.bt-search-kinds button')] as HTMLElement[];
  assert.ok(kinds().some((k) => text(k) === 'Tareas · 2'), kinds().map((k) => text(k)).join('|'));
  assert.ok(kinds().some((k) => text(k) === 'Todo · 7'));
  await act(async () => { kinds().find((k) => text(k).startsWith('Rutinas'))!.click(); });
  assert.deepEqual(titles(), ['martinez-los-lunes', 'martinez-facturas']);
  await act(async () => { (box.querySelector('.bt-search-row') as HTMLElement).click(); });
  assert.equal(location.hash, '#/routines/r-r1');
  await act(async () => { render(null, box); });
});

test('Buscar: an old done task the page did not load is found; the server only answers by name', async () => {
  world();
  tasksModel.value = model([], [task('t3', 'Martínez: cerrar el caso', { stage: 'done' })], 900);
  server.routes['GET /api/tasks/search'] = { items: [task('old1', 'Martínez de 2024', { stage: 'done' }), task('old2', 'Solo en el encargo', { stage: 'done', brief: 'martinez' })], total: 2 };
  await openSearch();
  await typeIn('input[type=search]', 'martinez');
  assert.equal(server.to('GET /api/tasks/search')[0]!.query.get('stage'), 'done');
  assert.deepEqual(titles().slice(0, 2), ['Martínez: cerrar el caso', 'Martínez de 2024']);
  assert.ok(!titles().includes('Solo en el encargo'));
  await act(async () => { render(null, box); });
});

test('Buscar: the conversations failing does not hide what is found by name', async () => {
  world();
  server.routes['GET /api/search'] = () => { throw new Error('down'); };
  await openSearch();
  await typeIn('input[type=search]', 'martinez');
  assert.ok(titles().includes('Llamar a Martínez'));
  await act(async () => { render(null, box); });
});

test('Buscar: the project filter holds for them too, and with a time only what has one', async () => {
  world();
  await openSearch();
  await typeIn('input[type=search]', 'martinez');
  const pick = async (label: RegExp, item: string) => {
    await act(async () => { ([...box.querySelectorAll('.bt-search-filters button')].find((b) => label.test(text(b))) as HTMLElement).click(); });
    await act(async () => { ([...document.querySelectorAll('[role=menuitemradio]')].find((b) => text(b) === item) as HTMLElement).click(); });
    await new Promise((r) => setTimeout(r, 320));
    await calm();
  };
  await pick(/^Proyecto/, 'bufete');
  assert.deepEqual(titles(), ['Martínez: cerrar el caso', 'martinez-los-lunes', 'martinez-facturas', 'contrato-martinez.docx', 'Una charla']);
  assert.equal(server.to('GET /api/deliverables').at(-1)!.query.get('project'), '/w/bufete');
  await pick(/^Proyecto/, 'Todos los proyectos');
  await pick(/^Cuándo/, 'hoy');
  assert.deepEqual(titles(), ['contrato-martinez.docx', 'Una charla']);
  await act(async () => { render(null, box); });
});
