import { test } from 'node:test';
import assert from 'node:assert/strict';
import { lstat, mkdir, readFile, realpath, rm, stat, symlink, utimes, writeFile } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createApp } from '../src/wiring.ts';
import { FakeEngine } from '../src/engine/fake.ts';
import { Projects } from '../src/core/projects.ts';
import { localConversationReader } from '../src/system/local-reader.ts';
import { forbiddenPlace, forbiddenRoots, forbiddenRootsCache, type ForbiddenRoots } from '../src/system/changed-files.ts';
import { Files, forbiddenPaths } from '../src/system/files.ts';
import { ensureProjectsFolder, makeProjectFolder, NewFolderError, projectsFolderState } from '../src/system/new-folder.ts';
import { planInit } from '../src/system/git-init.ts';
import { localSource } from '../src/server/routes/panels.ts';
import { SessionManager } from '../src/core/sessions.ts';
import { PermissionRules } from '../src/core/permissions.ts';
import { makeT } from '../src/shared/i18n/t.ts';
import { tempDir } from './helpers.ts';
import { UNTIL_MS } from './until.ts';

// A forbidden place (spec 6) never becomes a project, the clone folder nor a session's
// folder. Only temp folders: the home folder here is a temp one, never the machine's.

const L = (o: Record<string, unknown>) => JSON.stringify(o);

/** A temp home with the places to try: ~/.ssh and a subfolder, links to both, ~/.claude and ~/.battuta. */
async function place() {
  const t = await tempDir('battuta-forbidden-');
  const base = await realpath(t.dir);
  const home = join(base, 'home');
  await mkdir(join(home, '.ssh', 'keys'), { recursive: true });
  await mkdir(join(home, '.claude', 'projects'), { recursive: true });
  await mkdir(join(home, '.battuta'), { recursive: true });
  await mkdir(join(home, '.aws'), { recursive: true });
  const work = join(home, 'work', 'shop');
  await mkdir(work, { recursive: true });
  const links = join(base, 'links');
  await mkdir(links);
  await symlink(join(home, '.ssh'), join(links, 'to-ssh'));
  await symlink(join(home, '.ssh', 'keys'), join(links, 'to-keys'));
  await symlink(home, join(links, 'to-home'));
  const forbidden = forbiddenPaths({ home, claudeHome: join(home, '.claude'), battutaHome: join(home, '.battuta') });
  // Each of these is in or under a forbidden place: as given, through a link, or in another case.
  const refused = [
    join(home, '.ssh'), join(home, '.ssh', 'keys'), join(home, '.ssh', 'not-yet'),
    join(links, 'to-ssh'), join(links, 'to-ssh', 'not-yet'), join(links, 'to-keys'), join(links, 'to-home', '.ssh'),
    join(home, '.SSH'), join(home, '.Ssh', 'keys'),
    join(home, '.claude'), join(home, '.claude', 'projects'), join(home, '.battuta'),
  ];
  return { ...t, base, home, work, links, forbidden, refused };
}

const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-c', 'user.email=a@b.c', '-c', 'user.name=t', ...args], { cwd, stdio: 'pipe' }).toString();
/** A repository inside a forbidden place (a versioned ~/.claude), with a worktree outside of it. */
async function forbiddenRepo(p: Awaited<ReturnType<typeof place>>) {
  const repo = join(p.home, '.claude', 'repo');
  await mkdir(repo, { recursive: true });
  git(repo, 'init', '-q', '-b', 'main');
  git(repo, 'commit', '-q', '--allow-empty', '-m', 'init');
  const wt = join(p.base, 'wt-outside');
  git(repo, 'worktree', 'add', '-q', '-b', 'side', wt);
  return { repo, wt };
}
const worktreesOf = (repo: string) => git(repo, 'worktree', 'list', '--porcelain').split('\n').filter((l) => l.startsWith('worktree ')).length;

test('forbiddenPlace: macOS firmlink /System/Volumes/Data, also by identity alone, and in the Files panel', { skip: process.platform !== 'darwin' }, async () => {
  const p = await place();
  try {
    const data = (x: string) => `/System/Volumes/Data${x}`;
    // The firmlink is there and realpath keeps it: a way around the check.
    assert.equal((await lstat(data(join(p.home, '.ssh')))).isDirectory(), true);
    assert.equal(await realpath(data(join(p.home, '.ssh'))), data(join(p.home, '.ssh')));
    for (const path of [data(join(p.home, '.ssh')), data(join(p.home, '.ssh', 'keys')), data(join(p.home, '.ssh', 'not-yet')), data(join(p.links, 'to-ssh')), data(join(p.home, '.claude'))]) {
      assert.equal(await forbiddenPlace(path, p.forbidden), true, path);
      // Without the spelt firmlink forms (a platform that has none): the identity of the folder or a parent still tells.
      if (!path.endsWith('not-yet')) assert.equal(await forbiddenPlace(path, await forbiddenRoots(p.forbidden, 'linux')), true, `by identity: ${path}`);
    }
    assert.equal(await forbiddenPlace(data(p.home), p.forbidden), false, 'the home folder through the firmlink is still allowed');
    assert.equal(await forbiddenPlace(data(p.work), p.forbidden), false);
    // Projects refuses it; Ficheros on the home folder reached that way never shows nor opens ~/.ssh.
    const projects = new Projects({ reader: localConversationReader(join(p.base, 'claude')), home: join(p.base, 'data'), forbidden: p.forbidden });
    await assert.rejects(projects.add(data(join(p.home, '.ssh'))), /^Error: forbidden$/);
    await writeFile(join(p.home, '.ssh', 'keys', 'id'), 'secret');
    const files = new Files(data(p.home), join(p.base, 'trash'), p.forbidden);
    const names = (await files.list('', true)).map((e) => e.name);
    assert.ok(names.includes('work') && !names.includes('.ssh') && !names.includes('.claude'), names.join(','));
    await assert.rejects(files.read('.ssh/keys/id'), /forbidden/);
  } finally { await p.cleanup(); }
});

test('forbiddenPlace: a name in decomposed form (NFD) is the same place', async () => {
  const t = await tempDir('battuta-forbidden-nfd-');
  try {
    const home = join(await realpath(t.dir), 'Jos\u00e9');
    await mkdir(join(home, '.ssh'), { recursive: true });
    const forbidden = forbiddenPaths({ home, claudeHome: join(home, '.claude'), battutaHome: join(home, '.battuta') });
    const nfd = join(home.normalize('NFD'), '.ssh', 'keys');
    assert.notEqual(nfd, join(home, '.ssh', 'keys'));
    assert.equal(await forbiddenPlace(nfd, forbidden), true);
    assert.equal(await forbiddenPlace(join(home.normalize('NFD'), 'work'), forbidden), false);
  } finally { await t.cleanup(); }
});

test('clone sources of this computer are named as folders; the rest are not', () => {
  assert.equal(localSource('/w/repo'), '/w/repo');
  assert.equal(localSource('C:\\w\\repo'), 'C:\\w\\repo');
  if (process.platform !== 'win32') assert.equal(localSource('file:///w/repo'), '/w/repo');
  for (const remote of ['https://example.com/a/b.git', 'git@example.com:a/b.git', 'ssh://example.com/a/b.git']) assert.equal(localSource(remote), null, remote);
});

test('the project list leaves out forbidden places on its own: from the transcripts, a worktree of a forbidden repository, an older projects.json', async () => {
  const p = await place();
  try {
    const { wt } = await forbiddenRepo(p);
    const claude = join(p.base, 'claude');
    const data = join(p.base, 'data');
    await mkdir(data);
    const transcript = async (slug: string, cwd: string) => {
      await mkdir(join(claude, 'projects', slug), { recursive: true });
      await writeFile(join(claude, 'projects', slug, `${slug.slice(1)}.jsonl`), L({ type: 'user', cwd, uuid: 'u' }) + '\n');
    };
    await transcript('-shop', p.work);
    await transcript('-ssh', join(p.home, '.ssh'));
    await transcript('-wt', wt);
    await transcript('-upper', join(p.home, '.CLAUDE', 'repo'));
    await writeFile(join(data, 'projects.json'), L({ version: 1, projects: [{ path: join(p.home, '.aws'), added: true }, { path: join(p.links, 'to-keys'), added: true }] }));
    const projects = new Projects({ reader: localConversationReader(claude), home: data, forbidden: p.forbidden });
    await projects.load();
    const list = await projects.scan();
    assert.deepEqual(list.map((x) => x.path), [p.work]);
    assert.deepEqual(list.flatMap((x) => x.worktrees), [], 'the worktree of the forbidden repository joins nothing');
  } finally { await p.cleanup(); }
});

test('the projects left out for a forbidden place are told apart: how many and which, the outermost of nested ones, named without reading inside', async () => {
  const p = await place();
  try {
    const { repo, wt } = await forbiddenRepo(p);
    // A manifest inside a forbidden place is never read for its name.
    await writeFile(join(p.home, '.ssh', 'package.json'), L({ name: 'never-read' }));
    const claude = join(p.base, 'claude');
    const data = join(p.base, 'data');
    await mkdir(data);
    const transcript = async (slug: string, cwd: string) => {
      await mkdir(join(claude, 'projects', slug), { recursive: true });
      await writeFile(join(claude, 'projects', slug, `${slug.slice(1)}.jsonl`), L({ type: 'user', cwd, uuid: 'u' }) + '\n');
    };
    await transcript('-shop', p.work);
    await transcript('-ssh', join(p.home, '.ssh'));
    await transcript('-keys', join(p.home, '.ssh', 'keys'));
    await transcript('-wt', wt);
    await transcript('-upper', join(p.home, '.CLAUDE', 'repo'));
    await writeFile(join(data, 'projects.json'), L({ version: 1, projects: [{ path: join(p.home, '.aws'), added: true, name: 'Cuenta' }, { path: join(p.links, 'to-keys'), added: true }] }));
    const projects = new Projects({ reader: localConversationReader(claude), home: data, forbidden: p.forbidden });
    await projects.load();
    const off = await projects.forbiddenOnes();
    assert.equal(off.count, off.projects.length);
    // ~/.ssh/keys goes with ~/.ssh; ~/.CLAUDE/repo and the worktree's repository are one folder, in lower case.
    assert.deepEqual(off.projects.map((x) => x.path).sort(), [join(p.home, '.ssh'), repo, join(p.home, '.aws'), join(p.links, 'to-keys')].sort());
    assert.deepEqual(off.projects.map((x) => x.name).sort(), ['.ssh', 'Cuenta', 'repo', 'to-keys'].sort());
    // Never in the list itself, so nothing opens them.
    assert.deepEqual((await projects.scan()).map((x) => x.path), [p.work]);

    // Nothing forbidden: nothing to tell.
    const none = new Projects({ reader: localConversationReader(join(p.base, 'no-claude')), home: join(p.base, 'no-data'), forbidden: p.forbidden });
    await none.load();
    assert.deepEqual(await none.forbiddenOnes(), { count: 0, projects: [] });
  } finally { await p.cleanup(); }
});

test('forbiddenPlace: in or under a forbidden place, as given, through its links and in any case; the home folder is not', async () => {
  const p = await place();
  try {
    for (const path of p.refused) assert.equal(await forbiddenPlace(path, p.forbidden), true, path);
    for (const path of [p.home, p.work, join(p.links, 'to-home'), join(p.home, 'work', 'new'), join(p.home, '.sshx'), join(p.home, '.config')]) {
      assert.equal(await forbiddenPlace(path, p.forbidden), false, path);
    }
  } finally { await p.cleanup(); }
});

test('Projects: add refuses a forbidden place, the transcripts and projects.json never list one, «Nuevo» never makes one there', async () => {
  const p = await place();
  try {
    const claude = join(p.base, 'claude');
    const data = join(p.base, 'data');
    await mkdir(data);
    const transcript = async (slug: string, cwd: string) => {
      await mkdir(join(claude, 'projects', slug), { recursive: true });
      await writeFile(join(claude, 'projects', slug, `${slug.slice(1)}.jsonl`), L({ type: 'user', cwd, uuid: 'u' }) + '\n');
    };
    await transcript('-shop', p.work);
    await transcript('-ssh', join(p.home, '.ssh'));
    await transcript('-link', join(p.links, 'to-keys'));
    await transcript('-case', join(p.home, '.SSH', 'keys'));
    await transcript('-claude', join(p.home, '.claude', 'projects'));
    // Added by hand before forbidden places were checked.
    await writeFile(join(data, 'projects.json'), L({ version: 1, projects: [{ path: join(p.home, '.aws'), added: true }, { path: join(p.links, 'to-ssh'), added: true }] }));
    let dir = join(p.home, 'Projects');
    const projects = new Projects({ reader: localConversationReader(claude), home: data, place: { dir: () => dir, forbidden: p.forbidden }, forbidden: p.forbidden });
    await projects.load();
    assert.deepEqual((await projects.scan()).map((x) => x.path), [p.work]);

    for (const path of p.refused) await assert.rejects(projects.add(path), /^Error: forbidden$/, path);
    await assert.rejects(projects.add('relative/path'), /bad-folder/);
    await assert.rejects(projects.add(join(p.home, 'missing')), /bad-folder/);
    assert.deepEqual((await projects.scan()).map((x) => x.path), [p.work]);
    // A normal folder, and the home folder itself (it holds forbidden ones, but is not one).
    assert.equal((await projects.add(join(p.home, 'work'))).path, join(p.home, 'work'));
    assert.equal((await projects.add(p.home)).path, p.home);

    // «Nuevo» with a projects folder in a forbidden place, in any of its forms: nothing is made.
    for (const d of [join(p.home, '.ssh'), join(p.links, 'to-ssh'), join(p.links, 'to-keys'), join(p.home, '.SSH'), join(p.home, '.claude'), join(p.home, '.battuta')]) {
      dir = d;
      await assert.rejects(projects.create('Algo'), (e: unknown) => e instanceof NewFolderError && e.code === 'forbidden', d);
    }
    await assert.rejects(lstat(join(p.home, '.ssh', 'algo')));
    dir = join(p.home, 'Projects');
    assert.equal((await projects.create('Algo')).project.path, join(p.home, 'Projects', 'algo'));
  } finally { await p.cleanup(); }
});

test('the API refuses a forbidden place with 400 forbidden: add, Ajustes › cloneDir, Clonar, a new session; an outside session there stays listed but is never taken up', async () => {
  const p = await place();
  const { repo, wt } = await forbiddenRepo(p);
  const claude = join(p.base, 'claude');
  // An outside session from a terminal opened in ~/.ssh, one through a link, one in another case, one
  // in a worktree of a forbidden repository, and a normal one.
  const outside = { ssh: '9a9a9a9a-0000-4000-8000-000000000001', link: '9a9a9a9a-0000-4000-8000-000000000002', upper: '9a9a9a9a-0000-4000-8000-000000000003', shop: '9a9a9a9a-0000-4000-8000-000000000004', wt: '9a9a9a9a-0000-4000-8000-000000000005' };
  const cwds: Record<keyof typeof outside, string> = { ssh: join(p.home, '.ssh'), link: join(p.links, 'to-keys'), upper: join(p.home, '.SSH'), shop: p.work, wt };
  const old = new Date(Date.now() - 60_000);
  for (const [k, sid] of Object.entries(outside) as [keyof typeof outside, string][]) {
    const folder = join(claude, 'projects', `-${k}`);
    await mkdir(folder, { recursive: true });
    const file = join(folder, `${sid}.jsonl`);
    await writeFile(file, [L({ type: 'user', uuid: 'u', parentUuid: null, cwd: cwds[k], entrypoint: 'cli', message: { role: 'user', content: `Hola ${k}` } }), L({ type: 'assistant', uuid: 'a', parentUuid: 'u', cwd: cwds[k], message: { id: 'm', role: 'assistant', content: [{ type: 'text', text: 'Hecho' }] } })].join('\n') + '\n');
    await utimes(file, old, old);
  }
  const app = await createApp({ env: { HOME: p.home, BATTUTA_HOME: join(p.base, 'data'), CLAUDE_CONFIG_DIR: claude, BATTUTA_CLONE_DIR: join(p.home, 'Projects'), PATH: process.env.PATH }, port: 0, webRoot: p.base, engine: new FakeEngine() });
  const url = `http://127.0.0.1:${app.port}`;
  try {
    const { code } = (await (await fetch(`${url}/api/open-code`, { method: 'POST', headers: { 'x-battuta-token': app.token, 'content-type': 'application/json' }, body: '{}' })).json()) as { code: string };
    const { session } = (await (await fetch(`${url}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code }) })).json()) as { session: string };
    const h = { 'x-battuta-session': session, 'content-type': 'application/json' };
    const post = async (path: string, body: unknown = {}) => { const r = await fetch(`${url}${path}`, { method: 'POST', headers: h, body: JSON.stringify(body) }); return { status: r.status, error: r.status === 204 ? null : ((await r.json()) as { error?: string }).error ?? null }; };
    const get = async <T>(path: string) => (await (await fetch(`${url}${path}`, { headers: h })).json()) as T;
    const forbidden = { status: 400, error: 'forbidden' };

    // «Carpeta de este equipo» and «Abrir la que hay».
    for (const path of p.refused) assert.deepEqual(await post('/api/projects', { path }), forbidden, path);
    assert.equal((await post('/api/projects', { path: p.work })).status, 201);
    assert.equal((await post('/api/projects', { path: p.home })).status, 201, 'the home folder is still allowed');
    const listed = (await get<{ path: string }[]>('/api/projects')).map((x) => x.path);
    assert.ok(listed.includes(p.work) && listed.includes(p.home));
    assert.equal(listed.some((x) => p.refused.includes(x) || [cwds.ssh, cwds.link, cwds.upper, repo, wt].includes(x)), false, 'no forbidden project, added or from the outside sessions');
    // They are told apart instead: how many and which, none of them in the list.
    const off = await get<{ count: number; projects: { name: string; path: string }[] }>('/api/projects/forbidden');
    assert.equal(off.count, off.projects.length);
    assert.deepEqual(off.projects.map((x) => x.path).sort(), [cwds.ssh, cwds.link, repo].sort(), '~/.SSH is ~/.ssh; the worktree counts as its repository');
    assert.equal(off.projects.some((x) => listed.includes(x.path)), false);

    // Ajustes › the projects folder: refused when saved, and left as it was.
    const before = (await get<{ cloneDir: string }>('/api/settings/general')).cloneDir;
    for (const cloneDir of p.refused) assert.deepEqual(await post('/api/settings/general', { cloneDir }), forbidden, cloneDir);
    assert.equal((await get<{ cloneDir: string }>('/api/settings/general')).cloneDir, before);
    assert.deepEqual(await post('/api/settings/general', { cloneDir: 'relative' }), { status: 400, error: 'bad-folder' });
    assert.equal((await post('/api/settings/general', { cloneDir: p.home })).status, 204, 'the home folder may be the projects folder');
    assert.equal((await get<{ cloneDir: string }>('/api/settings/general')).cloneDir, p.home);
    assert.equal((await post('/api/settings/general', { cloneDir: join(p.home, 'Projects') })).status, 204);

    // Clonar: a destination in a forbidden place (the folder it lives in is one), nothing is made.
    for (const dest of [join(p.home, '.ssh', 'repo'), join(p.links, 'to-ssh', 'repo'), join(p.links, 'to-keys', 'repo'), join(p.home, '.SSH', 'repo'), join(p.home, '.claude', 'repo'), join(p.home, '.battuta', 'repo')]) {
      assert.deepEqual(await post('/api/clone', { url: join(p.base, 'no-such-repo'), dest }), forbidden, dest);
    }
    await assert.rejects(lstat(join(p.home, '.ssh', 'repo')));
    // Nor a source of this computer in one: ~/.claude would be copied out.
    for (const src of [repo, join(p.links, 'to-ssh'), join(p.home, '.CLAUDE', 'repo'), pathToFileURL(repo).href]) {
      assert.deepEqual(await post('/api/clone', { url: src, dest: join(p.home, 'Projects', 'copy') }), forbidden, src);
    }
    await assert.rejects(lstat(join(p.home, 'Projects', 'copy')), 'nothing made');
    // A normal destination goes on to git (which fails here: there is no repository to clone).
    const normal = await post('/api/clone', { url: join(p.base, 'no-such-repo'), dest: join(p.home, 'Projects', 'repo') });
    assert.notEqual(normal.error, 'forbidden');

    // A new session (and everything that opens one: routines, proposals…) never in a forbidden place.
    for (const cwd of p.refused) {
      assert.deepEqual(await post('/api/sessions', { cwd, text: 'hola', permissionMode: 'default' }), forbidden, cwd);
    }
    // A worktree outside of a repository that lives in a forbidden place: its main folder counts.
    assert.deepEqual(await post('/api/sessions', { cwd: wt, text: 'hola', permissionMode: 'default' }), forbidden, 'worktree of a forbidden repository');
    assert.equal((await post('/api/sessions', { cwd: p.work, text: 'hola', permissionMode: 'default' })).status, 201);

    // Outside sessions there: still listed and readable, never a project, nothing runs in their folder.
    const ext = await get<{ id: string; projectPath: string; forbidden?: boolean }[]>('/api/external');
    for (const k of ['ssh', 'link', 'upper', 'wt'] as const) {
      const v = ext.find((x) => x.id === outside[k]);
      assert.ok(v, k);
      assert.equal(v.forbidden, true, k);
      if (k !== 'wt') assert.equal(v.projectPath, cwds[k], `${k}: never joined to a project nor asked to git`);
      assert.equal((await get<{ items: unknown[] }>(`/api/external/${outside[k]}`)).items.length > 0, true, `${k}: its chat is read`);
      assert.deepEqual(await post(`/api/external/${outside[k]}/adopt`), forbidden, `${k}: «Seguir en Battuta»`);
      assert.deepEqual(await post(`/api/external/${outside[k]}/stop-and-adopt`), forbidden, `${k}: «Pararla desde aquí»`);
      assert.equal((await fetch(`${url}/api/panel/outside/${outside[k]}/fs/list`, { headers: h })).status, 404, `${k}: no panel opens its folder`);
    }
    const shop = ext.find((x) => x.id === outside.shop);
    assert.equal(shop?.forbidden, undefined);
    assert.equal((await fetch(`${url}/api/panel/outside/${outside.shop}/fs/list`, { headers: h })).status, 200);
    assert.equal((await post(`/api/external/${outside.shop}/adopt`)).status, 200, 'a normal one is still taken up');
    assert.equal((await get<{ path: string }[]>('/api/projects')).some((x) => x.path === join(p.home, '.ssh')), false);

    // Nothing of the refused requests reached projects.json.
    await app.close();
    const saved = JSON.parse(await readFile(join(p.base, 'data', 'projects.json'), 'utf8')) as { projects: { path: string }[] };
    assert.deepEqual(saved.projects.map((x) => x.path).sort(), [p.home, p.work].sort());
  } finally {
    await app.close().catch(() => {});
    await p.cleanup();
  }
});

test('a session whose folder became a link into a forbidden place never starts there again; a routine in a forbidden repository makes no worktree and runs no script', async () => {
  const p = await place();
  const { repo, wt } = await forbiddenRepo(p);
  const engine = new FakeEngine();
  // Routines saved before the check at save: they load, and their runs fail there.
  const marker = join(p.base, 'ran');
  const routine = (id: string, projectPath: string, x: Record<string, unknown>) => ({ id, name: id, projectPath, kind: 'script', schedule: '0 9 * * *', missed: 'skip', notify: 'problems', paused: false, createdAt: 1, lastCheck: Date.now(), ...x });
  await mkdir(join(p.base, 'data'), { recursive: true });
  await writeFile(join(p.base, 'data', 'routines.json'), JSON.stringify({ version: 1, routines: [
    routine('wt-repo', repo, { command: ['true'], where: 'worktree' }),
    routine('wt-outside', wt, { command: ['true'], where: 'worktree' }),
    routine('script', join(p.home, '.ssh'), { command: [process.execPath, '-e', `require('fs').writeFileSync(${JSON.stringify(marker)}, '1')`] }),
  ] }));
  const app = await createApp({ env: { HOME: p.home, BATTUTA_HOME: join(p.base, 'data'), CLAUDE_CONFIG_DIR: join(p.base, 'claude'), BATTUTA_CLONE_DIR: join(p.home, 'Projects'), PATH: process.env.PATH }, port: 0, webRoot: p.base, engine });
  const url = `http://127.0.0.1:${app.port}`;
  const until = async (ok: () => boolean) => { for (const end = Date.now() + UNTIL_MS; !ok() && Date.now() < end;) await new Promise((r) => setTimeout(r, 20)); assert.ok(ok()); };
  try {
    const { code } = (await (await fetch(`${url}/api/open-code`, { method: 'POST', headers: { 'x-battuta-token': app.token, 'content-type': 'application/json' }, body: '{}' })).json()) as { code: string };
    const { session } = (await (await fetch(`${url}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code }) })).json()) as { session: string };
    const h = { 'x-battuta-session': session, 'content-type': 'application/json' };
    const post = (path: string, body: unknown = {}) => fetch(`${url}${path}`, { method: 'POST', headers: h, body: JSON.stringify(body) });

    // A session in a normal folder, closed; then its folder is swapped for a link to ~/.ssh.
    const folder = join(p.home, 'work', 'notes');
    await mkdir(folder);
    const { id } = (await (await post('/api/sessions', { cwd: folder, text: 'hola', permissionMode: 'default' })).json()) as { id: string };
    await until(() => engine.sessions.length === 1);
    assert.equal((await post(`/api/sessions/${id}/close`)).status, 204);
    await rm(folder, { recursive: true });
    await symlink(join(p.home, '.ssh', 'keys'), folder);
    const launches = engine.sessions.length;
    // Writing to it would resume it there: it closes instead, and its chat says why.
    await post(`/api/sessions/${id}/messages`, { text: 'sigue', mode: 'now' });
    await until(() => app.sessions.view(id)?.summary.status === 'closed' && app.sessions.view(id)!.items.some((i) => i.kind === 'notice' && i.notice === 'error'));
    assert.equal(engine.sessions.length, launches, 'no process started in the forbidden place');
    const said = app.sessions.view(id)!.items.flatMap((i) => (i.kind === 'notice' && i.notice === 'error' ? [i.text ?? ''] : []));
    assert.ok(said.some((m) => m.includes('no toca') || m.includes('never touches')), said.join(' | '));
    // Retomar the same: never there.
    await post(`/api/sessions/${id}/messages`, { text: 'otra vez', mode: 'now' });
    await new Promise((r) => setTimeout(r, 100));
    assert.equal(engine.sessions.length, launches);

    // A routine with a new worktree per run, in a forbidden repository or a worktree of one: no worktree is made.
    const before = worktreesOf(repo);
    for (const id of ['wt-repo', 'wt-outside']) {
      const run = await app.routines.runNow(id);
      assert.equal(run.status, 'failed', id);
      assert.equal(run.error, 'forbidden', id);
    }
    assert.equal(worktreesOf(repo), before, 'no worktree added');
    // A script routine in the main folder of a forbidden place: the command never runs.
    const s = { id: 'script' };
    await app.routines.runNow(s.id);
    await until(() => app.routines.view().routines.find((x) => x.id === s.id)!.runs.some((x) => x.status === 'failed'));
    assert.equal(app.routines.view().routines.find((x) => x.id === s.id)!.runs[0]!.error, 'forbidden');
    await assert.rejects(lstat(marker), 'the script never ran');
  } finally {
    await app.close().catch(() => {});
    await p.cleanup();
  }
});

test('«Nuevo» and «Iniciar git» look by identity too: a link into a forbidden place, and a stand-in for a bind mount of one', async () => {
  const p = await place();
  try {
    // A bind mount cannot be made here: a plain folder stands in for one, given the identity of a
    // forbidden place (as `mount --bind ~/.ssh` would). By spelling it is nowhere near one.
    const mounted = join(p.base, 'mnt', 'mirror');
    await mkdir(mounted, { recursive: true });
    const id = await stat(mounted, { bigint: true }).then((s) => `${s.dev}:${s.ino}`);
    const asMount = async (): Promise<ForbiddenRoots> => {
      const f = await forbiddenRoots(p.forbidden);
      return { ...f, ids: async () => new Set([...(await f.ids!()), id]) };
    };
    const init = { home: p.home };

    // Only the spelling: not forbidden, so what refuses it below is its identity.
    assert.equal((await projectsFolderState(mounted, { forbidden: p.forbidden })).refused, null);
    assert.notEqual((await planInit(mounted, { ...init, forbidden: p.forbidden })).refused, 'forbidden');

    // «Nuevo»: the projects folder there or under it, a new folder in it; nothing is made.
    for (const dir of [mounted, join(mounted, 'projects')]) {
      assert.equal((await projectsFolderState(dir, { forbidden: await asMount() })).refused, 'forbidden', dir);
      await assert.rejects(ensureProjectsFolder(dir, { forbidden: await asMount() }), (e: unknown) => e instanceof NewFolderError && e.code === 'forbidden', dir);
    }
    await assert.rejects(makeProjectFolder(mounted, 'algo', { forbidden: await asMount() }), (e: unknown) => e instanceof NewFolderError && e.code === 'forbidden');
    await assert.rejects(lstat(join(mounted, 'projects')), 'no projects folder made');
    await assert.rejects(lstat(join(mounted, 'algo')), 'no project folder made');
    // «Iniciar git»: the folder itself and one inside it.
    await mkdir(join(mounted, 'inside'));
    for (const dir of [mounted, join(mounted, 'inside')]) assert.equal((await planInit(dir, { ...init, forbidden: await asMount() })).refused, 'forbidden', dir);

    // A link into a forbidden place, with the plain list.
    for (const dir of [join(p.links, 'to-ssh'), join(p.links, 'to-keys'), join(p.links, 'to-home', '.ssh')]) {
      await assert.rejects(makeProjectFolder(dir, 'algo', { forbidden: p.forbidden }), (e: unknown) => e instanceof NewFolderError && e.code === 'forbidden', dir);
      assert.equal((await planInit(dir, { ...init, forbidden: p.forbidden })).refused, 'forbidden', dir);
    }
    await assert.rejects(ensureProjectsFolder(join(p.links, 'to-keys', 'projects'), { forbidden: p.forbidden }), (e: unknown) => e instanceof NewFolderError && e.code === 'forbidden');
    await assert.rejects(lstat(join(p.home, '.ssh', 'algo')));
    await assert.rejects(lstat(join(p.home, '.ssh', 'keys', 'projects')));

    // A normal folder still works, with the identities too.
    const ok = join(p.home, 'work');
    assert.equal(await makeProjectFolder(ok, 'algo', { forbidden: await asMount() }), join(ok, 'algo'));
  } finally { await p.cleanup(); }
});

test('forbiddenRootsCache: roots kept while their identities hold, worked out again when one changes or they are old; the checked path is never kept', async () => {
  const p = await place();
  try {
    let t = 0;
    const cache = forbiddenRootsCache(p.forbidden, { now: () => t });
    const folder = join(p.home, 'work', 'notes');
    await mkdir(folder);
    assert.equal(await forbiddenPlace(folder, await cache()), false);
    const kept = (await cache()).roots;
    assert.equal((await cache()).roots, kept, 'nothing changed: the same spellings, not worked out again');
    // The checked path afresh every time: swapped for a link meanwhile, it is seen at once.
    await rm(folder, { recursive: true });
    await symlink(join(p.home, '.ssh', 'keys'), folder);
    assert.equal(await forbiddenPlace(folder, await cache()), true);
    // A root that was not there appears as a link to a folder elsewhere: worked out again, so a
    // path inside that folder is forbidden right away, not a minute later.
    const elsewhere = join(p.base, 'gpg-data');
    await mkdir(join(elsewhere, 'sub'), { recursive: true });
    assert.equal(await forbiddenPlace(join(elsewhere, 'sub'), await cache()), false);
    await symlink(elsewhere, join(p.home, '.gnupg'));
    assert.notEqual((await cache()).roots, kept);
    assert.equal(await forbiddenPlace(join(elsewhere, 'sub'), await cache()), true);
    // Old: worked out again even with nothing changed.
    const now = (await cache()).roots;
    t += 61_000;
    assert.notEqual((await cache()).roots, now);
  } finally { await p.cleanup(); }
});

test('the first launch looks at the folder again right before the spawn: one swapped for a link into ~/.ssh meanwhile never gets a process, and its first message goes back to the box', async () => {
  const p = await place();
  const engine = new FakeEngine();
  const data = join(p.base, 'data');
  await mkdir(data);
  const rules = new PermissionRules(data);
  await rules.load();
  const swap = new Set<string>();
  const started: string[] = [];
  const drafts: [string, string][] = [];
  let envAsked = 0;
  let keyMissing = false;
  let n = 0;
  const mgr = new SessionManager({
    engine, home: data, rules, notify: () => {}, env: {}, claudePath: undefined, appVersion: '0', publish: () => {},
    newId: () => `00000000-0000-4000-8000-00000000000${++n}`, t: makeT('es'), forbidden: p.forbidden,
    // Between create()'s check and the spawn: the folder becomes a link into a forbidden place.
    onStart: async (cwd) => { started.push(cwd); if (!swap.has(cwd)) return; await rm(cwd, { recursive: true }); await symlink(join(p.home, '.ssh', 'keys'), cwd); },
    onDraft: (id, text) => { drafts.push([id, text]); },
    providerEnv: async () => { envAsked++; if (keyMissing) throw Object.assign(new Error('no key'), { code: 'no-key' }); return { ANTHROPIC_BASE_URL: 'https://example.invalid' }; },
  });
  await mgr.load();
  const until = async (ok: () => boolean) => { for (const end = Date.now() + UNTIL_MS; !ok() && Date.now() < end;) await new Promise((r) => setTimeout(r, 10)); assert.ok(ok()); };
  const errors = (id: string) => mgr.view(id)!.items.flatMap((i) => (i.kind === 'notice' && i.notice === 'error' ? [i.text ?? ''] : []));
  try {
    const folder = join(p.home, 'work', 'swapped');
    await mkdir(folder);
    swap.add(folder);
    const id = await mgr.create({ cwd: folder, text: 'hola', permissionMode: 'default' });
    await until(() => mgr.view(id)?.summary.status === 'closed');
    assert.equal(engine.sessions.length, 0, 'no process started in the forbidden place');
    assert.ok(errors(id).some((m) => m.includes('no toca') && m.includes(folder)), errors(id).join(' | '));
    assert.deepEqual(drafts, [[id, 'hola']], 'the first message is back in its box');

    // A folder left as it was starts as always.
    const ok = await mgr.create({ cwd: p.work, text: 'hola', permissionMode: 'default' });
    await until(() => engine.sessions.length === 1);
    assert.equal(engine.sessions[0]!.opts.cwd, p.work);
    assert.equal(mgr.view(ok)!.summary.status, 'open');

    // Coming back to a folder that became a link into a forbidden place: stopped before anything
    // leaves a trace. onStart is not run, the provider's key is not read, and the chat says
    // «forbidden», not that the key is missing.
    const other = join(p.home, 'work', 'other');
    await mkdir(other);
    const b = await mgr.create({ cwd: other, text: 'hola', permissionMode: 'default', model: 'ollama-cloud/glm-5.3' });
    await until(() => engine.sessions.length === 2);
    await mgr.close(b);
    await rm(other, { recursive: true });
    await symlink(join(p.home, '.ssh', 'keys'), other);
    keyMissing = true;
    const [onStarts, envs, launches] = [started.length, envAsked, engine.sessions.length];
    await mgr.send(b, 'sigue', 'now').catch(() => {});
    await until(() => mgr.view(b)?.summary.status === 'closed' && errors(b).some((m) => m.includes('no toca')));
    // Once by the reopen that writing does (its worktree out of the trash: state only), never by the launch.
    assert.equal(started.length, onStarts + 1, 'onStart not run by the launch');
    assert.equal(envAsked, envs, 'the key not read');
    assert.equal(engine.sessions.length, launches);
    assert.equal(errors(b).some((m) => /clave|key/i.test(m)), false, errors(b).join(' | '));
  } finally {
    await mgr.flush();
    await rules.flush();
    await p.cleanup();
  }
});
