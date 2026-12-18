import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fakeServer, stateOf, settle, nextFrame, text, button, failure, EMPTY_STATE_ROUTES, type Call } from './web-dom.ts';
import { until } from './until.ts';
import type { TaskGroup, TaskStage, TaskView } from '../src/shared/tasks.ts';

/** The server's tasks, kept here: the page reads and writes them through the fake routes. */
let rows: TaskView[] = [];
let n = 0;
/** The last row «Borrar» took away, what the fake restores for «Deshacer». */
let lastRemoved: TaskView | null = null;
/** The next restore the fake refuses (a dropped network). */
let refuseRestore = false;
/** The next restore the fake answers as detached (its parent is gone or full). */
let detachRestore = false;
/** A task as the server reads it: the loop's fields empty, stage from `done`. */
const aTask = (b: { text: string; group?: TaskGroup; done?: boolean; id?: string; over?: Partial<TaskView> }): TaskView => ({
  id: b.id ?? `task-${++n}-0000`, text: b.text.trim(), group: b.group ?? 'unsorted', stage: b.done ? 'done' : 'backlog',
  done: b.done ?? false, doneAt: b.done ? n : null, placedAt: n, createdAt: n,
  project: null, assistant: null, model: null, brief: null, criteria: null, sessionId: null, originSessionId: null, createdBySession: false, parentId: null,
  delivery: null, startError: null, session: null, sessionMissing: false, hasHistory: false,
  ...b.over,
});
/** The next new task the server refuses (a dropped network, the limit). */
let refuseNextAdd = false;
const view = () => {
  const open = rows.filter((t) => !t.done && t.stage !== 'done' && t.stage !== 'discarded').sort((a, b) => b.placedAt - a.placedAt);
  const done = rows.filter((t) => t.done || t.stage === 'done').sort((a, b) => (b.doneAt ?? 0) - (a.doneAt ?? 0));
  const discarded = rows.filter((t) => t.stage === 'discarded').sort((a, b) => b.placedAt - a.placedAt);
  return { open, done, doneCount: done.length, discarded };
};
const server = fakeServer({
  ...EMPTY_STATE_ROUTES,
  'GET /api/tasks': () => view(),
  'GET /api/tasks/*': (c: Call) => {
    const task = rows.find((x) => x.id === c.path.split('/')[3]);
    if (!task) return failure(404, 'not-found');
    return {
      task,
      events: [],
      slices: rows.filter((x) => x.parentId === task.id),
      parent: rows.find((x) => x.id === task.parentId) ?? null,
    };
  },
  'POST /api/tasks': (c: Call) => {
    if (refuseNextAdd) { refuseNextAdd = false; return failure(500, 'failed'); }
    const b = c.body as { text: string; group?: TaskGroup; done?: boolean; project?: string | null };
    const t: TaskView = aTask({ text: b.text, ...(b.group ? { group: b.group } : {}), ...(b.done !== undefined ? { done: b.done } : {}), ...(b.project !== undefined ? { over: { project: b.project } } : {}) });
    rows.push(t);
    return t;
  },
  'POST /api/tasks/*': (c: Call) => {
    const [, , , id, what] = c.path.split('/');
    if (what === 'restore') {
      if (refuseRestore) { refuseRestore = false; return failure(500, 'failed'); }
      if (!lastRemoved || lastRemoved.id !== id) return failure(410, 'restore-expired');
      const back = detachRestore ? { ...lastRemoved, parentId: null, detached: true } : lastRemoved;
      rows.push(back);
      detachRestore = false;
      lastRemoved = null;
      return back;
    }
    const t = rows.find((x) => x.id === id);
    if (!t) return failure(404, 'not-found');
    if (what === 'slices') {
      const b = c.body as { text: string };
      const slice = aTask({ text: b.text, ...(t.group ? { group: t.group } : {}), over: { parentId: t.id, project: t.project } });
      rows.push(slice);
      t.isParent = true;
      t.sliceCount = rows.filter((x) => x.parentId === t.id && x.stage !== 'discarded').length;
      t.slicesDone = rows.filter((x) => x.parentId === t.id && x.stage === 'done').length;
      return { parent: t, slice };
    }
    if (what === 'remove') { lastRemoved = t; rows = rows.filter((x) => x !== t); return undefined; }
    n++;
    if (what === 'discard') { t.stage = 'discarded'; t.done = false; t.doneAt = null; t.placedAt = n; return t; }
    if (what === 'reopen') { t.stage = 'backlog'; t.done = false; t.doneAt = null; t.sessionId = null; t.delivery = null; t.placedAt = n; return t; }
    if (what === 'accept') { t.stage = 'done'; t.done = true; t.doneAt = n; return t; }
    if (what === 'deliver') { t.stage = 'review'; t.delivery = { summary: 'Listo', files: [], at: n }; return t; }
    const b = c.body as { group?: TaskGroup; done?: boolean };
    if (b.group) { t.group = b.group; t.placedAt = n; }
    if (b.done !== undefined) {
      t.done = b.done;
      t.stage = b.done ? 'done' : 'backlog';
      t.doneAt = b.done ? n : null;
      if (!b.done) { t.placedAt = n; t.sessionId = null; t.delivery = null; }
    }
    return t;
  },
});

const { appState, routeId, t } = await import('../web/src/store.ts');
const { render, h } = await import('preact');
const { act } = await import('preact/test-utils');
const { toast } = await import('../web/src/toast.ts');
const { TasksScreen } = await import('../web/src/screens/TasksScreen.tsx');
const { resetTaskList, taskList } = await import('../web/src/tasks.ts');

/** These tests are the board's: the screen opens on the table, and «Tablero» is pressed first. */
async function mount() {
  server.calls.length = 0;
  lastRemoved = null;
  refuseRestore = false;
  detachRestore = false;
  refuseNextAdd = false;
  appState.value = stateOf({ lang: 'es' });
  resetTaskList();
  // The tasks address is part of the screen state: every test starts on the list, with nothing open
  // and no entry left marked by the previous one.
  routeId.value = null;
  history.replaceState(null, '', '#/tasks');
  const box = document.createElement('div');
  document.body.append(box);
  await act(() => { render(h(TasksScreen, {}), box); });
  await settle();
  await nextFrame();
  const board = [...box.querySelectorAll<HTMLButtonElement>('[role="radio"]')].find((b) => text(b) === 'Tablero');
  if (board) {
    await act(() => { board.click(); });
    await settle();
    await nextFrame();
  }
  return { box, unmount: async () => { await act(() => { render(null, box); }); box.remove(); } };
}

const input = (box: Element) => box.querySelector<HTMLInputElement>('input[type="text"]')!;
async function write(box: Element, value: string) {
  const i = input(box);
  await act(() => { i.value = value; i.dispatchEvent(new Event('input', { bubbles: true })); });
  await act(() => { i.form!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })); });
  await settle();
}
/** The columns, with how many cards each shows. */
const headings = (box: Element) => [...box.querySelectorAll('.tk-col > .tk-col-title')].map((x) => text(x));
const column = (box: Element, stage: TaskStage) => box.querySelector<HTMLElement>(`.tk-col--${stage}`)!;
const cards = (box: Element, stage: TaskStage) => [...column(box, stage).querySelectorAll<HTMLElement>('[data-task]')].map((li) => text(li.querySelector('.tk-text')));
const row = (box: Element, label: string) => [...box.querySelectorAll<HTMLElement>('li[data-task]')].find((li) => text(li.querySelector('.tk-text')) === label)!;
const filterChip = (box: Element, label: string) => [...box.querySelectorAll<HTMLButtonElement>('.tk-filter [role="radio"]')].find((b) => text(b) === label)!;
const createProject = (box: Element) => [...box.querySelectorAll<HTMLElement>('.tk-new .ds-field')].find((f) => text(f.querySelector('.ds-field-label')).includes('Proyecto'))!.querySelector('select')!;
const alertBanner = (box: Element) => box.querySelector<HTMLElement>('.ds-banner[role="alert"]');
const openMenu = async (li: Element) => {
  await act(() => { li.querySelector<HTMLElement>('.ds-action-trigger')!.click(); });
  await settle();
};
const menuItems = (li: Element) => [...li.querySelectorAll<HTMLElement>('[role="menuitem"]')].map(text);
const chooseMenu = async (li: Element, label: string) => {
  await openMenu(li);
  const item = [...li.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].find((b) => text(b) === label);
  assert.ok(item, `the menu has «${label}»: ${menuItems(li).join(' | ')}`);
  await act(() => { item.click(); });
  await settle();
  await nextFrame();
};

test('the empty screen: the box has its label and the focus; five stage columns and the «Cuándo» filter', async () => {
  rows = [];
  const { box, unmount } = await mount();
  try {
    const i = input(box);
    assert.equal(i.getAttribute('placeholder'), '¿Qué no quieres que se te olvide?');
    assert.ok(i.labels && i.labels.length > 0 && text(i.labels[0]) !== '', 'the box has a label');
    assert.equal(document.activeElement, i, 'the box has the focus on entering');
    assert.deepEqual(headings(box), ['Por empezar 0', 'En marcha 0', 'Esperando 0', 'En revisión 0', 'Hecha 0']);
    assert.deepEqual([...box.querySelectorAll('.tk-filter [role="radiogroup"][aria-label="Cuándo"] [role="radio"]')].map((b) => [text(b), b.getAttribute('aria-checked')]), [
      ['Todas', 'true'], ['Sin ordenar', 'false'], ['Hoy', 'false'], ['Próximo', 'false'], ['Algún día', 'false'],
    ]);
    assert.equal(box.querySelector('.tk-discarded'), null, 'there is no discarded column when there is nothing discarded');
  } finally {
    await unmount();
  }
});

test('the create box writes the project open in the address or chosen in its list; without one, as today', async () => {
  rows = [];
  const { projects } = await import('../web/src/sessions.ts');
  const { routeQuery } = await import('../web/src/store.ts');
  projects.value = [
    { id: 'p1', path: '/proyecto-uno', name: 'Uno', exists: true, hidden: false, starred: false, worktrees: [], transcripts: 0, lastActivity: 0 },
    { id: 'p2', path: '/proyecto-dos', name: 'Dos', exists: true, hidden: false, starred: false, worktrees: [], transcripts: 0, lastActivity: 0 },
  ];
  routeQuery.value = new URLSearchParams('project=p1');
  const { box, unmount } = await mount();
  try {
    let select = createProject(box);
    assert.equal(select.value, '/proyecto-uno', 'the project open in the address is the default');
    await act(() => { select.value = '/proyecto-dos'; select.dispatchEvent(new Event('change', { bubbles: true })); });
    await write(box, 'Con proyecto');
    assert.deepEqual(server.to('POST /api/tasks').at(-1)!.body, { text: 'Con proyecto', project: '/proyecto-dos' });

    select = createProject(box);
    await act(() => { select.value = ''; select.dispatchEvent(new Event('change', { bubbles: true })); });
    await write(box, 'Sin proyecto');
    assert.deepEqual(server.to('POST /api/tasks').at(-1)!.body, { text: 'Sin proyecto' }, 'no project, as today');
  } finally {
    routeQuery.value = new URLSearchParams();
    projects.value = [];
    await unmount();
  }
});

test('Intro saves and empties the box; what is written falls in Backlog, and «Cuándo» is a filter on the same board', async () => {
  rows = [];
  const { box, unmount } = await mount();
  try {
    await write(box, 'Renovar el dominio de la web');
    assert.equal(input(box).value, '', 'the box is empty for the next one');
    assert.equal(document.activeElement, input(box), 'and keeps the focus');
    await write(box, 'Llamar al banco');
    await write(box, '   ');
    assert.equal(server.to('POST /api/tasks').length, 2, 'an empty line is not sent');
    assert.deepEqual(cards(box, 'backlog'), ['Llamar al banco', 'Renovar el dominio de la web'], 'the newest first, in Backlog');
    assert.deepEqual(headings(box), ['Por empezar 2', 'En marcha 0', 'Esperando 0', 'En revisión 0', 'Hecha 0'], 'the columns never change');

    const taskRow = row(box, 'Renovar el dominio de la web');
    assert.equal(taskRow.querySelector('input[type="checkbox"]'), null, 'the card has no checkbox');
    await chooseMenu(taskRow, 'Hoy');
    assert.deepEqual(server.to(`POST /api/tasks/${taskRow.dataset.task}`).at(-1)!.body, { group: 'today' });
    assert.equal(text(document.activeElement as Element), 'Renovar el dominio de la web', 'the title keeps the focus after Programar');
    await act(() => { filterChip(box, 'Hoy').click(); });
    await settle();
    assert.deepEqual(cards(box, 'backlog'), ['Renovar el dominio de la web'], 'Hoy keeps only its own task');
    assert.deepEqual(headings(box), ['Por empezar 1', 'En marcha 0', 'Esperando 0', 'En revisión 0', 'Hecha 0'], 'the columns are still the stages');
    await act(() => { filterChip(box, 'Todas').click(); });
    await settle();
    assert.deepEqual(cards(box, 'backlog'), ['Renovar el dominio de la web', 'Llamar al banco']);

    // Writing while filtered for Hoy would hide the new one: the filter opens so it is seen.
    await act(() => { filterChip(box, 'Hoy').click(); });
    await settle();
    await write(box, 'Otra');
    assert.equal(filterChip(box, 'Todas').getAttribute('aria-checked'), 'true');
    assert.deepEqual(cards(box, 'backlog'), ['Otra', 'Renovar el dominio de la web', 'Llamar al banco']);
  } finally {
    await unmount();
  }
});

test('the «···» marks a card done and undoes it; the title only opens the panel', async () => {
  rows = [];
  const { box, unmount } = await mount();
  try {
    await write(box, 'Renovar el dominio');
    const card = row(box, 'Renovar el dominio');
    assert.equal(box.querySelectorAll('input[type="checkbox"]').length, 0, 'no checkbox in the board');
    const title = card.querySelector<HTMLButtonElement>('.tk-open')!;
    assert.equal(title.getAttribute('aria-label'), 'Abrir la tarea «Renovar el dominio»');
    assert.equal(row(box, 'Renovar el dominio').dataset.stage, 'backlog', 'opening it did not mark it done');
    await act(() => { title.click(); });
    await settle();
    await nextFrame();
    assert.ok(document.querySelector('.bt-task-page'), 'the title opens the page');
    await act(async () => { location.hash = '#/tasks'; window.dispatchEvent(new HashChangeEvent('hashchange')); });
    await settle();
    await nextFrame();

    await chooseMenu(row(box, 'Renovar el dominio'), 'Marcar hecha');
    assert.deepEqual(headings(box), ['Por empezar 0', 'En marcha 0', 'Esperando 0', 'En revisión 0', 'Hecha 1']);
    assert.deepEqual(cards(box, 'done'), ['Renovar el dominio']);
    await chooseMenu(row(box, 'Renovar el dominio'), 'Deshacer');
    assert.deepEqual(cards(box, 'done'), []);
    assert.deepEqual(cards(box, 'backlog'), ['Renovar el dominio']);
  } finally {
    await unmount();
  }
});

test('on a phone Tareas is in «Más», and leaves with its module', async () => {
  const { MobileBar } = await import('../web/src/shell/MobileBar.tsx');
  const { MODULES } = await import('../src/shared/modules.ts');
  const all = MODULES.filter((m) => !m.hidden).map((m) => m.id);
  for (const on of [all, all.filter((id) => id !== 'tasks')]) {
    appState.value = stateOf({ lang: 'es', modules: { profile: 'development', start: 'development', on, ask: false } });
    const box = document.createElement('div');
    document.body.append(box);
    await act(() => { render(h(MobileBar, { onOpenGuide: () => {} }), box); });
    await act(() => { button(box, 'Más').click(); });
    const rows = [...document.querySelectorAll('.bt-menu-row')].map((b) => text(b));
    if (on.includes('tasks')) {
      assert.equal(rows[0], 'Tareas', rows.join(' | '));
      await act(() => { button(document.body, 'Tareas').click(); });
      assert.equal(location.hash, '#/tasks');
    } else {
      assert.ok(!rows.includes('Tareas'), rows.join(' | '));
    }
    await act(() => { render(null, box); });
    box.remove();
  }
});

test('Borrar takes a task away at once, with Deshacer that restores it as it was', async () => {
  rows = [];
  const { box, unmount } = await mount();
  try {
    await write(box, 'apuntada por error');
    await chooseMenu(row(box, 'apuntada por error'), 'Próximo');
    const card = row(box, 'apuntada por error');
    await openMenu(card);
    const remove = [...card.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].find((b) => text(b) === 'Borrar');
    assert.ok(remove, 'Borrar is in «···»');
    assert.equal(remove.getAttribute('aria-label'), 'Borrar «apuntada por error»', 'the action is named for its task');
    const id = card.dataset.task!;
    await act(() => { remove.click(); });
    await settle();
    assert.equal(row(box, 'apuntada por error'), undefined);
    assert.equal(toast.value?.text, 'Tarea borrada. Solo se puede deshacer desde este aviso.');
    await act(async () => { await toast.value!.undo!(); });
    await settle();
    assert.equal(server.to(`POST /api/tasks/${id}/restore`).length, 1, 'Deshacer restores the removed row');
    assert.ok(row(box, 'apuntada por error'), 'back on the board');
  } finally {
    await unmount();
  }
});

/** Where the focus is: the task's text and which of its controls, or the box. */
const focused = (box: Element): string => {
  const a = document.activeElement as HTMLElement | null;
  if (a === input(box)) return 'box';
  const li = a?.closest('li');
  return li ? `${text(li.querySelector('.tk-text'))} · ${a!.dataset.focus ?? a!.getAttribute('aria-label') ?? a!.className}` : String(a?.tagName);
};

test('the focus stays with the card: it follows its move, its mark and the next one after Borrar', async () => {
  rows = [];
  const { box, unmount } = await mount();
  try {
    await write(box, 'tres');
    await write(box, 'dos');
    await write(box, 'uno');
    // «Programar» on the first card: the title keeps the focus.
    await chooseMenu(row(box, 'uno'), 'Hoy');
    await nextFrame();
    assert.equal(focused(box), 'uno · title');
    // Marked done: the same card's title, now in Hecha.
    await chooseMenu(row(box, 'dos'), 'Marcar hecha');
    await nextFrame();
    assert.equal(focused(box), 'dos · title');
    assert.deepEqual(cards(box, 'done'), ['dos']);
    // Borrar on «tres»: the next card of its column (or the previous one when it is the last).
    await chooseMenu(row(box, 'tres'), 'Borrar');
    await nextFrame();
    assert.equal(focused(box), 'uno · title', 'the task that stays in Backlog');
  } finally {
    await unmount();
  }
});

test('a move between columns uses the existing action: Backlog to Hecha, and Hecha back to Backlog', async () => {
  rows = [];
  const { box, unmount } = await mount();
  try {
    await write(box, 'Pasa a hecha');
    const id = row(box, 'Pasa a hecha').dataset.task!;
    const items = menuItems(row(box, 'Pasa a hecha'));
    assert.ok(items.includes('Marcar hecha'), items.join(' | '));
    await chooseMenu(row(box, 'Pasa a hecha'), 'Marcar hecha');
    assert.deepEqual(server.to(`POST /api/tasks/${id}`).at(-1)!.body, { done: true });
    assert.deepEqual(cards(box, 'done'), ['Pasa a hecha']);
    assert.ok(menuItems(row(box, 'Pasa a hecha')).includes('Deshacer'));
    await chooseMenu(row(box, 'Pasa a hecha'), 'Deshacer');
    assert.deepEqual(server.to(`POST /api/tasks/${id}`).at(-1)!.body, { done: false });
    assert.deepEqual(cards(box, 'backlog'), ['Pasa a hecha']);
  } finally {
    await unmount();
  }
});

test('a running card offers «En revisión» and a review card accepts; a failed turn does not offer it', async () => {
  const session = { id: 's-move', state: 'running' as const, status: 'open' as const, lastTurnOk: null, cwd: '/p', projectPath: '/p', assistant: 'claude-code', asks: 0, startError: null };
  rows = [
    aTask({ id: 'task-running-0000', text: 'En curso', over: { stage: 'running', sessionId: 's-move', session } }),
    aTask({ id: 'task-failed-0000', text: 'Falló', over: { stage: 'running', sessionId: 's-move', session: { ...session, lastTurnOk: false } } }),
    aTask({ id: 'task-review-0000', text: 'Para revisar', over: { stage: 'review', sessionId: 's-move', session: { ...session, lastTurnOk: true } } }),
  ];
  const { box, unmount } = await mount();
  try {
    assert.ok(menuItems(row(box, 'En curso')).includes('Pasar a revisión'));
    assert.equal(menuItems(row(box, 'Falló')).includes('Pasar a revisión'), false, 'a failed turn continues in the panel, never a move');
    assert.ok(menuItems(row(box, 'Para revisar')).includes('Aceptar'));
    assert.ok(menuItems(row(box, 'Para revisar')).includes('Marcar hecha'), 'review can be closed without accepting');
    await chooseMenu(row(box, 'En curso'), 'Pasar a revisión');
    assert.equal(server.to('POST /api/tasks/task-running-0000/deliver').length, 1);
    assert.deepEqual(cards(box, 'review').sort(), ['En curso', 'Para revisar']);
    await chooseMenu(row(box, 'Para revisar'), 'Aceptar');
    assert.equal(server.to('POST /api/tasks/task-review-0000/accept').length, 1);
    assert.deepEqual(cards(box, 'done'), ['Para revisar']);
  } finally {
    await unmount();
  }
});

test('nothing written is lost: a failed save names the text, a failed Deshacer puts it back in the box', async () => {
  rows = [];
  const { box, unmount } = await mount();
  try {
    // Written, Enter, and the next one already started when the first fails.
    const i = input(box);
    await act(() => { i.value = 'Renovar el dominio'; i.dispatchEvent(new Event('input', { bubbles: true })); });
    refuseNextAdd = true;
    await act(() => { i.form!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })); });
    await act(() => { i.value = 'Llamar'; i.dispatchEvent(new Event('input', { bubbles: true })); });
    await settle();
    assert.ok(alertBanner(box), 'the failed save is the page banner');
    assert.equal(text(alertBanner(box)!), 'No se pudo guardar «Renovar el dominio». Prueba otra vez.');
    assert.equal(input(box).value, 'Llamar', 'what was being written stays');

    await act(() => { i.value = ''; i.dispatchEvent(new Event('input', { bubbles: true })); });
    await write(box, 'apuntada por error');
    await chooseMenu(row(box, 'apuntada por error'), 'Borrar');
    await settle();
    refuseRestore = true;
    await act(async () => { await toast.value!.undo!(); });
    await settle();
    assert.equal(input(box).value, 'apuntada por error', 'back in the box, to save again');
    assert.ok(alertBanner(box), 'the failed undo is the page banner');
    assert.equal(text(alertBanner(box)!), 'No se pudo guardar «apuntada por error». Prueba otra vez.');
  } finally {
    await unmount();
  }
});

test('Borrar twice (a double click, another tab) is no error: it is gone either way', async () => {
  rows = [];
  const { box, unmount } = await mount();
  try {
    await write(box, 'una');
    const card = row(box, 'una');
    await openMenu(card);
    const item = [...card.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].find((b) => text(b) === 'Borrar')!;
    rows = [];
    await act(() => { item.click(); });
    await settle();
    assert.equal(row(box, 'una'), undefined);
    assert.equal(box.querySelector('[role="alert"]'), null);
  } finally {
    await unmount();
  }
});

test('a change in another tab or device is read again (the tasks event)', async () => {
  rows = [];
  const { tasksLive } = await import('../web/src/tasks.ts');
  const { box, unmount } = await mount();
  try {
    rows.push(aTask({ id: 'task-otra-0000', text: 'desde el móvil', group: 'today' }));
    await act(() => { tasksLive.value++; });
    await settle();
    assert.ok(row(box, 'desde el móvil'));
  } finally {
    await unmount();
  }
});

test('the task page opens with its stage, asks for a project and returns the focus to its row', async () => {
  rows = [aTask({ id: 'task-panel-0000', text: 'Prepara el informe', group: 'today' })];
  const { box, unmount } = await mount();
  try {
    const open = row(box, 'Prepara el informe').querySelector<HTMLButtonElement>('button[aria-label="Abrir la tarea «Prepara el informe»"]')!;
    assert.ok(open, 'the card opens its page');
    await act(() => { open.focus(); open.click(); });
    await settle();
    await nextFrame();
    const page = document.querySelector('.bt-task-page')!;
    assert.ok(page, 'the task is a page');
    await until(() => document.activeElement?.classList.contains('ds-page-title'), 'the page title takes the focus');
    assert.ok(text(page).includes('Por empezar'), text(page));
    assert.equal(page.querySelector('[aria-live="polite"]')?.textContent, 'Por empezar');
    const back = page.querySelector<HTMLAnchorElement>('.ds-page-back')!;
    assert.equal(back.getAttribute('href'), '#/tasks', 'the way back is the list address');
    assert.equal(text(back), 'Tareas');
    const start = button(page, 'Lanzar sesión');
    assert.equal(start.disabled, false, 'a personal task may start once a project is chosen');
    assert.equal(page.querySelectorAll('textarea').length, 0, 'the page opens in reading, without forms');
    await act(() => { start.click(); });
    await settle();
    assert.ok(text(page).includes('Elige un proyecto para empezar'), 'Lanzar sesión asks for the project it needs');
    assert.ok(page.querySelector<HTMLSelectElement>('select[data-field="project"]'), 'and shows the field to choose it');
    await act(async () => { location.hash = '#/tasks'; window.dispatchEvent(new HashChangeEvent('hashchange')); });
    await until(async () => { await settle(); return document.querySelector('.bt-task-page') === null; }, 'the list again');
    await until(async () => {
      await settle();
      await nextFrame();
      return document.activeElement?.getAttribute('aria-label') === 'Abrir la tarea «Prepara el informe»';
    }, 'the focus goes back to its row');
    assert.equal(document.querySelector('.bt-task-page'), null, 'the page closed');
  } finally {
    await unmount();
  }
});

test('back from a task a filter hides leaves the focus on Tareas, not on nothing', async () => {
  rows = [aTask({ id: 'hidden-task-0000', text: 'La escondida', group: 'today' })];
  const { box, unmount } = await mount();
  try {
    taskList.when.value = 'next';
    await settle();
    await act(async () => {
      location.hash = '#/tasks/hidden-task-0000';
      window.dispatchEvent(new HashChangeEvent('hashchange'));
    });
    await settle();
    await nextFrame();
    assert.ok(document.querySelector('.bt-task-page'), 'the address opens the task, also when a filter hides its row');
    await act(async () => { location.hash = '#/tasks'; window.dispatchEvent(new HashChangeEvent('hashchange')); });
    await settle();
    await until(async () => {
      await settle();
      await nextFrame();
      return document.activeElement?.classList.contains('ds-page-title') === true;
    }, 'the focus goes to the list title');
    assert.equal(text(document.activeElement as Element), 'Tareas');
  } finally {
    await unmount();
  }
});

test('the open task lives in the address: a link reopens it, and «Atrás» keeps it', async () => {
  rows = [aTask({ id: 'task-link-0000', text: 'Con enlace', group: 'today' })];
  const { box, unmount } = await mount();
  try {
    await act(() => { box.querySelector<HTMLButtonElement>('button[aria-label="Abrir la tarea «Con enlace»"]')!.click(); });
    await settle();
    await nextFrame();
    assert.equal(location.hash, '#/tasks/task-link-0000', 'the task, in the address');
    assert.ok(document.querySelector('.bt-task-page'), 'and its panel');

    // A reload: the address alone opens it again.
    await act(() => { render(null, box); });
    routeId.value = null;
    await act(async () => {
      location.hash = '#/tasks/task-link-0000';
      window.dispatchEvent(new HashChangeEvent('hashchange'));
    });
    await act(() => { render(h(TasksScreen, {}), box); });
    await settle();
    await nextFrame();
    assert.ok(document.querySelector('.bt-task-page'), 'the panel, from the address');
    assert.ok(text(document.querySelector('.bt-task-page')!).includes('Con enlace'));

    // «Atrás» from another screen: the address is the same one and the panel comes back.
    await act(async () => {
      location.hash = '#/your-turn';
      window.dispatchEvent(new HashChangeEvent('hashchange'));
    });
    await settle();
    assert.equal(document.querySelector('.bt-task-page'), null, 'the panel follows the address');
    await act(async () => {
      location.hash = '#/tasks/task-link-0000';
      window.dispatchEvent(new HashChangeEvent('hashchange'));
    });
    await settle();
    await nextFrame();
    assert.ok(document.querySelector('.bt-task-page'), '«Atrás» opens it again');
  } finally {
    await unmount();
  }
});

test('a task that is gone leaves the list, with no error', async () => {
  rows = [];
  const { box, unmount } = await mount();
  try {
    await act(async () => {
      location.hash = '#/tasks/gone-task';
      window.dispatchEvent(new HashChangeEvent('hashchange'));
    });
    await settle();
    await nextFrame();
    await settle();
    assert.equal(location.hash, '#/tasks', 'the address goes back to the list');
    assert.equal(document.querySelector('.bt-task-page'), null, 'no panel');
    assert.equal(alertBanner(box), null, 'no error');
  } finally {
    await unmount();
  }
});

test('choosing a project in the panel enables Empezar (the select writes the task)', async () => {
  rows = [aTask({ id: 'task-proj-0000', text: 'Con proyecto', group: 'today' })];
  const { projects } = await import('../web/src/sessions.ts');
  projects.value = [{ id: 'p1', path: '/proyecto', name: 'Proyecto', exists: true, hidden: false, starred: false, worktrees: [], transcripts: 0, lastActivity: 0 }];
  const { box, unmount } = await mount();
  try {
    await act(() => { box.querySelector<HTMLButtonElement>('button[aria-label="Abrir la tarea «Con proyecto»"]')!.click(); });
    await settle();
    await nextFrame();
    const dialog = document.querySelector('.bt-task-page')!;
    await act(() => { button(dialog, 'Editar').click(); });
    await settle();
    const select = dialog.querySelector<HTMLSelectElement>('#tp-project-task-proj-0000')!;
    const start = button(dialog, 'Empezar');
    assert.equal(start.disabled, true);
    await act(() => { select.value = '/proyecto'; select.dispatchEvent(new Event('input', { bubbles: true })); });
    await settle();
    assert.equal(button(dialog, 'Empezar').disabled, false, 'the project chosen enables Empezar');
    assert.ok(!text(dialog).includes('Elige un proyecto para empezar'));
  } finally {
    projects.value = [];
    await unmount();
  }
});

test('a main task card says its progress; its panel adds a subtask and never shows Empezar', async () => {
  rows = [
    aTask({ id: 'feature-1', text: 'Tarea principal: informes', group: 'today', over: { project: '/proyecto', isParent: true, sliceCount: 1, slicesDone: 0 } }),
    aTask({ id: 'slice-1', text: 'Subtarea uno', group: 'today', over: { project: '/proyecto', parentId: 'feature-1' } }),
  ];
  const { projects } = await import('../web/src/sessions.ts');
  projects.value = [{ id: 'p1', path: '/proyecto', name: 'Proyecto', exists: true, hidden: false, starred: false, worktrees: [], transcripts: 0, lastActivity: 0 }];
  const { box, unmount } = await mount();
  try {
    assert.equal(text(row(box, 'Tarea principal: informes').querySelector('.tk-card-subtasks')), '0/1');
    const title = row(box, 'Tarea principal: informes').querySelector<HTMLButtonElement>('.tk-open')!;
    assert.equal(title.querySelector('svg'), null, 'the chevron is not inside the title');
    assert.equal(text(title), 'Tarea principal: informes');
    const toggle = row(box, 'Tarea principal: informes').querySelector<HTMLButtonElement>('.tk-card-subtasks')!;
    assert.equal(toggle.getAttribute('aria-expanded'), 'false');
    assert.equal(toggle.getAttribute('aria-controls'), null, 'a collapsed chevron names no destination');
    assert.equal(toggle.getAttribute('aria-label'), 'Desplegar las subtareas de «Tarea principal: informes»');
    await act(() => { toggle.click(); });
    await settle();
    assert.equal(toggle.getAttribute('aria-expanded'), 'true');
    assert.ok(toggle.getAttribute('aria-controls'), 'the unfolded chevron controls its list');
    assert.ok(document.getElementById(toggle.getAttribute('aria-controls')!), 'the destination exists');
    assert.ok(text(row(box, 'Tarea principal: informes')).includes('Subtarea uno'), 'the subtask unfolds under its main task');
    assert.equal(document.querySelector('.bt-task-page'), null, 'unfolding is not opening the panel');

    assert.ok(row(box, 'Subtarea uno').querySelector('.tk-slice-mark'), 'a subtask says it is one');
    assert.equal(text(row(box, 'Subtarea uno').querySelector('.tk-slice-parent')), 'De «Tarea principal: informes»');
    await act(() => { box.querySelector<HTMLButtonElement>('button[aria-label="Abrir la tarea «Tarea principal: informes»"]')!.click(); });
    await settle();
    await nextFrame();
    const dialog = document.querySelector('.bt-task-page')!;
    assert.ok(text(dialog).includes('Tarea principal: 0/1 subtareas'));
    assert.equal([...dialog.querySelectorAll('button')].some((b) => text(b) === 'Empezar'), false, 'a container does not start');
    const add = button(dialog, 'Añadir subtarea');
    assert.equal(add.disabled, false);
    await act(() => { add.click(); });
    await settle();
    const form = dialog.querySelector<HTMLFormElement>('.bt-task-slice-new')!;
    const input = form.querySelector<HTMLInputElement>('input[type="text"]')!;
    assert.ok(input.labels?.[0] && text(input.labels[0]) === 'La subtarea');
    await act(() => { input.value = 'Subtarea dos'; input.dispatchEvent(new Event('input', { bubbles: true })); });
    await act(() => { form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })); });
    await settle();
    await nextFrame();
    assert.deepEqual(server.to('POST /api/tasks/feature-1/slices').at(-1)!.body, { text: 'Subtarea dos' });
    await act(async () => { location.hash = '#/tasks'; window.dispatchEvent(new HashChangeEvent('hashchange')); });
    await settle();
    await nextFrame();
    assert.ok(row(box, 'Subtarea dos'), `the subtask is on the board: ${text(box)}`);
    assert.equal(text(row(box, 'Tarea principal: informes').querySelector('.tk-card-subtasks')), '0/2');
  } finally {
    projects.value = [];
    await unmount();
  }
});

test('an unfolded main task shows only its live subtasks of the «Cuándo» filter', async () => {
  rows = [
    aTask({ id: 'parent-filter', text: 'Tarea principal filtrada', group: 'today', over: { isParent: true, sliceCount: 2, slicesDone: 0 } }),
    aTask({ id: 'child-today', text: 'Subtarea de hoy', group: 'today', over: { parentId: 'parent-filter' } }),
    aTask({ id: 'child-next', text: 'Subtarea de mañana', group: 'next', over: { parentId: 'parent-filter' } }),
    aTask({ id: 'child-gone', text: 'Subtarea descartada', group: 'today', over: { parentId: 'parent-filter', stage: 'discarded' } }),
  ];
  const { box, unmount } = await mount();
  try {
    await act(() => { filterChip(box, 'Hoy').click(); });
    await settle();
    const parent = row(box, 'Tarea principal filtrada');
    await act(() => { parent.querySelector<HTMLButtonElement>('.tk-card-subtasks')!.click(); });
    await settle();
    const shown = [...parent.querySelectorAll('.tk-card-child .tk-text')].map(text);
    assert.deepEqual(shown, ['Subtarea de hoy'], 'the discarded one and the other When stay out');
  } finally {
    await unmount();
  }
});

test('a subtask panel says its main task, shows the inherited project and opens the main task', async () => {
  rows = [
    aTask({ id: 'feature-2', text: 'Tarea principal: tienda', group: 'today', over: { project: '/proyecto', isParent: true, sliceCount: 1, slicesDone: 0 } }),
    aTask({ id: 'slice-2', text: 'Subtarea: carrito', group: 'today', over: { project: '/proyecto', parentId: 'feature-2' } }),
  ];
  const { projects } = await import('../web/src/sessions.ts');
  projects.value = [{ id: 'p1', path: '/proyecto', name: 'Proyecto', exists: true, hidden: false, starred: false, worktrees: [], transcripts: 0, lastActivity: 0 }];
  const { box, unmount } = await mount();
  try {
    await act(() => { box.querySelector<HTMLButtonElement>('button[aria-label="Abrir la tarea «Subtarea: carrito»"]')!.click(); });
    await settle();
    await nextFrame();
    let dialog = document.querySelector('.bt-task-page')!;
    assert.ok(text(dialog).includes('Subtarea de «Tarea principal: tienda»'));
    assert.ok(text(dialog).includes('El proyecto no se cambia aquí: las subtareas lo heredan.'));
    assert.ok(text(dialog).includes('Proyecto'), 'the inherited project is shown by name');
    const steps = history.length;
    await act(() => { [...dialog.querySelectorAll<HTMLAnchorElement>('a')].find((a) => text(a).includes('Tarea principal: tienda'))!.click(); });
    await settle();
    await nextFrame();
    assert.equal(location.hash, '#/tasks/feature-2', 'the main task, in the address');
    assert.equal(history.length, steps, 'it replaces the step, it does not stack');
    dialog = document.querySelector('.bt-task-page')!;
    assert.ok(text(dialog).includes('Añadir subtarea'), 'the main task panel');
    assert.equal([...dialog.querySelectorAll('button')].some((b) => text(b) === 'Empezar'), false);
  } finally {
    projects.value = [];
    await unmount();
  }
});

test('a running task says «En marcha», not «Sin entregar»; an idle turn without delivery says «Sin entregar»', async () => {
  const session = { id: 's-row', state: 'running' as const, status: 'open' as const, lastTurnOk: null, cwd: '/p', projectPath: '/p', assistant: 'claude-code', asks: 0, startError: null };
  rows = [aTask({ id: 'task-row-0000', text: 'En curso', group: 'today', over: { stage: 'running', sessionId: 's-row', session } })];
  const { box, unmount } = await mount();
  try {
    assert.equal(row(box, 'En curso').querySelector('.tk-stage'), null, 'the column already says En marcha');
    assert.deepEqual(cards(box, 'running'), ['En curso']);
    rows = [aTask({ id: 'task-row-0000', text: 'En curso', group: 'today', over: { stage: 'running', sessionId: 's-row', session: { ...session, state: 'idle', lastTurnOk: true } } })];
    const { tasksLive } = await import('../web/src/tasks.ts');
    await act(() => { tasksLive.value++; });
    await settle();
    assert.equal(text(row(box, 'En curso').querySelector('.tk-stage')), 'Sin entregar');
  } finally { await unmount(); }
});

test('the review card and the panel show the criteria and the delivered files as links', async () => {
  const session = { id: 's-file', state: 'idle' as const, status: 'open' as const, lastTurnOk: true, cwd: '/p', projectPath: '/p', assistant: 'claude-code', asks: 0, startError: null };
  rows = [aTask({ id: 'task-file-0000', text: 'Con entrega', group: 'today', over: {
    stage: 'review', sessionId: 's-file', session, criteria: '- [ ] Con cifras',
    delivery: { summary: 'Listo', at: 1, files: [{ id: 'row-1', sessionId: 's-file', path: '/p/informe.md', name: 'informe.md', caption: 'El informe' }] },
  } })];
  const { box, unmount } = await mount();
  try {
    await act(() => { box.querySelector<HTMLButtonElement>('button[aria-label="Abrir la tarea «Con entrega»"]')!.click(); });
    await settle();
    await new Promise((r) => setTimeout(r, 40));
    const dialog = document.querySelector('.bt-task-page')!;
    assert.ok(text(dialog).includes('Con cifras'), 'the criteria is read');
    const md = dialog.querySelector('.bt-task-md');
    assert.ok(md, 'the criteria is rendered as Markdown');
    assert.ok(!dialog.querySelector<HTMLTextAreaElement>(`#tp-criteria-task-file-0000`), 'not a form on opening');
    const link = dialog.querySelector<HTMLAnchorElement>('a.bt-task-file')!;
    assert.equal(link.getAttribute('href'), '#/session/s-file/document?doc=row-1');
    assert.equal(text(link), 'informe.md');
  } finally { await unmount(); }
});

test('a task with a failed start or a history is not offered Borrar: it is Descartar', async () => {
  rows = [
    aTask({ id: 'task-failed-0000', text: 'Falló', group: 'today', over: { startError: 'assistant-unavailable' } }),
    aTask({ id: 'task-history-0000', text: 'Con historia', group: 'today', over: { hasHistory: true } }),
  ];
  const { box, unmount } = await mount();
  try {
    for (const name of ['Falló', 'Con historia']) {
      const li = row(box, name);
      assert.ok(menuItems(li).includes('Descartar'), `${name}: Descartar`);
      assert.equal(menuItems(li).includes('Borrar'), false, `${name}: no Borrar`);
    }
  } finally { await unmount(); }
});

test('the board keeps discarded tasks out of the columns, behind a fold', async () => {
  rows = [
    aTask({ id: 'task-open-0000', text: 'En la lista' }),
    aTask({ id: 'task-gone-0000', text: 'Apartada', over: { stage: 'discarded', done: false } }),
  ];
  const { box, unmount } = await mount();
  try {
    assert.deepEqual(headings(box), ['Por empezar 1', 'En marcha 0', 'Esperando 0', 'En revisión 0', 'Hecha 0']);
    assert.equal(row(box, 'Apartada'), undefined, 'discarded is not a column');
    const toggle = box.querySelector<HTMLButtonElement>('.tk-discarded-toggle')!;
    assert.equal(toggle.getAttribute('aria-expanded'), 'false');
    await act(() => { toggle.click(); });
    assert.equal(toggle.getAttribute('aria-expanded'), 'true');
    assert.ok(row(box, 'Apartada'), 'the discarded card is behind the fold');
    const items = menuItems(row(box, 'Apartada'));
    assert.ok(items.includes('Reabrir'), items.join(' | '));
    assert.equal(items.includes('Borrar'), false, 'a discarded card is not removed');
    assert.equal(items.some((label) => ['Hoy', 'Próximo', 'Algún día', 'Sin ordenar'].includes(label)), false, 'a discarded card is not scheduled');
  } finally { await unmount(); }
});

test('the failed-turn detail says it and offers Continue, not Send to review', async () => {
  const { TaskReviewDetail } = await import('../web/src/components/TaskReviewDetail.tsx');
  const { appState } = await import('../web/src/store.ts');
  appState.value = stateOf({ lang: 'es' });
  const session = { id: 's-detail', state: 'idle' as const, status: 'open' as const, lastTurnOk: false, cwd: '/p', projectPath: '/p', assistant: 'claude-code', asks: 0, startError: null };
  const task = aTask({ id: 'task-detail-0000', text: 'Falló el turno', group: 'today', over: { stage: 'running', sessionId: 's-detail', session, criteria: '- [ ] Con cifras' } });
  const box = document.createElement('div');
  document.body.append(box);
  await act(() => { render(h(TaskReviewDetail, { task }), box); });
  await settle();
  try {
    assert.ok(text(box).includes('Falló el turno'));
    assert.ok(button(box, 'Continuar'), 'the action to continue');
    assert.ok(button(box, 'Descartar'));
    assert.equal(box.querySelectorAll('button').length > 0 && text(box).includes('Pasar a revisión'), false);
  } finally {
    await act(() => { render(null, box); });
    box.remove();
  }
});

test('the review detail names the project, accepts with its sentence and asks for changes once something is written', async () => {
  const { TaskReviewDetail } = await import('../web/src/components/TaskReviewDetail.tsx');
  const { appState } = await import('../web/src/store.ts');
  const { projects } = await import('../web/src/sessions.ts');
  appState.value = stateOf({ lang: 'es' });
  projects.value = [{ id: 'p-review', path: '/w/la-tienda', name: 'La tienda' } as (typeof projects.value)[number]];
  const session = { id: 's-review-card', state: 'idle' as const, status: 'open' as const, lastTurnOk: true, cwd: '/w/la-tienda', projectPath: '/w/la-tienda', assistant: 'claude-code', asks: 0, startError: null };
  const task = aTask({ id: 'task-review-card', text: 'En revisión', over: { stage: 'review', project: '/w/la-tienda', sessionId: 's-review-card', session, delivery: { summary: 'Listo', files: [], at: 1 } } });
  rows = [task];
  server.calls.length = 0;
  const box = document.createElement('div');
  document.body.append(box);
  await act(() => { render(h(TaskReviewDetail, { task }), box); });
  await settle();
  try {
    assert.match(text(box.querySelector('.ds-meta')), /^La tienda · /, 'the project by its name');
    assert.doesNotMatch(text(box), /\/w\/la-tienda/, 'never its path');
    // Aceptar already closes it and its session: Marcar hecha stays in Tareas, not here.
    assert.ok(button(box, 'Aceptar'));
    assert.match(text(box), /La da por hecha y cierra su sesión/);
    assert.equal([...box.querySelectorAll('button')].some((b) => text(b) === 'Marcar hecha'), false);
    // Pedir cambios waits for the words, and the screen says so.
    const changes = button(box, 'Pedir cambios');
    assert.equal(changes.disabled, true);
    const hint = 'Escribe qué hay que cambiar y se activa «Pedir cambios».';
    assert.ok(text(box).includes(hint), 'the screen says what turns it on');
    const area = box.querySelector<HTMLTextAreaElement>('textarea')!;
    await act(() => { area.value = 'Faltan las cifras'; area.dispatchEvent(new Event('input', { bubbles: true })); });
    assert.equal(button(box, 'Pedir cambios').disabled, false);
    assert.doesNotMatch(text(box), /se activa «Pedir cambios»/, 'written: the hint goes');
    await act(() => { button(box, 'Aceptar').click(); });
    await settle();
    assert.equal(server.to('POST /api/tasks/task-review-card/accept').length, 1, 'accepted');
  } finally {
    await act(() => { render(null, box); });
    box.remove();
    projects.value = [];
  }
});

test('Deshacer says when the task comes back detached', async () => {
  rows = [];
  const { box, unmount } = await mount();
  try {
    await write(box, 'suelta');
    const card = row(box, 'suelta');
    await openMenu(card);
    const remove = [...card.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].find((b) => text(b) === 'Borrar')!;
    await act(() => { remove.click(); });
    await settle();
    detachRestore = true;
    await act(async () => { await toast.value!.undo!(); });
    await settle();
    assert.equal(toast.value?.text, t.value('tasks.restoredDetached', { text: 'suelta' }));
  } finally {
    detachRestore = false;
    await unmount();
  }
});
