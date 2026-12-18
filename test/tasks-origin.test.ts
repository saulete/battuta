import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { SqliteDataStore } from '../src/system/data-store-sqlite.ts';
import { guardDataStore, type DataStore, type StoreContext, type StoreCount, type StoreNewRecord, type StoreOp, type StoreQuery, type StoreRecord, type StoreResult, type StoreSpaceSpec, type StoreTrim, type StoreValue } from '../src/core/data-store.ts';
import { TaskService, TaskStore, TASKS_EVENTS_SPACE, TASKS_SPACE } from '../src/core/tasks/service.ts';
import { ANA, FakeRunner, loopStore } from './tasks-helpers.ts';
import { tempDir } from './helpers.ts';

const person: StoreContext = { person: ANA, actor: { kind: 'person', id: ANA.id } };
const sessionActor = { kind: 'session' as const, id: 's1', for: ANA.id };

/** The store, counting the grouped reads of `created` events the list does. */
class CountingStore implements DataStore {
  readonly kind: DataStore['kind'];
  readonly backups: DataStore['backups'];
  reads = 0;
  private readonly inner: DataStore;

  constructor(inner: DataStore) {
    this.inner = inner;
    this.kind = inner.kind;
    this.backups = inner.backups;
  }

  open(spec: StoreSpaceSpec): Promise<void> { return this.inner.open(spec); }
  insert(ctx: StoreContext, space: string, records: StoreNewRecord[], opts?: { ifExists?: 'error' | 'ignore' }): Promise<string[]> { return this.inner.insert(ctx, space, records, opts); }
  find(ctx: StoreContext, space: string, query?: StoreQuery): Promise<StoreRecord[]> {
    if (space === TASKS_EVENTS_SPACE && query?.where?.some((w) => w.field === 'action' && w.op === 'eq' && w.value === 'created')) this.reads++;
    return this.inner.find(ctx, space, query);
  }
  count(ctx: StoreContext, space: string, count?: StoreCount): Promise<number> { return this.inner.count(ctx, space, count); }
  update(ctx: StoreContext, space: string, id: string, data: Record<string, StoreValue>): Promise<void> { return this.inner.update(ctx, space, id, data); }
  delete(ctx: StoreContext, space: string, ids: string[]): Promise<number> { return this.inner.delete(ctx, space, ids); }
  trim(ctx: StoreContext, space: string, trim: StoreTrim): Promise<number> { return this.inner.trim(ctx, space, trim); }
  batch(ctx: StoreContext, ops: StoreOp[]): Promise<StoreResult[]> { return this.inner.batch(ctx, ops); }
  snapshot(to: string): Promise<boolean> { return this.inner.snapshot ? this.inner.snapshot(to) : Promise.resolve(false); }
  close(): Promise<void> { return this.inner.close(); }
}

test('an old created event with no bySession still marks a session\'s task; a person\'s stays unmarked, and a missing event is no error', async () => {
  const { raw, store, svc, close } = await loopStore();
  try {
    const mine = await svc.add('La escribió la persona', { project: '/proj' });
    const theirs = await svc.add('La escribió una sesión', { originSessionId: 's1' }, sessionActor);
    assert.equal(mine.createdBySession, false);
    assert.equal(theirs.createdBySession, true);

    // As an event written before the field existed: the actor says who wrote it.
    const created = async (id: string) => (await store.detail(id, { kind: 'person', id: ANA.id }))!.events.find((e) => e.action === 'created')!;
    const mineEvent = await created(mine.id);
    const theirsEvent = await created(theirs.id);
    await raw.update(person, TASKS_EVENTS_SPACE, mineEvent.id, { bySession: null });
    await raw.update(person, TASKS_EVENTS_SPACE, theirsEvent.id, { bySession: null });
    assert.equal((await created(mine.id)).bySession, undefined, 'an event without it reads as before');
    let view = await svc.list();
    assert.equal(view.open.find((t) => t.id === mine.id)?.createdBySession, false, 'the person wrote it');
    assert.equal(view.open.find((t) => t.id === theirs.id)?.createdBySession, true, 'its actor was a session');

    // A row whose created event is gone (trimmed, or from a store that lost it): unmarked, no error.
    await raw.delete(person, TASKS_EVENTS_SPACE, [theirsEvent.id]);
    view = await svc.list();
    assert.equal(view.open.find((t) => t.id === theirs.id)?.createdBySession, false);
  } finally { await close(); }
});

test('the same session that works the task keeps the mark: the created event, not the link, says who wrote it', async () => {
  const { svc, close } = await loopStore();
  try {
    const t = await svc.add('De la sesión', { originSessionId: 's1' }, sessionActor);
    const started = await svc.start(t.id, { project: '/proj' });
    assert.equal(started.sessionId, 's1', 'the same session took it');
    const read = await svc.detail(t.id);
    assert.equal(read.task.createdBySession, true);
  } finally { await close(); }
});

test('the list reads the created events in grouped queries, never one per task', async () => {
  const { dir, cleanup } = await tempDir();
  const raw = new SqliteDataStore({ file: join(dir, 'store.sqlite'), idleMs: 0 });
  const counting = new CountingStore(guardDataStore(raw, ANA));
  const store = new TaskStore({ store: counting, person: ANA });
  const svc = new TaskService({ store, runner: new FakeRunner(), person: ANA, projectAllowed: async () => null });
  try {
    // Open the spaces before writing the rows by hand: 1,000 open, 200 done and 200 discarded.
    await store.list();
    counting.reads = 0;
    const tasks: StoreNewRecord[] = [];
    const events: StoreNewRecord[] = [];
    for (let i = 0; i < 1_400; i++) {
      const id = `task-${String(i).padStart(4, '0')}`;
      const stage = i < 1_000 ? 'backlog' : i < 1_200 ? 'done' : 'discarded';
      const written = i % 3 !== 0;
      tasks.push({
        id,
        scope: { kind: 'all' },
        data: {
          text: `Tarea ${i}`, group: 'unsorted', stage, done: stage === 'done', placedAt: i,
          doneAt: stage === 'done' ? i : null, originSessionId: 's1',
        },
      });
      events.push({
        id: `event-${String(i).padStart(4, '0')}`,
        scope: { kind: 'all' },
        data: {
          taskId: id, action: 'created', at: i,
          actorKind: written && i % 2 ? 'session' : 'person', actorId: written && i % 2 ? 's1' : ANA.id,
          bySession: written,
        },
      });
    }
    for (let base = 0; base < tasks.length; base += 500) {
      await raw.batch(person, [{ op: 'insert', space: TASKS_SPACE, records: tasks.slice(base, base + 500) }]);
      await raw.batch(person, [{ op: 'insert', space: TASKS_EVENTS_SPACE, records: events.slice(base, base + 500) }]);
    }

    const view = await svc.list();
    assert.equal(view.open.length, 1_000);
    assert.equal(view.done.length, 200);
    assert.equal(view.discarded.length, 200);
    assert.equal(counting.reads, 7, '1,400 rows in batches of 200: seven grouped reads');
    assert.equal(view.open.find((t) => t.id === 'task-0001')?.createdBySession, true);
    assert.equal(view.open.find((t) => t.id === 'task-0003')?.createdBySession, false, 'the person wrote that one');
  } finally {
    await raw.close();
    await cleanup();
  }
});
