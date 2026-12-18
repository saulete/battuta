import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { fakeServer, settle, stateOf, summaryOf, text, EMPTY_STATE_ROUTES } from './web-dom.ts';

/**
 * The cap on a coordinator (spec 6) in `DetailsDrawer`, the drawer the redesign put in place of
 * the narrow context panel: the counter stays in sight beside the session tree — also when it has
 * no answerers — so «Seguir» is explained. The old bar and its «reached» warning went with the
 * panel's tree; the counter is what the drawer keeps.
 */
const server = fakeServer({
  ...EMPTY_STATE_ROUTES,
  'GET /api/sessions/*/context': { context: null },
});
const { appState, t } = await import('../web/src/store.ts');
const { render, h } = await import('preact');
const { act } = await import('preact/test-utils');
const { DetailsDrawer } = await import('../web/src/shell/DetailsDrawer.tsx');
const { coordinatorCap } = await import('../web/src/coordinator-cap.ts');
const { sessions } = await import('../web/src/sessions.ts');

const box = document.createElement('div');
document.body.append(box);
async function flush() { for (let i = 0; i < 4; i++) await act(async () => { await settle(); }); }
afterEach(async () => {
  await act(async () => { render(null, box); });
  server.calls.length = 0;
  sessions.value = [];
  coordinatorCap.value = {};
});

const capCounter = () => box.querySelector('.bt-tree-list > .ds-meta.ds-num');

test('the cap\'s counter sits on a line of its own beside the session tree, with the sessions', async () => {
  appState.value = stateOf({ lang: 'es' });
  coordinatorCap.value = { c1: { sent: 4, max: 40, reached: false } };
  const s = summaryOf({ id: 'c1', name: 'Coordinador', state: 'running' });
  sessions.value = [s, summaryOf({ id: 'c1-kid', name: 'Responde', parentId: 'c1', state: 'running' })];
  await act(async () => {
    render(h(DetailsDrawer, { session: s, open: true, onClose: () => {} }), box);
  });
  await flush();

  const line = capCounter();
  assert.ok(line, 'the cap has a line of its own');
  assert.equal(text(line), t.value('cap.counter', { n: 4, max: 40 }), '4 de 40');
  assert.equal(line!.closest('.ds-row'), null, 'a line of its own, not part of a session row');
  assert.match(text(box.querySelector('.bt-tree-list')), /Coordinador/, 'with the session on screen');
  assert.match(text(box.querySelector('.bt-tree-list')), /Responde/, 'and its answerer');
});

test('the counter stays in sight even when no session answers to it', async () => {
  appState.value = stateOf({ lang: 'es' });
  coordinatorCap.value = { c2: { sent: 40, max: 40, reached: true } };
  const s = summaryOf({ id: 'c2', name: 'Coordinador', state: 'idle' });
  sessions.value = [s];
  await act(async () => {
    render(h(DetailsDrawer, { session: s, open: true, onClose: () => {} }), box);
  });
  await flush();

  const line = capCounter();
  assert.ok(line, 'the counter stays in sight: without it the «Seguir» would be unexplained');
  assert.equal(text(line), t.value('cap.counter', { n: 40, max: 40 }), '40 de 40');
  assert.equal(box.querySelectorAll('.bt-tree-list .ds-row').length, 1, 'only the session on screen');
});
