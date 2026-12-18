import { test } from 'node:test';
import assert from 'node:assert/strict';
import { may } from '../src/core/tasks/access.ts';
import {
  completeTaskTool, createTaskTool, discardTaskTool, getTaskTool, listTasksTool, reopenTaskTool, startTaskTool,
  takeTaskTool, updateTaskTool, type FreeTaskDeps,
} from '../src/core/tasks/tool-free.ts';
import { taskWiring } from '../src/server/task-wiring.ts';
import { makeT } from '../src/shared/i18n/t.ts';
import { MODULES } from '../src/shared/modules.ts';
import { BATTUTA_TOOLS } from '../src/shared/mcp-tools.ts';
import { TaskError, type TaskTexts } from '../src/core/tasks/service.ts';
import { taskInReview } from '../src/shared/tasks.ts';
import { ANA, loopStore } from './tasks-helpers.ts';

const person = { kind: 'person' as const, id: ANA.id };
const session = (id: string, project: string | null): { id: string; state: 'running'; status: 'open'; lastTurnOk: null; cwd: string; projectPath: string; assistant: string; asks: number; startError: null } => ({
  id, state: 'running', status: 'open', lastTurnOk: null, cwd: project ?? '/proj', projectPath: project ?? '/proj', assistant: 'opencode', asks: 0, startError: null,
});

function textOf(out: string | { text: string; isError: true }): string {
  assert.equal(typeof out, 'string', typeof out === 'string' ? '' : out.text);
  return out as string;
}

function idOf(out: string): string {
  const m = /\(([^()]+)\)/.exec(out);
  assert.ok(m, `the answer names the task: ${out}`);
  return m![1]!;
}

test('a session creates, lists, reads and takes a task: no proposal and no card', async () => {
  const { svc, runner, close } = await loopStore();
  try {
    runner.sessions.set('s1', session('s1', '/proj'));
    const d: FreeTaskDeps = {
      tasks: () => svc, sessionId: 's1', person: ANA.id, who: () => ({ projectPath: '/proj', assistant: 'opencode' }),
      resolveProject: async (ref) => (ref === '/proj' ? '/proj' : null),
    };
    const created = textOf(await createTaskTool(d).run({ text: 'Prepara el informe', brief: 'Con las cifras de enero' }));
    const id = idOf(created);
    assert.ok(created.includes('/proj'));

    const read = await svc.detail(id);
    assert.equal(read.task.stage, 'backlog');
    assert.equal(read.task.project, '/proj');
    assert.equal(read.task.originSessionId, 's1', 'it remembers the session that created it');
    assert.equal(read.task.createdBySession, true, 'the table marks it as written by a session');

    const list = textOf(await listTasksTool(d).run({}));
    assert.ok(list.includes(id));
    assert.ok(list.includes('Prepara el informe'));
    assert.ok(list.includes('backlog'));

    const got = textOf(await getTaskTool(d).run({ taskId: id }));
    assert.ok(got.includes('Con las cifras de enero'));
    assert.ok(got.includes('session: none'));

    const took = textOf(await takeTaskTool(d).run({ taskId: id }));
    assert.ok(took.includes('En marcha') || took.includes('running'));
    const after = await svc.detail(id);
    assert.equal(after.task.stage, 'running');
    assert.equal(after.task.sessionId, 's1');
    assert.equal(after.task.createdBySession, true, 'the same session working it keeps the mark');
    assert.ok(after.events.some((e) => e.action === 'taken'), `taking it leaves an event: ${after.events.map((e) => e.action).join(', ')}`);
  } finally { await close(); }
});

test('a task a session wrote that is removed and undone keeps its origin session and its mark', async () => {
  const { svc, runner, close } = await loopStore();
  try {
    runner.sessions.set('s1', session('s1', '/proj'));
    const d: FreeTaskDeps = { tasks: () => svc, sessionId: 's1', person: ANA.id, who: () => ({ projectPath: '/proj', assistant: 'opencode' }) };
    const id = idOf(textOf(await createTaskTool(d).run({ text: 'Prepara el informe' })));
    await svc.remove(id);
    const back = await svc.restore(id);
    assert.equal(back.originSessionId, 's1', 'the session that wrote it comes back');
    assert.equal(back.createdBySession, true, 'and the mark with it');
  } finally { await close(); }
});

test('get_task does not reconcile the task with its session: a read that changes nothing', async () => {
  const { svc, runner, close } = await loopStore();
  try {
    const t = await svc.add('Tarea viva', { project: '/proj' });
    const started = await svc.start(t.id, { project: '/proj' });
    runner.gone.add(started.sessionId!);
    const readOnly = await svc.detail(t.id, { kind: 'person', id: ANA.id }, { reconcile: false });
    assert.equal(readOnly.task.stage, 'running', 'it is not moved by reading it');
    assert.equal(readOnly.task.sessionId, started.sessionId);
    const reconciled = await svc.detail(t.id, { kind: 'person', id: ANA.id });
    assert.equal(reconciled.task.stage, 'backlog', 'the page\'s read does reconcile it');
    assert.equal(reconciled.task.startError, 'session-missing');
  } finally { await close(); }
});

test('get_task (the tool) reads without reconciling: the task does not move', async () => {
  const { svc, runner, close } = await loopStore();
  try {
    runner.sessions.set('s1', session('s1', '/proj'));
    const t = await svc.add('Tarea viva', { project: '/proj' });
    const started = await svc.start(t.id, { project: '/proj' });
    runner.gone.add(started.sessionId!);
    const d: FreeTaskDeps = { tasks: () => svc, sessionId: 's1', person: ANA.id, who: () => ({ projectPath: '/proj', assistant: 'opencode' }) };
    const out = textOf(await getTaskTool(d).run({ taskId: t.id }));
    assert.ok(out.includes('Tarea viva'));
    const after = await svc.detail(t.id, { kind: 'person', id: ANA.id }, { reconcile: false });
    assert.equal(after.task.stage, 'running', 'reading through the tool did not reconcile it');
  } finally { await close(); }
});

test('taking is one move; a task with no project takes the session\'s, and a second take is the same take', async () => {
  const { svc, runner, close } = await loopStore();
  try {
    runner.sessions.set('s1', session('s1', '/proj'));
    const d: FreeTaskDeps = { tasks: () => svc, sessionId: 's1', person: ANA.id, who: () => ({ projectPath: '/proj', assistant: 'opencode' }) };
    const loose = await svc.add('Apuntada sin proyecto');
    assert.equal(loose.project, null);
    textOf(await takeTaskTool(d).run({ taskId: loose.id }));
    const once = await svc.detail(loose.id);
    assert.equal(once.task.project, '/proj', 'it takes the session\'s project');
    assert.equal(once.task.sessionId, 's1');
    textOf(await takeTaskTool(d).run({ taskId: loose.id }));
    const twice = await svc.detail(loose.id);
    assert.equal(twice.events.filter((e) => e.action === 'taken').length, 1, 'the same session taking it again is not a second move');
    // The service takes it in the session's project, not in one the caller names.
    const another = await svc.add('Otra sin proyecto');
    await svc.take(another.id, { project: '/B' }, { kind: 'session', id: 's1', for: ANA.id });
    assert.equal((await svc.detail(another.id)).task.project, '/proj');
  } finally { await close(); }
});

test('a session\'s own task in another project can hold subtasks; a task of the person\'s there cannot', async () => {
  const { svc, runner, close } = await loopStore();
  try {
    runner.sessions.set('s1', session('s1', '/proj'));
    const d: FreeTaskDeps = {
      tasks: () => svc, sessionId: 's1', person: ANA.id, who: () => ({ projectPath: '/proj', assistant: 'opencode' }),
      resolveProject: async (ref) => (ref === '/otro' ? '/otro' : null),
    };
    const feature = idOf(textOf(await createTaskTool(d).run({ text: 'Feature en otro', project: '/otro' })));
    const sub = idOf(textOf(await createTaskTool(d).run({ text: 'Su subtarea', parentId: feature })));
    assert.equal((await svc.detail(sub)).task.project, '/otro', 'the subtask inherits its main task\'s project');
    const foreign = await svc.add('Feature de la persona', { project: '/otro' });
    const no = await createTaskTool(d).run({ text: 'No', parentId: foreign.id });
    assert.ok(typeof no !== 'string' && no.isError === true, 'another project\'s task is not hers');
  } finally { await close(); }
});

test('start uses the task\'s project, never a folder the caller names', async () => {
  const { svc, runner, close } = await loopStore();
  try {
    // An id the fake runner's own starts will not reuse.
    runner.sessions.set('s-actor', session('s-actor', '/A'));
    const actor = { kind: 'session' as const, id: 's-actor', for: ANA.id };
    const t = await svc.add('En B', { project: '/B' });
    const started = await svc.start(t.id, { project: '/A' }, actor);
    assert.equal(started.project, '/B');
    assert.equal(runner.starts.at(-1)?.cwd, '/B');
    // A task with no project starts in the session's own, not in one the caller names.
    const loose = await svc.add('Sin proyecto', {});
    const startedLoose = await svc.start(loose.id, { project: '/B' }, actor);
    assert.equal(startedLoose.project, '/A');
    assert.equal(runner.starts.at(-1)?.cwd, '/A');
  } finally { await close(); }
});

test('create_task with a parentId: a subtask that inherits the project; the container cannot be taken', async () => {
  const { svc, runner, close } = await loopStore();
  try {
    runner.sessions.set('s1', session('s1', '/proj'));
    const d: FreeTaskDeps = { tasks: () => svc, sessionId: 's1', person: ANA.id, who: () => ({ projectPath: '/proj', assistant: 'opencode' }) };
    const parent = idOf(textOf(await createTaskTool(d).run({ text: 'Preparar la mudanza' })));
    const child = idOf(textOf(await createTaskTool(d).run({ text: 'Llamar al gas', parentId: parent })));
    const detail = await svc.detail(child);
    assert.equal(detail.task.parentId, parent);
    assert.equal(detail.task.project, '/proj');
    assert.equal(detail.task.createdBySession, true, 'a subtask a session wrote carries the mark');
    const no = await takeTaskTool(d).run({ taskId: parent });
    assert.ok(typeof no !== 'string' && no.isError === true, 'a container starts its subtasks, not itself');
  } finally { await close(); }
});

test('create_task and update_task under a main task without a project: a step, never a chosen project', async () => {
  const { svc, runner, close } = await loopStore();
  try {
    runner.sessions.set('s1', session('s1', '/proj'));
    const d: FreeTaskDeps = { tasks: () => svc, sessionId: 's1', person: ANA.id, who: () => ({ projectPath: '/proj', assistant: 'opencode' }) };
    const parent = (await svc.add('Pasos')).id;
    const child = idOf(textOf(await createTaskTool(d).run({ text: 'Paso uno', parentId: parent })));
    assert.equal((await svc.detail(child)).task.project, null, 'it inherits no project');
    const no = await createTaskTool(d).run({ text: 'Paso dos', parentId: parent, project: '/proj' });
    assert.ok(typeof no !== 'string' && no.isError === true, 'a project is not chosen here');

    // A task the session created moves under the main task.
    const own = (await svc.add('Suelta de la sesión', { originSessionId: 's1' })).id;
    textOf(await updateTaskTool(d).run({ taskId: own, parentId: parent }));
    const moved = await svc.detail(own);
    assert.equal(moved.task.parentId, parent);
    assert.equal(moved.task.project, null);
    assert.equal((await svc.detail(idOf(textOf(await createTaskTool(d).run({ text: 'Paso dos', parentId: parent }))))).task.parentId, parent, 'and a new step still goes in');

    // A task the person created does not move: the session cannot change it.
    const personal = (await svc.add('Suelta de la persona')).id;
    const blocked = await updateTaskTool(d).run({ taskId: personal, parentId: parent });
    assert.ok(typeof blocked !== 'string' && blocked.isError === true, 'a person\'s task is not moved by a session');
    assert.equal((await svc.detail(personal)).task.parentId, null, 'it stays where it was');
    assert.equal((await svc.detail(idOf(textOf(await createTaskTool(d).run({ text: 'Paso tres', parentId: parent }))))).task.parentId, parent, 'the main still takes a new step');
  } finally { await close(); }
});

test('a session cannot rename, move or project a personal task; only add a step to a main one', async () => {
  const { svc, runner, close } = await loopStore();
  try {
    runner.sessions.set('s1', session('s1', '/proj'));
    const d: FreeTaskDeps = { tasks: () => svc, sessionId: 's1', person: ANA.id, who: () => ({ projectPath: '/proj', assistant: 'opencode' }) };
    const bank = await svc.add('Llamar al banco por la tarjeta', { brief: 'privado' });
    for (const change of [{ text: 'Otra cosa' }, { brief: 'reescrito' }, { project: '/proj' }] as const) {
      const out = await updateTaskTool(d).run({ taskId: bank.id, ...change });
      assert.ok(typeof out !== 'string' && out.isError === true, `a session does not change ${JSON.stringify(change)}`);
    }
    assert.deepEqual(
      [(await svc.detail(bank.id)).task.text, (await svc.detail(bank.id)).task.brief, (await svc.detail(bank.id)).task.project],
      ['Llamar al banco por la tarjeta', 'privado', null],
      'nothing changed',
    );
    const shop = await svc.add('Lista de la compra');
    const other = await svc.add('Otra personal');
    const moved = await updateTaskTool(d).run({ taskId: shop.id, parentId: other.id });
    assert.ok(typeof moved !== 'string' && moved.isError === true, 'not moved under another personal task');
    const detached = await updateTaskTool(d).run({ taskId: shop.id, parentId: null });
    assert.ok(typeof detached !== 'string' && detached.isError === true, 'not detached');
    const done = await svc.add('Ya hecha');
    await svc.complete(done.id);
    const renamed = await updateTaskTool(d).run({ taskId: done.id, text: 'cambiada' });
    assert.ok(typeof renamed !== 'string' && renamed.isError === true, 'not a done personal task either');
    const main = await svc.add('Pasos');
    const step = await createTaskTool(d).run({ text: 'Paso uno', parentId: main.id });
    assert.ok(typeof step === 'string', 'a step in a personal main task is the one thing it adds');
  } finally { await close(); }
});

test('a session does not move its own task under a main task of another project', async () => {
  const { svc, runner, close } = await loopStore();
  try {
    runner.sessions.set('s1', session('s1', '/proj'));
    const d: FreeTaskDeps = { tasks: () => svc, sessionId: 's1', person: ANA.id, who: () => ({ projectPath: '/proj', assistant: 'opencode' }) };
    const own = await svc.add('Mía', { originSessionId: 's1' });
    const foreign = await svc.add('Ajena', { project: '/otro' });
    const moved = await updateTaskTool(d).run({ taskId: own.id, parentId: foreign.id });
    assert.ok(typeof moved !== 'string' && moved.isError === true, 'the destination main task is not the session\'s');
    assert.equal((await svc.detail(own.id)).task.parentId, null, 'the task did not move');
  } finally { await close(); }
});

test('another project of the person: named, checked and not taken by a session of this one', async () => {
  const { svc, runner, close } = await loopStore();
  try {
    runner.sessions.set('s1', session('s1', '/proj'));
    const d: FreeTaskDeps = {
      tasks: () => svc, sessionId: 's1', person: ANA.id, who: () => ({ projectPath: '/proj', assistant: 'opencode' }),
      resolveProject: async (ref) => (ref === '/otro' || ref === 'p-otro' ? '/otro' : ref === '/proj' ? '/proj' : null),
      isSystemFolder: (path) => path === '/Users/ana',
    };
    const other = idOf(textOf(await createTaskTool(d).run({ text: 'Revisar la web', project: '/otro' })));
    assert.equal((await svc.detail(other)).task.project, '/otro');
    const byId = idOf(textOf(await createTaskTool(d).run({ text: 'Otra', project: 'p-otro' })));
    assert.equal((await svc.detail(byId)).task.project, '/otro');
    const unknown = await createTaskTool(d).run({ text: 'Nada', project: '/no-existe' });
    assert.ok(typeof unknown !== 'string' && unknown.isError === true);
    const system = await createTaskTool(d).run({ text: 'Nada', project: '/Users/ana' });
    assert.ok(typeof system !== 'string' && system.isError === true);
    const listed = textOf(await listTasksTool(d).run({ project: '/otro' }));
    assert.ok(listed.includes(other) && listed.includes(byId));
    const own = textOf(await listTasksTool(d).run({}));
    assert.ok(!own.includes(other), 'without a project it lists its own');
    const noTake = await takeTaskTool(d).run({ taskId: other });
    assert.ok(typeof noTake !== 'string' && noTake.isError === true, 'another project runs its own session');
    const read = textOf(await getTaskTool(d).run({ taskId: other }));
    assert.ok(read.includes('/otro'), 'reading the person\'s task is not refused');
  } finally { await close(); }
});

test('a session of another person sees and takes nothing', async () => {
  const { svc, close } = await loopStore();
  try {
    const t = await svc.add('Tarea de Ana', { project: '/proj' });
    const luis = { tasks: () => svc, sessionId: 's-luis', person: 'luis', who: () => ({ projectPath: '/proj', assistant: 'opencode' }) };
    const read = await getTaskTool(luis).run({ taskId: t.id });
    assert.ok(typeof read !== 'string' && read.isError === true);
    const take = await takeTaskTool(luis).run({ taskId: t.id });
    assert.ok(typeof take !== 'string' && take.isError === true);
    const create = await createTaskTool(luis).run({ text: 'Suya' });
    assert.ok(typeof create !== 'string' && create.isError === true);
  } finally { await close(); }
});

test('may: the person does everything; a session adds and sees, works its own, takes its project, and never accepts', () => {
  const p = { personId: ANA.id };
  assert.equal(may({ ...p, actor: person, task: null, action: 'see' }), 'yes');
  assert.equal(may({ ...p, actor: person, task: null, action: 'add' }), 'yes');
  const own = { sessionId: 's1', originSessionId: null, project: '/proj' };
  const s = { kind: 'session' as const, id: 's1', for: ANA.id };
  assert.equal(may({ ...p, actor: s, task: own, action: 'deliver', sessionProject: '/proj' }), 'yes');
  assert.equal(may({ ...p, actor: s, task: own, action: 'accept', sessionProject: '/proj' }), 'no');
  assert.equal(may({ ...p, actor: s, task: { ...own, sessionId: null }, action: 'take', sessionProject: '/proj' }), 'yes');
  assert.equal(may({ ...p, actor: s, task: { ...own, sessionId: null, project: '/otro' }, action: 'take', sessionProject: '/proj' }), 'no');
  assert.equal(may({ ...p, actor: s, task: null, action: 'see' }), 'yes');
  assert.equal(may({ personId: 'luis', actor: s, task: null, action: 'see' }), 'no', 'another person is never this session\'s');
  assert.equal(may({ ...p, actor: s, task: { ...own, sessionId: 's2' }, action: 'deliver', sessionProject: '/proj' }), 'no', 'not another session\'s task');
  const delegated = { ...own, sessionId: 'child' };
  assert.equal(may({ ...p, actor: s, task: delegated, action: 'complete', daughterOf: true }), 'yes', 'the coordinator that delegated it can complete it');
  assert.equal(may({ ...p, actor: s, task: delegated, action: 'reopen', daughterOf: true }), 'yes');
  assert.equal(may({ ...p, actor: s, task: delegated, action: 'discard', daughterOf: true }), 'yes');
  assert.equal(may({ ...p, actor: s, task: delegated, action: 'change', daughterOf: true }), 'yes');
  assert.equal(may({ ...p, actor: s, task: delegated, action: 'complete', daughterOf: false }), 'no', 'another session is still refused');
  assert.equal(may({ ...p, actor: s, task: delegated, action: 'deliver', daughterOf: true }), 'no', 'deliver stays the working session\'s');
  const personal = { sessionId: null, originSessionId: null, project: null };
  assert.equal(may({ ...p, actor: s, task: personal, action: 'add-slice' }), 'yes', 'a personal main task without a project can receive a slice');
  assert.equal(may({ ...p, actor: s, task: personal, action: 'change' }), 'no', 'but it is not edited');
  assert.equal(may({ ...p, actor: s, task: personal, action: 'propose' }), 'no', 'nor proposed on');
  assert.equal(may({ ...p, actor: s, task: personal, action: 'complete' }), 'no', 'nor closed');
  assert.equal(may({ ...p, actor: s, task: { ...personal, project: '/otro' }, action: 'add-slice', sessionProject: '/proj' }), 'no', 'another project is not a place for its slices');
  assert.equal(may({ ...p, actor: s, task: { ...personal, project: '/proj' }, action: 'add-slice', sessionProject: '/proj' }), 'yes', 'its own project is');
  assert.equal(may({ ...p, actor: s, task: { ...personal, originSessionId: 's1' }, action: 'add-slice', sessionProject: '/proj' }), 'yes', 'a main task it created is');
  assert.equal(may({ ...p, actor: s, task: { ...personal, sessionId: 's2' }, action: 'add-slice' }), 'no', 'a main task with a session is not a container');
});

test('the service, not only the tool, refuses a project that is not the person\'s or a system folder', async () => {
  const { svc, runner, close } = await loopStore(undefined, async (ref) => (ref === '/ok' || ref === '/A' ? ref : null));
  try {
    runner.sessions.set('s1', session('s1', '/A'));
    const actor = { kind: 'session' as const, id: 's1', for: ANA.id };
    await assert.rejects(svc.add('No', { project: '/nope' }, actor), (e: unknown) => e instanceof TaskError && e.code === 'forbidden');
    const ok = await svc.add('Sí', { project: '/ok' }, actor);
    assert.equal(ok.project, '/ok');
    const own = await svc.add('Mía', { project: '/A' }, actor);
    assert.equal(own.project, '/A', 'a known project of the session passes');
    // The session's own project is checked too: a session outside every project may be in the
    // person's folder, and a task is never written there.
    runner.sessions.set('s2', session('s2', '/home/ana'));
    const systemActor = { kind: 'session' as const, id: 's2', for: ANA.id };
    await assert.rejects(svc.add('Casa', { project: '/home/ana' }, systemActor), (e: unknown) => e instanceof TaskError && e.code === 'forbidden');
  } finally { await close(); }
});

test('a session with no project does not list the whole store', async () => {
  const { svc, runner, close } = await loopStore();
  try {
    runner.sessions.set('s0', session('s0', ''));
    const d: FreeTaskDeps = { tasks: () => svc, sessionId: 's0', person: ANA.id, who: () => ({ projectPath: '', assistant: 'opencode' }) };
    const out = await listTasksTool(d).run({});
    assert.ok(typeof out !== 'string' && out.isError === true, 'it names a project instead of listing everything');
    const made = await createTaskTool(d).run({ text: 'Sin proyecto' });
    assert.ok(typeof made !== 'string' && made.isError === true, 'creating also names a project instead of leaving it projectless');
  } finally { await close(); }
});

test('update_task edits the title and moves a task under a main task, one level and same project', async () => {
  const { svc, runner, close } = await loopStore();
  try {
    runner.sessions.set('s1', session('s1', '/proj'));
    const d: FreeTaskDeps = { tasks: () => svc, sessionId: 's1', person: ANA.id, who: () => ({ projectPath: '/proj', assistant: 'opencode' }) };
    const parent = idOf(textOf(await createTaskTool(d).run({ text: 'Preparar la mudanza' })));
    const child = idOf(textOf(await createTaskTool(d).run({ text: 'Llamar al gas' })));
    textOf(await updateTaskTool(d).run({ taskId: child, text: 'Llamar al gas y al agua', brief: 'Antes del viernes', parentId: parent }));
    const moved = await svc.detail(child);
    assert.equal(moved.task.text, 'Llamar al gas y al agua');
    assert.equal(moved.task.parentId, parent);
    assert.equal(moved.task.project, '/proj');
    const no = await updateTaskTool(d).run({ taskId: parent, parentId: child });
    assert.ok(typeof no !== 'string' && no.isError === true, 'a main task with subtasks does not become a subtask');
    textOf(await updateTaskTool(d).run({ taskId: child, parentId: null }));
    assert.equal((await svc.detail(child)).task.parentId, null, 'it detaches');
    const otherParent = await svc.add('Otra feature', { project: '/otro' });
    const cross = await updateTaskTool(d).run({ taskId: child, parentId: otherParent.id });
    assert.ok(typeof cross !== 'string' && cross.isError === true, 'a subtask does not change project');
    const busyParent = await svc.add('Con sesión', { project: '/proj' });
    await svc.start(busyParent.id, { project: '/proj' });
    const busy = await updateTaskTool(d).run({ taskId: child, parentId: busyParent.id });
    assert.ok(typeof busy !== 'string' && busy.isError === true, 'a main task with a session is not a container');
    const busyTask = await svc.add('En marcha', { project: '/proj' });
    const busyStarted = await svc.start(busyTask.id, { project: '/proj' });
    const noMove = await updateTaskTool({ ...d, sessionId: busyStarted.sessionId! }).run({ taskId: busyTask.id, parentId: parent });
    assert.ok(typeof noMove !== 'string' && noMove.isError === true, 'a task with a session is not moved under a main task');
  } finally { await close(); }
});

test('complete, reopen and discard: done without review, delivery kept, history kept', async () => {
  const { svc, runner, close } = await loopStore();
  try {
    runner.sessions.set('s1', session('s1', '/proj'));
    const d: FreeTaskDeps = { tasks: () => svc, sessionId: 's1', person: ANA.id, who: () => ({ projectPath: '/proj', assistant: 'opencode' }) };
    const t = await svc.add('Prepara el informe', { project: '/proj' });
    const started = await svc.start(t.id, { project: '/proj' });
    const sid = started.sessionId!;
    await svc.deliver(t.id, { summary: 'Listo' }, { kind: 'session', id: sid, for: ANA.id });
    textOf(await completeTaskTool({ ...d, sessionId: sid }).run({ taskId: t.id }));
    const done = await svc.detail(t.id);
    assert.equal(done.task.stage, 'done');
    assert.equal(done.task.delivery?.summary, 'Listo', 'the delivery stays');
    assert.ok(!runner.closed.includes(sid), 'a session completing its own task does not close itself');
    assert.ok(done.events.some((e) => e.action === 'completed'));
    textOf(await reopenTaskTool({ ...d, sessionId: sid }).run({ taskId: t.id }));
    const reopened = await svc.detail(t.id);
    assert.equal(reopened.task.stage, 'backlog');
    assert.equal(reopened.task.delivery?.summary, 'Listo', 'reopening keeps the delivery');
    assert.equal(reopened.task.sessionId, null);
    textOf(await discardTaskTool(d).run({ taskId: t.id }));
    assert.equal((await svc.detail(t.id)).task.stage, 'discarded');
  } finally { await close(); }
});

test('start_task opens one session in the task\'s project, and a key answers the same start', async () => {
  const { svc, runner, close } = await loopStore();
  try {
    runner.sessions.set('s-actor', session('s-actor', '/A'));
    const d: FreeTaskDeps = {
      tasks: () => svc, sessionId: 's-actor', person: ANA.id, who: () => ({ projectPath: '/A', assistant: 'opencode' }),
      resolveProject: async (ref) => (ref === '/A' || ref === '/B' ? ref : null),
    };
    const t = await svc.add('En B', { project: '/B' });
    assert.ok(textOf(await startTaskTool(d).run({ taskId: t.id, key: 'k1' })).includes('Started'));
    const started = await svc.detail(t.id);
    assert.equal(started.task.stage, 'running');
    assert.ok(started.task.sessionId);
    assert.equal(runner.starts.at(-1)?.cwd, '/B');
    assert.ok(textOf(await startTaskTool(d).run({ taskId: t.id, key: 'k1' })).includes('already linked'));
    assert.equal((await svc.detail(t.id)).task.sessionId, started.task.sessionId);
    const parent = idOf(textOf(await createTaskTool(d).run({ text: 'Feature' })));
    idOf(textOf(await createTaskTool(d).run({ text: 'Slice', parentId: parent })));
    const no = await startTaskTool(d).run({ taskId: parent });
    assert.ok(typeof no !== 'string' && no.isError === true, 'a main task with subtasks does not start');
  } finally { await close(); }
});

test('the base flows: the person does it, the person hands it to a session, and a session does its own', async () => {
  const { svc, runner, close } = await loopStore();
  try {
    runner.sessions.set('s1', session('s1', '/proj'));
    const d: FreeTaskDeps = {
      tasks: () => svc, sessionId: 's1', person: ANA.id, who: () => ({ projectPath: '/proj', assistant: 'opencode' }),
      resolveProject: async (ref) => (ref === '/proj' ? '/proj' : null),
    };
    // The person creates and completes it.
    const a = await svc.add('A mano', { project: '/proj' });
    await svc.complete(a.id);
    assert.equal((await svc.detail(a.id)).task.stage, 'done');
    // The person creates it; a session starts it, delivers and completes it, with no review card.
    const b = await svc.add('Para la sesión', { project: '/proj' });
    const started = await svc.start(b.id, { project: '/proj' }, { kind: 'session', id: 's1', for: ANA.id });
    const sid = started.sessionId!;
    const delivered = await svc.deliver(b.id, { summary: 'Hecho' }, { kind: 'session', id: sid, for: ANA.id });
    assert.equal(delivered.stage, 'running');
    assert.equal(taskInReview(delivered), false, 'a session-started delivery asks for no review');
    textOf(await completeTaskTool({ ...d, sessionId: sid }).run({ taskId: b.id }));
    assert.equal((await svc.detail(b.id)).task.stage, 'done');
    // A session creates, takes, delivers and completes its own, with no review card.
    const c = idOf(textOf(await createTaskTool(d).run({ text: 'Mía' })));
    textOf(await takeTaskTool(d).run({ taskId: c }));
    const taken = await svc.deliver(c, { summary: 'Hecha' }, { kind: 'session', id: 's1', for: ANA.id });
    assert.equal(taken.stage, 'running');
    assert.equal(taskInReview(taken), false);
    textOf(await completeTaskTool(d).run({ taskId: c }));
    assert.equal((await svc.detail(c)).task.stage, 'done');
  } finally { await close(); }
});

test('the person completes a running task from the table and its session closes', async () => {
  const { svc, runner, close } = await loopStore();
  try {
    const t = await svc.add('En marcha', { project: '/proj' });
    const started = await svc.start(t.id, { project: '/proj' });
    const sid = started.sessionId!;
    const done = await svc.change(t.id, { done: true });
    assert.equal(done.stage, 'done');
    assert.ok(runner.closed.includes(sid), 'the person\'s completion closes the task\'s session');
  } finally { await close(); }
});

test('the tools are registered in the module and offered to a session, not to a routine run', () => {
  const taskTools = MODULES.find((m) => m.id === 'tasks')?.tools ?? [];
  for (const name of ['create_task', 'list_tasks', 'get_task', 'take_task']) {
    assert.ok(taskTools.includes(name), `${name} in the module`);
    assert.ok((BATTUTA_TOOLS as readonly string[]).includes(name), `${name} recognized as Battuta's`);
  }
  const wiring = taskWiring({
    store: null, person: ANA, folderExists: async () => true, publish: () => {}, shown: () => [],
    texts: makeT('es') as TaskTexts,
    sessions: () => ({ view: () => ({ summary: { origin: 'human', projectPath: '/proj', assistant: 'opencode' } }) }) as never,
  });
  assert.deepEqual(wiring.tools('s1').map((tool) => tool.name), [
    'deliver_task', 'create_task', 'list_tasks', 'get_task', 'take_task', 'update_task', 'start_task', 'complete_task',
    'reopen_task', 'discard_task', 'propose_task', 'propose_task_update', 'propose_task_removal',
  ]);
  const routine = taskWiring({
    store: null, person: ANA, folderExists: async () => true, publish: () => {}, shown: () => [],
    texts: makeT('es') as TaskTexts,
    sessions: () => ({ view: () => ({ summary: { origin: 'routine', projectPath: '/proj', assistant: 'claude-code' } }) }) as never,
  });
  assert.deepEqual(routine.tools('s-routine').map((tool) => tool.name), ['deliver_task']);
});
