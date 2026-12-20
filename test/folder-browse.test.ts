import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmod, mkdir, realpath, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { browseFolder, BrowseError, type BrowseOptions } from '../src/system/folder-browse.ts';
import { forbiddenRoots, underForbidden, type ForbiddenRoots } from '../src/system/changed-files.ts';
import { realSpelling, realSpellingNow } from '../src/system/fsinfo.ts';
import { forbiddenPaths } from '../src/system/files.ts';
import { createApp } from '../src/wiring.ts';
import { FakeEngine } from '../src/engine/fake.ts';
import { SYSTEM_DIR, tempDir } from './helpers.ts';

/**
 * The folder browser of «Carpeta de este equipo» (spec 6): a made-up home folder in a
 * temp folder, never the real one, with made-up credential folders in it.
 */
let base = '';
let home = '';
let cleanup: () => Promise<void> = async () => {};
let roots: ForbiddenRoots;
const projectsDir = () => join(home, 'Projects');
const moved = () => join(base, 'Configuración-gh');

before(async () => {
  const t = await tempDir('battuta-browse-');
  cleanup = t.cleanup;
  base = await realpath(t.dir);
  home = join(base, 'home');
  for (const d of ['Projects/alpha/.git', 'Projects/beta', 'Projects/Gamma', 'Projects/.hidden-one', 'Projects/node_modules', '.ssh/inner', '.claude', '.battuta', '.aws', '.config/gh', '.config/other', 'Library/Keychains', 'Library/Other', 'Documents']) {
    await mkdir(join(home, d), { recursive: true });
  }
  await mkdir(moved());
  await writeFile(join(home, 'Projects', 'notes.txt'), 'never listed');
  await writeFile(join(home, '.ssh', 'id_test'), 'not a real key');
  roots = await forbiddenRoots(forbiddenPaths({ home, claudeHome: join(home, '.claude'), battutaHome: join(home, '.battuta'), env: { GH_CONFIG_DIR: moved() } }));
});
after(() => cleanup());

const opts = (over: Partial<BrowseOptions> = {}): BrowseOptions => ({ path: null, start: projectsDir(), fallback: home, forbidden: roots, projects: [], ...over });
const names = async (over: Partial<BrowseOptions> = {}) => (await browseFolder(opts(over))).entries.map((e) => e.name);
const codeOf = async (over: Partial<BrowseOptions>) => { try { await browseFolder(opts(over)); return 'ok'; } catch (e) { if (e instanceof BrowseError) return e.code; throw e; } };

test('a server does not offer system folders or a whole home, and still offers the projects folder', async () => {
  const systemFolders = { homes: [home] };
  assert.equal(await codeOf({ path: home, systemFolders }), 'forbidden');
  assert.equal(await codeOf({ path: join(home, 'Documents'), systemFolders }), 'ok', 'a personal folder is not a system tree');
  assert.deepEqual(await names({ path: projectsDir(), systemFolders }), ['alpha', 'beta', 'Gamma', 'node_modules']);
  // A link inside an allowed folder is checked by where it leads: the whole home and a system tree
  // are not offered, and neither is entered through the link.
  const links = join(base, 'system-links');
  await mkdir(links, { recursive: true });
  await symlink(home, join(links, 'to-home'));
  await symlink(join(home, 'Library'), join(links, 'to-library'));
  assert.deepEqual(await names({ path: links, systemFolders }), []);
  assert.equal(await codeOf({ path: join(links, 'to-home'), systemFolders }), 'forbidden');
  // The same paths on a desktop are unchanged: no system filter is passed there.
  assert.ok((await names({ path: home, hidden: true })).includes('.config'));
  assert.deepEqual(await names({ path: links }), ['to-home', 'to-library'], 'on a desktop the links are listed');
});

test('it starts at the projects folder and lists only its folders, by name, the hidden ones only when asked', async () => {
  const r = await browseFolder(opts());
  assert.equal(r.path, projectsDir());
  assert.equal(r.parent, home);
  assert.equal(r.truncated, false);
  assert.equal(r.unreadable, undefined);
  assert.deepEqual(r.entries.map((e) => e.name), ['alpha', 'beta', 'Gamma', 'node_modules'], 'no file, no dot folder, case-blind order');
  assert.equal(r.entries.find((e) => e.name === 'alpha')!.isRepo, true);
  assert.equal(r.entries.find((e) => e.name === 'beta')!.isRepo, false);
  assert.equal(r.entries[0]!.path, join(projectsDir(), 'alpha'));
  assert.deepEqual(await names({ hidden: true }), ['.hidden-one', 'alpha', 'beta', 'Gamma', 'node_modules']);
  // The root of the disk has no parent.
  assert.equal((await browseFolder(opts({ path: '/' }))).parent, null);
});

test('when the projects folder is not there yet, it starts at its nearest existing parent; a bad path is refused', async () => {
  assert.equal((await browseFolder(opts({ start: join(home, 'Projects', 'not', 'yet') }))).path, projectsDir());
  assert.equal((await browseFolder(opts({ start: '' }))).path, home, 'no projects folder: the home folder');
  assert.equal(await codeOf({ path: 'relative/path' }), 'bad-folder');
  assert.equal(await codeOf({ path: join(home, 'nope') }), 'bad-folder');
  assert.equal(await codeOf({ path: join(home, 'Projects', 'notes.txt') }), 'bad-folder');
});

test('the home folder can be browsed; its forbidden folders are never listed, even with the hidden ones', async () => {
  const top = await names({ path: home, hidden: true });
  for (const f of ['.ssh', '.claude', '.battuta', '.aws']) assert.ok(!top.includes(f), f);
  assert.deepEqual(top, ['.config', 'Documents', 'Library', 'Projects']);
  assert.deepEqual(await names({ path: join(home, '.config'), hidden: true }), ['other']);
  assert.deepEqual(await names({ path: join(home, 'Library') }), ['Other']);
  assert.ok(!(await names({ path: base })).includes('Configuración-gh'), 'a store moved by the environment');
});

test('a forbidden folder is refused however it is asked for: inside, by case, NFD, a link, the data volume', async () => {
  await symlink(join(home, '.ssh'), join(home, 'keys-link'));
  await symlink(join(home, '.ssh', 'inner'), join(home, 'inner-link'));
  const asked = [
    join(home, '.ssh'), join(home, '.ssh', 'inner'), join(home, '.SSH'), join(home, '.Ssh', 'inner'), join(home, 'Library', 'KEYCHAINS'),
    moved().normalize('NFD'), moved().toUpperCase(),
    join(home, 'keys-link'), join(home, 'inner-link'),
    join(home, 'Projects', '..', '.ssh'),
  ];
  if (process.platform === 'darwin') asked.push(`/System/Volumes/Data${join(home, '.ssh')}`);
  for (const path of asked) assert.equal(await codeOf({ path }), 'forbidden', path);
  // The projects folder itself in a forbidden place: it starts at the home folder instead.
  assert.equal((await browseFolder(opts({ start: join(home, '.ssh') }))).path, home);
});

test('a link to an allowed folder is listed, marked; one into a forbidden place, to a file or broken, is not', async () => {
  const dir = join(base, 'links');
  await mkdir(join(base, 'elsewhere', 'real-one'), { recursive: true });
  await mkdir(dir);
  await symlink(join(base, 'elsewhere', 'real-one'), join(dir, 'to-allowed'));
  await symlink(join(home, '.ssh'), join(dir, 'to-ssh'));
  await symlink(join(home, '.ssh', 'inner'), join(dir, 'to-inside-ssh'));
  await symlink(join(home, '.claude'), join(dir, 'to-claude'));
  await symlink(moved(), join(dir, 'to-moved'));
  await symlink(join(home, 'Projects', 'notes.txt'), join(dir, 'to-file'));
  await symlink(join(base, 'gone'), join(dir, 'broken'));
  const r = await browseFolder(opts({ path: dir, projects: [join(base, 'elsewhere', 'real-one')] }));
  assert.deepEqual(r.entries, [{ name: 'to-allowed', path: join(dir, 'to-allowed'), kind: 'dir', isProject: true, isRepo: false, link: true }]);
  // Entered through the link, it keeps the path as asked for: «Subir» goes back where it was.
  const inLink = await browseFolder(opts({ path: join(dir, 'to-allowed') }));
  assert.equal(inLink.parent, dir);
  assert.equal(inLink.isProject, false, 'no projects given');
});

test('a folder the system does not let Battuta read is said, not an error', { skip: process.platform === 'win32' ? 'Windows has no POSIX permission bits: chmod cannot refuse a folder there' : process.getuid?.() === 0 ? 'root reads everything' : false }, async () => {
  const locked = join(base, 'locked');
  await mkdir(join(locked, 'inside'), { recursive: true });
  await chmod(locked, 0o000);
  try {
    const r = await browseFolder(opts({ path: locked }));
    assert.equal(r.unreadable, true);
    assert.equal(r.reason, 'denied');
    assert.deepEqual(r.entries, []);
    assert.equal(r.parent, base);
    // And in a listing, the locked folder is still there to be picked.
    assert.ok((await names({ path: base })).includes('locked'));
  } finally {
    await chmod(locked, 0o755);
  }
});

test('no file is opened: a pipe called .git marks a repository without being read, files are not listed', { skip: process.platform === 'win32' && 'no FIFOs on Windows: mkfifo does not exist there', timeout: 10_000 }, async () => {
  const dir = join(base, 'pipes');
  await mkdir(join(dir, 'worktree-like'), { recursive: true });
  // Opening a pipe for reading would wait forever: the test would time out.
  execFileSync('mkfifo', [join(dir, 'worktree-like', '.git')]);
  execFileSync('mkfifo', [join(dir, 'a-pipe')]);
  await writeFile(join(dir, 'locked.txt'), 'x');
  await chmod(join(dir, 'locked.txt'), 0o000);
  const r = await browseFolder(opts({ path: dir, hidden: true }));
  assert.deepEqual(r.entries, [{ name: 'worktree-like', path: join(dir, 'worktree-like'), kind: 'dir', isProject: false, isRepo: true }]);
  assert.deepEqual((await browseFolder(opts({ path: join(dir, 'worktree-like'), hidden: true }))).entries, [], 'the pipe is not a folder');
});

test('projects are marked, the folder listed too, also when the project was added through a link', async () => {
  await symlink(projectsDir(), join(base, 'projects-link'));
  const r = await browseFolder(opts({ projects: [join(projectsDir(), 'beta'), join(base, 'projects-link', 'Gamma'), projectsDir()] }));
  assert.equal(r.isProject, true);
  assert.deepEqual(r.entries.filter((e) => e.isProject).map((e) => e.name), ['beta', 'Gamma']);
});

test('at most `max` folders, with `truncated`; at most `maxScan` names read', async () => {
  const many = join(base, 'many');
  for (let i = 1; i <= 12; i++) await mkdir(join(many, `f${i}`), { recursive: true });
  await mkdir(join(many, '.ssh-not'), { recursive: true });
  const five = await browseFolder(opts({ path: many, max: 5 }));
  assert.deepEqual(five.entries.map((e) => e.name), ['f1', 'f2', 'f3', 'f4', 'f5'], 'numeric order');
  assert.equal(five.truncated, true);
  assert.equal((await browseFolder(opts({ path: many, max: 12 }))).truncated, false, 'exactly the cap: nothing left out');
  const scanned = await browseFolder(opts({ path: many, maxScan: 3 }));
  assert.equal(scanned.truncated, true);
  assert.ok(scanned.entries.length <= 3);
});

test('with files, the folders come first: a folder of 700 files still lists its two subfolders, and the cap cuts files', async () => {
  const scans = join(base, 'escaner');
  for (const d of ['contratos', 'facturas']) await mkdir(join(scans, d), { recursive: true });
  for (let i = 1; i <= 700; i++) await writeFile(join(scans, `escaneo-${String(i).padStart(3, '0')}.pdf`), '');
  const listed = await browseFolder(opts({ path: scans, files: true }));
  assert.equal(listed.entries.length, 500);
  assert.equal(listed.truncated, true);
  assert.deepEqual(listed.entries.slice(0, 2).map((e) => [e.name, e.kind]), [['contratos', 'dir'], ['facturas', 'dir']], 'both subfolders, before any file');
  assert.equal(listed.entries[2]!.name, 'escaneo-001.pdf', 'then the files, by name');
  assert.ok(listed.entries.slice(2).every((e) => e.kind === 'file'));
});

test('at most `maxLinks` links are followed, in order, with `truncated`; plain folders do not count', async () => {
  const dir = join(base, 'many-links');
  await mkdir(join(base, 'link-targets', 'ok'), { recursive: true });
  await mkdir(dir);
  for (let i = 1; i <= 6; i++) await mkdir(join(dir, `d${i}`));
  // Into the forbidden place, an allowed folder, the forbidden place again, then two allowed ones.
  for (const [n, to] of [['l1', join(home, '.ssh')], ['l2', join(base, 'link-targets', 'ok')], ['l3', join(home, '.ssh', 'inner')], ['l4', join(base, 'link-targets', 'ok')], ['l5', join(base, 'link-targets', 'ok')]] as const) {
    await symlink(to, join(dir, n));
  }
  const all = await browseFolder(opts({ path: dir }));
  assert.deepEqual(all.entries.map((e) => e.name), ['d1', 'd2', 'd3', 'd4', 'd5', 'd6', 'l2', 'l4', 'l5']);
  assert.equal(all.truncated, false);
  const capped = await browseFolder(opts({ path: dir, maxLinks: 3 }));
  assert.deepEqual(capped.entries.map((e) => e.name), ['d1', 'd2', 'd3', 'd4', 'd5', 'd6', 'l2'], 'three links checked (l1 to l3), two of them forbidden; the rest left out');
  assert.equal(capped.truncated, true);
  assert.equal((await browseFolder(opts({ path: dir, maxLinks: 5 }))).truncated, false, 'exactly the cap: nothing left out');
  const noLinks = await browseFolder(opts({ path: dir, maxLinks: 0 }));
  assert.deepEqual(noLinks.entries.map((e) => e.name), ['d1', 'd2', 'd3', 'd4', 'd5', 'd6'], 'plain folders are never capped by it');
  assert.equal(noLinks.truncated, true);
});

test('the forbidden check compares resolved text: inside, the root itself, never a name that only starts like it', async () => {
  const ssh = join(home, '.ssh');
  for (const p of [ssh, join(ssh, 'inner'), `${ssh}/./inner`, `${ssh}//inner/`, join(home, 'Projects') + '/../.ssh', join(home, '.SSH', 'x'), `${ssh}/..env`]) assert.ok(underForbidden(p, roots), p);
  for (const p of [`${ssh}x`, `${ssh}-notes`, `${ssh}/..`, `${ssh}/../Projects`, home, '/']) assert.ok(!underForbidden(p, roots), p);
  // The real spelling worked out without blocking is the same as the one that blocks, links and missing tails too.
  await symlink(join(home, '.ssh', 'inner'), join(base, 'to-inner'));
  for (const p of [join(base, 'to-inner'), join(base, 'to-inner', 'not', 'yet'), join(home, 'nope', 'deeper'), home]) {
    assert.equal(await realSpellingNow(p), realSpelling(p), p);
  }
});

test('GET /api/projects/browse on a server: a system folder is forbidden, the projects folder still starts', async () => {
  const t = await tempDir();
  const b = await realpath(t.dir);
  const saved = process.env.HOME;
  process.env.HOME = home;
  const app = await createApp({ env: { BATTUTA_HOME: join(b, 'battuta'), CLAUDE_CONFIG_DIR: join(b, 'claude'), BATTUTA_CLONE_DIR: projectsDir(), BATTUTA_PUBLIC_URL: 'https://battuta.example.com', HOME: home, PATH: process.env.PATH }, port: 0, webRoot: b, engine: new FakeEngine() });
  const url = `http://127.0.0.1:${app.port}`;
  try {
    const { code } = (await (await fetch(`${url}/api/open-code`, { method: 'POST', headers: { 'x-battuta-token': app.token, 'content-type': 'application/json' }, body: '{}' })).json()) as { code: string };
    const { session } = (await (await fetch(`${url}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code }) })).json()) as { session: string };
    const get = (q: string) => fetch(`${url}/api/projects/browse${q}`, { headers: { 'x-battuta-session': session } });
    assert.equal(((await (await get('')).json()) as { path: string }).path, projectsDir());
    const system = await get(`?path=${encodeURIComponent(home)}`);
    assert.equal(system.status, 400);
    assert.equal(((await system.json()) as { error: string }).error, 'forbidden');
    // Added by hand, with no origin, the same: what the browser never offers is not taken either.
    const add = (path: string) => fetch(`${url}/api/projects`, { method: 'POST', headers: { 'x-battuta-session': session, 'content-type': 'application/json' }, body: JSON.stringify({ path }) });
    for (const path of ['/', home, SYSTEM_DIR]) {
      const r = await add(path);
      assert.equal(r.status, 400, path);
      assert.equal(((await r.json()) as { error: string }).error, 'forbidden', path);
    }
    assert.equal((await add(join(projectsDir(), 'alpha'))).status, 201, 'a project folder still is one');
  } finally {
    await app.close();
    process.env.HOME = saved;
    await t.cleanup();
  }
});

test('GET /api/projects/browse: session only, the projects folder first, 400 forbidden and bad-folder', async () => {
  const t = await tempDir();
  const b = await realpath(t.dir);
  const saved = process.env.HOME;
  process.env.HOME = home;
  const app = await createApp({ env: { BATTUTA_HOME: join(b, 'battuta'), CLAUDE_CONFIG_DIR: join(b, 'claude'), BATTUTA_CLONE_DIR: projectsDir(), HOME: home, PATH: process.env.PATH }, port: 0, webRoot: b, engine: new FakeEngine() });
  const url = `http://127.0.0.1:${app.port}`;
  try {
    const { code } = (await (await fetch(`${url}/api/open-code`, { method: 'POST', headers: { 'x-battuta-token': app.token, 'content-type': 'application/json' }, body: '{}' })).json()) as { code: string };
    const { session } = (await (await fetch(`${url}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code }) })).json()) as { session: string };
    const get = (q: string) => fetch(`${url}/api/projects/browse${q}`, { headers: { 'x-battuta-session': session } });
    assert.equal((await fetch(`${url}/api/projects/browse`)).status, 401);
    const first = (await (await get('')).json()) as { path: string; entries: { name: string }[] };
    assert.equal(first.path, projectsDir());
    assert.deepEqual(first.entries.map((e) => e.name), ['alpha', 'beta', 'Gamma', 'node_modules']);
    const hidden = (await (await get(`?path=${encodeURIComponent(home)}&hidden=1`)).json()) as { entries: { name: string }[] };
    assert.ok(hidden.entries.some((e) => e.name === '.config') && !hidden.entries.some((e) => e.name === '.ssh'));
    for (const [q, error] of [[join(home, '.ssh'), 'forbidden'], [join(home, '.SSH', 'inner'), 'forbidden'], ['relative', 'bad-folder'], [join(home, 'nope'), 'bad-folder'], ['/' + 'x'.repeat(5000), 'bad-folder']] as const) {
      const r = await get(`?path=${encodeURIComponent(q)}`);
      assert.equal(r.status, 400, q.slice(0, 80));
      assert.equal(((await r.json()) as { error: string }).error, error);
    }
  } finally {
    await app.close();
    process.env.HOME = saved;
    await t.cleanup();
  }
});
