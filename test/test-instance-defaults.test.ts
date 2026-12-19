import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, readdir, realpath, symlink, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { homedir } from 'node:os';
import { resolvePaths } from '../src/system/paths.ts';
import { createApp, type AppOptions } from '../src/wiring.ts';
import { FakeEngine } from '../src/engine/fake.ts';
import type { AppState } from '../src/shared/api.ts';
import { tempDir } from './helpers.ts';

// A Battuta started with a data folder of its own (BATTUTA_HOME, a test instance) proposes what it
// makes by default next to that folder, never in the person's home: Mi Espacio, the demo
// project and the folder to clone into. An ordinary install, the container and a multi-user
// extension stay as they were: in the home folder.

async function start(env: Record<string, string | undefined>, more: Partial<AppOptions> = {}) {
  const app = await createApp({ env: { PATH: process.env.PATH, LANG: 'es_ES.UTF-8', ...env }, port: 0, webRoot: env.HOME!, engine: new FakeEngine(), ...more });
  const base = `http://127.0.0.1:${app.port}`;
  const { code } = (await (await fetch(`${base}/api/open-code`, { method: 'POST', headers: { 'x-battuta-token': app.token, 'content-type': 'application/json' }, body: '{}' })).json()) as { code: string };
  const { session } = (await (await fetch(`${base}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code }) })).json()) as { session: string };
  const h = { 'x-battuta-session': session, 'content-type': 'application/json' };
  const get = async <T>(path: string) => (await (await fetch(`${base}${path}`, { headers: h })).json()) as T;
  const post = async <T>(path: string, body: unknown) => { const r = await fetch(`${base}${path}`, { method: 'POST', headers: h, body: JSON.stringify(body) }); return { status: r.status, body: (await r.json()) as T }; };
  return { app, get, post };
}

const names = async (dir: string) => (await readdir(dir).catch(() => [] as string[])).sort();

test('the data folder by default never moves: the same as the system\'s home says on macOS and Linux, the system\'s on Windows whatever HOME is', () => {
  // A normal start, launchd and the container: the process's own environment.
  const own = resolvePaths(process.env);
  assert.equal(own.battutaHome, process.env.BATTUTA_HOME ? join(process.env.BATTUTA_HOME) : join(homedir(), '.battuta'));
  // macOS and Linux: an environment handed in with its own HOME (a test) has its defaults there.
  const h = resolve('/elsewhere/home');
  const other = resolvePaths({ HOME: '/elsewhere/home' }, 'linux');
  assert.deepEqual([other.battutaHome, other.claudeHome, other.cloneDir, other.userHome], [join(h, '.battuta'), join(h, '.claude'), join(h, 'Projects'), h]);
  // Windows: the system's home folder ignores HOME (a shell like Git's sets one), and so do the defaults.
  const win = resolvePaths({ HOME: '/elsewhere/home' }, 'win32');
  assert.deepEqual([win.battutaHome, win.claudeHome, win.cloneDir], [join(homedir(), '.battuta'), join(homedir(), '.claude'), join(homedir(), 'Projects')]);
  assert.equal(win.userHome, resolve('/elsewhere/home'), 'userHome as always');
});

test('with a data folder of its own, Mi Espacio, the demo and «Clonar» go next to it, and nothing is written in the home folder', async () => {
  const t = await tempDir('battuta-test-instance-');
  const root = await realpath(t.dir);
  const home = join(root, 'home');
  const data = join(root, 'instance', 'data');
  await mkdir(home, { recursive: true });
  // The start asks `gh auth status` (checks.ts) when gh is there, and a recent gh keeps a state of its
  // own (~/.local/state/gh): gh's, not something Battuta puts in the home folder, so it goes apart.
  const { app, get, post } = await start({ HOME: home, BATTUTA_HOME: data, CLAUDE_CONFIG_DIR: join(root, 'claude'), XDG_STATE_HOME: join(root, 'state') });
  try {
    const next = join(root, 'instance');
    assert.equal((await get<AppState>('/api/state')).firstTime?.parent, join(next, 'Battuta'));
    assert.equal((await get<{ dir: string }>('/api/clone/defaults')).dir, join(next, 'Projects'));
    const space = await post<{ path: string }>('/api/first-time', { action: 'start' });
    assert.equal(space.status, 201, JSON.stringify(space.body));
    assert.ok(space.body.path.startsWith(join(next, 'Battuta')), space.body.path);
    const demo = await post<{ project: { path: string } }>('/api/demo-project', { action: 'create' });
    assert.equal(demo.status, 201, JSON.stringify(demo.body));
    assert.ok(demo.body.project.path.startsWith(join(next, 'Battuta')), demo.body.project.path);
    assert.deepEqual(await names(home), [], `nothing in the home folder: ${(await readdir(home, { recursive: true })).sort().join(', ')}`);
  } finally { await app.close().catch(() => {}); await t.cleanup(); }
});

test('a test instance inside a repository keeps Mi Espacio next to its data folder: the repository holds both folders', async () => {
  const t = await tempDir('battuta-test-instance-');
  const root = await realpath(t.dir);
  const home = join(root, 'home');
  await mkdir(home, { recursive: true });
  execFileSync('git', ['init', '-q'], { cwd: root });
  const { app, get, post } = await start({ HOME: home, BATTUTA_HOME: join(root, 'x', 'data'), CLAUDE_CONFIG_DIR: join(root, 'claude') });
  try {
    const parent = join(root, 'x', 'Battuta');
    assert.equal((await get<AppState>('/api/state')).firstTime?.parent, parent);
    const space = await post<{ path: string }>('/api/first-time', { action: 'start' });
    assert.equal(space.status, 201, JSON.stringify(space.body));
    assert.equal(space.body.path, join(parent, 'my-space'));
  } finally { await app.close().catch(() => {}); await t.cleanup(); }
});

test('an ordinary install (BATTUTA_HOME is <home>/.battuta, or not given, as in the container) keeps them in the home folder', async () => {
  const t = await tempDir('battuta-test-instance-');
  const root = await realpath(t.dir);
  const home = join(root, 'home');
  await mkdir(home, { recursive: true });
  for (const env of [{ BATTUTA_HOME: join(home, '.battuta') }, {}]) {
    const { app, get } = await start({ HOME: home, CLAUDE_CONFIG_DIR: join(root, 'claude'), ...env });
    try {
      assert.equal((await get<AppState>('/api/state')).firstTime?.parent, join(home, 'Battuta'), JSON.stringify(env));
      assert.equal((await get<{ dir: string }>('/api/clone/defaults')).dir, join(home, 'Projects'), JSON.stringify(env));
    } finally { await app.close().catch(() => {}); }
  }
  await t.cleanup();
});

/**
 * A made-up home where Battuta is cloned as `folder` (`battuta` unless given); `Battuta` is the same
 * folder, by the disk's case or by a link.
 */
async function homeWithClone(folder = 'battuta') {
  const t = await tempDir('battuta-test-instance-');
  const root = await realpath(t.dir);
  const home = join(root, 'home');
  const code = join(home, folder);
  await mkdir(code, { recursive: true });
  execFileSync('git', ['init', '-q'], { cwd: code });
  await writeFile(join(code, 'package.json'), '{}');
  if (!existsSync(join(home, 'Battuta'))) await symlink(code, join(home, 'Battuta'));
  // The installation is that folder, and git there is never asked at start.
  const more: Partial<AppOptions> = { selfUpdate: { checkout: code, git: async () => ({ ok: false, out: '', err: 'not-a-repo' }) } };
  return { root, home, code, more, cleanup: t.cleanup };
}

test('Battuta cloned in ~/battuta (the same folder as ~/Battuta): Mi Espacio and the demo go to ~/Battuta-workspace, nothing inside the installation', async () => {
  const { root, home, code, more, cleanup } = await homeWithClone();
  const before = await names(code);
  const { app, get, post } = await start({ HOME: home, BATTUTA_HOME: join(home, '.battuta'), CLAUDE_CONFIG_DIR: join(root, 'claude') }, more);
  try {
    const workspace = join(home, 'Battuta-workspace');
    assert.equal((await get<AppState>('/api/state')).firstTime?.parent, workspace);
    const space = await post<{ path: string }>('/api/first-time', { action: 'start' });
    assert.equal(space.status, 201, JSON.stringify(space.body));
    assert.equal(space.body.path, join(workspace, 'my-space'));
    const demo = await post<{ project: { path: string } }>('/api/demo-project', { action: 'create' });
    assert.equal(demo.status, 201, JSON.stringify(demo.body));
    assert.equal(demo.body.project.path, join(workspace, 'demo-project'));
    assert.equal((await get<{ dir: string }>('/api/clone/defaults')).dir, join(home, 'Projects'), '«Clonar» as always');
    assert.deepEqual(await names(code), before, 'nothing written in the installation');
  } finally { await app.close().catch(() => {}); await cleanup(); }
});

test('a ~/Battuta-workspace that is already there is adopted with what it holds', async () => {
  const { root, home, more, cleanup } = await homeWithClone();
  const workspace = join(home, 'Battuta-workspace');
  await mkdir(workspace);
  await writeFile(join(workspace, 'mio.txt'), 'x');
  const { app, get, post } = await start({ HOME: home, BATTUTA_HOME: join(home, '.battuta'), CLAUDE_CONFIG_DIR: join(root, 'claude') }, more);
  try {
    assert.equal((await get<AppState>('/api/state')).firstTime?.parent, workspace);
    const space = await post<{ path: string }>('/api/first-time', { action: 'start' });
    assert.equal(space.status, 201, JSON.stringify(space.body));
    assert.equal(space.body.path, join(workspace, 'my-space'));
    assert.deepEqual(await names(workspace), ['mio.txt', 'my-space']);
  } finally { await app.close().catch(() => {}); await cleanup(); }
});

test('an install that already has Mi Espacio inside ~/Battuta keeps it there: nothing moves and the demo goes next to it', async () => {
  // Cloned as `Battuta` itself: on a disk that tells the case apart, `Battuta` as a link to
  // `battuta` is not the same folder, and a link is never followed (the demo would be refused).
  const { root, home, code, more, cleanup } = await homeWithClone('Battuta');
  const data = join(home, '.battuta');
  const old = join(home, 'Battuta', 'my-space');
  await mkdir(old);
  await writeFile(join(old, 'nota.md'), 'x');
  await mkdir(data);
  await writeFile(join(data, 'settings.json'), JSON.stringify({ version: 1, theme: 'system' }));
  await writeFile(join(data, 'projects.json'), JSON.stringify({ version: 1, projects: [{ path: old, added: true, hidden: false, space: true, addedAt: 1 }] }));
  // Named: on Windows the data folder is the system's home's whatever HOME says (the first test here).
  const { app, post } = await start({ HOME: home, BATTUTA_HOME: data, CLAUDE_CONFIG_DIR: join(root, 'claude') }, more);
  try {
    const space = await post<{ path: string }>('/api/first-time', { action: 'start' });
    assert.equal(space.status, 200, JSON.stringify(space.body));
    assert.equal(space.body.path, old);
    const demo = await post<{ project: { path: string } }>('/api/demo-project', { action: 'create' });
    assert.equal(demo.status, 201, JSON.stringify(demo.body));
    // Where Mi Espacio's folder really is, spelt as the disk spells it.
    assert.equal(await realpath(demo.body.project.path), await realpath(join(home, 'Battuta', 'demo-project')));
    assert.deepEqual(await names(old), ['nota.md']);
    assert.equal(existsSync(join(home, 'Battuta-workspace')), false, 'nothing made next door');
    assert.ok((await names(code)).includes('my-space'));
  } finally { await app.close().catch(() => {}); await cleanup(); }
});

test('with a multi-user extension nothing changes: each person\'s home folder, whatever BATTUTA_HOME is', async () => {
  const t = await tempDir('battuta-test-instance-');
  const root = await realpath(t.dir);
  const home = join(root, 'home');
  const person = join(root, 'people', 'p1');
  await mkdir(home, { recursive: true });
  await mkdir(person, { recursive: true });
  const me = { id: 'p1', name: 'Ana' };
  const { app, get } = await start({ HOME: home, BATTUTA_HOME: join(root, 'server'), CLAUDE_CONFIG_DIR: join(root, 'claude') }, {
    tenancy: { identity: { current: () => me }, data: { forPrincipal: () => person }, launcher: { launch: async () => ({ code: 0 }) }, audit: { record: () => {} } },
  });
  try {
    assert.equal((await get<AppState>('/api/state')).firstTime?.parent, join(home, 'Battuta'));
    assert.equal((await get<{ dir: string }>('/api/clone/defaults')).dir, join(home, 'Projects'));
  } finally { await app.close().catch(() => {}); await t.cleanup(); }
});

test('with a multi-user extension and Battuta cloned in the home\'s ~/battuta, the same folder next door', async () => {
  const { root, home, more, cleanup } = await homeWithClone();
  const person = join(root, 'people', 'p1');
  await mkdir(person, { recursive: true });
  const me = { id: 'p1', name: 'Ana' };
  const { app, get } = await start({ HOME: home, BATTUTA_HOME: join(root, 'server'), CLAUDE_CONFIG_DIR: join(root, 'claude') }, {
    ...more,
    tenancy: { identity: { current: () => me }, data: { forPrincipal: () => person }, launcher: { launch: async () => ({ code: 0 }) }, audit: { record: () => {} } },
  });
  try {
    assert.equal((await get<AppState>('/api/state')).firstTime?.parent, join(home, 'Battuta-workspace'));
  } finally { await app.close().catch(() => {}); await cleanup(); }
});
