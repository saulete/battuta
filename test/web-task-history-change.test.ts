import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fakeServer, stateOf, settle, nextFrame, text, failure, EMPTY_STATE_ROUTES, type Call } from './web-dom.ts';
import { until } from './until.ts';
import type { TaskEditChangeView, TaskEventView, TaskView } from '../src/shared/tasks.ts';

/**
 * The panel's history shows what an edit changed (spec 6): «Ver cambios» reads the before and after
 * of the title, brief or criteria only when opened, and «Recuperar el anterior» is a normal edit with
 * what the panel read as `before`. An old event, with nothing kept, has no button.
 */

let task: TaskView;
let events: TaskEventView[] = [];
let changes: Record<string, TaskEditChangeView> = {};
let changeFails = false;

const aTask = (over: Partial<TaskView> = {}): TaskView => ({
  id: 'task-h-1', text: 'Informe anual', group: 'unsorted', stage: 'backlog',
  done: false, doneAt: null, placedAt: 1, createdAt: 1,
  project: null, assistant: null, model: null, brief: 'Dos', criteria: null, sessionId: null, originSessionId: null, createdBySession: false, parentId: null,
  delivery: null, startError: null, session: null, sessionMissing: false, hasHistory: false, ...over,
});
const anEvent = (id: string, action: TaskEventView['action'], more: Partial<TaskEventView> = {}): TaskEventView => ({
  id, action, at: Date.now(), note: null, actor: { kind: 'person', id: 'person' }, ...more,
});

const server = fakeServer({
  ...EMPTY_STATE_ROUTES,
  'GET /api/tasks': () => ({ open: [task], done: [], doneCount: 0, discarded: [] }),
  'GET /api/tasks/*': (c: Call) => {
    const [, , , id, what, eventId] = c.path.split('/');
    if (id !== task.id) return failure(404, 'not-found');
    if (what === 'events') {
      if (changeFails) return failure(500, 'down');
      return changes[eventId!] ?? failure(404, 'not-found');
    }
    return { task, events: [...events], slices: [], parent: null };
  },
  'POST /api/tasks/*': (c: Call) => {
    const b = c.body as { brief?: string | null; text?: string; before?: Record<string, string | null> };
    for (const [field, was] of Object.entries(b.before ?? {})) {
      if (((task as unknown as Record<string, unknown>)[field] ?? null) !== was) return failure(409, 'stale', { detail: field });
    }
    const before = task.brief;
    if (b.brief !== undefined) task = { ...task, brief: b.brief };
    if (b.text !== undefined) task = { ...task, text: b.text };
    changes['e-new'] = { changes: [{ field: 'brief', before, after: task.brief }], cut: [] };
    events = [anEvent('e-new', 'edited', { kept: ['brief'] }), ...events];
    return task;
  },
});

const { appState, routeId } = await import('../web/src/store.ts');
const { render, h } = await import('preact');
const { act } = await import('preact/test-utils');
const { TasksScreen } = await import('../web/src/screens/TasksScreen.tsx');
const { resetTaskList } = await import('../web/src/tasks.ts');

async function openPanel(): Promise<{ page: HTMLElement; unmount: () => Promise<void> }> {
  server.calls.length = 0;
  appState.value = stateOf({ lang: 'es' });
  resetTaskList();
  routeId.value = null;
  history.replaceState(null, '', '#/tasks');
  const box = document.createElement('div');
  document.body.append(box);
  await act(() => { render(h(TasksScreen, {}), box); });
  await settle();
  await nextFrame();
  await act(() => { box.querySelector<HTMLButtonElement>('.tk-table-row .tk-open')!.click(); });
  await until(async () => { await settle(); await nextFrame(); return !!document.querySelector('#tp-history .bt-task-event'); }, 'the task page with its history');
  // It opens folded; the person unfolds it to read it.
  const fold = document.querySelector<HTMLButtonElement>('#tp-history .ds-sheet-fold')!;
  assert.equal(fold.getAttribute('aria-expanded'), 'false');
  await act(() => { fold.click(); });
  assert.equal(fold.getAttribute('aria-expanded'), 'true');
  return { page: document.querySelector<HTMLElement>('.bt-task-page')!, unmount: async () => { await act(() => { render(null, box); }); box.remove(); } };
}

const fullHistory = (page: Element) => page.querySelector<HTMLElement>('#tp-history')!;
const click = async (el: HTMLElement | null) => {
  assert.ok(el, 'the element to click');
  await act(() => { el.click(); });
  await settle();
  await nextFrame();
};

test('«Ver cambios» reads the before and after on demand; «Recuperar el anterior» writes it back with what was read', async () => {
  task = aTask();
  changes = { 'e-brief': { changes: [{ field: 'brief', before: 'Uno', after: 'Dos' }], cut: [] } };
  changeFails = false;
  events = [anEvent('e-brief', 'edited', { kept: ['brief'] }), anEvent('e-old', 'edited', { note: 'brief' }), anEvent('e-created', 'created')];
  const { page, unmount } = await openPanel();
  try {
    assert.equal(server.calls.filter((c) => c.path.includes('/events/')).length, 0, 'nothing is read before it is opened');
    assert.equal(fullHistory(page).querySelectorAll('.bt-task-change-toggle').length, 1, 'only the edit that kept its texts opens; the old one reads as always');
    assert.equal(page.querySelectorAll('.bt-task-change-toggle').length, 1, 'the history is only once in the page');
    const toggle = page.querySelector<HTMLButtonElement>('#tp-change-toggle-e-brief')!;
    assert.equal(text(toggle), 'Ver cambios');
    assert.equal(toggle.getAttribute('aria-expanded'), 'false');
    await click(toggle);
    await until(async () => { await settle(); return !!page.querySelector('#tp-change-e-brief .bt-task-diff'); }, 'the diff');
    assert.equal(toggle.getAttribute('aria-expanded'), 'true');
    assert.equal(toggle.getAttribute('aria-controls'), 'tp-change-e-brief');
    const sides = [...page.querySelectorAll('#tp-change-e-brief .bt-task-diff-text')].map((x) => text(x));
    assert.deepEqual(sides, ['Uno', 'Dos']);
    const recover = page.querySelector<HTMLButtonElement>('#tp-change-e-brief .bt-task-diff-action button')!;
    assert.equal(text(recover), 'Recuperar el anterior');
    assert.equal(recover.getAttribute('aria-label'), 'Recuperar el anterior: Encargo');
    await click(recover);
    await until(async () => { await settle(); await nextFrame(); return text(page.querySelector('#tp-change-e-brief .bt-task-diff-action')) === 'Es el valor actual.'; }, 'the brief is back');
    const sent = server.calls.filter((c) => c.method === 'POST');
    assert.deepEqual(sent.map((c) => c.body), [{ brief: 'Uno', before: { brief: 'Dos' } }], 'a normal edit, with what the panel read');
    assert.equal(task.brief, 'Uno');
    await until(async () => { await settle(); await nextFrame(); return !!page.querySelector('#tp-change-toggle-e-new'); }, 'the history read again shows the new edit');
    assert.equal(document.activeElement?.id, 'tp-change-toggle-e-brief', 'the focus stays on this edit');
    await click(toggle);
    assert.equal(page.querySelector('#tp-change-e-brief'), null, 'Ocultar cambios closes it');
  } finally { await unmount(); }
});

test('a task past Backlog: no brief to recover, the title still; a cut field says so; a failed read says so and retries', async () => {
  task = aTask({ stage: 'review', text: 'Informe de 2026' });
  changes = {
    'e-both': { changes: [{ field: 'text', before: 'Informe anual', after: 'Informe de 2026' }, { field: 'brief', before: 'Uno', after: 'Dos' }], cut: ['criteria'] },
  };
  changeFails = true;
  events = [anEvent('e-both', 'edited', { kept: ['text', 'brief'], cut: ['criteria'] })];
  const { page, unmount } = await openPanel();
  try {
    const toggle = page.querySelector<HTMLButtonElement>('#tp-change-toggle-e-both')!;
    await click(toggle);
    await until(async () => { await settle(); return text(page.querySelector('#tp-change-e-both')) === 'No se pudo leer el cambio.'; }, 'the failed read');
    await click(toggle);
    changeFails = false;
    await click(toggle);
    await until(async () => { await settle(); return !!page.querySelector('#tp-change-e-both .bt-task-diff'); }, 'the diff after a retry');
    const rows = [...page.querySelectorAll('#tp-change-e-both .bt-task-diff-row')];
    assert.equal(rows.length, 2);
    assert.equal(text(rows[0]!.querySelector('.bt-task-diff-action button')), 'Recuperar el anterior', 'the title can be written in review');
    assert.equal(rows[1]!.querySelector('.bt-task-diff-action'), null, 'the brief is locked past Backlog: nothing to press');
    assert.match(text(page.querySelector('#tp-change-e-both')), /Criterio: era demasiado largo para guardarlo en el historial\./);
  } finally { await unmount(); }
});
