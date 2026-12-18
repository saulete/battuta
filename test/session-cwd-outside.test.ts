import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, readFile, realpath, symlink, writeFile } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { SessionManager } from '../src/core/sessions.ts';
import { dropWorktree, makeWorktree, type NewWorktreeDeps } from '../src/core/new-worktree.ts';
import { Projects } from '../src/core/projects.ts';
import { FakeEngine } from '../src/engine/fake.ts';
import { PermissionRules } from '../src/core/permissions.ts';
import { forbiddenPaths } from '../src/system/files.ts';
import { localConversationReader } from '../src/system/local-reader.ts';
import { makeT } from '../src/shared/i18n/t.ts';
import { tempDir } from './helpers.ts';
import { until } from './until.ts';

// A session's folder stays in its project or one of its worktrees: a folder the engine
// reports outside of them is not kept, and one saved before in a forbidden place goes back to the
// project at the next launch, said in the chat, instead of closing the session. Inside them, only
// the root of a worktree of the same repository is adopted, never a folder a command went to.

const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-c', 'user.email=a@b.c', '-c', 'user.name=t', ...args], { cwd, stdio: 'pipe' }).toString();
const repo = (dir: string) => { git(dir, 'init', '-q', '-b', 'main'); git(dir, 'commit', '-q', '--allow-empty', '-m', 'init'); };

async function setup() {
  const t = await tempDir('battuta-cwd-outside-');
  const base = await realpath(t.dir);
  const home = join(base, 'home');
  const memory = join(home, '.claude', 'projects', '-shop', 'memory');
  await mkdir(memory, { recursive: true });
  const project = join(home, 'work', 'shop');
  await mkdir(project, { recursive: true });
  repo(project);
  // A worktree of the project that is not under its folder.
  const worktree = join(base, 'wt-side');
  git(project, 'worktree', 'add', '-q', '-b', 'side', worktree);
  const elsewhere = join(home, 'other');
  await mkdir(elsewhere);
  const data = join(base, 'data');
  await mkdir(data);
  const forbidden = forbiddenPaths({ home, claudeHome: join(home, '.claude'), battutaHome: join(home, '.battuta') });
  // The projects as Battuta knows them, with the real projectOf.
  await mkdir(join(base, 'projects-data'));
  const projects = new Projects({ reader: localConversationReader(join(base, 'claude')), home: join(base, 'projects-data'), forbidden });
  await projects.load();
  await projects.add(project);
  const rules = new PermissionRules(data);
  await rules.load();
  const managers: SessionManager[] = [];
  const worktreeDeps: NewWorktreeDeps = { forbidden: async () => false, repoTrusted: async () => true, owners: { record: () => {}, forget: () => {} } };
  let n = 0;
  const make = async (engine = new FakeEngine(), more: string[] = []) => {
    const mgr = new SessionManager({
      engine, home: data, rules, notify: () => {}, env: {}, claudePath: undefined, appVersion: '0', publish: () => {},
      newId: () => `00000000-0000-4000-8000-00000000000${++n}`, t: makeT('es'), forbidden: [...forbidden, ...more],
      projectOf: (cwd) => projects.projectOf(cwd),
      // Battuta's way to make a new worktree, as the app always gives it (wiring/sessions.ts).
      newWorktree: async (cwd, name) => {
        const w = await makeWorktree(worktreeDeps, cwd, name, 'remote-default');
        return { cwd: w.cwd, undo: async () => { await dropWorktree(worktreeDeps, w); } };
      },
    });
    await mgr.load();
    managers.push(mgr);
    return { mgr, engine };
  };
  const saved = async () => (JSON.parse(await readFile(join(data, 'sessions.json'), 'utf8')) as { sessions: { id: string; cwd: string; projectPath: string; status: string }[] }).sessions;
  /** The saved folder of a session, once what the engine reported has been looked at and saved. */
  const cwdOf = async (mgr: SessionManager, id: string) => { await mgr.flush(); return (await saved()).find((x) => x.id === id)!.cwd; };
  return {
    base, home, memory, project, worktree, elsewhere, data, projects, make, saved, cwdOf,
    cleanup: async () => { for (const m of managers) { await m.shutdown(0); await m.flush(); } await rules.flush(); await t.cleanup(); },
  };
}

const notices = (mgr: SessionManager, id: string) => mgr.view(id)!.items.flatMap((i) => (i.kind === 'notice' ? [{ kind: i.notice, text: i.text ?? '' }] : []));
const init = (cwd: string) => ({ type: 'init' as const, sessionId: '', model: 'claude-fake', cwd, permissionMode: 'default' });

test('a folder the engine reports outside of the project and its worktrees is not kept; a worktree of the project is', async () => {
  const s = await setup();
  try {
    const { mgr, engine } = await s.make();
    const id = await mgr.create({ cwd: s.project, text: 'hola', permissionMode: 'default' });
    await until(() => engine.sessions.length === 1 && mgr.view(id)!.items.some((i) => i.kind === 'assistant'));
    const fake = engine.sessions[0]!;
    // Claude Code's memory folder (a forbidden place) and a plain folder outside of the project.
    for (const cwd of [s.memory, s.elsewhere]) {
      fake.emit(init(cwd));
      assert.equal(await s.cwdOf(mgr, id), s.project, cwd);
    }
    // A worktree of the project that is not under its folder; the summary follows.
    fake.emit(init(s.worktree));
    assert.equal(await s.cwdOf(mgr, id), s.worktree);
    assert.equal(mgr.view(id)!.summary.cwd, s.worktree);
    // And back to the project's own folder.
    fake.emit(init(s.project));
    assert.equal(await s.cwdOf(mgr, id), s.project);
  } finally { await s.cleanup(); }
});

test('a `cd` inside the project never moves the session: its folder stays the one it was launched in', async () => {
  const s = await setup();
  try {
    const { mgr, engine } = await s.make();
    const id = await mgr.create({ cwd: s.project, text: 'hola', permissionMode: 'default' });
    await until(() => engine.sessions.length === 1 && mgr.view(id)!.items.some((i) => i.kind === 'assistant'));
    const fake = engine.sessions[0]!;
    // A subfolder, the scratch folder and a folder inside it: where a command went, not the session.
    const sub = join(s.project, 'src');
    const scratch = join(s.project, '.battuta-tmp', 'pw');
    await mkdir(sub);
    await mkdir(scratch, { recursive: true });
    for (const cwd of [sub, join(s.project, '.battuta-tmp'), scratch]) {
      fake.emit(init(cwd));
      assert.equal(await s.cwdOf(mgr, id), s.project, cwd);
      assert.equal(mgr.view(id)!.summary.cwd, s.project, cwd);
    }
    // Inside a worktree too: its root is adopted, a folder inside it is not.
    fake.emit(init(s.worktree));
    assert.equal(await s.cwdOf(mgr, id), s.worktree);
    const inner = join(s.worktree, 'docs');
    await mkdir(inner);
    fake.emit(init(inner));
    assert.equal(await s.cwdOf(mgr, id), s.worktree);
  } finally { await s.cleanup(); }
});

test('a project without git has no worktrees: no folder inside it is ever adopted', async () => {
  const s = await setup();
  try {
    const plain = join(s.home, 'work', 'notas');
    await mkdir(join(plain, 'informes'), { recursive: true });
    await s.projects.add(plain);
    const { mgr, engine } = await s.make();
    const id = await mgr.create({ cwd: plain, text: 'hola', permissionMode: 'default' });
    await until(() => engine.sessions.length === 1 && mgr.view(id)!.items.some((i) => i.kind === 'assistant'));
    engine.sessions[0]!.emit(init(join(plain, 'informes')));
    assert.equal(await s.cwdOf(mgr, id), plain);
  } finally { await s.cleanup(); }
});

test('a new worktree made at start is kept, also with the project reached through a link, and the session resumes there after a restart', async () => {
  const s = await setup();
  try {
    // The project added through a link (as typed: Battuta keeps it so); the engine reports real paths.
    const disk = join(s.home, 'disk');
    await mkdir(join(disk, 'shop'), { recursive: true });
    repo(join(disk, 'shop'));
    await symlink(disk, join(s.home, 'link'));
    const linked = join(s.home, 'link', 'shop');
    await s.projects.add(linked);
    const first = await s.make();
    for (const project of [s.project, linked]) {
      const id = await first.mgr.create({ cwd: project, text: 'hola', permissionMode: 'default', worktree: 'feat' });
      const fake = await until(() => first.engine.sessions.find((f) => f.opts.sessionId === id));
      assert.equal((await s.saved()).find((x) => x.id === id)?.projectPath ?? project, project);
      // Battuta made the worktree before the start, and the assistant starts already inside it.
      const made = fake.opts.cwd;
      assert.match(made, /\.battuta-worktrees[\\/]feat$/, project);
      assert.equal(await realpath(made), join(await realpath(project), '.battuta-worktrees', 'feat'), project);
      // The engine says its real path at init: the session stays in it.
      fake.emit(init(await realpath(made)));
      assert.equal(await s.cwdOf(first.mgr, id), made, project);
      await first.mgr.close(id);
    }
    await first.mgr.shutdown(0);
    await first.mgr.flush();

    const { mgr, engine } = await s.make();
    for (const r of await s.saved()) {
      await mgr.reopen(r.id);
      await mgr.send(r.id, 'sigue', 'now');
      await until(() => engine.sessions.some((f) => f.opts.sessionId === r.id));
      assert.equal(engine.sessions.find((f) => f.opts.sessionId === r.id)!.opts.cwd, r.cwd);
      assert.match(r.cwd, /\.battuta-worktrees[\\/]feat$/);
    }
  } finally { await s.cleanup(); }
});

test('a worktree of a repository whose subfolder is the project is kept', async () => {
  const s = await setup();
  try {
    const mono = join(s.home, 'mono');
    const app = join(mono, 'app');
    await mkdir(app, { recursive: true });
    repo(mono);
    await s.projects.add(app);
    const wt = join(s.base, 'wt-mono');
    git(mono, 'worktree', 'add', '-q', '-b', 'side', wt);
    const { mgr, engine } = await s.make();
    const id = await mgr.create({ cwd: app, text: 'hola', permissionMode: 'default' });
    await until(() => engine.sessions.length === 1);
    assert.equal((await s.saved()).find((x) => x.id === id)!.projectPath, app);
    engine.sessions[0]!.emit(init(wt));
    assert.equal(await s.cwdOf(mgr, id), wt);
  } finally { await s.cleanup(); }
});

test('a session saved with its folder in a forbidden place comes back in its project after a restart, and says so; one an older Battuta closed for it reopens', async () => {
  const s = await setup();
  try {
    const first = await s.make();
    const open = await first.mgr.create({ cwd: s.project, text: 'hola', permissionMode: 'default' });
    const closed = await first.mgr.create({ cwd: s.project, text: 'hola', permissionMode: 'default' });
    await until(() => first.engine.sessions.length === 2);
    await first.mgr.shutdown(0);
    await first.mgr.flush();
    // As an older Battuta saved them: the folder the engine reported, Claude Code's memory folder.
    const file = join(s.data, 'sessions.json');
    const raw = JSON.parse(await readFile(file, 'utf8')) as { sessions: { id: string; cwd: string }[] };
    for (const r of raw.sessions) r.cwd = s.memory;
    await writeFile(file, JSON.stringify(raw));

    // A launch that closes it for the forbidden place, as an older Battuta did (here, with the
    // project in the forbidden list too, the one case that still closes).
    const older = await s.make(new FakeEngine(), [s.project]);
    await older.mgr.send(closed, 'sigue', 'now').catch(() => {});
    await until(() => older.mgr.view(closed)!.summary.status === 'closed');
    assert.ok(older.mgr.view(closed)!.items.some((i) => i.kind === 'notice' && i.notice === 'error' && (i.text ?? '').includes('no toca')));
    assert.equal(older.engine.sessions.length, 0);
    await older.mgr.shutdown(0);
    await older.mgr.flush();
    assert.equal((await s.saved()).find((x) => x.id === closed)!.status, 'closed');

    const { mgr, engine } = await s.make();
    for (const id of [open, closed]) {
      if (id === closed) await mgr.reopen(id);
      await mgr.send(id, 'sigue', 'now');
      await until(() => engine.sessions.some((f) => f.opts.sessionId === id));
      assert.equal(engine.sessions.filter((f) => f.opts.sessionId === id).at(-1)!.opts.cwd, s.project, 'started in the project');
      await until(() => notices(mgr, id).some((x) => x.text.includes(s.memory) && x.text.includes(s.project)));
      assert.equal(mgr.view(id)!.summary.status, 'open');
      assert.equal(await s.cwdOf(mgr, id), s.project);
    }
  } finally { await s.cleanup(); }
});

test('a session working in a worktree of the project that is not under its folder resumes there after a restart', async () => {
  const s = await setup();
  try {
    const first = await s.make();
    const id = await first.mgr.create({ cwd: s.worktree, text: 'hola', permissionMode: 'default' });
    await until(() => first.engine.sessions.length === 1);
    await first.mgr.close(id);
    await first.mgr.shutdown(0);
    assert.equal(await s.cwdOf(first.mgr, id), s.worktree);

    const { mgr, engine } = await s.make();
    await mgr.send(id, 'sigue', 'now');
    await until(() => engine.sessions.length === 1);
    assert.equal(engine.sessions[0]!.opts.cwd, s.worktree);
    assert.equal(mgr.view(id)!.summary.status, 'open');
  } finally { await s.cleanup(); }
});
