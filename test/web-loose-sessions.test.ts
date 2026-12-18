import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import { fakeServer, settle, stateOf, summaryOf, text, EMPTY_STATE_ROUTES } from './web-dom.ts';

/**
 * A session whose folder is no project (the home): the control room and Te toca still list it, named by
 * its folder, as any other. Made-up paths only.
 */
mock.timers.enable({ apis: ['setInterval'] });
fakeServer(EMPTY_STATE_ROUTES);
const { appState } = await import('../web/src/store.ts');
const { sessions, projects } = await import('../web/src/sessions.ts');
const { render, h } = await import('preact');
const { act } = await import('preact/test-utils');
const { ControlRoom } = await import('../web/src/components/ControlRoom.tsx');
const { InboxWorkspace } = await import('../web/src/inbox/index.ts');
appState.value = stateOf({ lang: 'es' });
location.hash = '#/your-turn';
const box = document.createElement('div');
document.body.append(box);
async function draw(node: Parameters<typeof render>[0]) {
  await act(async () => { render(node, box); });
  for (let i = 0; i < 4; i++) await act(async () => { await settle(); });
}
const now = Date.now();

test('the control room lists a running session of the home, with its folder\'s name', async () => {
  projects.value = [{ id: 'p1', path: '/w/shop', name: 'Tienda', exists: true, hidden: false, starred: false, worktrees: [], transcripts: 1, lastActivity: 1 }];
  sessions.value = [summaryOf({ id: 'h1', name: 'Ordenar descargas', projectPath: '/w/home/ana', cwd: '/w/home/ana', state: 'running', busySince: now, updatedAt: now })];
  await draw(h(ControlRoom, { project: null, onOpen() {} }));
  assert.ok(text(box).includes('Ordenar descargas'), text(box));
  assert.ok(text(box).includes('ana'), 'named by its folder');
  await act(async () => { render(null, box); });
});

test('Te toca lists a session of the home that finished or asks, with its folder\'s name', async () => {
  sessions.value = [summaryOf({ id: 'h2', name: 'Limpiar la caché', projectPath: '/w/home/ana', cwd: '/w/home/ana', unseen: true, lastTurnOk: true, lastTurnAt: now - 1000, updatedAt: now - 1000, lastText: 'Hecho.' })];
  await draw(h(InboxWorkspace, {}));
  const row = [...box.querySelectorAll('.bt-inbox-turn .ds-row')].find((b) => text(b).includes('Limpiar la caché'));
  assert.ok(row, text(box));
  assert.ok(text(row).includes('ana'), 'named by its folder');
  await act(async () => { render(null, box); });
});
