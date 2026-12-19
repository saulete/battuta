import './web-dom.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fakeServer, stateOf, EMPTY_STATE_ROUTES } from './web-dom.ts';
import type { ProjectView, RoutineView, RunView } from '../src/shared/api.ts';

/**
 * «Arreglarla» on a script that did not start because its file is outside its project
 * (`outside-code`, spec 6): the message to the fix session says it may move the routine to the
 * project its file is in, by that project's path when Battuta has it, and generically when not.
 */
fakeServer({ ...EMPTY_STATE_ROUTES });
const { appState, t } = await import('../web/src/store.ts');
const { projects } = await import('../web/src/sessions.ts');
const { fixMessage } = await import('../web/src/run-fix.ts');
appState.value = stateOf({ lang: 'es' });

const project = (path: string, name: string) => ({ id: name, path, name, exists: true, hidden: false, starred: false, worktrees: [], transcripts: 0, lastActivity: 0 }) as unknown as ProjectView;
const routine = { id: 'r1', name: 'informe', projectPath: '/w/a', kind: 'script', command: ['node', '/w/b/tools/x.mjs'], schedule: '0 9 * * *', missed: 'once', notify: 'files', paused: false, createdAt: 1, lastCheck: 1, next: null, runs: [] } as unknown as RoutineView;
const run = { id: 'run1', routineId: 'r1', at: Date.now(), status: 'failed', error: 'outside-code', recovered: false, seen: false, files: [] } as unknown as RunView;

test('outside-code: the message names the project its file is in and the projectPath to move it with', () => {
  projects.value = [project('/w/a', 'a'), project('/w/b', 'b')];
  const text = fixMessage(run, routine, '');
  assert.ok(text.includes(t.value('routines.fix.outsideMove', { project: 'b', path: '/w/b' })), text);
});

test('outside-code with the file in no project of Battuta: the general hint; another failure: none', () => {
  projects.value = [project('/w/a', 'a')];
  assert.ok(fixMessage(run, routine, '').includes(t.value('routines.fix.outsideCode')));
  const other = fixMessage({ ...run, error: 'code-changed' } as RunView, routine, '');
  assert.ok(!other.includes('projectPath'));
});
