import { test } from 'node:test';
import assert from 'node:assert/strict';
import { button, failure, fakeServer, settle, stateOf, text, EMPTY_STATE_ROUTES } from './web-dom.ts';
import type { ProjectView, RoutineView, SessionSummary } from '../src/shared/api.ts';
import type { TaskView } from '../src/shared/tasks.ts';

/**
 * «Olvidar» on a project of «Quitados» whose folder went away outside Battuta: where it is
 * offered, what its question says and what it does. Made-up projects only.
 */
const server = fakeServer(EMPTY_STATE_ROUTES);
const { appState, t, routeId, route } = await import('../web/src/store.ts');
const { projects, sessions } = await import('../web/src/sessions.ts');
const { routinesView } = await import('../web/src/routines.ts');
const { tasksModel } = await import('../web/src/tasks.ts');
const { toast } = await import('../web/src/toast.ts');
const { render, h } = await import('preact');
const { act } = await import('preact/test-utils');
const { Projects } = await import('../web/src/screens/Projects.tsx');
const { ConfirmDialog } = await import('../web/src/components/ConfirmDialog.tsx');
const tr = t.value;

const gone = (over: Partial<ProjectView> = {}): ProjectView => ({ id: 'g1', path: '/w/tienda-vieja', name: 'tienda-vieja', exists: false, hidden: true, starred: false, worktrees: [], transcripts: 0, lastActivity: 0, ...over });
const task = (id: string, project: string | null) => ({ id, project, stage: 'backlog', text: id }) as TaskView;
const routine = (id: string, projectPath: string, paused: boolean) => ({ id, name: id, projectPath, paused, kind: 'ai', runs: [] }) as unknown as RoutineView;

const box = document.createElement('div');
document.body.append(box);
async function show(list: ProjectView[], o: { tasks?: unknown; routines?: RoutineView[]; sessions?: number } = {}): Promise<void> {
  await act(async () => { render(null, box); });
  appState.value = stateOf({ lang: 'es' });
  route.value = 'projects';
  routeId.value = null;
  toast.value = null;
  tasksModel.value = null;
  projects.value = list;
  sessions.value = Array.from({ length: o.sessions ?? 0 }, (_, i) => ({ id: `s${i}`, projectPath: list[0]!.path, status: 'closed' }) as SessionSummary);
  routinesView.value = { ...routinesView.value, routines: o.routines ?? [] };
  server.routes['GET /api/projects'] = list;
  server.routes['GET /api/projects/forbidden'] = { count: 0, projects: [] };
  server.routes['GET /api/tasks'] = o.tasks ?? { open: [], done: [], doneCount: 0, discarded: [] };
  server.calls.length = 0;
  await act(async () => { render(h('div', {}, h(Projects, {}), h(ConfirmDialog, {})), box); });
  await act(() => settle(20));
  await click(button(box, tr('projects.removedN', { n: list.length })));
}
async function click(el: Element) {
  await act(async () => { (el as HTMLElement).click(); });
  await act(() => settle(30));
}
const row = (i = 0) => box.querySelectorAll('.removed-row')[i]!;
const labels = (r: Element) => Array.from(r.querySelectorAll('button')).map(text);
const dialog = () => box.querySelector('[role=alertdialog]');

test('offered when the folder is missing, not when it cannot be read nor when it is there', async () => {
  await show([gone(), gone({ id: 'g2', path: '/w/nube', name: 'nube', unreadable: true }), gone({ id: 'g3', path: '/w/hay', name: 'hay', exists: true })]);
  assert.deepEqual(labels(row(0)), [tr('projects.forget')]);
  assert.ok(text(row(0)).includes(tr('projects.missing')));
  assert.deepEqual(labels(row(1)), []);
  assert.ok(text(row(1)).includes(tr('projects.unreadable')), 'never «ya no existe» of a folder that could not be read');
  assert.equal(labels(row(2)).includes(tr('projects.forget')), false);
});

test('it asks first: where the folder was, what stays, the open tasks and the active routines; Cancelar does nothing', async () => {
  await show([gone()], {
    sessions: 2,
    tasks: { open: [task('a', '/w/tienda-vieja'), task('b', '/w/tienda-vieja'), task('c', '/w/otra'), task('d', null)], done: [task('e', '/w/tienda-vieja')], doneCount: 1, discarded: [] },
    routines: [routine('r1', '/w/tienda-vieja', false), routine('r2', '/w/tienda-vieja', true), routine('r3', '/w/otra', false)],
  });
  await click(button(row(), tr('projects.forget')));
  const d = text(dialog()!);
  for (const line of [
    tr('projects.forgetTitle', { name: 'tienda-vieja' }), tr('projects.forgetWhere', { path: '/w/tienda-vieja' }), tr('projects.forgetLoses'), tr('projects.forgetKeeps'),
    tr('projects.forgetTasks', { n: 2 }), tr('projects.forgetRoutinesOne'),
  ]) assert.ok(d.includes(line), line);
  await click(button(dialog()!, tr('life.cancel')));
  assert.equal(dialog(), null);
  assert.equal(server.to('POST /api/projects/g1').length, 0);
});

test('with no open task and no active routine it says nothing of them; «Olvidar» sends it and the row goes', async () => {
  await show([gone()], { routines: [routine('r2', '/w/tienda-vieja', true)] });
  await click(button(row(), tr('projects.forget')));
  const d = text(dialog()!);
  assert.equal(dialog()!.querySelectorAll('li').length, 0, d);
  server.routes['POST /api/projects/g1'] = () => { server.routes['GET /api/projects'] = []; return undefined; };
  await click(button(dialog()!, tr('projects.forget')));
  assert.deepEqual(server.to('POST /api/projects/g1').map((c) => c.body), [{ forgotten: true }]);
  assert.equal(box.querySelector('.removed-row'), null);
});

test('the tasks could not be read: it says so, never «none»', async () => {
  await show([gone()], { tasks: () => failure(500, 'boom') });
  await click(button(row(), tr('projects.forget')));
  assert.ok(text(dialog()!).includes(tr('projects.forgetTasksUnknown')));
});

test('the folder came back while it asked: refused, said, and the list read again', async () => {
  await show([gone()]);
  await click(button(row(), tr('projects.forget')));
  server.routes['POST /api/projects/g1'] = () => failure(409, 'not-deleted');
  server.routes['GET /api/projects'] = [gone({ exists: true })];
  await click(button(dialog()!, tr('projects.forget')));
  assert.equal(toast.value?.text, tr('projects.forgetRefused', { name: 'tienda-vieja' }));
  assert.ok(labels(row()).includes(tr('projects.bringBack')), 'its folder is there: «Devolver»');
});
