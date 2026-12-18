import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { fakeServer, settle, stateOf, summaryOf, EMPTY_STATE_ROUTES } from './web-dom.ts';
import type { ProjectView } from '../src/shared/api.ts';

/**
 * «Todas las sesiones» of a project: every session, whatever its state, with a search
 * box and a filter; newest activity first. Made-up sessions only.
 */
const server = fakeServer(EMPTY_STATE_ROUTES);
const { appState, t } = await import('../web/src/store.ts');
const { render, h } = await import('preact');
const { act } = await import('preact/test-utils');
const { AllSessionsView } = await import('../web/src/components/ProjectSessions.tsx');
appState.value = stateOf({ lang: 'es' });
const tr = t.value;

const box = document.createElement('div');
document.body.append(box);
async function flush() { for (let i = 0; i < 4; i++) await act(async () => { await settle(); }); }
afterEach(async () => { await act(async () => { render(null, box); }); server.calls.length = 0; });

const project: ProjectView = { id: 'p1', path: '/w/p', name: 'tienda', exists: true, hidden: false, starred: false, worktrees: [], transcripts: 0, lastActivity: 1 } as ProjectView;
const sessions = [
  summaryOf({ id: 's1', name: 'checkout', status: 'open', state: 'idle', lastTurnAt: 300, updatedAt: 300, lastText: '**listo**' }),
  summaryOf({ id: 's2', name: 'precios', status: 'closed', state: 'closed', closedAt: 100, lastTurnAt: 200, updatedAt: 200 }),
  summaryOf({ id: 's3', name: 'informe-semanal', status: 'archived', state: 'closed', closedAt: 50, lastTurnAt: 50, updatedAt: 50 }),
];

test('all of them, newest first, and the filter narrows by state', async () => {
  await act(async () => { render(h(AllSessionsView, { p: project, list: sessions, onBack: () => {} }), box); });
  await flush();
  const names = () => [...box.querySelectorAll('.ps-name')].map((x) => x.textContent);
  assert.deepEqual(names(), ['checkout', 'precios', 'informe-semanal'], 'every state, newest activity first');
  assert.match(box.textContent ?? '', new RegExp(tr('projects.allTitle', { n: 3 })));
  // «Cerradas»: only the closed one.
  const closedTab = [...box.querySelectorAll('[role="radiogroup"] button')].find((b) => (b.textContent ?? '').startsWith('Cerradas'))!;
  await act(async () => { (closedTab as HTMLButtonElement).click(); });
  assert.deepEqual(names(), ['precios']);
  // Search inside the filter's list.
  await act(async () => { (box.querySelector('[role="radiogroup"] button') as HTMLButtonElement).click(); });
  const input = box.querySelector<HTMLInputElement>('.projects-search')!;
  await act(async () => { input.value = 'informe'; input.dispatchEvent(new Event('input', { bubbles: true })); });
  assert.deepEqual(names(), ['informe-semanal']);
});
