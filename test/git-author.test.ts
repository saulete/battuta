import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import * as g from '../src/system/git-ops.ts';
import { hasAuthor } from '../src/system/git-ops.ts';
import * as wt from '../src/system/worktrees.ts';
import { authorFromConfigOnly, globalConfigKept } from '../src/system/git-author.ts';
import { tempDir } from './helpers.ts';

/**
 * A commit is never signed with an identity git made up (the account's name and the computer's name,
 * `name <user@host.local>`): Battuta's own commits and merges, and its sessions' commits, take the
 * author only from git's config (or the GIT_AUTHOR_* variables), never a guess.
 */

const IDENTITY_VARS = ['GIT_AUTHOR_NAME', 'GIT_AUTHOR_EMAIL', 'GIT_COMMITTER_NAME', 'GIT_COMMITTER_EMAIL', 'EMAIL', 'HOME', 'XDG_CONFIG_HOME', 'GIT_CONFIG_NOSYSTEM', 'GIT_CONFIG_GLOBAL'];

/** A person with no git author: an empty home, no system config, and an `EMAIL` git would take as the author's. */
async function withoutAuthor<T>(home: string, fn: () => Promise<T>): Promise<T> {
  const saved = Object.fromEntries(IDENTITY_VARS.map((k) => [k, process.env[k]]));
  for (const k of IDENTITY_VARS) delete process.env[k];
  Object.assign(process.env, { HOME: home, XDG_CONFIG_HOME: join(home, '.config'), GIT_CONFIG_NOSYSTEM: '1', EMAIL: 'guessed@example.invalid' });
  // A name in the variables, as some setups have: git would sign with it and the guessed email.
  process.env.GIT_AUTHOR_NAME = process.env.GIT_COMMITTER_NAME = 't';
  try { return await fn(); } finally {
    for (const [k, v] of Object.entries(saved)) if (v === undefined) delete process.env[k]; else process.env[k] = v;
  }
}

const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-c', 'user.email=t@e.st', '-c', 'user.name=t', ...args], { cwd, env: { ...process.env, GIT_CONFIG_NOSYSTEM: '1' } }).toString().trim();
const count = (repo: string) => Number(execFileSync('git', ['rev-list', '--count', '--all'], { cwd: repo }).toString().trim());

test('authorFromConfigOnly adds user.useConfigOnly after what the variables already hold, never over it', () => {
  assert.deepEqual(authorFromConfigOnly({ PATH: '/bin' }), { PATH: '/bin', GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'user.useConfigOnly', GIT_CONFIG_VALUE_0: 'true' });
  const had = { GIT_CONFIG_COUNT: '2', GIT_CONFIG_KEY_0: 'core.editor', GIT_CONFIG_VALUE_0: 'vi', GIT_CONFIG_KEY_1: 'safe.directory', GIT_CONFIG_VALUE_1: '/w' };
  assert.deepEqual(authorFromConfigOnly(had), { ...had, GIT_CONFIG_COUNT: '3', GIT_CONFIG_KEY_2: 'user.useConfigOnly', GIT_CONFIG_VALUE_2: 'true' });
  assert.equal(authorFromConfigOnly<Record<string, string>>({ GIT_CONFIG_COUNT: ' 1', GIT_CONFIG_KEY_0: 'a.b', GIT_CONFIG_VALUE_0: 'c' }).GIT_CONFIG_KEY_1, 'user.useConfigOnly', 'spaces before the count, as git takes them');
  // A count git cannot read already stops every git call: it is left exactly as it was.
  for (const bad of ['x', '-1', '1.5', '']) assert.deepEqual(authorFromConfigOnly({ GIT_CONFIG_COUNT: bad }), { GIT_CONFIG_COUNT: bad }, bad);
  // The input is not changed.
  const env = { A: '1' };
  authorFromConfigOnly(env);
  assert.deepEqual(env, { A: '1' });
});

test('globalConfigKept: an author in ~/.config/git/config still counts for an assistant with its own XDG_CONFIG_HOME', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const home = join(dir, 'home');
    const xdgFile = join(home, '.config', 'git', 'config');
    await mkdir(join(home, '.config', 'git'), { recursive: true });
    assert.deepEqual(await globalConfigKept({ HOME: home }), {}, 'no global config at all: nothing to name');
    await writeFile(xdgFile, '[user]\n\tname = Ana\n\temail = ana@example.invalid\n');
    assert.deepEqual(await globalConfigKept({ HOME: home }), { GIT_CONFIG_GLOBAL: xdgFile });
    assert.deepEqual(await globalConfigKept({ HOME: home, XDG_CONFIG_HOME: 'relative' }), { GIT_CONFIG_GLOBAL: xdgFile }, 'a relative XDG_CONFIG_HOME is not git\'s');
    assert.deepEqual(await globalConfigKept({ HOME: home, GIT_CONFIG_GLOBAL: '/their/own' }), { GIT_CONFIG_GLOBAL: '/their/own' });
    // With the moved XDG folder and the kept file, git knows the author without guessing.
    const repo = join(dir, 'r');
    execFileSync('git', ['init', '-q', repo]);
    const env: Record<string, string> = {};
    for (const [k, v] of Object.entries(process.env)) if (v !== undefined && !/^GIT_/i.test(k)) env[k] = v;
    Object.assign(env, { HOME: home, XDG_CONFIG_HOME: join(dir, 'assistant-config'), GIT_CONFIG_NOSYSTEM: '1' });
    delete env.EMAIL;
    const ident = (e: Record<string, string>) => { try { return execFileSync('git', ['var', 'GIT_AUTHOR_IDENT'], { cwd: repo, env: e, stdio: 'pipe' }).toString(); } catch { return null; } };
    assert.equal(ident(authorFromConfigOnly(env)), null, 'the moved XDG folder hides it');
    assert.match(ident(authorFromConfigOnly({ ...env, ...(await globalConfigKept({ HOME: home })) })) ?? '', /^Ana <ana@example\.invalid>/);
    // A ~/.gitconfig is read anyway: nothing named, so it stays git's own order.
    await writeFile(join(home, '.gitconfig'), '[user]\n\temail = other@example.invalid\n');
    assert.deepEqual(await globalConfigKept({ HOME: home }), {});
  } finally { await cleanup(); }
});

test('without an author, a session\'s own git commit fails instead of signing with a guessed identity', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const repo = join(dir, 'r');
    execFileSync('git', ['init', '-q', '-b', 'main', repo]);
    await writeFile(join(repo, 'a.txt'), '1\n');
    // The whole environment first (Windows's git needs SYSTEMROOT and the rest), then no author in it.
    const env: Record<string, string> = {};
    for (const [k, v] of Object.entries(process.env)) if (v !== undefined && !/^GIT_/i.test(k)) env[k] = v;
    Object.assign(env, { HOME: join(dir, 'home'), XDG_CONFIG_HOME: join(dir, 'home', '.config'), GIT_CONFIG_NOSYSTEM: '1', EMAIL: 'guessed@example.invalid', GIT_AUTHOR_NAME: 't', GIT_COMMITTER_NAME: 't' });
    await mkdir(env.HOME!, { recursive: true });
    execFileSync('git', ['add', 'a.txt'], { cwd: repo, env });
    // As git does on its own: the guess goes through.
    execFileSync('git', ['commit', '-q', '-m', 'guessed'], { cwd: repo, env });
    assert.equal(execFileSync('git', ['log', '-1', '--format=%ae'], { cwd: repo, env }).toString().trim(), 'guessed@example.invalid');
    // With the session's environment: refused, nothing written.
    await writeFile(join(repo, 'a.txt'), '2\n');
    execFileSync('git', ['add', 'a.txt'], { cwd: repo, env });
    assert.throws(() => execFileSync('git', ['commit', '-q', '-m', 'no'], { cwd: repo, env: authorFromConfigOnly(env), stdio: 'pipe' }));
    assert.equal(count(repo), 1);
    // The repository's own author is config: it signs with it.
    execFileSync('git', ['config', 'user.email', 'own@example.com'], { cwd: repo, env });
    execFileSync('git', ['commit', '-q', '-m', 'own'], { cwd: repo, env: authorFromConfigOnly(env) });
    assert.equal(execFileSync('git', ['log', '-1', '--format=%ae'], { cwd: repo, env }).toString().trim(), 'own@example.com');
  } finally { await cleanup(); }
});

test('«Hacer el commit» without an author: refused as no-identity, nothing committed; the repository\'s own author counts', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const repo = join(dir, 'r');
    const home = join(dir, 'home');
    await mkdir(home, { recursive: true });
    execFileSync('git', ['init', '-q', '-b', 'main', repo]);
    await writeFile(join(repo, 'a.txt'), '1\n');
    git(repo, 'add', 'a.txt');
    git(repo, 'commit', '-q', '-m', 'first');
    await withoutAuthor(home, async () => {
      assert.equal(await hasAuthor(repo), false);
      await writeFile(join(repo, 'a.txt'), '2\n');
      assert.equal((await g.stage(repo, ['a.txt'])).ok, true);
      const r = await g.commit(repo, 'second');
      assert.deepEqual([r.ok, r.err], [false, 'no-identity']);
      assert.equal(count(repo), 1, 'no commit was made');
      execFileSync('git', ['config', 'user.email', 'own@example.com'], { cwd: repo });
      assert.equal(await hasAuthor(repo), true);
      assert.equal((await g.commit(repo, 'second')).ok, true);
      assert.equal(execFileSync('git', ['log', '-1', '--format=%ae'], { cwd: repo }).toString().trim(), 'own@example.com');
    });
  } finally { await cleanup(); }
});

test('«Juntar con main» that needs a merge commit, without an author: refused as no-identity, main left as it was', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const repo = join(dir, 'r');
    const home = join(dir, 'home');
    await mkdir(home, { recursive: true });
    execFileSync('git', ['init', '-q', '-b', 'main', repo]);
    await writeFile(join(repo, 'a.txt'), '1\n');
    git(repo, 'add', '-A'); git(repo, 'commit', '-q', '-m', 'first');
    git(repo, 'switch', '-q', '-c', 'feat');
    await writeFile(join(repo, 'b.txt'), 'b\n');
    git(repo, 'add', '-A'); git(repo, 'commit', '-q', '-m', 'feat');
    git(repo, 'switch', '-q', 'main');
    await writeFile(join(repo, 'c.txt'), 'c\n');
    git(repo, 'add', '-A'); git(repo, 'commit', '-q', '-m', 'main moves');
    const head = git(repo, 'rev-parse', 'HEAD');
    await withoutAuthor(home, async () => {
      const r = await wt.mergeInto(repo, 'feat');
      assert.deepEqual([r.ok, r.err], [false, 'no-identity']);
    });
    assert.equal(git(repo, 'rev-parse', 'HEAD'), head, 'main did not move');
    assert.equal(git(repo, 'status', '--porcelain'), '', 'no merge left half done');
    assert.throws(() => execFileSync('git', ['rev-parse', '-q', '--verify', 'MERGE_HEAD'], { cwd: repo, stdio: 'pipe' }));
  } finally { await cleanup(); }
});

test('a fast-forward needs no author, and a merge failing for another reason keeps its own reason', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const repo = join(dir, 'r');
    const home = join(dir, 'home');
    await mkdir(home, { recursive: true });
    execFileSync('git', ['init', '-q', '-b', 'main', repo]);
    await writeFile(join(repo, 'a.txt'), '1\n');
    git(repo, 'add', '-A'); git(repo, 'commit', '-q', '-m', 'first');
    git(repo, 'switch', '-q', '-c', 'feat');
    await writeFile(join(repo, 'a.txt'), 'feat\n');
    git(repo, 'add', '-A'); git(repo, 'commit', '-q', '-m', 'feat');
    git(repo, 'switch', '-q', 'main');
    // Unsaved work in main on the file the branch changes: git refuses, and says why. With an
    // author given, so the identity is not the reason it is refused (that is checked first).
    await writeFile(join(repo, 'a.txt'), 'unsaved\n');
    const savedAuthor = { GIT_AUTHOR_NAME: process.env.GIT_AUTHOR_NAME, GIT_AUTHOR_EMAIL: process.env.GIT_AUTHOR_EMAIL, GIT_COMMITTER_NAME: process.env.GIT_COMMITTER_NAME, GIT_COMMITTER_EMAIL: process.env.GIT_COMMITTER_EMAIL };
    Object.assign(process.env, { GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@e.st', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@e.st' });
    let blocked: { ok: boolean; err: string };
    try { blocked = await wt.mergeInto(repo, 'feat'); } finally {
      for (const [k, v] of Object.entries(savedAuthor)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
    }
    assert.equal(blocked.ok, false);
    assert.notEqual(blocked.err, 'no-identity', 'the real reason, not the author');
    git(repo, 'checkout', '--', 'a.txt');
    // Without the unsaved work: a fast-forward, no author needed.
    const ff = await withoutAuthor(home, () => wt.mergeInto(repo, 'feat'));
    assert.equal(ff.ok, true);
    assert.equal(git(repo, 'rev-parse', 'HEAD'), git(repo, 'rev-parse', 'feat'));
  } finally { await cleanup(); }
});
