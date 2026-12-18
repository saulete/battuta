import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { mkdir, realpath, writeFile } from 'node:fs/promises';
import { createApp } from '../src/wiring.ts';
import { FakeEngine } from '../src/engine/fake.ts';
import { tempDir, ownWorktrees } from './helpers.ts';

const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-c', 'user.name=T', '-c', 'user.email=t@example.invalid', ...args], { cwd, stdio: 'pipe' }).toString();

test('a session\'s worktree alone: the same view as in the project\'s list; null for main; a bad or unknown ask is refused', async () => {
  const { dir, cleanup } = await tempDir();
  await mkdir(join(dir, 'repo'));
  const repo = await realpath(join(dir, 'repo'));
  git(repo, 'init', '-q', '-b', 'main');
  await writeFile(join(repo, 'a.txt'), 'a\n');
  git(repo, 'add', '.'); git(repo, 'commit', '-qm', 'a');
  const wt = join(repo, '.battuta', 'worktrees', 'w1');
  git(repo, 'worktree', 'add', '-q', '-b', 'battuta/w1', wt);
  await writeFile(join(wt, 'b.txt'), 'b\n');
  await mkdir(join(wt, 'sub'));
  await ownWorktrees(join(dir, 'home'), [wt]);
  const app = await createApp({ env: { BATTUTA_HOME: join(dir, 'home'), CLAUDE_CONFIG_DIR: join(dir, 'claude'), PATH: process.env.PATH }, port: 0, webRoot: dir, engine: new FakeEngine() });
  const base = `http://127.0.0.1:${app.port}`;
  try {
    const { code } = (await (await fetch(`${base}/api/open-code`, { method: 'POST', headers: { 'x-battuta-token': app.token, 'content-type': 'application/json' }, body: '{}' })).json()) as { code: string };
    const { session } = (await (await fetch(`${base}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code }) })).json()) as { session: string };
    const h = { 'x-battuta-session': session, 'content-type': 'application/json' };
    const get = (path: string) => fetch(`${base}${path}`, { headers: h });
    const p = (await (await fetch(`${base}/api/projects`, { method: 'POST', headers: h, body: JSON.stringify({ path: repo }) })).json()) as { id: string };
    const one = (folder: string) => get(`/api/projects/${p.id}/worktree?path=${encodeURIComponent(folder)}`);

    const list = (await (await get(`/api/projects/${p.id}/worktrees`)).json()) as { path: string }[];
    const alone = await one(wt);
    assert.equal(alone.status, 200);
    assert.deepEqual(await alone.json(), list.find((w) => w.path === wt));
    assert.equal(((await (await one(join(wt, 'sub'))).json()) as { path: string }).path, wt, 'from a subfolder of the worktree');
    assert.equal(await (await one(repo)).json(), null, 'main is no worktree');
    assert.equal((await get(`/api/projects/${p.id}/worktree`)).status, 400, 'no folder');
    assert.equal((await one('x'.repeat(5000))).status, 400);
    assert.equal((await get(`/api/projects/nope/worktree?path=${encodeURIComponent(wt)}`)).status, 404, 'an unknown project');
  } finally { await app.close(); await cleanup(); }
});
