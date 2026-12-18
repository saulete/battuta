import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import { fakeServer, settle, stateOf, summaryOf, text, EMPTY_STATE_ROUTES } from './web-dom.ts';
import type { ProjectView } from '../src/shared/api.ts';

/**
 * The project page keeps the doors the rail no longer has (spec 7): the closed sessions in
 * its «Sesiones» list and the folded «Automáticas · N» group. Made-up sessions only.
 */
mock.timers.enable({ apis: ['setInterval'] });
fakeServer(EMPTY_STATE_ROUTES);
const { appState, t, route, routeId, tab, routeRest } = await import('../web/src/store.ts');
const { sessions, projects } = await import('../web/src/sessions.ts');
const { render, h } = await import('preact');
const { act } = await import('preact/test-utils');
const { ProjectHome } = await import('../web/src/screens/ProjectHome.tsx');
appState.value = stateOf({ lang: 'es' });
const tr = t.value;
const box = document.createElement('div');
document.body.append(box);
async function flush() { for (let i = 0; i < 6; i++) await act(async () => { await settle(); }); }

test('the project page still shows closed sessions and the automatic group', async () => {
  const now = Date.now();
  const project: ProjectView = { id: 'p1', path: '/w/p', name: 'tienda', exists: true, hidden: false, starred: true, worktrees: [], transcripts: 1, lastActivity: now };
  projects.value = [project];
  sessions.value = [
    summaryOf({ id: 'closed1', name: 'cerrada', projectPath: '/w/p', status: 'closed', state: 'closed', closedAt: now - 1000, updatedAt: now - 1000 }),
    summaryOf({ id: 'run1', name: 'ejecucion', projectPath: '/w/p', origin: 'routine', status: 'open' }),
  ];
  route.value = 'project';
  routeId.value = 'p1';
  tab.value = 'chat';
  routeRest.value = '';
  await act(async () => { render(h(ProjectHome, {}), box); });
  await flush();
  const page = text(box);
  assert.match(page, /cerrada/, 'the closed one is listed');
  assert.match(page, new RegExp(tr('rail.automaticN', { n: 1 })), 'the automatic group has its door');
});
