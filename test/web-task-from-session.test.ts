import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import { fakeServer, settle, stateOf, summaryOf, text, button, EMPTY_STATE_ROUTES, type Call } from './web-dom.ts';
import type { SessionSummary } from '../src/shared/api.ts';
import type { ChatItem } from '../src/shared/chat.ts';
import type { TaskView } from '../src/shared/tasks.ts';

/** «Convertir esta sesión en tarea» (spec 6): the session's ··· opens the task panel with its brief. */
mock.timers.enable({ apis: ['setInterval'] });
const task: TaskView = {
  id: 'task-from-session', text: 'revisa-carrito', group: 'unsorted', stage: 'running', done: false, doneAt: null,
  placedAt: 1, createdAt: 1, project: '/w/demo', assistant: 'claude-code', model: null,
  brief: 'Arregla el carrito', criteria: null, sessionId: 's1', originSessionId: 's1', createdBySession: false, parentId: null,
  delivery: null, startError: null, session: null, sessionMissing: false, hasHistory: true,
};
const server = fakeServer({
  ...EMPTY_STATE_ROUTES,
  'POST /api/tasks/from-session': (c: Call) => ({ ...task, text: (c.body as { text: string }).text, brief: (c.body as { brief: string | null }).brief }),
});
const { appState, go } = await import('../web/src/store.ts');
const { sessions, projects } = await import('../web/src/sessions.ts');
const { render, h } = await import('preact');
const { act } = await import('preact/test-utils');
const { SessionPane } = await import('../web/src/screens/SessionPane.tsx');

const item = (x: Partial<ChatItem> & Pick<ChatItem, 'kind' | 'id'>): ChatItem => ({
  ...x,
  ...(x.kind === 'user' ? { text: 'Arregla el carrito', origin: 'human', pending: false } : {}),
} as ChatItem);
const items: ChatItem[] = [
  item({ kind: 'user', id: 'u1' }),
  { kind: 'assistant', id: 'a1', text: 'Hecho, lo miro.', streaming: false },
];

async function open(s: SessionSummary) {
  const box = document.createElement('div');
  document.body.append(box);
  appState.value = stateOf({ lang: 'es' });
  sessions.value = [s];
  projects.value = [{ id: 'p1', path: s.projectPath, name: 'demo', exists: true, hidden: false, starred: false, worktrees: [], transcripts: 1, lastActivity: 1 }];
  server.routes[`GET /api/sessions/${s.id}`] = { summary: s, items, seq: 1 };
  await act(() => { go('session', s.id); });
  await act(() => { render(h(SessionPane, { sessionId: s.id, activeWork: null, workTabs: [], splitNarrow: false, onSelectWork: () => {}, onOpenSession: () => {} }), box); });
  for (let i = 0; i < 6; i++) await act(async () => { await settle(); });
  return { box, close: async () => { await act(() => { render(null, box); }); box.remove(); } };
}

test('the session’s ··· opens the task panel with its name and last message, its project and agent', async () => {
  const s = summaryOf({ id: 's1', name: 'revisa-carrito', projectPath: '/w/demo', cwd: '/w/demo' });
  const { box, close } = await open(s);
  try {
    await act(() => { box.querySelector<HTMLButtonElement>('.bt-session-more-btn')!.click(); });
    await settle();
    const entry = [...box.querySelectorAll<HTMLElement>('.ds-popover .menu-item')].find((x) => text(x) === 'Convertir esta sesión en tarea');
    assert.ok(entry, [...box.querySelectorAll<HTMLElement>('.ds-popover .menu-item')].map((x) => text(x)).join(' | '));
    await act(() => { entry!.click(); });
    await settle();
    const dialog = document.querySelector('[role="dialog"]')!;
    assert.ok(dialog, 'the task panel is open');
    assert.ok(text(dialog).includes('Proyecto: demo · Asistente: Claude Code'), text(dialog));
    assert.equal(dialog.querySelector<HTMLInputElement>('input[type="text"]')!.value, 'revisa-carrito');
    const areas = [...dialog.querySelectorAll<HTMLTextAreaElement>('textarea')];
    assert.equal(areas[0]!.value, 'Arregla el carrito', 'the brief starts from the last message');
    await act(() => { areas[1]!.value = '- [ ] Con cifras'; areas[1]!.dispatchEvent(new Event('input', { bubbles: true })); });
    await act(() => { button(dialog, 'Guardar tarea').click(); });
    for (let i = 0; i < 4; i++) await act(async () => { await settle(); });
    const call = server.to('POST /api/tasks/from-session').at(-1)!;
    assert.deepEqual(call.body, { sessionId: 's1', text: 'revisa-carrito', brief: 'Arregla el carrito', criteria: '- [ ] Con cifras' });
    assert.equal(location.hash, '#/tasks/task-from-session', 'Tareas opens its panel');
  } finally {
    await close();
  }
});

test('without Tareas, the session’s ··· does not offer it', async () => {
  const s = summaryOf({ id: 's1' });
  const { box, close } = await open(s);
  try {
    appState.value = stateOf({ lang: 'es', modules: { profile: 'development', start: 'development', on: ['sessions'], ask: false } });
    await act(() => { box.querySelector<HTMLButtonElement>('.bt-session-more-btn')!.click(); });
    await settle();
    assert.ok(![...box.querySelectorAll<HTMLElement>('.ds-popover .menu-item')].some((x) => text(x) === 'Convertir esta sesión en tarea'));
  } finally {
    await close();
  }
});
