import { test } from 'node:test';
import assert from 'node:assert/strict';
import { filterByWhen, inStage, neighbourInStage, stageMoves } from '../web/src/screens/task-board.ts';
import type { TaskView } from '../src/shared/tasks.ts';

const task = (over: Partial<TaskView>): TaskView => ({
  id: over.id ?? 'task-1', text: over.text ?? 'Una tarea', group: over.group ?? 'unsorted',
  stage: over.stage ?? 'backlog', done: over.stage === 'done', doneAt: null, placedAt: 1, createdAt: 1,
  project: null, assistant: null, model: null, brief: null, criteria: null, sessionId: null, originSessionId: null, createdBySession: false, parentId: null,
  delivery: null, startError: null, session: null, sessionMissing: false, hasHistory: false,
  ...over,
});

test('the board filters by «Cuándo» without making it a set of columns', () => {
  const rows = [
    task({ id: 'a', group: 'today', stage: 'backlog' }),
    task({ id: 'b', group: 'next', stage: 'backlog' }),
    task({ id: 'c', group: 'today', stage: 'review' }),
  ];
  assert.deepEqual(filterByWhen(rows, 'all').map((x) => x.id), ['a', 'b', 'c']);
  assert.deepEqual(filterByWhen(rows, 'today').map((x) => x.id), ['a', 'c']);
  assert.deepEqual(inStage(rows, 'backlog', 'today').map((x) => x.id), ['a']);
  assert.deepEqual(inStage(rows, 'review', 'today').map((x) => x.id), ['c']);
  assert.deepEqual(inStage(rows, 'backlog', 'someday'), []);
});

test('the card offers only moves the panel already has, and a failed turn offers none', () => {
  assert.deepEqual(stageMoves(task({ stage: 'backlog' })), [{ to: 'done', via: 'done' }]);
  assert.deepEqual(stageMoves(task({ stage: 'running', session: { id: 's', state: 'running', status: 'open', lastTurnOk: null, cwd: '/p', projectPath: '/p', assistant: 'claude-code', asks: 0, startError: null } })), [{ to: 'done', via: 'done' }, { to: 'review', via: 'deliver' }]);
  assert.deepEqual(stageMoves(task({ stage: 'running', session: { id: 's', state: 'idle', status: 'open', lastTurnOk: false, cwd: '/p', projectPath: '/p', assistant: 'claude-code', asks: 0, startError: null } })), [{ to: 'done', via: 'done' }]);
  assert.deepEqual(stageMoves(task({ stage: 'review' })), [{ to: 'done', via: 'accept' }, { to: 'done', via: 'done' }]);
  assert.deepEqual(stageMoves(task({ stage: 'done' })), [{ to: 'backlog', via: 'undo' }]);
  assert.deepEqual(stageMoves(task({ stage: 'discarded' })), [{ to: 'backlog', via: 'reopen' }]);
  assert.deepEqual(stageMoves(task({ stage: 'waiting' })), [{ to: 'done', via: 'done' }]);
});

test('a feature moves as a container: Backlog to Hecha, and back; it never starts a session', () => {
  assert.deepEqual(stageMoves(task({ stage: 'backlog', isParent: true })), [{ to: 'done', via: 'done' }]);
  assert.deepEqual(stageMoves(task({ stage: 'done', isParent: true })), [{ to: 'backlog', via: 'undo' }]);
  assert.deepEqual(stageMoves(task({ stage: 'review', isParent: true })), []);
  assert.deepEqual(stageMoves(task({ stage: 'running', isParent: true })), []);
});

test('the focus goes to the next card of the same column, with the filter applied', () => {
  const rows = [
    task({ id: 'a', group: 'today' }),
    task({ id: 'b', group: 'next' }),
    task({ id: 'c', group: 'today' }),
  ];
  assert.equal(neighbourInStage(rows, rows[1]!, 'all')?.id, 'c');
  assert.equal(neighbourInStage(rows, rows[2]!, 'all')?.id, 'b');
  assert.equal(neighbourInStage(rows, rows[2]!, 'today')?.id, 'a');
  assert.equal(neighbourInStage(rows, rows[2]!, 'someday'), null);
});
