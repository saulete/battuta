import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { appendFile, mkdir, readFile, realpath, rm, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { Worktrees } from '../src/core/worktrees.ts';
import { editedWorktrees } from '../src/system/worktree-marker.ts';
import { createApp } from '../src/wiring.ts';
import { FakeEngine } from '../src/engine/fake.ts';
import { hasLsof, tempDir } from './helpers.ts';
import { until } from './until.ts';

/**
 * The worktrees of Battuta's sessions are collected, and nothing else is. The closing rule sends
 * to the trash only what the sweep may remove (Battuta's own); a worktree a session edits in mid-way
 * becomes Battuta's; and a worktree with another checkout inside it is never removed, but kept as
 * «dudoso» with the reason.
 */
const git = (cwd: string, ...a: string[]) => execFileSync('git', ['-c', 'user.email=t@e.st', '-c', 'user.name=t', ...a], { cwd, stdio: 'pipe' }).toString();
const exists = (p: string) => stat(p).then(() => true, () => false);

/** The worktree was used: its branch moved once, into main, so it is clean and merged but not untouched. */
function usedAndMerged(repo: string, p: string) {
  execFileSync('git', ['-c', 'user.email=t@e.st', '-c', 'user.name=t', 'commit', '-q', '--allow-empty', '-m', 'work'], { cwd: p });
  const branch = execFileSync('git', ['branch', '--show-current'], { cwd: p }).toString().trim();
  execFileSync('git', ['merge', '-q', '--ff-only', branch], { cwd: repo });
}

async function repoWithRemote() {
  const t = await tempDir();
  const dir = await realpath(t.dir);
  const remote = join(dir, 'remote.git');
  const repo = join(dir, 'repo');
  execFileSync('git', ['init', '-q', '--bare', '-b', 'main', remote]);
  execFileSync('git', ['clone', '-q', remote, repo], { stdio: 'pipe' });
  git(repo, 'config', 'user.email', 't@e.st');
  git(repo, 'config', 'user.name', 't');
  await writeFile(join(repo, 'a.txt'), 'uno\n');
  git(repo, 'add', '-A');
  git(repo, 'commit', '-q', '-m', 'init');
  git(repo, 'push', '-q', '-u', 'origin', 'main');
  await appendFile(join(repo, '.git', 'info', 'exclude'), '.battuta-tmp/\n');
  const add = (name: string, dir = '.battuta-worktrees') => { const p = join(repo, ...dir.split('/'), name); git(repo, 'worktree', 'add', '-q', '-b', `battuta/${name}`, p); return p; };
  return { ...t, dir, repo, add };
}

test('closing a session sends to the trash only a worktree that is Battuta\'s: never the loop of «trash» with no «remove»', async () => {
  const f = await repoWithRemote();
  try {
    let now = Date.now();
    const owner: Record<string, 'ours' | 'foreign' | 'unknown'> = {};
    const home = join(f.dir, 'home');
    const svc = new Worktrees({ repoTrusted: async () => true, home, busy: () => false, now: () => now, ownerOf: (p) => owner[p] ?? 'unknown' });
    await svc.load();
    const foreign = f.add('foreign');
    const unknown = f.add('unknown');
    const ours = f.add('ours');
    owner[foreign] = 'foreign'; owner[unknown] = 'unknown'; owner[ours] = 'ours';
    // Day after day the sweep runs the closing rule again for every closed session.
    for (let day = 0; day < 3; day++) {
      assert.equal(await svc.onSessionClosed(f.repo, foreign), 'none');
      assert.equal(await svc.onSessionClosed(f.repo, unknown), 'none');
      await svc.sweep([f.repo], 'test');
      now += 864e5;
    }
    assert.deepEqual([...svc.trashedPaths()], [], 'neither another tool\'s nor one it cannot tell');
    assert.doesNotMatch(await readFile(join(home, 'cleanup.log'), 'utf8').catch(() => ''), /trash .*(foreign|unknown)/);
    usedAndMerged(f.repo, ours);
    assert.equal(await svc.onSessionClosed(f.repo, ours), 'trashed', 'Battuta\'s own, clean and merged');
    await svc.flush();
  } finally { await f.cleanup(); }
});

test('a worktree with another repository or worktree inside is never removed: kept as «dudoso», with the reason', { skip: !hasLsof() && 'removing needs lsof to tell no process has the folder open' }, async () => {
  const f = await repoWithRemote();
  try {
    let now = Date.now();
    const doubts: [string, string][] = [];
    const home = join(f.dir, 'home');
    const svc = new Worktrees({ repoTrusted: async () => true, home, busy: () => false, now: () => now, ownerOf: () => 'ours', trashDir: join(home, 'trash'), onDoubt: (p, why) => { doubts.push([p, why]); } });
    await svc.load();
    // A test's repository, with commits of its own, inside the ignored temporary folder.
    const withRepo = f.add('with-repo');
    const inner = join(withRepo, '.battuta-tmp', 'fixture');
    await mkdir(inner, { recursive: true });
    git(inner, 'init', '-q', '-b', 'main');
    await writeFile(join(inner, 'x.txt'), 'only here\n');
    git(inner, 'add', '.'); git(inner, 'commit', '-qm', 'not pushed anywhere');
    // Another worktree of the same repository, made inside one.
    const withWorktree = f.add('with-worktree');
    git(f.repo, 'worktree', 'add', '-q', '-b', 'battuta/nested', join(withWorktree, '.battuta-tmp', 'nested'));
    // A repository under a rebuildable name (its trash copy skips those), and a bare one.
    const underBuild = f.add('under-build');
    const built = join(underBuild, '.battuta-tmp', 'build', 'proj');
    await mkdir(built, { recursive: true });
    git(built, 'init', '-q', '-b', 'main');
    await writeFile(join(built, 'b.txt'), 'b\n');
    git(built, 'add', '.'); git(built, 'commit', '-qm', 'b');
    const withBare = f.add('with-bare');
    git(f.dir, 'init', '-q', '--bare', join(withBare, '.battuta-tmp', 'cache', 'remote.git'));
    // And a plain one, that goes.
    const plain = f.add('plain');
    const kept = [withRepo, withWorktree, underBuild, withBare];
    for (const p of [...kept, plain]) await svc.trash(f.repo, p, null);
    now += 8 * 864e5;
    const lines = await svc.sweep([f.repo], 'real');
    assert.equal(await exists(join(inner, 'x.txt')), true, `the inner repository stays: ${lines.join(' | ')}`);
    assert.equal(await exists(join(withWorktree, '.battuta-tmp', 'nested', 'a.txt')), true, 'the nested worktree stays');
    assert.equal(await exists(join(built, 'b.txt')), true, 'under «build» too');
    assert.equal(await exists(join(withBare, '.battuta-tmp', 'cache', 'remote.git', 'HEAD')), true, 'a bare repository too');
    assert.equal(await exists(plain), false, `a plain one is removed: ${lines.join(' | ')}`);
    assert.deepEqual(doubts.map(([p]) => p).sort(), [...kept].sort());
    assert.ok(doubts.every(([, why]) => /inside/.test(why)), JSON.stringify(doubts));
    assert.ok(lines.some((l) => l.includes(withRepo) && l.includes('kept')), lines.join(' | '));
    assert.match((await svc.forProject(f.repo)).find((v) => v.path === withRepo)?.doubt ?? '', /another repository inside/, 'the reason, in its view');
    // A session closing in it later does not send it to the trash again while the repository is there…
    assert.equal(await svc.onSessionClosed(f.repo, withRepo), 'none');
    // …and once it is gone, it is a worktree like any other.
    await rm(join(withRepo, '.battuta-tmp'), { recursive: true, force: true });
    usedAndMerged(f.repo, withRepo);
    assert.equal(await svc.onSessionClosed(f.repo, withRepo), 'trashed');
    assert.equal((await svc.forProject(f.repo)).find((v) => v.path === withRepo)?.doubt, null);
    await svc.flush();
  } finally { await f.cleanup(); }
});

test('which worktree a file edited in mid-session is in: only one of its own repository, in a folder of worktrees', async () => {
  const f = await repoWithRemote();
  try {
    const x = f.add('x', '.claude/worktrees');
    const y = f.add('y');
    // By hand, outside the folders of worktrees: not taken.
    const byHand = join(f.repo, '.worktrees', 'h');
    git(f.repo, 'worktree', 'add', '-q', '-b', 'h', byHand);
    // A test's repository inside y's temporary folder, with a worktree of its own.
    const r = join(y, '.battuta-tmp', 'r');
    await mkdir(r, { recursive: true });
    git(r, 'init', '-q', '-b', 'main');
    await writeFile(join(r, 'r.txt'), 'r\n');
    git(r, 'add', '.'); git(r, 'commit', '-qm', 'r');
    const z = join(r, '.claude', 'worktrees', 'z');
    git(r, 'worktree', 'add', '-q', '-b', 'z', z);
    // Another repository next to it, with its own folder of worktrees.
    const other = join(f.dir, 'other');
    await mkdir(other);
    git(other, 'init', '-q', '-b', 'main');
    await writeFile(join(other, 'o.txt'), 'o\n');
    git(other, 'add', '.'); git(other, 'commit', '-qm', 'o');
    const ow = join(other, '.battuta-worktrees', 'w');
    git(other, 'worktree', 'add', '-q', '-b', 'w', ow);
    const session = { cwd: f.repo, projectPath: f.repo };
    assert.deepEqual(editedWorktrees([join(x, 'a.txt')], session), [x]);
    assert.deepEqual(editedWorktrees([join(y, 'sub', 'new.md')], session), [y], 'a file not there yet counts by its folder');
    assert.deepEqual(editedWorktrees(['a.txt'], { cwd: x, projectPath: f.repo }), [x], 'a relative path, from the session\'s folder');
    assert.deepEqual(editedWorktrees([join(byHand, 'a.txt')], session), []);
    assert.deepEqual(editedWorktrees([join(z, 'r.txt')], session), [y], 'the test repository\'s worktree is not this repository\'s');
    assert.deepEqual(editedWorktrees([join(ow, 'o.txt')], session), [], 'another repository\'s');
    assert.deepEqual(editedWorktrees([join(f.repo, '.battuta-worktrees', 'gone', 'a.txt')], session), [], 'no worktree there');
    assert.deepEqual(editedWorktrees([join(x, 'a.txt'), join(x, 'b.txt')], session), [x], 'once each');
  } finally { await f.cleanup(); }
});

test('a session that edits a file in another worktree of its repository makes that worktree Battuta\'s', async () => {
  const f = await repoWithRemote();
  const home = join(f.dir, 'home');
  const turns: Record<string, import('../src/engine/fake.ts').FakeStep[]> = {};
  const app = await createApp({ env: { BATTUTA_HOME: home, CLAUDE_CONFIG_DIR: join(f.dir, 'claude'), PATH: process.env.PATH }, port: 0, webRoot: f.dir, engine: new FakeEngine({ turns }) });
  try {
    const base = `http://127.0.0.1:${app.port}`;
    const { code } = (await (await fetch(`${base}/api/open-code`, { method: 'POST', headers: { 'x-battuta-token': app.token, 'content-type': 'application/json' }, body: '{}' })).json()) as { code: string };
    const { session } = (await (await fetch(`${base}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code }) })).json()) as { session: string };
    const h = { 'x-battuta-session': session, 'content-type': 'application/json' };
    const post = (path: string, body: unknown) => fetch(`${base}${path}`, { method: 'POST', headers: h, body: JSON.stringify(body) });
    const p = (await (await post('/api/projects', { path: f.repo })).json()) as { id: string };
    const ownerOf = async (path: string) => ((await (await fetch(`${base}/api/projects/${p.id}/worktrees`, { headers: h })).json()) as { path: string; owner: string }[]).find((w) => w.path === path)?.owner;
    // Made in mid-session (by the assistant, a subagent or by hand): another tool's until a session works in it.
    const made = f.add('made-later', '.claude/worktrees');
    assert.equal(await ownerOf(made), 'foreign');
    const editCall = (callId: string): import('../src/engine/fake.ts').FakeStep => ({ event: { type: 'assistant', messageId: callId, parentToolUseId: null, blocks: [{ kind: 'tool_use', id: callId, name: 'Edit', input: { file_path: join(made, 'a.txt'), old_string: 'uno', new_string: 'dos' } }] } });
    // A change that was denied (or failed) adopts nothing; a read inside it neither.
    turns.niega = [
      editCall('t1'), { event: { type: 'tool-result', toolUseId: 't1', text: 'denied', isError: true } },
      { event: { type: 'assistant', messageId: 'm2', parentToolUseId: null, blocks: [{ kind: 'tool_use', id: 't2', name: 'Read', input: { file_path: join(made, 'a.txt') } }] } },
      { event: { type: 'tool-result', toolUseId: 't2', text: 'uno', isError: false } }, { text: 'no' },
    ];
    turns.edita = [editCall('t3'), { event: { type: 'tool-result', toolUseId: 't3', text: 'ok', isError: false } }, { text: 'hecho' }];
    const { id } = (await (await post('/api/sessions', { cwd: f.repo, text: 'niega', permissionMode: 'default' })).json()) as { id: string };
    await until(() => app.sessions.view(id)?.summary.state === 'idle', 'the turn over');
    assert.equal(await ownerOf(made), 'foreign', 'denied, and read: still another tool\'s');
    await app.sessions.send(id, 'edita', 'now');
    await until(async () => (await ownerOf(made)) === 'ours', 'the worktree Battuta\'s');
  } finally {
    await app.close();
    await f.cleanup();
  }
});
