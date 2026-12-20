import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, realpath, rm, stat, symlink, writeFile, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { ensureTmpDir, TMP_DIR } from '../src/system/tmp-dir.ts';

/**
 * The session's scratch folder: created inside the project and kept out of git through
 * the repo's own exclude file, never the user's .gitignore. Made-up folders only.
 */
const fresh = () => mkdtemp(join(tmpdir(), 'battuta-tmp-'));

test('the folder is created, and git ignores it through .git/info/exclude only once', async () => {
  const dir = await fresh();
  await mkdir(join(dir, '.git', 'info'), { recursive: true });
  await ensureTmpDir(dir);
  assert.ok((await stat(join(dir, TMP_DIR))).isDirectory());
  const exclude = await readFile(join(dir, '.git', 'info', 'exclude'), 'utf8');
  assert.equal(exclude, `${TMP_DIR}/\n`);
  // Again: no second line, and what the user had stays.
  await writeFile(join(dir, '.git', 'info', 'exclude'), `algo.txt\n${TMP_DIR}/\n`);
  await ensureTmpDir(dir);
  assert.equal(await readFile(join(dir, '.git', 'info', 'exclude'), 'utf8'), `algo.txt\n${TMP_DIR}/\n`);
  // The user's .gitignore is not touched.
  assert.equal(await readFile(join(dir, '.gitignore'), 'utf8').catch(() => null), null);
});

test('without a repo it still makes the folder, and nothing fails', async () => {
  const dir = await fresh();
  await ensureTmpDir(dir);
  assert.ok((await stat(join(dir, TMP_DIR))).isDirectory());
  assert.equal(await readFile(join(dir, '.git', 'info', 'exclude'), 'utf8').catch(() => null), null);
});

/** A real repository with one commit (git's own layout, not a made-up one). */
const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'init.defaultBranch=main', ...args], { cwd, stdio: 'pipe' }).toString();
async function repoWithCommit(): Promise<string> {
  const repo = await realpath(await fresh());
  git(repo, 'init', '-q');
  await writeFile(join(repo, 'a.txt'), 'a');
  git(repo, 'add', '.');
  git(repo, 'commit', '-qm', 'one');
  return repo;
}
const excludeOf = (gitDir: string) => readFile(join(gitDir, 'info', 'exclude'), 'utf8').catch(() => null);

test('a worktree: the exclude written is the repo’s, found through the .git file and its commondir', async () => {
  const repo = await repoWithCommit();
  const wt = join(await realpath(await fresh()), 'wt1');
  git(repo, 'worktree', 'add', '-q', wt);
  await ensureTmpDir(wt);
  assert.ok((await stat(join(wt, TMP_DIR))).isDirectory());
  assert.match((await excludeOf(join(repo, '.git')))!, new RegExp(`^${TMP_DIR}/$`, 'm'), 'the repo excludes it, so a worktree stays clean');
});

test('a submodule: the exclude written is its own git folder’s, inside the repo that holds it', async () => {
  const sub = await repoWithCommit();
  const repo = await repoWithCommit();
  git(repo, '-c', 'protocol.file.allow=always', 'submodule', 'add', '-q', sub, 'mod');
  await ensureTmpDir(join(repo, 'mod'));
  assert.match((await excludeOf(join(repo, '.git', 'modules', 'mod')))!, new RegExp(`^${TMP_DIR}/$`, 'm'));
});

test('a .git file pointing anywhere else never gets that folder written to (SEC-12)', async () => {
  // A folder that only looks like a git folder.
  const elsewhere = await fresh();
  await mkdir(join(elsewhere, 'info'), { recursive: true });
  const one = await fresh();
  await writeFile(join(one, '.git'), `gitdir: ${elsewhere}\n`);
  await ensureTmpDir(one);
  assert.ok((await stat(join(one, TMP_DIR))).isDirectory(), 'the folder still works');
  assert.equal(await excludeOf(elsewhere), null);
  // Another real repository, which does not know this folder.
  const other = await repoWithCommit();
  const two = await fresh();
  await writeFile(join(two, '.git'), `gitdir: ${join(other, '.git')}\n`);
  await ensureTmpDir(two);
  // A real repository comes with its own commented exclude file: it must not gain the line.
  assert.doesNotMatch((await excludeOf(join(other, '.git'))) ?? '', new RegExp(TMP_DIR));
  // A real worktree's git folder, claimed by a folder that is not that worktree.
  const repo = await repoWithCommit();
  const wt = join(await realpath(await fresh()), 'wt2');
  git(repo, 'worktree', 'add', '-q', wt);
  const impostor = await fresh();
  await writeFile(join(impostor, '.git'), `gitdir: ${join(repo, '.git', 'worktrees', 'wt2')}\n`);
  await ensureTmpDir(impostor);
  assert.doesNotMatch((await excludeOf(join(repo, '.git'))) ?? '', new RegExp(TMP_DIR));
});

test('an exclude file that is a link is never written through', { skip: process.platform === 'win32' && 'symbolic links need a privilege on Windows' }, async () => {
  const repo = await repoWithCommit();
  const target = join(await fresh(), 'target.txt');
  await writeFile(target, 'keep\n');
  await rm(join(repo, '.git', 'info', 'exclude'), { force: true });
  await symlink(target, join(repo, '.git', 'info', 'exclude'));
  await ensureTmpDir(repo);
  assert.equal(await readFile(target, 'utf8'), 'keep\n');
});

test('a folder that is no longer there is not brought back empty', async () => {
  const gone = join(await fresh(), 'worktree-removed');
  await ensureTmpDir(gone);
  assert.equal(await stat(gone).catch(() => null), null);
});
