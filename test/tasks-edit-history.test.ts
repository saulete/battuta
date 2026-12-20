import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { SqliteDataStore } from '../src/system/data-store-sqlite.ts';
import { guardDataStore } from '../src/core/data-store.ts';
import { TaskError, TaskService, TaskStore, TASKS_EVENTS_SPACE, TASKS_EVENTS_SPEC, TASKS_SPACE, TASKS_SPEC } from '../src/core/tasks/service.ts';
import { editChangeOf, editChangeView } from '../src/core/tasks/edit-history.ts';
import { TASK_BRIEF_MAX, TASK_CRITERIA_MAX, TASK_EDIT_KEPT_MAX, TASK_EVENTS_MAX } from '../src/shared/tasks.ts';
import { ANA, FakeRunner, loopStore } from './tasks-helpers.ts';
import { tempDir } from './helpers.ts';

/**
 * An edit's history keeps the text it replaced (spec 6): the `edited` event holds the title, brief
 * and criteria as they were and as they became, within TASK_EDIT_KEPT_MAX, read apart from the
 * history; putting the old text back is a normal edit. Old events, with nothing kept, read as always.
 */

const person = { kind: 'person' as const, id: ANA.id };
const notFound = (e: unknown) => e instanceof TaskError && e.code === 'not-found';

test('an edit keeps the brief it replaced and the one it wrote; the history line only names the field', async () => {
  const { svc, close } = await loopStore();
  try {
    const t = await svc.add('Informe', { project: '/proj', brief: 'Primera versión', criteria: 'Uno' });
    await svc.change(t.id, { brief: 'Segunda versión', before: { brief: 'Primera versión' } });
    const { events } = await svc.detail(t.id);
    const edited = events.find((e) => e.action === 'edited')!;
    assert.deepEqual(edited.kept, ['brief']);
    assert.equal(edited.cut, undefined);
    assert.equal(JSON.stringify(edited).includes('Primera versión'), false, 'the texts are not in the history itself');
    assert.deepEqual(await svc.editChange(t.id, edited.id), {
      changes: [{ field: 'brief', before: 'Primera versión', after: 'Segunda versión' }], cut: [],
    });
  } finally { await close(); }
});

test('title, brief and criteria in one edit: only what really changed is kept, an emptied field is null', async () => {
  const { svc, close } = await loopStore();
  try {
    const t = await svc.add('Informe', { project: '/proj', brief: 'El brief', criteria: 'Uno' });
    await svc.change(t.id, { text: 'Informe anual', brief: 'El brief', criteria: null, group: 'today' });
    const edited = (await svc.detail(t.id)).events.find((e) => e.action === 'edited')!;
    assert.deepEqual(edited.kept, ['text', 'criteria']);
    assert.deepEqual((await svc.editChange(t.id, edited.id)).changes, [
      { field: 'text', before: 'Informe', after: 'Informe anual' },
      { field: 'criteria', before: 'Uno', after: null },
    ]);
    // A change of «Cuándo», the project or the model alone keeps nothing: there is no long text to lose.
    await svc.change(t.id, { project: '/otro', model: 'm' });
    const last = (await svc.detail(t.id)).events[0]!;
    assert.equal(last.action, 'edited');
    assert.equal(last.kept, undefined);
    await assert.rejects(svc.editChange(t.id, last.id), notFound);
  } finally { await close(); }
});

test('the cap: a whole brief rewritten fits; a field past what is left is cut, never kept by halves', async () => {
  const { svc, close } = await loopStore();
  try {
    assert.ok(TASK_EDIT_KEPT_MAX >= 2 * TASK_BRIEF_MAX, 'a whole brief, before and after, fits');
    const t = await svc.add('Informe', { project: '/proj', brief: 'a'.repeat(TASK_BRIEF_MAX), criteria: 'c'.repeat(TASK_CRITERIA_MAX) });
    await svc.change(t.id, { brief: 'b'.repeat(TASK_BRIEF_MAX), criteria: 'd'.repeat(TASK_CRITERIA_MAX) });
    const edited = (await svc.detail(t.id)).events.find((e) => e.action === 'edited')!;
    assert.deepEqual(edited.kept, ['brief']);
    assert.deepEqual(edited.cut, ['criteria']);
    const change = await svc.editChange(t.id, edited.id);
    assert.equal(change.changes[0]!.before, 'a'.repeat(TASK_BRIEF_MAX), 'kept whole');
    assert.deepEqual(change.cut, ['criteria']);
    // The pure rule: nothing past the cap, in the fields' order.
    const json = editChangeOf({ text: 'x', brief: 'a'.repeat(30_000) }, { text: 'y', brief: 'b'.repeat(30_000) });
    const view = editChangeView(json)!;
    assert.deepEqual(view.changes.map((c) => c.field), ['text']);
    assert.deepEqual(view.cut, ['brief']);
    assert.ok(json!.length < TASK_EDIT_KEPT_MAX + 1_000);
  } finally { await close(); }
});

test('putting the old text back is a normal edit: same before rule, and it keeps its own change', async () => {
  const { svc, close } = await loopStore();
  try {
    const t = await svc.add('Informe', { project: '/proj', brief: 'Uno' });
    await svc.change(t.id, { brief: 'Dos' });
    const first = (await svc.detail(t.id)).events.find((e) => e.action === 'edited')!;
    const { changes } = await svc.editChange(t.id, first.id);
    // Somebody changed it meanwhile: what the panel read is no longer there, nothing is written.
    await svc.change(t.id, { brief: 'Tres' });
    await assert.rejects(
      svc.change(t.id, { brief: changes[0]!.before, before: { brief: 'Dos' } }),
      (e: unknown) => e instanceof TaskError && e.code === 'stale' && e.detail === 'brief',
    );
    const back = await svc.change(t.id, { brief: changes[0]!.before, before: { brief: 'Tres' } });
    assert.equal(back.brief, 'Uno');
    const newest = (await svc.detail(t.id)).events[0]!;
    assert.deepEqual((await svc.editChange(t.id, newest.id)).changes, [{ field: 'brief', before: 'Tres', after: 'Uno' }]);
  } finally { await close(); }
});

test('an accepted proposal and a main task giving its project keep the change too (one place: the store)', async () => {
  const { svc, store, close } = await loopStore();
  try {
    const t = await svc.add('Informe', { project: '/proj', brief: 'Uno' });
    await store.update(t.id, { brief: 'De la sesión' }, { actor: person, action: 'edited', note: 'brief', eventActor: { kind: 'session', id: 's1', for: ANA.id } });
    const byProposal = (await svc.detail(t.id)).events[0]!;
    assert.deepEqual(byProposal.kept, ['brief']);
    const main = await svc.add('Mudanza', { brief: 'Antes' });
    await svc.addSlice(main.id, 'Llamar al gas');
    await svc.change(main.id, { project: '/proj', brief: 'Después' });
    const mainEvent = (await svc.detail(main.id)).events[0]!;
    assert.deepEqual((await svc.editChange(main.id, mainEvent.id)).changes, [{ field: 'brief', before: 'Antes', after: 'Después' }]);
  } finally { await close(); }
});

test('reading a change: another task\'s event, a missing one, or a session of another person get nothing', async () => {
  const { svc, close } = await loopStore();
  try {
    const a = await svc.add('Informe', { project: '/proj', brief: 'Uno' });
    const b = await svc.add('Otra', { project: '/proj' });
    await svc.change(a.id, { brief: 'Dos' });
    const edited = (await svc.detail(a.id)).events.find((e) => e.action === 'edited')!;
    await assert.rejects(svc.editChange(b.id, edited.id), notFound, 'an event is read only through its own task');
    await assert.rejects(svc.editChange(a.id, 'no-such-event'), notFound);
    await assert.rejects(
      svc.editChange(a.id, edited.id, { kind: 'session', id: 's9', for: 'otra-persona' }),
      (e: unknown) => e instanceof TaskError && (e.code === 'forbidden' || e.code === 'not-found'),
    );
  } finally { await close(); }
});

test('«Quitar» takes the task and its whole history, the kept texts with it', async () => {
  const { svc, raw, close } = await loopStore();
  try {
    const t = await svc.add('Apuntada', { brief: 'Uno' });
    await svc.change(t.id, { brief: 'Dos' });
    await svc.change(t.id, { brief: 'Tres' });
    await svc.remove(t.id);
    const ctx = { person: { ...ANA }, actor: person };
    assert.equal(await raw.count(ctx, TASKS_EVENTS_SPACE, { where: [{ field: 'taskId', op: 'eq', value: t.id }] }), 0);
  } finally { await close(); }
});

test('the history keeps its cap of events with kept texts: the oldest edits go with what they kept', async () => {
  const { dir, cleanup } = await tempDir();
  let clock = 1;
  const raw = new SqliteDataStore({ file: join(dir, 'store.sqlite'), idleMs: 0 });
  const store = new TaskStore({ store: guardDataStore(raw, ANA), person: ANA, now: () => clock++ });
  const svc = new TaskService({ store, runner: new FakeRunner(), person: ANA, projectAllowed: async (ref) => ref });
  try {
    const t = await svc.add('Informe', { brief: 'v0' });
    for (let i = 1; i <= TASK_EVENTS_MAX + 2; i++) await store.update(t.id, { brief: `v${i}` }, { actor: person, action: 'edited' });
    const events = await store.events(t.id, person);
    assert.equal(events.length, TASK_EVENTS_MAX);
    const oldest = events[events.length - 1]!;
    assert.equal((await svc.editChange(t.id, oldest.id)).changes[0]!.before, 'v2', 'the creation and the first two edits went');
  } finally { await raw.close(); await cleanup(); }
});

test('a history saved before this change (no `change` column) reads as it did, with nothing to read apart', async () => {
  const { dir, cleanup } = await tempDir();
  const file = join(dir, 'store.sqlite');
  try {
    // The store as an older Battuta left it: the events space without the new field.
    const oldRaw = new SqliteDataStore({ file, idleMs: 0 });
    const old = guardDataStore(oldRaw, ANA);
    const oldEvents = { ...TASKS_EVENTS_SPEC, fields: Object.fromEntries(Object.entries(TASKS_EVENTS_SPEC.fields).filter(([k]) => k !== 'change')) };
    await old.open(TASKS_SPEC);
    await old.open(oldEvents);
    const ctx = { person: { ...ANA }, actor: person };
    const [taskId] = await old.insert(ctx, TASKS_SPACE, [{ scope: { kind: 'all' }, data: { text: 'De antes', group: 'unsorted', done: false, placedAt: 1, stage: 'backlog', brief: 'Brief de antes' } }]);
    await old.insert(ctx, TASKS_EVENTS_SPACE, [
      { scope: { kind: 'all' }, data: { taskId: taskId!, action: 'created', at: 1, note: null, actorKind: 'person', actorId: ANA.id, actorFor: null, bySession: false } },
      { scope: { kind: 'all' }, data: { taskId: taskId!, action: 'edited', at: 2, note: 'brief', actorKind: 'person', actorId: ANA.id, actorFor: null, bySession: false } },
    ]);
    await oldRaw.close();

    const raw = new SqliteDataStore({ file, idleMs: 0 });
    const store = new TaskStore({ store: guardDataStore(raw, ANA), person: ANA });
    const svc = new TaskService({ store, runner: new FakeRunner(), person: ANA, projectAllowed: async (ref) => ref });
    try {
      const { events, task } = await svc.detail(taskId!);
      assert.equal(task.brief, 'Brief de antes');
      const oldEdit = events.find((e) => e.action === 'edited')!;
      assert.deepEqual(oldEdit, { id: oldEdit.id, action: 'edited', at: 2, note: 'brief', actor: { kind: 'person', id: ANA.id } }, 'exactly as before: no kept, no cut');
      await assert.rejects(svc.editChange(taskId!, oldEdit.id), notFound);
      // A new edit on the old store keeps its change; the old event stays as it was.
      await svc.change(taskId!, { brief: 'Brief nuevo' });
      const after = (await svc.detail(taskId!)).events;
      assert.deepEqual(after[0]!.kept, ['brief']);
      assert.deepEqual((await svc.editChange(taskId!, after[0]!.id)).changes, [{ field: 'brief', before: 'Brief de antes', after: 'Brief nuevo' }]);
      // A `change` that cannot be read (written by hand, cut) is shown as an old event, never an error.
      await raw.update(ctx, TASKS_EVENTS_SPACE, oldEdit.id, { change: '{not json' });
      assert.equal((await svc.detail(taskId!)).events.find((e) => e.id === oldEdit.id)!.kept, undefined);
      await assert.rejects(svc.editChange(taskId!, oldEdit.id), notFound);
    } finally { await raw.close(); }
  } finally { await cleanup(); }
});
