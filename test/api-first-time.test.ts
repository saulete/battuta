import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { lstat, mkdir, readFile, readdir, realpath, rename, rm, rmdir, symlink, unlink, writeFile } from 'node:fs/promises';
import { createApp } from '../src/wiring.ts';
import { FakeEngine } from '../src/engine/fake.ts';
import { tempDir } from './helpers.ts';
import { until } from './until.ts';
import { demoMessage } from '../web/src/demo-message.ts';

// Never the machine's git config nor its identity: a made-up home with its own (empty) .gitconfig.
let fakeHome = '';
before(async () => {
  const { dir } = await tempDir('battuta-firsttime-home-');
  const home = await realpath(dir);
  fakeHome = home;
  await writeFile(join(home, '.gitconfig'), '');
  process.env.HOME = home;
  process.env.GIT_CONFIG_GLOBAL = join(home, '.gitconfig');
  process.env.GIT_CONFIG_NOSYSTEM = '1';
  for (const k of ['GIT_AUTHOR_NAME', 'GIT_AUTHOR_EMAIL', 'GIT_COMMITTER_NAME', 'GIT_COMMITTER_EMAIL', 'EMAIL', 'GIT_DIR', 'GIT_WORK_TREE']) delete process.env[k];
});

type View = { id: string; path: string; name: string; space?: true; gitInit?: string | null };
type FirstTime = { ask: boolean; parent: string; parentHasContent: boolean };
type State = { firstTime: FirstTime; modules: { ask: boolean } };
type Task = { id: string; text: string; project: string | null; parentId: string | null; stage: string };
type Tasks = { open: Task[]; done: Task[]; discarded: Task[] };

/**
 * A running Battuta over `base`, signed in. `userHome` is this install's person's home (the default
 * parent is `<userHome>/Battuta`), so tests never share the real `~/Battuta`. Given, its data folder
 * is `<userHome>/.battuta`, as an ordinary install's (a data folder of its own puts the defaults next
 * to it), and `<base>/home` leads there.
 */
async function open(base: string, userHome = fakeHome, extraEnv: Record<string, string> = {}) {
  let home = join(base, 'home');
  if (userHome !== fakeHome) {
    const data = join(userHome, '.battuta');
    await mkdir(userHome, { recursive: true });
    const st = await lstat(home).catch(() => null);
    if (st?.isDirectory()) await rename(home, data);
    else if (!st) await mkdir(data, { recursive: true });
    if (!st?.isSymbolicLink()) await symlink(data, home);
    home = data;
  }
  const app = await createApp({
    env: { HOME: userHome, BATTUTA_HOME: home, CLAUDE_CONFIG_DIR: join(base, 'claude'), BATTUTA_CLONE_DIR: join(base, 'work'), PATH: process.env.PATH, LANG: 'es_ES.UTF-8', ...extraEnv },
    port: 0, webRoot: base, engine: new FakeEngine(),
  });
  const url = `http://127.0.0.1:${app.port}`;
  const { code } = (await (await fetch(`${url}/api/open-code`, { method: 'POST', headers: { 'x-battuta-token': app.token, 'content-type': 'application/json' }, body: '{}' })).json()) as { code: string };
  const { session } = (await (await fetch(`${url}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code }) })).json()) as { session: string };
  const h = { 'x-battuta-session': session, 'content-type': 'application/json' };
  const get = (path: string) => fetch(`${url}${path}`, { headers: h });
  const post = (path: string, body: unknown) => fetch(`${url}${path}`, { method: 'POST', headers: h, body: JSON.stringify(body) });
  const json = async <T>(r: Response) => (await r.json()) as T;
  return { app, get, post, json };
}

test('the guide’s parent: a bad name or folder leaves nothing; the ways a parent is refused', async () => {
  const { dir, cleanup } = await tempDir();
  const base = await realpath(dir);
  const user = join(base, 'user');
  await mkdir(user);
  const c = await open(base, user);
  try {
    const missing = join(base, 'ok2', 'deep');
    // H1: the parent is made only after the name and folder are good, so a 400 leaves nothing.
    for (const body of [
      { action: 'create', name: '   ', folder: 'mi-espacio', parent: missing },
      { action: 'create', name: 'X', folder: '../x', parent: missing },
    ]) {
      const r = await c.post('/api/first-time', body);
      assert.equal(r.status, 400, JSON.stringify(body));
      assert.equal((await c.json<{ error: string }>(r)).error, 'bad-name');
      await assert.rejects(lstat(join(base, 'ok2')), 'not even the parent');
    }

    // A tilde is not expanded: not a full path.
    let r = await c.post('/api/first-time', { action: 'create', name: 'X', parent: '~/Battuta' });
    assert.equal(r.status, 409);
    assert.equal((await c.json<{ error: string }>(r)).error, 'bad-parent');

    // A forbidden place, also spelt with other capitals (folded) or through the macOS data volume.
    for (const parent of [join(user, '.battuta'), join(user, '.SSH', 'x')]) {
      r = await c.post('/api/first-time', { action: 'create', name: 'X', parent });
      assert.equal(r.status, 403, parent);
      assert.equal((await c.json<{ error: string }>(r)).error, 'forbidden');
    }
    if (process.platform === 'darwin') {
      r = await c.post('/api/first-time', { action: 'create', name: 'X', parent: `/System/Volumes/Data${join(user, '.ssh', 'x')}` });
      assert.equal(r.status, 403, 'the data volume’s spelling of a forbidden place');
    }

    // A file, or a link, where the parent should be: refused, never followed, nothing inside.
    await writeFile(join(user, 'Battuta'), 'x');
    r = await c.post('/api/first-time', { action: 'create', name: 'X', parent: join(user, 'Battuta') });
    assert.equal(r.status, 409);
    assert.equal((await c.json<{ error: string }>(r)).error, 'bad-parent');
    await unlink(join(user, 'Battuta'));
    const real = join(user, 'real');
    await mkdir(real);
    await symlink(real, join(user, 'Battuta'));
    r = await c.post('/api/first-time', { action: 'create', name: 'X', parent: join(user, 'Battuta') });
    assert.equal(r.status, 409);
    assert.deepEqual(await readdir(real), [], 'nothing made through the link');

    // The guide is still unanswered: none of that created a space.
    assert.equal((await c.json<State>(await c.get('/api/state'))).firstTime.ask, true);
  } finally {
    await c.app.close();
    await cleanup();
  }
});

test('a ~/Battuta that already has things is used and says so (`parentHasContent`); an empty one too; a repository is not used', async () => {
  // With files: `parentHasContent` is true, and the guide uses it.
  const first = await tempDir();
  const base = await realpath(first.dir);
  const user = join(base, 'user');
  const parent = join(user, 'Battuta');
  await mkdir(parent, { recursive: true });
  await writeFile(join(parent, 'README.md'), '# cosas\n');
  const c = await open(base, user);
  try {
    const state = await c.json<State>(await c.get('/api/state'));
    assert.deepEqual(state.firstTime, { ask: true, parent, parentHasContent: true });
    const made = await c.json<View>(await c.post('/api/first-time', { action: 'create', name: 'Mi Espacio', folder: 'mi-espacio', parent }));
    assert.equal(made.path, join(parent, 'mi-espacio'));
    // Answered, the state still says it.
    assert.deepEqual((await c.json<State>(await c.get('/api/state'))).firstTime, { ask: false, parent, parentHasContent: true });
  } finally {
    await c.app.close();
    await first.cleanup();
  }

  // An install that exists (the guide is not pending) still gets the flag.
  const third = await tempDir();
  const oldBase = await realpath(third.dir);
  const oldUser = join(oldBase, 'user');
  const oldParent = join(oldUser, 'Battuta');
  await mkdir(oldParent, { recursive: true });
  await writeFile(join(oldParent, 'cosas.txt'), 'x');
  const oldHome = join(oldBase, 'home');
  await mkdir(oldHome);
  await writeFile(join(oldHome, 'settings.json'), JSON.stringify({ version: 1, theme: 'system' }));
  await writeFile(join(oldHome, 'projects.json'), JSON.stringify({ version: 1, projects: [] }));
  const c3 = await open(oldBase, oldUser);
  try {
    assert.deepEqual((await c3.json<State>(await c3.get('/api/state'))).firstTime, { ask: false, parent: oldParent, parentHasContent: true });
  } finally {
    await c3.app.close();
    await third.cleanup();
  }

  // Empty: used without asking.
  const second = await tempDir();
  const emptyBase = await realpath(second.dir);
  const emptyUser = join(emptyBase, 'user');
  const emptyParent = join(emptyUser, 'Battuta');
  await mkdir(emptyParent, { recursive: true });
  const c2 = await open(emptyBase, emptyUser);
  try {
    const state = await c2.json<State>(await c2.get('/api/state'));
    assert.deepEqual(state.firstTime, { ask: true, parent: emptyParent, parentHasContent: false });
  } finally {
    await c2.app.close();
    await second.cleanup();
  }

  // A repository of its own: its commits would show in the demo, so the folder next door is proposed;
  // the repository is left as it is.
  const fourth = await tempDir();
  const repoBase = await realpath(fourth.dir);
  const repoUser = join(repoBase, 'user');
  const repo = join(repoUser, 'Battuta');
  await mkdir(repo, { recursive: true });
  execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: repo });
  await writeFile(join(repo, 'README.md'), '# cosas\n');
  const c4 = await open(repoBase, repoUser);
  try {
    const next = join(repoUser, 'Battuta-workspace');
    assert.deepEqual((await c4.json<State>(await c4.get('/api/state'))).firstTime, { ask: true, parent: next, parentHasContent: false });
    const r = await c4.post('/api/first-time', { action: 'start' });
    assert.equal(r.status, 201);
    assert.equal((await c4.json<View>(r)).path, join(next, 'my-space'));
    assert.deepEqual((await readdir(repo)).sort(), ['.git', 'README.md']);
  } finally {
    await c4.app.close();
    await fourth.cleanup();
  }
});

test('the guided first time: a new install asks, counts what is there without copying, and Mi Espacio is made in ~/Battuta', async () => {
  const { dir, cleanup } = await tempDir();
  const base = await realpath(dir);
  const user = join(base, 'user');
  await mkdir(user);
  const parent = join(user, 'Battuta');
  const claude = join(base, 'claude');
  await mkdir(join(claude, 'skills', 'uno'), { recursive: true });
  await writeFile(join(claude, 'skills', 'uno', 'SKILL.md'), '---\nname: uno\ndescription: Una\n---\nHaz algo.\n');
  const existing = join(base, 'work', 'existente');
  await mkdir(existing, { recursive: true });
  let c = await open(base, user);
  try {
    const state = await c.json<State>(await c.get('/api/state'));
    assert.deepEqual(state.firstTime, { ask: true, parent, parentHasContent: false });
    assert.equal(state.modules.ask, true, 'the profile question still waits; it comes after the guide');

    // What is there is said, never copied: a project added by hand and a skill of ~/.claude.
    assert.equal((await c.post('/api/projects', { path: existing })).status, 201);
    assert.deepEqual(await c.json(await c.get('/api/first-time/found')), { projects: 1, skills: 1 });

    // «Crear y empezar»: ~/Battuta is made on a fresh install, the folder is empty, the project is the space.
    const made = await c.json<View & { firstTime: FirstTime }>(await c.post('/api/first-time', {
      action: 'create', name: 'Mi Espacio', folder: 'mi-espacio', parent,
    }));
    assert.equal(made.path, join(parent, 'mi-espacio'));
    assert.equal(made.name, 'Mi Espacio');
    assert.equal(made.space, true);
    assert.equal(made.firstTime.ask, false);
    assert.deepEqual(await readdir(made.path), [], 'empty: nothing written in it');
    assert.equal((await c.json<State>(await c.get('/api/state'))).firstTime.ask, false);
    // The profile question is the one that still waits, as before.
    assert.equal((await c.json<State>(await c.get('/api/state'))).modules.ask, true);

    // A second one, whatever brought it (a double click, a retry): the one that is there, marked done.
    const twice = await c.post('/api/first-time', { action: 'create', name: 'Mi Espacio', folder: 'mi-espacio', parent });
    assert.equal(twice.status, 409);
    const twiceBody = await c.json<{ error: string; project: View; firstTime: FirstTime }>(twice);
    assert.equal(twiceBody.error, 'already-done');
    assert.equal(twiceBody.project.id, made.id);
    assert.equal(twiceBody.firstTime.ask, false);
    assert.deepEqual(await readdir(parent), ['mi-espacio'], 'never a mi-espacio-2');
    assert.equal((await c.json<View[]>(await c.get('/api/projects'))).filter((p) => p.space).length, 1);

    // Its folder removed outside: it does not count, and the guide makes it again in its place.
    await rm(made.path, { recursive: true, force: true });
    const remade = await c.post('/api/first-time', { action: 'create', name: 'Mi Espacio', folder: 'mi-espacio', parent });
    assert.equal(remade.status, 201);
    assert.equal((await c.json<View>(remade)).path, made.path);
    assert.deepEqual(await readdir(parent), ['mi-espacio']);

    // Not asked again after a restart.
    await c.app.close();
    c = await open(base, user);
    const again = await c.json<State>(await c.get('/api/state'));
    assert.equal(again.firstTime.ask, false);
    assert.equal((await c.json<View[]>(await c.get('/api/projects'))).some((p) => p.id === made.id && p.space === true), true);
  } finally {
    await c.app.close();
    await cleanup();
  }
});

test('»Saltar por ahora» answers the guide; an install that already has projects never sees it', async () => {
  const { dir, cleanup } = await tempDir();
  const base = await realpath(dir);
  const user = join(base, 'user');
  await mkdir(user);
  const parent = join(user, 'Battuta');
  let c = await open(base, user);
  try {
    // No projects and no skills: the guide still asks, and says there is nothing yet.
    assert.equal((await c.json<State>(await c.get('/api/state'))).firstTime.ask, true);
    assert.deepEqual(await c.json(await c.get('/api/first-time/found')), { projects: 0, skills: 0 });
    const answer = await c.json<{ firstTime: FirstTime }>(await c.post('/api/first-time', { action: 'skip' }));
    assert.deepEqual(answer.firstTime, { ask: false, parent, parentHasContent: false });
    const state = await c.json<State>(await c.get('/api/state'));
    assert.equal(state.firstTime.ask, false);
    assert.equal(state.modules.ask, true, 'skipping Mi Espacio does not answer the profile');
    await c.app.close();
    c = await open(base, user);
    assert.equal((await c.json<State>(await c.get('/api/state'))).firstTime.ask, false, 'not asked again');
  } finally {
    await c.app.close();
    await cleanup();
  }

  // One from before: settings and projects are already there, so neither the guide nor the profile asks.
  const old = await tempDir();
  const oldBase = await realpath(old.dir);
  const oldHome = join(oldBase, 'home');
  await mkdir(oldHome, { recursive: true });
  await writeFile(join(oldHome, 'settings.json'), JSON.stringify({ version: 1, theme: 'system' }));
  await writeFile(join(oldHome, 'projects.json'), JSON.stringify({ version: 1, projects: [] }));
  const c2 = await open(oldBase);
  try {
    const state = await c2.json<State>(await c2.get('/api/state'));
    assert.equal(state.firstTime.ask, false, 'an install that exists does not see the guide');
    assert.equal(state.modules.ask, false, 'nor the profile question, as before');
  } finally {
    await c2.app.close();
    await old.cleanup();
  }

  // One from before Módulos, with the profile unanswered and projects already there: no guide.
  const upgraded = await tempDir();
  const upBase = await realpath(upgraded.dir);
  const upHome = join(upBase, 'home');
  await mkdir(upHome, { recursive: true });
  await writeFile(join(upHome, 'settings.json'), JSON.stringify({ version: 1, theme: 'system', modules: { profile: 'development', overrides: {}, pending: true } }));
  await writeFile(join(upHome, 'projects.json'), JSON.stringify({ version: 1, projects: [] }));
  const c3 = await open(upBase);
  try {
    const state = await c3.json<State>(await c3.get('/api/state'));
    assert.equal(state.firstTime.ask, false, 'an install that already has projects does not see the guide');
    assert.equal(state.modules.ask, true, 'the profile still waits, as before');
  } finally {
    await c3.app.close();
    await upgraded.cleanup();
  }
});

test('a Mi Espacio taken out of Battuta is offered back, never turned into a second one', async () => {
  const { dir, cleanup } = await tempDir();
  const base = await realpath(dir);
  const user = join(base, 'user');
  await mkdir(user);
  const parent = join(user, 'Battuta');
  const c = await open(base, user);
  try {
    type Listed = View & { hidden: boolean; space?: true };
    const create = { action: 'create', name: 'Mi Espacio', folder: 'mi-espacio', parent };
    const made = await c.json<View & { firstTime: FirstTime }>(await c.post('/api/first-time', create));
    // «Quitar de la lista»: out of the lists, its folder untouched.
    assert.equal((await c.post(`/api/projects/${made.id}`, { hidden: true })).status, 204);
    assert.equal((await c.json<Listed[]>(await c.get('/api/projects'))).find((p) => p.id === made.id)?.hidden, true);

    // The guide does not restore behind the form's back: it answers with the
    // removed one, so the page shows «Devolver» with the name it has, and nothing new is made.
    const back = await c.post('/api/first-time', create);
    assert.equal(back.status, 409);
    const body = await c.json<{ error: string; project: View }>(back);
    assert.equal(body.error, 'space-removed');
    assert.equal(body.project.id, made.id, 'the one that was removed');
    assert.equal(body.project.path, made.path);
    assert.equal(body.project.space, true);
    assert.deepEqual(await readdir(parent), ['mi-espacio'], 'no mi-espacio-2 was made');
    const still = await c.json<Listed[]>(await c.get('/api/projects'));
    assert.equal(still.filter((p) => p.space).length, 1, 'one space, never two');
    assert.equal(still.find((p) => p.id === made.id)?.hidden, true, 'and still out until «Devolver»');

    // «Devolver» (the card's call, the projects route): back in the lists, still the only space.
    assert.equal((await c.post(`/api/projects/${made.id}`, { hidden: false })).status, 204);
    const after = await c.json<Listed[]>(await c.get('/api/projects'));
    const space = after.find((p) => p.id === made.id)!;
    assert.deepEqual([space.hidden, space.space], [false, true], 'back in the lists, and still the space');
    assert.equal(after.filter((p) => p.space).length, 1);
  } finally {
    await c.app.close();
    await cleanup();
  }
});

test('a space whose folder is gone keeps no mark when another one is made', async () => {
  const { dir, cleanup } = await tempDir();
  const base = await realpath(dir);
  const user = join(base, 'user');
  await mkdir(user);
  const first = join(user, 'Battuta');
  const second = join(user, 'Otro');
  const c = await open(base, user);
  try {
    type Listed = View & { hidden: boolean; exists: boolean; space?: true };
    const made = await c.json<View>(await c.post('/api/first-time', { action: 'create', name: 'Mi Espacio', folder: 'mi-espacio', parent: first }));
    // Its folder removed outside: the guide can make it again elsewhere.
    await rm(made.path, { recursive: true, force: true });
    const other = await c.post('/api/first-time', { action: 'create', name: 'Mi Espacio', folder: 'mi-espacio', parent: second });
    assert.equal(other.status, 201);
    assert.notEqual((await c.json<View>(other)).path, made.path, 'a new one, elsewhere');
    const list = await c.json<Listed[]>(await c.get('/api/projects'));
    assert.equal(list.filter((p) => p.space).length, 1, 'the one whose folder is gone loses the mark');
    assert.equal(list.find((p) => p.id === made.id)?.space, undefined);
  } finally {
    await c.app.close();
    await cleanup();
  }
});

test('a retry after the answer could not be saved: the same space, marked done, never a second one', async () => {
  const { dir, cleanup } = await tempDir();
  const base = await realpath(dir);
  const user = join(base, 'user');
  await mkdir(user);
  const c = await open(base, user);
  const settings = join(base, 'home', 'settings.json');
  const parent = join(user, 'Battuta');
  try {
    // The create lands (the project is saved), but writing the answer fails: settings.json is a folder now.
    const saved = await readFile(settings, 'utf8');
    await unlink(settings);
    await mkdir(settings);
    const create = { action: 'create', name: 'Mi Espacio', folder: 'mi-espacio', parent };
    assert.equal((await c.post('/api/first-time', create)).status, 500);
    // Memory goes back to what the disk says: the page keeps asking until it can save the answer.
    assert.equal((await c.json<State>(await c.get('/api/state'))).firstTime.ask, true);
    await rmdir(settings);
    await writeFile(settings, saved);

    // The retry finds the one that is there, answers, and does not make a second.
    const r = await c.post('/api/first-time', create);
    assert.equal(r.status, 409);
    const body = await c.json<{ error: string; project: View; firstTime: FirstTime }>(r);
    assert.equal(body.error, 'already-done');
    assert.equal(body.project.path, join(parent, 'mi-espacio'));
    assert.equal(body.firstTime.ask, false);
    assert.deepEqual(await readdir(parent), ['mi-espacio']);
    assert.equal((await c.json<State>(await c.get('/api/state'))).firstTime.ask, false);
  } finally {
    await c.app.close();
    await cleanup();
  }
});

// --- Mi espacio is made on the first start, in `my-space`, with its name in the person's language ---

test('«start» makes my-space marked as Mi espacio, named in the language; twice is still one; the guide waits for «Empezar»', async () => {
  const { dir, cleanup } = await tempDir();
  const base = await realpath(dir);
  const user = join(base, 'user');
  await mkdir(user);
  const c = await open(base, user);
  const parent = join(user, 'Battuta');
  try {
    const r = await c.post('/api/first-time', { action: 'start' });
    assert.equal(r.status, 201);
    const made = await c.json<View & { firstTime: FirstTime }>(r);
    assert.equal(made.path, join(parent, 'my-space'));
    assert.equal(made.space, true);
    assert.ok(['Mi Espacio', 'My Space'].includes(made.name), made.name);
    assert.equal(made.firstTime.ask, true, 'still asked: «Empezar» answers it');
    assert.equal((await c.json<State>(await c.get('/api/state'))).firstTime.ask, true);
    // Twice (a reload): the same one, nothing new.
    const again = await c.post('/api/first-time', { action: 'start' });
    assert.equal(again.status, 200);
    assert.equal((await c.json<View>(again)).path, made.path);
    assert.deepEqual(await readdir(parent), ['my-space']);
    // «Empezar»: answered.
    assert.equal((await c.post('/api/first-time', { action: 'skip' })).status, 200);
    assert.equal((await c.json<State>(await c.get('/api/state'))).firstTime.ask, false);
    // Its name follows the language; nothing was stored as its name.
    assert.equal((await c.post('/api/settings/general', { language: 'en' })).status, 204);
    const list = await c.json<View[]>(await c.get('/api/projects'));
    assert.equal(list.find((p) => p.space)?.name, 'My Space');
    assert.equal((await c.post('/api/settings/general', { language: 'es' })).status, 204);
    assert.equal((await c.json<View[]>(await c.get('/api/projects'))).find((p) => p.space)?.name, 'Mi Espacio');
  } finally {
    await c.app.close();
    await cleanup();
  }
});

test('«start» adopts a real my-space folder that is there, untouched; a link there is refused', async () => {
  const { dir, cleanup } = await tempDir();
  const base = await realpath(dir);
  const user = join(base, 'user');
  const parent = join(user, 'Battuta');
  await mkdir(join(parent, 'my-space'), { recursive: true });
  await writeFile(join(parent, 'my-space', 'notas.md'), 'mías');
  const c = await open(base, user);
  try {
    const r = await c.post('/api/first-time', { action: 'start' });
    assert.equal(r.status, 201);
    const v = await c.json<View>(r);
    assert.equal(v.path, join(parent, 'my-space'));
    assert.equal(v.space, true);
    assert.equal(await readFile(join(parent, 'my-space', 'notas.md'), 'utf8'), 'mías', 'nothing touched inside');
  } finally {
    await c.app.close();
  }
  const base2 = join(base, 'two');
  const user2 = join(base2, 'user');
  const elsewhere = join(base2, 'elsewhere');
  await mkdir(join(user2, 'Battuta'), { recursive: true });
  await mkdir(elsewhere, { recursive: true });
  await symlink(elsewhere, join(user2, 'Battuta', 'my-space'));
  const d = await open(base2, user2);
  try {
    const r = await d.post('/api/first-time', { action: 'start' });
    assert.equal(r.status, 409);
    assert.equal((await d.json<View[]>(await d.get('/api/projects'))).some((p) => p.space), false);
    assert.ok((await lstat(join(user2, 'Battuta', 'my-space'))).isSymbolicLink(), 'the link left as it was');
  } finally {
    await d.app.close();
    await cleanup();
  }
});

test('Mi Espacio deleted and made again from the card is a live one, with nothing of the deletion', async () => {
  const { dir, cleanup } = await tempDir();
  const base = await realpath(dir);
  const user = join(base, 'user');
  await mkdir(user);
  const c = await open(base, user);
  try {
    const made = await c.json<View>(await c.post('/api/first-time', { action: 'start' }));
    assert.equal((await c.post('/api/first-time', { action: 'skip' })).status, 200);
    // Deleted as «Borrar el proyecto…» leaves it: removed, with where its folder went; the folder back by hand.
    const prefs = join(base, 'home', 'projects.json');
    const saved = JSON.parse(await readFile(prefs, 'utf8')) as { projects?: { path: string }[] } | { path: string }[];
    const list = Array.isArray(saved) ? saved : saved.projects ?? [];
    for (const p of list) if (p.path === made.path) Object.assign(p, { hidden: true, deleted: { to: 'battuta-trash', trashId: 't1' }, forgotten: true });
    await c.app.close();
    await writeFile(prefs, JSON.stringify(saved));
    const d = await open(base, user);
    try {
      const again = await d.post('/api/first-time', { action: 'start' });
      assert.equal(again.status, 201);
      const after = JSON.parse(await readFile(prefs, 'utf8')) as { projects?: Record<string, unknown>[] } | Record<string, unknown>[];
      const mine = (Array.isArray(after) ? after : after.projects ?? []).find((p) => p.path === made.path)!;
      assert.equal(mine.deleted, undefined);
      assert.equal(mine.forgotten, undefined);
      assert.equal(mine.space, true);
    } finally { await d.app.close(); }
  } finally {
    await cleanup();
  }
});

type Begin = { land: string | null; session?: string; demo: 'made' | 'foreign' | 'no' };
type Full = State & { prepare: boolean; demoProject: { ask: boolean }; modules: { ask: boolean; profile: string } };

test('«Empezar» with the demo checked: the demo made, the welcome, the start-up step and the demo answered at once; a desktop is Oficina without asking', async () => {
  const { dir, cleanup } = await tempDir();
  const base = await realpath(dir);
  const user = join(base, 'user');
  const c = await open(base, user);
  try {
    let s = await c.json<Full>(await c.get('/api/state'));
    assert.equal(s.firstTime.ask, true);
    assert.equal(s.demoProject.ask, true);
    assert.equal(s.modules.ask, true, 'a new install has not answered its profile yet');
    const space = await c.json<View>(await c.post('/api/first-time', { action: 'start' }));
    const r = await c.post('/api/first-time', { action: 'begin', demo: true });
    assert.equal(r.status, 200);
    const b = await c.json<Begin>(r);
    assert.equal(b.demo, 'made');
    const list = await c.json<(View & { demo?: boolean })[]>(await c.get('/api/projects'));
    const demo = list.find((p) => p.demo);
    assert.ok(demo, 'the demo is a project');
    assert.equal(b.land, demo.id, 'the page lands in the demo, not Mi Espacio');
    assert.notEqual(b.land, space.id);
    // An assistant is ready (the fake one): the minutes start by themselves, in «Aceptar ediciones».
    assert.ok(b.session, 'the demo\'s first try started');
    const sessions = await c.json<{ id: string; cwd: string; permissionMode: string; name: string }[]>(await c.get('/api/sessions'));
    const minutes = sessions.find((x) => x.id === b.session);
    assert.ok(minutes, 'a session of Battuta');
    assert.equal(minutes.cwd, demo.path);
    assert.equal(minutes.permissionMode, 'acceptEdits');
    // The chat shows the session's real first message in plain words: what the server sends is what
    // the page knows how to turn into them.
    const first = await until(async () => (await c.json<{ items: { kind: string; text?: string }[] }>(await c.get(`/api/sessions/${b.session}`))).items.find((i) => i.kind === 'user')?.text, 'the minutes\' first message');
    assert.notEqual(demoMessage(first), null, first);
    s = await c.json<Full>(await c.get('/api/state'));
    assert.equal(s.firstTime.ask, false);
    assert.equal(s.prepare, false);
    assert.equal(s.demoProject.ask, false);
    assert.equal(s.modules.ask, false, 'no profile question on a desktop');
    assert.equal(s.modules.profile, 'office');
    const saved = JSON.parse(await readFile(join(user, '.battuta', 'settings.json'), 'utf8')) as { firstTime: string; prepare: string; modules: { profile: string; pending?: boolean } };
    assert.equal(saved.firstTime, 'done');
    assert.notEqual(saved.prepare, 'pending', 'the start-up step is answered too');
    assert.equal(saved.modules.profile, 'office');
    assert.equal(saved.modules.pending, undefined);
    // A second «Empezar» (another tab, a retry) finds the demo there and lands in it again.
    const again = await c.json<Begin>(await c.post('/api/first-time', { action: 'begin', demo: true }));
    assert.equal(again.land, demo.id);
  } finally { await c.app.close(); await cleanup(); }
});

test('«Empezar» without the demo lands in Mi Espacio and answers the demo; on a server the profile question stays', async () => {
  const { dir, cleanup } = await tempDir();
  const base = await realpath(dir);
  const c = await open(base, join(base, 'user'), { BATTUTA_PUBLIC_URL: 'https://battuta.example.com' });
  try {
    const space = await c.json<View>(await c.post('/api/first-time', { action: 'start' }));
    const b = await c.json<Begin>(await c.post('/api/first-time', { action: 'begin', demo: false }));
    assert.equal(b.land, space.id);
    assert.equal(b.demo, 'no');
    const s = await c.json<Full>(await c.get('/api/state'));
    assert.equal(s.firstTime.ask, false);
    assert.equal(s.demoProject.ask, false);
    assert.equal(s.modules.ask, true, 'whoever installs a server still chooses its profile');
    const list = await c.json<(View & { demo?: boolean })[]>(await c.get('/api/projects'));
    assert.equal(list.some((p) => p.demo), false, 'no demo made');
  } finally { await c.app.close(); await cleanup(); }
});

test('Mi Espacio leaves its Primeros pasos once on a new install; an install that was already there gets none', async () => {
  const { dir, cleanup } = await tempDir();
  const base = await realpath(dir);
  const user = join(base, 'user');
  await mkdir(user);
  let c = await open(base, user);
  try {
    const space = await c.json<View>(await c.post('/api/first-time', { action: 'start' }));
    // The profile is still to be answered: nothing is written yet.
    assert.equal((await c.json<Tasks>(await c.get('/api/tasks'))).open.length, 0);
    await c.post('/api/first-time', { action: 'begin', demo: false });
    const first = (await c.json<Tasks>(await c.get('/api/tasks'))).open;
    assert.deepEqual(first.map((t) => t.text), [
      'Configura Battuta',
      'Tu asistente y sus modelos',
      'Conecta tu correo',
      'Que te avise cuando una conversación te necesita',
      'Crea tu primer proyecto',
      'Pide tu primera rutina',
      'Prueba una receta con algo tuyo',
    ], 'the list reads them as the sketch');
    assert.deepEqual(first.map((t) => t.id), [
      'first-step-config', 'first-step-assistant', 'first-step-mail', 'first-step-notifications',
      'first-step-project', 'first-step-routine', 'first-step-recipe',
    ], 'the tasks keep the catalog ids');
    const config = first[0]!;
    assert.equal(config.project, space.path);
    assert.deepEqual(first.filter((t) => t.parentId === config.id).map((t) => t.text), [
      'Tu asistente y sus modelos', 'Conecta tu correo', 'Que te avise cuando una conversación te necesita',
    ]);
    for (const task of first) assert.equal(task.project, space.path, task.text);
    await c.app.close();
    // A restart finds the mark already taken: the same seven, no more.
    c = await open(base, user);
    assert.equal((await c.json<Tasks>(await c.get('/api/tasks'))).open.length, 7);
  } finally { await c.app.close(); await cleanup(); }

  // On a server the profile question comes after «Empezar»: the tasks wait for its words.
  const srv = await tempDir();
  const srvBase = await realpath(srv.dir);
  const srvUser = join(srvBase, 'user');
  await mkdir(srvUser);
  const srvApp = await open(srvBase, srvUser, { BATTUTA_PUBLIC_URL: 'https://battuta.example.com' });
  try {
    const space = await srvApp.json<View>(await srvApp.post('/api/first-time', { action: 'start' }));
    await srvApp.post('/api/first-time', { action: 'begin', demo: false });
    assert.equal((await srvApp.json<Tasks>(await srvApp.get('/api/tasks'))).open.length, 0, 'the profile is still to answer');
    await srvApp.post('/api/modules/profile', { profile: 'office' });
    const tasks = (await srvApp.json<Tasks>(await srvApp.get('/api/tasks'))).open;
    assert.deepEqual(tasks.map((t) => t.text), [
      'Configura Battuta',
      'Tu asistente y sus modelos',
      'Conecta tu correo',
      'Que te avise cuando una conversación te necesita',
      'Crea tu primer proyecto',
      'Pide tu primera rutina',
      'Prueba una receta con algo tuyo',
    ]);
    assert.equal(tasks[0]!.project, space.path);
    const project = tasks.find((t) => t.text === 'Crea tu primer proyecto')!;
    const detail = await srvApp.json<{ task: { brief: string } }>(await srvApp.get(`/api/tasks/${project.id}`));
    assert.ok(detail.task.brief.includes('expediente'), 'the office profile words');
  } finally { await srvApp.app.close(); await srv.cleanup(); }

  // An install from before (the welcome is answered) that makes Mi Espacio later gets no tasks.
  const old = await tempDir();
  const oldBase = await realpath(old.dir);
  const oldUser = join(oldBase, 'user');
  const oldHome = join(oldUser, '.battuta');
  await mkdir(oldHome, { recursive: true });
  await writeFile(join(oldHome, 'settings.json'), JSON.stringify({ version: 1, firstTime: 'done', theme: 'system' }));
  const oldApp = await open(oldBase, oldUser);
  try {
    await oldApp.post('/api/first-time', { action: 'start' });
    assert.equal((await oldApp.json<Tasks>(await oldApp.get('/api/tasks'))).open.length, 0);
  } finally { await oldApp.app.close(); await old.cleanup(); }
});
