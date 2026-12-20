import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fakeServer, stateOf, settle, nextFrame, text, button, failure, dom, summaryOf, EMPTY_STATE_ROUTES, type Call } from './web-dom.ts';
import { defaultTasksPrefs, type TaskGroup, type TaskView, type TasksPrefs } from '../src/shared/tasks.ts';

/** The server's tasks, kept here: the table's reads and writes go through these fake routes. */
let rows: TaskView[] = [];
let n = 0;
/** Done tasks the API counts but does not send: the table shows the latest ones. */
let olderDone = 0;
const aTask = (b: { text: string; group?: TaskGroup; id?: string; over?: Partial<TaskView> }): TaskView => ({
  id: b.id ?? `task-${++n}-0000`, text: b.text, group: b.group ?? 'unsorted', stage: 'backlog',
  done: false, doneAt: null, placedAt: n, createdAt: n,
  project: null, assistant: null, model: null, brief: null, criteria: null, sessionId: null, originSessionId: null, createdBySession: false, parentId: null,
  delivery: null, startError: null, session: null, sessionMissing: false, hasHistory: false,
  ...b.over,
});
const view = () => {
  const open = rows.filter((t) => t.stage !== 'done' && t.stage !== 'discarded').sort((a, b) => b.placedAt - a.placedAt);
  const done = rows.filter((t) => t.stage === 'done').sort((a, b) => (b.doneAt ?? 0) - (a.doneAt ?? 0));
  const discarded = rows.filter((t) => t.stage === 'discarded').sort((a, b) => b.placedAt - a.placedAt);
  return { open, done, doneCount: done.length + olderDone, discarded };
};
const server = fakeServer({
  ...EMPTY_STATE_ROUTES,
  'GET /api/tasks': () => view(),
  'GET /api/tasks/*': (c: Call) => {
    const task = rows.find((x) => x.id === c.path.split('/')[3]);
    if (!task) return failure(404, 'not-found');
    return { task, events: [], slices: rows.filter((x) => x.parentId === task.id), parent: rows.find((x) => x.id === task.parentId) ?? null };
  },
  'POST /api/tasks': (c: Call) => {
    const b = c.body as { text: string; group?: TaskGroup; project?: string | null };
    const task = aTask({ text: b.text, ...(b.group ? { group: b.group } : {}), ...(b.project !== undefined ? { over: { project: b.project } } : {}) });
    rows.push(task);
    return task;
  },
  'POST /api/tasks/*': (c: Call) => {
    const [, , , id, what] = c.path.split('/');
    const task = rows.find((x) => x.id === id);
    if (!task) return failure(404, 'not-found');
    n++;
    if (what === 'remove') { rows = rows.filter((x) => x !== task); return undefined; }
    if (what === 'discard') { task.stage = 'discarded'; task.done = false; task.doneAt = null; task.placedAt = n; return task; }
    if (what === 'reopen') { task.stage = 'backlog'; task.done = false; task.doneAt = null; task.placedAt = n; return task; }
    if (what === 'accept') { task.stage = 'done'; task.done = true; task.doneAt = n; return task; }
    if (what === 'deliver') { task.stage = 'review'; task.delivery = { summary: 'Listo', files: [], at: n }; return task; }
    const b = c.body as { text?: string; group?: TaskGroup; done?: boolean };
    if (b.text !== undefined) task.text = b.text;
    if (b.group) { task.group = b.group; task.placedAt = n; }
    if (b.done !== undefined) {
      task.done = b.done; task.stage = b.done ? 'done' : 'backlog'; task.doneAt = b.done ? n : null;
      if (!b.done) { task.placedAt = n; task.sessionId = null; task.delivery = null; }
    }
    return task;
  },
  'POST /api/ui': () => undefined,
  'POST /api/sessions/s-table/interrupt': () => undefined,
});

const { appState, routeId } = await import('../web/src/store.ts');
const { render, h } = await import('preact');
const { act } = await import('preact/test-utils');
const { toast } = await import('../web/src/toast.ts');
const { TasksScreen } = await import('../web/src/screens/TasksScreen.tsx');
const { resetTaskList } = await import('../web/src/tasks.ts');

/** What «Copiar enlace» put on the clipboard, and whether the clipboard is there. */
const copied: string[] = [];
let clipboardWorks = true;
const clipboard = { writeText: async (s: string) => { if (!clipboardWorks) throw new Error('denied'); copied.push(s); } };
Object.defineProperty(navigator, 'clipboard', { configurable: true, value: clipboard });

async function mount(withBoard = false, older = 0, tasks?: TasksPrefs) {
  server.calls.length = 0;
  olderDone = older;
  const defaults = defaultTasksPrefs();
  appState.value = stateOf({ lang: 'es', ui: { ...stateOf().ui, ...(tasks ? { tasks } : withBoard ? { tasks: { ...defaults, view: 'board' } } : {}) } });
  resetTaskList();
  // The tasks address is part of the screen state: every test starts on the list, with nothing open.
  routeId.value = null;
  history.replaceState(null, '', '#/tasks');
  const box = document.createElement('div');
  document.body.append(box);
  await act(() => { render(h(TasksScreen, {}), box); });
  await settle();
  await nextFrame();
  return { box, unmount: async () => { await act(() => { render(null, box); }); box.remove(); } };
}

const table = (box: Element) => box.querySelector<HTMLTableElement>('.tk-table')!;
const doneTable = (box: Element) => box.querySelectorAll<HTMLTableElement>('.tk-table')[1] ?? null;
const headers = (box: Element) => [...table(box).querySelectorAll('thead th')].map(text);
const row = (box: Element, label: string): HTMLTableRowElement => [...box.querySelectorAll<HTMLTableRowElement>('.tk-table-row')].find((tr) => text(tr.querySelector('.tk-text')) === label)!;
/** The main table's rows: the done ones live in their own fold, when it is open. */
const titles = (box: Element) => [...table(box).querySelectorAll<HTMLElement>('.tk-table-row .tk-text')].map((x) => text(x));
const doneTitles = (box: Element) => [...(doneTable(box)?.querySelectorAll<HTMLElement>('.tk-table-row .tk-text') ?? [])].map((x) => text(x));
const doneToggle = (box: Element) => box.querySelector<HTMLButtonElement>('.tk-done-fold-toggle');
const openDone = async (box: Element) => {
  const toggle = doneToggle(box);
  if (toggle && toggle.getAttribute('aria-expanded') !== 'true') {
    await act(() => { toggle.click(); });
    await settle();
  }
};
const cell = (tr: Element, index: number) => tr.querySelectorAll(':scope > th, :scope > td')[index]!;
/** «Filtros»: the table's one button for project, state, when and order (`FilterPopover`). */
const filtersButton = (box: Element) => box.querySelector<HTMLButtonElement>('.tk-table-tools .ds-filter-trigger')!;
const filtersOpen = (box: Element) => filtersButton(box).getAttribute('aria-expanded') === 'true';
const openFilters = async (box: Element) => {
  if (filtersOpen(box)) return;
  await act(() => { filtersButton(box).click(); });
  await settle();
};
const closeFilters = async (box: Element) => {
  if (!filtersOpen(box)) return;
  await act(() => { box.querySelector<HTMLButtonElement>('.ds-filter-pop-head .ds-icon-btn, .ds-filter-pop-head button')!.click(); });
  await settle();
};
const filterGroup = (box: Element, legend: string) => [...box.querySelectorAll<HTMLFieldSetElement>('.ds-filter-pop fieldset')].find((f) => text(f.querySelector('legend')) === legend)!;
/** The value chosen in one of the groups, read with the popover open and closed again. */
const filterValue = async (box: Element, legend: string) => {
  await openFilters(box);
  const value = filterGroup(box, legend).querySelector<HTMLInputElement>('input:checked')!.value;
  await closeFilters(box);
  return value;
};
/** Clicks the option itself, as a person does, and closes the popover. */
const pick = async (box: Element, legend: string, value: string) => {
  await openFilters(box);
  const input = [...filterGroup(box, legend).querySelectorAll<HTMLInputElement>('input')].find((i) => i.value === value)!;
  await act(() => { input.click(); });
  await settle();
  await closeFilters(box);
};
const search = (box: Element) => box.querySelector<HTMLInputElement>('.tk-search-slot input')!;
const typeSearch = async (box: Element, value: string) => {
  const i = search(box);
  await act(() => { i.value = value; i.dispatchEvent(new Event('input', { bubbles: true })); });
  await settle();
};
/** «Expandir todas» / «Contraer todas»: an option of the table's «···». */
const expandAll = (box: Element) => box.querySelector<HTMLButtonElement>('.tk-table-more [role="menuitem"]')!;
const expandLive = (box: Element) => text(box.querySelector('.tk-expand-live')!);
const chipLabels = (box: Element) => [...box.querySelectorAll<HTMLElement>('.tk-active-chips .ds-chip-label')].map(text);
const chipRemove = (box: Element, label: string) =>
  [...box.querySelectorAll<HTMLElement>('.tk-active-chips .ds-chip')].find((chip) => text(chip.querySelector('.ds-chip-label')) === label)!
    .querySelector<HTMLButtonElement>('.ds-chip-remove')!;
const clearChips = (box: Element) => box.querySelector<HTMLButtonElement>('.tk-chips-clear');
const liveAnnouncement = (box: Element) => text(box.querySelector('.tk-chips-live')!);
const createProject = (box: Element) => [...box.querySelectorAll<HTMLElement>('.tk-new .ds-field')].find((f) => text(f.querySelector('.ds-field-label')).includes('Proyecto'))!.querySelector('select')!;
const choose = async (select: HTMLSelectElement, value: string) => {
  await act(() => { select.value = value; select.dispatchEvent(new Event('change', { bubbles: true })); });
  await settle();
};
const openMenu = async (tr: Element) => {
  const summary = tr.querySelector<HTMLElement>('.ds-action-trigger')!;
  await act(() => { summary.click(); });
  await settle();
};
const menuItems = (tr: Element) => [...tr.querySelectorAll<HTMLElement>('[role="menuitem"]')].map(text);
const menuHeadings = (tr: Element) => [...tr.querySelectorAll<HTMLElement>('.ds-menu-heading')].map(text);
const chooseMenu = async (tr: Element, label: string) => {
  await openMenu(tr);
  const item = [...tr.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].find((b) => text(b) === label)!;
  assert.ok(item, `the menu has «${label}»`);
  await act(() => { item.click(); });
  await settle();
  await nextFrame();
};
const session = (over: Partial<NonNullable<TaskView['session']>> = {}): NonNullable<TaskView['session']> => ({
  id: 's-table', state: 'running', status: 'open', lastTurnOk: null, cwd: '/p', projectPath: '/p', assistant: 'claude-code', asks: 0, startError: null, ...over,
});

test('the table\'s project filter is the create box default, and another project can be chosen', async () => {
  rows = [aTask({ id: 'p-task', text: 'Ya existe', over: { project: '/proyecto-uno' } })];
  const { projects } = await import('../web/src/sessions.ts');
  projects.value = [
    { id: 'p1', path: '/proyecto-uno', name: 'Uno', exists: true, hidden: false, starred: false, worktrees: [], transcripts: 0, lastActivity: 0 },
    { id: 'p2', path: '/proyecto-dos', name: 'Dos', exists: true, hidden: false, starred: false, worktrees: [], transcripts: 0, lastActivity: 0 },
  ];
  const { box, unmount } = await mount();
  try {
    const create = () => createProject(box);
    assert.equal(create().value, '', 'without a filter, no project, as today');
    await pick(box, 'Proyecto', '/proyecto-uno');
    assert.equal(create().value, '/proyecto-uno', 'the project filtered in the table is the default');
    await act(() => { create().value = '/proyecto-dos'; create().dispatchEvent(new Event('change', { bubbles: true })); });
    const i = box.querySelector<HTMLInputElement>('.tk-new input[type="text"]')!;
    await act(() => { i.value = 'En otro proyecto'; i.dispatchEvent(new Event('input', { bubbles: true })); });
    await act(() => { i.form!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })); });
    await settle();
    assert.deepEqual(server.to('POST /api/tasks').at(-1)!.body, { text: 'En otro proyecto', project: '/proyecto-dos' });
  } finally {
    projects.value = [];
    await unmount();
  }
});

test('the list keeps its filters, order, folds, discarded, draft and project when leaving and returning', async () => {
  rows = [
    aTask({ id: 'main', text: 'La principal', group: 'today', over: { project: '/proyecto', isParent: true, sliceCount: 1, slicesDone: 0 } }),
    aTask({ id: 'child', text: 'La subtarea', group: 'today', over: { project: '/proyecto', parentId: 'main' } }),
    aTask({ id: 'gone', text: 'La descartada', group: 'today', over: { project: '/proyecto', stage: 'discarded' } }),
    aTask({ id: 'finished', text: 'La hecha', group: 'today', over: { project: '/proyecto', stage: 'done' } }),
  ];
  const { projects } = await import('../web/src/sessions.ts');
  projects.value = [{ id: 'p1', path: '/proyecto', name: 'Proyecto', exists: true, hidden: false, starred: false, worktrees: [], transcripts: 0, lastActivity: 0 }];
  const first = await mount();
  try {
    await pick(first.box, 'Cuándo', 'today');
    await pick(first.box, 'Ordenar por', 'project');
    await act(() => { row(first.box, 'La principal').querySelector<HTMLButtonElement>('.tk-subtasks-toggle')!.click(); });
    await settle();
    await act(() => { first.box.querySelector<HTMLButtonElement>('.tk-discarded-toggle')!.click(); });
    await settle();
    await openDone(first.box);
    const draft = first.box.querySelector<HTMLInputElement>('.tk-new input[type="text"]')!;
    await act(() => { draft.value = 'Un borrador que sobrevive'; draft.dispatchEvent(new Event('input', { bubbles: true })); });
    await act(() => { const p = createProject(first.box); p.value = '/proyecto'; p.dispatchEvent(new Event('change', { bubbles: true })); });
    await settle();
    await act(() => { row(first.box, 'La principal').querySelector<HTMLButtonElement>('.tk-open')!.click(); });
    await settle();
    await nextFrame();
    assert.ok(document.querySelector('.bt-task-page'), 'the task page is open');
    await first.unmount();

    routeId.value = null;
    history.replaceState(null, '', '#/tasks');
    const second = document.createElement('div');
    document.body.append(second);
    await act(() => { render(h(TasksScreen, {}), second); });
    await settle();
    await nextFrame();
    try {
      assert.equal((await filterValue(second, 'Cuándo')), 'today', 'the Cuándo filter survives');
      assert.equal((await filterValue(second, 'Ordenar por')), 'project', 'the order survives');
      assert.equal(row(second, 'La subtarea').classList.contains('tk-table-row--child'), true, 'the unfolded subtask stays unfolded');
      assert.equal(second.querySelector('.tk-discarded-toggle')!.getAttribute('aria-expanded'), 'true', 'the discarded fold stays open');
      assert.ok(row(second, 'La descartada'), 'the discarded task is still there');
      assert.equal(doneToggle(second)!.getAttribute('aria-expanded'), 'true', 'the done fold stays open');
      assert.deepEqual(doneTitles(second), ['La hecha'], 'the done task is still there');
      assert.equal(second.querySelector<HTMLInputElement>('.tk-new input[type="text"]')!.value, 'Un borrador que sobrevive', 'the draft survives');
      assert.equal(createProject(second).value, '/proyecto', 'the draft keeps its project');
    } finally {
      await act(() => { render(null, second); });
      second.remove();
    }
  } finally {
    projects.value = [];
  }
});

test('a reload opens with the saved table filters and order, without the search; adding a task opens the filter so it is seen', async () => {
  rows = [
    aTask({ id: 'alfa-today', text: 'Alfa hoy', group: 'today', over: { project: '/alfa' } }),
    aTask({ id: 'alfa-next', text: 'Alfa próxima', group: 'next', over: { project: '/alfa' } }),
    aTask({ id: 'beta-today', text: 'Beta hoy', group: 'today', over: { project: '/beta' } }),
  ];
  const { projects } = await import('../web/src/sessions.ts');
  projects.value = [
    { id: 'p1', path: '/alfa', name: 'Alfa', exists: true, hidden: false, starred: false, worktrees: [], transcripts: 0, lastActivity: 0 },
    { id: 'p2', path: '/beta', name: 'Beta', exists: true, hidden: false, starred: false, worktrees: [], transcripts: 0, lastActivity: 0 },
  ];
  const saved: TasksPrefs = { view: 'table', filters: { stage: 'backlog', project: '/alfa', when: 'today' }, order: 'activity' };
  const { box, unmount } = await mount(false, 0, saved);
  try {
    assert.equal((await filterValue(box, 'Estado')), 'backlog', 'the saved stage filter');
    assert.equal((await filterValue(box, 'Proyecto')), '/alfa', 'the saved project filter');
    assert.equal((await filterValue(box, 'Cuándo')), 'today', 'the saved Cuándo');
    assert.equal((await filterValue(box, 'Ordenar por')), 'activity', 'the saved order');
    assert.deepEqual(titles(box), ['Alfa hoy'], 'the list opens filtered as it was left');
    assert.equal(search(box).value, '', 'the search was not saved');

    const before = server.to('POST /api/ui').length;
    await typeSearch(box, 'alfa');
    assert.equal(server.to('POST /api/ui').length, before, 'typing in the search never writes ui.json');

    // Adding while filtered opens the filters, so the task that falls in Sin ordenar is seen; that
    // opening is this visit's and does not write ui.json.
    const input = box.querySelector<HTMLInputElement>('.tk-new input[type="text"]')!;
    await act(() => { input.value = 'La nueva'; input.dispatchEvent(new Event('input', { bubbles: true })); });
    await act(() => { input.form!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })); });
    await settle();
    assert.equal((await filterValue(box, 'Estado')), 'all');
    assert.equal((await filterValue(box, 'Proyecto')), 'all');
    assert.equal((await filterValue(box, 'Cuándo')), 'all');
    assert.equal(row(box, 'La nueva').classList.contains('tk-table-row'), true, 'the new task is visible');
    assert.equal(server.to('POST /api/ui').length, before, 'opening the filters to see the new task is not saved');
  } finally {
    projects.value = [];
    await unmount();
  }
});

test('each save sends only the field it changes: the view, the filters or the order', async () => {
  rows = [aTask({ id: 'a', text: 'Una tarea', group: 'today' })];
  const { box, unmount } = await mount();
  try {
    await pick(box, 'Cuándo', 'today');
    assert.deepEqual(server.to('POST /api/ui').at(-1)!.body, { tasks: { filters: { stage: 'all', project: 'all', when: 'today' } } }, 'a filter alone');
    await pick(box, 'Ordenar por', 'project');
    assert.deepEqual(server.to('POST /api/ui').at(-1)!.body, { tasks: { order: 'project' } }, 'the order alone');
    await pick(box, 'Ordenar por', 'title');
    assert.deepEqual(server.to('POST /api/ui').at(-1)!.body, { tasks: { order: 'title' } }, 'the title order alone');
    await act(() => { [...box.querySelectorAll<HTMLButtonElement>('[role="radio"]')].find((b) => text(b) === 'Tablero')!.click(); });
    await settle();
    assert.deepEqual(server.to('POST /api/ui').at(-1)!.body, { tasks: { view: 'board' } }, 'the view alone');
  } finally { await unmount(); }
});

test('the title order reads the titles in the language of the page', async () => {
  rows = [
    aTask({ id: 'nandu', text: 'Ñandú', over: { placedAt: 1 } }),
    aTask({ id: 'nube', text: 'Nube', over: { placedAt: 2 } }),
    aTask({ id: 'oso', text: 'Oso', over: { placedAt: 3 } }),
  ];
  const { box, unmount } = await mount();
  try {
    await pick(box, 'Ordenar por', 'title');
    assert.deepEqual(titles(box), ['Nube', 'Ñandú', 'Oso'], 'Spanish: ñ goes after n');
    await act(() => { appState.value = { ...appState.value!, lang: 'en' }; });
    await settle();
    assert.deepEqual(titles(box), ['Ñandú', 'Nube', 'Oso'], 'English: ñ reads as an n');
  } finally { await unmount(); }
});

test('a saved project outside the select shows every project and is not written back', async () => {
  rows = [aTask({ id: 'a', text: 'Una tarea', over: { project: '/alfa' } })];
  const first = await mount(false, 0, { view: 'table', filters: { stage: 'all', project: '/ya-no', when: 'all' }, order: 'stage' });
  try {
    assert.equal((await filterValue(first.box, 'Proyecto')), 'all', 'the gone project shows every project, not a blank');
    assert.deepEqual(titles(first.box), ['Una tarea'], 'every task is shown');
    assert.equal((await filterValue(first.box, 'Proyecto')), 'all', 'the select shows what applies');
    assert.equal(server.to('POST /api/ui').length, 0, 'the correction is not written to ui.json');
    assert.equal(appState.value!.ui.tasks!.filters.project, '/ya-no', 'the saved project survives the visit');
  } finally { await first.unmount(); }

  rows = [aTask({ id: 'b', text: 'Con proyecto', over: { project: '/alfa' } })];
  const second = await mount(false, 0, { view: 'table', filters: { stage: 'all', project: 'none', when: 'all' }, order: 'stage' });
  try {
    assert.equal((await filterValue(second.box, 'Proyecto')), 'all', '«Sin proyecto» with no personal task shows every project');
    assert.equal(server.to('POST /api/ui').length, 0);
  } finally { await second.unmount(); }

  const third = await mount(false, 0, { view: 'table', filters: { stage: 'all', project: '/alfa', when: 'all' }, order: 'stage' });
  try {
    assert.equal((await filterValue(third.box, 'Proyecto')), '/alfa', 'a project with tasks is an option and applies');
    assert.equal(server.to('POST /api/ui').length, 0);
  } finally { await third.unmount(); }
});

test('the list keeps its scroll when it comes back', async () => {
  rows = [aTask({ id: 'one', text: 'Una tarea' })];
  const firstMain = document.createElement('main');
  const firstFrame = document.createElement('div');
  firstFrame.className = 'screen';
  const firstBox = document.createElement('div');
  firstFrame.append(firstBox);
  firstMain.append(firstFrame);
  document.body.append(firstMain);
  await act(() => { render(h(TasksScreen, {}), firstBox); });
  await settle();
  await nextFrame();
  firstFrame.scrollTop = 240;
  await act(() => { window.dispatchEvent(new HashChangeEvent('hashchange')); });
  await act(() => { render(null, firstBox); });
  firstMain.remove();

  routeId.value = null;
  history.replaceState(null, '', '#/tasks');
  const secondMain = document.createElement('main');
  const secondFrame = document.createElement('div');
  secondFrame.className = 'screen';
  const secondBox = document.createElement('div');
  secondFrame.append(secondBox);
  secondMain.append(secondFrame);
  document.body.append(secondMain);
  await act(() => { render(h(TasksScreen, {}), secondBox); });
  await settle();
  await nextFrame();
  try {
    assert.equal(secondFrame.scrollTop, 240, 'the scroll comes back with the list');
  } finally {
    await act(() => { render(null, secondBox); });
    secondMain.remove();
  }
});

test('Tareas opens on the table: its columns, its rows and no checkbox', async () => {
  rows = [
    aTask({ id: 'main', text: 'Prepara el informe', over: { stage: 'backlog', project: '/proyecto', assistant: 'claude-code', model: 'claude/opus', isParent: true, sliceCount: 2, slicesDone: 1 } }),
    aTask({ id: 'one', text: 'Las cifras', over: { stage: 'running', project: '/proyecto', parentId: 'main' } }),
    aTask({ id: 'two', text: 'La portada', over: { stage: 'done', project: '/proyecto', parentId: 'main' } }),
  ];
  const { projects } = await import('../web/src/sessions.ts');
  projects.value = [{ id: 'p1', path: '/proyecto', name: 'Proyecto', exists: true, hidden: false, starred: false, worktrees: [], transcripts: 0, lastActivity: 0 }];
  const { box, unmount } = await mount();
  try {
    assert.deepEqual(headers(box), ['Tarea', 'Proyecto', 'Estado', 'Asistente', 'Cuándo', 'Subtareas', 'Entrega', 'Acciones']);
    assert.deepEqual(titles(box), ['Prepara el informe'], 'a closed main task hides its subtasks');
    assert.equal(box.querySelectorAll('input[type="checkbox"]').length, 0, 'the table has no checkbox');
    const main = row(box, 'Prepara el informe');
    assert.equal(text(cell(main, 1)), 'Proyecto');
    assert.equal(text(cell(main, 2)), 'Por empezar');
    assert.equal(text(cell(main, 3)), 'Claude Code · claude/opus');
    assert.equal(text(cell(main, 4)), 'Sin ordenar');
    assert.equal(text(cell(main, 5)), '1/2');
    assert.equal(text(cell(main, 6)), '—');
    assert.ok(main.querySelector('progress')?.getAttribute('aria-label')?.includes('1/2 subtareas'));
    assert.equal(text(main.querySelector('.tk-table-progress-count')), '1/2');
    assert.equal(main.querySelector('button[aria-label*="Prepara el informe"]')?.getAttribute('aria-label'), 'Abrir la tarea «Prepara el informe»');
    const toggle = main.querySelector('.tk-subtasks-toggle')!;
    assert.ok(document.getElementById(toggle.getAttribute('aria-controls')!), 'the chevron controls an element that exists');
  } finally {
    projects.value = [];
    await unmount();
  }
});

test('the title and the row open the panel; the «1/2» unfolds the subtasks and never opens it', async () => {
  rows = [
    aTask({ id: 'main', text: 'Tarea principal', over: { isParent: true, sliceCount: 1, slicesDone: 0 } }),
    aTask({ id: 'child', text: 'Su subtarea', over: { parentId: 'main' } }),
  ];
  const { box, unmount } = await mount();
  try {
    const main = row(box, 'Tarea principal');
    const toggle = main.querySelector<HTMLButtonElement>('.tk-subtasks-toggle')!;
    assert.equal(toggle.getAttribute('aria-expanded'), 'false');
    assert.equal(toggle.getAttribute('aria-label'), 'Desplegar las subtareas de «Tarea principal»');
    await act(() => { toggle.click(); });
    await settle();
    assert.equal(toggle.getAttribute('aria-expanded'), 'true');
    assert.equal(toggle.getAttribute('aria-label'), 'Contraer las subtareas de «Tarea principal»');
    assert.deepEqual(titles(box), ['Tarea principal', 'Su subtarea'], 'the subtask is indented under its main task');
    assert.ok(row(box, 'Su subtarea').classList.contains('tk-table-row--child'));
    assert.equal(document.querySelector('.bt-task-page'), null, 'unfolding is not opening the page');

    await act(() => { row(box, 'Su subtarea').querySelector<HTMLButtonElement>('.tk-open')!.click(); });
    await settle();
    await nextFrame();
    assert.ok(document.querySelector('.bt-task-page'), 'the title opens the page');
    await act(async () => { location.hash = '#/tasks'; window.dispatchEvent(new HashChangeEvent('hashchange')); });
    await settle();
    await nextFrame();

    await act(() => { (cell(row(box, 'Tarea principal'), 1) as HTMLElement).click(); });
    await settle();
    await nextFrame();
    assert.ok(document.querySelector('.bt-task-page'), 'the row opens the page too');
  } finally {
    await unmount();
  }
});

test('a main task without live subtasks shows «—», not a 0/0 chevron', async () => {
  rows = [aTask({ id: 'empty-parent', text: 'Sin subtareas vivas', over: { isParent: true, sliceCount: 0, slicesDone: 0 } })];
  const { box, unmount } = await mount();
  try {
    const tr = row(box, 'Sin subtareas vivas');
    assert.equal(tr.querySelector('.tk-subtasks-toggle'), null);
    assert.equal(tr.querySelector('progress'), null, 'no progress bar for nothing');
    assert.equal(text(cell(tr, 5)), '—');
  } finally { await unmount(); }
});

test('one button unfolds every visible main task at once, says how many, and keeps the focus', async () => {
  rows = [
    aTask({ id: 'main-a', text: 'Principal A', over: { isParent: true, sliceCount: 2, slicesDone: 0 } }),
    aTask({ id: 'a-one', text: 'A uno', over: { parentId: 'main-a' } }),
    aTask({ id: 'a-two', text: 'A dos', over: { parentId: 'main-a' } }),
    aTask({ id: 'main-b', text: 'Principal B', over: { isParent: true, sliceCount: 1, slicesDone: 0 } }),
    aTask({ id: 'b-one', text: 'B uno', over: { parentId: 'main-b' } }),
    aTask({ id: 'plain', text: 'Una suelta' }),
  ];
  const { box, unmount } = await mount();
  try {
    const control = expandAll(box);
    assert.equal(text(control), 'Expandir todas');
    assert.equal(control.getAttribute('aria-pressed'), null, 'the text says what it will do: no aria-pressed');
    const more = box.querySelector<HTMLElement>('.tk-table-more .ds-action-trigger')!;
    await act(() => { more.click(); });
    control.focus();
    await act(() => { control.click(); });
    await settle();
    assert.equal(document.activeElement, more, 'the menu closes and the focus goes back to its «···»');
    assert.deepEqual(
      titles(box).sort(),
      ['A dos', 'A uno', 'B uno', 'Principal A', 'Principal B', 'Una suelta'].sort(),
      'every main task with subtasks unfolded, the plain one untouched',
    );
    assert.equal(row(box, 'Principal A').querySelector('.tk-subtasks-toggle')!.getAttribute('aria-expanded'), 'true');
    assert.equal(row(box, 'Principal B').querySelector('.tk-subtasks-toggle')!.getAttribute('aria-expanded'), 'true');
    assert.equal(expandLive(box), 'Subtareas desplegadas: 2 tareas.');
    assert.equal(text(expandAll(box)), 'Contraer todas');

    await act(() => { expandAll(box).click(); });
    await settle();
    assert.deepEqual(titles(box).sort(), ['Principal A', 'Principal B', 'Una suelta'].sort(), 'they fold again together');
    assert.equal(expandLive(box), 'Subtareas plegadas: 2 tareas.');
    assert.equal(text(expandAll(box)), 'Expandir todas');
  } finally { await unmount(); }
});

test('the box first, then one line: Buscar · Filtros · ··· · Tabla/Tablero; the filters live in «Filtros»', async () => {
  rows = [aTask({ id: 'a', text: 'Alfa', over: { project: '/alfa' } }), aTask({ id: 'b', text: 'Beta' })];
  const { box, unmount } = await mount();
  try {
    // The box, with its help in one grey line, and its project beside it, not on a line of its own.
    const line = box.querySelector('.tk-new-line')!;
    assert.ok(line.querySelector('input[type="text"]') && line.querySelector('select'), 'the box and its project share a line');
    assert.equal(text(box.querySelector('.tk-new .ds-field-help')), 'Intro para guardar. Cae en «Sin ordenar» y la ordenas cuando quieras.');
    const tools = box.querySelector<HTMLElement>('.tk-table-tools')!;
    assert.ok(box.querySelector('.tk-new')!.compareDocumentPosition(tools) & Node.DOCUMENT_POSITION_FOLLOWING, 'the box comes first');
    assert.equal(tools.querySelectorAll('select').length, 0, 'no selector on the line');
    const order = [...tools.children].map((el) => el.matches('.tk-search-slot') ? 'search'
      : el.querySelector('.ds-filter-trigger') ? 'filters'
        : el.matches('.tk-table-more') ? 'more'
          : el.matches('[role="radiogroup"]') ? 'view' : null).filter(Boolean);
    assert.deepEqual(order, ['search', 'filters', 'more', 'view']);
    assert.deepEqual([...tools.querySelectorAll('[role="radiogroup"] [role="radio"]')].map(text), ['Tabla', 'Tablero'], 'the view switch on the same line');
    assert.equal(box.querySelector('.bt-tasks-page .ds-page-tools [role="radiogroup"]'), null, 'not in the page head any more');
    assert.equal(box.querySelector('.tk-expand-all'), null, '«Expandir todas» is not a button of its own');
    assert.equal(text(expandAll(box)), 'Expandir todas', 'it is an option of the table\'s «···»');
    // «Filtros»: proyecto, estado, cuándo and the order; the button counts the filters on, not the order.
    assert.equal(text(filtersButton(box)), 'Filtros');
    await openFilters(box);
    assert.deepEqual([...box.querySelectorAll('.ds-filter-pop fieldset legend')].map(text), ['Proyecto', 'Estado', 'Cuándo', 'Ordenar por']);
    await closeFilters(box);
    await pick(box, 'Estado', 'backlog');
    await pick(box, 'Proyecto', '/alfa');
    await pick(box, 'Ordenar por', 'title');
    assert.equal(text(filtersButton(box)), 'Filtros (2)');
    assert.deepEqual(chipLabels(box), ['Estado: Por empezar', 'Proyecto: alfa'], 'the chips under the line, as before');
    // «Quitar filtros» in the popover takes the filters away and leaves the order.
    await openFilters(box);
    await act(() => { box.querySelector<HTMLButtonElement>('.ds-filter-pop-foot button')!.click(); });
    await settle();
    await closeFilters(box);
    assert.equal(text(filtersButton(box)), 'Filtros');
    assert.equal(await filterValue(box, 'Ordenar por'), 'title', 'the order stays');
    assert.deepEqual(chipLabels(box), []);
  } finally { await unmount(); }
});

test('with a mixed table the button unfolds every one, the open ones included', async () => {
  rows = [
    aTask({ id: 'main-a', text: 'Principal A', over: { isParent: true, sliceCount: 1, slicesDone: 0 } }),
    aTask({ id: 'a-one', text: 'A uno', over: { parentId: 'main-a' } }),
    aTask({ id: 'main-b', text: 'Principal B', over: { isParent: true, sliceCount: 1, slicesDone: 0 } }),
    aTask({ id: 'b-one', text: 'B uno', over: { parentId: 'main-b' } }),
  ];
  const { box, unmount } = await mount();
  try {
    await act(() => { row(box, 'Principal A').querySelector<HTMLButtonElement>('.tk-subtasks-toggle')!.click(); });
    await settle();
    assert.ok(titles(box).includes('A uno'), 'one of them is open');
    assert.equal(text(expandAll(box)), 'Expandir todas', 'one folded is enough to offer unfolding them all');
    await act(() => { expandAll(box).click(); });
    await settle();
    assert.deepEqual(titles(box).sort(), ['A uno', 'B uno', 'Principal A', 'Principal B'].sort(), 'the folded one joins the open one');
    assert.equal(expandLive(box), 'Subtareas desplegadas: 2 tareas.');
  } finally { await unmount(); }
});

test('the live region says the same message again when the action is repeated', async () => {
  rows = [
    aTask({ id: 'main-a', text: 'Principal A', over: { isParent: true, sliceCount: 1, slicesDone: 0 } }),
    aTask({ id: 'a-one', text: 'A uno', over: { parentId: 'main-a' } }),
    aTask({ id: 'main-b', text: 'Principal B', over: { isParent: true, sliceCount: 1, slicesDone: 0 } }),
    aTask({ id: 'b-one', text: 'B uno', over: { parentId: 'main-b' } }),
  ];
  const { box, unmount } = await mount();
  try {
    await act(() => { expandAll(box).click(); });
    await settle();
    assert.equal(expandLive(box), 'Subtareas desplegadas: 2 tareas.');
    const firstNode = box.querySelector('.tk-expand-live span');

    await act(() => { row(box, 'Principal A').querySelector<HTMLButtonElement>('.tk-subtasks-toggle')!.click(); });
    await settle();
    assert.equal(text(expandAll(box)), 'Expandir todas', 'one is folded again');

    await act(() => { expandAll(box).click(); });
    await settle();
    assert.equal(expandLive(box), 'Subtareas desplegadas: 2 tareas.');
    assert.notEqual(box.querySelector('.tk-expand-live span'), firstNode, 'a new node, so a screen reader says it again');
  } finally { await unmount(); }
});

test('a principal whose subtasks the filter leaves out still counts: unfolding it keeps until the filter opens', async () => {
  rows = [
    aTask({ id: 'main', text: 'Principal', over: { stage: 'backlog', isParent: true, sliceCount: 1, slicesDone: 0 } }),
    aTask({ id: 'child', text: 'Su subtarea', over: { stage: 'running', parentId: 'main' } }),
  ];
  const { box, unmount } = await mount();
  try {
    await pick(box, 'Estado', 'backlog');
    assert.deepEqual(titles(box), ['Principal'], 'the filter leaves the subtask out');
    assert.equal(text(expandAll(box)), 'Expandir todas');
    await act(() => { expandAll(box).click(); });
    await settle();
    assert.equal(expandLive(box), 'Subtareas desplegadas: 1 tarea.', 'the singular says one task');
    assert.equal(row(box, 'Principal').querySelector('.tk-subtasks-toggle')!.getAttribute('aria-expanded'), 'true');
    assert.deepEqual(titles(box), ['Principal'], 'nothing to draw yet: its subtask is filtered');

    await pick(box, 'Estado', 'all');
    assert.deepEqual(titles(box), ['Principal', 'Su subtarea'], 'the filter opened and the subtask comes unfolded');
  } finally { await unmount(); }
});

test('the button only touches the visible main tasks: a filter hides one and its state stays', async () => {
  rows = [
    aTask({ id: 'main-a', text: 'Principal A', over: { project: '/a', isParent: true, sliceCount: 1, slicesDone: 0 } }),
    aTask({ id: 'a-one', text: 'A uno', over: { project: '/a', parentId: 'main-a' } }),
    aTask({ id: 'main-b', text: 'Principal B', over: { project: '/b', isParent: true, sliceCount: 1, slicesDone: 0 } }),
    aTask({ id: 'b-one', text: 'B uno', over: { project: '/b', parentId: 'main-b' } }),
  ];
  const { box, unmount } = await mount();
  try {
    await act(() => { expandAll(box).click(); });
    await settle();
    assert.deepEqual(titles(box).sort(), ['A uno', 'B uno', 'Principal A', 'Principal B'].sort());

    await pick(box, 'Proyecto', '/a');
    assert.deepEqual(titles(box), ['Principal A', 'A uno'], 'only one project is on the table');
    assert.equal(text(expandAll(box)), 'Contraer todas');
    await act(() => { expandAll(box).click(); });
    await settle();
    assert.deepEqual(titles(box), ['Principal A'], 'it folds the one it sees');

    await pick(box, 'Proyecto', 'all');
    assert.deepEqual(titles(box).sort(), ['B uno', 'Principal A', 'Principal B'].sort(), 'the hidden one kept its own open state');
    assert.equal(row(box, 'Principal B').querySelector('.tk-subtasks-toggle')!.getAttribute('aria-expanded'), 'true');
  } finally { await unmount(); }
});

test('without a visible main task with subtasks the button is off with its reason, and the table empty', async () => {
  rows = [aTask({ id: 'plain', text: 'Sin subtareas' })];
  const { box, unmount } = await mount();
  try {
    const control = expandAll(box);
    assert.equal(text(control), 'Expandir todas', 'with nothing to unfold it offers unfolding, not folding');
    assert.equal(control.getAttribute('aria-disabled'), 'true', 'it is off, not hidden');
    assert.equal(control.getAttribute('data-tip'), 'Ninguna tarea principal visible tiene subtareas.');
    const reason = document.getElementById(control.getAttribute('aria-describedby')!);
    assert.equal(text(reason), 'Ninguna tarea principal visible tiene subtareas.', 'its reason is read with it');
    await act(() => { control.click(); });
    await settle();
    assert.equal(toast.value?.text, 'Ninguna tarea principal visible tiene subtareas.', 'pressed, it says why and does nothing');
    assert.equal(expandLive(box), '', 'nothing was unfolded');
  } finally { await unmount(); }

  rows = [];
  const second = await mount();
  try {
    assert.equal(text(expandAll(second.box)), 'Expandir todas', 'an empty table offers unfolding too');
    assert.equal(expandAll(second.box).getAttribute('aria-disabled'), 'true', 'an empty table has nothing to unfold');
    assert.ok(text(second.box).includes('Nada por ahora.'), 'and says it is empty');
  } finally { await second.unmount(); }
});

test('an open subtask of a done principal is a row of its own, without a «2/5»; the fold brings its principal', async () => {
  rows = [
    aTask({ id: 'done-main', text: 'La principal hecha', over: { stage: 'done', isParent: true, sliceCount: 1, slicesDone: 1 } }),
    aTask({ id: 'done-child', text: 'Su subtarea hecha', over: { stage: 'done', parentId: 'done-main' } }),
    aTask({ id: 'open-child', text: 'Su subtarea abierta', over: { stage: 'running', parentId: 'done-main' } }),
  ];
  const { box, unmount } = await mount();
  try {
    const child = row(box, 'Su subtarea abierta');
    assert.equal(child.querySelector('.tk-subtasks-toggle'), null, 'a subtask drawn alone has no «2/5»');
    assert.equal(expandAll(box).getAttribute('aria-disabled'), 'true', 'and nothing visible has subtasks to unfold');

    await openDone(box);
    assert.equal(expandAll(box).getAttribute('aria-disabled'), null, 'the done principal is visible now');
    assert.equal(text(expandAll(box)), 'Expandir todas');
    await act(() => { expandAll(box).click(); });
    await settle();
    assert.deepEqual(doneTitles(box), ['La principal hecha', 'Su subtarea hecha'], 'the fold unfolds its own subtasks too');
    assert.equal(expandLive(box), 'Subtareas desplegadas: 1 tarea.');
  } finally { await unmount(); }
});

test('a subtask whose principal a filter hides is a row of its own and says whose it is', async () => {
  rows = [
    aTask({ id: 'main', text: 'Tarea principal', over: { stage: 'backlog', isParent: true, sliceCount: 1, slicesDone: 0 } }),
    aTask({ id: 'child', text: 'Su subtarea', over: { stage: 'running', parentId: 'main' } }),
  ];
  const { box, unmount } = await mount();
  try {
    await pick(box, 'Estado', 'running');
    assert.equal(row(box, 'Tarea principal'), undefined, 'the principal is Backlog and the filter hides it');
    const child = row(box, 'Su subtarea');
    assert.equal(text(child.querySelector('.tk-table-parent')), 'De «Tarea principal»');
    assert.equal(child.querySelector('.tk-table-branch'), null, 'it is not drawn as indented: it is a row of its own');
  } finally { await unmount(); }
});

test('the task a session wrote says «Creada por …» under its title; the person\'s own carries nothing', async () => {
  const long = 'Una sesión con un nombre larguísimo que no cabe en la celda de la tabla';
  rows = [
    aTask({ id: 'mine', text: 'La escribí yo' }),
    aTask({ id: 'theirs', text: 'La escribió la sesión', over: { createdBySession: true, originSessionId: 's1' } }),
    aTask({ id: 'archived', text: 'De una archivada', over: { createdBySession: true, originSessionId: 's2' } }),
    aTask({ id: 'gone', text: 'De una sesión que ya no está', over: { createdBySession: true, originSessionId: 's-gone' } }),
    aTask({ id: 'working', text: 'La trabaja la misma sesión', over: { createdBySession: true, originSessionId: 's3', sessionId: 's3', session: session({ id: 's3' }) } }),
    aTask({ id: 'long', text: 'Un nombre que no cabe', over: { createdBySession: true, originSessionId: 's4' } }),
    aTask({ id: 'main', text: 'La principal', over: { isParent: true, sliceCount: 1, slicesDone: 0 } }),
    aTask({ id: 'child', text: 'La subtarea de la sesión', over: { parentId: 'main', createdBySession: true, originSessionId: 's1' } }),
  ];
  const { sessions, upsert, sessionNamesTick } = await import('../web/src/sessions.ts');
  const { box, unmount } = await mount();
  try {
    for (const s of [
      summaryOf({ id: 's1', name: 'Revisa el carrito', status: 'closed' }),
      summaryOf({ id: 's2', name: 'La archivada', status: 'archived' }),
      summaryOf({ id: 's3', name: 'La misma' }),
      summaryOf({ id: 's4', name: long }),
    ]) upsert(s);
    await settle();

    assert.equal(row(box, 'La escribí yo').querySelector('.tk-table-origin'), null, 'the person\'s task carries no mark');
    const theirs = row(box, 'La escribió la sesión');
    assert.equal(text(theirs.querySelector('.tk-table-origin')), 'Creada por Revisa el carrito');
    assert.ok(text(cell(theirs, 0)).includes('Creada por Revisa el carrito'), 'the mark is in the task cell, next to the title');
    assert.equal(text(cell(theirs, 0)).startsWith('La escribió la sesión'), true, 'the title is still the first thing in the cell');
    assert.equal(text(row(box, 'De una archivada').querySelector('.tk-table-origin')), 'Creada por La archivada', 'an archived session still has its name');
    assert.equal(text(row(box, 'De una sesión que ya no está').querySelector('.tk-table-origin')), 'Creada por una sesión', 'a session that is gone leaves the generic words');
    assert.equal(text(row(box, 'La trabaja la misma sesión').querySelector('.tk-table-origin')), 'Creada por La misma', 'the mark stays when the same session works it');

    const longMark = row(box, 'Un nombre que no cabe').querySelector('.tk-table-origin')!;
    assert.equal(text(longMark), `Creada por ${long}`, 'the whole name is there for the reader');
    assert.equal(longMark.getAttribute('title'), `Creada por ${long}`, 'and on hover, without a shorter copy in the cell');
    assert.equal(text(row(box, 'Un nombre que no cabe').querySelector('.tk-table-title')), 'Un nombre que no cabe', 'the title is not shortened by the mark');

    // A session's state moves all the time; its name does not. Only the name redraws the marks.
    const tick = sessionNamesTick.value;
    const mark = row(box, 'La escribió la sesión').querySelector('.tk-table-origin')!;
    upsert(summaryOf({ id: 's1', name: 'Revisa el carrito', status: 'closed', state: 'running' }));
    await settle();
    assert.equal(sessionNamesTick.value, tick, 'a state change does not move the names');
    assert.equal(text(row(box, 'La escribió la sesión').querySelector('.tk-table-origin')), 'Creada por Revisa el carrito', 'the mark does not change');
    assert.equal(row(box, 'La escribió la sesión').querySelector('.tk-table-origin'), mark, 'and the same mark stays in place');

    upsert(summaryOf({ id: 's1', name: 'Revisa el carrito con IVA', status: 'closed' }));
    await settle();
    assert.equal(sessionNamesTick.value, tick + 1, 'a new name moves the names');
    assert.equal(text(row(box, 'La escribió la sesión').querySelector('.tk-table-origin')), 'Creada por Revisa el carrito con IVA', 'the mark follows the name');

    await act(() => { row(box, 'La principal').querySelector<HTMLButtonElement>('.tk-subtasks-toggle')!.click(); });
    await settle();
    assert.equal(text(row(box, 'La subtarea de la sesión').querySelector('.tk-table-origin')), 'Creada por Revisa el carrito con IVA', 'a subtask a session wrote carries the mark too');
  } finally {
    sessions.value = [];
    await unmount();
  }
});

test('the delivery column says «Aceptada» only when the task has a delivery; a direct mark shows «—»', async () => {
  rows = [
    aTask({ id: 'direct', text: 'Hecha a mano', over: { stage: 'done' } }),
    aTask({ id: 'accepted', text: 'Aceptada', over: { stage: 'done', delivery: { summary: 'Listo', files: [], at: 2 } } }),
  ];
  const { box, unmount } = await mount();
  try {
    await openDone(box);
    assert.equal(text(cell(row(box, 'Hecha a mano'), 6)), '—');
    assert.equal(text(cell(row(box, 'Aceptada'), 6)), 'Aceptada');
  } finally { await unmount(); }
});

test('a running task says its delivery in words in its column, and «Sin entregar» when it has none', async () => {
  const idle = { id: 's-idle', state: 'idle' as const, status: 'open' as const, lastTurnOk: true, cwd: '/p', projectPath: '/p', assistant: 'claude-code', asks: 0, startError: null };
  rows = [
    aTask({ id: 'delivered', text: 'En marcha entregada', over: { stage: 'running', sessionId: 's-idle', session: idle, delivery: { summary: 'El informe', files: [], at: 2 } } }),
    aTask({ id: 'pending', text: 'En marcha sin entrega', over: { stage: 'running', sessionId: 's-idle', session: idle } }),
  ];
  const { box, unmount } = await mount();
  try {
    assert.equal(text(cell(row(box, 'En marcha entregada'), 6)), 'El informe', 'the delivery is text, not only a colour');
    assert.equal(text(cell(row(box, 'En marcha sin entrega'), 6)), 'Sin entregar');
  } finally { await unmount(); }
});

test('the done tasks wait behind a closed fold that counts them all, with the table\'s own columns', async () => {
  rows = [
    aTask({ id: 'open-one', text: 'Una abierta' }),
    aTask({ id: 'done-new', text: 'La última hecha', over: { stage: 'done', doneAt: 10, placedAt: 10 } }),
    aTask({ id: 'done-old', text: 'La anterior', over: { stage: 'done', doneAt: 5, placedAt: 5 } }),
  ];
  const { box, unmount } = await mount(false, 5);
  try {
    assert.deepEqual(titles(box), ['Una abierta'], 'the table has only the open one');
    const toggle = doneToggle(box)!;
    assert.ok(toggle, 'the done fold is there');
    assert.equal(toggle.getAttribute('aria-expanded'), 'false', 'closed by default');
    assert.equal(text(toggle), 'Hechas 7', 'its count is doneCount, including the ones not loaded');
    const list = document.getElementById(toggle.getAttribute('aria-controls')!)!;
    assert.equal(list.hidden, true, 'closed, its list is hidden');
    assert.equal(doneTable(box), null, 'and nothing is drawn inside it');

    toggle.focus();
    await act(() => { toggle.click(); });
    await settle();
    assert.equal(document.activeElement, toggle, 'the keyboard stays on the fold it opened');
    assert.equal(toggle.getAttribute('aria-expanded'), 'true');
    assert.equal(list.hidden, false);
    assert.deepEqual([...doneTable(box)!.querySelectorAll('thead th')].map(text), headers(box), 'the same columns');
    assert.deepEqual(doneTitles(box), ['La última hecha', 'La anterior'], 'the newest done first, as the list reads them');
    assert.equal(text(doneTable(box)!.querySelector('td:nth-child(3)')), 'Hecha');
    assert.ok(text(box).includes('Se ven las últimas 2 de 7.'), 'it says how many of the count are shown');
    assert.ok(!titles(box).includes('La última hecha'), 'and none of them leaks into the table');

    await act(() => { toggle.click(); });
    await settle();
    assert.equal(toggle.getAttribute('aria-expanded'), 'false', 'it closes again');
    assert.equal(doneTable(box), null);
  } finally { await unmount(); }
});

test('the main task decides where its subtasks live, done ones included', async () => {
  rows = [
    aTask({ id: 'open-main', text: 'La principal abierta', over: { isParent: true, sliceCount: 2, slicesDone: 1 } }),
    aTask({ id: 'open-child', text: 'La subtarea abierta', over: { parentId: 'open-main', stage: 'running' } }),
    aTask({ id: 'done-child', text: 'La subtarea hecha', over: { parentId: 'open-main', stage: 'done' } }),
    aTask({ id: 'done-main', text: 'La principal hecha', over: { isParent: true, sliceCount: 1, slicesDone: 1, stage: 'done' } }),
    aTask({ id: 'done-main-child', text: 'La suya, hecha', over: { parentId: 'done-main', stage: 'done' } }),
  ];
  const { box, unmount } = await mount();
  try {
    assert.deepEqual(titles(box), ['La principal abierta'], 'closed, only the open main task is a row');
    await act(() => { row(box, 'La principal abierta').querySelector<HTMLButtonElement>('.tk-subtasks-toggle')!.click(); });
    await settle();
    assert.deepEqual(titles(box), ['La principal abierta', 'La subtarea abierta', 'La subtarea hecha'], 'its open subtasks and its done one unfold under it');
    assert.equal(row(box, 'La subtarea hecha').classList.contains('tk-row--done'), true);
    assert.equal(text(doneToggle(box)!.querySelector('.tk-count')), '3', 'the fold counts every done task');

    await openDone(box);
    assert.deepEqual(doneTitles(box), ['La principal hecha'], 'the done main task is in the fold, without its done subtask folded out');
    await act(() => { row(box, 'La principal hecha').querySelector<HTMLButtonElement>('.tk-subtasks-toggle')!.click(); });
    await settle();
    assert.deepEqual(doneTitles(box), ['La principal hecha', 'La suya, hecha'], 'its own control unfolds its done subtasks there');
  } finally { await unmount(); }
});

test('done subtasks of an open main task do not draw an empty done fold', async () => {
  rows = [
    aTask({ id: 'main', text: 'La principal', over: { isParent: true, sliceCount: 1, slicesDone: 1 } }),
    aTask({ id: 'child', text: 'La hecha', over: { parentId: 'main', stage: 'done' } }),
  ];
  const { box, unmount } = await mount();
  try {
    assert.equal(doneToggle(box), null, 'there is nothing in the fold to open');
    await act(() => { row(box, 'La principal').querySelector<HTMLButtonElement>('.tk-subtasks-toggle')!.click(); });
    await settle();
    assert.deepEqual(titles(box), ['La principal', 'La hecha'], 'the done subtask is in the table, under its main task');
  } finally { await unmount(); }
});

test('an open subtask of a done main task stays in the table and names it', async () => {
  rows = [
    aTask({ id: 'parent', text: 'La principal hecha', over: { isParent: true, sliceCount: 2, slicesDone: 1, stage: 'done' } }),
    aTask({ id: 'done-slice', text: 'La hecha', over: { parentId: 'parent', stage: 'done' } }),
    aTask({ id: 'open-slice', text: 'La abierta', over: { parentId: 'parent', stage: 'running' } }),
  ];
  const { box, unmount } = await mount();
  try {
    const child = row(box, 'La abierta');
    assert.ok(child, 'the open subtask is a row of the table');
    assert.equal(child.classList.contains('tk-table-row--child'), false, 'it is not indented under a hidden main task');
    assert.equal(text(child.querySelector('.tk-table-parent')), 'De «La principal hecha»');
    await openDone(box);
    assert.deepEqual(doneTitles(box), ['La principal hecha'], 'the fold keeps the done ones only');
  } finally { await unmount(); }
});

test('Estado = Hecha brings the done ones to the table itself, with no fold to open', async () => {
  rows = [
    aTask({ id: 'open-one', text: 'Una abierta' }),
    aTask({ id: 'done-one', text: 'La hecha', over: { stage: 'done', project: '/alfa' } }),
  ];
  const { box, unmount } = await mount(false, 1);
  try {
    await pick(box, 'Estado', 'done');
    assert.equal(doneToggle(box), null, 'no fold is drawn when the stage already says done');
    assert.deepEqual(titles(box), ['La hecha'], 'the done one is a row of the table itself');
    assert.equal(text(doneTable(box)), '');
    assert.ok(text(box).includes('Se ven las últimas 1 de 2.'), 'the count still says what is not loaded');

    await typeSearch(box, 'zzz');
    assert.deepEqual(titles(box), []);
    assert.ok(text(box).includes('Sin cargar: 1 hechas más antiguas.'), 'nothing matches, and the empty notice counts the older done');

    await act(() => { box.querySelector<HTMLButtonElement>('.tk-search-clear')!.click(); });
    await settle();
    await pick(box, 'Estado', 'all');
    assert.deepEqual(titles(box), ['Una abierta'], 'every stage brings the open table back');
    assert.ok(doneToggle(box), 'and the fold returns');
  } finally { await unmount(); }
});

test('the filters by stage, project and Cuándo, and the order by stage, project or last activity', async () => {
  rows = [
    aTask({ id: 'a', text: 'Alfa hoy', group: 'today', over: { project: '/alfa', placedAt: 1 } }),
    aTask({ id: 'b', text: 'Beta mañana', group: 'next', over: { project: '/beta', placedAt: 3 } }),
    aTask({ id: 'c', text: 'Sin proyecto', group: 'today', over: { placedAt: 2 } }),
    aTask({ id: 'd', text: 'Alfa hecha', over: { project: '/alfa', stage: 'done', placedAt: 4 } }),
  ];
  const { projects } = await import('../web/src/sessions.ts');
  projects.value = [
    { id: 'p1', path: '/alfa', name: 'Alfa', exists: true, hidden: false, starred: false, worktrees: [], transcripts: 0, lastActivity: 0 },
    { id: 'p2', path: '/beta', name: 'Beta', exists: true, hidden: false, starred: false, worktrees: [], transcripts: 0, lastActivity: 0 },
  ];
  const { box, unmount } = await mount();
  try {
    await pick(box, 'Estado', 'backlog');
    assert.deepEqual(titles(box).sort(), ['Alfa hoy', 'Beta mañana', 'Sin proyecto']);
    assert.equal(doneToggle(box), null, 'a stage filter of its own does not draw the done fold');
    await pick(box, 'Estado', 'all');
    assert.deepEqual(titles(box).sort(), ['Alfa hoy', 'Beta mañana', 'Sin proyecto'], 'the done task is not mixed into the table');
    assert.deepEqual(doneTitles(box), [], 'closed, the fold has no table');
    await openDone(box);
    assert.deepEqual(doneTitles(box), ['Alfa hecha'], 'the same table, in the fold, with the done one');
    await pick(box, 'Proyecto', '/alfa');
    assert.deepEqual(titles(box), ['Alfa hoy']);
    assert.deepEqual(doneTitles(box), ['Alfa hecha'], 'the project filter reaches the fold too');
    await pick(box, 'Proyecto', 'none');
    assert.deepEqual(titles(box), ['Sin proyecto']);
    assert.deepEqual(doneTitles(box), [], 'a done task of another project stays out');
    await pick(box, 'Proyecto', 'all');
    await pick(box, 'Cuándo', 'today');
    assert.deepEqual(titles(box).sort(), ['Alfa hoy', 'Sin proyecto']);
    assert.deepEqual(doneTitles(box), [], 'the done task is unsorted and the filter hides it');
    await pick(box, 'Cuándo', 'all');

    await pick(box, 'Ordenar por', 'project');
    assert.deepEqual(titles(box), ['Alfa hoy', 'Beta mañana', 'Sin proyecto'], '«Sin proyecto» goes after the named ones');
    await pick(box, 'Ordenar por', 'activity');
    assert.deepEqual(titles(box), ['Beta mañana', 'Sin proyecto', 'Alfa hoy']);
    await pick(box, 'Ordenar por', 'stage');
    assert.deepEqual(titles(box), ['Beta mañana', 'Sin proyecto', 'Alfa hoy'], 'the newest placed first');

    // No rows with the filters: it says so, and one click clears them.
    await pick(box, 'Estado', 'review');
    assert.deepEqual(titles(box), []);
    assert.ok(text(box).includes('Ninguna tarea con estos filtros.'));
    await act(() => { button(box, 'Quitar los filtros').click(); });
    await settle();
    await nextFrame();
    assert.equal(titles(box).length, 3, 'the filters are off again, the done one still folded');
    assert.deepEqual(doneTitles(box), ['Alfa hecha'], 'the fold keeps its task');
    assert.equal(text(document.activeElement as Element), 'Beta mañana', 'the focus lands on the first row when the clearing button goes');
  } finally {
    projects.value = [];
    await unmount();
  }
});

test('the filters that are on are chips above the table; each leaves through its own × and the focus goes to its neighbour', async () => {
  rows = [
    aTask({ id: 'a', text: 'Alfa', over: { project: '/alfa' } }),
    aTask({ id: 'b', text: 'Beta', over: { project: '/beta' } }),
  ];
  const { projects } = await import('../web/src/sessions.ts');
  projects.value = [
    { id: 'p1', path: '/alfa', name: 'Alfa', exists: true, hidden: false, starred: false, worktrees: [], transcripts: 0, lastActivity: 0 },
    { id: 'p2', path: '/beta', name: 'Beta', exists: true, hidden: false, starred: false, worktrees: [], transcripts: 0, lastActivity: 0 },
  ];
  const { box, unmount } = await mount();
  try {
    assert.equal(box.querySelector('.tk-active-chips'), null, 'no filters, no chips');
    assert.equal(clearChips(box), null, 'and no «Quitar todos»');
    await pick(box, 'Estado', 'backlog');
    await pick(box, 'Proyecto', '/alfa');
    assert.deepEqual(chipLabels(box), ['Estado: Por empezar', 'Proyecto: Alfa'], 'one chip per filter that is on');
    assert.equal(text(clearChips(box)!), 'Quitar todos');

    const first = chipRemove(box, 'Estado: Por empezar');
    first.focus();
    await act(() => { first.click(); });
    await settle();
    // The focus first: reading a selector opens and closes «Filtros», which moves it.
    assert.equal(document.activeElement, chipRemove(box, 'Proyecto: Alfa'), 'the focus goes to the chip next to it');
    assert.deepEqual(chipLabels(box), ['Proyecto: Alfa'], 'its chip goes');
    assert.equal((await filterValue(box, 'Estado')), 'all', 'and its selector goes back to every stage');
    assert.deepEqual(server.to('POST /api/ui').at(-1)!.body, { tasks: { filters: { stage: 'all', project: '/alfa', when: 'all' } } }, 'removing a chip saves as changing its selector');
    assert.equal(liveAnnouncement(box), 'Filtro quitado: Estado: Por empezar.');
  } finally {
    projects.value = [];
    await unmount();
  }
});

test('the search is a chip too: removing it clears the field and writes nothing; the last chip leaves the focus on «Filtros»', async () => {
  rows = [aTask({ id: 'a', text: 'Preparar el acta' })];
  const { box, unmount } = await mount();
  try {
    await typeSearch(box, 'acta');
    assert.deepEqual(chipLabels(box), ['Búsqueda: acta'], 'the chip says it is the search, like the others');
    assert.equal(text(clearChips(box)!), 'Quitar todos');
    const remove = chipRemove(box, 'Búsqueda: acta');
    remove.focus();
    await act(() => { remove.click(); });
    await settle();
    await nextFrame();
    assert.equal(search(box).value, '', 'the field is empty again');
    assert.deepEqual(chipLabels(box), [], 'and its chip is gone');
    assert.equal(server.to('POST /api/ui').length, 0, 'the search is the visit\'s: removing it saves nothing');
    assert.equal(document.activeElement, filtersButton(box), 'with no chips left, the focus goes to «Filtros»');
    assert.equal(liveAnnouncement(box), 'Filtro quitado: Búsqueda: acta.');
  } finally {
    await unmount();
  }
});

test('«Quitar todos» leaves the selectors and the search as they come', async () => {
  rows = [
    aTask({ id: 'a', text: 'Alfa hoy', group: 'today', over: { project: '/alfa' } }),
    aTask({ id: 'b', text: 'Beta próxima', group: 'next', over: { project: '/beta' } }),
  ];
  const { projects } = await import('../web/src/sessions.ts');
  projects.value = [
    { id: 'p1', path: '/alfa', name: 'Alfa', exists: true, hidden: false, starred: false, worktrees: [], transcripts: 0, lastActivity: 0 },
    { id: 'p2', path: '/beta', name: 'Beta', exists: true, hidden: false, starred: false, worktrees: [], transcripts: 0, lastActivity: 0 },
  ];
  const { box, unmount } = await mount();
  try {
    await pick(box, 'Estado', 'backlog');
    await pick(box, 'Proyecto', '/alfa');
    await pick(box, 'Cuándo', 'today');
    await typeSearch(box, 'alfa');
    assert.deepEqual(chipLabels(box), ['Estado: Por empezar', 'Proyecto: Alfa', 'Cuándo: Hoy', 'Búsqueda: alfa']);
    await act(() => { clearChips(box)!.click(); });
    await settle();
    await nextFrame();
    assert.deepEqual(chipLabels(box), [], 'every chip goes');
    assert.equal(document.activeElement, filtersButton(box), 'the focus goes to «Filtros», as when the last chip goes');
    assert.equal((await filterValue(box, 'Estado')), 'all');
    assert.equal((await filterValue(box, 'Proyecto')), 'all');
    assert.equal((await filterValue(box, 'Cuándo')), 'all');
    assert.equal(search(box).value, '', 'the search goes too');
    assert.deepEqual(server.to('POST /api/ui').at(-1)!.body, { tasks: { filters: { stage: 'all', project: 'all', when: 'all' } } }, 'the defaults are saved once');
    assert.equal(liveAnnouncement(box), 'Todos los filtros quitados.');
  } finally {
    projects.value = [];
    await unmount();
  }
});

test('a saved project outside the options is not a chip', async () => {
  rows = [aTask({ id: 'a', text: 'Una tarea', over: { project: '/alfa' } })];
  const { box, unmount } = await mount(false, 0, { view: 'table', filters: { stage: 'backlog', project: '/ya-no', when: 'all' }, order: 'stage' });
  try {
    assert.deepEqual(chipLabels(box), ['Estado: Por empezar'], 'only the filter that applies is on');
    assert.equal((await filterValue(box, 'Proyecto')), 'all', 'the gone project shows every project');
    assert.equal(server.to('POST /api/ui').length, 0, 'and it is not written back');
  } finally {
    await unmount();
  }
});

test('«Quitar filtros» in «Filtros» does as «Quitar todos»: a saved project outside the options stays saved', async () => {
  rows = [aTask({ id: 'a', text: 'Una tarea', over: { project: '/alfa' } })];
  const { box, unmount } = await mount(false, 0, { view: 'table', filters: { stage: 'backlog', project: '/ya-no', when: 'all' }, order: 'stage' });
  try {
    await openFilters(box);
    await act(() => { box.querySelector<HTMLButtonElement>('.ds-filter-pop-foot button')!.click(); });
    await settle();
    await closeFilters(box);
    assert.deepEqual(chipLabels(box), [], 'the filters that applied are off');
    assert.deepEqual(server.to('POST /api/ui').at(-1)!.body, { tasks: { filters: { stage: 'all', project: '/ya-no', when: 'all' } } }, 'the saved project is not written over');
  } finally {
    await unmount();
  }
});

test('«Quitar todos» clears only the filters with a chip: a saved project outside the options stays saved', async () => {
  rows = [aTask({ id: 'a', text: 'Una tarea', over: { project: '/alfa' } })];
  const { box, unmount } = await mount(false, 0, { view: 'table', filters: { stage: 'backlog', project: '/ya-no', when: 'all' }, order: 'stage' });
  try {
    assert.deepEqual(chipLabels(box), ['Estado: Por empezar'], 'the gone project has no chip');
    await act(() => { clearChips(box)!.click(); });
    await settle();
    await nextFrame();
    assert.equal(document.activeElement, filtersButton(box), 'the focus goes to «Filtros»');
    assert.equal((await filterValue(box, 'Proyecto')), 'all', 'the table still shows every project');
    assert.deepEqual(server.to('POST /api/ui').at(-1)!.body, { tasks: { filters: { stage: 'all', project: '/ya-no', when: 'all' } } }, 'the saved project is not written over');
    assert.equal(appState.value!.ui.tasks!.filters.project, '/ya-no', 'and survives the visit');
  } finally {
    await unmount();
  }
});

test('the live region says the same filter again when it is removed twice', async () => {
  rows = [aTask({ id: 'a', text: 'Una tarea' })];
  const { box, unmount } = await mount();
  try {
    await pick(box, 'Estado', 'backlog');
    const first = chipRemove(box, 'Estado: Por empezar');
    first.focus();
    await act(() => { first.click(); });
    await settle();
    assert.equal(liveAnnouncement(box), 'Filtro quitado: Estado: Por empezar.');
    const firstNode = box.querySelector('.tk-chips-live span');

    await pick(box, 'Estado', 'backlog');
    const second = chipRemove(box, 'Estado: Por empezar');
    second.focus();
    await act(() => { second.click(); });
    await settle();
    assert.equal(liveAnnouncement(box), 'Filtro quitado: Estado: Por empezar.');
    assert.notEqual(box.querySelector('.tk-chips-live span'), firstNode, 'a new node, so a screen reader says it again');
  } finally {
    await unmount();
  }
});

test('a long search with quotes is one chip and keeps its whole text', async () => {
  rows = [aTask({ id: 'a', text: 'Otra tarea' })];
  const { box, unmount } = await mount();
  try {
    const query = `informe "raro" ${'palabra '.repeat(20)}`.trim();
    await typeSearch(box, query);
    const chip = `Búsqueda: ${query}`;
    assert.deepEqual(chipLabels(box), [chip], 'the chip keeps the whole search');
    const label = box.querySelector<HTMLElement>('.tk-active-chips .ds-chip-label')!;
    assert.equal(text(label), chip);
    assert.equal(label.getAttribute('title'), chip, 'and its whole text is the tooltip');
    assert.equal(box.querySelectorAll('.tk-active-chips .ds-chip').length, 1, 'it is one chip, not a broken row of them');
  } finally {
    await unmount();
  }
});

test('when the filters leave the table empty, the notice and the chips do not contradict', async () => {
  rows = [aTask({ id: 'a', text: 'Una tarea' })];
  const { box, unmount } = await mount();
  try {
    await pick(box, 'Estado', 'review');
    await typeSearch(box, 'nada');
    assert.deepEqual(chipLabels(box), ['Estado: En revisión', 'Búsqueda: nada'], 'the chips say what is on');
    assert.ok(text(box).includes('Ninguna tarea coincide con «nada».'), 'the notice says what is left');
    assert.ok(clearChips(box), 'the chips offer «Quitar todos»');
    assert.ok(button(box, 'Quitar los filtros'), 'and the empty notice offers its own way back');
  } finally {
    await unmount();
  }
});

test('the chips leave an open done fold as it is when one goes', async () => {
  rows = [
    aTask({ id: 'open', text: 'Abierta', over: { project: '/alfa' } }),
    aTask({ id: 'done', text: 'Hecha', over: { stage: 'done', project: '/alfa' } }),
  ];
  const { projects } = await import('../web/src/sessions.ts');
  projects.value = [{ id: 'p1', path: '/alfa', name: 'Alfa', exists: true, hidden: false, starred: false, worktrees: [], transcripts: 0, lastActivity: 0 }];
  const { box, unmount } = await mount();
  try {
    await openDone(box);
    await pick(box, 'Proyecto', '/alfa');
    assert.deepEqual(titles(box), ['Abierta']);
    assert.deepEqual(doneTitles(box), ['Hecha']);
    assert.deepEqual(chipLabels(box), ['Proyecto: Alfa']);
    const remove = chipRemove(box, 'Proyecto: Alfa');
    remove.focus();
    await act(() => { remove.click(); });
    await settle();
    assert.deepEqual(chipLabels(box), []);
    assert.equal(doneToggle(box)!.getAttribute('aria-expanded'), 'true', 'the fold stays open');
    assert.deepEqual(doneTitles(box), ['Hecha'], 'and the done task is still there');
  } finally {
    projects.value = [];
    await unmount();
  }
});

test('«···» has the row actions: mark done and undo, discard, remove and stop the session', async () => {
  rows = [
    aTask({ id: 'simple', text: 'Simple' }),
    aTask({ id: 'history', text: 'Con historia', over: { hasHistory: true } }),
    aTask({ id: 'running', text: 'En curso', over: { stage: 'running', sessionId: 's-table', session: session() } }),
  ];
  const { box, unmount } = await mount();
  try {
    const simple = row(box, 'Simple');
    assert.deepEqual(menuItems(simple), ['Marcar hecha', 'Hoy', 'Próximo', 'Algún día', 'Descartar', 'Borrar', 'Copiar enlace']);
    const copyItem = [...simple.querySelectorAll<HTMLElement>('[role="menuitem"]')].find((b) => text(b) === 'Copiar enlace')!;
    assert.equal(copyItem.previousElementSibling?.classList.contains('ds-menu-sep'), true, 'a line separates «Copiar enlace» from «Borrar»');
    await chooseMenu(simple, 'Marcar hecha');
    assert.deepEqual(server.to('POST /api/tasks/simple').at(-1)!.body, { done: true });
    assert.deepEqual(titles(box), ['Con historia', 'En curso'], 'a done row leaves the table for its fold');
    assert.equal(text(doneToggle(box)!.querySelector('.tk-count')), '1', 'the fold counts it');
    await openDone(box);
    assert.deepEqual(doneTitles(box), ['Simple'], 'and it is there when the fold opens');
    await chooseMenu(row(box, 'Simple'), 'Deshacer');
    assert.deepEqual(server.to('POST /api/tasks/simple').at(-1)!.body, { done: false }, 'Deshacer clears the delivery; Reabrir keeps it');
    assert.equal(doneToggle(box), null, 'with no done task left, the fold goes');
    assert.deepEqual(titles(box), ['Simple', 'Con historia', 'En curso'], 'and the row comes back to the table');

    assert.deepEqual(menuItems(row(box, 'Con historia')), ['Marcar hecha', 'Hoy', 'Próximo', 'Algún día', 'Descartar', 'Copiar enlace'], 'Borrar is not offered where the API answers 409');
    await chooseMenu(row(box, 'Con historia'), 'Descartar');
    assert.equal(server.to('POST /api/tasks/history/discard').length, 1);
    assert.equal(row(box, 'Con historia'), undefined);
    assert.equal(text(document.activeElement as Element), 'En curso', 'the focus follows the discarded row to its neighbour');

    await chooseMenu(row(box, 'En curso'), 'Parar la sesión');
    assert.equal(server.to('POST /api/sessions/s-table/interrupt').length, 1);
    assert.equal(toast.value?.text, 'Se paró');

    await chooseMenu(row(box, 'Simple'), 'Borrar');
    assert.equal(server.to('POST /api/tasks/simple/remove').length, 1);
    assert.equal(row(box, 'Simple'), undefined);
    assert.equal(toast.value?.text, 'Tarea borrada. Solo se puede deshacer desde este aviso.');
    assert.equal(text(document.activeElement as Element), 'En curso', 'the focus goes to the next row, not to the start of the page');
  } finally { await unmount(); }
});

test('«Copiar enlace» copies the full address of the row and of the card, and says so', async () => {
  rows = [aTask({ id: 'copy-row', text: 'Copiar la fila' })];
  const link = `${location.origin}${location.pathname}#/tasks/copy-row`;
  const first = await mount();
  try {
    copied.length = 0;
    toast.value = null;
    const tr = row(first.box, 'Copiar la fila');
    await openMenu(tr);
    const item = [...tr.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].find((b) => text(b) === 'Copiar enlace')!;
    assert.ok(item, 'the row menu offers it');
    await act(() => { item.focus(); item.click(); });
    await settle();
    assert.deepEqual(copied, [link]);
    assert.equal(toast.peek()?.text, 'Enlace copiado');
    assert.ok((document.activeElement as Element | null)?.closest('.ds-action'), 'the focus stays in the row\'s «···», not at the start of the page');
    assert.equal(location.hash, '#/tasks', 'copying opens nothing');
    assert.equal(document.querySelector('.bt-task-page'), null);
  } finally { await first.unmount(); }

  const board = await mount(true);
  try {
    copied.length = 0;
    toast.value = null;
    const card = board.box.querySelector<HTMLElement>('[data-task="copy-row"]')!;
    await openMenu(card);
    const item = [...card.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].find((b) => text(b) === 'Copiar enlace')!;
    assert.ok(item, 'the board card offers it too');
    await act(() => { item.focus(); item.click(); });
    await settle();
    assert.deepEqual(copied, [link]);
    assert.equal(toast.peek()?.text, 'Enlace copiado');
  } finally { await board.unmount(); }
});

test('the copied link of a subtask, a done task and a discarded one is that task\'s own page', async () => {
  rows = [
    aTask({ id: 'copy-main', text: 'La principal', over: { isParent: true, sliceCount: 1, slicesDone: 0 } }),
    aTask({ id: 'copy-child', text: 'La subtarea', over: { parentId: 'copy-main' } }),
    aTask({ id: 'copy-done', text: 'La hecha', over: { stage: 'done', done: true, doneAt: 1 } }),
    aTask({ id: 'copy-gone', text: 'La descartada', over: { stage: 'discarded' } }),
  ];
  const { box, unmount } = await mount();
  try {
    await act(() => { row(box, 'La principal').querySelector<HTMLButtonElement>('.tk-subtasks-toggle')!.click(); });
    await settle();
    await openDone(box);
    await act(() => { box.querySelector<HTMLButtonElement>('.tk-discarded-toggle')!.click(); });
    await settle();
    const cases: [string, string][] = [['La subtarea', 'copy-child'], ['La hecha', 'copy-done'], ['La descartada', 'copy-gone']];
    for (const [label, id] of cases) {
      copied.length = 0;
      await chooseMenu(row(box, label), 'Copiar enlace');
      assert.deepEqual(copied, [`${location.origin}${location.pathname}#/tasks/${id}`], `the link of «${label}» opens its own task`);
    }
  } finally { await unmount(); }
});

test('the copied address keeps the path it is served at, without the visit\'s query or hash; without a clipboard it opens a dialog with the link', async () => {
  rows = [aTask({ id: 'copy-path', text: 'Copiar con ruta' })];
  const { box, unmount } = await mount();
  const original = location.href;
  try {
    // A visit can carry a sign-in code and a filter: the link of the task carries neither.
    dom.reconfigure({ url: 'https://example.test/battuta/?token=x#c=abc123' });
    copied.length = 0;
    toast.value = null;
    await chooseMenu(row(box, 'Copiar con ruta'), 'Copiar enlace');
    assert.deepEqual(copied, ['https://example.test/battuta/#/tasks/copy-path']);

    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: undefined });
    copied.length = 0;
    toast.value = null;
    await chooseMenu(row(box, 'Copiar con ruta'), 'Copiar enlace');
    assert.deepEqual(copied, [], 'nothing was copied');
    assert.equal(toast.peek(), null, 'no toast: the dialog says it');
    const dialog = document.querySelector<HTMLElement>('.ds-dialog')!;
    assert.ok(dialog, 'the dialog is open');
    assert.equal(dialog.getAttribute('role'), 'dialog');
    assert.equal(text(dialog).includes('No se pudo copiar el enlace. Está seleccionado: cópialo con Cmd+C (Ctrl+C en Windows y Linux).'), true);
    const field = dialog.querySelector<HTMLInputElement>('input')!;
    assert.equal(field.value, 'https://example.test/battuta/#/tasks/copy-path');
    assert.equal(field.readOnly, true);
    assert.equal(document.activeElement, field, 'the field takes the focus');
    assert.equal(field.selectionStart, 0, 'the whole link is selected');
    assert.equal(field.selectionEnd, field.value.length);
    await act(() => { button(dialog, 'Cerrar').click(); });
    await settle();
    assert.equal(document.querySelector('.ds-dialog'), null, 'it closes');
  } finally {
    clipboardWorks = true;
    toast.value = null;
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: clipboard });
    dom.reconfigure({ url: original });
    await unmount();
  }
});

test('«···» programs a row: Programar writes its Cuándo and the filter follows it', async () => {
  rows = [aTask({ id: 'when', text: 'Programar desde la tabla', group: 'today' })];
  const { box, unmount } = await mount();
  try {
    await pick(box, 'Cuándo', 'today');
    const tr = row(box, 'Programar desde la tabla');
    await openMenu(tr);
    assert.deepEqual(menuHeadings(tr), ['Programar']);
    assert.ok(menuItems(tr).includes('Próximo'), menuItems(tr).join(' | '));
    const item = [...tr.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].find((b) => text(b) === 'Próximo')!;
    await act(() => { item.click(); });
    await settle();
    await nextFrame();
    assert.deepEqual(server.to('POST /api/tasks/when').at(-1)!.body, { group: 'next' });
    assert.equal(text(cell(row(box, 'Programar desde la tabla'), 4)), 'Próximo');
    assert.equal((await filterValue(box, 'Cuándo')), 'next', 'the filter follows the task it would hide');
  } finally { await unmount(); }
});

test('marking a row done sends the focus to its neighbour, or to the done fold when no row is left', async () => {
  rows = [
    aTask({ id: 'first', text: 'Primera' }),
    aTask({ id: 'second', text: 'Segunda' }),
  ];
  const { box, unmount } = await mount();
  try {
    await chooseMenu(row(box, 'Primera'), 'Marcar hecha');
    assert.deepEqual(titles(box), ['Segunda'], 'the row leaves the table');
    assert.equal(text(document.activeElement as Element), 'Segunda', 'the focus goes to the row next to it');
    await chooseMenu(row(box, 'Segunda'), 'Marcar hecha');
    assert.deepEqual(titles(box), []);
    assert.equal(document.activeElement, doneToggle(box), 'with no open row left, the focus goes to the done fold');
  } finally { await unmount(); }
});

test('accepting from «···» sends the focus to the neighbour row, as Descartar does', async () => {
  rows = [
    aTask({ id: 'review', text: 'En revisión', over: { stage: 'review', delivery: { summary: 'Listo', files: [], at: 1 } } }),
    aTask({ id: 'other', text: 'Otra tarea' }),
  ];
  const { box, unmount } = await mount();
  try {
    await chooseMenu(row(box, 'En revisión'), 'Aceptar');
    assert.equal(titles(box).includes('En revisión'), false, 'the accepted row leaves the table');
    assert.equal(text(document.activeElement as Element), 'Otra tarea', 'the focus goes to the row next to it');
  } finally { await unmount(); }
});

test('discarding the last row leaves the focus on the discarded fold, not back in the box', async () => {
  rows = [aTask({ id: 'only', text: 'La única' })];
  const { box, unmount } = await mount();
  try {
    await chooseMenu(row(box, 'La única'), 'Descartar');
    assert.equal(row(box, 'La única'), undefined, 'the table has no rows left');
    const fold = box.querySelector<HTMLElement>('.tk-discarded-toggle')!;
    assert.equal(document.activeElement, fold, 'the focus goes to the fold that now holds the task');
  } finally { await unmount(); }
});

test('the row moves through the existing transitions: to review, accept and reopen', async () => {
  rows = [
    aTask({ id: 'running', text: 'En curso', over: { stage: 'running', sessionId: 's-table', session: session() } }),
    aTask({ id: 'gone', text: 'Apartada', over: { stage: 'discarded' } }),
  ];
  const { box, unmount } = await mount();
  try {
    await chooseMenu(row(box, 'En curso'), 'Pasar a revisión');
    assert.equal(server.to('POST /api/tasks/running/deliver').length, 1);
    assert.equal(row(box, 'En curso').dataset.stage, 'review');
    assert.equal(text(cell(row(box, 'En curso'), 6)), 'Listo');

    await chooseMenu(row(box, 'En curso'), 'Aceptar');
    assert.equal(server.to('POST /api/tasks/running/accept').length, 1);
    assert.equal(row(box, 'En curso'), undefined, 'a done row is not in the table');
    await openDone(box);
    assert.equal(row(box, 'En curso').dataset.stage, 'done');
    assert.equal(text(cell(row(box, 'En curso'), 6)), 'Aceptada');
    await act(() => { doneToggle(box)!.click(); });
    await settle();

    const fold = box.querySelector<HTMLButtonElement>('.tk-discarded-toggle')!;
    await act(() => { fold.click(); });
    await settle();
    await chooseMenu(row(box, 'Apartada'), 'Reabrir');
    assert.equal(server.to('POST /api/tasks/gone/reopen').length, 1);
    assert.equal(row(box, 'Apartada').dataset.stage, 'backlog');
  } finally { await unmount(); }
});

test('the selector switches to the board and back, and the choice is kept in ui.json', async () => {
  rows = [aTask({ id: 'a', text: 'Una tarea' })];
  const { box, unmount } = await mount();
  try {
    assert.ok(box.querySelector('.tk-table'), 'the table is the default view');
    assert.equal(box.querySelector('.tk-board'), null);
    const board = [...box.querySelectorAll<HTMLButtonElement>('[role="radio"]')].find((b) => text(b) === 'Tablero')!;
    await act(() => { board.click(); });
    await settle();
    assert.ok(box.querySelector('.tk-board'), 'the board is the other view');
    assert.deepEqual(server.to('POST /api/ui').at(-1)!.body, { tasks: { view: 'board' } }, 'the view alone');
    const table = [...box.querySelectorAll<HTMLButtonElement>('[role="radio"]')].find((b) => text(b) === 'Tabla')!;
    await act(() => { table.click(); });
    await settle();
    assert.ok(box.querySelector('.tk-table'));
    assert.deepEqual(server.to('POST /api/ui').at(-1)!.body, { tasks: { view: 'table' } });
  } finally { await unmount(); }
});

test('a person who chose the board opens Tareas on the board', async () => {
  rows = [aTask({ id: 'a', text: 'Una tarea' })];
  const { box, unmount } = await mount(true);
  try {
    assert.ok(box.querySelector('.tk-board'), 'the saved board is the one that opens');
    assert.equal(box.querySelector('.tk-table'), null);
  } finally { await unmount(); }
});

test('the search filters as you type, in the title and the brief, combines with the filters and says how many are left', async () => {
  rows = [
    aTask({ id: 'sales', text: 'Informe de ventas', over: { brief: 'Las cifras del trimestre' } }),
    aTask({ id: 'minutes', text: 'Preparar el acta' }),
    aTask({ id: 'other', text: 'Otra tarea', over: { brief: 'Sin relación' } }),
  ];
  const { box, unmount } = await mount();
  try {
    assert.equal(search(box).value, '', 'it starts empty');
    assert.equal(search(box).getAttribute('type'), 'search');
    assert.equal(text(box.querySelector('.tk-search-slot .ds-field-label')), 'Buscar', 'the field has its name');
    assert.equal(search(box).placeholder, 'Buscar por título, encargo, criterio o entrega');
    assert.equal(box.querySelector('.tk-search-clear'), null, 'there is nothing to clear yet');

    await typeSearch(box, 'cifras');
    assert.deepEqual(titles(box), ['Informe de ventas'], 'a word of the brief finds the task, without capitals');
    assert.equal(text(box.querySelector('.tk-search-count')), 'En la tabla: 1.', 'the count says how many are left');

    await typeSearch(box, 'ACTA');
    assert.deepEqual(titles(box), ['Preparar el acta'], 'the title, without capitals');

    await typeSearch(box, 'relacion');
    assert.deepEqual(titles(box), ['Otra tarea'], 'it finds a word of the brief without its accent');

    await pick(box, 'Estado', 'backlog');
    assert.deepEqual(titles(box), ['Otra tarea'], 'it combines with the stage, and all are Backlog');

    await typeSearch(box, 'nada');
    assert.deepEqual(titles(box), []);
    assert.equal(text(box.querySelector('.tk-search-count')), 'En la tabla: 0.');
    assert.ok(text(box).includes('Ninguna tarea coincide con «nada».'), 'the empty state names the search');
    await act(() => { button(box, 'Quitar los filtros').click(); });
    await settle();
    await nextFrame();
    assert.equal(search(box).value, '', 'the clearing button clears the search too');
    // Read before «Filtros» opens: the popover takes the focus and gives it back on a timer of its own.
    assert.equal(text(document.activeElement as Element), 'Informe de ventas', 'the focus lands on the first row');
    assert.equal((await filterValue(box, 'Estado')), 'all', 'and the other filters');
    assert.deepEqual(titles(box).sort(), ['Informe de ventas', 'Otra tarea', 'Preparar el acta']);
  } finally { await unmount(); }
});

test('«/» focuses the search, Esc clears it and returns the focus to the table, and the clear button empties it', async () => {
  rows = [
    aTask({ id: 'a', text: 'Una tarea' }),
    aTask({ id: 'b', text: 'Preparar el acta' }),
  ];
  const { box, unmount } = await mount();
  try {
    box.querySelector<HTMLElement>('.tk-table-scroll')!.focus();
    await act(() => { document.dispatchEvent(new KeyboardEvent('keydown', { key: '/', bubbles: true })); });
    assert.equal(document.activeElement, search(box), '«/» takes the focus to the search');

    await typeSearch(box, 'acta');
    assert.deepEqual(titles(box), ['Preparar el acta']);
    const input = search(box);
    input.focus();
    await act(() => { input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); });
    await settle();
    await nextFrame();
    assert.equal(search(box).value, '', 'Esc clears the search');
    assert.equal(titles(box).length, 2, 'and every row comes back');
    assert.equal(document.activeElement, box.querySelector('.tk-table-scroll'), 'the focus returns to the table');

    await typeSearch(box, 'acta');
    assert.ok(box.querySelector('.tk-search-clear'), 'the clear button shows while there is a search');
    await act(() => { box.querySelector<HTMLButtonElement>('.tk-search-clear')!.click(); });
    await settle();
    assert.equal(search(box).value, '', 'the button clears it');
    assert.equal(document.activeElement, search(box), 'and the focus stays in the field, to keep typing');

    const create = box.querySelector<HTMLInputElement>('.tk-new input[type="text"]')!;
    create.focus();
    await act(() => { create.dispatchEvent(new KeyboardEvent('keydown', { key: '/', bubbles: true })); });
    assert.equal(document.activeElement, create, '«/» does not steal the key from another field');
  } finally { await unmount(); }
});

test('«/» does nothing with the one-letter shortcuts off', async () => {
  rows = [aTask({ id: 'a', text: 'Una tarea' })];
  const { box, unmount } = await mount();
  try {
    appState.value = { ...appState.value!, ui: { ...appState.value!.ui, keys: { letters: false } } };
    const region = box.querySelector<HTMLElement>('.tk-table-scroll')!;
    region.focus();
    await act(() => { document.dispatchEvent(new KeyboardEvent('keydown', { key: '/', bubbles: true })); });
    assert.equal(document.activeElement, region, 'the key is off, as the other one-letter shortcuts');
    assert.notEqual(document.activeElement, search(box));
  } finally { await unmount(); }
});

test('«/» moves the focus with a row menu closed on screen', async () => {
  rows = [aTask({ id: 'a', text: 'Una tarea' })];
  const { box, unmount } = await mount();
  try {
    const tr = row(box, 'Una tarea');
    assert.equal(tr.querySelector<HTMLDetailsElement>('details.ds-action')!.open, false, 'the menu is mounted closed');
    const region = box.querySelector<HTMLElement>('.tk-table-scroll')!;
    region.focus();
    await act(() => { document.dispatchEvent(new KeyboardEvent('keydown', { key: '/', bubbles: true })); });
    assert.equal(document.activeElement, search(box), 'a closed menu does not keep the key from the table');
  } finally { await unmount(); }
});

test('«/» does not move the focus away from a row menu that is open', async () => {
  rows = [aTask({ id: 'a', text: 'Una tarea' })];
  const { box, unmount } = await mount();
  try {
    await openMenu(row(box, 'Una tarea'));
    const before = document.activeElement;
    await act(() => { document.dispatchEvent(new KeyboardEvent('keydown', { key: '/', bubbles: true })); });
    assert.equal(document.activeElement, before, 'the open menu keeps the key');
    assert.notEqual(document.activeElement, search(box));
  } finally { await unmount(); }
});

test('a search that matches only done tasks counts them in the fold and points to it', async () => {
  rows = [
    aTask({ id: 'open', text: 'Otra tarea' }),
    aTask({ id: 'done', text: 'Acta cerrada', over: { stage: 'done' } }),
  ];
  const { box, unmount } = await mount();
  try {
    assert.equal(text(doneToggle(box)!.querySelector('.tk-count')), '1', 'without filters, the count is doneCount');
    await typeSearch(box, 'acta');
    assert.deepEqual(titles(box), []);
    assert.equal(text(doneToggle(box)!.querySelector('.tk-count')), '1', 'with a search, the fold counts the matches');
    assert.ok(text(box).includes('Ninguna tarea en la tabla coincide; 1 en Hechas.'), 'the empty notice points to the fold');
    assert.ok(!text(box).includes('Ninguna tarea coincide con «acta»'), 'it does not say that nothing matches');
    await act(() => { button(box, 'Quitar los filtros').click(); });
    await settle();
    assert.equal(text(doneToggle(box)!.querySelector('.tk-count')), '1', 'cleared, the count is doneCount again');
    assert.deepEqual(titles(box), ['Otra tarea']);
  } finally { await unmount(); }
});

test('a filter counts the done tasks it matches, and the empty notice names Hechas and Descartadas', async () => {
  rows = [
    aTask({ id: 'open', text: 'Otra tarea' }),
    aTask({ id: 'done-alfa', text: 'Acta cerrada', over: { stage: 'done', project: '/alfa' } }),
    aTask({ id: 'done-beta', text: 'Cifras', over: { stage: 'done', project: '/beta' } }),
    aTask({ id: 'gone', text: 'Acta apartada', over: { stage: 'discarded', project: '/alfa' } }),
  ];
  const { projects } = await import('../web/src/sessions.ts');
  projects.value = [
    { id: 'p1', path: '/alfa', name: 'Alfa', exists: true, hidden: false, starred: false, worktrees: [], transcripts: 0, lastActivity: 0 },
    { id: 'p2', path: '/beta', name: 'Beta', exists: true, hidden: false, starred: false, worktrees: [], transcripts: 0, lastActivity: 0 },
  ];
  const { box, unmount } = await mount();
  try {
    assert.equal(text(doneToggle(box)!.querySelector('.tk-count')), '2', 'without filters, every done task counts');
    await pick(box, 'Proyecto', '/alfa');
    assert.deepEqual(titles(box), []);
    assert.equal(text(doneToggle(box)!.querySelector('.tk-count')), '1', 'with a filter, the fold counts what it holds');
    assert.ok(text(box).includes('Ninguna tarea en la tabla coincide; 1 en Hechas y 1 en Descartadas.'), 'with matches in both folds, the empty notice names both');
  } finally {
    projects.value = [];
    await unmount();
  }
});

test('with no rows but matching discarded tasks, the empty state counts them instead of saying nothing matches', async () => {
  rows = [
    aTask({ id: 'one', text: 'Informe descartado uno', over: { stage: 'discarded' } }),
    aTask({ id: 'two', text: 'Informe descartado dos', over: { stage: 'discarded' } }),
  ];
  const { box, unmount } = await mount();
  try {
    await typeSearch(box, 'informe');
    assert.deepEqual(titles(box), [], 'the table has no rows');
    assert.ok(text(box).includes('Ninguna tarea en la tabla coincide; 2 en Descartadas.'), 'the notice says where the matches are');
    assert.ok(!text(box).includes('Ninguna tarea coincide con «informe»'), 'it does not say that nothing matches');
    assert.equal(text(box.querySelector('.tk-search-count')), 'En la tabla: 0.');
  } finally { await unmount(); }
});

test('«/» does not pass under a modal dialog that is not one of the known overlays', async () => {
  rows = [aTask({ id: 'a', text: 'Una tarea' })];
  const { box, unmount } = await mount();
  try {
    const modal = document.createElement('div');
    modal.setAttribute('aria-modal', 'true');
    modal.setAttribute('role', 'alertdialog');
    document.body.append(modal);
    try {
      const region = box.querySelector<HTMLElement>('.tk-table-scroll')!;
      region.focus();
      await act(() => { document.dispatchEvent(new KeyboardEvent('keydown', { key: '/', bubbles: true })); });
      assert.equal(document.activeElement, region, 'the modal keeps the key');
      assert.notEqual(document.activeElement, search(box));
    } finally { modal.remove(); }
  } finally { await unmount(); }
});

test('when done tasks are not loaded, the count is said in the done fold or with Estado = Hecha, never twice', async () => {
  rows = [aTask({ id: 'a', text: 'Una tarea' })];
  const { box, unmount } = await mount(false, 3);
  try {
    await typeSearch(box, 'zzz');
    assert.deepEqual(titles(box), []);
    assert.equal(doneToggle(box), null, 'a search with no done matches draws no fold');
    assert.ok(!text(box).includes('Sin cargar:'), 'and nothing repeats the older done');
    await act(() => { box.querySelector<HTMLButtonElement>('.tk-search-clear')!.click(); });
    await settle();
    assert.equal(text(doneToggle(box)!.querySelector('.tk-count')), '3', 'without a search, the fold counts them all');
    await openDone(box);
    assert.ok(text(box).includes('Sin cargar: 3 hechas más antiguas.'), 'open, the fold counts the done not loaded');
    await pick(box, 'Estado', 'backlog');
    assert.equal(doneToggle(box), null, 'Backlog draws no done fold');
    await pick(box, 'Estado', 'done');
    assert.ok(text(box).includes('Sin cargar: 3 hechas más antiguas.'), 'Hecha shows them directly, and says how many are not loaded');
    assert.ok(text(box).includes('Se ven las últimas 0 de 3.'), 'and how many of the count it shows');
    await pick(box, 'Estado', 'all');
    assert.ok(text(box).includes('Sin cargar: 3 hechas más antiguas.'), 'back in every stage, the open fold says it once');
    await act(() => { doneToggle(box)!.click(); });
    await settle();
    assert.ok(!text(box).includes('Sin cargar:'), 'closed again, the table does not repeat it');
  } finally { await unmount(); }
});
