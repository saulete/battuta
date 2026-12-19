import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmod, mkdir, readFile, realpath, stat, writeFile } from 'node:fs/promises';
import { join, sep } from 'node:path';
import { makeWorktree, dropWorktree, type NewWorktreeDeps } from '../src/core/new-worktree.ts';
import { tempDir } from './helpers.ts';

/**
 * A worktree Battuta makes itself (spec 6): for a routine's run, and for a new session of any
 * assistant, before it starts there. In Battuta's own folder (`.battuta-worktrees/<name>`, kept out of
 * git by the repository's private exclude file), on `battuta/<name>`; a session's from the
 * remote's default branch as the repository knows it (no fetch), else the main checkout's HEAD, with
 * no upstream; a routine's from the HEAD, as before. Never in a forbidden place or a repository its
 * person does not trust. Undone whole when the session that asked for it is not made.
 */

const git = (cwd: string, ...a: string[]) => execFileSync('git', ['-c', 'user.email=t@e.st', '-c', 'user.name=t', '-c', 'core.hooksPath=/dev/null', ...a], { cwd, stdio: 'pipe' }).toString().trim();
const exists = (p: string) => stat(p).then(() => true, () => false);

async function fixture() {
  const t = await tempDir();
  const dir = await realpath(t.dir);
  const remote = join(dir, 'remote.git');
  const repo = join(dir, 'repo');
  execFileSync('git', ['init', '-q', '--bare', '-b', 'main', remote]);
  execFileSync('git', ['clone', '-q', remote, repo], { stdio: 'pipe' });
  await mkdir(join(repo, 'pkg'));
  await writeFile(join(repo, 'pkg', 'a.txt'), 'uno\n');
  git(repo, 'add', '-A');
  git(repo, 'commit', '-q', '-m', 'init');
  git(repo, 'push', '-q', '-u', 'origin', 'main');
  const pushed = git(repo, 'rev-parse', 'HEAD');
  // A commit of the main checkout that origin does not have.
  await writeFile(join(repo, 'pkg', 'b.txt'), 'local\n');
  git(repo, 'add', '-A');
  git(repo, 'commit', '-q', '-m', 'local only');
  const local = git(repo, 'rev-parse', 'HEAD');
  const recorded: string[] = [];
  const forgotten: string[] = [];
  const deps = (o: { trusted?: boolean; forbidden?: string[] } = {}): NewWorktreeDeps => ({
    forbidden: async (p) => (o.forbidden ?? []).some((f) => p === f || p.startsWith(f + sep)),
    repoTrusted: async () => o.trusted ?? true,
    owners: { record: (p) => { recorded.push(p); }, forget: (p) => { forgotten.push(p); } },
  });
  return { ...t, dir, repo, remote, pushed, local, recorded, forgotten, deps };
}

test('a session\'s: from origin\'s default branch as the repository knows it, no upstream, in Battuta\'s folder and out of git; owned by Battuta', async () => {
  const f = await fixture();
  try {
    git(f.repo, 'remote', 'set-head', 'origin', 'main');
    const w = await makeWorktree(f.deps(), f.repo, 'tarea-ab12', 'remote-default');
    assert.equal(w.root, join(f.repo, '.battuta-worktrees', 'tarea-ab12'));
    assert.equal(w.cwd, w.root);
    assert.equal(w.branch, 'battuta/tarea-ab12');
    assert.equal(git(w.root, 'rev-parse', 'HEAD'), f.pushed, 'origin\'s, not the main checkout\'s local commit');
    assert.equal(git(w.root, 'branch', '--show-current'), 'battuta/tarea-ab12');
    assert.throws(() => git(f.repo, 'rev-parse', '--abbrev-ref', 'battuta/tarea-ab12@{upstream}'), 'no upstream');
    assert.deepEqual(f.recorded, [w.root]);
    assert.equal(git(f.repo, 'rev-parse', 'HEAD'), f.local, 'the main checkout is not touched');
    // Out of git through the repository's own exclude file, never a file of the person's: main is clean.
    assert.match(await readFile(join(f.repo, '.git', 'info', 'exclude'), 'utf8'), /^\/\.battuta-worktrees\/$/m);
    assert.equal(git(f.repo, 'status', '--porcelain'), '');
    assert.equal(await exists(join(f.repo, '.gitignore')), false);
    // Once: a second one adds nothing.
    await makeWorktree(f.deps(), f.repo, 'otra', 'remote-default');
    assert.equal((await readFile(join(f.repo, '.git', 'info', 'exclude'), 'utf8')).split('\n').filter((l) => l === '/.battuta-worktrees/').length, 1);
  } finally { await f.cleanup(); }
});

test('its hooks are the main checkout\'s, the ones its person trusted: never those its starting point brings', { skip: process.platform === 'win32' && 'hooks are sh scripts' }, async () => {
  const f = await fixture();
  try {
    // A relative hooks folder is read from each checkout's own tree: the new one would bring its own.
    const marker = join(f.dir, 'hook-ran');
    await mkdir(join(f.repo, '.githooks'));
    await writeFile(join(f.repo, '.githooks', 'post-checkout'), `#!/bin/sh\necho committed > "${marker}"\n`, { mode: 0o755 });
    git(f.repo, 'add', '-A');
    git(f.repo, 'commit', '-q', '-m', 'hooks');
    // What the person looked at and trusted: the main checkout's own, changed since.
    await writeFile(join(f.repo, '.githooks', 'post-checkout'), `#!/bin/sh\necho trusted > "${marker}"\n`, { mode: 0o755 });
    git(f.repo, 'config', 'core.hooksPath', '.githooks');
    await makeWorktree(f.deps(), f.repo, 'ganchos', 'head');
    assert.equal((await readFile(marker, 'utf8')).trim(), 'trusted');
  } finally { await f.cleanup(); }
});

test('refused before anything is written: not even the exclude line', async () => {
  const f = await fixture();
  try {
    git(f.repo, 'branch', 'battuta');
    await assert.rejects(makeWorktree(f.deps(), f.repo, 'nada', 'head'), /branch-taken/);
    await assert.rejects(makeWorktree(f.deps(), f.repo, 'Mal Nombre', 'head'), /bad-name/);
    assert.doesNotMatch(await readFile(join(f.repo, '.git', 'info', 'exclude'), 'utf8'), /battuta-worktrees/);
  } finally { await f.cleanup(); }
});

test('a folder of worktrees this person cannot write in (another person made it on a shared server): its own reason, nothing made', { skip: (process.platform === 'win32' || process.getuid?.() === 0) && 'Unix permissions, not as root' }, async () => {
  const f = await fixture();
  const dir = join(f.repo, '.battuta-worktrees');
  try {
    await mkdir(dir);
    await chmod(dir, 0o555);
    await assert.rejects(makeWorktree(f.deps(), f.repo, 'ajena', 'head'), (e: Error & { folder?: string }) => e.message === 'no-permission' && e.folder === dir);
    assert.equal(git(f.repo, 'branch', '--list', 'battuta/ajena'), '');
    assert.deepEqual(f.recorded, []);
  } finally { await chmod(dir, 0o755).catch(() => {}); await f.cleanup(); }
});

test('a branch named `battuta` already there: its own clear reason, nothing made', async () => {
  const f = await fixture();
  try {
    git(f.repo, 'branch', 'battuta');
    await assert.rejects(makeWorktree(f.deps(), f.repo, 'choca', 'head'), /^Error: branch-taken$/);
    assert.equal(await exists(join(f.repo, '.battuta-worktrees', 'choca')), false);
    assert.deepEqual(f.recorded, []);
  } finally { await f.cleanup(); }
});

test('the folder and the branch are the caller\'s to give: the defaults are Battuta\'s', async () => {
  const f = await fixture();
  try {
    const w = await makeWorktree(f.deps(), f.repo, 'propia', 'head', { dir: 'otros', branchPrefix: 'equipo/' });
    assert.equal(w.root, join(f.repo, 'otros', 'propia'));
    assert.equal(w.branch, 'equipo/propia');
    assert.equal(git(w.root, 'branch', '--show-current'), 'equipo/propia');
  } finally { await f.cleanup(); }
});

test('no default branch of origin known (or one that points nowhere): the main checkout\'s HEAD', async () => {
  const f = await fixture();
  try {
    const w = await makeWorktree(f.deps(), f.repo, 'sin-origen', 'remote-default');
    assert.equal(git(w.root, 'rev-parse', 'HEAD'), f.local);
    git(f.repo, 'symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/nada');
    const w2 = await makeWorktree(f.deps(), f.repo, 'roto', 'remote-default');
    assert.equal(git(w2.root, 'rev-parse', 'HEAD'), f.local);
  } finally { await f.cleanup(); }
});

test('a routine\'s run: from the HEAD, as before, even with origin\'s default branch known', async () => {
  const f = await fixture();
  try {
    git(f.repo, 'remote', 'set-head', 'origin', 'main');
    const w = await makeWorktree(f.deps(), f.repo, 'rutina-1', 'head');
    assert.equal(git(w.root, 'rev-parse', 'HEAD'), f.local);
  } finally { await f.cleanup(); }
});

test('a project in a subfolder of its repository works in that subfolder of the new worktree', async () => {
  const f = await fixture();
  try {
    const w = await makeWorktree(f.deps(), join(f.repo, 'pkg'), 'sub', 'head');
    assert.equal(w.root, join(f.repo, '.battuta-worktrees', 'sub'));
    assert.equal(w.cwd, join(w.root, 'pkg'));
    assert.equal(w.repo, f.repo);
  } finally { await f.cleanup(); }
});

test('a project\'s subfolder that its starting point does not have: refused, and the worktree undone', async () => {
  const f = await fixture();
  try {
    git(f.repo, 'remote', 'set-head', 'origin', 'main');
    // A new package, committed locally and never pushed: origin's default branch does not have it.
    await mkdir(join(f.repo, 'nuevo'));
    await writeFile(join(f.repo, 'nuevo', 'x.txt'), 'x\n');
    git(f.repo, 'add', '-A');
    git(f.repo, 'commit', '-q', '-m', 'nuevo');
    await assert.rejects(makeWorktree(f.deps(), join(f.repo, 'nuevo'), 'falta', 'remote-default'), /^Error: worktree-no-folder$/);
    assert.equal(await exists(join(f.repo, '.battuta-worktrees', 'falta')), false);
    assert.equal(git(f.repo, 'branch', '--list', 'battuta/falta'), '');
    assert.deepEqual(f.forgotten, f.recorded, 'its mark went with it');
  } finally { await f.cleanup(); }
});

test('asked from inside an existing worktree: the new one is the repository\'s, and the work goes on at its root', async () => {
  const f = await fixture();
  try {
    const first = await makeWorktree(f.deps(), f.repo, 'primero', 'head');
    const w = await makeWorktree(f.deps(), first.root, 'segundo', 'head');
    assert.equal(w.root, join(f.repo, '.battuta-worktrees', 'segundo'));
    assert.equal(w.cwd, w.root);
    // And from a subfolder of that worktree: the same subfolder of the new one.
    const w2 = await makeWorktree(f.deps(), join(first.root, 'pkg'), 'tercero', 'head');
    assert.equal(w2.cwd, join(w2.root, 'pkg'));
  } finally { await f.cleanup(); }
});

test('what fails once it is made (taking it out of the trash, say) undoes it', async () => {
  const f = await fixture();
  try {
    const deps = { ...f.deps(), made: async () => { throw new Error('trash'); } };
    await assert.rejects(makeWorktree(deps, f.repo, 'medio', 'head'), /trash/);
    assert.equal(await exists(join(f.repo, '.battuta-worktrees', 'medio')), false);
    assert.equal(git(f.repo, 'branch', '--list', 'battuta/medio'), '');
  } finally { await f.cleanup(); }
});

test('refused before git writes anything: not a repository, a forbidden place, a repository not trusted', async () => {
  const f = await fixture();
  try {
    const plain = join(f.dir, 'plain');
    await mkdir(plain);
    await assert.rejects(makeWorktree(f.deps(), plain, 'x', 'head'), /^Error: not-a-repo$/);
    await assert.rejects(makeWorktree(f.deps({ forbidden: [f.repo] }), f.repo, 'x', 'head'), /^Error: forbidden$/);
    // The project is fine, its repository's main folder is not.
    await assert.rejects(makeWorktree(f.deps({ forbidden: [f.repo] }), join(f.repo, 'pkg'), 'x', 'head'), /^Error: forbidden$/);
    // Its new folder would be in one.
    await assert.rejects(makeWorktree(f.deps({ forbidden: [join(f.repo, '.battuta-worktrees')] }), f.repo, 'x', 'head'), /^Error: forbidden$/);
    await assert.rejects(makeWorktree(f.deps({ trusted: false }), f.repo, 'x', 'head'), /^Error: repo-untrusted$/);
    await assert.rejects(makeWorktree(f.deps(), f.repo, 'Bad Name', 'head'), /bad-name/);
    assert.equal(await exists(join(f.repo, '.battuta-worktrees', 'x')), false);
    assert.equal(git(f.repo, 'branch', '--list', 'battuta/x'), '');
    assert.deepEqual(f.recorded, []);
  } finally { await f.cleanup(); }
});

test('a name already taken (a branch left by an earlier try): its own reason, nothing else made', async () => {
  const f = await fixture();
  try {
    await makeWorktree(f.deps(), f.repo, 'dos', 'head');
    await assert.rejects(makeWorktree(f.deps(), f.repo, 'dos', 'head'), /^Error: name-taken$/);
    assert.equal(f.recorded.length, 1);
  } finally { await f.cleanup(); }
});

test('undone: its folder, its branch and its mark go; a branch that moved meanwhile stays', async () => {
  const f = await fixture();
  try {
    git(f.repo, 'remote', 'set-head', 'origin', 'main');
    const w = await makeWorktree(f.deps(), f.repo, 'deshacer', 'remote-default');
    // Not merged into the main checkout's HEAD (it is origin's): `branch -d` alone would keep it.
    assert.equal(await dropWorktree(f.deps(), w), true);
    assert.equal(await exists(w.root), false);
    assert.equal(git(f.repo, 'branch', '--list', 'battuta/deshacer'), '');
    assert.deepEqual(f.forgotten, [w.root]);

    const w2 = await makeWorktree(f.deps(), f.repo, 'movida', 'head');
    await writeFile(join(w2.root, 'c.txt'), 'c\n');
    git(w2.root, 'add', '-A');
    git(w2.root, 'commit', '-q', '-m', 'work');
    assert.equal(await dropWorktree(f.deps(), w2), true);
    assert.notEqual(git(f.repo, 'branch', '--list', 'battuta/movida'), '', 'a commit on it: the branch is kept');
  } finally { await f.cleanup(); }
});

test('undone: a worktree with changes in it is left where it is, and says so', async () => {
  const f = await fixture();
  try {
    const w = await makeWorktree(f.deps(), f.repo, 'sucia', 'head');
    await writeFile(join(w.root, 'nuevo.txt'), 'x\n');
    assert.equal(await dropWorktree(f.deps(), w), false);
    assert.equal(await exists(join(w.root, 'nuevo.txt')), true);
    assert.deepEqual(f.forgotten, []);
  } finally { await f.cleanup(); }
});
