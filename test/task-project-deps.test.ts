import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Projects } from '../src/core/projects.ts';
import { guardDataStore } from '../src/core/data-store.ts';
import type { TaskTexts } from '../src/core/tasks/service.ts';
import { taskProjectDeps } from '../src/server/task-project-deps.ts';
import { taskWiring } from '../src/server/task-wiring.ts';
import { makeT } from '../src/shared/i18n/t.ts';
import { ANA, loopStore } from './tasks-helpers.ts';
import { tempDir } from './helpers.ts';

test('the project adapter: only a known, present, visible project; a system folder is never one', async () => {
  const projects = {
    list: async () => [
      { id: 'p1', path: '/proj', name: 'Proyecto', exists: true, hidden: false },
      { id: 'p2', path: '/hidden', name: 'Oculto', exists: true, hidden: true },
      { id: 'p3', path: '/gone', name: 'Ido', exists: false, hidden: false },
      { id: 'p4', path: '/home/ana', name: 'Casa', exists: true, hidden: false },
    ],
  } as unknown as Projects;
  const d = taskProjectDeps(projects, '/home/ana', { on: () => true });
  assert.equal(await d.resolveProject('p1'), '/proj');
  assert.equal(await d.resolveProject('/proj'), '/proj');
  assert.equal(await d.resolveProject('p2'), null, 'a hidden project is not offered');
  assert.equal(await d.resolveProject('p3'), null, 'a project that is gone is not offered');
  assert.equal(await d.resolveProject('/nope'), null);
  assert.equal(await d.resolveProject('p4'), '/home/ana', 'a known project can be a folder of the system…');
  assert.equal(d.isSystemFolder('/home/ana'), true, '…and then it is still refused');
  assert.equal(d.isSystemFolder('/proj'), false);
});

test('worktreeReady follows the Office and Development modules, and git', async () => {
  const { dir, cleanup } = await tempDir();
  const repo = join(dir, 'repo');
  const plain = join(dir, 'plain');
  await mkdir(repo, { recursive: true });
  await mkdir(plain, { recursive: true });
  execFileSync('git', ['init', '-q', repo], { stdio: 'pipe' });
  try {
    const projects = { list: async () => [] } as unknown as Projects;
    const office = taskProjectDeps(projects, '/home/ana', { on: (id) => id !== 'worktrees' && id !== 'vcs' });
    assert.equal(await office.worktreeReady(repo), false, 'Office: no Worktrees or Control de versiones');
    const development = taskProjectDeps(projects, '/home/ana', { on: () => true });
    assert.equal(await development.worktreeReady(repo), true, 'Development: git and both modules');
    assert.equal(await development.worktreeReady(plain), false, 'no git, no worktree');
  } finally {
    await cleanup();
  }
});

test('taskWiring composes the project check the service uses: a system folder is refused, a project passes', async () => {
  const { raw, svc, close } = await loopStore();
  try {
    const loose = await svc.add('Suelta');
    let current = '/sys';
    const sessions = {
      view: (id: string) => ({
        summary: {
          id, origin: 'human', projectPath: current, assistant: 'opencode',
          state: 'running', status: 'open', lastTurnOk: null, cwd: current, asks: [], startError: null,
        },
      }),
    };
    const wiring = taskWiring({
      store: guardDataStore(raw, ANA), person: ANA, sessions: () => sessions as never, folderExists: async () => true,
      publish: () => {}, shown: () => [], texts: makeT('es') as TaskTexts,
      resolveProject: async (ref) => (ref === '/sys' || ref === '/proj' ? ref : null),
      isSystemFolder: (path) => path === '/sys',
    });
    current = '/sys';
    const takeSystem = wiring.tools('s1').find((tool) => tool.name === 'take_task');
    const no = await takeSystem!.run({ taskId: loose.id });
    const noText = typeof no === 'string' ? no : no.text;
    assert.ok(typeof no !== 'string' && no.isError === true, 'the wiring refuses the session\'s own system folder');
    assert.ok(noText.includes('system folder'), `the reason says why: ${noText}`);
    const createSystem = wiring.tools('s1').find((tool) => tool.name === 'create_task');
    const made = await createSystem!.run({ text: 'Desde casa' });
    const madeText = typeof made === 'string' ? made : made.text;
    assert.ok(typeof made !== 'string' && made.isError === true, 'creating in the session\'s system folder is refused');
    assert.ok(madeText.includes('system folder'), madeText);
    const listSystem = wiring.tools('s1').find((tool) => tool.name === 'list_tasks');
    const listed = await listSystem!.run({});
    const listedText = typeof listed === 'string' ? listed : listed.text;
    assert.ok(typeof listed !== 'string' && listed.isError === true, 'listing the session\'s system folder is refused');
    assert.ok(listedText.includes('system folder'), listedText);
    current = '/proj';
    const takeOk = wiring.tools('s1').find((tool) => tool.name === 'take_task');
    const ok = await takeOk!.run({ taskId: loose.id });
    assert.ok(typeof ok === 'string', typeof ok === 'string' ? '' : ok.text);
    assert.equal((await svc.detail(loose.id)).task.project, '/proj');
    // Reading is the person's own store: a task of theirs is read whatever folder it names.
    const sysTask = await svc.add('Casa', { project: '/sys' });
    const get = wiring.tools('s1').find((tool) => tool.name === 'get_task');
    const read = await get!.run({ taskId: sysTask.id });
    assert.ok(typeof read === 'string', typeof read === 'string' ? '' : read.text);
    assert.ok((read as string).includes('Casa'));
  } finally { await close(); }
});

test('a wiring without a project resolver fails closed for a session write, take and list', async () => {
  const { raw, svc, close } = await loopStore();
  try {
    const loose = await svc.add('Suelta');
    const sessions = {
      view: (id: string) => ({
        summary: {
          id, origin: 'human', projectPath: '/proj', assistant: 'opencode',
          state: 'running', status: 'open', lastTurnOk: null, cwd: '/proj', asks: [], startError: null,
        },
      }),
    };
    const wiring = taskWiring({
      store: guardDataStore(raw, ANA), person: ANA, sessions: () => sessions as never, folderExists: async () => true,
      publish: () => {}, shown: () => [], texts: makeT('es') as TaskTexts,
    });
    const create = wiring.tools('s1').find((tool) => tool.name === 'create_task');
    const out = await create!.run({ text: 'Sin resolvedor' });
    assert.ok(typeof out !== 'string' && out.isError === true, 'without a resolver, a session does not write a project');
    const take = wiring.tools('s1').find((tool) => tool.name === 'take_task');
    const took = await take!.run({ taskId: loose.id });
    assert.ok(typeof took !== 'string' && took.isError === true, 'without a resolver, a session does not take a project');
    const list = wiring.tools('s1').find((tool) => tool.name === 'list_tasks');
    const listed = await list!.run({});
    assert.ok(typeof listed !== 'string' && listed.isError === true, 'without a resolver, a session does not list a project');
    // A resolver alone is not enough: without the system-folder check, it fails closed too.
    const half = taskWiring({
      store: guardDataStore(raw, ANA), person: ANA, sessions: () => sessions as never, folderExists: async () => true,
      publish: () => {}, shown: () => [], texts: makeT('es') as TaskTexts,
      resolveProject: async (ref) => ref,
    });
    const halfCreate = half.tools('s1').find((tool) => tool.name === 'create_task');
    const halfOut = await halfCreate!.run({ text: 'Sin comprobación de sistema' });
    assert.ok(typeof halfOut !== 'string' && halfOut.isError === true, 'a resolver without the system check is not enough');
  } finally { await close(); }
});

test('worktreeReady needs git and the Worktrees and Control de versiones modules', async () => {
  const { dir, cleanup } = await tempDir();
  const repo = join(dir, 'repo');
  await mkdir(repo, { recursive: true });
  await writeFile(join(repo, 'README.md'), '# r\n');
  execFileSync('git', ['init', '-q', repo], { stdio: 'pipe' });
  const projects = { list: async () => [] } as unknown as Projects;
  try {
    const on = taskProjectDeps(projects, dir, { on: (id) => id === 'vcs' || id === 'worktrees' });
    assert.equal(await on.isRepo(repo), true);
    assert.equal(await on.worktreeReady(repo), true);
    const office = taskProjectDeps(projects, dir, { on: () => false });
    assert.equal(await office.isRepo(repo), true, 'git is still known');
    assert.equal(await office.worktreeReady(repo), false, 'but a worktree is not made with the modules off');
    const noVcs = taskProjectDeps(projects, dir, { on: (id) => id === 'worktrees' });
    assert.equal(await noVcs.worktreeReady(repo), false, 'both modules are needed');
  } finally { await cleanup(); }
});
