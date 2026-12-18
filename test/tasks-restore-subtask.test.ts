import { test } from 'node:test';
import assert from 'node:assert/strict';
import { TASK_CHILDREN_MAX } from '../src/shared/tasks.ts';
import { loopStore } from './tasks-helpers.ts';

test('a removed subtask comes back under its parent, with the same id and project', async () => {
  const w = await loopStore();
  try {
    const feature = await w.svc.add('Feature', { project: '/proj' });
    const { slice } = await w.svc.addSlice(feature.id, 'Una');
    await w.svc.remove(slice.id);
    const back = await w.svc.restore(slice.id);
    assert.equal(back.id, slice.id);
    assert.equal(back.parentId, feature.id);
    assert.equal(back.project, '/proj');
    assert.equal(back.detached, undefined);
    const detail = await w.svc.detail(feature.id);
    assert.deepEqual(detail.slices.map((s) => s.id), [slice.id]);
    assert.equal(detail.task.sliceCount, 1);
  } finally { await w.close(); }
});

test('a removed subtask whose parent is gone comes back as a main task and says so', async () => {
  const w = await loopStore();
  try {
    const feature = await w.svc.add('Feature', { project: '/proj' });
    const { slice } = await w.svc.addSlice(feature.id, 'Una');
    await w.svc.remove(slice.id);
    await w.svc.remove(feature.id);
    const back = await w.svc.restore(slice.id);
    assert.equal(back.parentId, null);
    assert.equal(back.detached, true);
    assert.equal(back.project, '/proj');
  } finally { await w.close(); }
});

test('a removed subtask whose parent is full comes back as a main task and says so', async () => {
  const w = await loopStore();
  try {
    const feature = await w.svc.add('Feature', { project: '/proj' });
    const { slice } = await w.svc.addSlice(feature.id, 'La que se quita');
    await w.svc.remove(slice.id);
    for (let i = 0; i < TASK_CHILDREN_MAX; i++) await w.svc.addSlice(feature.id, `Paso ${i}`);
    const back = await w.svc.restore(slice.id);
    assert.equal(back.parentId, null);
    assert.equal(back.detached, true);
    assert.equal((await w.svc.detail(feature.id)).task.sliceCount, TASK_CHILDREN_MAX);
  } finally { await w.close(); }
});

test('restoring a subtask takes the parent lock: one free place is not shared', async () => {
  const w = await loopStore();
  try {
    const feature = await w.svc.add('Feature', { project: '/proj' });
    const removed = (await w.svc.addSlice(feature.id, 'La que se quita')).slice;
    // One place left: the parent has TASK_CHILDREN_MAX - 1 slices when the race starts.
    for (let i = 0; i < TASK_CHILDREN_MAX - 1; i++) await w.svc.addSlice(feature.id, `Paso ${i}`);
    await w.svc.remove(removed.id);
    // Both read the 19 children before either writes; the lock is what makes the second see 20.
    const childrenOf = w.store.childrenOf.bind(w.store);
    w.store.childrenOf = async (parentId, actor) => {
      const rows = await childrenOf(parentId, actor);
      if (parentId === feature.id) await new Promise((r) => setTimeout(r, 25));
      return rows;
    };
    const [restore, add] = await Promise.allSettled([
      w.svc.restore(removed.id),
      w.svc.addSlice(feature.id, 'Otra'),
    ]);
    w.store.childrenOf = childrenOf;
    assert.equal((await w.svc.detail(feature.id)).slices.length, TASK_CHILDREN_MAX, 'never more than the cap');
    assert.equal([restore, add].filter((x) => x.status === 'rejected').length, 1, 'one waits and is refused');
  } finally { await w.close(); }
});

test('a removed subtask comes back detached when its parent is done or discarded', async () => {
  for (const how of ['done', 'discarded'] as const) {
    const w = await loopStore();
    try {
      const feature = await w.svc.add('Feature', { project: '/proj' });
      const { slice } = await w.svc.addSlice(feature.id, 'Una');
      await w.svc.remove(slice.id);
      if (how === 'done') await w.svc.change(feature.id, { done: true });
      else await w.svc.discard(feature.id);
      const back = await w.svc.restore(slice.id);
      assert.equal(back.parentId, null, how);
      assert.equal(back.detached, true, how);
      assert.equal(back.project, '/proj', how);
    } finally { await w.close(); }
  }
});
