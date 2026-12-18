import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tempDir } from './helpers.ts';
import { changedFiles, isClean } from '../src/system/worktrees.ts';

// No program from a repository's config on a read, with submodules, without losing what makes a
// checkout clean: refusing them outright made any checkout with submodules «not clean» — a merged worktree then never goes to the
// trash nor is swept. Each submodule is read with the same hardening instead (its own config
// neutralised), and an uninitialised one counts as clean.

const git = (cwd: string, args: string[]) => new Promise<{ code: number | null; out: string }>((done) => {
  execFile('git', args, { cwd, windowsHide: true, timeout: 30_000 }, (err, out, e) => done({ code: err ? 1 : 0, out: String(out) + String(e) }));
});

async function repoWithSubmodule(dir: string): Promise<{ root: string; sub: string }> {
  const lib = join(dir, 'lib');
  await mkdir(lib, { recursive: true });
  await git(lib, ['init', '-q', '-b', 'main']);
  await git(lib, ['config', 'user.name', 'A']);
  await git(lib, ['config', 'user.email', 'a@b.c']);
  await writeFile(join(lib, 'l.txt'), 'lib\n');
  await git(lib, ['add', '-A']);
  await git(lib, ['commit', '-qm', 'lib']);
  const root = join(dir, 'repo');
  await mkdir(root, { recursive: true });
  await git(root, ['init', '-q', '-b', 'main']);
  await git(root, ['config', 'user.name', 'A']);
  await git(root, ['config', 'user.email', 'a@b.c']);
  await git(root, ['-c', 'protocol.file.allow=always', 'submodule', 'add', '-q', lib, 'vendor/lib']);
  await git(root, ['commit', '-qm', 'with a submodule']);
  return { root, sub: join(root, 'vendor', 'lib') };
}

test('a checkout whose submodule is clean is clean again, and one whose submodule has changes is not', async () => {
  const { dir, cleanup } = await tempDir('battuta-submodule-clean-');
  try {
    const { root, sub } = await repoWithSubmodule(dir);
    await git(root, ['-c', 'protocol.file.allow=always', 'submodule', 'update', '-q', '--init']);
    assert.equal(await isClean(root), true, 'the superproject and its submodule are clean');
    assert.equal(await changedFiles(root), 0);
    // Uncommitted work inside the submodule is work: not clean.
    await writeFile(join(sub, 'l.txt'), 'lib, changed\n');
    assert.equal(await isClean(root), false, 'a submodule with changes');
    await writeFile(join(sub, 'l.txt'), 'lib\n');
    assert.equal(await isClean(root), true);
    await writeFile(join(sub, 'nuevo.txt'), 'new\n');
    assert.equal(await isClean(root), false, 'an untracked file inside the submodule');
    await rm(join(sub, 'nuevo.txt'));
    // An uninitialised submodule (a fresh clone, no `submodule update --init`) holds nothing of the
    // person's: clean, as git itself reports it.
    const fresh = join(dir, 'fresh');
    await git(dir, ['clone', '-q', root, fresh]);
    assert.equal(await isClean(fresh), true, 'an uninitialised submodule');
  } finally { await cleanup(); }
});

/** A gitlink put into the index by hand: a folder that a tool or an agent wrote, no `.gitmodules`. */
async function addGitlink(root: string, rel: string, sha: string): Promise<void> {
  await new Promise<void>((done, fail) => {
    execFile('git', ['update-index', '--add', '--cacheinfo', `160000,${sha},${rel}`], { cwd: root, windowsHide: true }, (err) => (err ? fail(err) : done()));
  });
}

test('a gitlink without .gitmodules: work inside it is not hidden', async () => {
  const { dir, cleanup } = await tempDir('battuta-submodule-gitlink-');
  try {
    const inner = join(dir, 'inner');
    await mkdir(inner, { recursive: true });
    await git(inner, ['init', '-q', '-b', 'main']);
    await git(inner, ['config', 'user.name', 'A']);
    await git(inner, ['config', 'user.email', 'a@b.c']);
    await writeFile(join(inner, 'i.txt'), 'i\n');
    await git(inner, ['add', '-A']);
    await git(inner, ['commit', '-qm', 'i']);
    const sha = (await git(inner, ['rev-parse', 'HEAD'])).out.trim();
    const root = join(dir, 'repo');
    await mkdir(root, { recursive: true });
    await git(root, ['init', '-q', '-b', 'main']);
    await git(root, ['config', 'user.name', 'A']);
    await git(root, ['config', 'user.email', 'a@b.c']);
    await writeFile(join(root, 'a.txt'), 'a\n');
    await git(root, ['add', '-A']);
    await git(root, ['commit', '-qm', 'a']);
    await addGitlink(root, 'vendor/x', sha);
    await git(root, ['commit', '-qm', 'gitlink']);
    // No folder and no `.gitmodules`: git itself lists the entry as removed, so not clean either.
    assert.equal(await isClean(root), false, 'a gitlink whose folder is not there');
    // A real checkout inside, clean first, then with work in it.
    await git(root, ['clone', '-q', inner, join(root, 'vendor', 'x')]);
    assert.equal(await isClean(root), true, 'the checkout matches the entry');
    await writeFile(join(root, 'vendor', 'x', 'i.txt'), 'changed\n');
    assert.equal(await isClean(root), false, 'work inside a gitlink without .gitmodules');
  } finally { await cleanup(); }
});

test('past the caps — more than 20 gitlinks — nothing is taken for clean', async () => {
  const { dir, cleanup } = await tempDir('battuta-submodule-many-');
  try {
    const root = join(dir, 'repo');
    await mkdir(root, { recursive: true });
    await git(root, ['init', '-q', '-b', 'main']);
    await git(root, ['config', 'user.name', 'A']);
    await git(root, ['config', 'user.email', 'a@b.c']);
    await writeFile(join(root, 'a.txt'), 'a\n');
    await git(root, ['add', '-A']);
    await git(root, ['commit', '-qm', 'a']);
    const sha = (await git(root, ['rev-parse', 'HEAD'])).out.trim();
    for (let i = 0; i < 21; i++) await addGitlink(root, `vendor/s${i}`, sha);
    await git(root, ['commit', '-qm', '21 gitlinks']);
    assert.equal(await isClean(root), false, 'more submodules than the cap');
  } finally { await cleanup(); }
});

test('nested past the depth cap, a change at the bottom is not taken for clean', async () => {
  const { dir, cleanup } = await tempDir('battuta-submodule-depth-');
  try {
    const root = join(dir, 'l0');
    await mkdir(root, { recursive: true });
    await git(root, ['init', '-q', '-b', 'main']);
    await git(root, ['config', 'user.name', 'A']);
    await git(root, ['config', 'user.email', 'a@b.c']);
    await writeFile(join(root, 'a.txt'), 'a\n');
    await git(root, ['add', '-A']);
    await git(root, ['commit', '-qm', 'a']);
    let cur = root;
    for (let i = 1; i <= 4; i++) {
      const inner = join(dir, `inner${i}`);
      await mkdir(inner, { recursive: true });
      await git(inner, ['init', '-q', '-b', 'main']);
      await git(inner, ['config', 'user.name', 'A']);
      await git(inner, ['config', 'user.email', 'a@b.c']);
      await writeFile(join(inner, 'i.txt'), `i${i}\n`);
      await git(inner, ['add', '-A']);
      await git(inner, ['commit', '-qm', `i${i}`]);
      await git(cur, ['-c', 'protocol.file.allow=always', 'submodule', 'add', '-q', inner, 'sub']);
      await git(cur, ['commit', '-qm', `sub${i}`]);
      await git(cur, ['-c', 'protocol.file.allow=always', 'submodule', 'update', '-q', '--init']);
      cur = join(cur, 'sub');
    }
    await writeFile(join(cur, 'i.txt'), 'changed\n');
    assert.equal(await isClean(root), false, 'a change four levels down');
  } finally { await cleanup(); }
});
