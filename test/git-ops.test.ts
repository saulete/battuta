import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chmod, mkdir, readFile, writeFile } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import * as g from '../src/system/git-ops.ts';
import { forgetGit } from '../src/system/git-bin.ts';
import { shPath, tempDir } from './helpers.ts';

const run = (cwd: string, ...args: string[]) => execFileSync('git', ['-c', 'user.email=t@e.st', '-c', 'user.name=t', ...args], { cwd });

test('status, stage, commit, diff, log, branches, and push/pull/fetch against a local remote', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const remote = join(dir, 'remote.git');
    const repo = join(dir, 'repo');
    execFileSync('git', ['init', '-q', '--bare', '-b', 'main', remote]);
    execFileSync('git', ['clone', '-q', remote, repo]);
    process.env.GIT_AUTHOR_NAME = process.env.GIT_COMMITTER_NAME = 't';
    process.env.GIT_AUTHOR_EMAIL = process.env.GIT_COMMITTER_EMAIL = 't@e.st';
    await writeFile(join(repo, 'a.txt'), 'uno\n');
    let st = await g.status(repo);
    assert.deepEqual(st.files.map((f) => [f.path, f.untracked]), [['a.txt', true]]);
    assert.equal((await g.stage(repo, ['a.txt'])).ok, true);
    assert.equal((await g.commit(repo, 'primero')).ok, true);
    assert.equal((await g.commit(repo, '   ')).ok, false);
    await writeFile(join(repo, 'a.txt'), 'dos\n');
    st = await g.status(repo);
    assert.deepEqual(st.files.map((f) => [f.path, f.worktree]), [['a.txt', 'M']]);
    assert.match((await g.diffFile(repo, 'a.txt', false)).out, /\+dos/);
    assert.equal((await g.discard(repo, ['a.txt'])).ok, true);
    assert.equal((await g.status(repo)).files.length, 0);
    assert.equal((await g.push(repo)).ok, true);
    assert.equal((await g.fetch(repo)).ok, true);
    assert.equal((await g.pull(repo)).ok, true);
    const lg = await g.log(repo);
    assert.equal(lg.find((l) => l.hash)?.subject, 'primero');
    assert.ok(Math.abs(lg.find((l) => l.hash)!.at - Date.now()) < 60_000);
    assert.equal((await g.switchBranch(repo, 'feature/x', true)).ok, true);
    assert.deepEqual((await g.branches(repo)).find((b) => b.current)?.name, 'feature/x');
    for (const bad of ['-x', '--upload-pack=evil', 'a..b', 'a b', '']) assert.equal((await g.switchBranch(repo, bad, true)).ok, false, bad);
    assert.equal((await g.stage(repo, ['--all'])).ok, false);
  } finally { await cleanup(); }
});

test('paths are literal and from the folder: a file named a* never touches a1; works from a subfolder', { skip: process.platform === 'win32' && 'Windows cannot name a file «a*»' }, async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const { mkdir: md, readFile: rf } = await import('node:fs/promises');
    const repo = join(dir, 'r');
    await md(join(repo, 'sub'), { recursive: true });
    execFileSync('git', ['init', '-q', '-b', 'main', repo]);
    await writeFile(join(repo, 'a*'), '1\n');
    await writeFile(join(repo, 'a1'), '1\n');
    await writeFile(join(repo, 'sub', 'x.txt'), '1\n');
    execFileSync('git', ['-c', 'user.email=t@e.st', '-c', 'user.name=t', 'add', '-A'], { cwd: repo });
    execFileSync('git', ['-c', 'user.email=t@e.st', '-c', 'user.name=t', 'commit', '-q', '-m', 'i'], { cwd: repo });
    await writeFile(join(repo, 'a*'), '2\n');
    await writeFile(join(repo, 'a1'), '2\n');
    await writeFile(join(repo, 'sub', 'x.txt'), '2\n');
    assert.equal((await g.discard(repo, ['a*'])).ok, true);
    assert.equal(await rf(join(repo, 'a1'), 'utf8'), '2\n', 'a1 untouched');
    assert.equal(await rf(join(repo, 'a*'), 'utf8'), '1\n');
    const sub = join(repo, 'sub');
    const st = await g.status(sub);
    assert.ok(st.files.some((f) => f.path === 'x.txt'));
    assert.equal((await g.stage(sub, ['x.txt'])).ok, true, 'staged from a subfolder');
  } finally { await cleanup(); }
});

test('a folder inside a repository sees only its own files, with paths from that folder', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const { mkdir: md } = await import('node:fs/promises');
    const repo = join(dir, 'r');
    const sub = join(repo, 'sub');
    await md(sub, { recursive: true });
    execFileSync('git', ['init', '-q', '-b', 'main', repo]);
    await writeFile(join(repo, 'top.txt'), '1\n');
    await writeFile(join(sub, 'x.txt'), '1\n');
    execFileSync('git', ['-c', 'user.email=t@e.st', '-c', 'user.name=t', 'add', '-A'], { cwd: repo });
    execFileSync('git', ['-c', 'user.email=t@e.st', '-c', 'user.name=t', 'commit', '-q', '-m', 'i'], { cwd: repo });
    await writeFile(join(repo, 'top.txt'), '2\n');
    await writeFile(join(sub, 'x.txt'), '2\n');
    await writeFile(join(sub, 'new.txt'), 'n\n');
    const st = await g.status(sub);
    assert.deepEqual(st.files.map((f) => f.path).sort(), ['new.txt', 'x.txt'], 'the file outside the folder is not there');
    assert.match((await g.diffFile(sub, 'x.txt', false)).out, /^--- a\/x\.txt$/m, 'the diff names the file from the folder');
    assert.equal((await g.stage(sub, ['x.txt'])).ok, true);
    assert.equal((await g.status(sub)).files.find((f) => f.path === 'x.txt')?.index, 'M');
    assert.equal((await g.unstage(sub, ['x.txt'])).ok, true);
    assert.equal((await g.discard(sub, ['x.txt'])).ok, true);
    assert.equal((await g.status(sub)).files.some((f) => f.path === 'x.txt'), false);
    assert.equal((await g.stage(sub, ['../top.txt'])).ok, false, 'never outside the folder');
  } finally { await cleanup(); }
});

test('the main checkout\'s status leaves out Battuta\'s worktrees folder: a worktree with new files is never a «new file» of main', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const { mkdir: md } = await import('node:fs/promises');
    const repo = join(dir, 'r');
    await md(repo);
    execFileSync('git', ['init', '-q', '-b', 'main', repo]);
    await writeFile(join(repo, 'a.txt'), '1\n');
    run(repo, 'add', '-A');
    run(repo, 'commit', '-q', '-m', 'i');
    const wt = join(repo, '.claude', 'worktrees', 'w1');
    run(repo, 'worktree', 'add', '-q', '-b', 'worktree-w1', wt);
    await writeFile(join(wt, 'draft.txt'), 'work in the worktree\n');
    // A file of main's own .claude still counts.
    await writeFile(join(repo, '.claude', 'notes.md'), 'mine\n');
    await writeFile(join(repo, 'b.txt'), 'new\n');
    const paths = (await g.status(repo)).files.map((f) => f.path).sort();
    assert.deepEqual(paths, ['.claude/notes.md', 'b.txt']);
    // The worktree's own panel still sees its own files.
    assert.deepEqual((await g.status(wt)).files.map((f) => f.path), ['draft.txt']);
    // From a subfolder of main, the same.
    await md(join(repo, 'sub'));
    await writeFile(join(repo, 'sub', 'c.txt'), 'c\n');
    assert.deepEqual((await g.status(join(repo, 'sub'))).files.map((f) => f.path), ['c.txt']);
  } finally { await cleanup(); }
});

test('«Subir» a new branch: made on the remote and followed; never forced over a remote branch of the same name', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const remote = join(dir, 'remote.git');
    const repo = join(dir, 'repo');
    const other = join(dir, 'other');
    execFileSync('git', ['init', '-q', '--bare', '-b', 'main', remote]);
    execFileSync('git', ['clone', '-q', remote, repo]);
    await writeFile(join(repo, 'a.txt'), '1\n');
    run(repo, 'add', '-A'); run(repo, 'commit', '-q', '-m', 'first'); run(repo, 'push', '-q', 'origin', 'main');
    // A new branch: nothing to compare with yet, and where its first push goes.
    run(repo, 'switch', '-q', '-c', 'feat');
    await writeFile(join(repo, 'b.txt'), 'b\n');
    run(repo, 'add', '-A'); run(repo, 'commit', '-q', '-m', 'feat');
    let st = await g.status(repo);
    assert.deepEqual([st.branch, st.upstream, st.pushTo], ['feat', null, 'origin']);
    const first = await g.push(repo);
    assert.equal(first.ok, true, first.err);
    assert.equal(execFileSync('git', ['rev-parse', 'feat'], { cwd: remote }).toString().trim(), run(repo, 'rev-parse', 'HEAD').toString().trim(), 'made on the remote');
    st = await g.status(repo);
    assert.deepEqual([st.upstream, st.ahead], ['origin/feat', 0], 'and followed from now on');
    // The next commit goes the usual way.
    await writeFile(join(repo, 'b.txt'), 'b2\n');
    run(repo, 'commit', '-qam', 'feat 2');
    assert.equal((await g.push(repo)).ok, true);
    assert.equal(execFileSync('git', ['rev-parse', 'feat'], { cwd: remote }).toString().trim(), run(repo, 'rev-parse', 'HEAD').toString().trim());
    // Someone else already has «otra» on the remote, with other work: refused, the remote untouched.
    execFileSync('git', ['clone', '-q', remote, other]);
    run(other, 'switch', '-q', '-c', 'otra');
    await writeFile(join(other, 'z.txt'), 'theirs\n');
    run(other, 'add', '-A'); run(other, 'commit', '-q', '-m', 'theirs'); run(other, 'push', '-q', 'origin', 'otra');
    const theirs = execFileSync('git', ['rev-parse', 'otra'], { cwd: remote }).toString().trim();
    run(repo, 'switch', '-q', '-c', 'otra', 'main');
    await writeFile(join(repo, 'z.txt'), 'mine\n');
    run(repo, 'add', '-A'); run(repo, 'commit', '-q', '-m', 'mine');
    assert.equal((await g.push(repo)).ok, false);
    assert.equal(execFileSync('git', ['rev-parse', 'otra'], { cwd: remote }).toString().trim(), theirs, 'never forced');
    assert.equal((await g.status(repo)).upstream, null, 'nothing followed after a refusal');
  } finally { await cleanup(); }
});

test('branches lists local branches with one read and never calls squashedInto', { skip: process.platform === 'win32' && 'a shell wrapper for git' }, async () => {
  const { dir, cleanup } = await tempDir();
  const path = process.env.PATH;
  try {
    const repo = join(dir, 'repo');
    execFileSync('git', ['init', '-q', '-b', 'main', repo]);
    await writeFile(join(repo, 'a.txt'), '1\n');
    run(repo, 'add', '-A'); run(repo, 'commit', '-q', '-m', 'first');
    run(repo, 'switch', '-q', '-c', 'pendiente');
    await writeFile(join(repo, 'b.txt'), 'b\n');
    run(repo, 'add', '-A'); run(repo, 'commit', '-q', '-m', 'pending');
    run(repo, 'switch', '-q', 'main');
    const realGit = execFileSync('which', ['git']).toString().trim();
    const bin = join(dir, 'bin');
    await mkdir(bin);
    const log = join(dir, 'git.log');
    const wrapper = join(bin, 'git');
    await writeFile(wrapper, `#!/bin/sh\necho "$*" >> "${shPath(log)}"\nexec "${shPath(realGit)}" "$@"\n`);
    await chmod(wrapper, 0o755);
    process.env.PATH = `${bin}:${path}`;
    forgetGit();
    const list = await g.branches(repo);
    assert.deepEqual(list.map((b) => [b.name, b.current]).sort(), [['main', true], ['pendiente', false]]);
    const calls = (await readFile(log, 'utf8')).trim().split('\n');
    assert.ok(calls.some((l) => l.includes('branch --format=')), 'reads the branch list');
    assert.equal(calls.some((l) => /merge-base|patch-id|\^\{commit\}/.test(l)), false, `no squash check ran: ${calls.join(' | ')}`);
  } finally {
    process.env.PATH = path;
    forgetGit();
    await cleanup();
  }
});

test('deleteBranch deletes a branch merged into main even while on another branch without its work', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const repo = join(dir, 'repo');
    execFileSync('git', ['init', '-q', '-b', 'main', repo]);
    await writeFile(join(repo, 'a.txt'), '1\n');
    run(repo, 'add', '-A'); run(repo, 'commit', '-q', '-m', 'first');
    const first = run(repo, 'rev-parse', 'HEAD').toString().trim();
    run(repo, 'switch', '-q', '-c', 'listo');
    await writeFile(join(repo, 'b.txt'), 'b\n');
    run(repo, 'add', '-A'); run(repo, 'commit', '-q', '-m', 'listo');
    run(repo, 'switch', '-q', 'main'); run(repo, 'merge', '-q', '--no-ff', 'listo');
    run(repo, 'switch', '-q', '-c', 'aparte', first);
    assert.ok(run(repo, 'rev-list', 'listo', '--not', 'HEAD').toString().trim().length > 0, 'aparte does not contain listo');
    assert.equal((await g.deleteBranch(repo, 'listo')).ok, true, 'git branch -D after Battuta checked against main');
    assert.equal(run(repo, 'branch', '--list', 'listo').toString().trim(), '');
  } finally { await cleanup(); }
});

test('branches mark and deleteBranch deletes only branches merged into main (normal or squash), never an unmerged or current one', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const repo = join(dir, 'repo');
    execFileSync('git', ['init', '-q', '-b', 'main', repo]);
    await writeFile(join(repo, 'a.txt'), '1\n');
    run(repo, 'add', '-A'); run(repo, 'commit', '-q', '-m', 'first');
    // Merged normally.
    run(repo, 'switch', '-q', '-c', 'normal');
    await writeFile(join(repo, 'b.txt'), 'b\n');
    run(repo, 'add', '-A'); run(repo, 'commit', '-q', '-m', 'normal');
    run(repo, 'switch', '-q', 'main'); run(repo, 'merge', '-q', '--no-ff', 'normal');
    // Merged as a squash.
    run(repo, 'switch', '-q', '-c', 'squash');
    await writeFile(join(repo, 'c.txt'), 'c\n');
    run(repo, 'add', '-A'); run(repo, 'commit', '-q', '-m', 'squash one');
    await writeFile(join(repo, 'c.txt'), 'cc\n'); run(repo, 'commit', '-qam', 'squash two');
    run(repo, 'switch', '-q', 'main'); run(repo, 'merge', '-q', '--squash', 'squash'); run(repo, 'commit', '-q', '-m', 'squashed');
    // Not merged.
    run(repo, 'switch', '-q', '-c', 'pending');
    await writeFile(join(repo, 'd.txt'), 'd\n');
    run(repo, 'add', '-A'); run(repo, 'commit', '-q', '-m', 'pending');
    run(repo, 'switch', '-q', 'main');
    const list = await g.branches(repo);
    assert.deepEqual(
      list.map((b) => [b.name, b.current]).sort(),
      [['main', true], ['normal', false], ['pending', false], ['squash', false]].sort(),
    );
    const pending = await g.deleteBranch(repo, 'pending');
    assert.deepEqual([pending.ok, pending.err], [false, 'not-merged']);
    assert.match(run(repo, 'branch', '--list', 'pending').toString(), /pending/, 'the unmerged branch stays');
    assert.equal((await g.deleteBranch(repo, 'main')).err, 'current-branch', 'the current branch is never deleted');
    assert.equal((await g.deleteBranch(repo, 'normal')).ok, true);
    assert.equal(run(repo, 'branch', '--list', 'normal').toString().trim(), '');
    assert.equal((await g.deleteBranch(repo, 'squash')).ok, true, 'deleted with -D only after squashedInto recognized it');
    assert.equal(run(repo, 'branch', '--list', 'squash').toString().trim(), '');
    run(repo, 'switch', '-q', 'pending');
    assert.equal((await g.deleteBranch(repo, 'pending')).err, 'current-branch');
    assert.match(run(repo, 'branch', '--list', 'pending').toString(), /pending/);
  } finally { await cleanup(); }
});

test('deleteBranch takes master as the main branch when there is no main', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const repo = join(dir, 'repo');
    execFileSync('git', ['init', '-q', '-b', 'master', repo]);
    await writeFile(join(repo, 'a.txt'), '1\n');
    run(repo, 'add', '-A'); run(repo, 'commit', '-q', '-m', 'first');
    run(repo, 'branch', 'listo');
    assert.equal((await g.deleteBranch(repo, 'listo')).ok, true);
    assert.equal(run(repo, 'branch', '--list', 'listo').toString().trim(), '');
  } finally { await cleanup(); }
});

test('status gives a GitHub PR link for a pushed non-main branch, over https or ssh, with slashes encoded per part', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const repo = join(dir, 'repo');
    execFileSync('git', ['init', '-q', '-b', 'main', repo]);
    await writeFile(join(repo, 'a.txt'), '1\n');
    run(repo, 'add', '-A'); run(repo, 'commit', '-q', '-m', 'first');
    run(repo, 'remote', 'add', 'origin', 'https://github.com/acme/app.git');
    run(repo, 'switch', '-q', '-c', 'feat/a.b_c-d');
    run(repo, 'update-ref', 'refs/remotes/origin/feat/a.b_c-d', 'HEAD');
    run(repo, 'branch', '--set-upstream-to=origin/feat/a.b_c-d', 'feat/a.b_c-d');
    const expected = 'https://github.com/acme/app/compare/feat/a.b_c-d?expand=1';
    assert.equal((await g.status(repo)).prUrl, expected);
    run(repo, 'remote', 'set-url', 'origin', 'git@github.com:acme/app.git');
    assert.equal((await g.status(repo)).prUrl, expected, 'ssh remote');
    run(repo, 'remote', 'set-url', 'origin', 'https://gitlab.com/acme/app.git');
    assert.equal((await g.status(repo)).prUrl, null, 'another forge');
    run(repo, 'remote', 'set-url', 'origin', 'https://github.com/acme/app.git');
    run(repo, 'switch', '-q', 'main');
    run(repo, 'update-ref', 'refs/remotes/origin/main', 'HEAD');
    run(repo, 'branch', '--set-upstream-to=origin/main', 'main');
    assert.equal((await g.status(repo)).prUrl, null, 'main never asks for a PR');
    run(repo, 'switch', '-q', 'feat/a.b_c-d');
    await writeFile(join(repo, 'b.txt'), 'b\n');
    run(repo, 'add', '-A'); run(repo, 'commit', '-q', '-m', 'ahead');
    assert.equal((await g.status(repo)).prUrl, null, 'commits waiting to be pushed');
    run(repo, 'switch', '-q', '-c', 'local');
    assert.equal((await g.status(repo)).prUrl, null, 'a branch not pushed yet');
  } finally { await cleanup(); }
});

test('«Subir» a new branch: which remote, or none', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const repo = join(dir, 'repo');
    execFileSync('git', ['init', '-q', '-b', 'main', repo]);
    await writeFile(join(repo, 'a.txt'), '1\n');
    run(repo, 'add', '-A'); run(repo, 'commit', '-q', '-m', 'first');
    // No remote: nowhere to push, said as such.
    assert.equal((await g.status(repo)).pushTo, null);
    assert.deepEqual([(await g.push(repo)).ok, (await g.push(repo)).err], [false, 'no-remote']);
    // One remote with another name: that one.
    const up = join(dir, 'up.git');
    execFileSync('git', ['init', '-q', '--bare', '-b', 'main', up]);
    run(repo, 'remote', 'add', 'upstream', up);
    assert.equal((await g.status(repo)).pushTo, 'upstream');
    assert.equal((await g.push(repo)).ok, true);
    assert.equal((await g.status(repo)).upstream, 'upstream/main');
    // Two remotes and none is origin: Battuta does not guess.
    run(repo, 'branch', '--unset-upstream');
    run(repo, 'remote', 'add', 'fork', up);
    assert.equal((await g.status(repo)).pushTo, null);
    assert.equal((await g.push(repo)).err, 'no-remote');
    // With origin among them: origin.
    run(repo, 'remote', 'add', 'origin', up);
    assert.equal((await g.status(repo)).pushTo, 'origin');
    // A detached HEAD has no branch to make.
    run(repo, 'switch', '-q', '--detach');
    assert.equal((await g.push(repo)).err, 'no-branch');
  } finally { await cleanup(); }
});
