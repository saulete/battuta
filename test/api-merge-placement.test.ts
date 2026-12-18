import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { mkdir, realpath, writeFile } from 'node:fs/promises';
import { createApp } from '../src/wiring.ts';
import { FakeEngine } from '../src/engine/fake.ts';
import { tempDir, ownWorktrees } from './helpers.ts';
import { UNTIL_MS } from './until.ts';

const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-c', 'user.name=T', '-c', 'user.email=t@example.invalid', ...args], { cwd, stdio: 'pipe' }).toString();

test('«Juntar» that needs a session goes to a new session on main; an idle session does not occupy main', async () => {
  const { dir, cleanup } = await tempDir();
  await mkdir(join(dir, 'repo'));
  // git reports real paths (/private/var on macOS): compare like with like.
  const repo = await realpath(join(dir, 'repo'));
  git(repo, 'init', '-q', '-b', 'main');
  await writeFile(join(repo, 'a.txt'), 'a\n');
  git(repo, 'add', '.'); git(repo, 'commit', '-qm', 'a');
  const wt = join(repo, '.claude', 'worktrees', 'w1');
  git(repo, 'worktree', 'add', '-q', '-b', 'worktree-w1', wt);
  // Unsaved work in the worktree: Battuta cannot merge it alone.
  await writeFile(join(wt, 'b.txt'), 'b\n');

  await ownWorktrees(join(dir, 'home'), [wt]);
  const app = await createApp({ env: { BATTUTA_HOME: join(dir, 'home'), CLAUDE_CONFIG_DIR: join(dir, 'claude'), PATH: process.env.PATH }, port: 0, webRoot: dir, engine: new FakeEngine() });
  const base = `http://127.0.0.1:${app.port}`;
  try {
    const { code } = (await (await fetch(`${base}/api/open-code`, { method: 'POST', headers: { 'x-battuta-token': app.token, 'content-type': 'application/json' }, body: '{}' })).json()) as { code: string };
    const { session } = (await (await fetch(`${base}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code }) })).json()) as { session: string };
    const h = { 'x-battuta-session': session, 'content-type': 'application/json' };
    const post = async <T>(path: string, body: unknown) => (await (await fetch(`${base}${path}`, { method: 'POST', headers: h, body: JSON.stringify(body) })).json()) as T;
    const get = async <T>(path: string) => (await (await fetch(`${base}${path}`, { headers: h })).json()) as T;
    const p = await post<{ id: string; path: string }>('/api/projects', { path: repo });

    // An idle session in main does not send the next one to a worktree.
    const first = await post<{ id: string }>('/api/sessions', { cwd: p.path, text: 'hola', permissionMode: 'default' });
    for (const end = Date.now() + UNTIL_MS; Date.now() < end;) {
      const v = await get<{ summary: { state: string } }>(`/api/sessions/${first.id}`);
      if (v.summary.state === 'idle') break;
      await new Promise((r) => setTimeout(r, 20));
    }
    assert.equal((await get<{ busyBy: string | null }>(`/api/projects/${p.id}/placement`)).busyBy, null);
    // Unsaved work in main while that session is open: main is occupied.
    await writeFile(join(repo, 'c.txt'), 'c\n');
    assert.equal(typeof (await get<{ busyBy: string | null }>(`/api/projects/${p.id}/placement`)).busyBy, 'string');

    const r = await post<{ sessionId: string }>("/api/worktrees/ask-merge", { repo: p.path, path: wt });
    const s = await get<{ summary: { cwd: string; name: string } }>(`/api/sessions/${r.sessionId}`);
    assert.equal(s.summary.cwd, p.path, 'the merge session works on main, not in the worktree');
    assert.match(s.summary.name, /worktree-w1/);
  } finally { await app.close(); await cleanup(); }
});

test('each step of «Juntar con main» goes to the session that can do it', async () => {
  const { dir, cleanup } = await tempDir();
  await mkdir(join(dir, 'repo'));
  const repo = await realpath(join(dir, 'repo'));
  git(repo, 'init', '-q', '-b', 'main');
  await writeFile(join(repo, 'a.txt'), 'a\n');
  git(repo, 'add', '.'); git(repo, 'commit', '-qm', 'a');
  const wt = join(repo, '.claude', 'worktrees', 'w1');
  git(repo, 'worktree', 'add', '-q', '-b', 'worktree-w1', wt);
  await writeFile(join(wt, 'b.txt'), 'b\n');
  const engine = new FakeEngine();
  await ownWorktrees(join(dir, 'home'), [wt]);
  const app = await createApp({ env: { BATTUTA_HOME: join(dir, 'home'), CLAUDE_CONFIG_DIR: join(dir, 'claude'), PATH: process.env.PATH }, port: 0, webRoot: dir, engine });
  const base = `http://127.0.0.1:${app.port}`;
  try {
    const { code } = (await (await fetch(`${base}/api/open-code`, { method: 'POST', headers: { 'x-battuta-token': app.token, 'content-type': 'application/json' }, body: '{}' })).json()) as { code: string };
    const { session } = (await (await fetch(`${base}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code }) })).json()) as { session: string };
    const h = { 'x-battuta-session': session, 'content-type': 'application/json' };
    const post = async (path: string, body: unknown) => fetch(`${base}${path}`, { method: 'POST', headers: h, body: JSON.stringify(body) });
    const get = async <T>(path: string) => (await (await fetch(`${base}${path}`, { headers: h })).json()) as T;
    const p = (await (await post('/api/projects', { path: repo })).json()) as { id: string; path: string };
    const idle = async (id: string) => { for (const end = Date.now() + UNTIL_MS; Date.now() < end;) { if ((await get<{ summary: { state: string } }>(`/api/sessions/${id}`)).summary.state === 'idle') return; await new Promise((r) => setTimeout(r, 20)); } };

    // No session of its own: a new one in the worktree.
    let r = (await (await post('/api/worktrees/ask', { repo: p.path, path: wt, kind: 'commit' })).json()) as { sessionId: string };
    const own = await get<{ summary: { cwd: string } }>(`/api/sessions/${r.sessionId}`);
    assert.equal(own.summary.cwd, wt);
    await idle(r.sessionId);
    let w = (await get<{ path: string; session: { id: string } | null; mergeBlock: { reason: string } | null }[]>(`/api/projects/${p.id}/worktrees`)).find((x) => x.path === wt)!;
    assert.equal(w.session?.id, r.sessionId);
    assert.deepEqual(w.mergeBlock, { reason: 'uncommitted' });
    // Then the same session is asked again, not a new one.
    const before = engine.sessions.length;
    r = (await (await post('/api/worktrees/ask', { repo: p.path, path: wt, kind: 'update' })).json()) as { sessionId: string };
    assert.equal(r.sessionId, w.session!.id);
    await idle(r.sessionId);
    assert.equal(engine.sessions.length, before, 'no new process for an idle open session');
    assert.match(engine.sessions.at(-1)!.received.at(-1)!, /git merge main/);
    // main's commit is only asked when main's unsaved work is what blocks.
    assert.equal((await post('/api/worktrees/ask', { repo: p.path, path: wt, kind: 'commit-main' })).status, 409);
    assert.equal((await post('/api/worktrees/ask', { repo: p.path, path: join(repo, 'nope'), kind: 'commit' })).status, 404);
    assert.equal((await post('/api/worktrees/ask', { repo: p.path, path: wt, kind: 'rm -rf' })).status, 400);
    w = (await get<typeof w[]>(`/api/projects/${p.id}/worktrees`)).find((x) => x.path === wt)!;
    assert.ok(w);
  } finally { await app.close(); await cleanup(); }
});
