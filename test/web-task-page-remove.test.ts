import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fakeServer, stateOf, settle, nextFrame, text, failure, EMPTY_STATE_ROUTES, type Call } from './web-dom.ts';
import { until } from './until.ts';
import { confirmState } from '../web/src/confirm.ts';
import { toast } from '../web/src/toast.ts';
import type { TaskView } from '../src/shared/tasks.ts';

/** The server's tasks, kept here: the list and the task's page read and write them through the fake routes. */
let rows: TaskView[] = [];
/** The last row «Borrar» took away, what the fake restores for «Deshacer». */
let lastRemoved: TaskView | null = null;
/** How the next remove answers: as it should, refused, or already gone (another tab took it). */
let removeAnswer: 'ok' | 'fail' | 'gone' = 'ok';
const aTask = (id: string, text: string, over: Partial<TaskView> = {}): TaskView => ({
  id, text, group: 'unsorted', stage: 'backlog', done: false, doneAt: null, placedAt: 1, createdAt: 1,
  project: null, assistant: null, model: null, brief: 'El detalle', criteria: null, sessionId: null, originSessionId: null,
  createdBySession: false, parentId: null, delivery: null, startError: null, session: null, sessionMissing: false, hasHistory: false,
  ...over,
});

const server = fakeServer({
  ...EMPTY_STATE_ROUTES,
  'GET /api/tasks': () => ({ open: rows, done: [], doneCount: 0, discarded: [] }),
  'GET /api/tasks/*': (c: Call) => {
    const task = rows.find((x) => x.id === c.path.split('/')[3]);
    if (!task) return failure(404, 'not-found');
    return { task, events: [], slices: [], parent: null };
  },
  'POST /api/tasks/*': (c: Call) => {
    const [, , , id, what] = c.path.split('/');
    if (what === 'restore') {
      if (!lastRemoved || lastRemoved.id !== id) return failure(410, 'restore-expired');
      rows = [...rows, lastRemoved];
      const back = lastRemoved;
      lastRemoved = null;
      return back;
    }
    if (what !== 'remove') return failure(400, 'unexpected');
    const task = rows.find((x) => x.id === id);
    if (removeAnswer === 'fail') return failure(500, 'failed');
    if (removeAnswer === 'gone' || !task) { rows = rows.filter((x) => x.id !== id); return failure(404, 'not-found'); }
    rows = rows.filter((x) => x !== task);
    lastRemoved = task;
    return undefined;
  },
});

const { appState, routeId } = await import('../web/src/store.ts');
const { render, h } = await import('preact');
const { act } = await import('preact/test-utils');
const { TasksScreen } = await import('../web/src/screens/TasksScreen.tsx');
const { resetTaskList } = await import('../web/src/tasks.ts');

async function mount(lang: 'es' | 'en') {
  server.calls.length = 0;
  appState.value = stateOf({ lang });
  resetTaskList();
  routeId.value = null;
  history.replaceState(null, '', '#/tasks');
  const box = document.createElement('div');
  document.body.append(box);
  await act(() => { render(h(TasksScreen, {}), box); });
  await settle();
  await nextFrame();
  return { box, unmount: async () => { await act(() => { render(null, box); }); box.remove(); toast.value = null; } };
}

const tableRow = (box: Element, label: string): HTMLTableRowElement | undefined =>
  [...box.querySelectorAll<HTMLTableRowElement>('.tk-table-row')].find((tr) => text(tr.querySelector('.tk-text')) === label);
const page = (): HTMLElement | null => document.querySelector<HTMLElement>('.bt-task-page');
const openTask = async (box: Element, label: string): Promise<HTMLElement> => {
  await act(() => { tableRow(box, label)!.querySelector<HTMLButtonElement>('.tk-open')!.click(); });
  await until(async () => { await settle(); await nextFrame(); return !!page(); }, 'the task page');
  return page()!;
};
/** «Borrar», behind the page's own «···»: the exact menu item, by its name. */
const removeFromPage = async (dialog: Element, label: string) => {
  const trigger = dialog.querySelector<HTMLElement>('.bt-task-actions .ds-action-trigger');
  assert.ok(trigger, 'the more actions button');
  await act(() => { trigger.click(); });
  await until(() => [...dialog.querySelectorAll('[role="menuitem"]')].some((b) => text(b) === label), `the «${label}» action`);
  const item = [...dialog.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].find((b) => text(b) === label)!;
  await act(() => { item.click(); });
};
const listAgain = (box: Element, label: string) =>
  until(async () => { await settle(); await nextFrame(); return !page() && !!box.querySelector('.tk-table') && !tableRow(box, label); }, 'the list without the task');

for (const lang of ['es', 'en'] as const) {
  const words = lang === 'es'
    ? { remove: 'Borrar', removed: 'Tarea borrada. Solo se puede deshacer desde este aviso.' }
    : { remove: 'Delete', removed: 'Task deleted. It can only be undone from this notice.' };

  test(`[${lang}] «${words.remove}» on the task's own page removes it with the list's «Deshacer», which brings it back as it was`, async () => {
    rows = [aTask('task-page-rm-1', 'Apuntada por error', { project: '/proyecto', group: 'today', criteria: '- [ ] Una' })];
    removeAnswer = 'ok';
    const { box, unmount } = await mount(lang);
    try {
      const dialog = await openTask(box, 'Apuntada por error');
      await removeFromPage(dialog, words.remove);
      await until(() => server.to('POST /api/tasks/task-page-rm-1/remove').length === 1, 'the removal on the server');
      await listAgain(box, 'Apuntada por error');
      assert.equal(confirmState.value, null, 'no confirmation: the toast undoes it');
      assert.equal(toast.value?.text, words.removed, 'the same toast the list shows');
      assert.ok(toast.value?.undo, 'with Deshacer');
      await act(async () => { await toast.value!.undo!(); });
      await until(() => server.to('POST /api/tasks/task-page-rm-1/restore').length === 1, 'the restore on the server');
      await until(async () => { await settle(); return !!tableRow(box, 'Apuntada por error'); }, 'the task back in the list');
      const back = rows.find((x) => x.id === 'task-page-rm-1')!;
      assert.equal(back.project, '/proyecto', 'its project as it was');
      assert.equal(back.brief, 'El detalle', 'its brief as it was');
      assert.equal(back.group, 'today', 'its When as it was');
    } finally {
      await unmount();
    }
  });
}

test('a removal the server refuses stays on the page with the reason, and no Deshacer for something not done', async () => {
  rows = [aTask('task-page-rm-2', 'Se queda')];
  removeAnswer = 'fail';
  const { box, unmount } = await mount('es');
  try {
    const dialog = await openTask(box, 'Se queda');
    await removeFromPage(dialog, 'Borrar');
    await until(() => server.to('POST /api/tasks/task-page-rm-2/remove').length === 1, 'the refused removal');
    await until(async () => { await settle(); return !!page()?.querySelector('[role="alert"], .ds-banner'); }, 'the error on the page');
    assert.ok(page(), 'the page stays open');
    assert.equal(toast.value?.undo, undefined, 'no Deshacer');
    assert.ok(rows.some((x) => x.id === 'task-page-rm-2'), 'the task is still there');
  } finally {
    removeAnswer = 'ok';
    await unmount();
  }
});

test('a task another tab already removed leaves the page with nothing to undo', async () => {
  rows = [aTask('task-page-rm-3', 'Ya borrada en otra pestaña')];
  removeAnswer = 'gone';
  const { box, unmount } = await mount('es');
  try {
    const dialog = await openTask(box, 'Ya borrada en otra pestaña');
    await removeFromPage(dialog, 'Borrar');
    await until(() => server.to('POST /api/tasks/task-page-rm-3/remove').length === 1, 'the removal on the server');
    await listAgain(box, 'Ya borrada en otra pestaña');
    assert.equal(toast.value?.undo, undefined, 'nothing to undo');
  } finally {
    removeAnswer = 'ok';
    await unmount();
  }
});
