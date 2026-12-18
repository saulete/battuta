import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, realpath, symlink, writeFile } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { dirname, join, resolve } from 'node:path';
import { repoOf, repoExcludes, readExcludesFileKey, globalExcludesPath, readSmall, MAX_EXCLUDES } from '../src/system/git-excludes.ts';
import { IgnoreChecker } from '../src/system/history.ts';
import { shPath, tempDir } from './helpers.ts';

/** What git ignores beyond .gitignore: info/exclude and the global excludes file, read as plain text. */
async function put(root: string, files: Record<string, string>) {
  for (const [p, data] of Object.entries(files)) { await mkdir(dirname(join(root, p)), { recursive: true }); await writeFile(join(root, p), data); }
}

/** A checker with a home of its own, its global config `cfg` (empty by default). */
async function checker(d: string, cfg = '') {
  const home = join(d, 'home');
  await mkdir(home, { recursive: true });
  const global = join(d, 'global.gitconfig');
  await writeFile(global, cfg);
  return { home, ic: new IgnoreChecker(join(d, 'hidden-git'), { ...process.env, HOME: home, XDG_CONFIG_HOME: join(home, '.config'), GIT_CONFIG_GLOBAL: global, GIT_CONFIG_NOSYSTEM: '1' }) };
}
const ask = async (ic: IgnoreChecker, root: string, rels: string[]) => [...((await ic.ignored(root, rels)) ?? new Set(['<git cannot tell>']))].sort();

test('a folder inside a repository: info/exclude applies as git applies it, from the repository\'s top', async () => {
  const t = await tempDir();
  try {
    const d = await realpath(t.dir);
    await put(d, {
      'repo/.git/HEAD': 'ref: refs/heads/main\n',
      // Anchored with a wildcard on the way, anchored elsewhere, at any depth, and the .gitignore above the folder.
      'repo/.git/info/exclude': '/s*/local.env\n/other/x.txt\nany.tmp\n',
      'repo/.gitignore': 'sub/from-top.txt\n',
      'repo/sub/local.env': 'x', 'repo/sub/x.txt': 'x', 'repo/sub/a/any.tmp': 'x', 'repo/sub/from-top.txt': 'x', 'repo/sub/keep.md': 'x',
    });
    const { ic } = await checker(d);
    assert.deepEqual(await ask(ic, join(d, 'repo', 'sub'), ['local.env', 'x.txt', 'a/any.tmp', 'from-top.txt', 'keep.md']), ['a/any.tmp', 'from-top.txt', 'local.env']);
  } finally { await t.cleanup(); }
});

test('a folder whose repository excludes the folder itself: nothing in it, and a negation cannot take a file back', async () => {
  const t = await tempDir();
  try {
    const d = await realpath(t.dir);
    await put(d, { 'repo/.git/HEAD': 'x\n', 'repo/.git/info/exclude': '/sub\n!/sub/keep.txt\n', 'repo/sub/keep.txt': 'x', 'repo/sub/b.txt': 'x' });
    const { ic } = await checker(d);
    assert.deepEqual(await ask(ic, join(d, 'repo', 'sub'), ['keep.txt', 'b.txt']), ['b.txt', 'keep.txt']);
  } finally { await t.cleanup(); }
});

test('the global excludes file is anchored at the repository\'s top, as in git', async () => {
  const t = await tempDir();
  try {
    const d = await realpath(t.dir);
    await put(d, { 'repo/.git/HEAD': 'x\n', 'repo/a/build/f.txt': 'x', 'repo/config/secret.yml': 'x', 'repo/config/ok.yml': 'x', 'mis-ignores': '/build\nconfig/secret.yml\n' });
    const { ic } = await checker(d, `[core]\n\texcludesFile = ${shPath(join(d, 'mis-ignores'))}\n`);
    assert.deepEqual(await ask(ic, join(d, 'repo', 'a'), ['build/f.txt']), [], '/build is the repository\'s, not a/build');
    assert.deepEqual(await ask(ic, join(d, 'repo', 'config'), ['secret.yml', 'ok.yml']), ['secret.yml']);
  } finally { await t.cleanup(); }
});

test('repoOf: a .git folder or a link to one, a worktree\'s .git file to a real git folder, nothing else', async () => {
  const t = await tempDir();
  try {
    const d = await realpath(t.dir);
    await put(d, {
      'main/.git/HEAD': 'x\n', 'main/.git/info/exclude': 'de-main.txt\n', 'main/.git/worktrees/w/HEAD': 'x\n', 'main/.git/worktrees/w/commondir': '../..\n',
      'w/.git': `gitdir: ${join(d, 'main/.git/worktrees/w')}\n`, 'main/sub/x.txt': '',
      'fake/.git': `gitdir: ${join(d, 'notes')}\n`, 'notes/info/exclude': 'anything\n',
      'linked-real/HEAD': 'x\n', 'linked-real/info/exclude': 'por-enlace.txt\n',
    });
    await mkdir(join(d, 'linked'));
    await symlink(join(d, 'linked-real'), join(d, 'linked', '.git'));
    assert.deepEqual(await repoOf(join(d, 'main', 'sub')), { top: join(d, 'main'), common: join(d, 'main', '.git') });
    assert.deepEqual(await repoOf(join(d, 'w')), { top: join(d, 'w'), common: join(d, 'main', '.git') });
    assert.deepEqual(await repoExcludes(join(d, 'w')), { top: join(d, 'w'), text: 'de-main.txt\n' }, 'a worktree reads its repository\'s info/exclude');
    assert.equal(await repoOf(join(d, 'fake')), null, 'a gitdir: to a folder that is not git is not followed');
    assert.deepEqual(await repoOf(join(d, 'linked')), { top: join(d, 'linked'), common: join(d, 'linked', '.git') });
    await mkdir(join(d, 'loose'));
    assert.equal(await repoOf(join(d, 'loose')), null);
  } finally { await t.cleanup(); }
});

test('readSmall: too big, a FIFO or a link (for a repository\'s file) is not read, and says so; a link is followed for the global file', async () => {
  const t = await tempDir();
  try {
    const d = await realpath(t.dir);
    await put(d, { big: `${'x'.repeat(MAX_EXCLUDES)}\nmore\n`, real: 'secret-ish\n' });
    await symlink(join(d, 'real'), join(d, 'link'));
    // Windows can make neither a FIFO nor a file name it can open as one: the rest is checked there.
    const fifo = process.platform !== 'win32';
    if (fifo) execFileSync('mkfifo', [join(d, 'fifo')]);
    const said: string[] = [];
    const unread = (path: string, why: string) => said.push(`${why}:${path.slice(d.length + 1)}`);
    assert.equal(await readSmall(join(d, 'big'), { unread }), null);
    if (fifo) assert.equal(await readSmall(join(d, 'fifo'), { unread }), null);
    assert.equal(await readSmall(join(d, 'link'), { unread }), null);
    assert.equal(await readSmall(join(d, 'missing'), { unread }), null);
    assert.deepEqual(said, [...(fifo ? ['too-big:big', 'not-a-file:fifo'] : ['too-big:big']), 'not-a-file:link']);
    assert.equal(await readSmall(join(d, 'link'), { follow: true, unread }), 'secret-ish\n');
  } finally { await t.cleanup(); }
});

test('an excludes file that cannot be read leaves the others in force', async () => {
  const t = await tempDir();
  try {
    const d = await realpath(t.dir);
    await put(d, { 'p/.git/HEAD': 'x\n', 'p/.git/info/exclude': `${'x'.repeat(MAX_EXCLUDES)}\nmore\n`, 'p/del-global.txt': 'x', 'p/b.txt': 'b' });
    const { home, ic } = await checker(d);
    await put(home, { '.config/git/ignore': 'del-global.txt\n' });
    assert.deepEqual(await ask(ic, join(d, 'p'), ['del-global.txt', 'b.txt']), ['del-global.txt']);
  } finally { await t.cleanup(); }
});

test('the excludes file cannot be made: git cannot tell, never a silent loss of the rules', async () => {
  const t = await tempDir();
  try {
    const d = await realpath(t.dir);
    await put(d, { 'p/.git/HEAD': 'x\n', 'p/.git/info/exclude': 'solo.txt\n', 'p/solo.txt': 'x' });
    const { ic } = await checker(d);
    assert.deepEqual(await ask(ic, join(d, 'p'), ['solo.txt']), ['solo.txt']);
    // Its place is taken by a file: the folder cannot be made.
    execFileSync('rm', ['-rf', join(d, 'hidden-git', 'battuta-excludes')]);
    await writeFile(join(d, 'hidden-git', 'battuta-excludes'), '');
    const fresh = new IgnoreChecker(join(d, 'hidden-git'), { ...process.env, HOME: join(d, 'home'), XDG_CONFIG_HOME: join(d, 'home', '.config'), GIT_CONFIG_GLOBAL: join(d, 'global.gitconfig'), GIT_CONFIG_NOSYSTEM: '1' });
    assert.equal(await fresh.ignored(join(d, 'p'), ['solo.txt']), null);
    assert.equal(await fresh.hasExtraRules(join(d, 'p')), true);
  } finally { await t.cleanup(); }
});

test('core.excludesFile from the global config, with its includes; unset, git\'s default place; relative, not followed', async () => {
  const t = await tempDir();
  try {
    const d = await realpath(t.dir);
    const home = join(d, 'home');
    await put(home, { 'extra.gitconfig': `[core]\n\texcludesFile = ~/mis-ignores\n` });
    const cfg = join(d, 'global.gitconfig');
    await writeFile(cfg, `[include]\n\tpath = ${shPath(join(home, 'extra.gitconfig'))}\n`);
    const env = { ...process.env, HOME: home, XDG_CONFIG_HOME: join(home, '.config'), GIT_CONFIG_GLOBAL: cfg, GIT_CONFIG_NOSYSTEM: '1' };
    // Git answers a path its own way (`C:/…` on Windows): compared as the system resolves both.
    assert.equal(resolve(String(await readExcludesFileKey(env))), resolve(join(home, 'mis-ignores')), 'followed through the include, ~ expanded');
    assert.equal(resolve(String(await globalExcludesPath(env))), resolve(join(home, 'mis-ignores')));
    await writeFile(cfg, '');
    assert.equal(await readExcludesFileKey(env), null);
    assert.equal(resolve(String(await globalExcludesPath(env))), resolve(join(home, '.config', 'git', 'ignore')));
    const said: string[] = [];
    assert.equal(await globalExcludesPath(env, async () => 'relativo', (p, why) => said.push(`${why}:${p}`)), null);
    assert.deepEqual(said, ['relative:relativo']);
  } finally { await t.cleanup(); }
});

test('the path from the top keeps odd names (a space, accents, a leading «:» where a name can have one) and a nested repository stands alone', async () => {
  const t = await tempDir();
  try {
    const d = await realpath(t.dir);
    // Windows cannot name a folder with «:»: there the odd name is the space and the accents.
    const odd = process.platform === 'win32' ? 'raro y ñ' : ':raro y ñ';
    await put(d, {
      'top/.git/HEAD': 'x\n', [`top/.git/info/exclude`]: `/${odd}/fuera.txt\n`, 'top/.gitignore': `vendor/lib/de-fuera.txt\n${odd}/otro.txt\n`,
      [`top/${odd}/fuera.txt`]: 'x', [`top/${odd}/otro.txt`]: 'x', [`top/${odd}/queda.txt`]: 'x',
      'top/vendor/lib/.git/HEAD': 'x\n', 'top/vendor/lib/.git/info/exclude': 'propio.txt\n', 'top/vendor/lib/de-fuera.txt': 'x', 'top/vendor/lib/propio.txt': 'x',
      // An empty .git is walked past, as git does.
      'top/hueco/.git/.keep': '', 'top/hueco/a.txt': 'x',
    });
    const { ic } = await checker(d);
    assert.deepEqual(await ask(ic, join(d, 'top', odd), ['fuera.txt', 'otro.txt', 'queda.txt']), ['fuera.txt', 'otro.txt']);
    assert.deepEqual(await ask(ic, join(d, 'top', 'vendor', 'lib'), ['de-fuera.txt', 'propio.txt']), ['propio.txt'], 'the outer repository\'s rules do not reach a nested one');
    assert.deepEqual(await repoOf(join(d, 'top', 'hueco')), { top: join(d, 'top'), common: join(d, 'top', '.git') });
  } finally { await t.cleanup(); }
});

test('a global config git cannot read: git cannot tell, never the default file instead', async () => {
  const t = await tempDir();
  try {
    const d = await realpath(t.dir);
    await put(d, { 'p/.git/HEAD': 'x\n', 'p/a.txt': 'x' });
    const { ic } = await checker(d, '[core\n\texcludesFile = /x\n');
    await assert.rejects(readExcludesFileKey({ ...process.env, HOME: join(d, 'home'), GIT_CONFIG_GLOBAL: join(d, 'global.gitconfig'), GIT_CONFIG_NOSYSTEM: '1' }));
    assert.equal(await ic.ignored(join(d, 'p'), ['a.txt']), null);
  } finally { await t.cleanup(); }
});
