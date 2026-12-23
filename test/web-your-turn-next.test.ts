import { test, afterEach, beforeEach, mock } from 'node:test';
import assert from 'node:assert/strict';
import { button, fakeServer, nextFrame, settle, stateOf, summaryOf, text, EMPTY_STATE_ROUTES } from './web-dom.ts';
import { MODULES } from '../src/shared/modules.ts';
import type { SessionSummary } from '../src/shared/api.ts';
import type { TaskProposalView } from '../src/shared/tasks.ts';

/**
 * Answering in Te toca opens the next one that waits; «Hoy», when none is left. Never two answers by
 * mistake: the focus starts at the title, and for a moment neither a key nor a second click answers.
 * Made-up sessions only.
 */
mock.timers.enable({ apis: ['setInterval'] });
const NOW = 1_700_000_000_000;
let clock = NOW;
mock.method(Date, 'now', () => clock);
const server = fakeServer({ ...EMPTY_STATE_ROUTES, 'POST /api/sessions/*': () => ({ before: 1, unanswered: null }) });
const { appState, now, route, routeId, routeQuery, t } = await import('../web/src/store.ts');
const { projects, sessions, sessionsLoaded } = await import('../web/src/sessions.ts');
const { taskProposals } = await import('../web/src/tasks.ts');
const { InboxWorkspace } = await import('../web/src/inbox/index.ts');
const { render, h } = await import('preact');
const { act } = await import('preact/test-utils');
const tr = t.value;
let box: HTMLElement;
const flush = async () => { for (let i = 0; i < 4; i++) await act(async () => { await settle(); }); await nextFrame(); };

// Each test's requests have their own ids: a request answered is not sent twice, by design (AskCard's `inFlight`).
let round = 0;
const asking = (id: string, name: string, at: number, ask: Record<string, unknown> = {}): SessionSummary => summaryOf({
  id, name, projectPath: '/w/demo', state: 'requires_action', updatedAt: NOW - at,
  asks: [{ id: `${id}-ask-${round}`, ask: 'permission', toolName: 'Bash', input: { command: `npm run ${id}` }, rule: null, acceptEdits: false, createdAt: NOW - at, ...ask } as never],
});
const question = (id: string, name: string, at: number) => asking(id, name, at, {
  ask: 'question', toolName: 'AskUserQuestion',
  input: { questions: [{ question: '¿Qué hago?', multiSelect: true, options: [{ label: 'Sí' }, { label: 'No' }] }] },
});
const answers = (id: string) => server.to(`POST /api/sessions/${id}/asks/${id}-ask-${round}`).length;
const sheet = () => box.querySelector<HTMLElement>('.bt-inbox-sheet');
const title = () => box.querySelector<HTMLElement>('.bt-inbox-sheet .ds-sheet-title');
const openRow = async (has: string) => {
  const row = [...box.querySelectorAll<HTMLElement>('[data-turn-key]')].find((b) => text(b).includes(has));
  assert.ok(row, `the row «${has}»`);
  await act(async () => { row.click(); });
  await flush();
};
const allow = async () => { await act(async () => { button(sheet()!, tr('ask.allowOnce')).click(); }); await flush(); };
const key = async (k: string) => { await act(async () => { window.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true })); }); await flush(); };
const show = async () => { await act(async () => { render(h(InboxWorkspace, {}), box); }); await flush(); };

beforeEach(() => {
  round++;
  clock = NOW;
  now.value = NOW;
  server.calls.length = 0;
  box = document.createElement('div');
  document.body.append(box);
  projects.value = [{ id: 'p1', path: '/w/demo', name: 'demo', exists: true, hidden: false, starred: false, worktrees: [], transcripts: 0, lastActivity: NOW }];
  sessionsLoaded.value = true;
  taskProposals.value = [];
  sessions.value = [asking('uno', 'Permiso Uno', 90_000), asking('dos', 'Permiso Dos', 60_000), asking('tres', 'Permiso Tres', 30_000)];
  location.hash = '#/your-turn';
  route.value = 'your-turn';
  routeId.value = null;
  routeQuery.value = new URLSearchParams();
  const base = stateOf({ lang: 'es', modules: { profile: 'office', start: 'office', on: MODULES.map((m) => m.id), ask: false } });
  appState.value = { ...base, ui: { ...base.ui, keys: { letters: true } } } as never;
});
afterEach(async () => { await act(async () => { render(null, box); }); box.remove(); });

test('answered, the next one that waits opens at its title; after the last, «Hoy»', async () => {
  await show();
  const order = [...box.querySelectorAll<HTMLElement>('[data-turn-group="waiting"] [data-turn-key], [data-turn-key]')].map((r) => /Permiso (Uno|Dos|Tres)/.exec(text(r))?.[0]).filter((x, i, all) => x && all.indexOf(x) === i) as string[];
  assert.equal(order.length, 3);
  const idOf = (name: string) => sessions.value.find((s) => s.name === name)?.id ?? '';
  // From the second: the one after it, then round to the one left behind.
  const ids = [order[1]!, order[2]!, order[0]!].map((n) => [n, idOf(n)] as const);
  await openRow(ids[0]![0]);
  await allow();
  assert.equal(answers(ids[0]![1]), 1);
  assert.match(text(title()), new RegExp(ids[1]![0]));
  assert.equal(document.activeElement, title(), 'the focus is on the title, not on «Permitir»');
  assert.equal(answers(ids[1]![1]), 0);
  // Its row may still be there for a moment: it is not offered again.
  clock += 5_000;
  await allow();
  assert.match(text(title()), new RegExp(ids[2]![0]));
  sessions.value = sessions.value.filter((s) => s.id === ids[2]![1]);
  await flush();
  clock += 5_000;
  await allow();
  assert.equal(sheet(), null, 'none left');
  assert.ok(box.querySelector('.bt-today'), '«Hoy»');
});

test('right after the change neither A, D nor a second click answers the new one; a moment later they do', async () => {
  await show();
  await openRow('Permiso Uno');
  await key('a');
  assert.equal(answers('uno'), 1, 'A answers and goes on too');
  const next = /Permiso (Dos|Tres)/.exec(text(title()))?.[1]?.toLowerCase();
  assert.ok(next, text(title()));
  await key('a');
  await key('d');
  await allow();
  assert.equal(answers(next), 0, 'nothing sent by mistake');
  clock += 2_000;
  await key('a');
  assert.equal(answers(next), 1);
});

test('a row the person opens right after answers at once', async () => {
  await show();
  await openRow('Permiso Uno');
  await allow();
  await openRow('Permiso Tres');
  await allow();
  assert.equal(answers('tres'), 1);
});

test('what was picked in one question never travels to the next', async () => {
  sessions.value = [question('uno', 'Permiso Uno', 90_000), question('dos', 'Permiso Dos', 60_000)];
  await show();
  await openRow('Permiso Uno');
  await act(async () => { box.querySelector<HTMLElement>('.bt-inbox-sheet [data-key="1"]')!.click(); });
  await flush();
  await act(async () => { button(sheet()!, tr('ask.send')).click(); });
  await flush();
  assert.equal(answers('uno'), 1);
  assert.match(text(title()), /Permiso Dos/);
  assert.equal(box.querySelectorAll('.bt-inbox-sheet [aria-checked="true"], .bt-inbox-sheet [aria-pressed="true"], .bt-inbox-sheet .on').length, 0);
});

test('a task proposal that comes next does not take the focus to «Aceptar» on its own', async () => {
  sessions.value = [asking('uno', 'Permiso Uno', 1_000)];
  taskProposals.value = [{
    id: 'p1', mode: 'update', sessionId: 's-x', projectPath: '/w/demo', assistant: 'claude-code', createdAt: NOW - 20_000,
    taskId: 'task-p1', taskText: 'Revisar los precios', why: 'Quedó abierto.', changes: [{ field: 'text', before: 'a', after: 'b' }],
  } satisfies TaskProposalView];
  await show();
  await openRow('Permiso Uno');
  await allow();
  assert.ok(document.getElementById('tpp-accept-p1'), 'the proposal is open');
  assert.equal(document.activeElement, title());
  // Esc leaves it undecided: back to the list, never on to another one.
  sessions.value = [asking('otro', 'Permiso Otro', 500)];
  await flush();
  await key('Escape');
  assert.equal(sheet(), null);
});

test('«Listo» on something to see goes back to «Hoy», as before', async () => {
  sessions.value = [...sessions.value, summaryOf({ id: 'fin', name: 'Acabada', projectPath: '/w/demo', unseen: true, lastTurnOk: true, lastTurnAt: NOW - 5_000, lastText: 'Hecho' })];
  await show();
  await openRow('Acabada');
  await act(async () => { button(sheet()!, tr('card.done')).click(); });
  await flush();
  assert.equal(sheet(), null);
});

test('on a phone too, with the way back to the list always there', async () => {
  const before = window.matchMedia;
  window.matchMedia = ((q: string) => ({ matches: q.includes('max-width'), media: q, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} })) as never;
  try {
    await show();
    await openRow('Permiso Uno');
    await allow();
    assert.match(text(title()), /Permiso (Dos|Tres)/);
    // At once: going back is never held.
    await act(async () => { box.querySelector<HTMLElement>('.bt-inbox-sheet-back')!.click(); });
    await flush();
    assert.equal(sheet(), null);
  } finally {
    window.matchMedia = before;
  }
});
