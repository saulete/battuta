import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { fakeServer, failure, nextFrame, settle, stateOf, summaryOf, text, button, EMPTY_STATE_ROUTES, type Call } from './web-dom.ts';
import type { TaskProposalView, TaskView } from '../src/shared/tasks.ts';

/** A change or a removal a session proposed for a task in Te toca (spec 6). */
const task: TaskView = {
  id: 'task-1', text: 'Revisar los precios', group: 'unsorted', stage: 'backlog', done: false, doneAt: null,
  placedAt: 1, createdAt: 1, project: '/w/demo', assistant: 'claude-code', model: null,
  brief: 'Antes', criteria: '- [ ] Con cifras', sessionId: null, originSessionId: 's1', createdBySession: true, parentId: null,
  delivery: null, startError: null, session: null, sessionMissing: false, hasHistory: false,
};

const update: TaskProposalView = {
  id: 'tu1', mode: 'update', sessionId: 's1', projectPath: '/w/demo', assistant: 'claude-code', createdAt: 1,
  taskId: task.id, taskText: 'Revisar los precios', why: 'Quedó abierto.',
  changes: [
    { field: 'text', before: 'Revisar los precios', after: 'Revisar los precios con IVA' },
    { field: 'brief', before: 'Antes', after: 'Con IVA' },
    { field: 'group', before: 'unsorted', after: 'today' },
  ],
};

const removal: TaskProposalView = {
  id: 'tr1', mode: 'remove', sessionId: 's1', projectPath: '/w/demo', assistant: 'claude-code', createdAt: 1,
  taskId: task.id, taskText: 'Revisar los precios', removal: 'remove', why: 'Ya no hace falta.',
  snapshot: {
    text: task.text, brief: task.brief, criteria: task.criteria,
    project: task.project, group: task.group, stage: task.stage,
  },
};

const subtask: TaskProposalView = {
  id: 'tp-parent', mode: 'create', sessionId: 's1', projectPath: '/w/demo', assistant: 'claude-code', createdAt: 1,
  parentId: 'parent-1', parentText: 'Feature: la tienda', parentProject: '/w/tienda',
  draft: { text: 'Rebanada: el IVA', brief: 'Solo el IVA', criteria: null, why: 'Cabe aquí.' },
};

const server = fakeServer({
  ...EMPTY_STATE_ROUTES,
  'POST /api/tasks/proposals/tu1/accept': (c: Call) => {
    const b = c.body as { text?: string; brief?: string | null; group?: string };
    return { ...task, text: b.text ?? task.text, brief: b.brief ?? task.brief, group: b.group ?? task.group };
  },
  'POST /api/tasks/proposals/tu1/discard': () => undefined,
  'POST /api/tasks/proposals/tr1/accept': () => ({ removed: true, task: null }),
  'POST /api/tasks/proposals/tr1/discard': () => undefined,
});
const { appState, go } = await import('../web/src/store.ts');
const { sessions } = await import('../web/src/sessions.ts');
const { render, h } = await import('preact');
const { act } = await import('preact/test-utils');
const { taskProposals } = await import('../web/src/tasks.ts');
const { TaskProposalDetail } = await import('../web/src/components/TaskProposalDetail.tsx');

async function mount(p: TaskProposalView, onDone: () => void) {
  appState.value = stateOf({ lang: 'es' });
  sessions.value = [summaryOf({ id: 's1', name: 'revisa-carrito' })];
  taskProposals.value = [p];
  history.replaceState(null, '', '#/your-turn');
  const box = document.createElement('div');
  document.body.append(box);
  await act(() => { render(h(TaskProposalDetail, { proposal: p, onDone }), box); });
  await settle();
  return { box, unmount: async () => { await act(() => { render(null, box); }); box.remove(); } };
}

test('an update proposal shows the task, why and the before/after of each field; accept applies the proposed values', async () => {
  let done = 0;
  const { box, unmount } = await mount(update, () => { done++; });
  try {
    const shown = text(box);
    assert.ok(shown.includes('Revisar los precios'), shown);
    assert.ok(shown.includes('Quedó abierto.'), shown);
    assert.ok(shown.includes('Antes') && shown.includes('Después'), shown);
    assert.ok(shown.includes('Con IVA'), shown);
    assert.ok(shown.includes('Hoy'), shown);
    await act(() => { button(box, 'Aceptar').click(); });
    await settle();
    assert.deepEqual(server.to('POST /api/tasks/proposals/tu1/accept').at(-1)!.body, {
      text: 'Revisar los precios con IVA', brief: 'Con IVA', group: 'today',
    });
    assert.equal(location.hash, '#/tasks/task-1', 'the task, in the address');
    assert.equal(done, 1);
  } finally { await unmount(); }
});

test('Editar changes only the proposed fields before accepting an update', async () => {
  let done = 0;
  const { box, unmount } = await mount(update, () => { done++; });
  try {
    await act(() => { button(box, 'Editar').click(); });
    await settle();
    const inputs = [...box.querySelectorAll<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>('input[type="text"], textarea, select')];
    assert.deepEqual(inputs.map((x) => x.value), ['Revisar los precios con IVA', 'Con IVA', 'today']);
    assert.equal(box.querySelector('input[type="text"]')?.id, 'tpp-text-tu1');
    await act(() => {
      const title = box.querySelector<HTMLInputElement>('#tpp-text-tu1')!;
      title.value = 'Revisar los precios con IVA y descuento';
      title.dispatchEvent(new Event('input', { bubbles: true }));
      const brief = box.querySelector<HTMLTextAreaElement>('#tpp-brief-tu1')!;
      brief.value = 'Lo que apruebo';
      brief.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await act(() => { button(box, 'Guardar y aceptar').click(); });
    await settle();
    assert.deepEqual(server.to('POST /api/tasks/proposals/tu1/accept').at(-1)!.body, {
      text: 'Revisar los precios con IVA y descuento', brief: 'Lo que apruebo', group: 'today',
    });
    assert.equal(done, 1);
  } finally { await unmount(); }
});

test('Cancelar restores the proposed values: Aceptar never applies what was cancelled in an update', async () => {
  let done = 0;
  const { box, unmount } = await mount(update, () => { done++; });
  try {
    await act(() => { button(box, 'Editar').click(); });
    await settle();
    const title = box.querySelector<HTMLInputElement>('#tpp-text-tu1')!;
    await act(() => {
      title.value = 'TEXTO QUE CANCELÉ';
      title.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await act(() => { button(box, 'Cancelar').click(); });
    await settle();
    await act(() => { button(box, 'Aceptar').click(); });
    await settle();
    assert.deepEqual(server.to('POST /api/tasks/proposals/tu1/accept').at(-1)!.body, {
      text: 'Revisar los precios con IVA', brief: 'Con IVA', group: 'today',
    });
    assert.equal(done, 1);
  } finally { await unmount(); }
});

test('a task that changed meanwhile says it no longer fits and keeps the proposal waiting', async () => {
  server.routes['POST /api/tasks/proposals/tu1/accept'] = () => failure(409, 'stale', { detail: 'brief' });
  let done = 0;
  const { box, unmount } = await mount(update, () => { done++; });
  try {
    await act(() => { box.querySelector<HTMLButtonElement>('button')!.focus(); });
    await act(() => { button(box, 'Aceptar').click(); });
    await settle();
    assert.ok(text(box).includes('ya no encaja en «Encargo»'), text(box));
    assert.equal(done, 0);
  } finally {
    server.routes['POST /api/tasks/proposals/tu1/accept'] = (c: Call) => {
      const b = c.body as { text?: string; brief?: string | null; group?: string };
      return { ...task, text: b.text ?? task.text, brief: b.brief ?? task.brief, group: b.group ?? task.group };
    };
    await unmount();
  }
});

test('a removal shows the task, why and its mode; accepting removes it and discarding the proposal touches nothing', async () => {
  let done = 0;
  const { box, unmount } = await mount(removal, () => { done++; });
  try {
    const shown = text(box);
    assert.ok(shown.includes('Revisar los precios'), shown);
    assert.ok(shown.includes('Ya no hace falta.'), shown);
    assert.ok(shown.includes('Borrarla'), shown);
    assert.equal(box.querySelectorAll('input, textarea, select').length, 0, 'a removal has no values to edit');
    await act(() => { button(box, 'Aceptar').click(); });
    await settle();
    assert.deepEqual(server.to('POST /api/tasks/proposals/tr1/accept').at(-1)!.body, {});
    assert.equal(done, 1);
    assert.equal(location.hash, '#/your-turn', 'a removal has no task to open');
  } finally { await unmount(); }

  done = 0;
  const second = await mount(removal, () => { done++; });
  try {
    await act(() => { button(second.box, 'Descartar').click(); });
    await settle();
    assert.equal(server.to('POST /api/tasks/proposals/tr1/discard').length, 1);
    assert.equal(server.to('POST /api/tasks/proposals/tr1/accept').length, 1, 'the first accept is still the only one');
    assert.equal(done, 1);
  } finally { await second.unmount(); }
});

test('a proposed subtask names its main task and that task\'s project, not the session\'s', async () => {
  const { box, unmount } = await mount(subtask, () => {});
  try {
    assert.ok(text(box).includes('Feature: la tienda'), text(box));
    assert.ok(text(box).includes('subtarea'), text(box));
    assert.ok(text(box).includes('tienda'), 'the main task\'s project');
    assert.equal(text(box).includes('/w/demo'), false, 'not the session\'s project');
  } finally { await unmount(); }
});

test('the card takes the focus; Escape cancels the form, restores the values and returns the focus', async () => {
  let done = 0;
  const { box, unmount } = await mount(update, () => { done++; });
  try {
    await nextFrame();
    assert.equal(document.activeElement?.id, 'tpp-accept-tu1', 'the primary action takes the focus');
    for (const b of [...box.querySelectorAll('button')]) assert.ok(text(b).length > 0, 'a button with no text');
    await act(() => { button(box, 'Editar').click(); });
    await nextFrame();
    assert.equal(document.activeElement?.id, 'tpp-text-tu1', 'the first proposed field takes the focus');
    const title = box.querySelector<HTMLInputElement>('#tpp-text-tu1')!;
    await act(() => {
      title.value = 'TEXTO QUE CANCELÉ';
      title.dispatchEvent(new Event('input', { bubbles: true }));
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });
    await nextFrame();
    assert.equal(box.querySelector('#tpp-text-tu1'), null, 'the form is closed');
    assert.equal(document.activeElement?.id, 'tpp-edit-tu1', 'the focus goes back to Editar');
    assert.ok(text(box).includes('Revisar los precios con IVA'), 'the values are the proposal\'s again');
    await act(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });
    await nextFrame();
    assert.equal(done, 1, 'Escape on the card closes it');
  } finally { await unmount(); }
});

test('the proposal actions keep a 44 px touch target', async () => {
  const css = await readFile(new URL('../web/src/components/task-proposal.css', import.meta.url), 'utf8');
  assert.match(css, /\.bt-task-proposal-actions \.ds-btn[\s\S]*?min-height:\s*44px/, 'a finger-sized button on a phone');
});

test('the card and the row name the main task\'s project for a subtask', async () => {
  const { taskProposalProject } = await import('../src/shared/tasks.ts');
  assert.equal(taskProposalProject(subtask), '/w/tienda');
  assert.equal(taskProposalProject(update), '/w/demo');
  assert.equal(taskProposalProject({ ...subtask, parentProject: null }), '', 'a main task without a project gives none');
});
