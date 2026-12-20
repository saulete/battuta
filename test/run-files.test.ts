import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runFileTarget } from '../web/src/run-files.ts';
import type { RoutineView, RunView } from '../src/shared/api.ts';

const routine = (projectPath: string, kind: 'ai' | 'script' = 'script') => ({ id: 'r1', name: 'informe', projectPath, kind, schedule: '0 6 * * *', missed: 'once', notify: 'problems', paused: false, createdAt: 0, lastCheck: 0, next: null, runs: [] }) as RoutineView;
const run = (o: Partial<RunView> = {}): RunView => ({ id: 'x', routineId: 'r1', at: 0, status: 'ok', recovered: false, seen: true, ...o });
const projects = [{ id: 'p1', path: '/w/tienda' }];

test('a file a run left opens where it is: its session, the project, or the project through its worktree', () => {
  // A run with AI: in its session's Ficheros, which works in the run's folder.
  assert.deepEqual(runFileTarget(run({ sessionId: 's1', worktree: '/w/tienda/.claude/worktrees/a' }), routine('/w/tienda', 'ai'), 'docs/r.md', ['s1'], projects), { kind: 'session', id: 's1', path: 'docs/r.md' });
  // Its session deleted: through the project, like a script.
  assert.deepEqual(runFileTarget(run({ sessionId: 'gone' }), routine('/w/tienda', 'ai'), 'docs/r.md', [], projects), { kind: 'project', id: 'p1', path: 'docs/r.md' });
  assert.deepEqual(runFileTarget(run(), routine('/w/tienda'), 'informes/i.md', [], projects), { kind: 'project', id: 'p1', path: 'informes/i.md' });
  assert.deepEqual(runFileTarget(run({ worktree: '/w/tienda/.claude/worktrees/informe-1/' }), routine('/w/tienda'), 'salida.txt', [], projects), { kind: 'project', id: 'p1', path: '.claude/worktrees/informe-1/salida.txt' });
});

test('a file that cannot be reached from the project opens nowhere: a monorepo\'s worktree at the repository\'s top, an unknown project or routine', () => {
  // The project is a subfolder of its repository: the run's worktree is at the repository's top.
  const mono = [{ id: 'p2', path: '/w/repo/packages/web' }];
  assert.equal(runFileTarget(run({ worktree: '/w/repo/.claude/worktrees/informe-1/packages/web' }), routine('/w/repo/packages/web'), 'salida.txt', [], mono), null);
  assert.equal(runFileTarget(run(), routine('/w/otro'), 'a.md', [], projects), null);
  assert.equal(runFileTarget(run(), undefined, 'a.md', [], projects), null);
});

test('a run from before the routine moved opens its file in the project it ran in, never the same path in the new one', () => {
  const both = [{ id: 'pa', path: '/w/a' }, { id: 'pb', path: '/w/b' }];
  // Ran in A, the routine now in B: A's file.
  assert.deepEqual(runFileTarget(run({ projectPath: '/w/a' }), routine('/w/b'), 'informes/i.md', [], both), { kind: 'project', id: 'pa', path: 'informes/i.md' });
  // A run made after the move: in B.
  assert.deepEqual(runFileTarget(run({ projectPath: '/w/b' }), routine('/w/b'), 'informes/i.md', [], both), { kind: 'project', id: 'pb', path: 'informes/i.md' });
  // A no longer among the person's projects: it opens nowhere, never in B.
  assert.equal(runFileTarget(run({ projectPath: '/w/a' }), routine('/w/b'), 'informes/i.md', [], [{ id: 'pb', path: '/w/b' }]), null);
  // Its worktree, from A's folder.
  assert.deepEqual(runFileTarget(run({ projectPath: '/w/a', worktree: '/w/a/.battuta-worktrees/i-1' }), routine('/w/b'), 'salida.txt', [], both), { kind: 'project', id: 'pa', path: '.battuta-worktrees/i-1/salida.txt' });
  // Windows paths.
  const win = [{ id: 'pw', path: 'C:\\w\\a' }, { id: 'pv', path: 'C:\\w\\b' }];
  assert.deepEqual(runFileTarget(run({ projectPath: 'C:\\w\\a', worktree: 'C:\\w\\a\\.battuta-worktrees\\i-1' }), routine('C:\\w\\b'), 'salida.txt', [], win)?.id, 'pw');
  // A run from before the field: as before, the routine's project.
  assert.deepEqual(runFileTarget(run(), routine('/w/b'), 'informes/i.md', [], both), { kind: 'project', id: 'pb', path: 'informes/i.md' });
});
