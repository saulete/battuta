import { test, mock, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { fakeServer, settle, stateOf, EMPTY_STATE_ROUTES } from './web-dom.ts';
import { until } from './until.ts';
import type { ProjectView, RoutineView } from '../src/shared/api.ts';
import type { Entry } from '../web/src/routines.ts';

/**
 * The panel of a project opens its blocks filtered: Entregables leaves with the
 * project chosen, Uso asks for that folder, and Rutinas lists only its own. Made-up data only.
 */
mock.timers.enable({ apis: ['setInterval'] });
const server = fakeServer({
  ...EMPTY_STATE_ROUTES,
  'GET /api/deliverables': { delivered: [], suggested: [], projects: [] },
});
const { appState, routeId, routeQuery } = await import('../web/src/store.ts');
const { projects, sessions } = await import('../web/src/sessions.ts');
const { routinesView, entryProject } = await import('../web/src/routines.ts');
const { cloudView } = await import('../web/src/usage.ts');
const { render, h } = await import('preact');
const { act } = await import('preact/test-utils');
const { DeliverablesScreen } = await import('../web/src/screens/DeliverablesScreen.tsx');
const { Routines } = await import('../web/src/screens/routines/index.ts');
appState.value = stateOf({ lang: 'es' });

const box = document.createElement('div');
document.body.append(box);
const project = (id: string, path: string, name: string): ProjectView => ({ id, path, name, exists: true, hidden: false, starred: false, worktrees: [], transcripts: 1, lastActivity: Date.now() });
const routine = (over: Partial<RoutineView> = {}): RoutineView => ({
  id: 'r1', name: 'resumen', projectPath: '/w', kind: 'ai', schedule: '0 9 * * *', missed: 'once', notify: 'problems',
  paused: false, createdAt: 1, lastCheck: 1, next: null, runs: [], ...over,
});
async function flush() { for (let i = 0; i < 5; i++) await act(async () => { await settle(); }); }
afterEach(async () => {
  await act(async () => { render(null, box); });
  routeId.value = null;
  routeQuery.value = new URLSearchParams();
  projects.value = [];
  sessions.value = [];
  cloudView.value = { routines: [], at: null, error: null, busy: false, incomplete: false };
  routinesView.value = { routines: [], scheduled: [], proposals: [], attention: [] };
  server.calls.length = 0;
});

test('Entregables opens with the project of its address chosen; the rail’s opens with every project', async () => {
  projects.value = [project('p1', '/w/tienda', 'tienda')];
  routeQuery.value = new URLSearchParams({ project: 'p1' });
  await act(async () => { render(h(DeliverablesScreen, {}), box); });
  await until(async () => { await flush(); return server.to('GET /api/deliverables').length > 0 && !!box.querySelector('.ds-chip'); }, 'the tray read and drawn');
  assert.equal(server.to('GET /api/deliverables').at(-1)?.query.get('project'), '/w/tienda', 'the project’s own tray');
  // Its filter says so: the project's chip, and its box ticked in «Filtros».
  assert.deepEqual([...box.querySelectorAll('.ds-chip-label')].map((c) => c.textContent), ['tienda']);
  await act(async () => { box.querySelector<HTMLButtonElement>('.ds-filter-trigger')!.click(); });
  await flush();
  const ticked = [...box.querySelectorAll<HTMLInputElement>('[role="dialog"] input[type="checkbox"]')].filter((i) => i.checked).map((i) => i.closest('label')?.textContent?.trim());
  assert.deepEqual(ticked, ['tienda']);

  await act(async () => { render(null, box); });
  routeQuery.value = new URLSearchParams();
  const before = server.to('GET /api/deliverables').length;
  await act(async () => { render(h(DeliverablesScreen, {}), box); });
  // The tray is read on a timer (0 ms, at least 1 ms in Node): wait for the read, not for a number of turns.
  await until(async () => { await flush(); return server.to('GET /api/deliverables').length > before; }, 'the tray read');
  assert.equal(server.to('GET /api/deliverables').at(-1)?.query.get('project'), null, 'plain Entregables: no project');
});

test('an entry belongs to the folder of its routine, its session or the run’s; a cloud one does not say', () => {
  const e = (x: object) => x as Entry;
  assert.equal(entryProject(e({ cls: 'local', routine: { projectPath: '/w/a' } })), '/w/a');
  assert.equal(entryProject(e({ cls: 'session', session: { projectPath: '/w/b' } })), '/w/b');
  assert.equal(entryProject(e({ cls: 'scheduled', session: { projectPath: '/w/c' } })), '/w/c');
  assert.equal(entryProject(e({ cls: 'scheduled' })), '', 'its session is gone: no folder to say');
  assert.equal(entryProject(e({ cls: 'cloud' })), '', 'the cloud ones do not say their project');
});

test('Rutinas, opened from a project, lists only its routines and says which project it is', async () => {
  projects.value = [project('p1', '/w/tienda', 'tienda'), project('p2', '/w/blog', 'blog')];
  const now = Date.now();
  const view = {
    routines: [
      routine({ id: 'a', name: 'pedidos-del-dia', projectPath: '/w/tienda', next: now + 3_600_000 }),
      routine({ id: 'b', name: 'resumen-semanal', projectPath: '/w/blog', next: now + 3_600_000 }),
    ],
    scheduled: [], proposals: [], attention: [],
  };
  // The screen reads them again when it opens: the answer is the same list.
  server.routes['GET /api/routines'] = view;
  routinesView.value = view;
  // Its id in the address: `#/routines?project=p1`.
  routeQuery.value = new URLSearchParams({ project: 'p1' });
  await act(async () => { render(h(Routines, {}), box); });
  await flush();
  const text = box.textContent ?? '';
  assert.match(text, /pedidos-del-dia/, 'its own');
  assert.doesNotMatch(text, /resumen-semanal/, 'the other project’s stays out');
  // The project filter lives in «Filtros».
  await act(async () => { box.querySelector<HTMLButtonElement>('.ds-filter-trigger')!.click(); });
  await flush();
  const chosen = box.querySelector<HTMLInputElement>('.rt-project-choice input:checked');
  assert.equal(chosen?.value, 'p1', 'the selector says which project, by its id');
});
