import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { lstat, mkdir, readdir, realpath, writeFile } from 'node:fs/promises';
import { createApp } from '../src/wiring.ts';
import { FakeEngine } from '../src/engine/fake.ts';
import { tempDir } from './helpers.ts';

// Never the machine's git config nor its identity.
let fakeHome = '';
before(async () => {
  const { dir } = await tempDir('battuta-newproj-api-home-');
  const home = await realpath(dir);
  fakeHome = home;
  await writeFile(join(home, '.gitconfig'), '[user]\n\tname = Ana Prueba\n\temail = ana@example.invalid\n');
  process.env.HOME = home;
  // The home folder on Windows, where os.homedir() reads USERPROFILE, not HOME.
  process.env.USERPROFILE = home;
  process.env.GIT_CONFIG_GLOBAL = join(home, '.gitconfig');
  process.env.GIT_CONFIG_NOSYSTEM = '1';
  for (const k of ['GIT_AUTHOR_NAME', 'GIT_AUTHOR_EMAIL', 'GIT_COMMITTER_NAME', 'GIT_COMMITTER_EMAIL', 'EMAIL', 'GIT_DIR', 'GIT_WORK_TREE']) delete process.env[k];
});

type View = { id: string; path: string; name: string; gitInit?: string | null };

test('POST /api/projects/new: validation, 201 with the project, 409 with the next free name, git only with Control de versiones', async () => {
  const { dir, cleanup } = await tempDir();
  const base = await realpath(dir);
  const work = join(base, 'fresh', 'work');
  const app = await createApp({ env: { BATTUTA_HOME: join(base, 'home'), CLAUDE_CONFIG_DIR: join(base, 'claude'), BATTUTA_CLONE_DIR: work, PATH: process.env.PATH }, port: 0, webRoot: base, engine: new FakeEngine() });
  const url = `http://127.0.0.1:${app.port}`;
  try {
    const { code } = (await (await fetch(`${url}/api/open-code`, { method: 'POST', headers: { 'x-battuta-token': app.token, 'content-type': 'application/json' }, body: '{}' })).json()) as { code: string };
    const { session } = (await (await fetch(`${url}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code }) })).json()) as { session: string };
    const h = { 'x-battuta-session': session, 'content-type': 'application/json' };
    const post = (path: string, body: unknown) => fetch(`${url}${path}`, { method: 'POST', headers: h, body: JSON.stringify(body) });
    const get = async <T>(path: string) => (await (await fetch(`${url}${path}`, { headers: h })).json()) as T;

    // Not there yet: the dialog says it will be made.
    assert.deepEqual(await get('/api/projects/new'), { dir: work, realDir: work, exists: false, refused: null, gitIdentity: true, insideRepo: false });
    // Without a session: refused like every route.
    assert.equal((await fetch(`${url}/api/projects/new`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"name":"x"}' })).status, 401);

    // What the body may carry.
    for (const bad of [{}, { name: '' }, { name: 'x'.repeat(201) }, { name: 3 }, { name: 'x', git: 'yes' }, { name: 'x', folder: '' }, { name: 'x', folder: 'y'.repeat(65) }]) {
      assert.equal((await post('/api/projects/new', bad)).status, 400, JSON.stringify(bad));
    }
    for (const bad of [{ name: '🚀' }, { name: '   ' }, { name: 'x', folder: 'Mayúsculas' }, { name: 'x', folder: '../fuera' }, { name: 'x', folder: 'con' }]) {
      const r = await post('/api/projects/new', bad);
      assert.equal(r.status, 400, JSON.stringify(bad));
      assert.equal(((await r.json()) as { error: string }).error, 'bad-name');
    }
    await assert.rejects(lstat(work), 'nothing made by a refused request');

    // Made: the projects folder too; the project keeps the typed name. Not taken as an update of a project «new».
    let r = await post('/api/projects/new', { name: 'Consultas Q4 & docs' });
    assert.equal(r.status, 201);
    const made = (await r.json()) as View;
    assert.equal(made.path, join(work, 'consultas-q4-docs'));
    assert.equal(made.name, 'Consultas Q4 & docs');
    assert.equal(made.gitInit, null);
    assert.equal((await get<{ exists: boolean }>('/api/projects/new')).exists, true);
    assert.ok((await get<View[]>('/api/projects')).some((p) => p.id === made.id && p.name === 'Consultas Q4 & docs'));

    // Taken: the next free one, and the folder there to open it with the normal add.
    r = await post('/api/projects/new', { name: 'consultas q4 docs' });
    assert.equal(r.status, 409);
    const taken = (await r.json()) as { error: string; suggestion: string; existingPath: string };
    assert.deepEqual(taken, { error: 'exists', suggestion: 'consultas-q4-docs-2', existingPath: made.path });
    r = await post('/api/projects/new', { name: 'consultas q4 docs', folder: taken.suggestion });
    assert.equal(r.status, 201);
    assert.equal(((await r.json()) as View).path, join(work, 'consultas-q4-docs-2'));
    assert.equal((await post('/api/projects', { path: taken.existingPath })).status, 201, '«Abrir la que hay»');

    // With git (Desarrollo: Control de versiones on): a repository with its first commit.
    r = await post('/api/projects/new', { name: 'Con git', git: true });
    assert.equal(r.status, 201);
    const g = (await r.json()) as View;
    assert.equal(g.gitInit, 'ok');
    assert.ok((await lstat(join(g.path, '.git'))).isDirectory());

    // Control de versiones off: git is refused before anything is made; without git it still works.
    assert.equal((await post('/api/modules', { id: 'vcs', on: false })).status, 200);
    r = await post('/api/projects/new', { name: 'Sin módulo', git: true });
    assert.equal(r.status, 404);
    assert.deepEqual(await r.json(), { error: 'module_disabled', module: 'vcs' });
    await assert.rejects(lstat(join(work, 'sin-modulo')));
    r = await post('/api/projects/new', { name: 'Sin módulo', git: false });
    assert.equal(r.status, 201);
    assert.deepEqual(await readdir(join(work, 'sin-modulo')), []);
    // The place is not Control de versiones'; git is not asked while it is off, author or not.
    const off = await get<{ dir: string; gitIdentity: boolean; insideRepo: boolean }>('/api/projects/new');
    assert.deepEqual([off.dir, off.gitIdentity, off.insideRepo], [work, false, false]);

    // «Cambiar el nombre» from the list: the shown name only; empty goes back to the folder's.
    assert.equal((await post(`/api/projects/${made.id}`, { name: '  Otro nombre ' })).status, 204);
    assert.equal((await get<View[]>('/api/projects')).find((p) => p.id === made.id)?.name, 'Otro nombre');
    assert.equal((await post(`/api/projects/${made.id}`, { name: '' })).status, 204);
    assert.equal((await get<View[]>('/api/projects')).find((p) => p.id === made.id)?.name, 'consultas-q4-docs');
    assert.equal((await post(`/api/projects/${made.id}`, { name: 'x'.repeat(201) })).status, 400);
    assert.deepEqual(await readdir(made.path), [], 'the folder is never renamed nor written');
  } finally {
    await app.close();
    await cleanup();
  }
});

test('a projects folder set in Ajustes is where «Nuevo» goes; a forbidden one is refused (400 when saved, 403 when used)', async () => {
  const { dir, cleanup } = await tempDir();
  const base = await realpath(dir);
  const home = join(base, 'home');
  const app = await createApp({ env: { BATTUTA_HOME: home, CLAUDE_CONFIG_DIR: join(base, 'claude'), BATTUTA_CLONE_DIR: join(base, 'work'), PATH: process.env.PATH }, port: 0, webRoot: base, engine: new FakeEngine() });
  const url = `http://127.0.0.1:${app.port}`;
  try {
    const { code } = (await (await fetch(`${url}/api/open-code`, { method: 'POST', headers: { 'x-battuta-token': app.token, 'content-type': 'application/json' }, body: '{}' })).json()) as { code: string };
    const { session } = (await (await fetch(`${url}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code }) })).json()) as { session: string };
    const h = { 'x-battuta-session': session, 'content-type': 'application/json' };
    const post = (path: string, body: unknown) => fetch(`${url}${path}`, { method: 'POST', headers: h, body: JSON.stringify(body) });
    const chosen = join(base, 'elegida');
    await mkdir(chosen);
    assert.ok((await post('/api/settings/general', { cloneDir: chosen })).ok);
    let r = await post('/api/projects/new', { name: 'Aquí' });
    assert.equal(r.status, 201);
    assert.equal(((await r.json()) as View).path, join(chosen, 'aqui'));
    // Battuta's own folder is a forbidden place (spec 6): refused when saved (its use
    // is still refused for a folder that came another way, tested in forbidden-project.test.ts).
    r = await post('/api/settings/general', { cloneDir: join(home, 'projects') });
    assert.equal(r.status, 400);
    assert.equal(((await r.json()) as { error: string }).error, 'forbidden');
    r = await post('/api/projects/new', { name: 'Dentro' });
    assert.equal(r.status, 201);
    assert.equal(((await r.json()) as View).path, join(chosen, 'dentro'), 'the folder saved before stays');
    await assert.rejects(lstat(join(home, 'projects')));
    // An allowed projects folder whose child is a forbidden place (~/.config and «gh»): 403, there or not.
    await mkdir(join(fakeHome, '.config'), { recursive: true });
    assert.ok((await post('/api/settings/general', { cloneDir: join(fakeHome, '.config') })).ok);
    r = await post('/api/projects/new', { name: 'gh' });
    assert.equal(r.status, 403);
    await assert.rejects(lstat(join(fakeHome, '.config', 'gh')));
    await mkdir(join(fakeHome, '.config', 'gh'));
    r = await post('/api/projects/new', { name: 'GH' });
    assert.equal(r.status, 403, 'not 409 exists: never offered to open');
    assert.deepEqual(await readdir(join(fakeHome, '.config', 'gh')), []);
    // A projects folder inside a repository: the dialog is told before.
    const repo = join(base, 'repo');
    await mkdir(join(repo, 'work'), { recursive: true });
    execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: repo });
    assert.ok((await post('/api/settings/general', { cloneDir: join(repo, 'work') })).ok);
    const place = (await (await fetch(`${url}/api/projects/new`, { headers: h })).json()) as { insideRepo: boolean; gitIdentity: boolean };
    assert.deepEqual([place.insideRepo, place.gitIdentity], [true, true]);
  } finally {
    await app.close();
    await cleanup();
  }
});
