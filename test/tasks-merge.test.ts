import { test } from 'node:test';
import assert from 'node:assert/strict';
import { TaskService } from '../src/core/tasks/service.ts';
import type { TaskRunner } from '../src/core/tasks/runner.ts';
import type { TaskStore } from '../src/core/tasks/store.ts';
import type { WorktreeView } from '../src/core/worktrees.ts';
import { taskWorktreeKey, taskWorktreeName, taskWorktreeOf, type TaskView } from '../src/shared/tasks.ts';
import { ANA, loopStore } from './tasks-helpers.ts';

const tree = (over: Partial<WorktreeView> = {}): WorktreeView => ({
  path: '/proyecto/.battuta-worktrees/rebanada-12345678',
  repo: '/proyecto', branch: 'rebanada', locked: false, clean: true, merged: false, parked: false,
  owner: 'ours', doubt: null, stoppedSince: 1, trashedUntil: null, canMergeHere: true,
  mainProtected: false, changed: 0, ahead: 1, mergeBlock: null, session: null, mainDirty: 0, stashes: 0,
  ...over,
});

function serviceFor(store: TaskStore, runner: TaskRunner, o: {
  worktrees?: () => Promise<WorktreeView[]>;
  mergeWorktree?: (repo: string, path: string) => Promise<{ status: number; body: { ok: true; push: null } | { error: string; detail?: string } }>;
}): TaskService {
  return new TaskService({
    store, runner, person: ANA, projectAllowed: async (ref) => ref,
    ...(o.worktrees || o.mergeWorktree
      ? { merge: { worktrees: o.worktrees ?? null, mergeWorktree: o.mergeWorktree ?? null } }
      : {}),
  });
}

async function runningTask() {
  const w = await loopStore();
  const task = await w.svc.add('Prepara el informe', { project: '/proyecto' });
  const started = await w.svc.start(task.id, { project: '/proyecto' });
  const session = w.runner.sessions.get(started.sessionId!)!;
  Object.assign(session, { cwd: tree().path, worktree: 'rebanada-12345678' });
  return { ...w, task, sid: started.sessionId! };
}

test('a task merges through the one path and leaves the person\'s event', async () => {
  const r = await runningTask();
  const calls: { repo: string; path: string }[] = [];
  const svc = serviceFor(r.store, r.runner, {
    worktrees: async () => [tree()],
    mergeWorktree: async (repo, path) => { calls.push({ repo, path }); return { status: 200, body: { ok: true, push: null } }; },
  });
  try {
    const out = await svc.merge(r.task.id, { kind: 'person', id: ANA.id });
    assert.equal(out.status, 200);
    assert.deepEqual(calls, [{ repo: '/proyecto', path: tree().path }]);
    const detail = await svc.detail(r.task.id);
    const event = detail.events.find((e) => e.action === 'merged');
    assert.equal(event?.actor.kind, 'person');
    assert.equal(event?.note, 'rebanada');
    assert.equal(detail.events.some((e) => e.action === 'merge-failed'), false);
  } finally { await r.close(); }
});

test('a failed merge leaves merge-failed with its reason; a session cannot ask for one', async () => {
  const r = await runningTask();
  const svc = serviceFor(r.store, r.runner, {
    worktrees: async () => [tree()],
    mergeWorktree: async () => ({ status: 409, body: { error: 'git', detail: 'conflicts' } }),
  });
  try {
    const out = await svc.merge(r.task.id, { kind: 'person', id: ANA.id });
    assert.equal(out.status, 409);
    const event = (await svc.detail(r.task.id)).events.find((e) => e.action === 'merge-failed');
    assert.equal(event?.actor.kind, 'person');
    assert.equal(event?.note, 'conflicts');
    const before = (await svc.detail(r.task.id)).events.length;
    await assert.rejects(
      svc.merge(r.task.id, { kind: 'session', id: r.sid, for: ANA.id }),
      (e: unknown) => (e as { code?: string }).code === 'forbidden',
    );
    assert.equal((await svc.detail(r.task.id)).events.length, before, 'a session writes no event');
  } finally { await r.close(); }
});

test('without a real merge the history gets no merge event', async () => {
  const r = await runningTask();
  const svc = serviceFor(r.store, r.runner, {
    worktrees: async () => [tree()],
    mergeWorktree: async () => { throw new Error('merge could not run'); },
  });
  try {
    await assert.rejects(svc.merge(r.task.id, { kind: 'person', id: ANA.id }));
    const actions = (await svc.detail(r.task.id)).events.map((e) => e.action);
    assert.equal(actions.includes('merged'), false);
    assert.equal(actions.includes('merge-failed'), false);
  } finally { await r.close(); }
});

test('a session whose worktree is another tool\'s is never merged: not-found and no event', async () => {
  const r = await runningTask();
  const foreign = tree({ path: '/otro/rebanada-12345678', owner: 'foreign' });
  Object.assign(r.runner.sessions.get(r.sid)!, { cwd: foreign.path, worktree: null });
  const calls: string[] = [];
  const svc = serviceFor(r.store, r.runner, {
    worktrees: async () => [foreign],
    mergeWorktree: async (_repo, path) => { calls.push(path); return { status: 200, body: { ok: true, push: null } }; },
  });
  try {
    await assert.rejects(
      svc.merge(r.task.id, { kind: 'person', id: ANA.id }),
      (e: unknown) => (e as { code?: string }).code === 'not-found',
    );
    assert.deepEqual(calls, [], 'the foreign worktree is never merged');
    const actions = (await svc.detail(r.task.id)).events.map((e) => e.action);
    assert.equal(actions.includes('merged'), false);
    assert.equal(actions.includes('merge-failed'), false);
  } finally { await r.close(); }
});

test('the session path picks the Battuta worktree with that name, not another tool\'s', async () => {
  const r = await runningTask();
  const foreign = tree({ path: '/otro/rebanada-12345678', owner: 'foreign' });
  const ours = tree();
  const calls: string[] = [];
  const svc = serviceFor(r.store, r.runner, {
    worktrees: async () => [foreign, ours],
    mergeWorktree: async (_repo, path) => { calls.push(path); return { status: 200, body: { ok: true, push: null } }; },
  });
  try {
    const out = await svc.merge(r.task.id, { kind: 'person', id: ANA.id });
    assert.equal(out.status, 200);
    assert.deepEqual(calls, [ours.path], 'Battuta\'s, even when the other one comes first');
  } finally { await r.close(); }
});

test('a second press on an already merged worktree answers ok with no new merge and no new event', async () => {
  const r = await runningTask();
  const w = tree();
  let attempts = 0;
  const svc = serviceFor(r.store, r.runner, {
    worktrees: async () => [w],
    mergeWorktree: async () => { attempts++; w.merged = true; return { status: 200, body: { ok: true, push: null } }; },
  });
  try {
    const first = await svc.merge(r.task.id, { kind: 'person', id: ANA.id });
    assert.equal(first.status, 200);
    assert.equal(attempts, 1);
    const second = await svc.merge(r.task.id, { kind: 'person', id: ANA.id });
    assert.equal(second.status, 200);
    assert.deepEqual(second.body, { ok: true, push: null });
    assert.equal(attempts, 1, 'no second merge');
    const events = (await svc.detail(r.task.id)).events;
    assert.equal(events.filter((e) => e.action === 'merged').length, 1, 'one event');
    assert.equal(events.some((e) => e.action === 'merge-failed'), false);
  } finally { await r.close(); }
});

test('a reopened task whose title changed finds its worktree by the id in the name, with suffixes', async () => {
  const r = await loopStore();
  try {
    const task = await r.svc.add('Título viejo', { project: '/proyecto' });
    const started = await r.svc.start(task.id, { project: '/proyecto' });
    const session = r.runner.sessions.get(started.sessionId!)!;
    session.worktree = taskWorktreeName('Título viejo', task.id);
    await r.svc.complete(task.id);
    await r.svc.reopen(task.id);
    await r.svc.change(task.id, { text: 'Título nuevo' });
    const key = taskWorktreeKey(task.id);
    const paths = [
      { team: 'viejo', path: `/proyecto/.battuta-worktrees/viejo-${key}`, stoppedSince: 1 },
      { team: 'nuevo', path: `/proyecto/.battuta-worktrees/nuevo-${key}-2`, stoppedSince: 2 },
    ];
    const list = paths.map((x) => tree({ path: x.path, branch: `rama-${x.team}`, stoppedSince: x.stoppedSince }));
    const calls: string[] = [];
    const svc = serviceFor(r.store, r.runner, {
      worktrees: async () => list,
      mergeWorktree: async (_repo, path) => { calls.push(path); return { status: 200, body: { ok: true, push: null } }; },
    });
    const out = await svc.merge(task.id, { kind: 'person', id: ANA.id });
    assert.equal(out.status, 200);
    assert.deepEqual(calls, [list[1]!.path], 'the most recent, with its suffix');
  } finally { await r.close(); }
});

test('taskWorktreeOf ignores another tool\'s worktree and reads the id, not the whole title', () => {
  const task = { id: 'aaaaaaaa-bbbb-cccc-dddd-12345678', text: 'Título nuevo' } as Pick<TaskView, 'id' | 'text'>;
  const key = taskWorktreeKey(task.id);
  assert.equal(key, '12345678');
  const list = [
    { path: `/x/otra-${key}`, owner: 'foreign' as const, stoppedSince: 9 },
    { path: `/x/vieja-${key}`, owner: 'ours' as const, stoppedSince: 1 },
    { path: `/x/nueva-${key}-2`, owner: 'ours' as const, stoppedSince: 2 },
  ];
  assert.equal(taskWorktreeOf(task, list)?.path, `/x/nueva-${key}-2`);
  assert.equal(taskWorktreeOf(task, [list[0]!]), null);
});
