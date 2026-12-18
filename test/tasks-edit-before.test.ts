import { test } from 'node:test';
import assert from 'node:assert/strict';
import { getTaskTool, updateTaskTool, type FreeTaskDeps } from '../src/core/tasks/tool-free.ts';
import { TaskError } from '../src/core/tasks/service.ts';
import { ANA, loopStore } from './tasks-helpers.ts';

/**
 * A direct edit never overwrites, without a word, a change it did not see (spec 6): each field it
 * changes may carry the value it read (`before`); when the task no longer has it, the answer is
 * `stale` with the field and nothing is written. Without `before`, it writes as it always did.
 */

const staleOn = (field: string) => (e: unknown) => e instanceof TaskError && e.code === 'stale' && e.detail === field;

test('two writes with the same before: the first enters, the second is stale with the field and writes nothing', async () => {
  const { svc, close } = await loopStore();
  try {
    const t = await svc.add('Informe', { project: '/proj', brief: 'Primera versión' });
    await svc.change(t.id, { brief: 'De la sesión A', before: { brief: 'Primera versión' } });
    await assert.rejects(svc.change(t.id, { brief: 'De la sesión B', before: { brief: 'Primera versión' } }), staleOn('brief'));
    const after = await svc.detail(t.id);
    assert.equal(after.task.brief, 'De la sesión A', 'the first change is kept');
    assert.equal(after.events.filter((e) => e.action === 'edited').length, 1, 'the refused write leaves no event');
  } finally { await close(); }
});

test('a before of one field and a change of another by somebody else: it enters, only what changes is compared', async () => {
  const { svc, close } = await loopStore();
  try {
    const t = await svc.add('Informe', { project: '/proj', brief: 'El brief', criteria: 'Uno' });
    await svc.change(t.id, { criteria: 'Dos' });
    const done = await svc.change(t.id, { brief: 'Brief nuevo', before: { brief: 'El brief', criteria: 'Uno' } });
    assert.equal(done.brief, 'Brief nuevo');
    assert.equal(done.criteria, 'Dos', 'a before of a field it does not change is not compared, nor written');
  } finally { await close(); }
});

test('without before, as always: the last write wins', async () => {
  const { svc, close } = await loopStore();
  try {
    const t = await svc.add('Informe', { project: '/proj', brief: 'Uno' });
    await svc.change(t.id, { brief: 'Dos' });
    assert.equal((await svc.change(t.id, { brief: 'Tres' })).brief, 'Tres');
  } finally { await close(); }
});

test('an empty field reads as null, and the text is compared as it is kept', async () => {
  const { svc, close } = await loopStore();
  try {
    const t = await svc.add('  Informe   anual ', { project: '/proj' });
    const named = await svc.change(t.id, { text: 'Informe de 2026', brief: 'Nuevo', before: { text: 'Informe anual', brief: null } });
    assert.equal(named.text, 'Informe de 2026');
    assert.equal(named.brief, 'Nuevo');
    await assert.rejects(svc.change(t.id, { brief: 'Otro', before: { brief: null } }), staleOn('brief'));
    await assert.rejects(svc.change(t.id, { group: 'today', before: { group: 'next' } }), staleOn('group'));
    assert.equal((await svc.change(t.id, { group: 'today', before: { group: 'unsorted' } })).group, 'today');
  } finally { await close(); }
});

test('a subtask moved with parentId while another session edits it: the move compares its own before', async () => {
  const { svc, close } = await loopStore();
  try {
    const a = await svc.add('Mudanza', { project: '/proj' });
    const b = await svc.add('Reforma', { project: '/proj' });
    const step = await svc.add('Llamar al gas', { project: '/proj' });
    await svc.change(step.id, { parentId: a.id });
    // Another session edits the brief meanwhile: the move did not read the brief, so it enters.
    await svc.change(step.id, { brief: 'Antes del viernes' });
    const moved = await svc.change(step.id, { parentId: b.id, before: { parentId: a.id } });
    assert.equal(moved.parentId, b.id);
    assert.equal(moved.brief, 'Antes del viernes');
    // A move that read the old parent once it moved is stale and stays where it is.
    await assert.rejects(svc.change(step.id, { parentId: null, before: { parentId: a.id } }), staleOn('parentId'));
    assert.equal((await svc.detail(step.id)).task.parentId, b.id);
  } finally { await close(); }
});

test('the rules of who may edit come first: a session that may not edit gets forbidden, never stale', async () => {
  const { svc, close } = await loopStore();
  try {
    const t = await svc.add('Personal', { project: '/otro', brief: 'Uno' });
    const session = { kind: 'session' as const, id: 's1', for: ANA.id };
    await assert.rejects(
      svc.change(t.id, { brief: 'Dos', before: { brief: 'No es lo que hay' } }, session),
      (e: unknown) => e instanceof TaskError && e.code === 'forbidden',
    );
    // A session of another person sees nothing of this one's: what it read changes nothing.
    await assert.rejects(
      svc.change(t.id, { brief: 'Dos', before: { brief: 'Uno' } }, { kind: 'session', id: 's9', for: 'otra-persona' }),
      (e: unknown) => e instanceof TaskError && e.code !== 'stale',
    );
    assert.equal((await svc.detail(t.id)).task.brief, 'Uno');
  } finally { await close(); }
});

test('the project and the main task are checked before what was read: forbidden, never stale', async () => {
  const { svc, runner, close } = await loopStore(undefined, async (ref) => (ref === '/etc' ? null : ref));
  try {
    // A project the person may not use is forbidden even when the task's project changed meanwhile.
    const t = await svc.add('Informe', { project: '/proj' });
    await svc.change(t.id, { project: '/otro' });
    await assert.rejects(
      svc.change(t.id, { project: '/etc', before: { project: '/proj' } }),
      (e: unknown) => e instanceof TaskError && e.code === 'forbidden' && e.detail === 'project-not-allowed',
    );
    // A session moving its task under a main task it may not add to is forbidden, not stale first.
    runner.sessions.set('s1', {
      id: 's1', state: 'running', status: 'open', lastTurnOk: null, cwd: '/proj', projectPath: '/proj', assistant: 'opencode', asks: 0, startError: null,
    });
    const session = { kind: 'session' as const, id: 's1', for: ANA.id };
    const mine = await svc.add('Llamar al gas', { project: '/proj' });
    const here = await svc.add('Mudanza', { project: '/proj' });
    const elsewhere = await svc.add('Reforma', { project: '/otro' });
    await svc.change(mine.id, { parentId: here.id });
    await assert.rejects(
      svc.change(mine.id, { parentId: elsewhere.id, before: { parentId: null } }, session),
      (e: unknown) => e instanceof TaskError && e.code === 'forbidden',
    );
    assert.equal((await svc.detail(mine.id)).task.parentId, here.id, 'nothing was written');
  } finally { await close(); }
});

test('update_task: with before it refuses a field that changed and says what to do; get_task shows what to send', async () => {
  const { svc, runner, close } = await loopStore();
  try {
    runner.sessions.set('s1', {
      id: 's1', state: 'running', status: 'open', lastTurnOk: null, cwd: '/proj', projectPath: '/proj', assistant: 'opencode', asks: 0, startError: null,
    });
    const d: FreeTaskDeps = { tasks: () => svc, sessionId: 's1', person: ANA.id, who: () => ({ projectPath: '/proj', assistant: 'opencode' }) };
    const t = await svc.add('Informe', { project: '/proj', brief: 'Primera versión', criteria: '- [ ] Cifras' });
    const read = await getTaskTool(d).run({ taskId: t.id });
    assert.equal(typeof read, 'string');
    for (const line of ['criteria:\n- [ ] Cifras', 'group: unsorted', 'assistant: none', 'model: none']) {
      assert.ok((read as string).includes(line), `get_task shows ${line}: ${read as string}`);
    }

    assert.equal(typeof await updateTaskTool(d).run({ taskId: t.id, brief: 'De A', before: { brief: 'Primera versión' } }), 'string');
    const late = await updateTaskTool(d).run({ taskId: t.id, brief: 'De B', before: { brief: 'Primera versión' } });
    assert.ok(typeof late !== 'string' && late.isError === true, 'the second write is refused');
    const said = typeof late === 'string' ? late : late.text;
    assert.ok(said.includes('`brief`'), `it names the field: ${said}`);
    assert.ok(said.includes('get_task'), `it says to read the task again: ${said}`);
    assert.equal((await svc.detail(t.id)).task.brief, 'De A');

    const only = await updateTaskTool(d).run({ taskId: t.id, before: { brief: 'De A' } });
    assert.ok(typeof only !== 'string' && only.isError === true, 'a before alone changes nothing: it is not a change');
    assert.ok(updateTaskTool(d).description.includes('`before`'), 'the description asks for before');
  } finally { await close(); }
});
