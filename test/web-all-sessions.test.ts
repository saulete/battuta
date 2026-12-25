import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { fakeServer, settle, stateOf, summaryOf, EMPTY_STATE_ROUTES } from './web-dom.ts';
import type { ProjectView } from '../src/shared/api.ts';
import type { WorktreeView } from '../web/src/api.ts';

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
  const names = () => [...box.querySelectorAll('.bt-sl-row .ds-row-title')].map((x) => x.textContent);
  assert.deepEqual(names(), ['checkout', 'precios', 'informe-semanal'], 'every state, newest activity first');
  assert.match(box.textContent ?? '', new RegExp(tr('projects.allTitle', { n: 3 })));
  // «Cerradas»: only the closed one.
  const closedTab = [...box.querySelectorAll('[role="radiogroup"] button')].find((b) => (b.textContent ?? '').startsWith('Cerradas'))!;
  await act(async () => { (closedTab as HTMLButtonElement).click(); });
  assert.deepEqual(names(), ['precios']);
  // Search inside the filter's list.
  await act(async () => { (box.querySelector('[role="radiogroup"] button') as HTMLButtonElement).click(); });
  const input = box.querySelector<HTMLInputElement>('input[type="search"]')!;
  await act(async () => { input.value = 'informe'; input.dispatchEvent(new Event('input', { bubbles: true })); });
  assert.deepEqual(names(), ['informe-semanal']);
});

test('the same list as every project\'s: the row\'s buttons, its box, and what is known of its worktree; no project', async () => {
  const wts = [{ path: '/w/p/.battuta-worktrees/x', branch: 'battuta/x', clean: false, merged: true, ahead: 0, changed: 1, parked: false }] as WorktreeView[];
  const list = [summaryOf({ id: 'a', name: 'abierta', projectPath: '/w/p', cwd: '/w/p/.battuta-worktrees/x', lastTurnAt: 9 }), summaryOf({ id: 'b', name: 'cerrada', projectPath: '/w/p', cwd: '/w/p', status: 'closed' })];
  await act(async () => { render(h(AllSessionsView, { p: project, list, worktrees: wts, onBack: () => {} }), box); });
  await flush();
  const rows = [...box.querySelectorAll('.bt-sl-row')];
  assert.deepEqual(rows.map((r) => [...r.querySelectorAll('.bt-sl-actions button')].map((b) => b.textContent)), [['Cerrar', 'Archivar', 'Borrar'], ['Retomar', 'Archivar', 'Borrar']]);
  assert.equal(box.querySelectorAll('.bt-sl-row input[type="checkbox"]').length, 2);
  assert.match(rows[0]!.textContent ?? '', /con cambios sin juntar/, 'an open one too: the project already asked for its worktrees');
  assert.doesNotMatch(rows[0]!.textContent ?? '', /tienda/, 'its project is the page');
  assert.equal(box.querySelector('.bt-sl-place'), null);
});
