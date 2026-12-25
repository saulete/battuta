import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fakeServer, stateOf, settle, nextFrame, text, button, failure, later, summaryOf, EMPTY_STATE_ROUTES, type Call } from './web-dom.ts';
import { until } from './until.ts';
import { confirmState, resetConfirms } from '../web/src/confirm.ts';
import { toast } from '../web/src/toast.ts';
import type { TaskEventView, TaskGroup, TaskView } from '../src/shared/tasks.ts';

/** The server's tasks, kept here: the panel reads and writes them through these fake routes. */
let rows: TaskView[] = [];
let events: TaskEventView[] = [];
let n = 0;
/** A start that waits for the test, to see the ficha while an action is in flight. */
let slowStart: ReturnType<typeof later<void>> | null = null;
/** The worktree the panel reads, and whether the task's merge is refused for want of trust. */
let panelWorktree: unknown = null;
let mergeUntrusted = false;
/** The refusal of the next «Coordinar», when the test asks for one. */
let coordinateFailure: { error: string; detail?: string } | null = null;
/** Whether reading one task fails, to see the panel when it cannot read the task again. */
let taskReadFails = false;
const session = (over: Partial<NonNullable<TaskView['session']>> = {}): NonNullable<TaskView['session']> => ({
  id: 's-panel', state: 'idle', status: 'open', lastTurnOk: true, cwd: '/p', projectPath: '/p', assistant: 'claude-code', asks: 0, startError: null, ...over,
});
const aTask = (b: { text: string; group?: TaskGroup; id?: string; over?: Partial<TaskView> }): TaskView => ({
  id: b.id ?? `task-${++n}-0000`, text: b.text, group: b.group ?? 'unsorted', stage: 'backlog',
  done: false, doneAt: null, placedAt: n, createdAt: n,
  project: null, assistant: null, model: null, brief: null, criteria: null, sessionId: null, originSessionId: null, createdBySession: b.over?.createdBySession ?? false, parentId: null,
  delivery: null, startError: null, session: null, sessionMissing: false, hasHistory: false,
  ...b.over,
});
/** The panel's worktree view: one of Battuta's with something to merge, by default. */
const worktreeView = (over: Record<string, unknown> = {}): unknown => ({
  path: '/proyecto/.battuta-worktrees/rebanada-1234', repo: '/proyecto', branch: 'rebanada',
  locked: false, clean: true, merged: false, parked: false, trashedUntil: null, canMergeHere: true,
  mainProtected: false, changed: 0, ahead: 1, owner: 'ours', stoppedSince: 1, mergeBlock: null,
  session: null, mainDirty: 0, stashes: 0, ...over,
});

const view = () => {
  const open = rows.filter((t) => t.stage !== 'done' && t.stage !== 'discarded').sort((a, b) => b.placedAt - a.placedAt);
  const done = rows.filter((t) => t.stage === 'done').sort((a, b) => (b.doneAt ?? 0) - (a.doneAt ?? 0));
  const discarded = rows.filter((t) => t.stage === 'discarded').sort((a, b) => b.placedAt - a.placedAt);
  return { open, done, doneCount: done.length, discarded };
};
const event = (taskId: string, action: TaskEventView['action'], kind: 'person' | 'session', note: string | null = null): TaskEventView => ({
  id: `e-${++n}`, action, at: Date.now(), note, actor: { kind, id: kind === 'session' ? 's-panel' : 'person' },
});
const server = fakeServer({
  ...EMPTY_STATE_ROUTES,
  'GET /api/projects/p1/worktree': () => panelWorktree,
  'GET /api/projects/p1/worktrees': () => panelWorktree ? [panelWorktree] : [],
  'GET /api/tasks': () => view(),
  'GET /api/tasks/*': (c: Call) => {
    if (taskReadFails) return failure(500, 'down');
    const task = rows.find((x) => x.id === c.path.split('/')[3]);
    if (!task) return failure(404, 'not-found');
    return { task, events: [...events], slices: rows.filter((x) => x.parentId === task.id), parent: null };
  },
  'POST /api/tasks/*': async (c: Call) => {
    const [, , , id, what] = c.path.split('/');
    const task = rows.find((x) => x.id === id);
    if (!task) return failure(404, 'not-found');
    n++;
    if (what === 'remove') { rows = rows.filter((x) => x !== task); return undefined; }
    if (what === 'start') {
      if (slowStart) await slowStart.promise;
      task.stage = 'running'; task.sessionId = 's-panel'; task.session = session({ state: 'running', lastTurnOk: null });
      events.push(event(task.id, 'started', 'person'));
      return task;
    }
    if (what === 'deliver') { task.stage = 'review'; task.delivery = { summary: 'Listo', files: [], at: n }; events.push(event(task.id, 'delivered', 'session')); return task; }
    if (what === 'accept') { task.stage = 'done'; task.done = true; task.doneAt = n; events.push(event(task.id, 'accepted', 'person')); return task; }
    if (what === 'changes') { task.stage = 'running'; task.delivery = null; events.push(event(task.id, 'changes', 'person', (c.body as { note: string }).note)); return task; }
    if (what === 'continue') { task.stage = 'running'; task.delivery = null; return task; }
    if (what === 'discard') { task.stage = 'discarded'; task.done = false; task.doneAt = null; events.push(event(task.id, 'discarded', 'person')); return task; }
    if (what === 'reopen') { task.stage = 'backlog'; task.done = false; task.doneAt = null; task.sessionId = null; task.delivery = null; events.push(event(task.id, 'reopened', 'person')); return task; }
    if (what === 'slices') {
      const body = c.body as { text: string };
      const slice = aTask({ text: body.text.trim(), over: { parentId: task.id, project: task.project } });
      rows.push(slice);
      task.isParent = true;
      task.sliceCount = (task.sliceCount ?? 0) + 1;
      return { parent: task, slice };
    }
    if (what === 'merge') {
      if (mergeUntrusted) return failure(409, 'repo-untrusted');
      events.push(event(task.id, 'merged', 'person'));
      return { ok: true, push: null };
    }
    if (what === 'coordinate') {
      if (coordinateFailure) return failure(409, coordinateFailure.error, coordinateFailure.detail ? { detail: coordinateFailure.detail } : {});
      events.push(event(task.id, 'coordinated', 'person', 'coord-1'));
      return { sessionId: 'coord-1', createdSession: true };
    }
    const b = c.body as { text?: string; group?: TaskGroup; project?: string | null; assistant?: string | null; model?: string | null; brief?: string | null; criteria?: string | null; done?: boolean };
    // As the server: a field the edit changes whose value is no longer the one it read is stale.
    const read = (c.body as { before?: Record<string, string | null> }).before ?? {};
    for (const [field, was] of Object.entries(read)) {
      if ((b as Record<string, unknown>)[field] !== undefined && ((task as unknown as Record<string, unknown>)[field] ?? null) !== was) return failure(409, 'stale', { detail: field });
    }
    if (b.text !== undefined) {
      if (!b.text.trim()) return failure(400, 'empty');
      if (b.text.length > 500) return failure(400, 'too-long');
      task.text = b.text.trim();
    }
    if (b.group) task.group = b.group;
    if (b.project !== undefined) task.project = b.project;
    if (b.assistant !== undefined) task.assistant = b.assistant;
    if (b.model !== undefined) task.model = b.model;
    if (b.brief !== undefined) task.brief = b.brief;
    if (b.criteria !== undefined) task.criteria = b.criteria;
    if (b.done !== undefined) {
      task.done = b.done; task.stage = b.done ? 'done' : 'backlog'; task.doneAt = b.done ? n : null;
      if (!b.done) { task.sessionId = null; task.delivery = null; }
    }
    events.push(event(task.id, 'edited', 'person'));
    return task;
  },
});

const { appState, openFile, routeId } = await import('../web/src/store.ts');
const { render, h } = await import('preact');
const { act } = await import('preact/test-utils');
const { TasksScreen } = await import('../web/src/screens/TasksScreen.tsx');
const { resetTaskList, tasksLive } = await import('../web/src/tasks.ts');

/** What the page's «Copiar enlace» wrote, and whether the clipboard is there. */
const copied: string[] = [];
let clipboardWorks = true;
const clipboard = { writeText: async (s: string) => { if (!clipboardWorks) throw new Error('denied'); copied.push(s); } };
Object.defineProperty(navigator, 'clipboard', { configurable: true, value: clipboard });

async function mount() {
  server.calls.length = 0;
  appState.value = stateOf({ lang: 'es' });
  resetTaskList();
  // Each test starts from its own list: a task left in the address by the one before is not here.
  routeId.value = null;
  history.replaceState(null, '', '#/tasks');
  const box = document.createElement('div');
  document.body.append(box);
  await act(() => { render(h(TasksScreen, {}), box); });
  await settle();
  await nextFrame();
  return { box, unmount: async () => { await act(() => { render(null, box); }); box.remove(); } };
}

const tableRow = (box: Element, label: string): HTMLTableRowElement =>
  [...box.querySelectorAll<HTMLTableRowElement>('.tk-table-row')].find((tr) => text(tr.querySelector('.tk-text')) === label)!;
/** A done task waits in its fold: open it to reach the row, as the person does. */
const openDone = async (box: Element) => {
  const toggle = box.querySelector<HTMLButtonElement>('.tk-done-fold-toggle');
  if (toggle && toggle.getAttribute('aria-expanded') !== 'true') {
    await act(() => { toggle.click(); });
    await settle();
  }
};
const reload = async () => {
  await act(() => { tasksLive.value++; });
  await settle();
  await nextFrame();
};
const openTask = async (box: Element, label: string): Promise<HTMLElement> => {
  await act(() => { tableRow(box, label).querySelector<HTMLButtonElement>('.tk-open')!.click(); });
  await until(async () => { await settle(); await nextFrame(); return !!document.querySelector('.bt-task-page'); }, 'the task page');
  return document.querySelector<HTMLElement>('.bt-task-page')!;
};
/** A secondary action of the task page, behind its «···». */
const more = async (dialog: Element, label: string) => {
  const trigger = dialog.querySelector<HTMLElement>('.bt-task-actions .ds-action-trigger');
  assert.ok(trigger, 'the more actions button');
  await act(() => { trigger.click(); });
  await until(() => [...dialog.querySelectorAll('[role="menuitem"]')].some((b) => text(b) === label), `the «${label}» action`);
  const item = [...dialog.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].find((b) => text(b) === label)!;
  await act(() => { item.click(); });
  await settle();
};
const write = async (field: HTMLInputElement | HTMLTextAreaElement, value: string) => {
  await act(() => { field.value = value; field.dispatchEvent(new Event('input', { bubbles: true })); });
  await settle();
};
const readSection = (dialog: Element, id: string) => dialog.querySelector<HTMLElement>(`[aria-labelledby="${id}"]`)!;
/** One group of the table's «Filtros», opened, read or chosen by clicking its option, and closed again. */
const filtersButton = (box: Element) => box.querySelector<HTMLButtonElement>('.tk-table-tools .ds-filter-trigger')!;
const withFilters = async <T,>(box: Element, fn: () => Promise<T> | T): Promise<T> => {
  await act(() => { filtersButton(box).click(); });
  await settle();
  const out = await fn();
  if (filtersButton(box).getAttribute('aria-expanded') === 'true') {
    await act(() => { filtersButton(box).click(); });
    await settle();
  }
  return out;
};
const filterGroup = (box: Element, legend: string) => [...box.querySelectorAll<HTMLFieldSetElement>('.ds-filter-pop fieldset')].find((f) => text(f.querySelector('legend')) === legend)!;
const tableFilter = (box: Element, legend: string): Promise<string> =>
  withFilters(box, () => filterGroup(box, legend).querySelector<HTMLInputElement>('input:checked')!.value);
const chooseFilter = (box: Element, legend: string, value: string): Promise<void> => withFilters(box, async () => {
  const input = [...filterGroup(box, legend).querySelectorAll<HTMLInputElement>('input')].find((i) => i.value === value)!;
  await act(() => { input.click(); });
  await settle();
});
const close = async () => {
  await act(async () => {
    location.hash = '#/tasks';
    window.dispatchEvent(new HashChangeEvent('hashchange'));
  });
  await until(async () => { await settle(); await nextFrame(); return !document.querySelector('.bt-task-page'); }, 'the list again');
  await settle();
};

test('the panel opens in reading: title, fields, the full brief and criteria as Markdown, delivery and history', async () => {
  const id = 'task-read-0000';
  rows = [aTask({ id, text: 'Prepara el informe', group: 'today', over: {
    stage: 'review', project: '/proyecto', assistant: 'claude-code', model: 'claude/opus', sessionId: 's-panel', session: session(),
    brief: 'El **informe** con [las cifras](https://example.com/cifras) del mes.',
    criteria: '- [ ] Con cifras\n- [ ] Revisado',
    delivery: { summary: 'Listo', at: 1, files: [{ id: 'row-1', sessionId: 's-panel', path: '/p/informe.md', name: 'informe.md', caption: 'El informe' }] },
  } })];
  events = [event(id, 'created', 'person'), event(id, 'accepted', 'person'), event(id, 'delivered', 'session')];
  const { projects } = await import('../web/src/sessions.ts');
  projects.value = [{ id: 'p1', path: '/proyecto', name: 'Proyecto', exists: true, hidden: false, starred: false, worktrees: [], transcripts: 0, lastActivity: 0 }];
  const { box, unmount } = await mount();
  try {
    const dialog = await openTask(box, 'Prepara el informe');
    await new Promise((r) => setTimeout(r, 60));
    assert.ok(text(dialog).includes('En revisión'));
    assert.ok(text(dialog).includes('Proyecto'), 'the project field and its name');
    assert.ok(text(dialog).includes('Claude Code'), 'the agent');
    assert.match(text(advanced(dialog)!.querySelector('.ds-sheet-header, .ds-sheet-head')), /Claude Code · Claude · Opus/, 'folded, «Avanzado» still says what is not the default');
    assert.ok(text(dialog).includes('Hoy'), 'the When');
    assert.equal(dialog.querySelectorAll('textarea').length, 0, 'no field forms on opening');
    const md = [...dialog.querySelectorAll('.bt-task-md')];
    assert.equal(md.length, 2, 'the brief and the criteria as Markdown');
    assert.ok(md[0]!.classList.contains('ds-prose'), 'the brief is the interface prose, not a reading body');
    assert.ok(md[0]!.innerHTML.includes('<strong>informe</strong>'));
    const link = md[0]!.querySelector('a')!;
    assert.equal(link.getAttribute('href'), 'https://example.com/cifras');
    assert.ok(text(md[1]!).includes('Con cifras'));
    assert.equal(dialog.querySelector<HTMLAnchorElement>('a.bt-task-file')!.getAttribute('href'), '#/session/s-panel/document?doc=row-1');
    assert.ok(text(dialog).includes('Aceptada'), 'the history action');
    assert.equal(dialog.querySelectorAll('.bt-task-events').length, 1, 'the history is once in the page, folded');
    assert.equal(dialog.querySelector('#tp-history .ds-sheet-body')!.hasAttribute('hidden'), true);
    assert.match(text(dialog), /Creada\s*·\s*la persona\s*·/, 'the history of the creation says who and when');
    assert.ok(text(dialog).includes('la persona'), 'who did it');
    assert.ok(text(dialog).includes('la sesión'), 'a session is not read as a person');
  } finally {
    projects.value = [];
    await unmount();
  }
});

test('«Sesión de origen» is the one the task came from when it is not the session that works it, whatever wrote the text', async () => {
  rows = [
    aTask({ id: 'task-same-origin', text: 'La misma sesión', over: {
      stage: 'running', sessionId: 's-panel', session: session({ state: 'running', lastTurnOk: null }),
      createdBySession: true, originSessionId: 's-panel',
    } }),
    aTask({ id: 'task-other-origin', text: 'De otra sesión', over: {
      stage: 'running', sessionId: 's-panel', session: session({ state: 'running', lastTurnOk: null }),
      createdBySession: false, originSessionId: 's-origin',
    } }),
  ];
  const sourceRow = (dialog: Element): HTMLElement | undefined =>
    [...dialog.querySelectorAll<HTMLElement>('.bt-task-data-row')].find((r) => text(r.querySelector('dt')!) === 'Sesión de origen');
  const { box, unmount } = await mount();
  try {
    const same = await openTask(box, 'La misma sesión');
    assert.equal(sourceRow(same), undefined, 'the session that works it is no source of its own');
    await close();

    const other = await openTask(box, 'De otra sesión');
    const row = sourceRow(other);
    assert.ok(row, 'another session is named, though the person wrote the task');
    assert.equal(row!.querySelector('a.bt-task-link')!.getAttribute('href'), '#/session/s-origin');
  } finally {
    await unmount();
  }
});

test('a task delivery with Entregables off opens the original in Ficheros', async () => {
  const id = 'task-off-0000';
  rows = [aTask({ id, text: 'Con entrega y módulo apagado', over: {
    stage: 'review', sessionId: 's-panel', session: session(),
    delivery: { summary: 'Listo', at: 1, files: [{ id: 'row-off', sessionId: 's-panel', path: '/p/informe.md', name: 'informe.md', caption: null }] },
  } })];
  events = [event(id, 'created', 'person'), event(id, 'delivered', 'session')];
  const { box, unmount } = await mount();
  try {
    appState.value = stateOf({ lang: 'es', modules: { on: ['tasks'] } as never });
    const dialog = await openTask(box, 'Con entrega y módulo apagado');
    const link = dialog.querySelector<HTMLAnchorElement>('a.bt-task-file')!;
    assert.equal(link.getAttribute('href'), '#/session/s-panel/files', 'the Files page, where the click lands');
    await act(() => { link.click(); });
    await settle();
    assert.deepEqual(openFile.value && { path: openFile.value.path, to: openFile.value.to }, { path: 'informe.md', to: 'session:s-panel' });
  } finally {
    openFile.value = null;
    await unmount();
  }
});

test('the title is edited from the panel, with its label, focus, trim and errors', async () => {
  const id = 'task-title-0000';
  rows = [aTask({ id, text: 'Antes', over: { project: '/proyecto' } })];
  events = [];
  const { projects } = await import('../web/src/sessions.ts');
  projects.value = [{ id: 'p1', path: '/proyecto', name: 'Proyecto', exists: true, hidden: false, starred: false, worktrees: [], transcripts: 0, lastActivity: 0 }];
  const { box, unmount } = await mount();
  try {
    const dialog = await openTask(box, 'Antes');
    await act(() => { button(dialog, 'Editar').click(); });
    await until(() => document.querySelector<HTMLInputElement>(`#tp-title-${id}`) !== null, 'the title field');
    let title = dialog.querySelector<HTMLInputElement>(`#tp-title-${id}`)!;
    assert.equal(title.value, 'Antes');
    assert.ok(title.labels?.[0] && text(title.labels[0]) === 'Título', 'the title has its label');
    await until(() => document.activeElement === title, 'Editar focuses the title first');
    await write(title, '  Nuevo título  ');
    await act(() => { button(dialog, 'Guardar').click(); });
    await until(() => server.to(`POST /api/tasks/${id}`).length > 0, 'the title save');
    assert.equal((server.to(`POST /api/tasks/${id}`).at(-1)!.body as { text: string }).text, 'Nuevo título', 'it is trimmed');
    await until(() => text(dialog).includes('Nuevo título'), 'the panel shows the new title');

    await act(() => { button(dialog, 'Editar').click(); });
    await until(() => dialog.querySelector<HTMLInputElement>(`#tp-title-${id}`) !== null, 'the title field again');
    title = dialog.querySelector<HTMLInputElement>(`#tp-title-${id}`)!;
    await write(title, '   ');
    const saveEmpty = button(dialog, 'Guardar');
    saveEmpty.focus();
    await act(() => { saveEmpty.click(); });
    await until(() => text(dialog.querySelector('[role="alert"]')) === 'El título no puede estar vacío.', 'the empty title notice');
    await until(() => document.activeElement === title, 'the focus stays in the title after the error');
    assert.equal(title.getAttribute('aria-invalid'), 'true', 'the field says it is invalid');
    assert.match(title.getAttribute('aria-describedby') ?? '', /tp-error-/, 'and points at the notice');

    await write(title, 'x'.repeat(501));
    const saveLong = button(dialog, 'Guardar');
    saveLong.focus();
    await act(() => { saveLong.click(); });
    await until(() => /demasiado largo/.test(text(dialog.querySelector('[role="alert"]'))), 'the long title notice');
    await until(() => document.activeElement === title, 'the focus stays in the title after the long title');
  } finally {
    projects.value = [];
    await unmount();
  }
});

test('an old task whose project is not listed edits its brief without sending the project', async () => {
  const id = 'task-old-0000';
  rows = [aTask({ id, text: 'Antigua', over: { project: '/viejo', brief: 'Antes' } })];
  events = [];
  const { projects } = await import('../web/src/sessions.ts');
  projects.value = [];
  const { box, unmount } = await mount();
  try {
    const dialog = await openTask(box, 'Antigua');
    await act(() => { button(dialog, 'Editar').click(); });
    await settle();
    const project = dialog.querySelector<HTMLSelectElement>(`#tp-project-${id}`)!;
    assert.equal(project.options[project.selectedIndex]?.value, '/viejo', 'the old project is still shown');
    const brief = dialog.querySelector<HTMLTextAreaElement>(`#tp-brief-${id}`)!;
    await write(brief, 'Después');
    await act(() => { button(dialog, 'Guardar').click(); });
    await settle();
    const body = server.to(`POST /api/tasks/${id}`).at(-1)!.body as Record<string, unknown>;
    assert.equal(body.brief, 'Después');
    assert.equal('project' in body, false, 'the old project is not sent back');
    assert.equal(dialog.querySelector('[role="alert"]'), null);
    assert.ok(text(dialog).includes('Después'));
  } finally {
    projects.value = [];
    await unmount();
  }
});

test('«Editar» opens the forms; Guardar writes them and returns to reading', async () => {
  const id = 'task-edit-0000';
  rows = [aTask({ id, text: 'Editar la portada', over: { project: '/proyecto', brief: 'Antes', criteria: 'Uno', assistant: 'claude-code', model: 'claude/opus' } })];
  events = [];
  const { projects } = await import('../web/src/sessions.ts');
  projects.value = [{ id: 'p1', path: '/proyecto', name: 'Proyecto', exists: true, hidden: false, starred: false, worktrees: [], transcripts: 0, lastActivity: 0 }];
  const { box, unmount } = await mount();
  try {
    const dialog = await openTask(box, 'Editar la portada');
    await act(() => { button(dialog, 'Editar').click(); });
    await settle();
    const brief = dialog.querySelector<HTMLTextAreaElement>(`#tp-brief-${id}`)!;
    assert.equal(brief.value, 'Antes');
    await write(brief, '**Después**');
    await act(() => { button(dialog, 'Guardar').click(); });
    await settle();
    await nextFrame();
    assert.deepEqual((server.to(`POST /api/tasks/${id}`).at(-1)!.body as { brief: string }).brief, '**Después**');
    assert.equal(dialog.querySelector<HTMLTextAreaElement>(`#tp-brief-${id}`), null, 'back to reading');
    await new Promise((r) => setTimeout(r, 40));
    assert.ok(dialog.querySelector('.bt-task-md')!.innerHTML.includes('<strong>Después</strong>'));
  } finally {
    projects.value = [];
    await unmount();
  }
});

test('two tabs: the second that saves gets the notice, keeps its words and overwrites nothing; a second Guardar applies them', async () => {
  const id = 'task-stale-0000';
  rows = [aTask({ id, text: 'Dos pestañas', over: { project: '/proyecto', brief: 'Antes', criteria: 'Uno' } })];
  events = [];
  const { projects } = await import('../web/src/sessions.ts');
  projects.value = [{ id: 'p1', path: '/proyecto', name: 'Proyecto', exists: true, hidden: false, starred: false, worktrees: [], transcripts: 0, lastActivity: 0 }];
  const { box, unmount } = await mount();
  try {
    const dialog = await openTask(box, 'Dos pestañas');
    await act(() => { button(dialog, 'Editar').click(); });
    await settle();
    await write(dialog.querySelector<HTMLTextAreaElement>(`#tp-brief-${id}`)!, 'Mi versión');
    // The other tab saves the brief and the criteria; this tab hears of it while its form is open.
    rows[0]!.brief = 'De la otra pestaña';
    rows[0]!.criteria = 'Dos';
    await reload();

    await act(() => { button(dialog, 'Guardar').click(); });
    await until(async () => { await settle(); return !!dialog.querySelector('[role="alert"]'); }, 'the stale notice');
    const sent = server.to(`POST /api/tasks/${id}`).at(-1)!.body as Record<string, unknown>;
    assert.deepEqual(sent, { brief: 'Mi versión', before: { brief: 'Antes' } }, 'only what this tab changed, with what it read');
    assert.equal(rows[0]!.brief, 'De la otra pestaña', 'nothing is overwritten');
    assert.ok(text(dialog.querySelector('[role="alert"]')).includes('Otra pestaña o una sesión cambió «Encargo»'));
    assert.equal(dialog.querySelector<HTMLTextAreaElement>(`#tp-brief-${id}`)!.value, 'Mi versión', 'the person\'s words stay in the field');
    assert.equal(dialog.querySelector<HTMLTextAreaElement>(`#tp-criteria-${id}`)!.value, 'Dos', 'a field the person did not touch takes the new value');

    await act(() => { button(dialog, 'Guardar').click(); });
    await until(async () => { await settle(); return !dialog.querySelector(`#tp-brief-${id}`); }, 'back to reading');
    assert.deepEqual(server.to(`POST /api/tasks/${id}`).at(-1)!.body, { brief: 'Mi versión', before: { brief: 'De la otra pestaña' } });
    assert.equal(rows[0]!.brief, 'Mi versión');
    assert.equal(rows[0]!.criteria, 'Dos', 'the other tab\'s criteria stay');
  } finally {
    projects.value = [];
    await unmount();
  }
});

test('the side column sends what it showed; a value another tab changed is reloaded, not overwritten', async () => {
  const id = 'task-stale-meta-0000';
  rows = [aTask({ id, text: 'Cuándo en dos pestañas', over: { group: 'today' } })];
  events = [];
  const { box, unmount } = await mount();
  try {
    const dialog = await openTask(box, 'Cuándo en dos pestañas');
    rows[0]!.group = 'someday';
    const when = dialog.querySelector<HTMLSelectElement>('select[data-field="when"]')!;
    await act(() => { when.value = 'next'; when.dispatchEvent(new Event('change', { bubbles: true })); });
    await until(async () => { await settle(); return !!dialog.querySelector('[role="alert"]'); }, 'the stale notice');
    assert.deepEqual(server.to(`POST /api/tasks/${id}`).at(-1)!.body, { group: 'next', before: { group: 'today' } });
    assert.equal(rows[0]!.group, 'someday');
    assert.ok(text(dialog.querySelector('[role="alert"]')).includes('cambió «Cuándo»'));
    await until(async () => { await settle(); return dialog.querySelector<HTMLSelectElement>('select[data-field="when"]')!.value === 'someday'; }, 'the reloaded Cuándo');
  } finally {
    await unmount();
  }
});

test('with the form open, a change of the side column is saved and what the person is writing stays', async () => {
  const id = 'task-column-form-0000';
  rows = [aTask({ id, text: 'Columna y formulario', over: { project: '/proyecto', brief: 'Antes', group: 'today' } })];
  events = [];
  const { projects } = await import('../web/src/sessions.ts');
  projects.value = [{ id: 'p1', path: '/proyecto', name: 'Proyecto', exists: true, hidden: false, starred: false, worktrees: [], transcripts: 0, lastActivity: 0 }];
  const { box, unmount } = await mount();
  try {
    const dialog = await openTask(box, 'Columna y formulario');
    await act(() => { button(dialog, 'Editar').click(); });
    await settle();
    await write(dialog.querySelector<HTMLTextAreaElement>(`#tp-brief-${id}`)!, 'Mi brief sin guardar');

    const when = dialog.querySelector<HTMLSelectElement>('select[data-field="when"]')!;
    await act(() => { when.value = 'next'; when.dispatchEvent(new Event('change', { bubbles: true })); });
    await until(async () => { await settle(); return rows[0]!.group === 'next'; }, 'the Cuándo saved on the server');
    await settle();
    assert.equal(dialog.querySelector<HTMLTextAreaElement>(`#tp-brief-${id}`)!.value, 'Mi brief sin guardar', 'the brief keeps what the person wrote');
    assert.equal(dialog.querySelector<HTMLSelectElement>(`#tp-when-${id}`)!.value, 'next', 'the form shows the saved Cuándo');
    assert.equal(dialog.querySelector('[role="alert"]'), null);

    await act(() => { button(dialog, 'Guardar').click(); });
    await until(async () => { await settle(); return !dialog.querySelector(`#tp-brief-${id}`); }, 'back to reading');
    assert.deepEqual(server.to(`POST /api/tasks/${id}`).at(-1)!.body, { brief: 'Mi brief sin guardar', before: { brief: 'Antes' } });
    assert.equal(rows[0]!.brief, 'Mi brief sin guardar');
    assert.equal(rows[0]!.group, 'next', 'the column\'s Cuándo stays');
  } finally {
    projects.value = [];
    await unmount();
  }
});

test('with the form open, a stale change of the side column gives the column\'s notice and keeps the form', async () => {
  const id = 'task-column-stale-0000';
  rows = [aTask({ id, text: 'Columna desfasada', over: { project: '/proyecto', brief: 'Antes', group: 'today' } })];
  events = [];
  const { projects } = await import('../web/src/sessions.ts');
  projects.value = [{ id: 'p1', path: '/proyecto', name: 'Proyecto', exists: true, hidden: false, starred: false, worktrees: [], transcripts: 0, lastActivity: 0 }];
  const { box, unmount } = await mount();
  try {
    const dialog = await openTask(box, 'Columna desfasada');
    await act(() => { button(dialog, 'Editar').click(); });
    await settle();
    await write(dialog.querySelector<HTMLTextAreaElement>(`#tp-brief-${id}`)!, 'Mi brief sin guardar');
    rows[0]!.group = 'someday';
    const when = dialog.querySelector<HTMLSelectElement>('select[data-field="when"]')!;
    await act(() => { when.value = 'next'; when.dispatchEvent(new Event('change', { bubbles: true })); });
    await until(async () => { await settle(); return !!dialog.querySelector('[role="alert"]'); }, 'the stale notice');
    const notice = text(dialog.querySelector('[role="alert"]'));
    assert.ok(notice.includes('cambió «Cuándo»; se ha recargado. Si aún quieres cambiarlo, elígelo otra vez'), notice);
    assert.equal(rows[0]!.group, 'someday', 'nothing is overwritten');
    assert.equal(dialog.querySelector<HTMLTextAreaElement>(`#tp-brief-${id}`)!.value, 'Mi brief sin guardar', 'the brief keeps what the person wrote');
  } finally {
    projects.value = [];
    await unmount();
  }
});

/**
 * The form is open with the brief written; another tab changes the brief and «Cuándo» is changed in
 * the side column (saved, or refused as stale when `columnStale`). Guardar must be stale on the
 * brief: the column moves only the field it saved, never what the form read.
 */
const columnThenForm = async (id: string, columnStale: boolean) => {
  rows = [aTask({ id, text: `Columna y brief ${id}`, over: { project: '/proyecto', brief: 'Antes', group: 'today' } })];
  events = [];
  const { projects } = await import('../web/src/sessions.ts');
  projects.value = [{ id: 'p1', path: '/proyecto', name: 'Proyecto', exists: true, hidden: false, starred: false, worktrees: [], transcripts: 0, lastActivity: 0 }];
  const { box, unmount } = await mount();
  try {
    const dialog = await openTask(box, `Columna y brief ${id}`);
    await act(() => { button(dialog, 'Editar').click(); });
    await settle();
    await write(dialog.querySelector<HTMLTextAreaElement>(`#tp-brief-${id}`)!, 'Mi brief');
    rows[0]!.brief = 'Brief de la otra pestaña';
    if (columnStale) rows[0]!.group = 'someday';
    const when = dialog.querySelector<HTMLSelectElement>('select[data-field="when"]')!;
    await act(() => { when.value = 'next'; when.dispatchEvent(new Event('change', { bubbles: true })); });
    await until(async () => { await settle(); return columnStale ? !!dialog.querySelector('[role="alert"]') : rows[0]!.group === 'next'; }, 'the column\'s answer');
    await until(async () => { await settle(); return !button(dialog, 'Guardar').disabled; }, 'the form free again');

    await act(() => { button(dialog, 'Guardar').click(); });
    await until(async () => { await settle(); return server.to(`POST /api/tasks/${id}`).length >= 2; }, 'the form\'s save');
    assert.deepEqual(server.to(`POST /api/tasks/${id}`).at(-1)!.body, { brief: 'Mi brief', before: { brief: 'Antes' } }, 'the brief\'s before is what the form read');
    assert.equal(rows[0]!.brief, 'Brief de la otra pestaña', 'the other tab\'s brief is not overwritten');
    await until(async () => { await settle(); return text(dialog.querySelector('[role="alert"]')).includes('cambió «Encargo»'); }, 'the stale notice on the brief');
  } finally {
    projects.value = [];
    await unmount();
  }
};

test('with the form open, a side-column save leaves the brief\'s before as read: a brief another tab changed is stale on Guardar', async () => {
  await columnThenForm('task-column-brief-0000', false);
});

test('with the form open, a stale side-column save reads again only its field: a brief another tab changed is stale on Guardar', async () => {
  await columnThenForm('task-column-brief-0001', true);
});

/** «Avanzado» in the side column: the assistant, the model and where it works, folded. */
const advanced = (page: Element) => page.querySelector<HTMLElement>('.bt-task-advanced');
const unfold = async (page: Element) => {
  const toggle = advanced(page)!.querySelector<HTMLButtonElement>('.ds-sheet-fold')!;
  if (toggle.getAttribute('aria-expanded') !== 'true') await act(() => { toggle.click(); });
  await settle();
};
const modelButton = (page: Element) => page.querySelector<HTMLButtonElement>('.bt-model-btn')!;
const openModels = async (page: Element) => {
  await act(() => { modelButton(page).click(); });
  await settle();
  return page.querySelector<HTMLElement>('.bt-model-popover')!;
};
const pickModel = async (menu: Element, label: RegExp) => {
  const item = [...menu.querySelectorAll<HTMLButtonElement>('.model-item')].find((x) => label.test(text(x)))!;
  assert.ok(item, `${label} in: ${[...menu.querySelectorAll('.model-item')].map((x) => text(x)).join(' | ')}`);
  await act(() => { item.click(); });
  await settle();
};
const withCatalog = async () => {
  const { catalog } = await import('../web/src/catalog.ts');
  catalog.value = { account: null, models: [
    { value: 'default', displayName: 'Default', description: 'Opus 5.5 · Best', efforts: [] },
    { value: 'opus', displayName: 'Opus 5.5', description: '', efforts: [] }, { value: 'sonnet', displayName: 'Sonnet 5', description: '', efforts: [] },
  ] as never };
};

test('the model is chosen with the same menu as everywhere, folded in Avanzado with the assistant and the place', async () => {
  const id = 'task-engine-0000';
  rows = [aTask({ id, text: 'Con qué trabaja' })];
  events = [];
  await withCatalog();
  const { box, unmount } = await mount();
  try {
    const page = await openTask(box, 'Con qué trabaja');
    assert.equal(advanced(page)!.querySelector('.ds-sheet-fold')!.getAttribute('aria-expanded'), 'false', 'folded');
    assert.equal(text(advanced(page)!.querySelector('.ds-sheet-fold')), 'Avanzado', 'the defaults are not said');
    await unfold(page);
    assert.equal(modelButton(page).getAttribute('aria-label'), 'Modelo: El de por defecto');
    const menu = await openModels(page);
    await pickModel(menu, /Sonnet 5/);
    const sent = server.to(`POST /api/tasks/${id}`).at(-1)!.body as { model: string; before: unknown };
    assert.match(sent.model, /^claude\/sonnet/);
    assert.deepEqual(sent.before, { model: null });
    assert.equal(page.querySelector('.bt-model-popover'), null, 'the menu closes');
    assert.match(modelButton(page).getAttribute('aria-label')!, /Sonnet 5/);
    await pickModel(await openModels(page), /^El de por defecto/);
    assert.equal((server.to(`POST /api/tasks/${id}`).at(-1)!.body as { model: null }).model, null, 'and back to the default');
  } finally {
    await unmount();
  }
});

test('another assistant drops a model it does not serve, and keeps one it might', async () => {
  const id = 'task-engine-swap-0000';
  rows = [aTask({ id, text: 'Cambia de asistente', over: { assistant: 'claude-code', model: 'claude/opus-5.5' } })];
  events = [];
  await withCatalog();
  const { box, unmount } = await mount();
  try {
    const page = await openTask(box, 'Cambia de asistente');
    await unfold(page);
    const agent = () => page.querySelector<HTMLSelectElement>('select[data-field="assistant"]')!;
    await act(() => { agent().value = 'opencode'; agent().dispatchEvent(new Event('change', { bubbles: true })); });
    await settle();
    assert.deepEqual(server.to(`POST /api/tasks/${id}`).at(-1)!.body, { assistant: 'opencode', model: null, before: { assistant: 'claude-code', model: 'claude/opus-5.5' } });
    // A model of a provider this page does not know (written by hand before, or removed): still shown, never dropped by itself.
    rows[0]!.model = 'otro/modelo';
    await reload();
    assert.match(modelButton(page).getAttribute('aria-label')!, /modelo/i);
    await act(() => { agent().value = ''; agent().dispatchEvent(new Event('change', { bubbles: true })); });
    await settle();
    assert.deepEqual(server.to(`POST /api/tasks/${id}`).at(-1)!.body, { assistant: null, before: { assistant: 'opencode' } });
  } finally {
    await unmount();
  }
});

test('two tabs: the model menu keeps what it read when it opened; a change from the other tab meanwhile is stale, never overwritten', async () => {
  const id = 'task-stale-model-0000';
  rows = [aTask({ id, text: 'Modelo en dos pestañas', over: { model: 'claude/opus-5.5' } })];
  events = [];
  await withCatalog();
  const { box, unmount } = await mount();
  try {
    const page = await openTask(box, 'Modelo en dos pestañas');
    await unfold(page);
    const menu = await openModels(page);
    // The other tab saves its model, and this tab hears of it with the menu open.
    rows[0]!.model = 'otro/de-la-otra';
    await reload();
    await pickModel(menu, /Sonnet 5/);
    await until(async () => { await settle(); return !!page.querySelector('[role="alert"]'); }, 'the stale notice');
    const sent = server.to(`POST /api/tasks/${id}`).at(-1)!.body as { model: string; before: { model: string } };
    assert.equal(sent.before.model, 'claude/opus-5.5', 'the before is the model the menu opened with');
    assert.equal(rows[0]!.model, 'otro/de-la-otra', 'nothing is overwritten');
    assert.ok(text(page.querySelector('[role="alert"]')).includes('cambió «Modelo»'));
    // Chosen again, on top of the one now shown.
    await pickModel(await openModels(page), /Sonnet 5/);
    await until(async () => { await settle(); return rows[0]!.model === sent.model; }, 'the model saved on top');
    assert.deepEqual(server.to(`POST /api/tasks/${id}`).at(-1)!.body, { model: sent.model, before: { model: 'otro/de-la-otra' } });
  } finally {
    await unmount();
  }
});

test('«Editar» has the same selector in its own Avanzado, and Guardar sends it', async () => {
  const id = 'task-form-model-0000';
  rows = [aTask({ id, text: 'El modelo en el formulario' })];
  events = [];
  await withCatalog();
  const { box, unmount } = await mount();
  try {
    const page = await openTask(box, 'El modelo en el formulario');
    await act(() => { button(page, 'Editar').click(); });
    await settle();
    const form = page.querySelector<HTMLElement>('.bt-task-fields')!;
    await unfold(form);
    await pickModel(await openModels(form), /Sonnet 5/);
    assert.equal(server.to(`POST /api/tasks/${id}`).length, 0, 'nothing until Guardar');
    await act(() => { button(form, 'Guardar').click(); });
    await settle();
    const sent = server.to(`POST /api/tasks/${id}`).at(-1)!.body as { model: string; before: unknown };
    assert.match(sent.model, /^claude\/sonnet/);
    assert.deepEqual(sent.before, { model: null });
  } finally {
    await unmount();
  }
});

/** «Otro modelo», under the selector: an identifier the menu does not offer. */
const otherModel = (page: Element) => page.querySelector<HTMLInputElement>('.bt-task-advanced input[data-field="model"]')!;
const writeModel = async (page: Element, value: string) => {
  await write(otherModel(page), value);
  await act(() => { otherModel(page).dispatchEvent(new Event('blur')); });
  await settle();
};

test('«Otro modelo» saves an identifier the selector does not offer, and the selector shows it', async () => {
  const id = 'task-other-model-0000';
  rows = [aTask({ id, text: 'Un modelo a mano' })];
  events = [];
  await withCatalog();
  const { box, unmount } = await mount();
  try {
    const page = await openTask(box, 'Un modelo a mano');
    await unfold(page);
    const label = page.querySelector(`label[for="${otherModel(page).id}"]`);
    assert.match(text(label), /^Otro modelo/);
    await writeModel(page, '   ');
    assert.equal(server.to(`POST /api/tasks/${id}`).length, 0, 'nothing written, nothing saved');
    await writeModel(page, '  acme/modelo-7  ');
    assert.deepEqual(server.to(`POST /api/tasks/${id}`).at(-1)!.body, { model: 'acme/modelo-7', before: { model: null } });
    assert.match(modelButton(page).getAttribute('aria-label')!, /modelo-7/, 'the selector says it');
    assert.equal(otherModel(page).value, '', 'ready for another one');
    await writeModel(page, 'acme/modelo-7');
    assert.equal(server.to(`POST /api/tasks/${id}`).length, 1, 'the same one is not saved again');
    await pickModel(await openModels(page), /^El de por defecto/);
    assert.equal(rows[0]!.model, null, 'the selector still takes it back');
  } finally {
    await unmount();
  }
});

test('two tabs: «Otro modelo» does not overwrite a model changed while writing, and keeps what was written', async () => {
  const id = 'task-other-stale-0000';
  rows = [aTask({ id, text: 'A mano en dos pestañas', over: { model: 'claude/opus-5.5' } })];
  events = [];
  await withCatalog();
  const { box, unmount } = await mount();
  try {
    const page = await openTask(box, 'A mano en dos pestañas');
    await unfold(page);
    await write(otherModel(page), 'acme/modelo-7');
    rows[0]!.model = 'otro/de-la-otra';
    await reload();
    await act(() => { otherModel(page).dispatchEvent(new Event('blur')); });
    await until(async () => { await settle(); return !!page.querySelector('[role="alert"]'); }, 'the stale notice');
    assert.equal(rows[0]!.model, 'otro/de-la-otra', 'nothing is overwritten');
    assert.equal(otherModel(page).value, 'acme/modelo-7', 'what was written stays');
    await act(() => { otherModel(page).dispatchEvent(new Event('blur')); });
    await until(async () => { await settle(); return rows[0]!.model === 'acme/modelo-7'; }, 'saved on top');
    assert.deepEqual(server.to(`POST /api/tasks/${id}`).at(-1)!.body, { model: 'acme/modelo-7', before: { model: 'otro/de-la-otra' } });
  } finally {
    await unmount();
  }
});

test('«Editar» has «Otro modelo» too, and Guardar sends it', async () => {
  const id = 'task-other-form-0000';
  rows = [aTask({ id, text: 'A mano en el formulario' })];
  events = [];
  await withCatalog();
  const { box, unmount } = await mount();
  try {
    const page = await openTask(box, 'A mano en el formulario');
    await act(() => { button(page, 'Editar').click(); });
    await settle();
    const form = page.querySelector<HTMLElement>('.bt-task-fields')!;
    await unfold(form);
    await writeModel(form, 'acme/modelo-7');
    assert.equal(server.to(`POST /api/tasks/${id}`).length, 0, 'nothing until Guardar');
    await act(() => { button(form, 'Guardar').click(); });
    await settle();
    assert.deepEqual(server.to(`POST /api/tasks/${id}`).at(-1)!.body, { model: 'acme/modelo-7', before: { model: null } });
  } finally {
    await unmount();
  }
});

test('when the task cannot be read again after a stale, the notice says so and the next Guardar reads it and saves', async () => {
  const id = 'task-stale-unread-0000';
  rows = [aTask({ id, text: 'Sin poder releer', over: { project: '/proyecto', brief: 'Antes' } })];
  events = [];
  const { projects } = await import('../web/src/sessions.ts');
  projects.value = [{ id: 'p1', path: '/proyecto', name: 'Proyecto', exists: true, hidden: false, starred: false, worktrees: [], transcripts: 0, lastActivity: 0 }];
  const { box, unmount } = await mount();
  try {
    const dialog = await openTask(box, 'Sin poder releer');
    await act(() => { button(dialog, 'Editar').click(); });
    await settle();
    await write(dialog.querySelector<HTMLTextAreaElement>(`#tp-brief-${id}`)!, 'Mi versión');
    rows[0]!.brief = 'De la otra pestaña';
    taskReadFails = true;
    await act(() => { button(dialog, 'Guardar').click(); });
    await until(async () => { await settle(); return !!dialog.querySelector('[role="alert"]'); }, 'the notice');
    const notice = text(dialog.querySelector('[role="alert"]'));
    assert.ok(notice.includes('no se ha podido volver a leer la tarea'), notice);
    assert.ok(!notice.includes('se ha recargado'), 'it does not say the task was reloaded');
    assert.equal(rows[0]!.brief, 'De la otra pestaña', 'nothing is overwritten');
    assert.equal(dialog.querySelector<HTMLTextAreaElement>(`#tp-brief-${id}`)!.value, 'Mi versión');

    taskReadFails = false;
    const reads = server.to(`GET /api/tasks/${id}`).length;
    await act(() => { button(dialog, 'Guardar').click(); });
    await until(async () => { await settle(); return rows[0]!.brief === 'Mi versión'; }, 'the brief saved on the server');
    assert.ok(server.to(`GET /api/tasks/${id}`).length > reads, 'Guardar read the task again');
    assert.deepEqual(server.to(`POST /api/tasks/${id}`).at(-1)!.body, { brief: 'Mi versión', before: { brief: 'De la otra pestaña' } });
    await until(async () => { await settle(); return !dialog.querySelector(`#tp-brief-${id}`); }, 'back to reading');
  } finally {
    taskReadFails = false;
    projects.value = [];
    await unmount();
  }
});

test('Guardar after a failed reload reads the task again, and only the stale field becomes read: a brief changed meanwhile is stale, not overwritten', async () => {
  const id = 'task-unread-only-0000';
  rows = [aTask({ id, text: 'Releer solo un campo', over: { project: '/proyecto', brief: 'Antes', criteria: 'Uno' } })];
  events = [];
  const { projects } = await import('../web/src/sessions.ts');
  projects.value = [{ id: 'p1', path: '/proyecto', name: 'Proyecto', exists: true, hidden: false, starred: false, worktrees: [], transcripts: 0, lastActivity: 0 }];
  const { box, unmount } = await mount();
  try {
    const dialog = await openTask(box, 'Releer solo un campo');
    await act(() => { button(dialog, 'Editar').click(); });
    await settle();
    await write(dialog.querySelector<HTMLTextAreaElement>(`#tp-brief-${id}`)!, 'Mi brief');
    await write(dialog.querySelector<HTMLTextAreaElement>(`#tp-criteria-${id}`)!, 'Mi criterio');
    // The other tab changes the criteria; the save is stale on it and the task cannot be read again.
    rows[0]!.criteria = 'De la otra pestaña';
    taskReadFails = true;
    await act(() => { button(dialog, 'Guardar').click(); });
    await until(async () => { await settle(); return text(dialog.querySelector('[role="alert"]')).includes('no se ha podido volver a leer'); }, 'the failed reload notice');

    // Meanwhile the other tab also changes the brief, which this tab never read.
    rows[0]!.brief = 'Brief de la otra pestaña';
    taskReadFails = false;
    await act(() => { button(dialog, 'Guardar').click(); });
    await until(async () => { await settle(); return server.to(`POST /api/tasks/${id}`).length >= 2; }, 'the second save');
    assert.deepEqual(server.to(`POST /api/tasks/${id}`).at(-1)!.body,
      { brief: 'Mi brief', criteria: 'Mi criterio', before: { brief: 'Antes', criteria: 'De la otra pestaña' } },
      'only the stale field takes the value read again');
    assert.equal(rows[0]!.brief, 'Brief de la otra pestaña', 'the brief this tab did not see is not overwritten');
    await until(async () => { await settle(); return text(dialog.querySelector('[role="alert"]')).includes('cambió «Encargo»'); }, 'the stale notice on the brief');
  } finally {
    taskReadFails = false;
    projects.value = [];
    await unmount();
  }
});

test('pressing a field opens its form; Cancelar leaves it as it was; the Cuándo is edited in the side column', async () => {
  const id = 'task-field-0000';
  rows = [aTask({ id, text: 'Cambiar el Cuándo', over: { project: '/proyecto', brief: 'El brief', criteria: 'El criterio' } })];
  events = [];
  const { projects } = await import('../web/src/sessions.ts');
  projects.value = [{ id: 'p1', path: '/proyecto', name: 'Proyecto', exists: true, hidden: false, starred: false, worktrees: [], transcripts: 0, lastActivity: 0 }];
  const { box, unmount } = await mount();
  try {
    const dialog = await openTask(box, 'Cambiar el Cuándo');
    await act(() => { readSection(dialog, `tp-brief-head-${id}`).click(); });
    await settle();
    assert.ok(dialog.querySelector(`#tp-brief-${id}`), 'pressing the brief opens the forms');
    await act(() => { button(dialog, 'Cancelar').click(); });
    await settle();
    assert.equal(dialog.querySelector(`#tp-brief-${id}`), null);

    const when = dialog.querySelector<HTMLSelectElement>('select[data-field="when"]')!;
    await act(() => { when.value = 'next'; when.dispatchEvent(new Event('change', { bubbles: true })); });
    await settle();
    assert.deepEqual((server.to(`POST /api/tasks/${id}`).at(-1)!.body as { group: string }).group, 'next');
    assert.ok(text(dialog).includes('Próximo'));
  } finally {
    projects.value = [];
    await unmount();
  }
});

test('the side column edits project, agent and Cuándo, and each change is saved', async () => {
  const id = 'task-meta-0000';
  rows = [aTask({ id, text: 'Datos en la lateral', over: { project: '/proyecto', assistant: 'claude-code' } })];
  events = [];
  const { projects } = await import('../web/src/sessions.ts');
  projects.value = [
    { id: 'p1', path: '/proyecto', name: 'Proyecto', exists: true, hidden: false, starred: false, worktrees: [], transcripts: 0, lastActivity: 0 },
    { id: 'p2', path: '/otro', name: 'Otro', exists: true, hidden: false, starred: false, worktrees: [], transcripts: 0, lastActivity: 0 },
  ];
  const { box, unmount } = await mount();
  try {
    const dialog = await openTask(box, 'Datos en la lateral');
    const project = dialog.querySelector<HTMLSelectElement>('select[data-field="project"]')!;
    await act(() => { project.value = '/otro'; project.dispatchEvent(new Event('change', { bubbles: true })); });
    await settle();
    assert.equal((server.to(`POST /api/tasks/${id}`).at(-1)!.body as { project: string }).project, '/otro');

    const agent = dialog.querySelector<HTMLSelectElement>('select[data-field="assistant"]')!;
    await act(() => { agent.value = 'opencode'; agent.dispatchEvent(new Event('change', { bubbles: true })); });
    await settle();
    assert.equal((server.to(`POST /api/tasks/${id}`).at(-1)!.body as { assistant: string }).assistant, 'opencode');

    const when = dialog.querySelector<HTMLSelectElement>('select[data-field="when"]')!;
    await act(() => { when.value = 'next'; when.dispatchEvent(new Event('change', { bubbles: true })); });
    await settle();
    assert.equal((server.to(`POST /api/tasks/${id}`).at(-1)!.body as { group: string }).group, 'next');
    assert.equal(when.value, 'next');
    assert.ok(text(dialog).includes('Próximo'));
  } finally {
    projects.value = [];
    await unmount();
  }
});

test('the stage is a select that moves with the loop action and saves at once', async () => {
  const id = 'task-stage-0000';
  rows = [aTask({ id, text: 'Mover la etapa', over: { project: '/proyecto' } })];
  events = [];
  const { box, unmount } = await mount();
  try {
    const dialog = await openTask(box, 'Mover la etapa');
    const stage = dialog.querySelector<HTMLSelectElement>('select[data-field="stage"]')!;
    assert.equal(stage.value, 'backlog');
    assert.equal(stage.querySelector<HTMLOptionElement>('option[value="waiting"]')!.disabled, true, 'an impossible move is not offered');
    await act(() => { stage.value = 'done'; stage.dispatchEvent(new Event('change', { bubbles: true })); });
    await settle();
    assert.deepEqual((server.to(`POST /api/tasks/${id}`).at(-1)!.body as { done: boolean }).done, true);
    assert.equal((dialog.querySelector('select[data-field="stage"]') as HTMLSelectElement).value, 'done');
    assert.ok(text(dialog).includes('Hecha'));

    const back = dialog.querySelector<HTMLSelectElement>('select[data-field="stage"]')!;
    await act(() => { back.value = 'backlog'; back.dispatchEvent(new Event('change', { bubbles: true })); });
    await settle();
    assert.deepEqual((server.to(`POST /api/tasks/${id}`).at(-1)!.body as { done: boolean }).done, false);
    assert.equal((dialog.querySelector('select[data-field="stage"]') as HTMLSelectElement).value, 'backlog');
  } finally {
    await unmount();
  }
});

test('the focus of the ficha: the first field, the field or Editar, and the stage after an action', async () => {
  const id = 'task-focus-0000';
  rows = [aTask({ id, text: 'El foco', over: { project: '/proyecto', brief: 'El brief', criteria: 'El criterio' } })];
  events = [];
  const { projects } = await import('../web/src/sessions.ts');
  projects.value = [{ id: 'p1', path: '/proyecto', name: 'Proyecto', exists: true, hidden: false, starred: false, worktrees: [], transcripts: 0, lastActivity: 0 }];
  const { box, unmount } = await mount();
  try {
    const dialog = await openTask(box, 'El foco');
    await act(() => { button(dialog, 'Editar').click(); });
    await settle();
    await nextFrame();
    assert.equal(document.activeElement?.id, `tp-title-${id}`, 'Editar focuses the first field, the title');

    await act(() => { button(dialog, 'Cancelar').click(); });
    await settle();
    await nextFrame();
    assert.equal(document.activeElement?.id, `tp-edit-${id}`, 'Cancelar goes back to Editar');

    await act(() => { readSection(dialog, `tp-brief-head-${id}`).click(); });
    await settle();
    await nextFrame();
    assert.equal(document.activeElement?.id, `tp-brief-${id}`, 'a field opens its own form and takes the focus');

    await write(dialog.querySelector<HTMLTextAreaElement>(`#tp-brief-${id}`)!, 'Otro brief');
    await act(() => { button(dialog, 'Guardar').click(); });
    await settle();
    await nextFrame();
    assert.equal((document.activeElement as HTMLElement)?.getAttribute('data-field'), 'brief', 'Guardar goes back to the field edited');

    await more(dialog, 'Marcar hecha');
    await nextFrame();
    assert.deepEqual((server.to(`POST /api/tasks/${id}`).at(-1)!.body as { done: boolean }).done, true, 'Marcar hecha closes a task of its own');
    assert.equal((document.activeElement as HTMLElement)?.getAttribute('data-focus'), 'stage', 'an action leaves the focus on the stage');
    assert.ok(text(document.activeElement as Element).includes('Hecha'));
  } finally {
    projects.value = [];
    await unmount();
  }
});

test('editing Cuándo in the ficha moves the table filter with the task', async () => {
  const id = 'task-when-filter-0000';
  rows = [aTask({ id, text: 'Cambiar el Cuándo', group: 'today' })];
  events = [];
  const { box, unmount } = await mount();
  try {
    await chooseFilter(box, 'Cuándo', 'today');
    const dialog = await openTask(box, 'Cambiar el Cuándo');
    const when = dialog.querySelector<HTMLSelectElement>('select[data-field="when"]')!;
    await act(() => { when.value = 'next'; when.dispatchEvent(new Event('change', { bubbles: true })); });
    await settle();
    await close();
    await until(async () => { await settle(); await nextFrame(); return (await tableFilter(box, 'Cuándo')) === 'next' && !!tableRow(box, 'Cambiar el Cuándo'); }, 'the filter follows the new group');
    assert.equal(await tableFilter(box, 'Cuándo'), 'next', 'the filter follows the new group');
    assert.ok(tableRow(box, 'Cambiar el Cuándo'), 'the row is still visible');
  } finally {
    await unmount();
  }
});

test('while an action is in flight the ficha does not open its forms or its subtask form', async () => {
  const id = 'task-busy-0000';
  rows = [aTask({ id, text: 'Mientras', over: { project: '/proyecto', brief: 'El brief' } })];
  events = [];
  slowStart = later<void>();
  const { projects } = await import('../web/src/sessions.ts');
  projects.value = [{ id: 'p1', path: '/proyecto', name: 'Proyecto', exists: true, hidden: false, starred: false, worktrees: [], transcripts: 0, lastActivity: 0 }];
  const { box, unmount } = await mount();
  try {
    const dialog = await openTask(box, 'Mientras');
    await act(() => { button(dialog, 'Lanzar sesión').click(); });
    await settle();
    assert.equal(button(dialog, 'Editar').disabled, true, 'Editar waits for the action');
    assert.equal(dialog.querySelector<HTMLButtonElement>('button[aria-label="Editar el encargo de «Mientras»"]')!.disabled, true, 'the pencils wait');
    assert.equal(button(dialog, 'Añadir subtarea').disabled, true, 'the subtask form waits');
    await act(() => { readSection(dialog, `tp-brief-head-${id}`).click(); });
    await settle();
    assert.equal(dialog.querySelector(`#tp-brief-${id}`), null, 'pressing a field does not open the forms');
    slowStart!.resolve();
    await settle();
    await nextFrame();
    assert.ok(text(dialog).includes('En marcha'));
  } finally {
    slowStart = null;
    projects.value = [];
    await unmount();
  }
});

/** The names «Lanzar» offers for a task without a project, once its menu is open. */
const placeMenu = (page: Element) => page.querySelector<HTMLElement>('[role="menu"][aria-label="¿En qué proyecto?"]');
const placeNames = (page: Element) => [...(placeMenu(page)?.querySelectorAll('[role="menuitem"]') ?? [])].map((x) => text(x));

test('Empezar starts with the project and agent of the panel; without a project it opens the menu to choose it', async () => {
  const id = 'task-start-0000';
  rows = [aTask({ id, text: 'Empezar la tarea', over: { project: '/proyecto', assistant: 'opencode', model: 'openai/gpt' } })];
  events = [];
  const { projects } = await import('../web/src/sessions.ts');
  projects.value = [{ id: 'p1', path: '/proyecto', name: 'Proyecto', exists: true, hidden: false, starred: false, worktrees: [], transcripts: 0, lastActivity: 0 }];
  const { box, unmount } = await mount();
  try {
    let dialog = await openTask(box, 'Empezar la tarea');
    await act(() => { button(dialog, 'Lanzar sesión').click(); });
    await settle();
    const body = server.to(`POST /api/tasks/${id}/start`).at(-1)!.body as { project: string; assistant: string; model: string; key: string };
    assert.equal(body.project, '/proyecto');
    assert.equal(body.assistant, 'opencode');
    assert.equal(body.model, 'openai/gpt');
    assert.ok(body.key, 'the start has its idempotency key');
    assert.ok(text(dialog).includes('En marcha'));
    assert.equal([...dialog.querySelectorAll('button')].some((b) => text(b) === 'Añadir subtarea'), false, 'a task in marcha does not add subtasks');
    await nextFrame();
    assert.equal((document.activeElement as HTMLElement)?.getAttribute('data-focus'), 'stage', 'Empezar leaves the focus on the stage');
    await close();

    const bare = 'task-bare-0000';
    rows = [aTask({ id: bare, text: 'Sin proyecto' })];
    await reload();
    await act(() => { box.querySelector<HTMLButtonElement>(`button[aria-label="Abrir la tarea «Sin proyecto»"]`)!.click(); });
    await settle();
    await nextFrame();
    dialog = document.querySelector<HTMLElement>('.bt-task-page')!;
    projects.value = [
      ...projects.value,
      { id: 'p2', path: '/reciente', name: 'Reciente', exists: true, hidden: false, starred: false, worktrees: [], transcripts: 0, lastActivity: 9 },
      { id: 'p3', path: '/espacio', name: 'Mi Espacio', exists: true, hidden: false, starred: false, worktrees: [], transcripts: 0, lastActivity: 1, space: true },
      { id: 'p4', path: '/app', name: 'De una app', exists: true, hidden: false, starred: false, worktrees: [], transcripts: 0, lastActivity: 9, app: 'x' as never },
      { id: 'p5', path: '/oculto', name: 'Oculto', exists: true, hidden: true, starred: false, worktrees: [], transcripts: 0, lastActivity: 9 },
      { id: 'p6', path: '/ido', name: 'Ya no está', exists: false, hidden: false, starred: false, worktrees: [], transcripts: 0, lastActivity: 9 },
    ];
    await settle();
    await act(() => { button(dialog, 'Lanzar sesión').click(); });
    await settle();
    assert.deepEqual(placeNames(dialog), ['Mi Espacio', 'Reciente', 'Proyecto'], 'Mi Espacio first, then the last one used; none that cannot be worked in');
    assert.equal(button(dialog, 'Lanzar sesión').getAttribute('aria-expanded'), 'true');
    assert.equal(dialog.querySelector('[role="alert"]'), null, 'no red notice');
    assert.equal(dialog.querySelector('.bt-task-fields'), null, 'no form');
    assert.equal(server.to(`POST /api/tasks/${bare}/start`).length, 0, 'nothing starts until one is chosen');
    await act(() => { [...placeMenu(dialog)!.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')][0]!.click(); });
    await settle();
    assert.equal((server.to(`POST /api/tasks/${bare}/start`).at(-1)!.body as { project: string }).project, '/espacio');
    assert.equal(placeMenu(dialog), null);
    assert.ok(text(dialog).includes('En marcha'));
  } finally {
    projects.value = [];
    await unmount();
  }
});

test('the actions of each stage: review accepts or asks for changes with a reason, done undoes, a failed turn continues', async () => {
  const review = 'task-review-0000';
  rows = [aTask({ id: review, text: 'En revisión', over: { stage: 'review', delivery: { summary: 'Listo', files: [], at: 1 }, sessionId: 's-panel', session: session() } })];
  events = [];
  const { box, unmount } = await mount();
  try {
    let dialog = await openTask(box, 'En revisión');
    // The delivery goes first, with its two answers together; the side column does not repeat them.
    const sheets = [...dialog.querySelectorAll('.ds-sheet')].filter((x) => !x.closest('.ds-page-aside, aside'));
    assert.match(text(sheets[0]!), /^Entrega/);
    assert.deepEqual([...sheets[0]!.querySelectorAll('button')].map((b) => text(b)), ['Aceptar', 'Pedir cambios']);
    assert.equal([...dialog.querySelectorAll('button')].filter((b) => text(b) === 'Aceptar').length, 1);
    await act(() => { button(sheets[0]!, 'Pedir cambios').click(); });
    await settle();
    const reason = dialog.querySelector<HTMLTextAreaElement>(`#tp-changes-${review}`)!;
    await write(reason, 'Faltan las cifras');
    const submit = [...dialog.querySelectorAll<HTMLButtonElement>('.bt-task-review-panel button')].find((b) => text(b) === 'Pedir cambios')!;
    await act(() => { submit.click(); });
    await settle();
    assert.deepEqual(server.to(`POST /api/tasks/${review}/changes`).at(-1)!.body, { note: 'Faltan las cifras' });
    await close();

    const done = 'task-done-0000';
    rows = [aTask({ id: done, text: 'Hecha', over: { stage: 'done', done: true } })];
    await reload();
    await openDone(box);
    await act(() => { box.querySelector<HTMLButtonElement>('button[aria-label="Abrir la tarea «Hecha»"]')!.click(); });
    await settle();
    await nextFrame();
    dialog = document.querySelector<HTMLElement>('.bt-task-page')!;
    await act(() => { button(dialog, 'Deshacer').click(); });
    await settle();
    assert.deepEqual((server.to(`POST /api/tasks/${done}`).at(-1)!.body as { done: boolean }).done, false, 'Deshacer clears the delivery');
    await close();

    const failed = 'task-failed-0000';
    rows = [aTask({ id: failed, text: 'Falló', over: { stage: 'running', sessionId: 's-panel', session: session({ lastTurnOk: false, state: 'idle' }) } })];
    await reload();
    await act(() => { box.querySelector<HTMLButtonElement>('button[aria-label="Abrir la tarea «Falló»"]')!.click(); });
    await settle();
    await nextFrame();
    dialog = document.querySelector<HTMLElement>('.bt-task-page')!;
    assert.ok(button(dialog, 'Continuar'));
    assert.equal([...dialog.querySelectorAll('button')].some((b) => text(b) === 'Pasar a revisión'), false);
    await act(() => { button(dialog, 'Continuar').click(); });
    await settle();
    assert.equal(server.to(`POST /api/tasks/${failed}/continue`).length, 1);
  } finally {
    await unmount();
  }
});

test('the page copies its own link from a button and keeps the focus there', async () => {
  const id = 'task-copy-0000';
  rows = [aTask({ id, text: 'Copiar desde la página' })];
  events = [];
  const { box, unmount } = await mount();
  try {
    const dialog = await openTask(box, 'Copiar desde la página');
    const copy = button(dialog, 'Copiar enlace');
    assert.equal(copy.id, `tp-copy-${id}`);
    copied.length = 0;
    toast.value = null;
    await act(() => { copy.focus(); copy.click(); });
    await settle();
    assert.deepEqual(copied, [`${location.origin}${location.pathname}#/tasks/${id}`]);
    assert.equal(toast.peek()?.text, 'Enlace copiado');
    assert.equal(document.activeElement, copy, 'the focus stays on the button');
    assert.equal(location.hash, `#/tasks/${id}`, 'copying opens nothing else');
  } finally {
    toast.value = null;
    await unmount();
  }
});

test('without a clipboard the page leaves the link selected in a dialog and gives the focus back', async () => {
  const id = 'task-copy-fail-0000';
  rows = [aTask({ id, text: 'Copiar sin portapapeles' })];
  events = [];
  const { box, unmount } = await mount();
  try {
    const page = await openTask(box, 'Copiar sin portapapeles');
    const copy = button(page, 'Copiar enlace');
    clipboardWorks = false;
    copied.length = 0;
    toast.value = null;
    await act(() => { copy.focus(); copy.click(); });
    await settle();
    const dialog = document.querySelector<HTMLElement>('.ds-dialog')!;
    assert.ok(dialog, 'the dialog of the failed copy is open');
    assert.equal(text(dialog).includes('No se pudo copiar el enlace. Está seleccionado: cópialo con Cmd+C (Ctrl+C en Windows y Linux).'), true);
    const field = dialog.querySelector<HTMLInputElement>('input')!;
    assert.equal(field.value, `${location.origin}${location.pathname}#/tasks/${id}`);
    assert.equal(field.readOnly, true);
    assert.equal(document.activeElement, field, 'the field takes the focus');
    assert.equal(field.selectionStart, 0, 'the whole link is selected');
    assert.equal(field.selectionEnd, field.value.length);
    assert.deepEqual(copied, [], 'nothing was copied');
    assert.equal(toast.peek(), null, 'no toast on this path');
    await act(() => { button(dialog, 'Cerrar').click(); });
    await settle();
    await nextFrame();
    assert.equal(document.querySelector('.ds-dialog'), null);
    assert.equal(document.activeElement, copy, 'the focus returns to «Copiar enlace»');
  } finally {
    clipboardWorks = true;
    toast.value = null;
    await unmount();
  }
});

test('a running task with a delivery shows it in the panel, not the review actions', async () => {
  const id = 'task-delivered-0000';
  rows = [aTask({ id, text: 'Entregada', over: { stage: 'running', delivery: { summary: 'Listo', files: [], at: 1 }, sessionId: 's-panel', session: session() } })];
  events = [];
  const { box, unmount } = await mount();
  try {
    const dialog = await openTask(box, 'Entregada');
    assert.ok(text(dialog).includes('Listo'), 'the delivery is read');
    assert.equal([...dialog.querySelectorAll('button')].some((b) => text(b) === 'Aceptar'), false, 'it is not in review');
  } finally {
    await unmount();
  }
});

test('Marcar hecha from review closes the task without accepting', async () => {
  const id = 'task-mark-done-0000';
  rows = [aTask({ id, text: 'Para marcar', over: { stage: 'review', delivery: { summary: 'Listo', files: [], at: 1 }, sessionId: 's-panel', session: session() } })];
  events = [];
  const { box, unmount } = await mount();
  try {
    const dialog = await openTask(box, 'Para marcar');
    await more(dialog, 'Marcar hecha');
    assert.deepEqual((server.to(`POST /api/tasks/${id}`).at(-1)!.body as { done: boolean }).done, true);
    assert.equal(server.to(`POST /api/tasks/${id}/accept`).length, 0, 'not accepted');
  } finally {
    await unmount();
  }
});

test('a main task without a project adds a subtask from the panel', async () => {
  const parent = 'task-noproject-0000';
  rows = [aTask({ id: parent, text: 'Pasos', over: { stage: 'backlog', group: 'today' } })];
  events = [];
  const { box, unmount } = await mount();
  try {
    const dialog = await openTask(box, 'Pasos');
    const add = button(dialog, 'Añadir subtarea');
    assert.equal(add.disabled, false, 'a main task without a project holds subtasks');
    await act(() => { add.click(); });
    await settle();
    const form = dialog.querySelector<HTMLFormElement>('form.bt-task-slice-new')!;
    await write(form.querySelector<HTMLInputElement>('input')!, 'Paso dos');
    await act(() => { form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })); });
    await settle();
    assert.deepEqual(server.to(`POST /api/tasks/${parent}/slices`).at(-1)!.body, { text: 'Paso dos' });
  } finally {
    await unmount();
  }
});

test('Estado › En marcha without a project opens the same menu; with no project at all it says where to add one', async () => {
  const id = 'task-stage-bare-0000';
  rows = [aTask({ id, text: 'Desde el estado' })];
  events = [];
  const { projects } = await import('../web/src/sessions.ts');
  projects.value = [{ id: 'p3', path: '/espacio', name: 'Mi Espacio', exists: true, hidden: false, starred: false, worktrees: [], transcripts: 0, lastActivity: 1, space: true }];
  const { box, unmount } = await mount();
  try {
    const page = await openTask(box, 'Desde el estado');
    const stage = page.querySelector<HTMLSelectElement>('select[data-field="stage"]')!;
    await act(() => { stage.value = 'running'; stage.dispatchEvent(new Event('change', { bubbles: true })); });
    await settle();
    assert.deepEqual(placeNames(page), ['Mi Espacio']);
    assert.equal(page.querySelector<HTMLSelectElement>('select[data-field="stage"]')!.value, 'backlog', 'it has not moved yet');
    await act(() => { projects.value = []; });
    await settle();
    assert.deepEqual(placeNames(page), ['Añadir un proyecto']);
    assert.equal(server.to(`POST /api/tasks/${id}/start`).length, 0);
  } finally {
    projects.value = [];
    await unmount();
  }
});

test('a subtask without a project chooses one too', async () => {
  const child = 'task-step-0000';
  rows = [aTask({ id: child, text: 'Paso uno', over: { stage: 'backlog', parentId: 'task-missing-parent' } })];
  events = [];
  const { projects } = await import('../web/src/sessions.ts');
  projects.value = [{ id: 'p3', path: '/espacio', name: 'Mi Espacio', exists: true, hidden: false, starred: false, worktrees: [], transcripts: 0, lastActivity: 1, space: true }];
  const { box, unmount } = await mount();
  try {
    const step = await openTask(box, 'Paso uno');
    await act(() => { button(step, 'Lanzar sesión').click(); });
    await settle();
    assert.deepEqual(placeNames(step), ['Mi Espacio']);
  } finally {
    projects.value = [];
    await unmount();
  }
});

test('the panel says where a session works, with its label, only when there is a session', async () => {
  const folder = 'task-site-folder-0000';
  const worktree = 'task-site-worktree-0000';
  const none = 'task-site-none-0000';
  rows = [
    aTask({ id: folder, text: 'En carpeta', over: { stage: 'running', project: '/proyecto', sessionId: 's-folder', session: session({ id: 's-folder' }) } }),
    aTask({ id: worktree, text: 'En worktree', over: { stage: 'running', project: '/proyecto', sessionId: 's-work', session: session({ id: 's-work', worktree: 'rebanada-1' }) } }),
    aTask({ id: none, text: 'Sin sesión' }),
  ];
  events = [];
  const { box, unmount } = await mount();
  try {
    const inFolder = await openTask(box, 'En carpeta');
    assert.ok(text(inFolder).includes('Dónde'));
    assert.ok(text(inFolder).includes('Carpeta del proyecto'));
    await close();

    const inWorktree = await openTask(box, 'En worktree');
    const label = [...inWorktree.querySelectorAll('dt')].find((dt) => text(dt) === 'Dónde')!;
    assert.equal(label.id, `tp-site-${worktree}`, 'the label is the one a reader announces');
    const value = inWorktree.querySelector(`[aria-labelledby="tp-site-${worktree}"]`)!;
    assert.equal(text(value), 'Worktree rebanada-1');
    assert.ok(value.closest('.bt-task-advanced'), 'under Avanzado');
    assert.match(text(inWorktree.querySelector('.bt-task-advanced .ds-meta')), /Worktree rebanada-1/, 'folded, it says so: it is not the usual place');
    assert.equal(value.closest('a'), null, 'it is text, not a link');
    await close();

    const without = await openTask(box, 'Sin sesión');
    assert.equal([...without.querySelectorAll('dt')].some((dt) => text(dt) === 'Dónde'), false, 'no session, no place');
  } finally {
    await unmount();
  }
});

test('a main task edits its project in the panel', async () => {
  const id = 'task-parent-edit-0000';
  rows = [aTask({ id, text: 'Feature', over: { project: '/proyecto', isParent: true, sliceCount: 1 } })];
  events = [];
  const { projects } = await import('../web/src/sessions.ts');
  projects.value = [
    { id: 'p1', path: '/proyecto', name: 'Proyecto', exists: true, hidden: false, starred: false, worktrees: [], transcripts: 0, lastActivity: 0 },
    { id: 'p2', path: '/otro', name: 'Otro', exists: true, hidden: false, starred: false, worktrees: [], transcripts: 0, lastActivity: 0 },
  ];
  const { box, unmount } = await mount();
  try {
    const dialog = await openTask(box, 'Feature');
    await act(() => { button(dialog, 'Editar').click(); });
    await settle();
    const project = dialog.querySelector<HTMLSelectElement>(`#tp-project-${id}`)!;
    assert.ok(project, 'a main task receives its project here');
    await act(() => { project.value = '/otro'; project.dispatchEvent(new Event('change', { bubbles: true })); });
    await act(() => { button(dialog, 'Guardar').click(); });
    await settle();
    assert.equal((server.to(`POST /api/tasks/${id}`).at(-1)!.body as { project: string }).project, '/otro');
  } finally {
    projects.value = [];
    await unmount();
  }
});

test('a task with a worktree offers Juntar con main and merges through the task route, leaving its event', async () => {
  const { projects } = await import('../web/src/sessions.ts');
  const { t } = await import('../web/src/store.ts');
  const p1 = { id: 'p1', path: '/proyecto', name: 'Proyecto', exists: true, hidden: false, starred: false, worktrees: [], transcripts: 0, lastActivity: 0 };
  const id = 'task-merge-0000';
  projects.value = [p1];
  panelWorktree = worktreeView();
  mergeUntrusted = false;
  rows = [aTask({ id, text: 'Con worktree', over: {
    stage: 'running', project: '/proyecto', sessionId: 's-work',
    session: session({ id: 's-work', cwd: '/proyecto/.battuta-worktrees/rebanada-1234', projectPath: '/proyecto', worktree: 'rebanada-1234' }),
  } })];
  events = [];
  const { box, unmount } = await mount();
  try {
    const dialog = await openTask(box, 'Con worktree');
    await until(async () => { await settle(); return text(dialog).includes('Juntar con main'); }, 'the merge action');
    assert.ok(text(dialog).includes('Sin juntar con main'));
    await act(() => { button(dialog, 'Juntar con main').click(); });
    await until(async () => { await settle(); return !!confirmState.value; }, 'the confirmation');
    await act(async () => { await confirmState.value!.onYes(); });
    await settle();
    assert.equal(server.to(`POST /api/tasks/${id}/merge`).length, 1, 'the task merge door');
    await until(async () => { await settle(); return text(dialog).includes(t.value('tasks.event.merged')); }, 'the merge event in the history');
    assert.ok(text(dialog).includes(t.value('tasks.mergedWithMain')) || text(dialog).includes(t.value('tasks.notMergedWithMain')));
  } finally {
    resetConfirms();
    panelWorktree = null;
    projects.value = [];
    await unmount();
  }
});

test('a folder task and Office have no merge field', async () => {
  const { projects } = await import('../web/src/sessions.ts');
  const { appState } = await import('../web/src/store.ts');
  const p1 = { id: 'p1', path: '/proyecto', name: 'Proyecto', exists: true, hidden: false, starred: false, worktrees: [], transcripts: 0, lastActivity: 0 };
  projects.value = [p1];
  panelWorktree = worktreeView();
  rows = [aTask({ id: 'task-folder-0000', text: 'En carpeta', over: {
    stage: 'running', project: '/proyecto', sessionId: 's-folder',
    session: session({ id: 's-folder', cwd: '/proyecto', projectPath: '/proyecto' }),
  } })];
  events = [];
  const { box, unmount } = await mount();
  try {
    let dialog = await openTask(box, 'En carpeta');
    await settle();
    assert.equal([...dialog.querySelectorAll('button')].some((b) => text(b) === 'Juntar con main'), false, 'the folder has no worktree');
    await close();

    const id = 'task-office-0000';
    rows = [aTask({ id, text: 'Oficina', over: {
      stage: 'running', project: '/proyecto', sessionId: 's-office',
      session: session({ id: 's-office', cwd: '/proyecto/.battuta-worktrees/rebanada-1234', projectPath: '/proyecto', worktree: 'rebanada-1234' }),
    } })];
    appState.value = stateOf({ lang: 'es', modules: { profile: 'office', start: 'office', on: [], ask: false } });
    await reload();
    dialog = await openTask(box, 'Oficina');
    await settle();
    assert.equal([...dialog.querySelectorAll('button')].some((b) => text(b) === 'Juntar con main'), false, 'Office has no Worktrees or Control de versiones');
  } finally {
    panelWorktree = null;
    projects.value = [];
    await unmount();
  }
});

test('a done task with an unmerged worktree says Sin juntar con main; a conflict shows its why', async () => {
  const { projects } = await import('../web/src/sessions.ts');
  const { t } = await import('../web/src/store.ts');
  const p1 = { id: 'p1', path: '/proyecto', name: 'Proyecto', exists: true, hidden: false, starred: false, worktrees: [], transcripts: 0, lastActivity: 0 };
  projects.value = [p1];
  panelWorktree = worktreeView();
  rows = [aTask({ id: 'task-done-merge-0000', text: 'Hecha sin juntar', over: {
    stage: 'done', done: true, project: '/proyecto', sessionId: 's-done',
    session: session({ id: 's-done', status: 'closed', state: 'closed', cwd: '/proyecto/.battuta-worktrees/rebanada-1234', projectPath: '/proyecto', worktree: 'rebanada-1234' }),
  } })];
  events = [];
  const { box, unmount } = await mount();
  try {
    await openDone(box);
    let dialog = await openTask(box, 'Hecha sin juntar');
    await until(async () => { await settle(); return text(dialog).includes('Sin juntar con main'); }, 'the unmerged state');
    assert.ok(text(dialog).includes('Sin juntar con main'));
    await close();

    panelWorktree = worktreeView({ canMergeHere: false, mergeBlock: { reason: 'conflicts' } });
    rows = [aTask({ id: 'task-conflict-0000', text: 'Con conflicto', over: {
      stage: 'running', project: '/proyecto', sessionId: 's-conflict',
      session: session({ id: 's-conflict', cwd: '/proyecto/.battuta-worktrees/rebanada-1234', projectPath: '/proyecto', worktree: 'rebanada-1234' }),
    } })];
    await reload();
    dialog = await openTask(box, 'Con conflicto');
    await until(async () => { await settle(); return text(dialog).includes(t.value('worktree.reasonConflicts')); }, 'the conflict reason');
    assert.equal([...dialog.querySelectorAll('button')].some((b) => text(b) === 'Juntar con main'), false);
  } finally {
    panelWorktree = null;
    projects.value = [];
    await unmount();
  }
});

test('a repository without trust shows its why when the task merge is refused', async () => {
  const { projects } = await import('../web/src/sessions.ts');
  const { t } = await import('../web/src/store.ts');
  const p1 = { id: 'p1', path: '/proyecto', name: 'Proyecto', exists: true, hidden: false, starred: false, worktrees: [], transcripts: 0, lastActivity: 0 };
  projects.value = [p1];
  panelWorktree = worktreeView();
  mergeUntrusted = true;
  rows = [aTask({ id: 'task-untrusted-0000', text: 'Sin confianza', over: {
    stage: 'running', project: '/proyecto', sessionId: 's-untrusted',
    session: session({ id: 's-untrusted', cwd: '/proyecto/.battuta-worktrees/rebanada-1234', projectPath: '/proyecto', worktree: 'rebanada-1234' }),
  } })];
  events = [];
  const { box, unmount } = await mount();
  try {
    const dialog = await openTask(box, 'Sin confianza');
    await until(async () => { await settle(); return text(dialog).includes('Juntar con main'); }, 'the merge action');
    await act(() => { button(dialog, 'Juntar con main').click(); });
    await until(async () => { await settle(); return !!confirmState.value; }, 'the confirmation');
    await act(async () => { await confirmState.value!.onYes(); });
    await settle();
    assert.equal(toast.value?.text, t.value('git.trust.refusedHere'));
    assert.deepEqual(toast.value?.actions?.map((a) => a.label), [t.value('git.trust.review')], 'and offers to see what it brings and trust it');
  } finally {
    resetConfirms();
    toast.value = null;
    panelWorktree = null;
    mergeUntrusted = false;
    projects.value = [];
    await unmount();
  }
});

test('a reopened task finds its worktree by the id in the name, after the title changed', async () => {
  const { projects } = await import('../web/src/sessions.ts');
  const p1 = { id: 'p1', path: '/proyecto', name: 'Proyecto', exists: true, hidden: false, starred: false, worktrees: [], transcripts: 0, lastActivity: 0 };
  projects.value = [p1];
  const id = 'task-reopen-12345678';
  panelWorktree = worktreeView({ path: '/proyecto/.battuta-worktrees/viejo-12345678' });
  rows = [aTask({ id, text: 'Título nuevo', over: { stage: 'backlog', project: '/proyecto' } })];
  events = [];
  const { box, unmount } = await mount();
  try {
    const dialog = await openTask(box, 'Título nuevo');
    await until(async () => { await settle(); return text(dialog).includes('Sin juntar con main'); }, 'the worktree found by its id');
    assert.ok(text(dialog).includes('Juntar con main'));
  } finally {
    panelWorktree = null;
    projects.value = [];
    await unmount();
  }
});

test('a main task with slices offers Coordinar and the click shows Ver coordinadora', async () => {
  const { projects, sessions } = await import('../web/src/sessions.ts');
  const id = 'feature-coord-0000';
  projects.value = [{ id: 'p1', path: '/proyecto', name: 'Proyecto', exists: true, hidden: false, starred: false, worktrees: [], transcripts: 0, lastActivity: 0 }];
  rows = [
    aTask({ id, text: 'Feature', over: { stage: 'backlog', project: '/proyecto', isParent: true, sliceCount: 1 } }),
    aTask({ text: 'Una', over: { parentId: id, project: '/proyecto', stage: 'backlog' } }),
  ];
  events = [];
  sessions.value = [summaryOf({ id: 'coord-1', status: 'open', projectPath: '/proyecto' })];
  const { box, unmount } = await mount();
  try {
    const dialog = await openTask(box, 'Feature');
    await until(async () => { await settle(); return text(dialog).includes('Coordinar'); }, 'the coordinate action');
    await act(() => { button(dialog, 'Coordinar').click(); });
    await until(async () => { await settle(); return text(dialog).includes('Ver coordinadora'); }, 'the coordinator link');
    const calls = server.to(`POST /api/tasks/${id}/coordinate`);
    assert.equal(calls.length, 1);
    assert.deepEqual(calls[0]!.body, {}, 'no client data: the server decides the coordinator');
    const link = [...dialog.querySelectorAll('a')].find((a) => text(a) === 'Ver coordinadora');
    assert.equal(link?.getAttribute('href'), '#/session/coord-1');
  } finally {
    sessions.value = [];
    projects.value = [];
    await unmount();
  }
});

test('a main task whose coordinator is open shows Ver coordinadora, not Coordinar', async () => {
  const { projects, sessions } = await import('../web/src/sessions.ts');
  const { team } = await import('../web/src/team.ts');
  const { t } = await import('../web/src/store.ts');
  const id = 'feature-coord-open-0000';
  projects.value = [{ id: 'p1', path: '/proyecto', name: 'Proyecto', exists: true, hidden: false, starred: false, worktrees: [], transcripts: 0, lastActivity: 0 }];
  rows = [
    aTask({ id, text: 'Feature', over: { stage: 'backlog', project: '/proyecto', isParent: true, sliceCount: 1 } }),
    aTask({ text: 'Una', over: { parentId: id, project: '/proyecto', stage: 'backlog' } }),
  ];
  events = [event(id, 'coordinated', 'person', 'coord-1')];
  sessions.value = [summaryOf({ id: 'coord-1', status: 'open' })];
  team.value = { ...team.value, sessions: { 'coord-1': { enabled: true, stoppedAt: null } } };
  const { box, unmount } = await mount();
  try {
    const dialog = await openTask(box, 'Feature');
    await until(async () => { await settle(); return text(dialog).includes('Ver coordinadora'); }, 'the coordinator link');
    assert.equal([...dialog.querySelectorAll('button')].some((b) => text(b) === 'Coordinar'), false);
    assert.equal(text(dialog).includes(t.value('tasks.coordinatorTeamStopped')), false);
  } finally {
    team.value = { ...team.value, sessions: {} };
    sessions.value = [];
    projects.value = [];
    await unmount();
  }
});

test('a coordinator with its team stopped says so and is not coordinated again', async () => {
  const { projects, sessions } = await import('../web/src/sessions.ts');
  const { team } = await import('../web/src/team.ts');
  const { t } = await import('../web/src/store.ts');
  const id = 'feature-coord-stopped-0000';
  projects.value = [{ id: 'p1', path: '/proyecto', name: 'Proyecto', exists: true, hidden: false, starred: false, worktrees: [], transcripts: 0, lastActivity: 0 }];
  rows = [
    aTask({ id, text: 'Feature', over: { stage: 'backlog', project: '/proyecto', isParent: true, sliceCount: 1 } }),
    aTask({ text: 'Una', over: { parentId: id, project: '/proyecto', stage: 'backlog' } }),
  ];
  events = [event(id, 'coordinated', 'person', 'coord-1')];
  sessions.value = [summaryOf({ id: 'coord-1', status: 'open' })];
  team.value = { ...team.value, sessions: { 'coord-1': { enabled: false, stoppedAt: 1 } } };
  const { box, unmount } = await mount();
  try {
    const dialog = await openTask(box, 'Feature');
    await until(async () => { await settle(); return text(dialog).includes('Ver coordinadora'); }, 'the coordinator link');
    assert.ok(text(dialog).includes(t.value('tasks.coordinatorTeamStopped')), 'it says its team is stopped');
    assert.equal([...dialog.querySelectorAll('button')].some((b) => text(b) === 'Coordinar'), false);
    assert.equal(server.to(`POST /api/tasks/${id}/coordinate`).length, 0, 'it never turns it on again');
  } finally {
    team.value = { ...team.value, sessions: {} };
    sessions.value = [];
    projects.value = [];
    await unmount();
  }
});

test('a main task without slices, or closed, does not offer Coordinar', async () => {
  const { projects } = await import('../web/src/sessions.ts');
  projects.value = [{ id: 'p1', path: '/proyecto', name: 'Proyecto', exists: true, hidden: false, starred: false, worktrees: [], transcripts: 0, lastActivity: 0 }];
  const empty = 'feature-empty-0000';
  const closed = 'feature-closed-0000';
  rows = [
    aTask({ id: empty, text: 'Sin pasos', over: { stage: 'backlog', project: '/proyecto' } }),
    aTask({ id: closed, text: 'Cerrada', over: { stage: 'done', done: true, doneAt: 1, project: '/proyecto', isParent: true, sliceCount: 1 } }),
    aTask({ text: 'Hecha', over: { parentId: closed, project: '/proyecto', stage: 'done', done: true, doneAt: 1 } }),
  ];
  events = [];
  const { box, unmount } = await mount();
  try {
    let dialog = await openTask(box, 'Sin pasos');
    await settle();
    assert.equal([...dialog.querySelectorAll('button')].some((b) => text(b) === 'Coordinar'), false);
    await close();
    await openDone(box);
    dialog = await openTask(box, 'Cerrada');
    await settle();
    assert.equal([...dialog.querySelectorAll('button')].some((b) => text(b) === 'Coordinar'), false);
  } finally {
    projects.value = [];
    await unmount();
  }
});

test('Coordinar without a project says so and does not ask the server', async () => {
  const { projects } = await import('../web/src/sessions.ts');
  const { t } = await import('../web/src/store.ts');
  const id = 'feature-no-project-0000';
  projects.value = [];
  rows = [
    aTask({ id, text: 'Sin proyecto', over: { stage: 'backlog', isParent: true, sliceCount: 1 } }),
    aTask({ text: 'Una', over: { parentId: id, stage: 'backlog' } }),
  ];
  events = [];
  const { box, unmount } = await mount();
  try {
    const dialog = await openTask(box, 'Sin proyecto');
    await until(async () => { await settle(); return text(dialog).includes('Coordinar'); }, 'the coordinate action');
    await act(() => { button(dialog, 'Coordinar').click(); });
    await until(async () => {
      await settle();
      return text(document.querySelector('.bt-task-page') ?? dialog).includes(t.value('tasks.startNeedsProject'));
    }, 'the usual project explanation');
    assert.equal(server.to(`POST /api/tasks/${id}/coordinate`).length, 0, 'nothing is asked without a project');
  } finally {
    projects.value = [];
    await unmount();
  }
});

test('a coordinate error shows its reason', async () => {
  const { projects } = await import('../web/src/sessions.ts');
  const { t } = await import('../web/src/store.ts');
  const id = 'feature-coord-error-0000';
  projects.value = [{ id: 'p1', path: '/proyecto', name: 'Proyecto', exists: true, hidden: false, starred: false, worktrees: [], transcripts: 0, lastActivity: 0 }];
  rows = [
    aTask({ id, text: 'Feature', over: { stage: 'backlog', project: '/proyecto', isParent: true, sliceCount: 1 } }),
    aTask({ text: 'Una', over: { parentId: id, project: '/proyecto', stage: 'backlog' } }),
  ];
  events = [];
  coordinateFailure = { error: 'start-failed', detail: 'team-off' };
  const { box, unmount } = await mount();
  try {
    const dialog = await openTask(box, 'Feature');
    await until(async () => { await settle(); return text(dialog).includes('Coordinar'); }, 'the coordinate action');
    await act(() => { button(dialog, 'Coordinar').click(); });
    await until(async () => { await settle(); return text(dialog).includes(t.value('tasks.startFailed', { detail: 'team-off' })); }, 'the reason');
    assert.equal(server.to(`POST /api/tasks/${id}/coordinate`).length, 1);
  } finally {
    coordinateFailure = null;
    projects.value = [];
    await unmount();
  }
});
