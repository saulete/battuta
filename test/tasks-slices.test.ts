import { test } from 'node:test';
import assert from 'node:assert/strict';
import { TaskError } from '../src/core/tasks/service.ts';
import { taskWorktreeName, TASK_CHILDREN_MAX, TASK_SLICES_RUNNING_MAX } from '../src/shared/tasks.ts';
import { ANA, loopStore } from './tasks-helpers.ts';

const is = (code: string) => (e: unknown) => e instanceof TaskError && e.code === code;

test('a slice is a task of its own: the feature holds it, inherits its project and group, and the progress is derived', async () => {
  const { svc, runner, close } = await loopStore();
  try {
    const parent = await svc.add('Feature: informes', { project: '/proyecto', group: 'today', brief: 'La feature', criteria: '- [ ] Todo' });
    const first = await svc.addSlice(parent.id, 'La primera rebanada');
    assert.equal(first.slice.parentId, parent.id);
    assert.equal(first.slice.project, '/proyecto');
    assert.equal(first.slice.group, 'today');
    assert.equal(first.parent.isParent, true);
    assert.equal(first.parent.sliceCount, 1);
    assert.equal(first.parent.slicesDone, 0);

    const second = await svc.addSlice(parent.id, 'La segunda rebanada');
    let read = await svc.detail(parent.id);
    assert.deepEqual(read.slices.map((s) => s.text), ['La primera rebanada', 'La segunda rebanada']);
    assert.equal(read.task.sliceCount, 2);
    assert.equal(read.task.slicesDone, 0);
    assert.equal(read.task.isParent, true);
    const child = await svc.detail(first.slice.id);
    assert.equal(child.parent?.id, parent.id, 'the panel of a slice finds its feature');
    assert.equal(child.slices.length, 0);

    // One done: the progress says 1 of 2, never a second state machine for the parent.
    const started = await svc.start(first.slice.id, { project: '/otro' });
    assert.equal(runner.starts[0]!.cwd, '/proyecto', 'a slice works in the feature project, not one of its own');
    await svc.deliver(first.slice.id, { summary: 'Hecha' }, { kind: 'session', id: started.sessionId!, for: 'ana' });
    await svc.accept(first.slice.id);
    read = await svc.detail(parent.id);
    assert.equal(read.task.stage, 'backlog', 'the feature is not moved by its slices');
    assert.equal(read.task.sliceCount, 2);
    assert.equal(read.task.slicesDone, 1);

    // A discarded slice is out of the progress but still makes the task a feature.
    await svc.discard(second.slice.id);
    read = await svc.detail(parent.id);
    assert.equal(read.task.sliceCount, 1);
    assert.equal(read.task.slicesDone, 1);
    assert.equal(read.task.isParent, true);
    assert.equal(read.slices.length, 2, 'the panel still shows it, discarded');
  } finally { await close(); }
});

test('a feature is a container: it does not start, it is not removed, and its project is the slices\' project', async () => {
  const { svc, close } = await loopStore();
  try {
    const parent = await svc.add('Feature', { project: '/proyecto' });
    const slice = await svc.addSlice(parent.id, 'Una rebanada');
    await assert.rejects(svc.start(parent.id, { project: '/proyecto' }), is('has-children'));
    await assert.rejects(svc.remove(parent.id), is('has-children'));
    const moved = await svc.change(parent.id, { project: '/otro' });
    assert.equal(moved.project, '/otro');
    assert.equal((await svc.detail(slice.slice.id)).task.project, '/otro', 'the slice inherits it');
    await assert.rejects(svc.change(slice.slice.id, { project: '/tercero' }), is('project-inherited'));
    await assert.rejects(svc.addSlice(slice.slice.id, 'Nieta'), is('too-deep'));
    assert.equal((await svc.discard(parent.id)).stage, 'discarded');
    await assert.rejects(svc.addSlice(parent.id, 'Tarde'), is('not-container'));

    const running = await svc.add('Con sesión', { project: '/proyecto' });
    const started = await svc.start(running.id, { project: '/proyecto' });
    const sid = started.sessionId!;
    await assert.rejects(svc.addSlice(running.id, 'No cabe'), is('not-container'));

    // A session adds a slice to a feature of its own project; another project's feature is not hers.
    const other = await svc.addSlice((await svc.add('Otra feature', { project: '/proyecto' })).id, 'Suya');
    const added = await svc.addSlice(other.parent.id, 'De la sesión', {}, { kind: 'session', id: sid, for: 'ana' });
    assert.equal(added.slice.project, '/proyecto');
    const foreignFeature = await svc.add('Feature de otro proyecto', { project: '/otro' });
    await assert.rejects(
      svc.addSlice(foreignFeature.id, 'No es suya', {}, { kind: 'session', id: sid, for: 'ana' }),
      is('forbidden'),
    );
  } finally { await close(); }
});

test('the slices of a feature are at most TASK_CHILDREN_MAX, and a slice cannot be a feature', async () => {
  const { svc, close } = await loopStore();
  try {
    const parent = await svc.add('Feature larga', { project: '/proyecto' });
    for (let i = 1; i <= TASK_CHILDREN_MAX; i++) await svc.addSlice(parent.id, `Rebanada ${i}`);
    await assert.rejects(svc.addSlice(parent.id, 'Una más'), is('too-many-children'));
    const first = (await svc.detail(parent.id)).slices[0]!;
    await assert.rejects(svc.addSlice(first.id, 'Nieta'), is('too-deep'));
  } finally { await close(); }
});

test('a slice starts in its own Battuta worktree and its first message carries the feature as context', async () => {
  const { svc, runner, close } = await loopStore();
  try {
    const parent = await svc.add('Feature: informes', { project: '/proyecto', brief: 'El plan', criteria: '- [ ] Con cifras' });
    runner.repos.add('/proyecto');
    const { slice } = await svc.addSlice(parent.id, 'Rebanada: enero');
    const started = await svc.start(slice.id, { project: '/otro' });
    assert.equal(runner.starts.length, 1);
    assert.equal(runner.starts[0]!.worktree, taskWorktreeName(slice.text, slice.id));
    assert.match(runner.starts[0]!.worktree!, /^rebanada-enero-[a-z0-9]{8}$/);
    const text = runner.starts[0]!.text;
    assert.ok(text.includes('<parent>\nFeature: informes\n</parent>'), 'the feature, as data');
    assert.ok(text.includes('<parentBrief>\nEl plan\n</parentBrief>'));
    assert.ok(text.includes('<task>\nRebanada: enero\n</task>'), 'the slice is the commission');
    assert.ok(text.includes('deliver_task'));
    assert.equal(runner.starts[0]!.cwd, '/proyecto');

    // A new session after a failed send also opens its own worktree and keeps the parent context.
    await svc.deliver(slice.id, { summary: 'Listo' }, { kind: 'session', id: started.sessionId!, for: 'ana' });
    runner.failSend = 'released';
    const fresh = await svc.requestChanges(slice.id, 'Otra vuelta');
    assert.equal(runner.starts.length, 2);
    assert.ok(runner.starts[1]!.worktree);
    assert.notEqual(runner.starts[1]!.worktree, runner.starts[0]!.worktree);
    assert.ok(runner.starts[1]!.text.includes('<parent>'));
    assert.ok(runner.starts[1]!.text.includes('Otra vuelta'));
    assert.equal(fresh.stage, 'running');
  } finally { await close(); }
});

test('the brakes: one feature runs TASK_SLICES_RUNNING_MAX slices, and the team openChildren is respected', async () => {
  const { svc, close } = await loopStore();
  try {
    const parent = await svc.add('Feature con frenos', { project: '/proyecto' });
    const slices = [];
    for (let i = 1; i <= TASK_SLICES_RUNNING_MAX + 1; i++) slices.push((await svc.addSlice(parent.id, `Rebanada ${i}`)).slice);
    for (let i = 0; i < TASK_SLICES_RUNNING_MAX; i++) await svc.start(slices[i]!.id, { project: '/proyecto' });
    await assert.rejects(svc.start(slices[TASK_SLICES_RUNNING_MAX]!.id, { project: '/proyecto' }), is('too-many-running'));
  } finally { await close(); }
  const limited = await loopStore({ openChildren: () => 2, activeChildren: () => 1 });
  try {
    const parent = await limited.svc.add('Feature con equipo', { project: '/proyecto' });
    const one = (await limited.svc.addSlice(parent.id, 'Uno')).slice;
    const two = (await limited.svc.addSlice(parent.id, 'Dos')).slice;
    await limited.svc.start(one.id, { project: '/proyecto' });
    await assert.rejects(limited.svc.start(two.id, { project: '/proyecto' }), is('open-children'));
  } finally { await limited.close(); }

  // The cap counts the slices of every feature, not only the one that starts: three features with
  // one slice each do not pass openChildren 2 just because each feature is below its own cap.
  const across = await loopStore({ openChildren: () => 2, activeChildren: () => 0 });
  try {
    const slices = [];
    for (let i = 1; i <= 3; i++) {
      const feature = await across.svc.add(`Feature ${i}`, { project: '/proyecto' });
      slices.push((await across.svc.addSlice(feature.id, `Rebanada ${i}`)).slice);
    }
    await across.svc.start(slices[0]!.id, { project: '/proyecto' });
    await across.svc.start(slices[1]!.id, { project: '/proyecto' });
    await assert.rejects(across.svc.start(slices[2]!.id, { project: '/proyecto' }), is('open-children'));
  } finally { await across.close(); }
});

test('a main task without a project holds steps: they inherit no project, are marked done and ask for one to start', async () => {
  const { svc, close } = await loopStore();
  try {
    const parent = await svc.add('Pasos', { group: 'today' });
    const { slice } = await svc.addSlice(parent.id, 'Primer paso');
    assert.equal(slice.project, null);
    assert.equal(slice.group, 'today');
    await assert.rejects(svc.start(slice.id, { project: '' }), is('project-required'));
    const done = await svc.change(slice.id, { done: true });
    assert.equal(done.stage, 'done');
  } finally { await close(); }
});

test('a main task receiving a project gives it to its subtasks in Backlog, with an edited event each, in one move', async () => {
  const { svc, close } = await loopStore(undefined, async (ref) => (ref === '/proyecto' ? ref : null));
  try {
    const parent = await svc.add('Pasos');
    const first = (await svc.addSlice(parent.id, 'Uno')).slice;
    const second = (await svc.addSlice(parent.id, 'Dos')).slice;
    const moved = await svc.change(parent.id, { project: '/proyecto' });
    assert.equal(moved.project, '/proyecto');
    for (const id of [first.id, second.id]) {
      const detail = await svc.detail(id);
      assert.equal(detail.task.project, '/proyecto');
      assert.ok(detail.events.some((e) => e.action === 'edited' && e.note === 'project' && e.actor.kind === 'person'), 'the subtask records who changed it');
    }
    // The strict project check runs before anything moves.
    await assert.rejects(svc.change(parent.id, { project: '/otro' }), is('forbidden'));
    assert.equal((await svc.detail(first.id)).task.project, '/proyecto');
  } finally { await close(); }
});

test('a main task does not change its project when a subtask has a session', async () => {
  const { svc, close } = await loopStore();
  try {
    const running = await svc.add('Feature con sesión', { project: '/proyecto' });
    const { slice } = await svc.addSlice(running.id, 'En marcha');
    await svc.start(slice.id, { project: '/proyecto' });
    await assert.rejects(svc.change(running.id, { project: '/otro' }), is('project-inherited'));
    assert.equal((await svc.detail(running.id)).task.project, '/proyecto');
  } finally { await close(); }
});

test('a done or discarded step without a session inherits the main task\'s new project', async () => {
  const { svc, close } = await loopStore();
  try {
    const parent = await svc.add('Pasos');
    const done = (await svc.addSlice(parent.id, 'Hecho')).slice;
    const discarded = (await svc.addSlice(parent.id, 'Descartado')).slice;
    await svc.change(done.id, { done: true });
    await svc.discard(discarded.id);
    const moved = await svc.change(parent.id, { project: '/proyecto' });
    assert.equal(moved.project, '/proyecto');
    assert.equal((await svc.detail(done.id)).task.project, '/proyecto');
    assert.equal((await svc.detail(discarded.id)).task.project, '/proyecto');
  } finally { await close(); }
});

test('if the move to the new project fails halfway, no subtask is left with it', async () => {
  const { svc, store, close } = await loopStore();
  try {
    const parent = await svc.add('Pasos');
    const first = (await svc.addSlice(parent.id, 'Uno')).slice;
    const real = await store.childrenOf(parent.id, { kind: 'person', id: ANA.id });
    const original = store.childrenOf;
    store.childrenOf = async (id, actor) => (id === parent.id
      ? [...real, { ...real[0]!, id: 'missing-slice' }]
      : original.call(store, id, actor));
    try {
      await assert.rejects(svc.change(parent.id, { project: '/proyecto' }), is('not-found'));
    } finally {
      store.childrenOf = original;
    }
    assert.equal((await svc.detail(parent.id)).task.project, null, 'the main task did not move');
    assert.equal((await svc.detail(first.id)).task.project, null, 'the real subtask did not move');
    assert.ok(!(await svc.detail(first.id)).events.some((e) => e.action === 'edited'), 'and it left no event');
  } finally { await close(); }
});

test('a subtask without a project takes no room in openChildren or too-many-running while it has no session', async () => {
  const { svc, store, close } = await loopStore({ openChildren: () => 1, activeChildren: () => 0 });
  try {
    const parent = await svc.add('Pasos');
    const { slice } = await svc.addSlice(parent.id, 'Uno');
    assert.equal((await svc.change(slice.id, { done: true })).stage, 'done');

    const feature = await svc.add('Feature', { project: '/proyecto' });
    const old = (await svc.addSlice(feature.id, 'Vieja')).slice;
    await store.update(old.id, { stage: 'running', project: null, sessionId: null }, { actor: { kind: 'person', id: ANA.id }, action: 'stage', note: 'old' });
    const next = (await svc.addSlice(feature.id, 'Nueva')).slice;
    assert.equal((await svc.start(next.id, { project: '/proyecto' })).stage, 'running');
    await svc.discard(next.id);

    const feature2 = await svc.add('Feature 2', { project: '/proyecto' });
    for (let i = 0; i < 3; i++) {
      const one = (await svc.addSlice(feature2.id, `Vieja ${i}`)).slice;
      await store.update(one.id, { stage: 'running', project: null, sessionId: null }, { actor: { kind: 'person', id: ANA.id }, action: 'stage', note: 'old' });
    }
    const last = (await svc.addSlice(feature2.id, 'Nueva')).slice;
    assert.equal((await svc.start(last.id, { project: '/proyecto' })).stage, 'running');
  } finally { await close(); }
});

test('two subtasks without a worktree work in the same project folder', async () => {
  const { svc, runner, close } = await loopStore();
  try {
    const parent = await svc.add('Feature', { project: '/proyecto' });
    const first = (await svc.addSlice(parent.id, 'Uno')).slice;
    const second = (await svc.addSlice(parent.id, 'Dos')).slice;
    await svc.start(first.id, { project: '/proyecto' });
    await svc.start(second.id, { project: '/proyecto' });
    assert.equal(runner.starts[0]!.cwd, '/proyecto');
    assert.equal(runner.starts[0]!.worktree, undefined);
    assert.equal(runner.starts[1]!.cwd, '/proyecto');
    assert.equal(runner.starts[1]!.worktree, undefined);
  } finally { await close(); }
});

test('a session takes a slice only in its main task\'s project; without one, it asks for a project', async () => {
  const { svc, runner, close } = await loopStore();
  try {
    runner.sessions.set('s1', { id: 's1', state: 'running', status: 'open', lastTurnOk: null, cwd: '/proj', projectPath: '/proj', assistant: 'opencode', asks: 0, startError: null });
    const main = await svc.add('Mudanza');
    const { slice } = await svc.addSlice(main.id, 'Llamar al gas');
    await assert.rejects(
      svc.take(slice.id, { project: '/proj' }, { kind: 'session', id: 's1', for: ANA.id }),
      is('project-required'),
    );
    const after = await svc.detail(slice.id);
    assert.equal(after.task.stage, 'backlog');
    assert.equal(after.task.project, null);
    assert.equal(after.task.sessionId, null);

    // With a project it takes the main task's, never a project the caller names.
    runner.sessions.set('s1', { id: 's1', state: 'running', status: 'open', lastTurnOk: null, cwd: '/proyecto', projectPath: '/proyecto', assistant: 'opencode', asks: 0, startError: null });
    const withProject = await svc.add('Mudanza con proyecto', { project: '/proyecto' });
    const { slice: step } = await svc.addSlice(withProject.id, 'Llamar al agua');
    const taken = await svc.take(step.id, { project: '/otro' }, { kind: 'session', id: 's1', for: ANA.id });
    assert.equal(taken.project, '/proyecto');
    assert.equal(taken.sessionId, 's1');
  } finally { await close(); }
});
