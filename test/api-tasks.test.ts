import { test } from 'node:test';
import assert from 'node:assert/strict';
import { stat, writeFile, mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { createApp } from '../src/wiring.ts';
import { FakeEngine } from '../src/engine/fake.ts';
import type { TaskDetailView, TaskProposalView, TaskSliceAddedView, TaskView, TasksView } from '../src/shared/tasks.ts';
import { taskRoutes } from '../src/server/routes/tasks.ts';
import { TaskProposals } from '../src/core/tasks/proposals.ts';
import { tempDir } from './helpers.ts';
import { until } from './until.ts';

async function open(dir: string) {
  const home = join(dir, 'home');
  const app = await createApp({ env: { HOME: join(dir, 'user'), BATTUTA_HOME: home, CLAUDE_CONFIG_DIR: join(dir, 'claude'), PATH: process.env.PATH, BATTUTA_SECRETS: 'env' }, port: 0, webRoot: dir, engine: new FakeEngine() });
  const base = `http://127.0.0.1:${app.port}`;
  const { code } = (await (await fetch(`${base}/api/open-code`, { method: 'POST', headers: { 'x-battuta-token': app.token, 'content-type': 'application/json' }, body: '{}' })).json()) as { code: string };
  const { session } = (await (await fetch(`${base}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code }) })).json()) as { session: string };
  const h = { 'x-battuta-session': session, 'content-type': 'application/json' };
  const post = (path: string, body: unknown = {}) => fetch(`${base}${path}`, { method: 'POST', headers: h, body: JSON.stringify(body) });
  const get = (path: string) => fetch(`${base}${path}`, { headers: h });
  return { app, home, post, get };
}

test('Tareas: write, move, mark done, take away, and everything is still there after a restart', async () => {
  const { dir, cleanup } = await tempDir();
  let c = await open(dir);
  try {
    // Nothing is opened until the screen asks: no store file at start.
    await assert.rejects(stat(join(c.home, 'store.sqlite')), /ENOENT/);
    assert.deepEqual(await (await c.get('/api/tasks')).json(), { open: [], done: [], doneCount: 0, discarded: [] });

    const add = async (text: string) => { const r = await c.post('/api/tasks', { text }); assert.equal(r.status, 200); return (await r.json()) as TaskView; };
    const a = await add('Renovar el dominio de la web');
    const b = await add('Llamar al banco por la tarjeta');
    const d = await add('Mirar si el disco ha bajado');
    assert.equal(a.group, 'unsorted');
    assert.equal(a.createdBySession, false, 'a task the person writes carries no mark');
    assert.equal((await c.post('/api/tasks', { text: '  ' })).status, 400);
    assert.equal((await c.post('/api/tasks', { text: 'x'.repeat(2_000) })).status, 400);

    assert.equal((await c.post(`/api/tasks/${a.id}`, { group: 'today' })).status, 200);
    assert.equal((await c.post(`/api/tasks/${b.id}`, { group: 'next' })).status, 200);
    assert.equal((await c.post(`/api/tasks/${d.id}`, { group: 'someday' })).status, 200);
    const done = (await (await c.post(`/api/tasks/${a.id}`, { done: true })).json()) as TaskView;
    assert.equal(done.done, true);
    assert.equal((await c.post(`/api/tasks/${a.id}`, { group: 'nowhere' })).status, 400);
    assert.equal((await c.post(`/api/tasks/${a.id}`, {})).status, 400);
    assert.equal((await c.post('/api/tasks/not-a-task-id', { done: true })).status, 404);

    const extra = await add('apuntada por error');
    assert.equal((await c.post(`/api/tasks/${extra.id}/remove`)).status, 204);
    assert.equal((await c.post(`/api/tasks/${extra.id}/remove`)).status, 404);

    await c.app.close();
    c = await open(dir);
    const v = (await (await c.get('/api/tasks')).json()) as TasksView;
    assert.deepEqual(v.open.map((t) => [t.text, t.group]).sort(), [['Llamar al banco por la tarjeta', 'next'], ['Mirar si el disco ha bajado', 'someday']]);
    assert.deepEqual(v.done.map((t) => [t.text, t.group]), [['Renovar el dominio de la web', 'today']]);
    assert.equal(v.doneCount, 1);
  } finally {
    await c.app.close();
    await cleanup();
  }
});

test('Tareas off: its routes answer as a module that is off, and nothing is lost when it comes back', async () => {
  const { dir, cleanup } = await tempDir();
  let c = await open(dir);
  try {
    assert.equal((await c.post('/api/tasks', { text: 'Revisar la factura' })).status, 200);
    assert.equal((await c.post('/api/modules', { id: 'tasks', on: false })).status, 200);
    const off = await c.get('/api/tasks');
    assert.equal(off.status, 404);
    assert.deepEqual(await off.json(), { error: 'module_disabled', module: 'tasks' });
    assert.equal((await c.post('/api/tasks', { text: 'otra' })).status, 404);
    assert.equal((await c.post('/api/tasks/any-task/start', { project: dir })).status, 404);
    assert.equal((await c.post('/api/modules', { id: 'tasks', on: true })).status, 200);
    assert.deepEqual(((await (await c.get('/api/tasks')).json()) as TasksView).open.map((t) => t.text), ['Revisar la factura']);
  } finally {
    await c.app.close();
    await cleanup();
  }
});

test('without a data store (a layer of several people that brings none) every route says so, and nothing is changed', async () => {
  let changed = 0;
  const proposals = new TaskProposals({ newId: () => 'p1' });
  const routes = taskRoutes({ tasks: () => null, proposals: () => proposals, changed: () => { changed++; } });
  for (const r of routes) {
    const sent: { status: number; body: string }[] = [];
    const res = { writeHead: (status: number) => { sent.push({ status, body: '' }); }, end: (b?: string) => { sent.at(-1)!.body = b ?? ''; } };
    await r.handler({ req: {}, res, url: new URL('http://x'), params: { id: 'task-1' }, raw: async () => Buffer.alloc(0), body: async () => ({ text: 'x', done: true }) } as never);
    assert.deepEqual(sent, [{ status: 503, body: JSON.stringify({ error: 'store-unavailable' }) }], `${r.method} ${r.path}`);
  }
  assert.equal(changed, 0);
});

test('Tareas comes on in both starting points', async () => {
  for (const profile of ['development', 'office'] as const) {
    const { dir, cleanup } = await tempDir();
    await mkdir(join(dir, 'home'), { recursive: true });
    await writeFile(join(dir, 'home', 'settings.json'), JSON.stringify({ version: 1, modules: { profile, overrides: {} } }));
    const c = await open(dir);
    try {
      assert.equal((await c.get('/api/tasks')).status, 200, profile);
      const search = await c.get('/api/tasks/search?q=nada');
      assert.equal(search.status, 200, profile);
      assert.deepEqual(await search.json(), { items: [], total: 0 }, profile);
      assert.equal((await c.get('/api/tasks/search?q=nada&stage=nowhere')).status, 400, profile);
    } finally {
      await c.app.close();
      await cleanup();
    }
  }
});

test('projects at the API: create in one of the person\'s projects, in another, and refuse an unknown one or a system folder', async () => {
  const { dir, cleanup } = await tempDir();
  const one = join(dir, 'proyecto-uno');
  const two = join(dir, 'proyecto-dos');
  const unknown = join(dir, 'sin-registrar');
  await mkdir(one, { recursive: true });
  await mkdir(two, { recursive: true });
  await mkdir(unknown, { recursive: true });
  const c = await open(dir);
  try {
    const first = await c.post('/api/projects', { path: one });
    assert.equal(first.status, 201);
    const p1 = (await first.json()) as { id: string };
    assert.equal((await c.post('/api/projects', { path: two })).status, 201);

    const a = (await (await c.post('/api/tasks', { text: 'En el actual', project: one })).json()) as TaskView;
    assert.equal(a.project, one);
    const b = (await (await c.post('/api/tasks', { text: 'En otro', project: two })).json()) as TaskView;
    assert.equal(b.project, two);

    const moved = (await (await c.post(`/api/tasks/${a.id}`, { project: two })).json()) as TaskView;
    assert.equal(moved.project, two, 'a project can be changed to another of the person\'s');
    const changedForeign = await c.post(`/api/tasks/${a.id}`, { project: unknown });
    assert.equal(changedForeign.status, 403);
    assert.equal((await changedForeign.json() as { detail: string }).detail, 'project-not-allowed');

    const foreign = await c.post('/api/tasks', { text: 'Fuera', project: unknown });
    assert.equal(foreign.status, 403);
    assert.equal((await foreign.json() as { detail: string }).detail, 'project-not-allowed');
    const system = await c.post('/api/tasks', { text: 'Casa', project: join(dir, 'user') });
    assert.equal(system.status, 403);
    assert.equal((await system.json() as { detail: string }).detail, 'project-system');

    // An unknown field still goes through, as an external client of the extension contract may send it.
    assert.equal((await c.post('/api/tasks', { text: 'Con extra', extra: 'sí' })).status, 200);
    assert.equal((await c.post(`/api/tasks/${a.id}`, { brief: 'Con extra', extra: 'sí' })).status, 200);
    // A loose stage is refused with its own code, in create and in change.
    const loose = await c.post('/api/tasks', { text: 'Etapa', stage: 'review' });
    assert.equal(loose.status, 400);
    assert.equal((await loose.json() as { error: string }).error, 'stage-not-writable');
    const changed = await c.post(`/api/tasks/${a.id}`, { stage: 'running' });
    assert.equal(changed.status, 400);
    assert.equal((await changed.json() as { error: string }).error, 'stage-not-writable');

    // A task with no project: the project chosen at Empezar is a choice and is checked.
    const noProject = (await (await c.post('/api/tasks', { text: 'Sin proyecto' })).json()) as TaskView;
    const startForeign = await c.post(`/api/tasks/${noProject.id}/start`, { project: unknown });
    assert.equal(startForeign.status, 403);
    assert.equal((await startForeign.json() as { detail: string }).detail, 'project-not-allowed');
    const startDots = await c.post(`/api/tasks/${noProject.id}/start`, { project: join(one, '..', 'sin-registrar') });
    assert.equal(startDots.status, 403);
    const still = (await (await c.get(`/api/tasks/${noProject.id}`)).json()) as { task: TaskView };
    assert.equal(still.task.stage, 'backlog');
    assert.equal(still.task.project, null);

    // A removed task comes back with its fields, even when its project is no longer listed.
    const old = (await (await c.post('/api/tasks', {
      text: 'Antigua', project: one, brief: 'Un brief', criteria: 'Un criterio', assistant: 'claude-code', model: 'claude/haiku',
    })).json()) as TaskView;
    await c.post(`/api/projects/${p1.id}`, { hidden: true });
    assert.equal((await c.post(`/api/tasks/${old.id}/remove`)).status, 204);
    const [oneRestore, otherRestore] = await Promise.all([
      c.post(`/api/tasks/${old.id}/restore`), c.post(`/api/tasks/${old.id}/restore`),
    ]);
    assert.deepEqual([oneRestore.status, otherRestore.status].sort(), [200, 410], 'one restores, the other says it is gone');
    const restored = oneRestore.status === 200 ? oneRestore : otherRestore;
    const back = (await restored.json()) as TaskView;
    assert.equal(back.id, old.id, 'it comes back with its own id');
    assert.equal(back.project, one);
    assert.equal(back.brief, 'Un brief');
    assert.equal(back.criteria, 'Un criterio');
    assert.equal(back.assistant, 'claude-code');
    assert.equal(back.model, 'claude/haiku');
    const list = (await (await c.get('/api/tasks')).json()) as TasksView;
    assert.equal(list.open.filter((x) => x.text === 'Antigua').length, 1, 'only one row comes back');

    // A stage is refused on the other task writes too.
    assert.equal((await c.post(`/api/tasks/${a.id}/slices`, { text: 'Una', stage: 'done' })).status, 400);
    assert.equal((await c.post('/api/tasks/from-session', { sessionId: 'none', text: 'Una', stage: 'running' })).status, 400);
    const proposalStage = await c.post('/api/tasks/proposals/none/accept', { stage: 'review' });
    assert.equal(proposalStage.status, 400);
    assert.equal((await proposalStage.json() as { error: string }).error, 'stage-not-writable');
  } finally {
    await c.app.close();
    await cleanup();
  }
});

test('accepting a creation proposal: the chosen project is checked; an invalid session folder makes it personal', async () => {
  const { dir, cleanup } = await tempDir();
  const loose = join(dir, 'suelta');
  const registered = join(dir, 'registrado');
  const unknown = join(dir, 'sin-registrar');
  for (const p of [loose, registered, unknown]) await mkdir(p, { recursive: true });
  const c = await open(dir);
  try {
    await c.post('/api/projects', { path: registered });
    const propose = async (): Promise<TaskProposalView> => {
      await c.post('/api/sessions', { cwd: loose, text: 'proposetask', permissionMode: 'default' });
      await until(async () => ((await (await c.get('/api/tasks/proposals')).json()) as TaskProposalView[]).length === 1, 'the proposal', 20_000);
      return ((await (await c.get('/api/tasks/proposals')).json()) as TaskProposalView[])[0]!;
    };
    const first = await propose();
    const staged = await c.post(`/api/tasks/proposals/${first.id}/accept`, { stage: 'review' });
    assert.equal(staged.status, 400);
    assert.equal((await staged.json() as { error: string }).error, 'stage-not-writable');
    const personal = await c.post(`/api/tasks/proposals/${first.id}/accept`, {});
    assert.equal(personal.status, 200);
    assert.equal(((await personal.json()) as TaskView).project, null, 'an invalid session folder makes it personal');

    const second = await propose();
    const inProject = await c.post(`/api/tasks/proposals/${second.id}/accept`, { project: registered });
    assert.equal(inProject.status, 200);
    assert.equal(((await inProject.json()) as TaskView).project, registered);

    const third = await propose();
    const foreign = await c.post(`/api/tasks/proposals/${third.id}/accept`, { project: unknown });
    assert.equal(foreign.status, 403);
    assert.equal((await foreign.json() as { detail: string }).detail, 'project-not-allowed');
  } finally {
    await c.app.close();
    await cleanup();
  }
});

test('the loop over the API: a project is required, Empezar is one session, deliver, accept; a transition out of place is 409', async () => {
  const { dir, cleanup } = await tempDir();
  const project = join(dir, 'proyecto');
  await mkdir(project, { recursive: true });
  const c = await open(dir);
  try {
    // The public door takes verbs, never a stage: a stage travels nowhere.
    const created = await c.post('/api/tasks', { text: 'Prepara el informe' });
    assert.equal(created.status, 200);
    const { id } = (await created.json()) as TaskView;
    const staged = await c.post('/api/tasks', { text: 'Con etapa', stage: 'review' });
    assert.equal(staged.status, 400);
    assert.equal((await staged.json() as { error: string }).error, 'stage-not-writable');
    assert.equal(((await (await c.get(`/api/tasks/${id}`)).json()) as { task: TaskView }).task.stage, 'backlog');
    assert.equal((await c.post(`/api/tasks/${id}`, { stage: 'running' })).status, 400);
    await c.post('/api/projects', { path: project });
    assert.equal((await c.post(`/api/tasks/${id}/start`, { project: '' })).status, 400);
    assert.equal((await c.post(`/api/tasks/${id}/accept`, {})).status, 409, 'nothing to accept in Backlog');
    const started = await c.post(`/api/tasks/${id}/start`, { project, key: 'k1' });
    assert.equal(started.status, 200);
    const task = (await started.json()) as TaskView;
    assert.equal(task.stage, 'running');
    assert.ok(task.sessionId);
    // A running task completes with the verb; accepting it still needs the review.
    assert.equal((await c.post(`/api/tasks/${id}/accept`, {})).status, 409, 'a running task is not accepted before its review');
    const again = (await (await c.post(`/api/tasks/${id}/start`, { project, key: 'k2' })).json()) as TaskView;
    assert.equal(again.sessionId, task.sessionId, 'never a second session');
    const delivered = (await (await c.post(`/api/tasks/${id}/deliver`, { summary: 'El informe', files: [{ path: join(project, 'informe.md') }] })).json()) as TaskView;
    assert.equal(delivered.stage, 'review');
    assert.deepEqual(delivered.delivery?.files, [], 'a path the caller writes is not a delivered file');
    assert.equal((await c.post(`/api/tasks/${id}/accept`, {})).status, 200);
    const done = (await (await c.get(`/api/tasks/${id}`)).json()) as { task: TaskView };
    assert.equal(done.task.stage, 'done');
    assert.equal((await c.post(`/api/tasks/${id}/remove`, {})).status, 409, 'with history: Descartar');
  } finally {
    await c.app.close();
    await cleanup();
  }
});

test('the API of the slices and of the tasks from a session: a feature adds them, and a session proposes or is converted', async () => {
  const { dir, cleanup } = await tempDir();
  const project = join(dir, 'proyecto');
  const other = join(dir, 'otro');
  await mkdir(project, { recursive: true });
  await mkdir(other, { recursive: true });
  const c = await open(dir);
  try {
    await c.post('/api/projects', { path: project });
    await c.post('/api/projects', { path: other });
    const parent = (await (await c.post('/api/tasks', { text: 'Feature: informes', project })).json()) as TaskView;
    assert.equal((await c.post(`/api/tasks/${parent.id}/slices`, { text: '  ' })).status, 400);
    const added = await c.post(`/api/tasks/${parent.id}/slices`, { text: 'Rebanada: enero', brief: 'Solo enero' });
    assert.equal(added.status, 200);
    const { parent: feature, slice } = (await added.json()) as TaskSliceAddedView;
    assert.equal(slice.parentId, parent.id);
    assert.equal(slice.project, project);
    assert.equal(slice.brief, 'Solo enero');
    assert.equal(feature.isParent, true);
    assert.equal(feature.sliceCount, 1);

    const read = (await (await c.get(`/api/tasks/${parent.id}`)).json()) as TaskDetailView;
    assert.deepEqual(read.slices.map((s) => s.id), [slice.id]);
    assert.equal(read.parent, null);
    const child = (await (await c.get(`/api/tasks/${slice.id}`)).json()) as TaskDetailView;
    assert.equal(child.parent?.id, parent.id);

    assert.equal((await c.post(`/api/tasks/${parent.id}/start`, { project })).status, 409, 'a feature is a container');
    const moved = await c.post(`/api/tasks/${parent.id}`, { project: other });
    assert.equal(moved.status, 200);
    const inherited = (await (await c.get(`/api/tasks/${slice.id}`)).json()) as TaskDetailView;
    assert.equal(inherited.task.project, other, 'the slices inherit the project');
    assert.equal((await c.post(`/api/tasks/${parent.id}/remove`, {})).status, 409, 'with slices: Descartar');
    // The project is not a git repository: the slice works in the project's folder, not a worktree.
    const noGit = await c.post(`/api/tasks/${slice.id}/start`, { project: other });
    assert.equal(noGit.status, 200);
    const after = (await (await c.get(`/api/tasks/${slice.id}`)).json()) as TaskDetailView;
    assert.equal(after.task.stage, 'running');
    assert.equal(after.task.startError, null);
    const third = join(dir, 'tercero');
    await mkdir(third, { recursive: true });
    await c.post('/api/projects', { path: third });
    const blocked = await c.post(`/api/tasks/${parent.id}`, { project: third });
    assert.equal(blocked.status, 400, 'a slice with a session blocks the main task\'s project');
    assert.deepEqual(await blocked.json(), { error: 'project-inherited' });

    // The fake engine calls Battuta's propose_task: nothing is a task until the person accepts.
    const { id: proposer } = (await (await c.post('/api/sessions', { cwd: project, text: 'proposetask', permissionMode: 'default' })).json()) as { id: string };
    await until(async () => ((await (await c.get('/api/tasks/proposals')).json()) as TaskProposalView[]).length === 1, 'the task proposal', 20_000);
    const [proposal] = (await (await c.get('/api/tasks/proposals')).json()) as TaskProposalView[];
    assert.equal(proposal!.sessionId, proposer);
    assert.equal(proposal!.projectPath, project);
    assert.equal(proposal!.mode, 'create');
    if (proposal!.mode !== 'create') throw new Error('not a create proposal');
    assert.equal(proposal!.draft.text, 'Revisar los precios del carrito');
    const beforeAccept = (await (await c.get('/api/tasks')).json()) as TasksView;
    assert.deepEqual(beforeAccept.open.filter((t) => t.originSessionId === proposer), [], 'the proposal created no task');
    const accepted = await c.post(`/api/tasks/proposals/${proposal!.id}/accept`, { text: 'Revisar los precios con IVA', brief: 'Con IVA' });
    assert.equal(accepted.status, 200);
    const task = (await accepted.json()) as TaskView;
    assert.equal(task.stage, 'backlog');
    assert.equal(task.sessionId, null);
    assert.equal(task.originSessionId, proposer);
    assert.equal(task.createdBySession, true, 'the session wrote the text the person accepted');
    assert.equal(task.project, project);
    assert.equal(task.brief, 'Con IVA');
    assert.deepEqual((await (await c.get('/api/tasks/proposals')).json()) as TaskProposalView[], []);
    assert.equal((await c.post(`/api/tasks/proposals/${proposal!.id}/accept`, {})).status, 404, 'accepted once');

    // Converting a standalone session links it and takes its project and agent.
    const { id: sessionId } = (await (await c.post('/api/sessions', { cwd: project, text: 'Revisa el carrito', permissionMode: 'default', name: 'revisa-carrito' })).json()) as { id: string };
    await until(async () => !!(await (await c.get(`/api/sessions/${encodeURIComponent(sessionId)}`)).json() as { summary?: unknown }).summary, 'the session', 20_000);
    const linked = await c.post('/api/tasks/from-session', { sessionId, text: 'Revisar el carrito', brief: 'Lo último que escribí' });
    assert.equal(linked.status, 200);
    const converted = (await linked.json()) as TaskView;
    assert.equal(converted.stage, 'running');
    assert.equal(converted.sessionId, sessionId);
    assert.equal(converted.originSessionId, sessionId);
    assert.equal(converted.createdBySession, false, 'the person converted the session: no mark');
    assert.equal(converted.project, project);
    assert.equal((await c.post('/api/tasks/from-session', { sessionId, text: 'Otra vez' })).status, 200);
    assert.equal((((await (await c.get('/api/tasks')).json()) as TasksView).open.filter((t) => t.sessionId === sessionId)).length, 1, 'one task per session');
  } finally {
    await c.app.close();
    await cleanup();
  }
});

test('no session tool merges a worktree with main: merging is the person\'s', async () => {
  const { BATTUTA_TOOLS } = await import('../src/shared/mcp-tools.ts');
  assert.equal(BATTUTA_TOOLS.some((name) => /merge|junt/i.test(name)), false);
});

test('the Tareas tools: deliver, the free flow and proposals; with the module off, a session is not given them', async () => {
  const { MODULES, moduleOfTool } = await import('../src/shared/modules.ts');
  for (const name of ['deliver_task', 'create_task', 'list_tasks', 'get_task', 'take_task', 'update_task', 'start_task', 'complete_task', 'reopen_task', 'discard_task', 'propose_task', 'propose_task_update', 'propose_task_removal']) assert.equal(moduleOfTool(name), 'tasks', name);
  const def = MODULES.find((m) => m.id === 'tasks');
  assert.deepEqual(def?.tools, ['deliver_task', 'create_task', 'list_tasks', 'get_task', 'take_task', 'update_task', 'start_task', 'complete_task', 'reopen_task', 'discard_task', 'propose_task', 'propose_task_update', 'propose_task_removal']);
});

test('a proposed update: the diff waits, the person edits it, and accepting applies only that; a person\'s change meanwhile is stale', async () => {
  const { dir, cleanup } = await tempDir();
  const project = join(dir, 'proyecto');
  await mkdir(project, { recursive: true });
  const c = await open(dir);
  try {
    await c.post('/api/projects', { path: project });
    const task = (await (await c.post('/api/tasks', { text: 'Revisar los precios', project, brief: 'Antes' })).json()) as TaskView;
    const { id: proposer } = (await (await c.post('/api/sessions', { cwd: project, text: `proposetaskupdate:${task.id}`, permissionMode: 'default' })).json()) as { id: string };
    await until(async () => ((await (await c.get('/api/tasks/proposals')).json()) as TaskProposalView[]).length === 1, 'the update proposal', 20_000);
    const [proposal] = (await (await c.get('/api/tasks/proposals')).json()) as TaskProposalView[];
    assert.equal(proposal!.mode, 'update');
    if (proposal!.mode !== 'update') throw new Error('not an update proposal');
    assert.equal(proposal!.taskId, task.id);
    assert.equal(proposal!.taskText, 'Revisar los precios');
    assert.deepEqual(proposal!.changes.map((x) => [x.field, x.before, x.after]), [
      ['text', 'Revisar los precios', 'Revisar los precios con IVA'],
      ['brief', 'Antes', 'Con IVA y una nota por diferencia'],
    ]);
    assert.equal((await (await c.get(`/api/tasks/${task.id}`)).json() as TaskDetailView).task.text, 'Revisar los precios', 'nothing changed before the person says yes');
    const accepted = await c.post(`/api/tasks/proposals/${proposal!.id}/accept`, {
      text: 'Revisar los precios con IVA y descuento', brief: 'Lo que apruebo',
    });
    assert.equal(accepted.status, 200);
    const updated = (await accepted.json()) as TaskView;
    assert.equal(updated.text, 'Revisar los precios con IVA y descuento');
    assert.equal(updated.brief, 'Lo que apruebo');
    const history = (await (await c.get(`/api/tasks/${task.id}`)).json()) as TaskDetailView;
    const edited = history.events.find((e) => e.action === 'edited');
    assert.equal(edited?.actor.kind, 'session');
    assert.equal(edited?.actor.id, proposer);
    assert.deepEqual(await (await c.get('/api/tasks/proposals')).json(), []);

    // The person changes the brief after another proposal: accepting it does not overwrite that.
    const other = (await (await c.post('/api/tasks', { text: 'Mirar el stock', project, brief: 'Antes' })).json()) as TaskView;
    const { id: proposer2 } = (await (await c.post('/api/sessions', { cwd: project, text: `proposetaskupdate:${other.id}`, permissionMode: 'default' })).json()) as { id: string };
    await until(async () => ((await (await c.get('/api/tasks/proposals')).json()) as TaskProposalView[]).length === 1, 'the second update proposal', 20_000);
    const [second] = (await (await c.get('/api/tasks/proposals')).json()) as TaskProposalView[];
    assert.equal(second!.mode, 'update');
    assert.equal((await c.post(`/api/tasks/${other.id}`, { brief: 'Lo cambió la persona' })).status, 200);
    const stale = await c.post(`/api/tasks/proposals/${second!.id}/accept`, {});
    assert.equal(stale.status, 409);
    assert.deepEqual(await stale.json(), { error: 'stale', detail: 'brief' });
    assert.equal(((await (await c.get(`/api/tasks/${other.id}`)).json()) as TaskDetailView).task.brief, 'Lo cambió la persona', 'the person\'s change stays');
    assert.equal(((await (await c.get('/api/tasks/proposals')).json()) as TaskProposalView[]).length, 1, 'the proposal still waits');
    assert.equal((await c.post(`/api/tasks/proposals/${second!.id}/discard`, {})).status, 204);
    // The proposing session is only there to make the proposal; it never writes the task itself.
    assert.equal(proposer2.length > 0, true);
  } finally {
    await c.app.close();
    await cleanup();
  }
});

test('a proposed removal: Quitar deletes a task that allows it, and Descartar keeps one with a session', async () => {
  const { dir, cleanup } = await tempDir();
  const project = join(dir, 'proyecto');
  await mkdir(project, { recursive: true });
  const c = await open(dir);
  try {
    await c.post('/api/projects', { path: project });
    const plain = (await (await c.post('/api/tasks', { text: 'Apuntada por error', project })).json()) as TaskView;
    await c.post('/api/sessions', { cwd: project, text: `proposetaskremove:${plain.id}`, permissionMode: 'default' });
    await until(async () => ((await (await c.get('/api/tasks/proposals')).json()) as TaskProposalView[]).length === 1, 'the removal proposal', 20_000);
    const [remove] = (await (await c.get('/api/tasks/proposals')).json()) as TaskProposalView[];
    assert.equal(remove!.mode, 'remove');
    if (remove!.mode !== 'remove') throw new Error('not a removal proposal');
    assert.equal(remove!.removal, 'remove');
    assert.equal((await c.post(`/api/tasks/proposals/${remove!.id}/discard`, {})).status, 204);
    assert.equal((await c.get(`/api/tasks/${plain.id}`)).status, 200, 'discarding the proposal touches nothing');
    // Ask again and accept: it goes for good.
    const { id: sessionId } = (await (await c.post('/api/sessions', { cwd: project, text: `proposetaskremove:${plain.id}`, permissionMode: 'default' })).json()) as { id: string };
    await until(async () => ((await (await c.get('/api/tasks/proposals')).json()) as TaskProposalView[]).length === 1, 'the removal proposal again', 20_000);
    const [again] = (await (await c.get('/api/tasks/proposals')).json()) as TaskProposalView[];
    const removed = await c.post(`/api/tasks/proposals/${again!.id}/accept`, {});
    assert.equal(removed.status, 200);
    assert.deepEqual(await removed.json(), { removed: true, task: null });
    assert.equal((await c.get(`/api/tasks/${plain.id}`)).status, 404);
    assert.equal(sessionId.length > 0, true);

    // A task with a session cannot be Quitar: the proposal asks to discard it, and does.
    const { id: worker } = (await (await c.post('/api/sessions', { cwd: project, text: 'Revisa el carrito', permissionMode: 'default' })).json()) as { id: string };
    const linked = (await (await c.post('/api/tasks/from-session', { sessionId: worker, text: 'Revisar el carrito' })).json()) as TaskView;
    assert.equal(linked.sessionId, worker);
    await c.post('/api/sessions', { cwd: project, text: `proposetaskremove:${linked.id}`, permissionMode: 'default' });
    await until(async () => ((await (await c.get('/api/tasks/proposals')).json()) as TaskProposalView[]).length === 1, 'the removal proposal of a linked task', 20_000);
    const [discard] = (await (await c.get('/api/tasks/proposals')).json()) as TaskProposalView[];
    assert.equal(discard!.mode, 'remove');
    if (discard!.mode !== 'remove') throw new Error('not a removal proposal');
    assert.equal(discard!.removal, 'discard');
    const kept = (await (await c.post(`/api/tasks/proposals/${discard!.id}/accept`, {})).json()) as { removed: boolean; task: TaskView };
    assert.equal(kept.removed, false);
    assert.equal(kept.task.stage, 'discarded');
    const detail = (await (await c.get(`/api/tasks/${linked.id}`)).json()) as TaskDetailView;
    assert.equal(detail.task.stage, 'discarded');
    assert.equal(detail.events.find((e) => e.action === 'discarded')?.actor.kind, 'session');
  } finally {
    await c.app.close();
    await cleanup();
  }
});

test('a proposed subtask: the card names its main task, and accepting creates the slice with its project and group', async () => {
  const { dir, cleanup } = await tempDir();
  const project = join(dir, 'proyecto');
  await mkdir(project, { recursive: true });
  const c = await open(dir);
  try {
    await c.post('/api/projects', { path: project });
    const parent = (await (await c.post('/api/tasks', { text: 'Feature: la tienda', project, group: 'today' })).json()) as TaskView;
    await c.post('/api/sessions', { cwd: project, text: `proposetaskparent:${parent.id}`, permissionMode: 'default' });
    await until(async () => ((await (await c.get('/api/tasks/proposals')).json()) as TaskProposalView[]).length === 1, 'the subtask proposal', 20_000);
    const [proposal] = (await (await c.get('/api/tasks/proposals')).json()) as TaskProposalView[];
    assert.equal(proposal!.mode, 'create');
    if (proposal!.mode !== 'create') throw new Error('not a create proposal');
    assert.equal(proposal!.parentId, parent.id);
    assert.equal(proposal!.parentText, 'Feature: la tienda');
    assert.equal(proposal!.parentProject, project);
    const accepted = await c.post(`/api/tasks/proposals/${proposal!.id}/accept`, {});
    assert.equal(accepted.status, 200);
    const slice = (await accepted.json()) as TaskView;
    assert.equal(slice.parentId, parent.id);
    assert.equal(slice.project, project);
    assert.equal(slice.group, 'today');
    assert.equal(slice.originSessionId, proposal!.sessionId);
    assert.equal(slice.createdBySession, true, 'the proposed subtask carries the mark too');
    const read = (await (await c.get(`/api/tasks/${parent.id}`)).json()) as TaskDetailView;
    assert.deepEqual(read.slices.map((s) => s.id), [slice.id]);
    // A parent that does not exist is refused at the tool, before a card is made.
    const { id: bad } = (await (await c.post('/api/sessions', { cwd: project, text: 'proposetaskparent:nope', permissionMode: 'default' })).json()) as { id: string };
    await until(async () => (await (await c.get(`/api/sessions/${bad}`)).json() as { summary?: { state?: string } }).summary?.state === 'idle', 'the session with the bad parent', 20_000);
    assert.deepEqual(await (await c.get('/api/tasks/proposals')).json(), []);
  } finally {
    await c.app.close();
    await cleanup();
  }
});

test('a proposed task survives a restart, in proposals.json, and leaves when the person discards it', async () => {
  const { dir, cleanup } = await tempDir();
  const project = join(dir, 'proyecto');
  await mkdir(project, { recursive: true });
  let c = await open(dir);
  try {
    await c.post('/api/sessions', { cwd: project, text: 'proposetask', permissionMode: 'default' });
    await until(async () => ((await (await c.get('/api/tasks/proposals')).json()) as TaskProposalView[]).length === 1, 'the proposal', 20_000);
    const [before] = (await (await c.get('/api/tasks/proposals')).json()) as TaskProposalView[];
    await c.app.close();
    c = await open(dir);
    await until(async () => ((await (await c.get('/api/tasks/proposals')).json()) as TaskProposalView[]).length === 1, 'the proposal after the restart', 20_000);
    const [after] = (await (await c.get('/api/tasks/proposals')).json()) as TaskProposalView[];
    assert.equal(after!.id, before!.id);
    assert.equal(after!.mode, 'create');
    assert.equal(before!.mode, 'create');
    if (after!.mode !== 'create' || before!.mode !== 'create') throw new Error('not a create proposal');
    assert.equal(after!.draft.text, before!.draft.text);
    assert.equal((await c.post(`/api/tasks/proposals/${after!.id}/discard`, {})).status, 204);
    assert.deepEqual((await (await c.get('/api/tasks/proposals')).json()) as TaskProposalView[], []);
  } finally {
    await c.app.close();
    await cleanup();
  }
});

test('POST /api/tasks/:id with before: a field that changed meanwhile is 409 stale with the field, nothing written', async () => {
  const { dir, cleanup } = await tempDir();
  const c = await open(dir);
  try {
    const t = (await (await c.post('/api/tasks', { text: 'Informe', brief: 'Uno' })).json()) as TaskView;
    assert.equal((await c.post(`/api/tasks/${t.id}`, { brief: 'De la pestaña A', before: { brief: 'Uno' } })).status, 200);
    const late = await c.post(`/api/tasks/${t.id}`, { brief: 'De la pestaña B', before: { brief: 'Uno' } });
    assert.equal(late.status, 409);
    assert.deepEqual(await late.json(), { error: 'stale', detail: 'brief' });
    assert.equal(((await (await c.get(`/api/tasks/${t.id}`)).json()) as TaskDetailView).task.brief, 'De la pestaña A');
    assert.equal((await c.post(`/api/tasks/${t.id}`, { before: { brief: 'De la pestaña A' } })).status, 400, 'a before alone is not a change');
    assert.equal((await c.post(`/api/tasks/${t.id}`, { brief: 'Sin before' })).status, 200, 'without before, as always');
  } finally { await c.app.close(); await cleanup(); }
});

test('GET /api/tasks/:id/events/:eventId: what an edit kept of the brief; another task or an old event is 404', async () => {
  const { dir, cleanup } = await tempDir();
  const c = await open(dir);
  try {
    const t = (await (await c.post('/api/tasks', { text: 'Informe', brief: 'Uno' })).json()) as TaskView;
    const other = (await (await c.post('/api/tasks', { text: 'Otra' })).json()) as TaskView;
    assert.equal((await c.post(`/api/tasks/${t.id}`, { brief: 'Dos', before: { brief: 'Uno' } })).status, 200);
    const { events } = (await (await c.get(`/api/tasks/${t.id}`)).json()) as TaskDetailView;
    const edited = events.find((e) => e.action === 'edited')!;
    assert.deepEqual(edited.kept, ['brief']);
    const r = await c.get(`/api/tasks/${t.id}/events/${edited.id}`);
    assert.equal(r.status, 200);
    assert.deepEqual(await r.json(), { changes: [{ field: 'brief', before: 'Uno', after: 'Dos' }], cut: [] });
    assert.equal((await c.get(`/api/tasks/${other.id}/events/${edited.id}`)).status, 404);
    const created = events.find((e) => e.action === 'created')!;
    assert.equal((await c.get(`/api/tasks/${t.id}/events/${created.id}`)).status, 404);
    // Recovering is the same edit as any other: the old text goes back with what the panel read.
    const back = await c.post(`/api/tasks/${t.id}`, { brief: 'Uno', before: { brief: 'Dos' } });
    assert.equal(((await back.json()) as TaskView).brief, 'Uno');
  } finally { await c.app.close(); await cleanup(); }
});
