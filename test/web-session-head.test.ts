import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import { fakeServer, settle, stateOf, summaryOf } from './web-dom.ts';
import { EMPTY_STATE_ROUTES } from './web-dom.ts';
import { MODULES } from '../src/shared/modules.ts';

/**
 * The session's header: «Detalles» has its own icon (ⓘ), apart from the Actividad tab's pulse, so the
 * two never look like the same thing. Made-up sessions only.
 */
mock.timers.enable({ apis: ['setInterval'] });
const server = fakeServer(EMPTY_STATE_ROUTES);
const { appState, t } = await import('../web/src/store.ts');
const { sessions } = await import('../web/src/sessions.ts');
const { render, h } = await import('preact');
const { act } = await import('preact/test-utils');
const { SessionPane } = await import('../web/src/screens/SessionPane.tsx');
const tr = t.value;
const box = document.createElement('div');
document.body.append(box);
const flush = async () => { for (let i = 0; i < 6; i++) await act(async () => { await settle(); }); };

test('«Detalles» is ⓘ, not the Actividad pulse', async () => {
  appState.value = stateOf({ lang: 'es', modules: { profile: 'development', start: 'development', on: MODULES.map((m) => m.id), ask: false } });
  const s = summaryOf({ id: 's1' });
  sessions.value = [s];
  server.routes[`GET /api/sessions/${s.id}`] = { summary: s, items: [], seq: 1 };
  await act(async () => { render(h(SessionPane, { sessionId: s.id, activeWork: null, workTabs: [], splitNarrow: false, onSelectWork: () => {}, onOpenSession: () => {} }), box); });
  await flush();
  const details = box.querySelector<HTMLButtonElement>(`button[aria-label="${tr('inbox.detailsButton')}"]`);
  assert.ok(details, 'the «Detalles» button');
  assert.equal(details.querySelector('svg')?.getAttribute('data-icon'), 'info');
  await act(async () => { render(null, box); });
});

test('the header gives way by its own width: first git into «···», then the tabs fold; nothing measured, nothing folds', async () => {
  const { headFit, CONTEXT_MIN } = await import('../web/src/screens/session-head-fit.ts');
  const base = { tabs: 260, git: 60, gap: 10, context: true };
  const roomFor = (n: number) => n + CONTEXT_MIN + base.gap;
  assert.deepEqual(headFit({ ...base, line: 0 }), { gitInMenu: false, tabsFolded: false }, 'a document with no layout');
  assert.deepEqual(headFit({ ...base, line: roomFor(260 + 10 + 60) }), { gitInMenu: false, tabsFolded: false }, 'room for both');
  assert.deepEqual(headFit({ ...base, line: roomFor(260 + 10 + 60) - 1 }), { gitInMenu: true, tabsFolded: false }, 'git goes first');
  assert.deepEqual(headFit({ ...base, line: roomFor(260) - 1 }), { gitInMenu: true, tabsFolded: true }, 'then the tabs fold');
  assert.deepEqual(headFit({ ...base, git: 0, line: roomFor(260) - 1 }), { gitInMenu: false, tabsFolded: true }, 'no git: only the tabs fold');
  assert.deepEqual(headFit({ ...base, tabs: 0, line: roomFor(60) - 1 }), { gitInMenu: true, tabsFolded: false }, 'a canvas beside: no tabs to fold');
  assert.deepEqual(headFit({ ...base, context: false, line: 260 + 10 + 60 }), { gitInMenu: false, tabsFolded: false }, 'no context: the tools take the whole line');
});
