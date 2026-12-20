import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fakeServer, stateOf, settle, nextFrame, text, failure, later, EMPTY_STATE_ROUTES, type Call } from './web-dom.ts';
import { until } from './until.ts';
import type { TaskGroup, TaskOldMatchesView, TaskView } from '../src/shared/tasks.ts';

/** The server's tasks and the old search answer, through fake routes. */
let rows: TaskView[] = [];
let n = 0;
let searchAnswer: (c: Call) => unknown = () => ({ items: [], total: 0 });
const aTask = (b: { text: string; group?: TaskGroup; id?: string; over?: Partial<TaskView> }): TaskView => ({
  id: b.id ?? `task-${++n}-0000`, text: b.text, group: b.group ?? 'unsorted', stage: 'backlog',
  done: false, doneAt: null, placedAt: n, createdAt: n,
  project: null, assistant: null, model: null, brief: null, criteria: null, sessionId: null, originSessionId: null,
  createdBySession: false, parentId: null, delivery: null, startError: null, session: null, sessionMissing: false, hasHistory: false,
  ...b.over,
});
const oldTask = (id: string, title: string, over: Partial<TaskView> = {}): TaskView => aTask({
  id, text: title, over: { stage: 'done', done: true, doneAt: n, ...over },
});
const view = () => {
  const open = rows.filter((t) => t.stage !== 'done' && t.stage !== 'discarded').sort((a, b) => b.placedAt - a.placedAt);
  const done = rows.filter((t) => t.stage === 'done').sort((a, b) => (b.doneAt ?? 0) - (a.doneAt ?? 0));
  const discarded = rows.filter((t) => t.stage === 'discarded').sort((a, b) => b.placedAt - a.placedAt);
  return { open, done, doneCount: done.length, discarded };
};
const server = fakeServer({
  ...EMPTY_STATE_ROUTES,
  'GET /api/tasks': () => view(),
  'GET /api/tasks/search': (c: Call) => searchAnswer(c),
  'GET /api/tasks/*': (c: Call) => {
    const task = rows.find((x) => x.id === c.path.split('/')[3]);
    if (!task) return failure(404, 'not-found');
    return { task, events: [], slices: [], parent: null };
  },
  'POST /api/ui': () => undefined,
});

const { appState, routeId } = await import('../web/src/store.ts');
const { render, h } = await import('preact');
const { act } = await import('preact/test-utils');
const { TasksScreen } = await import('../web/src/screens/TasksScreen.tsx');
const { resetTaskList } = await import('../web/src/tasks.ts');

async function mount(lang: 'es' | 'en' = 'es', profile: 'office' | 'development' = 'office') {
  server.calls.length = 0;
  appState.value = stateOf({ lang, modules: { profile, start: profile, on: ['tasks'], ask: false } });
  resetTaskList();
  routeId.value = null;
  history.replaceState(null, '', '#/tasks');
  const box = document.createElement('div');
  document.body.append(box);
  await act(() => { render(h(TasksScreen, {}), box); });
  await settle();
  await nextFrame();
  return { box, unmount: async () => { await act(() => { render(null, box); }); box.remove(); } };
}

const search = (box: Element) => box.querySelector<HTMLInputElement>('.tk-search-slot input')!;
const typeSearch = async (box: Element, value: string) => {
  const i = search(box);
  await act(() => { i.value = value; i.dispatchEvent(new Event('input', { bubbles: true })); });
  await settle();
};
const oldToggle = (box: Element) => box.querySelector<HTMLButtonElement>('.tk-old-fold-toggle');
const oldRows = (box: Element) => [...box.querySelectorAll<HTMLElement>('.tk-old-fold .tk-table-row .tk-text')].map(text);
const doneToggle = (box: Element) => box.querySelector<HTMLButtonElement>('.tk-done-fold-toggle');

test('Oficina: the old matches come from the server with the search, say how many there are and show at most 50', async () => {
  rows = [aTask({ id: 'abierta', text: 'Abierta' })];
  const items = Array.from({ length: 50 }, (_, i) => oldTask(`vieja-${String(i).padStart(2, '0')}`, `Antigua ${i}`, { doneAt: 100 - i }));
  searchAnswer = () => ({ items, total: 60 } satisfies TaskOldMatchesView);
  const { box, unmount } = await mount('es', 'office');
  try {
    assert.equal(oldToggle(box), null, 'without a search there is no old matches line');
    await typeSearch(box, 'antigua');
    await until(() => !!oldToggle(box), 'the old matches line');
    const calls = server.to('GET /api/tasks/search');
    assert.equal(calls.length, 1);
    assert.equal(calls[0]!.query.get('q'), 'antigua');
    assert.equal(calls[0]!.query.get('stage'), null, 'every filter lets every old match through');
    assert.equal(text(oldToggle(box)), '60 más en hechas antiguas');
    assert.equal(oldToggle(box)!.getAttribute('aria-expanded'), 'false');
    assert.deepEqual(oldRows(box), [], 'closed, no old row is drawn');

    await act(() => { oldToggle(box)!.click(); });
    await settle();
    assert.equal(oldToggle(box)!.getAttribute('aria-expanded'), 'true');
    assert.deepEqual(oldRows(box), items.map((t) => t.text), 'the 50 the server sent, newest first');
    assert.ok(text(box).includes('Se muestran 50 de 60.'), 'and says how many of all are shown');
  } finally {
    await unmount();
  }
});

test('zero old matches: no line, and the table says nothing matches the search', async () => {
  rows = [aTask({ id: 'abierta', text: 'Abierta' })];
  searchAnswer = () => ({ items: [], total: 0 });
  const { box, unmount } = await mount();
  try {
    await typeSearch(box, 'nada');
    await until(() => server.to('GET /api/tasks/search').length === 1, 'the search on the server');
    await settle();
    await nextFrame();
    assert.equal(oldToggle(box), null);
    assert.ok(text(box).includes('Ninguna tarea coincide con «nada».'));
  } finally {
    await unmount();
  }
});

test('a task that is already loaded is not repeated among the old matches', async () => {
  const loaded = aTask({ id: 'cargada', text: 'Coincide cargada', over: { stage: 'done', done: true, doneAt: 300 } });
  rows = [aTask({ id: 'abierta', text: 'Abierta' }), loaded];
  const old = oldTask('cargada', 'Coincide cargada', { doneAt: 300 });
  searchAnswer = () => ({ items: [old, oldTask('vieja', 'Coincide antigua', { doneAt: 100 })], total: 2 });
  const { box, unmount } = await mount();
  try {
    await typeSearch(box, 'coincide');
    await until(() => !!oldToggle(box), 'the old matches line');
    await act(() => { oldToggle(box)!.click(); });
    await act(() => { doneToggle(box)!.click(); });
    await settle();
    assert.deepEqual(oldRows(box), ['Coincide antigua'], 'the loaded one is left out of the old fold');
    const titles = [...box.querySelectorAll<HTMLElement>('.tk-text')].map(text).filter((t) => t === 'Coincide cargada');
    assert.equal(titles.length, 1, 'the loaded task is drawn once, in Hechas');
  } finally {
    await unmount();
  }
});

test('English: the line and its fold speak English', async () => {
  rows = [aTask({ id: 'abierta', text: 'Open' })];
  searchAnswer = () => ({ items: [oldTask('vieja', 'Old match', { doneAt: 100 })], total: 1 });
  const { box, unmount } = await mount('en');
  try {
    await typeSearch(box, 'match');
    await until(() => !!oldToggle(box), 'the old matches line');
    assert.equal(text(oldToggle(box)), '1 more in old done tasks');
    await act(() => { oldToggle(box)!.click(); });
    await settle();
    assert.deepEqual(oldRows(box), ['Old match']);
    assert.ok(!text(box).includes('Se muestran'), 'no Spanish text in the English screen');
  } finally {
    await unmount();
  }
});

test('typing fast: an older answer never overwrites a newer search; clearing drops a pending answer', async () => {
  rows = [aTask({ id: 'abierta', text: 'Abierta' })];
  const first = later<unknown>();
  const second = later<unknown>();
  let call = 0;
  searchAnswer = () => (++call === 1 ? first.promise : second.promise);
  const { box, unmount } = await mount();
  try {
    await typeSearch(box, 'vieja');
    await typeSearch(box, 'nueva');
    assert.equal(server.to('GET /api/tasks/search').length, 2, 'both texts reached the server');
    second.resolve({ items: [oldTask('nueva', 'Respuesta nueva', { doneAt: 200 })], total: 1 });
    await until(() => !!oldToggle(box), 'the new answer');
    assert.equal(text(oldToggle(box)), '1 más en hechas antiguas');
    await act(() => { oldToggle(box)!.click(); });
    await settle();
    assert.deepEqual(oldRows(box), ['Respuesta nueva']);

    first.resolve({ items: [oldTask('vieja', 'Respuesta vieja', { doneAt: 100 })], total: 1 });
    await settle();
    await nextFrame();
    assert.equal(text(oldToggle(box)), '1 más en hechas antiguas');
    assert.deepEqual(oldRows(box), ['Respuesta nueva'], 'the late old answer did not replace the new one');

    const third = later<unknown>();
    searchAnswer = () => third.promise;
    await typeSearch(box, 'borrada');
    assert.equal(server.to('GET /api/tasks/search').length, 3);
    await act(() => { box.querySelector<HTMLButtonElement>('.tk-search-clear')!.click(); });
    await settle();
    third.resolve({ items: [oldTask('borrada', 'Respuesta borrada', { doneAt: 300 })], total: 1 });
    await settle();
    await nextFrame();
    assert.equal(oldToggle(box), null, 'cleared, the pending answer draws no line');
  } finally {
    await unmount();
  }
});
