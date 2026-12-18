import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fakeServer, settle, stateOf, summaryOf, text, button, EMPTY_STATE_ROUTES, type Call } from './web-dom.ts';
import type { TaskProposalView, TaskView } from '../src/shared/tasks.ts';

/** A task a session proposed, in Te toca: accept it, edit it first, or discard it (spec 6). */
const proposal: TaskProposalView = {
  id: 'tp1', sessionId: 's1', projectPath: '/w/demo', assistant: 'claude-code', createdAt: 1,
  mode: 'create', parentId: null, parentText: null, parentProject: null,
  draft: { text: 'Revisar los precios', brief: 'Con IVA', criteria: '- [ ] Con cifras', why: 'Quedó abierto.' },
};
const task: TaskView = {
  id: 'task-1', text: 'Revisar los precios', group: 'unsorted', stage: 'backlog', done: false, doneAt: null,
  placedAt: 1, createdAt: 1, project: '/w/demo', assistant: 'claude-code', model: null,
  brief: 'Con IVA', criteria: '- [ ] Con cifras', sessionId: null, originSessionId: 's1', createdBySession: true, parentId: null,
  delivery: null, startError: null, session: null, sessionMissing: false, hasHistory: false,
};
const server = fakeServer({
  ...EMPTY_STATE_ROUTES,
  'POST /api/tasks/proposals/tp1/accept': (c: Call) => ({ ...task, text: (c.body as { text: string }).text, brief: (c.body as { brief: string | null }).brief }),
  'POST /api/tasks/proposals/tp1/discard': () => undefined,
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

test('a task proposal says who proposes it and what it asks; Aceptar creates it in Backlog and opens it', async () => {
  let done = 0;
  const { box, unmount } = await mount(proposal, () => { done++; });
  try {
    assert.ok(text(box).includes('revisa-carrito'), text(box));
    assert.ok(text(box).includes('Quedó abierto.'));
    assert.ok(text(box).includes('- [ ] Con cifras'));
    await act(() => { button(box, 'Aceptar').click(); });
    await settle();
    assert.deepEqual(server.to('POST /api/tasks/proposals/tp1/accept').at(-1)!.body, { text: 'Revisar los precios', brief: 'Con IVA', criteria: '- [ ] Con cifras' });
    assert.equal(location.hash, '#/tasks/task-1', 'the task, in the address');
    assert.equal(done, 1);
  } finally { await unmount(); }
});

test('Editar changes the title, brief and criteria before accepting', async () => {
  let done = 0;
  const { box, unmount } = await mount(proposal, () => { done++; });
  try {
    await act(() => { button(box, 'Editar').click(); });
    await settle();
    const inputs = [...box.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>('input[type="text"], textarea')];
    assert.deepEqual(inputs.map((x) => x.value), ['Revisar los precios', 'Con IVA', '- [ ] Con cifras']);
    await act(() => {
      inputs[0]!.value = 'Revisar los precios con IVA';
      inputs[0]!.dispatchEvent(new Event('input', { bubbles: true }));
      inputs[1]!.value = 'Con IVA y descuento';
      inputs[1]!.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await act(() => { button(box, 'Guardar y aceptar').click(); });
    await settle();
    assert.deepEqual(server.to('POST /api/tasks/proposals/tp1/accept').at(-1)!.body, { text: 'Revisar los precios con IVA', brief: 'Con IVA y descuento', criteria: '- [ ] Con cifras' });
    assert.equal(done, 1);
  } finally { await unmount(); }
});

test('Cancelar restores the proposed values: Aceptar never applies what was cancelled', async () => {
  let done = 0;
  const { box, unmount } = await mount(proposal, () => { done++; });
  try {
    await act(() => { button(box, 'Editar').click(); });
    await settle();
    const title = box.querySelector<HTMLInputElement>('input[type="text"]')!;
    await act(() => {
      title.value = 'TEXTO QUE CANCELÉ';
      title.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await act(() => { button(box, 'Cancelar').click(); });
    await settle();
    await act(() => { button(box, 'Aceptar').click(); });
    await settle();
    assert.deepEqual(server.to('POST /api/tasks/proposals/tp1/accept').at(-1)!.body, {
      text: 'Revisar los precios', brief: 'Con IVA', criteria: '- [ ] Con cifras',
    });
    assert.equal(done, 1);
  } finally { await unmount(); }
});

test('Descartar answers the proposal without making a task', async () => {
  let done = 0;
  const { box, unmount } = await mount(proposal, () => { done++; });
  try {
    const accepts = server.to('POST /api/tasks/proposals/tp1/accept').length;
    await act(() => { button(box, 'Descartar').click(); });
    await settle();
    assert.equal(server.to('POST /api/tasks/proposals/tp1/discard').length, 1);
    assert.equal(server.to('POST /api/tasks/proposals/tp1/accept').length, accepts);
    assert.equal(done, 1);
  } finally { await unmount(); }
});
