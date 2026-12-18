import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { mkdir, readFile, realpath, rm, stat, utimes, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { createApp } from '../src/wiring.ts';
import { FakeEngine } from '../src/engine/fake.ts';
import { hasLsof, tempDir } from './helpers.ts';
import { UNTIL_MS } from './until.ts';

const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-c', 'user.name=T', '-c', 'user.email=t@example.invalid', ...args], { cwd, stdio: 'pipe' }).toString();

interface Wt { path: string; owner: string; parked: boolean; stoppedSince: number | null; trashedUntil: number | null }

/**
 * Whose each worktree is, through the whole app: a Battuta session makes its worktree
 * Battuta's; another one is «de otra herramienta», out of the parked list and refused the trash; with
 * the list missing it is seeded from the sessions, with the list broken every worktree is unknown.
 */
test('worktree owners: recorded when a session works there, seeded on the first start, unknown with a broken list', async () => {
  const { dir, cleanup } = await tempDir();
  await mkdir(join(dir, 'repo'));
  const repo = await realpath(join(dir, 'repo'));
  git(repo, 'init', '-q', '-b', 'main');
  await writeFile(join(repo, 'a.txt'), 'a\n');
  git(repo, 'add', '.'); git(repo, 'commit', '-qm', 'a');
  const mine = join(repo, '.claude', 'worktrees', 'mine');
  // Another tool's pool of worktrees, outside the repo.
  const kiloPath = join(await realpath(dir), 'kilo-pool', 'k1');
  git(repo, 'worktree', 'add', '-q', '-b', 'worktree-mine', mine);
  git(repo, 'worktree', 'add', '-q', '-b', 'kilo-k1', kiloPath);
  for (const p of [mine, kiloPath]) await writeFile(join(p, 'wip.txt'), 'half done\n');
  const home = join(dir, 'home');
  const file = join(home, 'worktree-owners.json');

  const start = async () => {
    const app = await createApp({ env: { BATTUTA_HOME: home, CLAUDE_CONFIG_DIR: join(dir, 'claude'), PATH: process.env.PATH }, port: 0, webRoot: dir, engine: new FakeEngine() });
    const base = `http://127.0.0.1:${app.port}`;
    const { code } = (await (await fetch(`${base}/api/open-code`, { method: 'POST', headers: { 'x-battuta-token': app.token, 'content-type': 'application/json' }, body: '{}' })).json()) as { code: string };
    const { session } = (await (await fetch(`${base}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code }) })).json()) as { session: string };
    const h = { 'x-battuta-session': session, 'content-type': 'application/json' };
    const post = (path: string, body: unknown) => fetch(`${base}${path}`, { method: 'POST', headers: h, body: JSON.stringify(body) });
    const get = async <T>(path: string) => (await (await fetch(`${base}${path}`, { headers: h })).json()) as T;
    const p = (await (await post('/api/projects', { path: repo })).json()) as { id: string; path: string };
    const owners = async () => Object.fromEntries((await get<Wt[]>(`/api/projects/${p.id}/worktrees`)).map((w) => [w.path, w.owner]));
    return { app, post, get, p, owners };
  };

  let s = await start();
  try {
    // First start: no sessions yet, so the list is seeded empty and both are someone else's.
    assert.deepEqual(await s.owners(), { [mine]: 'foreign', [kiloPath]: 'foreign' });
    // A Battuta session works in one: it is Battuta's from now on.
    const r = (await (await s.post('/api/sessions', { cwd: mine, text: 'hola', permissionMode: 'default' })).json()) as { id: string };
    for (let i = 0; i < 50 && (await s.owners())[mine] !== 'ours'; i++) await new Promise((res) => setTimeout(res, 20));
    assert.deepEqual(await s.owners(), { [mine]: 'ours', [kiloPath]: 'foreign' });
    assert.equal((await s.post(`/api/sessions/${r.id}/close`, {})).status < 300, true);
    // Parked: Battuta's, with when its session closed; never another tool's.
    let parked: Wt[] = [];
    for (const end = Date.now() + UNTIL_MS; Date.now() < end;) { parked = await s.get<Wt[]>('/api/worktrees/parked'); if (parked.length) break; await new Promise((res) => setTimeout(res, 20)); }
    assert.deepEqual(parked.map((w) => w.path), [mine]);
    assert.ok(parked[0]!.stoppedSince && Date.now() - parked[0]!.stoppedSince < 60_000, 'stopped when its session closed');
    const refused = await s.post('/api/worktrees/trash', { repo: s.p.path, path: kiloPath });
    assert.equal(refused.status, 409, 'another tool\'s worktree is never sent to the trash');
    assert.deepEqual(await refused.json(), { error: 'foreign' });
  } finally { await s.app.close(); }

  // Gone: the next start seeds it again from the sessions list (the closed session in «mine»); the
  // other one, there before the list with no Battuta session, is «dudoso».
  await rm(file);
  s = await start();
  try {
    assert.deepEqual(await s.owners(), { [mine]: 'ours', [kiloPath]: 'unknown' });
    const saved = JSON.parse(await readFile(file, 'utf8')) as { folders: Record<string, number> };
    assert.ok(Object.keys(saved.folders).includes(mine), Object.keys(saved.folders).join(', '));
  } finally { await s.app.close(); }

  // Broken: every worktree unknown; out of Te toca until decided, both parked on the project page
  // and keeping the trash there; nothing written over the list.
  await writeFile(file, '{ broken');
  s = await start();
  try {
    assert.deepEqual(await s.owners(), { [mine]: 'unknown', [kiloPath]: 'unknown' });
    assert.deepEqual(await s.get<Wt[]>('/api/worktrees/parked'), [], 'nothing in Te toca');
    assert.deepEqual((await s.get<Wt[]>(`/api/projects/${s.p.id}/worktrees`)).map((w) => w.parked), [true, true]);
    assert.equal((await s.post('/api/worktrees/trash', { repo: s.p.path, path: kiloPath })).status, 204);
    assert.equal((await s.post('/api/worktrees/untrash', { repo: s.p.path, path: kiloPath })).status, 204);
  } finally { await s.app.close(); await cleanup(); }
});

test('a session in a project\'s own folder makes nothing Battuta\'s, not even a worktree that holds that project; another tool\'s is refused every action', async () => {
  const { dir, cleanup } = await tempDir();
  const root = await realpath(dir);
  // A dotfiles-like repo whose linked worktree holds a Battuta project, a repo of its own.
  const dots = join(root, 'dots');
  await mkdir(dots);
  git(dots, 'init', '-q', '-b', 'main');
  await writeFile(join(dots, '.profile'), 'x\n');
  git(dots, 'add', '.'); git(dots, 'commit', '-qm', 'dots');
  await writeFile(join(dots, '.git', 'info', 'exclude'), 'proj/\n');
  const holder = join(root, 'holder');
  git(dots, 'worktree', 'add', '-q', '-b', 'holder', holder);
  const project = join(holder, 'proj');
  await mkdir(project);
  git(project, 'init', '-q', '-b', 'main');
  await writeFile(join(project, 'a.txt'), 'a\n');
  git(project, 'add', '.'); git(project, 'commit', '-qm', 'a');
  const home = join(root, 'home');
  const app = await createApp({ env: { BATTUTA_HOME: home, CLAUDE_CONFIG_DIR: join(root, 'claude'), PATH: process.env.PATH }, port: 0, webRoot: dir, engine: new FakeEngine() });
  const base = `http://127.0.0.1:${app.port}`;
  try {
    const { code } = (await (await fetch(`${base}/api/open-code`, { method: 'POST', headers: { 'x-battuta-token': app.token, 'content-type': 'application/json' }, body: '{}' })).json()) as { code: string };
    const { session } = (await (await fetch(`${base}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code }) })).json()) as { session: string };
    const h = { 'x-battuta-session': session, 'content-type': 'application/json' };
    const post = (path: string, body: unknown) => fetch(`${base}${path}`, { method: 'POST', headers: h, body: JSON.stringify(body) });
    const get = async <T>(path: string) => (await (await fetch(`${base}${path}`, { headers: h })).json()) as T;
    const p = (await (await post('/api/projects', { path: project })).json()) as { id: string; path: string };
    const d = (await (await post('/api/projects', { path: dots })).json()) as { id: string; path: string };
    // Sessions in the project's folder and in the dotfiles' main checkout: their own folders.
    for (const cwd of [p.path, d.path]) {
      const r = (await (await post('/api/sessions', { cwd, text: 'hola', permissionMode: 'default' })).json()) as { id: string };
      for (const end = Date.now() + UNTIL_MS; Date.now() < end;) { if ((await get<{ summary: { state: string } }>(`/api/sessions/${r.id}`)).summary.state === 'idle') break; await new Promise((res) => setTimeout(res, 20)); }
    }
    await new Promise((res) => setTimeout(res, 100));
    const saved = JSON.parse(await readFile(join(home, 'worktree-owners.json'), 'utf8')) as { folders: Record<string, number> };
    assert.deepEqual(Object.keys(saved.folders), [], 'a session in main records nothing');
    const wts = await get<Wt[]>(`/api/projects/${d.id}/worktrees`);
    assert.deepEqual(wts.map((w) => [w.path, w.owner]), [[holder, 'foreign']], 'the worktree holding the project is not Battuta\'s');
    // Every action on it is refused: merging, asking a session to merge it or to take a step, the trash.
    for (const [path, body] of [['/api/worktrees/merge', {}], ['/api/worktrees/ask-merge', {}], ['/api/worktrees/ask', { kind: 'commit' }], ['/api/worktrees/trash', {}]] as const) {
      const r = await post(path, { repo: d.path, path: holder, ...body });
      assert.equal(r.status, 409, path);
      assert.deepEqual(await r.json(), { error: 'foreign' }, path);
    }
  } finally { await app.close(); await cleanup(); }
});

/**
 * The chosen B: at the first start, worktrees already there with no Battuta session are «dudosos»
 * (unknown): trash button, in Te toca (not counted), never swept nor removed from the trash. Another
 * tool's only when known for sure: made after the list exists, or removed and made again.
 */
test('first start: pre-existing worktrees are «dudosos», never swept; one made later is another tool\'s; a Battuta session makes one Battuta\'s', async (t) => {
  if (!hasLsof()) { t.skip('lsof is not installed: the sweep cannot tell whether a worktree is in use'); return; }
  const { dir, cleanup } = await tempDir();
  const root = await realpath(dir);
  const repo = join(root, 'repo');
  await mkdir(repo);
  git(repo, 'init', '-q', '-b', 'main');
  await writeFile(join(repo, 'a.txt'), 'a\n');
  await writeFile(join(repo, '.gitignore'), '.claude/\n');
  git(repo, 'add', '.'); git(repo, 'commit', '-qm', 'a');
  const wtPath = (n: string) => join(repo, '.claude', 'worktrees', n);
  const addWt = async (n: string) => {
    git(repo, 'worktree', 'add', '-q', '-b', `worktree-${n}`, wtPath(n));
    const old = new Date(Date.now() - 2 * 864e5);
    await utimes(join(repo, '.git', 'worktrees', n, 'logs', 'HEAD'), old, old);
    return wtPath(n);
  };
  // Two from before: one with work (parked), one clean, merged and quiet (what the sweep would take).
  const parked = await addWt('parked');
  await writeFile(join(parked, 'wip.txt'), 'half done\n');
  const quiet = await addWt('quiet');
  // Claude Code worked in the quiet one from the terminal: its repo is one the sweep looks at.
  const claude = join(root, 'claude');
  await mkdir(join(claude, 'projects', quiet.replace(/[^A-Za-z0-9]/g, '-')), { recursive: true });
  await writeFile(join(claude, 'projects', quiet.replace(/[^A-Za-z0-9]/g, '-'), `${randomUUID()}.jsonl`),
    JSON.stringify({ type: 'user', uuid: randomUUID(), parentUuid: null, isSidechain: false, cwd: quiet, sessionId: randomUUID(), timestamp: new Date(Date.now() - 3 * 864e5).toISOString(), message: { role: 'user', content: 'hola' } }) + '\n');
  const home = join(root, 'home');

  const start = async () => {
    const app = await createApp({ env: { BATTUTA_HOME: home, CLAUDE_CONFIG_DIR: claude, PATH: process.env.PATH }, port: 0, webRoot: dir, engine: new FakeEngine() });
    const base = `http://127.0.0.1:${app.port}`;
    const { code } = (await (await fetch(`${base}/api/open-code`, { method: 'POST', headers: { 'x-battuta-token': app.token, 'content-type': 'application/json' }, body: '{}' })).json()) as { code: string };
    const { session } = (await (await fetch(`${base}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code }) })).json()) as { session: string };
    const h = { 'x-battuta-session': session, 'content-type': 'application/json' };
    const post = (path: string, body: unknown) => fetch(`${base}${path}`, { method: 'POST', headers: h, body: JSON.stringify(body) });
    const get = async <T>(path: string) => (await (await fetch(`${base}${path}`, { headers: h })).json()) as T;
    const p = (await (await post('/api/projects', { path: repo })).json()) as { id: string; path: string };
    const owners = async () => Object.fromEntries((await get<Wt[]>(`/api/projects/${p.id}/worktrees`)).map((w) => [w.path, w.owner]));
    return { app, post, get, p, owners };
  };

  let s = await start();
  try {
    assert.deepEqual(await s.owners(), { [parked]: 'unknown', [quiet]: 'unknown' }, 'there before the list, no Battuta session: «dudosos»');
    // Not in Te toca (only Battuta's own go there), though Te toca looks at this repo (a session in
    // main, which records nothing); parked on the project page, with its trash button.
    const r0 = (await (await s.post('/api/sessions', { cwd: repo, text: 'hola', permissionMode: 'default' })).json()) as { id: string };
    for (const end = Date.now() + UNTIL_MS; Date.now() < end;) { if ((await s.get<{ summary: { state: string } }>(`/api/sessions/${r0.id}`)).summary.state === 'idle') break; await new Promise((res) => setTimeout(res, 20)); }
    assert.deepEqual(await s.get<Wt[]>('/api/worktrees/parked'), [], 'a «dudoso» is not in Te toca');
    assert.equal((await s.get<Wt[]>(`/api/projects/${s.p.id}/worktrees`)).find((w) => w.path === parked)?.parked, true);
    assert.deepEqual(await s.owners(), { [parked]: 'unknown', [quiet]: 'unknown' }, 'a session in main decides nothing');
    assert.equal((await s.post('/api/worktrees/trash', { repo: s.p.path, path: parked })).status, 204);
    assert.equal((await s.post('/api/worktrees/untrash', { repo: s.p.path, path: parked })).status, 204);
    // The sweep, in test and in real mode, never touches them.
    for (const mode of ['test', 'real'] as const) {
      assert.equal((await s.post('/api/cleanup/mode', { mode })).status, 204);
      await s.app.cleanup.sweep();
      assert.equal(await stat(quiet).then(() => true, () => false), true, mode);
      assert.deepEqual((await s.get<Wt[]>(`/api/projects/${s.p.id}/worktrees`)).map((w) => w.trashedUntil), [null, null], mode);
    }
    const log = await readFile(join(home, 'cleanup.log'), 'utf8').catch(() => '');
    // Only the trash button's own line (sent by hand above); nothing from the sweep.
    const sweepLines = log.split('\n').filter((l) => (l.includes(quiet) || l.includes(parked)) && !l.endsWith('removed after 7 days'));
    assert.deepEqual(sweepLines, [], log);
    // Sent to the trash by hand, 7 days later: it only leaves Battuta's trash list, it is not removed.
    assert.equal((await s.post('/api/worktrees/trash', { repo: s.p.path, path: quiet })).status, 204);
  } finally { await s.app.close(); }

  const state = JSON.parse(await readFile(join(home, 'worktrees.json'), 'utf8')) as { trashed: Record<string, { until: number }> };
  state.trashed[quiet]!.until = Date.now() - 864e5;
  await writeFile(join(home, 'worktrees.json'), JSON.stringify(state));
  s = await start();
  try {
    await s.app.cleanup.sweep();
    assert.equal(await stat(quiet).then(() => true, () => false), true, 'a «dudoso» is never removed');
    assert.equal((await s.get<Wt[]>(`/api/projects/${s.p.id}/worktrees`)).find((w) => w.path === quiet)?.trashedUntil, null, 'it left the trash list');

    // Made after the list exists by another tool: known for sure, another tool's.
    const later = await addWt('later');
    // Removed by hand and made again at the same place: not the folder that was there, another tool's.
    git(repo, 'worktree', 'remove', quiet);
    git(repo, 'branch', '-D', 'worktree-quiet');
    await addWt('quiet');
    // A Battuta session in the parked one: Battuta's.
    const r = (await (await s.post('/api/sessions', { cwd: parked, text: 'hola', permissionMode: 'default' })).json()) as { id: string };
    for (let i = 0; i < 50 && (await s.owners())[parked] !== 'ours'; i++) await new Promise((res) => setTimeout(res, 20));
    assert.deepEqual(await s.owners(), { [parked]: 'ours', [quiet]: 'foreign', [later]: 'foreign' });
    assert.ok(r.id);
    // Battuta's now: once its session closes, it is in Te toca.
    assert.equal((await s.post(`/api/sessions/${r.id}/close`, {})).status < 300, true);
    let inTurn: Wt[] = [];
    for (let i = 0; i < 50 && !inTurn.length; i++) { inTurn = await s.get<Wt[]>('/api/worktrees/parked'); if (!inTurn.length) await new Promise((res) => setTimeout(res, 20)); }
    assert.deepEqual(inTurn.map((w) => [w.path, w.owner]), [[parked, 'ours']]);
    const saved = JSON.parse(await readFile(join(home, 'worktree-owners.json'), 'utf8')) as { undecided: Record<string, unknown> };
    assert.deepEqual(Object.keys(saved.undecided), [], 'decided ones leave the undecided list');
  } finally { await s.app.close(); await cleanup(); }
});

test('an archived outside session still keeps its worktree out of the trash', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    await mkdir(join(dir, 'repo'));
    const repo = await realpath(join(dir, 'repo'));
    git(repo, 'init', '-q', '-b', 'main');
    await writeFile(join(repo, 'a.txt'), 'a\n');
    git(repo, 'add', '.'); git(repo, 'commit', '-qm', 'a');
    // Clean and merged: closing a session there would send it to the trash if nobody else worked in it.
    const wt = join(repo, '.claude', 'worktrees', 'busy');
    git(repo, 'worktree', 'add', '-q', '-b', 'worktree-busy', wt);
    const claude = join(dir, 'claude');
    const proj = join(claude, 'projects', '-work-busy');
    await mkdir(proj, { recursive: true });
    await mkdir(join(claude, 'sessions'), { recursive: true });
    const outsideId = '9e9e9e9e-0000-4000-8000-000000000001';
    await writeFile(join(proj, `${outsideId}.jsonl`), JSON.stringify({ type: 'user', uuid: 'u', parentUuid: null, cwd: wt, entrypoint: 'cli', message: { role: 'user', content: 'Trabajando aquí' } }) + '\n');
    await writeFile(join(claude, 'sessions', `${process.pid}.json`), JSON.stringify({ pid: process.pid, sessionId: outsideId, cwd: wt, status: 'idle', entrypoint: 'cli', startedAt: Date.now() }));
    const home = join(dir, 'home');
    const app = await createApp({ env: { BATTUTA_HOME: home, CLAUDE_CONFIG_DIR: claude, PATH: process.env.PATH }, port: 0, webRoot: dir, engine: new FakeEngine() });
    const base = `http://127.0.0.1:${app.port}`;
    const { code } = (await (await fetch(`${base}/api/open-code`, { method: 'POST', headers: { 'x-battuta-token': app.token, 'content-type': 'application/json' }, body: '{}' })).json()) as { code: string };
    const { session } = (await (await fetch(`${base}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code }) })).json()) as { session: string };
    const h = { 'x-battuta-session': session, 'content-type': 'application/json' };
    const post = (path: string, body: unknown = {}) => fetch(`${base}${path}`, { method: 'POST', headers: h, body: JSON.stringify(body) });
    const get = async <T>(path: string) => (await (await fetch(`${base}${path}`, { headers: h })).json()) as T;
    try {
      const p = (await (await post('/api/projects', { path: repo })).json()) as { id: string; path: string };
      const mine = (await (await post('/api/sessions', { cwd: wt, text: 'hola', permissionMode: 'default' })).json()) as { id: string };
      for (const end = Date.now() + UNTIL_MS; Date.now() < end;) { const s = await get<{ id: string; state: string }[]>('/api/sessions'); if (s.find((x) => x.id === mine.id)?.state === 'idle') break; await new Promise((r) => setTimeout(r, 20)); }
      // Archived: out of the page's outside list, but its process is still there.
      assert.equal((await post(`/api/external/${outsideId}/archive`)).status, 200);
      assert.equal((await get<{ id: string }[]>('/api/external-live')).some((x) => x.id === outsideId), false, 'hidden from the page');
      // The Battuta session closes: the worktree is clean and merged, and the outside process keeps it.
      // Cerrar waits for the worktree rule, so this answer comes after it.
      assert.equal((await post(`/api/sessions/${mine.id}/close`)).status < 300, true);
      const shut = (await get<Wt[]>(`/api/projects/${p.id}/worktrees`)).find((w) => w.path === wt);
      assert.equal(shut?.trashedUntil ?? null, null, 'never sent to the trash while that process works there');
    } finally { await app.close(); }
  } finally { await cleanup(); }
});
