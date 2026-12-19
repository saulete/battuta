import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { SqliteDataStore } from '../src/system/data-store-sqlite.ts';
import { guardDataStore } from '../src/core/data-store.ts';
import { isDirectory } from '../src/system/fsinfo.ts';
import { PermissionRules } from '../src/core/permissions.ts';
import { SessionManager, SessionError } from '../src/core/sessions.ts';
import { FakeEngine } from '../src/engine/fake.ts';
import { makeT } from '../src/shared/i18n/t.ts';
import { dropWorktree, makeWorktree, type NewWorktreeDeps } from '../src/core/new-worktree.ts';
import { Team } from '../src/core/team/index.ts';
import { defaultSettings } from '../src/core/prefs.ts';
import type { WorktreeView } from '../src/core/worktrees.ts';
import { mainCheckout } from '../src/system/git.ts';
import { taskServiceFor } from '../src/core/tasks/setup.ts';
import { taskTeamFor } from '../src/server/task-wiring.ts';
import { existingTaskWorktree } from '../src/core/task-worktree.ts';
import { taskWorktreeName } from '../src/shared/tasks.ts';
import { tempDir } from './helpers.ts';

const ANA = { id: 'ana', name: 'Ana' };

test('a slice starts in a real Battuta worktree, made in its repository', { timeout: 120_000 }, async () => {
  const { dir, cleanup } = await tempDir();
  const repo = join(dir, 'repo');
  await mkdir(repo, { recursive: true });
  await writeFile(join(repo, 'README.md'), '# La tienda\n');
  execFileSync('git', ['init', '-q', repo], { stdio: 'pipe' });
  execFileSync('git', ['-C', repo, 'add', 'README.md'], { stdio: 'pipe' });
  execFileSync('git', ['-C', repo, '-c', 'user.name=Test', '-c', 'user.email=test@example.com', 'commit', '-q', '-m', 'init'], { stdio: 'pipe' });

  const rules = new PermissionRules(dir);
  await rules.load();
  const raw = new SqliteDataStore({ file: join(dir, 'store.sqlite'), idleMs: 0 });
  const made: string[] = [];
  const deps: NewWorktreeDeps = {
    forbidden: async () => false,
    repoTrusted: async () => true,
    owners: { record: () => {}, forget: () => {} },
  };
  let n = 0;
  const mgr = new SessionManager({
    engine: new FakeEngine(), home: dir, rules, notify: () => {}, env: {}, claudePath: undefined, appVersion: '0',
    publish: () => {}, newId: () => `00000000-0000-4000-8000-${String(++n).padStart(12, '0')}`, t: makeT('es'),
    newWorktree: async (cwd, name) => {
      const w = await makeWorktree(deps, cwd, name, 'remote-default');
      made.push(w.root);
      return { cwd: w.cwd, undo: async () => { await dropWorktree(deps, w).catch(() => false); } };
    },
  });
  await mgr.load();
  const svc = taskServiceFor({
    store: guardDataStore(raw, ANA), person: ANA, sessions: () => mgr, folderExists: isDirectory,
    projectAllowed: async (ref) => ref, worktreeReady: async () => true,
  });
  try {
    const parent = await svc.add('Feature: la tienda', { project: repo });
    const { slice } = await svc.addSlice(parent.id, 'Rebanada: los pagos');
    const started = await svc.start(slice.id, { project: repo });
    const name = taskWorktreeName(slice.text, slice.id);
    assert.equal(made.length, 1, 'Battuta made one worktree');
    const root = made[0]!;
    assert.ok(root.endsWith(join('.battuta-worktrees', name)), 'in its own folder');
    assert.equal(await isDirectory(root), true, 'the worktree exists on disk');
    assert.equal(await readFile(join(root, 'README.md'), 'utf8'), '# La tienda\n', 'it has the checkout at HEAD');
    const summary = mgr.view(started.sessionId!)!.summary;
    assert.equal(summary.cwd, root, 'the session starts inside it');
    assert.equal(summary.projectPath, repo, 'still its project\'s');
    assert.equal(summary.worktree, name);
  } finally {
    await mgr.flush().catch(() => {});
    await rules.flush().catch(() => {});
    await raw.close();
    await cleanup();
  }
});

/** A manager whose new worktrees are recorded, and the team and task service over it. */
async function daughterRig(dir: string, made: string[], o: { worktreesOff?: boolean } = {}) {
  const rules = new PermissionRules(dir);
  await rules.load();
  const deps: NewWorktreeDeps = {
    forbidden: async () => false,
    repoTrusted: async () => true,
    owners: { record: () => {}, forget: () => {} },
  };
  let n = 0;
  const mgr = new SessionManager({
    engine: new FakeEngine(), home: dir, rules, notify: () => {}, env: {}, claudePath: undefined, appVersion: '0',
    publish: () => {}, newId: () => `00000000-0000-4000-8000-${String(++n).padStart(12, '0')}`, t: makeT('es'),
    newWorktree: async (cwd, name) => {
      if (o.worktreesOff) throw new SessionError('worktrees-off');
      const w = await makeWorktree(deps, cwd, name, 'remote-default').catch((e: unknown) => {
        const code = e instanceof Error ? e.message : '';
        if (code === 'name-taken') throw new SessionError('worktree-name-taken');
        throw e;
      });
      made.push(w.root);
      return { cwd: w.cwd, undo: async () => { await dropWorktree(deps, w).catch(() => false); } };
    },
  });
  await mgr.load();
  return { mgr, rules };
}

async function daughterTeam(dir: string, mgr: SessionManager, trees?: () => Promise<WorktreeView[]>) {
  const settings = defaultSettings();
  const team = new Team(join(dir, 'team.json'), {
    settings, save: async () => {}, sessions: () => mgr.list(), session: (id) => mgr.view(id)?.summary ?? null,
    launch: async (o) => mgr.create(o), note: () => {}, text: () => '', send: async () => {},
    cap: { spend: () => true, refund: () => {} }, answer: async () => ({}), attributeRule: async () => {},
    interrupt: async () => {}, close: async () => {}, archive: async () => {},
    ...(trees ? { worktrees: trees } : {}),
  });
  await team.load();
  return team;
}

test('a task started as a daughter makes its worktree in the task\'s own project', { timeout: 120_000 }, async () => {
  const { dir, cleanup } = await tempDir();
  const repoA = join(dir, 'proyecto-a');
  const repoB = join(dir, 'proyecto-b');
  for (const repo of [repoA, repoB]) {
    await mkdir(repo, { recursive: true });
    await writeFile(join(repo, 'README.md'), `# ${repo}\n`);
    execFileSync('git', ['init', '-q', repo], { stdio: 'pipe' });
    execFileSync('git', ['-C', repo, 'add', 'README.md'], { stdio: 'pipe' });
    execFileSync('git', ['-C', repo, '-c', 'user.name=Test', '-c', 'user.email=test@example.com', 'commit', '-q', '-m', 'init'], { stdio: 'pipe' });
  }
  const made: string[] = [];
  const { mgr, rules } = await daughterRig(dir, made);
  const raw = new SqliteDataStore({ file: join(dir, 'store.sqlite'), idleMs: 0 });
  const team = await daughterTeam(dir, mgr);
  const svc = taskServiceFor({
    store: guardDataStore(raw, ANA), person: ANA, sessions: () => mgr, folderExists: isDirectory,
    projectAllowed: async (ref) => ref, isRepo: async (path) => (await mainCheckout(path)) !== null,
    worktreeReady: async (path) => (await mainCheckout(path)) !== null,
    team: taskTeamFor(() => team),
  });
  const coord = await mgr.create({ cwd: repoA, text: 'coordina', permissionMode: 'default' });
  await team.setEnabled(coord, true);
  try {
    const task = await svc.add('Tarea en B', { project: repoB });
    const started = await svc.start(task.id, { project: repoB, parentSession: true }, { kind: 'session', id: coord, for: ANA.id });
    const name = taskWorktreeName(task.text, task.id);
    assert.equal(made.length, 1, 'Battuta made one worktree');
    // By the project's own folder name: git gives the long form of a path that Windows' TEMP writes short.
    assert.ok(made[0]!.endsWith(join('proyecto-b', '.battuta-worktrees', name)), 'it is in the task\'s project, not the coordinator\'s');
    const summary = mgr.view(started.sessionId!)!.summary;
    assert.equal(summary.cwd, made[0]!);
    assert.equal(summary.projectPath, repoB);
    assert.equal(summary.worktree, name);
    assert.equal(summary.parentId, coord);
  } finally {
    await mgr.flush().catch(() => {});
    await rules.flush().catch(() => {});
    await raw.close();
    await cleanup();
  }
});

test('a task started as a daughter without git works in the project folder', { timeout: 120_000 }, async () => {
  const { dir, cleanup } = await tempDir();
  const plain = join(dir, 'sin-git');
  await mkdir(plain, { recursive: true });
  const made: string[] = [];
  const { mgr, rules } = await daughterRig(dir, made);
  const raw = new SqliteDataStore({ file: join(dir, 'store.sqlite'), idleMs: 0 });
  const team = await daughterTeam(dir, mgr);
  const svc = taskServiceFor({
    store: guardDataStore(raw, ANA), person: ANA, sessions: () => mgr, folderExists: isDirectory,
    projectAllowed: async (ref) => ref, isRepo: async (path) => (await mainCheckout(path)) !== null,
    worktreeReady: async (path) => (await mainCheckout(path)) !== null,
    team: taskTeamFor(() => team),
  });
  const coord = await mgr.create({ cwd: plain, text: 'coordina', permissionMode: 'default' });
  await team.setEnabled(coord, true);
  try {
    const task = await svc.add('Tarea sin git', { project: plain });
    const started = await svc.start(task.id, { project: plain, parentSession: true }, { kind: 'session', id: coord, for: ANA.id });
    assert.equal(made.length, 0, 'no worktree was made');
    const summary = mgr.view(started.sessionId!)!.summary;
    assert.equal(summary.cwd, plain);
    assert.equal(summary.projectPath, plain);
    assert.equal(summary.worktree, null);
    assert.equal(summary.parentId, coord);
  } finally {
    await mgr.flush().catch(() => {});
    await rules.flush().catch(() => {});
    await raw.close();
    await cleanup();
  }
});

test('with the Worktrees module off, a daughter in a git project works in the folder', { timeout: 120_000 }, async () => {
  const { dir, cleanup } = await tempDir();
  const repo = join(dir, 'repo');
  await mkdir(repo, { recursive: true });
  execFileSync('git', ['init', '-q', repo], { stdio: 'pipe' });
  const made: string[] = [];
  const { mgr, rules } = await daughterRig(dir, made, { worktreesOff: true });
  const raw = new SqliteDataStore({ file: join(dir, 'store.sqlite'), idleMs: 0 });
  const team = await daughterTeam(dir, mgr);
  const svc = taskServiceFor({
    store: guardDataStore(raw, ANA), person: ANA, sessions: () => mgr, folderExists: isDirectory,
    projectAllowed: async (ref) => ref, isRepo: async (path) => (await mainCheckout(path)) !== null,
    worktreeReady: async () => false,
    team: taskTeamFor(() => team),
  });
  const coord = await mgr.create({ cwd: repo, text: 'coordina', permissionMode: 'default' });
  await team.setEnabled(coord, true);
  try {
    const task = await svc.add('Oficina con git', { project: repo });
    const started = await svc.start(task.id, { project: repo, parentSession: true }, { kind: 'session', id: coord, for: ANA.id });
    assert.equal(made.length, 0, 'no worktree was asked');
    const summary = mgr.view(started.sessionId!)!.summary;
    assert.equal(summary.cwd, repo);
    assert.equal(summary.worktree, null);
  } finally {
    await mgr.flush().catch(() => {});
    await rules.flush().catch(() => {});
    await raw.close();
    await cleanup();
  }
});

test('with git and Worktrees off, a slice works in the project folder, also as a daughter', { timeout: 120_000 }, async () => {
  const { dir, cleanup } = await tempDir();
  const repo = join(dir, 'repo');
  await mkdir(repo, { recursive: true });
  await writeFile(join(repo, 'README.md'), '# r\n');
  execFileSync('git', ['init', '-q', repo], { stdio: 'pipe' });
  execFileSync('git', ['-C', repo, 'add', 'README.md'], { stdio: 'pipe' });
  execFileSync('git', ['-C', repo, '-c', 'user.name=Test', '-c', 'user.email=test@example.com', 'commit', '-q', '-m', 'init'], { stdio: 'pipe' });
  const made: string[] = [];
  const { mgr, rules } = await daughterRig(dir, made, { worktreesOff: true });
  const raw = new SqliteDataStore({ file: join(dir, 'store.sqlite'), idleMs: 0 });
  const team = await daughterTeam(dir, mgr);
  const svc = taskServiceFor({
    store: guardDataStore(raw, ANA), person: ANA, sessions: () => mgr, folderExists: isDirectory,
    projectAllowed: async (ref) => ref, worktreeReady: async () => false,
    team: taskTeamFor(() => team),
  });
  const coord = await mgr.create({ cwd: repo, text: 'coordina', permissionMode: 'default' });
  await team.setEnabled(coord, true);
  try {
    const feature = await svc.add('Feature', { project: repo });
    const { slice } = await svc.addSlice(feature.id, 'Rebanada');
    const started = await svc.start(slice.id, { project: repo, parentSession: true }, { kind: 'session', id: coord, for: ANA.id });
    assert.equal(made.length, 0, 'no worktree was asked');
    const summary = mgr.view(started.sessionId!)!.summary;
    assert.equal(summary.cwd, repo);
    assert.equal(summary.worktree, null);
    assert.equal((await svc.detail(slice.id)).task.startError, null);
  } finally {
    await mgr.flush().catch(() => {});
    await rules.flush().catch(() => {});
    await raw.close();
    await cleanup();
  }
});

test('a non-daughter slice reuses its Battuta worktree on restart, or takes a suffix', { timeout: 120_000 }, async () => {
  for (const reuse of [true, false]) {
    const { dir, cleanup } = await tempDir();
    const repo = join(dir, 'repo');
    await mkdir(repo, { recursive: true });
    await writeFile(join(repo, 'README.md'), '# r\n');
    execFileSync('git', ['init', '-q', repo], { stdio: 'pipe' });
    execFileSync('git', ['-C', repo, 'add', 'README.md'], { stdio: 'pipe' });
    execFileSync('git', ['-C', repo, '-c', 'user.name=Test', '-c', 'user.email=test@example.com', 'commit', '-q', '-m', 'init'], { stdio: 'pipe' });
    const made: string[] = [];
    const { mgr, rules } = await daughterRig(dir, made);
    const raw = new SqliteDataStore({ file: join(dir, 'store.sqlite'), idleMs: 0 });
    const svc = taskServiceFor({
      store: guardDataStore(raw, ANA), person: ANA, sessions: () => mgr, folderExists: isDirectory,
      projectAllowed: async (ref) => ref, worktreeReady: async () => true,
      existingWorktree: async (_project, name) => {
        const path = reuse ? made.find((one) => basename(one) === name) : null;
        return path ? { cwd: path, name: basename(path) } : null;
      },
    });
    try {
      const feature = await svc.add('Feature', { project: repo });
      const { slice } = await svc.addSlice(feature.id, `Reusa ${reuse}`);
      const first = await svc.start(slice.id, { project: repo });
      await svc.complete(slice.id);
      await svc.reopen(slice.id);
      const again = await svc.start(slice.id, { project: repo });
      if (reuse) {
        assert.equal(made.length, 1, 'the worktree is reused');
        const summary = mgr.view(again.sessionId!)!.summary;
        assert.equal(summary.cwd, made[0]);
        assert.equal(summary.worktree, basename(made[0]!), 'the session records the worktree name');
      } else {
        assert.equal(made.length, 2, 'the old branch forces another name');
        assert.ok(basename(made[1]!).endsWith('-2'));
        const summary = mgr.view(again.sessionId!)!.summary;
        assert.equal(summary.cwd, made[1]);
        assert.equal(summary.worktree, basename(made[1]!));
      }
      assert.ok(first.sessionId && again.sessionId);
    } finally {
      await mgr.flush().catch(() => {});
      await rules.flush().catch(() => {});
      await raw.close();
      await cleanup();
    }
  }
});

test('a non-daughter slice reuses its -2 worktree when the base is gone but its branch remains', { timeout: 120_000 }, async () => {
  const { dir, cleanup } = await tempDir();
  const repo = join(dir, 'repo');
  await mkdir(repo, { recursive: true });
  await writeFile(join(repo, 'README.md'), '# r\n');
  execFileSync('git', ['init', '-q', repo], { stdio: 'pipe' });
  execFileSync('git', ['-C', repo, 'add', 'README.md'], { stdio: 'pipe' });
  execFileSync('git', ['-C', repo, '-c', 'user.name=Test', '-c', 'user.email=test@example.com', 'commit', '-q', '-m', 'init'], { stdio: 'pipe' });
  const made: string[] = [];
  const { mgr, rules } = await daughterRig(dir, made);
  const raw = new SqliteDataStore({ file: join(dir, 'store.sqlite'), idleMs: 0 });
  const svc = taskServiceFor({
    store: guardDataStore(raw, ANA), person: ANA, sessions: () => mgr, folderExists: isDirectory,
    projectAllowed: async (ref) => ref, worktreeReady: async () => true,
    existingWorktree: async (_project, name) => {
      const path = made.find((one) => basename(one) === name);
      if (!path || !(await isDirectory(path))) return null;
      const busy = mgr.list().some((s) => s.status === 'open' && (s.cwd === path || s.cwd.startsWith(`${path}/`)));
      return busy ? null : { cwd: path, name: basename(path) };
    },
  });
  let blocker: string | null = null;
  try {
    const feature = await svc.add('Feature', { project: repo });
    const { slice } = await svc.addSlice(feature.id, 'Reusa dos');
    await svc.start(slice.id, { project: repo });
    blocker = await mgr.create({ cwd: made[0]!, text: 'mirando', permissionMode: 'default' });
    await svc.complete(slice.id);
    await svc.reopen(slice.id);
    const second = await svc.start(slice.id, { project: repo });
    assert.equal(made.length, 2, 'the busy base makes a -2');
    assert.equal(mgr.view(second.sessionId!)!.summary.cwd, made[1]);
    await svc.complete(slice.id);
    await mgr.close(blocker);
    blocker = null;
    await svc.reopen(slice.id);
    execFileSync('git', ['-C', repo, 'worktree', 'remove', '--force', made[0]!], { stdio: 'pipe' });
    const third = await svc.start(slice.id, { project: repo });
    assert.equal(made.length, 2, 'the -2 is reused, not a -3');
    const summary = mgr.view(third.sessionId!)!.summary;
    assert.equal(summary.cwd, made[1]);
    assert.equal(summary.worktree, basename(made[1]!));
  } finally {
    if (blocker) await mgr.close(blocker).catch(() => {});
    await mgr.flush().catch(() => {});
    await rules.flush().catch(() => {});
    await raw.close();
    await cleanup();
  }
});

test('the real worktree helper refuses one with an open session inside or one not Battuta\'s', async () => {
  const path = '/repo/.battuta-worktrees/reusa-12345678';
  const repo = '/repo';
  const tree = (owner: 'ours' | 'foreign') => ({ path, repo, owner } as WorktreeView);
  const sessions = (open: boolean, cwd = path) => (() => (open ? [{ id: 's', status: 'open', cwd }] : [])) as never;
  assert.deepEqual(
    await existingTaskWorktree(async () => [tree('ours')], sessions(false), repo, 'reusa-12345678'),
    { cwd: path, name: 'reusa-12345678' },
  );
  assert.equal(await existingTaskWorktree(async () => [tree('ours')], sessions(true), repo, 'reusa-12345678'), null, 'an open session inside blocks it');
  assert.equal(await existingTaskWorktree(async () => [tree('ours')], sessions(true, `${path}/`), repo, 'reusa-12345678'), null, 'a trailing slash is the same folder');
  assert.equal(await existingTaskWorktree(async () => [{ ...tree('ours'), path: `${path}/` }], sessions(true), repo, 'reusa-12345678'), null, 'a worktree path with a trailing slash is the same folder');
  assert.equal(await existingTaskWorktree(async () => [tree('foreign')], sessions(false), repo, 'reusa-12345678'), null, 'another tool\'s worktree is not reused');
});

test('a slice without git that starts as a daughter works in the project folder', { timeout: 120_000 }, async () => {
  const { dir, cleanup } = await tempDir();
  const plain = join(dir, 'sin-git');
  await mkdir(plain, { recursive: true });
  const made: string[] = [];
  const { mgr, rules } = await daughterRig(dir, made);
  const raw = new SqliteDataStore({ file: join(dir, 'store.sqlite'), idleMs: 0 });
  const team = await daughterTeam(dir, mgr);
  const svc = taskServiceFor({
    store: guardDataStore(raw, ANA), person: ANA, sessions: () => mgr, folderExists: isDirectory,
    projectAllowed: async (ref) => ref, isRepo: async () => false, worktreeReady: async () => false,
    team: taskTeamFor(() => team),
  });
  const coord = await mgr.create({ cwd: plain, text: 'coordina', permissionMode: 'default' });
  await team.setEnabled(coord, true);
  try {
    const feature = await svc.add('Feature', { project: plain });
    const { slice } = await svc.addSlice(feature.id, 'Rebanada');
    const started = await svc.start(slice.id, { project: plain, parentSession: true }, { kind: 'session', id: coord, for: ANA.id });
    assert.equal(made.length, 0, 'no worktree was asked');
    const summary = mgr.view(started.sessionId!)!.summary;
    assert.equal(summary.cwd, plain);
    assert.equal(summary.worktree, null);
    const after = await svc.detail(slice.id);
    assert.equal(after.task.stage, 'running');
    assert.equal(after.task.startError, null);
  } finally {
    await mgr.flush().catch(() => {});
    await rules.flush().catch(() => {});
    await raw.close();
    await cleanup();
  }
});

test('reopening and starting again as a daughter reuses the worktree it still has', { timeout: 120_000 }, async () => {
  const { dir, cleanup } = await tempDir();
  const repo = join(dir, 'repo');
  await mkdir(repo, { recursive: true });
  await writeFile(join(repo, 'README.md'), '# r\n');
  execFileSync('git', ['init', '-q', repo], { stdio: 'pipe' });
  execFileSync('git', ['-C', repo, 'add', 'README.md'], { stdio: 'pipe' });
  execFileSync('git', ['-C', repo, '-c', 'user.name=Test', '-c', 'user.email=test@example.com', 'commit', '-q', '-m', 'init'], { stdio: 'pipe' });
  const made: string[] = [];
  const { mgr, rules } = await daughterRig(dir, made);
  const raw = new SqliteDataStore({ file: join(dir, 'store.sqlite'), idleMs: 0 });
  const team = await daughterTeam(dir, mgr, async () => made.map((path) => ({ path, owner: 'ours', repo } as WorktreeView)));
  const svc = taskServiceFor({
    store: guardDataStore(raw, ANA), person: ANA, sessions: () => mgr, folderExists: isDirectory,
    projectAllowed: async (ref) => ref, isRepo: async (path) => (await mainCheckout(path)) !== null,
    worktreeReady: async (path) => (await mainCheckout(path)) !== null,
    team: taskTeamFor(() => team),
  });
  const coord = await mgr.create({ cwd: repo, text: 'coordina', permissionMode: 'default' });
  await team.setEnabled(coord, true);
  try {
    const task = await svc.add('Otra vez', { project: repo });
    const actor = { kind: 'session' as const, id: coord, for: ANA.id };
    await svc.start(task.id, { project: repo, parentSession: true }, actor);
    await svc.complete(task.id); await svc.reopen(task.id);
    const again = await svc.start(task.id, { project: repo, parentSession: true }, actor);
    assert.equal(made.length, 1, 'the worktree was reused, not made again');
    const summary = mgr.view(again.sessionId!)!.summary;
    assert.equal(summary.cwd, made[0]);
    assert.equal(summary.worktree, taskWorktreeName(task.text, task.id));
  } finally {
    await mgr.flush().catch(() => {});
    await rules.flush().catch(() => {});
    await raw.close();
    await cleanup();
  }
});

test('when the worktree is gone but its branch is not, a second start gets its own name', { timeout: 120_000 }, async () => {
  const { dir, cleanup } = await tempDir();
  const repo = join(dir, 'repo');
  await mkdir(repo, { recursive: true });
  await writeFile(join(repo, 'README.md'), '# r\n');
  execFileSync('git', ['init', '-q', repo], { stdio: 'pipe' });
  execFileSync('git', ['-C', repo, 'add', 'README.md'], { stdio: 'pipe' });
  execFileSync('git', ['-C', repo, '-c', 'user.name=Test', '-c', 'user.email=test@example.com', 'commit', '-q', '-m', 'init'], { stdio: 'pipe' });
  const made: string[] = [];
  const { mgr, rules } = await daughterRig(dir, made);
  const raw = new SqliteDataStore({ file: join(dir, 'store.sqlite'), idleMs: 0 });
  const team = await daughterTeam(dir, mgr, async () => []);
  const svc = taskServiceFor({
    store: guardDataStore(raw, ANA), person: ANA, sessions: () => mgr, folderExists: isDirectory,
    projectAllowed: async (ref) => ref, isRepo: async (path) => (await mainCheckout(path)) !== null,
    worktreeReady: async (path) => (await mainCheckout(path)) !== null,
    team: taskTeamFor(() => team),
  });
  const coord = await mgr.create({ cwd: repo, text: 'coordina', permissionMode: 'default' });
  await team.setEnabled(coord, true);
  try {
    const task = await svc.add('Otra vez sin sitio', { project: repo });
    const actor = { kind: 'session' as const, id: coord, for: ANA.id };
    await svc.start(task.id, { project: repo, parentSession: true }, actor);
    await svc.complete(task.id); await svc.reopen(task.id);
    const again = await svc.start(task.id, { project: repo, parentSession: true }, actor);
    assert.equal(made.length, 2, 'a second worktree was made, with another name');
    assert.ok(made[1]!.endsWith(`${taskWorktreeName(task.text, task.id)}-2`), made[1]);
    assert.equal(mgr.view(again.sessionId!)!.summary.cwd, made[1]);
  } finally {
    await mgr.flush().catch(() => {});
    await rules.flush().catch(() => {});
    await raw.close();
    await cleanup();
  }
});

test('after a restart of the real manager the task still points to the daughter, and she still answers', { timeout: 120_000 }, async () => {
  const { dir, cleanup } = await tempDir();
  const plain = join(dir, 'proyecto');
  await mkdir(plain, { recursive: true });
  const made: string[] = [];
  const { mgr, rules } = await daughterRig(dir, made);
  const raw = new SqliteDataStore({ file: join(dir, 'store.sqlite'), idleMs: 0 });
  const team = await daughterTeam(dir, mgr);
  const svc = taskServiceFor({
    store: guardDataStore(raw, ANA), person: ANA, sessions: () => mgr, folderExists: isDirectory,
    projectAllowed: async (ref) => ref, isRepo: async () => false, worktreeReady: async () => false,
    team: taskTeamFor(() => team),
  });
  const coord = await mgr.create({ cwd: plain, text: 'coordina', permissionMode: 'default' });
  await team.setEnabled(coord, true);
  let againMgr: SessionManager | null = null;
  try {
    const task = await svc.add('Sobrevive', { project: plain });
    const started = await svc.start(task.id, { project: plain, parentSession: true }, { kind: 'session', id: coord, for: ANA.id });
    const child = started.sessionId!;
    await mgr.flush();
    againMgr = (await daughterRig(dir, made)).mgr;
    const againTeam = await daughterTeam(dir, againMgr);
    const again = taskServiceFor({
      store: guardDataStore(raw, ANA), person: ANA, sessions: () => againMgr!, folderExists: isDirectory,
      projectAllowed: async (ref) => ref, isRepo: async () => false, worktreeReady: async () => false,
      team: taskTeamFor(() => againTeam),
    });
    assert.equal(againMgr.view(child)?.summary.parentId, coord, 'the daughter still answers to the coordinator');
    assert.equal(againTeam.enabled(coord), true, 'the team switch survives');
    const after = await again.detail(task.id);
    assert.equal(after.task.sessionId, child);
    assert.equal(after.task.session?.id, child, 'the task reads the daughter after the restart');
  } finally {
    await againMgr?.flush().catch(() => {});
    await mgr.flush().catch(() => {});
    await rules.flush().catch(() => {});
    await raw.close();
    await cleanup();
  }
});
