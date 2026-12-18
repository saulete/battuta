import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { mkdir, readFile, realpath, rm, stat, writeFile } from 'node:fs/promises';
import { createApp } from '../src/wiring.ts';
import { FakeEngine } from '../src/engine/fake.ts';
import { tempDir } from './helpers.ts';
import { until } from './until.ts';

/**
 * Battuta writes nothing with git in a repository its person does not trust (stage,
 * unstage, discard, commit, switch from the panel; a routine's worktree); the server refuses before
 * git runs. Trusted, everything as before. A changed fingerprint asks again. A repository Battuta made
 * or cloned is born trusted, and a folder trusted for its settings counts.
 */

const unix = process.platform !== 'win32';
let fakeHome = '';
before(async () => {
  const { dir } = await tempDir('battuta-repotrust-home-');
  fakeHome = await realpath(dir);
  await writeFile(join(fakeHome, '.gitconfig'), '[user]\n\tname = Ana\n\temail = ana@example.invalid\n[protocol "file"]\n\tallow = always\n');
  process.env.HOME = fakeHome;
  process.env.GIT_CONFIG_GLOBAL = join(fakeHome, '.gitconfig');
  process.env.GIT_CONFIG_NOSYSTEM = '1';
  for (const k of ['GIT_AUTHOR_NAME', 'GIT_AUTHOR_EMAIL', 'GIT_COMMITTER_NAME', 'GIT_COMMITTER_EMAIL', 'GIT_DIR', 'GIT_WORK_TREE']) delete process.env[k];
});

const exists = (p: string) => stat(p).then(() => true, () => false);
const run = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, stdio: 'pipe' }).toString();
const hook = (marker: string) => `#!/bin/sh\necho ran > "${marker}"\n`;

type Runners = { fingerprint: string; items: { kind: string; name: string }[]; trusted: boolean; unchecked?: true };

async function start(base0: string, home = 'home') {
  const app = await createApp({ env: { BATTUTA_HOME: join(base0, home), CLAUDE_CONFIG_DIR: join(base0, 'claude'), PATH: process.env.PATH }, port: 0, webRoot: base0, engine: new FakeEngine() });
  const base = `http://127.0.0.1:${app.port}`;
  const { code } = (await (await fetch(`${base}/api/open-code`, { method: 'POST', headers: { 'x-battuta-token': app.token, 'content-type': 'application/json' }, body: '{}' })).json()) as { code: string };
  const { session } = (await (await fetch(`${base}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code }) })).json()) as { session: string };
  const h = { 'x-battuta-session': session, 'content-type': 'application/json' };
  const post = (path: string, body: unknown) => fetch(`${base}${path}`, { method: 'POST', headers: h, body: JSON.stringify(body) });
  const get = async <T>(path: string) => (await (await fetch(`${base}${path}`, { headers: h })).json()) as T;
  const project = async (path: string) => `/api/panel/project/${((await (await post('/api/projects', { path })).json()) as { id: string }).id}`;
  const runners = async (panel: string) => (await get<{ runners?: Runners }>(`${panel}/git/status`)).runners!;
  const trust = async (panel: string) => post(`${panel}/git/trust`, { fingerprint: (await runners(panel)).fingerprint, trust: true });
  return { app, post, get, project, runners, trust };
}

async function repoIn(base0: string, name = 'repo'): Promise<string> {
  const repo = join(base0, name);
  await mkdir(repo);
  run(repo, 'init', '-q', '-b', 'main');
  await writeFile(join(repo, 'a.txt'), 'a\n');
  run(repo, 'add', '.');
  run(repo, '-c', 'core.hooksPath=/dev/null', 'commit', '-qm', 'uno');
  return repo;
}

test('untrusted: every write of the panel is refused before git runs; nothing changes and no hook runs', { skip: !unix && 'hooks are sh scripts' }, async () => {
  const t = await tempDir();
  try {
    const base0 = await realpath(t.dir);
    const repo = await repoIn(base0);
    const marker = join(base0, 'hook-ran');
    for (const h of ['pre-commit', 'post-checkout']) await writeFile(join(repo, '.git', 'hooks', h), hook(marker), { mode: 0o755 });
    run(repo, 'branch', 'otra');
    await writeFile(join(repo, 'a.txt'), 'cambiado\n');
    await writeFile(join(repo, 'b.txt'), 'nuevo\n');
    run(repo, 'add', 'b.txt');
    const c = await start(base0);
    try {
      const panel = await c.project(repo);
      const r = await c.runners(panel);
      assert.equal(r.trusted, false);
      assert.deepEqual(r.items.map((i) => i.name).sort(), ['post-checkout', 'pre-commit']);
      const before = { head: run(repo, 'rev-parse', 'HEAD'), status: run(repo, 'status', '--porcelain'), branch: run(repo, 'branch', '--show-current') };
      for (const [op, body] of [['stage', { paths: ['a.txt'] }], ['unstage', { paths: ['b.txt'] }], ['discard', { paths: ['a.txt'] }], ['commit', { message: 'no' }], ['switch', { name: 'otra', create: false }], ['delete-branch', { name: 'otra' }]] as const) {
        const res = await c.post(`${panel}/git/${op}`, body);
        assert.equal(res.status, 409, op);
        const answer = (await res.json()) as { error: string; runners?: Runners };
        assert.equal(answer.error, 'repo-untrusted', op);
        assert.equal(answer.runners?.trusted, false, `${op}: says what it brings`);
      }
      assert.deepEqual({ head: run(repo, 'rev-parse', 'HEAD'), status: run(repo, 'status', '--porcelain'), branch: run(repo, 'branch', '--show-current') }, before, 'nothing changed');
      assert.equal(await exists(marker), false, 'no hook ran');
    } finally { await c.app.close(); }
  } finally { await t.cleanup(); }
});

test('trusted: the writes run as before, hooks included; a changed hook makes it untrusted again until a new yes', { skip: !unix && 'hooks are sh scripts' }, async () => {
  const t = await tempDir();
  try {
    const base0 = await realpath(t.dir);
    const repo = await repoIn(base0);
    const marker = join(base0, 'hook-ran');
    await writeFile(join(repo, '.git', 'hooks', 'pre-commit'), hook(marker), { mode: 0o755 });
    const c = await start(base0);
    try {
      const panel = await c.project(repo);
      assert.equal((await c.post(`${panel}/git/trust`, { fingerprint: '0'.repeat(64), trust: true })).status, 409, 'not what is there now');
      assert.equal((await c.trust(panel)).status, 204);
      assert.equal((await c.runners(panel)).trusted, true);
      await writeFile(join(repo, 'b.txt'), 'b\n');
      assert.equal((await c.post(`${panel}/git/stage`, { paths: ['b.txt'] })).status, 200);
      assert.equal((await c.post(`${panel}/git/commit`, { message: 'dos' })).status, 200);
      assert.equal(await exists(marker), true, 'its hook ran, as before');
      await writeFile(join(repo, '.git', 'hooks', 'pre-commit'), `${hook(marker)}# otro\n`, { mode: 0o755 });
      assert.equal((await c.runners(panel)).trusted, false, 'asks again');
      await writeFile(join(repo, 'c.txt'), 'c\n');
      assert.equal(((await (await c.post(`${panel}/git/stage`, { paths: ['c.txt'] })).json()) as { error: string }).error, 'repo-untrusted');
    } finally { await c.app.close(); }
  } finally { await t.cleanup(); }
});

test('a repository that brings nothing still needs a yes once; what cannot be checked is said and never written', { skip: !unix && 'Unix paths' }, async () => {
  const t = await tempDir();
  try {
    const base0 = await realpath(t.dir);
    const plain = await repoIn(base0, 'plain');
    const odd = await repoIn(base0, 'odd');
    run(odd, 'config', 'core.hooksPath', '~root/hooks');
    const c = await start(base0);
    try {
      const panel = await c.project(plain);
      const r = await c.runners(panel);
      assert.deepEqual([r.trusted, r.items.length], [false, 0]);
      await writeFile(join(plain, 'b.txt'), 'b\n');
      assert.equal((await c.post(`${panel}/git/stage`, { paths: ['b.txt'] })).status, 409);
      assert.equal((await c.trust(panel)).status, 204);
      assert.equal((await c.post(`${panel}/git/stage`, { paths: ['b.txt'] })).status, 200);
      const oddPanel = await c.project(odd);
      assert.equal((await c.runners(oddPanel)).unchecked, true);
      assert.equal((await c.post(`${oddPanel}/git/commit`, { message: 'x' })).status, 409);
    } finally { await c.app.close(); }
  } finally { await t.cleanup(); }
});

test('a repository Battuta made («Iniciar git») or cloned is born trusted; a folder trusted for its settings counts', { skip: !unix && 'Unix paths' }, async () => {
  const t = await tempDir();
  try {
    const base0 = await realpath(t.dir);
    const fresh = join(base0, 'notas');
    await mkdir(fresh);
    await writeFile(join(fresh, 'a.md'), '# a\n');
    const origin = await repoIn(base0, 'origin');
    const settled = await repoIn(base0, 'settled');
    const outer = await repoIn(base0, 'outer');
    // Settings that run something: a folder of their own and a subfolder of a larger repository.
    const settings = (n: string) => JSON.stringify({ hooks: { SessionStart: [{ hooks: [{ type: 'command', command: `echo ${n}` }] }] } });
    await mkdir(join(settled, '.claude'), { recursive: true });
    await writeFile(join(settled, '.claude', 'settings.json'), settings('uno'));
    const sub = join(outer, 'sub');
    await mkdir(join(sub, '.claude'), { recursive: true });
    await writeFile(join(sub, '.claude', 'settings.json'), settings('dos'));
    const c = await start(base0);
    try {
      // The person trusts their settings with «Sí, confiar», as the page does.
      for (const folder of [settled, sub]) {
        const view = await c.get<{ files: { hash: string }[] }>(`/api/folder-trust?cwd=${encodeURIComponent(folder)}`);
        assert.equal((await c.post('/api/folder-trust', { cwd: folder, trust: true, hashes: view.files.map((f) => f.hash) })).status, 200, folder);
      }
      const freshPanel = await c.project(fresh);
      assert.equal((await c.post(`${freshPanel}/git/init`, { identity: { name: 'Ana', email: 'ana@example.invalid' } })).status, 200);
      assert.equal((await c.runners(freshPanel)).trusted, true, 'made by Battuta');
      const dest = join(base0, 'clonado');
      assert.equal((await c.post('/api/clone', { url: origin, dest })).status, 200);
      assert.equal((await c.runners(await c.project(dest))).trusted, true, 'cloned by Battuta');
      const settledPanel = await c.project(settled);
      assert.equal((await c.runners(settledPanel)).trusted, true, 'its folder is trusted');
      assert.equal((await c.runners(await c.project(origin))).trusted, false, 'any other repository is asked');
      // A subfolder trusted for its settings inside a larger repository: the hooks would be the larger
      // one's, so it does not count.
      assert.equal((await c.runners(await c.project(sub))).trusted, false, 'a subfolder\'s trust is not the repository\'s');
      // The folder's yes was recorded for what the repository brought then: its own trust from now on.
      // Claude Code's settings changing is the folder trust's business, not git's…
      await writeFile(join(settled, '.claude', 'settings.json'), settings('tres'));
      assert.equal((await c.runners(settledPanel)).trusted, true, 'git brings the same: still trusted');
      // …and a hook that appears later asks again, as with its own yes.
      await writeFile(join(settled, '.git', 'hooks', 'pre-commit'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
      assert.equal((await c.runners(settledPanel)).trusted, false, 'a new hook after the folder\'s yes asks again');
      // Asking again for the folder never takes the repository's own answer with it.
      await rm(join(settled, '.git', 'hooks', 'pre-commit'));
      assert.equal((await c.runners(settledPanel)).trusted, true, 'back to what was trusted');
      assert.equal((await c.post('/api/folder-trust/remove', { folder: settled })).status, 204);
      assert.equal((await c.runners(settledPanel)).trusted, true, 'the repository keeps its own answer');
    } finally { await c.app.close(); }
  } finally { await t.cleanup(); }
});

test('Ajustes lists the repositories with their answer, and «Volver a preguntar» takes only that one away', { skip: !unix && 'Unix paths' }, async () => {
  const t = await tempDir();
  try {
    const base0 = await realpath(t.dir);
    const repo = await repoIn(base0);
    const c = await start(base0);
    try {
      const panel = await c.project(repo);
      assert.equal((await c.trust(panel)).status, 204);
      type List = { folders: unknown[]; repos: { repo: string; folder: string; trusted: boolean; at: number }[] };
      const list = await c.get<List>('/api/folder-trust/list');
      assert.equal(list.repos.length, 1);
      assert.deepEqual([list.repos[0]!.folder, list.repos[0]!.trusted], [repo, true]);
      assert.equal(list.folders.length, 0, 'the folders keep their own list');
      assert.equal((await c.post('/api/folder-trust/remove-repo', { repo: list.repos[0]!.repo })).status, 204);
      assert.equal((await c.runners(panel)).trusted, false, 'asked again');
      assert.deepEqual((await c.get<List>('/api/folder-trust/list')).repos, []);
    } finally { await c.app.close(); }
  } finally { await t.cleanup(); }
});

test('on the update: a folder already trusted for its settings, at the top of its repository, keeps the repository trusted', { skip: !unix && 'Unix paths' }, async () => {
  const t = await tempDir();
  try {
    const base0 = await realpath(t.dir);
    const repo = await repoIn(base0);
    await mkdir(join(repo, '.claude'));
    await writeFile(join(repo, '.claude', 'settings.json'), JSON.stringify({ hooks: { SessionStart: [{ hooks: [{ type: 'command', command: 'echo x' }] }] } }));
    // A folder trust as an older version left it: the folder's file trusted, nothing about the repository.
    const first = await start(base0);
    let hash = '';
    try { hash = (await first.get<{ files: { hash: string }[] }>(`/api/folder-trust?cwd=${encodeURIComponent(repo)}`)).files[0]!.hash; } finally { await first.app.close(); }
    const file = join(repo, '.claude', 'settings.json');
    // And a subfolder of a larger repository trusted for its settings: never the larger one's trust.
    const outer = await repoIn(base0, 'outer');
    const sub = join(outer, 'sub');
    await mkdir(join(sub, '.claude'), { recursive: true });
    await writeFile(join(sub, '.claude', 'settings.json'), JSON.stringify({ hooks: { SessionStart: [{ hooks: [{ type: 'command', command: 'echo y' }] }] } }));
    const second = await start(base0);
    let subHash = '';
    try { subHash = (await second.get<{ files: { hash: string }[] }>(`/api/folder-trust?cwd=${encodeURIComponent(sub)}`)).files[0]!.hash; } finally { await second.app.close(); }
    await writeFile(join(base0, 'home', 'folder-trust.json'), JSON.stringify({ version: 1, files: { [file]: { folder: repo, hash, trusted: true, at: 1 }, [join(sub, '.claude', 'settings.json')]: { folder: sub, hash: subHash, trusted: true, at: 1 } }, migrated: true, review: [], repos: {} }));
    const c = await start(base0);
    try {
      assert.equal((await c.runners(await c.project(sub))).trusted, false, 'a subfolder\'s trust never reaches the larger repository');
      assert.equal((await c.runners(await c.project(repo))).trusted, true, 'the trust it had is kept, as the repository\'s own');
      const saved = JSON.parse(await readFile(join(base0, 'home', 'folder-trust.json'), 'utf8')) as { repos: Record<string, unknown[]>; reposFromFolders?: boolean };
      assert.equal(Object.keys(saved.repos).length, 1);
      assert.equal(saved.reposFromFolders, true, 'once');
    } finally { await c.app.close(); }
  } finally { await t.cleanup(); }
});

test('a «No» given to the repository stays when its folder is trusted for its settings afterwards', { skip: !unix && 'Unix paths' }, async () => {
  const t = await tempDir();
  try {
    const base0 = await realpath(t.dir);
    const repo = await repoIn(base0);
    await mkdir(join(repo, '.claude'));
    await writeFile(join(repo, '.claude', 'settings.json'), JSON.stringify({ hooks: { SessionStart: [{ hooks: [{ type: 'command', command: 'echo z' }] }] } }));
    const c = await start(base0);
    try {
      const panel = await c.project(repo);
      assert.equal((await c.post(`${panel}/git/trust`, { fingerprint: (await c.runners(panel)).fingerprint, trust: false })).status, 204);
      const view = await c.get<{ files: { hash: string }[] }>(`/api/folder-trust?cwd=${encodeURIComponent(repo)}`);
      assert.equal((await c.post('/api/folder-trust', { cwd: repo, trust: true, hashes: view.files.map((f) => f.hash) })).status, 200);
      assert.equal((await c.runners(panel)).trusted, false, 'the two trusts are apart: the folder\'s yes does not undo the repository\'s no');
    } finally { await c.app.close(); }
  } finally { await t.cleanup(); }
});

test('the yes is one person\'s: another person\'s Battuta on the same repository still refuses', { skip: !unix && 'Unix paths' }, async () => {
  const t = await tempDir();
  try {
    const base0 = await realpath(t.dir);
    const repo = await repoIn(base0);
    const ana = await start(base0, 'home-ana');
    const leo = await start(base0, 'home-leo');
    try {
      const pa = await ana.project(repo);
      const pl = await leo.project(repo);
      assert.equal((await ana.trust(pa)).status, 204);
      assert.equal((await ana.runners(pa)).trusted, true);
      assert.equal((await leo.runners(pl)).trusted, false);
      await writeFile(join(repo, 'b.txt'), 'b\n');
      assert.equal((await leo.post(`${pl}/git/stage`, { paths: ['b.txt'] })).status, 409);
    } finally { await ana.app.close(); await leo.app.close(); }
  } finally { await t.cleanup(); }
});

test('a worktree routine on an untrusted repository: in Te toca before its hour, failed with its reason at it, nothing written; gone after the yes', { skip: !unix && 'Unix paths' }, async () => {
  const t = await tempDir();
  try {
    const base0 = await realpath(t.dir);
    const repo = await repoIn(base0);
    const c = await start(base0);
    try {
      await c.project(repo);
      const made = await c.post('/api/routines', { draft: { projectPath: repo, name: 'informe', schedule: '0 9 * * *', prompt: 'haz el informe' }, choice: { where: 'worktree' } });
      assert.equal(made.status, 200, await made.clone().text());
      const { id } = (await made.json()) as { id: string };
      type Pending = { projectPath: string; routines: { id: string; name: string }[]; fingerprint: string }[];
      const pending = await c.get<Pending>('/api/routines/repo-trust');
      assert.deepEqual(pending.map((p) => [p.projectPath, p.routines.map((r) => r.name)]), [[repo, ['informe']]]);
      assert.equal((await c.get<{ trusted: boolean }>(`/api/routines/repo-trust/state?path=${encodeURIComponent(repo)}`)).trusted, false);
      // Its hour comes without trust: the run fails with the reason, and no worktree is made.
      const worktreesBefore = run(repo, 'worktree', 'list');
      await c.post(`/api/routines/${id}/run`, {});
      await until(async () => (await c.get<{ routines: { id: string; runs: { status: string; error?: string }[] }[] }>('/api/routines')).routines.find((r) => r.id === id)?.runs.some((x) => x.status === 'failed' && x.error === 'repo-untrusted'), 'the run failed with its reason');
      assert.equal(run(repo, 'worktree', 'list'), worktreesBefore, 'no worktree made');
      // The yes, from Te toca: the item goes.
      assert.equal((await c.post('/api/routines/repo-trust', { projectPath: repo, fingerprint: pending[0]!.fingerprint })).status, 204);
      assert.deepEqual(await c.get<Pending>('/api/routines/repo-trust'), []);
      assert.equal((await c.post('/api/routines/repo-trust', { projectPath: join(base0, 'nada'), fingerprint: pending[0]!.fingerprint })).status, 404, 'only a project of this person\'s');
    } finally { await c.app.close(); }
  } finally { await t.cleanup(); }
});
