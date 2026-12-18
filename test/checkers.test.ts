import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync, execFileSync } from 'node:child_process';
import { copyFile, mkdir, readFile, rm, writeFile, chmod, symlink } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { tempDir } from './helpers.ts';

/** The repo's checkers and hook (spec 9 and 9.2.11), run on throwaway folders, with no network. */
const SCRIPTS = resolve(import.meta.dirname, '..', 'scripts');
const HOOK = resolve(import.meta.dirname, '..', '.githooks', 'pre-commit');
const UNIX = process.platform === 'win32' ? 'the hook is run by hand with /bin/sh and a PATH made up for it' : false;

// Built at run time, so this file does not trip the check it tests.
const FAKE_KEY = ['sk', 'ant', 'api03', 'x'.repeat(40)].join('-');

/** git and npm without the user's own config: no global hooks path, signing or registry settings. */
async function isolatedEnv(dir: string): Promise<NodeJS.ProcessEnv> {
  const empty = join(dir, '.empty-config');
  await writeFile(empty, '');
  return {
    ...process.env,
    GIT_CONFIG_GLOBAL: empty, GIT_CONFIG_NOSYSTEM: '1',
    GIT_AUTHOR_NAME: 'Test', GIT_AUTHOR_EMAIL: 'test@example.com', GIT_COMMITTER_NAME: 'Test', GIT_COMMITTER_EMAIL: 'test@example.com',
    npm_config_userconfig: empty, npm_config_offline: 'true', npm_config_update_notifier: 'false', npm_config_fund: 'false',
  };
}

const run = (cmd: string, args: string[], cwd: string, env: NodeJS.ProcessEnv) =>
  spawnSync(cmd, args, { cwd, env, encoding: 'utf8' });

async function gitRepo(dir: string, env: NodeJS.ProcessEnv) {
  execFileSync('git', ['init', '-q', '-b', 'main', dir], { env });
}

/** A repo with the hook on, laid out as Battuta's: .githooks/pre-commit and scripts/check-secrets.ts. */
async function hookedRepo(dir: string, env: NodeJS.ProcessEnv) {
  await gitRepo(dir, env);
  await mkdir(join(dir, '.githooks'));
  await mkdir(join(dir, 'scripts'));
  await copyFile(HOOK, join(dir, '.githooks', 'pre-commit'));
  await chmod(join(dir, '.githooks', 'pre-commit'), 0o755);
  await copyFile(join(SCRIPTS, 'check-secrets.ts'), join(dir, 'scripts', 'check-secrets.ts'));
  run('git', ['config', 'core.hooksPath', '.githooks'], dir, env);
}

const secrets = (dir: string, env: NodeJS.ProcessEnv, ...args: string[]) => run(process.execPath, [join(SCRIPTS, 'check-secrets.ts'), ...args], dir, env);

test('check:secrets fails on a file that holds a key, says where and what to do, and passes on a clean one', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const env = await isolatedEnv(dir);
    await gitRepo(dir, env);
    await writeFile(join(dir, 'notes.md'), 'nothing to see\n');
    const clean = secrets(dir, env);
    assert.equal(clean.status, 0, clean.stderr);
    assert.match(clean.stdout, /clean/);

    // Untracked counts too: it is one `git add` away from a commit.
    await writeFile(join(dir, 'config.ts'), `// settings\nexport const key = '${FAKE_KEY}';\n`);
    const leak = secrets(dir, env);
    assert.equal(leak.status, 1);
    assert.match(leak.stderr, /config\.ts:2: Anthropic key/);
    assert.match(leak.stderr, /To fix: remove it/);
    assert.match(leak.stderr, /\.gitignore/);
    assert.match(leak.stderr, /secrets store or in environment variables/);

    // An ignored file is not the repo's.
    await writeFile(join(dir, '.gitignore'), 'config.ts\n');
    assert.equal(secrets(dir, env).status, 0);
  } finally { await cleanup(); }
});

test('check:secrets catches credentials in URLs, Bearer tokens and vendor tokens, and lets short or placeholder values through', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const env = await isolatedEnv(dir);
    await gitRepo(dir, env);
    // Built at run time, so this file does not trip the check it tests.
    const urlCred = ['https:', '', 'user:' + 'hunter22' + '@host.example', 'path'].join('/');
    const bearer = ['Bearer', 'a1b2c3d4e5f6g7h8i9j0.k_mn'].join(' ');
    const npmToken = ['npm', '_', 'A'.repeat(36)].join('');
    const hfToken = ['hf', '_', 'b'.repeat(30)].join('');
    const stripeKey = ['sk', '_live_', 'c'.repeat(20)].join('');
    await writeFile(join(dir, 'leaks.ts'), [urlCred, bearer, npmToken, hfToken, stripeKey].join('\n'));
    const leak = secrets(dir, env);
    assert.equal(leak.status, 1);
    assert.match(leak.stderr, /leaks\.ts:1: URL with password/);
    assert.match(leak.stderr, /leaks\.ts:2: Bearer token/);
    assert.match(leak.stderr, /leaks\.ts:3: npm token/);
    assert.match(leak.stderr, /leaks\.ts:4: Hugging Face token/);
    assert.match(leak.stderr, /leaks\.ts:5: Stripe live key/);

    await writeFile(join(dir, 'leaks.ts'), [
      'https://user:pw@host.example/path',
      'https://user:password@host.example/path',
      'Bearer short',
      'npm_short',
      'hf_short',
      'sk_test_' + 'a'.repeat(20),
    ].join('\n'));
    const clean = secrets(dir, env);
    assert.equal(clean.status, 0, clean.stderr);
  } finally { await cleanup(); }
});

test('check:secrets works on a folder that is not a git checkout (the public snapshot, a zip)', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const env = await isolatedEnv(dir);
    const plain = join(dir, 'snapshot');
    await mkdir(join(plain, 'src'), { recursive: true });
    await writeFile(join(plain, 'src', 'main.ts'), 'export const n = 1;\n');
    // What git would not list: installed or built folders are not read.
    await mkdir(join(plain, 'node_modules', 'x'), { recursive: true });
    await writeFile(join(plain, 'node_modules', 'x', 'index.js'), `const k = '${FAKE_KEY}';\n`);
    const clean = secrets(plain, env);
    assert.equal(clean.status, 0, clean.stderr);
    assert.match(clean.stdout, /1 files clean/);
    // A key in the folder is caught as in a checkout.
    await writeFile(join(plain, 'src', 'config.ts'), `export const key = '${FAKE_KEY}';\n`);
    const leak = secrets(plain, env);
    assert.equal(leak.status, 1);
    assert.match(leak.stderr, /src\/config\.ts:1: Anthropic key/);
  } finally { await cleanup(); }
});

test('check:secrets --staged looks at what is being committed, as it is in the index', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const env = await isolatedEnv(dir);
    await gitRepo(dir, env);
    await writeFile(join(dir, 'ok.ts'), 'export const n = 1;\n');
    run('git', ['add', 'ok.ts'], dir, env);

    // An untracked file with a key is not being committed: it does not block.
    await writeFile(join(dir, 'scratch.ts'), `export const key = '${FAKE_KEY}';\n`);
    const untracked = secrets(dir, env, '--staged');
    assert.equal(untracked.status, 0, untracked.stderr);
    assert.match(untracked.stdout, /1 staged files clean/);

    // Staged with a key, then edited out of the working tree: the commit would still carry it.
    await writeFile(join(dir, 'ok.ts'), `export const n = 1;\nexport const key = '${FAKE_KEY}';\n`);
    run('git', ['add', 'ok.ts'], dir, env);
    await writeFile(join(dir, 'ok.ts'), 'export const n = 1;\n');
    const staged = secrets(dir, env, '--staged');
    assert.equal(staged.status, 1);
    assert.match(staged.stderr, /ok\.ts:2: Anthropic key/);
    assert.doesNotMatch(staged.stderr, /scratch\.ts/);
    assert.match(staged.stderr, /false positive: git commit --no-verify \(the check before a push still looks for secrets\)/);

    // A rename is read under its new name.
    run('git', ['commit', '-q', '--no-verify', '-m', 'base'], dir, env);
    run('git', ['mv', 'ok.ts', 'moved.ts'], dir, env);
    const moved = secrets(dir, env, '--staged');
    assert.equal(moved.status, 1);
    assert.match(moved.stderr, /moved\.ts:2: Anthropic key/);
  } finally { await cleanup(); }
});

test('check:secrets --staged reads a symlink that became a file holding a key (a type change)', { skip: process.platform === 'win32' ? 'symlinks need extra rights on Windows' : false }, async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const env = await isolatedEnv(dir);
    await gitRepo(dir, env);
    await writeFile(join(dir, 'target.txt'), 'plain\n');
    await symlink('target.txt', join(dir, 'link'));
    run('git', ['add', '-A'], dir, env);
    run('git', ['commit', '-q', '--no-verify', '-m', 'base'], dir, env);
    await rm(join(dir, 'link'));
    await writeFile(join(dir, 'link'), `export const key = '${FAKE_KEY}';\n`);
    run('git', ['add', 'link'], dir, env);
    assert.match(run('git', ['diff', '--cached', '--name-status'], dir, env).stdout, /^T\s+link/m);
    const r = secrets(dir, env, '--staged');
    assert.equal(r.status, 1);
    assert.match(r.stderr, /link:1: Anthropic key/);
  } finally { await cleanup(); }
});

test('check:licenses fails on a production dependency with a licence outside the list', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const env = await isolatedEnv(dir);
    const pkg = async (name: string, license: string) => {
      await mkdir(join(dir, 'node_modules', name), { recursive: true });
      await writeFile(join(dir, 'node_modules', name, 'package.json'), JSON.stringify({ name, version: '1.0.0', license }));
    };
    await pkg('fine-dep', 'MIT');
    await pkg('dual-dep', '(GPL-3.0 OR Apache-2.0)');
    const manifest = (deps: string[]) => writeFile(join(dir, 'package.json'), JSON.stringify({
      name: 'fixture', version: '1.0.0', private: true, dependencies: Object.fromEntries(deps.map((d) => [d, '1.0.0'])),
    }));

    await manifest(['fine-dep', 'dual-dep']);
    const ok = run(process.execPath, [join(SCRIPTS, 'check-licenses.ts')], dir, env);
    assert.equal(ok.status, 0, ok.stderr);
    assert.match(ok.stdout, /2 production packages allowed/);

    await pkg('copyleft-dep', 'GPL-3.0');
    await manifest(['fine-dep', 'dual-dep', 'copyleft-dep']);
    const bad = run(process.execPath, [join(SCRIPTS, 'check-licenses.ts')], dir, env);
    assert.equal(bad.status, 1);
    assert.match(bad.stderr, /copyleft-dep: GPL-3\.0/);
    assert.doesNotMatch(bad.stderr, /fine-dep|dual-dep/);
  } finally { await cleanup(); }
});

test('check:licenses reads the node_modules Node uses from a folder above, only with the same lock', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const env = await isolatedEnv(dir);
    // The outer copy has its packages installed; the worktree inside it has none of its own.
    const outer = join(dir, 'outer');
    const inner = join(outer, '.battuta-worktrees', 'wt');
    await mkdir(inner, { recursive: true });
    const deps = { 'fine-dep': '1.0.0', 'copyleft-dep': '1.0.0' };
    for (const [name, license] of [['fine-dep', 'MIT'], ['copyleft-dep', 'GPL-3.0']] as const) {
      await mkdir(join(outer, 'node_modules', name), { recursive: true });
      await writeFile(join(outer, 'node_modules', name, 'package.json'), JSON.stringify({ name, version: '1.0.0', license }));
    }
    const manifest = JSON.stringify({ name: 'fixture', version: '1.0.0', private: true, dependencies: deps });
    const lock = JSON.stringify({
      name: 'fixture', version: '1.0.0', lockfileVersion: 3, requires: true,
      packages: {
        '': { name: 'fixture', version: '1.0.0', dependencies: deps },
        'node_modules/fine-dep': { version: '1.0.0', license: 'MIT' },
        'node_modules/copyleft-dep': { version: '1.0.0', license: 'GPL-3.0' },
      },
    }, null, 2);
    for (const at of [outer, inner]) {
      await writeFile(join(at, 'package.json'), manifest);
      await writeFile(join(at, 'package-lock.json'), lock);
    }
    const licenses = () => run(process.execPath, [join(SCRIPTS, 'check-licenses.ts')], inner, env);

    // Same lock: the tree above is read, and what it holds is judged as if it were here.
    const same = licenses();
    assert.equal(same.status, 1, same.stdout);
    assert.match(same.stderr, /copyleft-dep: GPL-3\.0/);
    assert.doesNotMatch(same.stderr, /missing/);

    // Another lock: that tree is not this copy's, so it fails in one clear line instead of judging it.
    await writeFile(join(inner, 'package-lock.json'), lock.replace('"requires": true', '"requires": false'));
    const other = licenses();
    assert.equal(other.status, 1);
    assert.match(other.stderr, /package-lock\.json/);
    assert.match(other.stderr, /npm ci/);
    assert.doesNotMatch(other.stderr, /copyleft-dep|missing/);
  } finally { await cleanup(); }
});

test('setup-hooks turns the hook on in its own checkout, and leaves other setups alone', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const env = await isolatedEnv(dir);
    const setup = (cwd: string) => run(process.execPath, [join(SCRIPTS, 'setup-hooks.ts')], cwd, env);
    const hooksPath = (cwd: string) => run('git', ['config', '--get', 'core.hooksPath'], cwd, env).stdout.trim();
    const withHook = async (at: string) => { await mkdir(join(at, '.githooks'), { recursive: true }); await copyFile(HOOK, join(at, '.githooks', 'pre-commit')); };

    // Not a git checkout (a container, an unpacked tarball): nothing to do, and no failure.
    const plain = join(dir, 'plain');
    await withHook(plain);
    const p = setup(plain);
    assert.equal(p.status, 0);
    assert.match(p.stdout, /not a git checkout/);

    const repo = join(dir, 'repo');
    await withHook(repo);
    await gitRepo(repo, env);
    const first = setup(repo);
    assert.equal(first.status, 0);
    assert.equal(hooksPath(repo), '.githooks');
    assert.match(first.stdout, /for every worktree of this repo/);
    assert.match(first.stdout, /off: git config --unset core\.hooksPath/);
    assert.doesNotMatch(first.stdout, /no longer runs/, 'git\'s .sample files are not hooks');
    assert.match(setup(repo).stdout, /already on/);

    // Hooks of one's own in .git/hooks stop running: it says which.
    await writeFile(join(repo, '.git', 'hooks', 'commit-msg'), '#!/bin/sh\n');
    assert.match(setup(repo).stdout, /no longer runs these in \.git\/hooks: commit-msg/);

    // A folder inside another repo is not this repo: its config stays as it was.
    const inner = join(repo, 'vendor', 'battuta');
    await withHook(inner);
    run('git', ['config', '--unset', 'core.hooksPath'], repo, env);
    assert.match(setup(inner).stdout, /inside another repo/);
    assert.equal(hooksPath(repo), '');

    // Someone else's hooks path is the user's choice.
    run('git', ['config', 'core.hooksPath', 'my-hooks'], repo, env);
    assert.match(setup(repo).stdout, /core\.hooksPath is my-hooks/);
    assert.equal(hooksPath(repo), 'my-hooks');
  } finally { await cleanup(); }
});

test('the pre-commit hook stops a commit with a key in the index, and lets a clean one through', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const env = await isolatedEnv(dir);
    await hookedRepo(dir, env);
    const commit = () => run('git', ['commit', '-q', '-m', 'test'], dir, env);
    const head = () => run('git', ['rev-parse', '--verify', '-q', 'HEAD'], dir, env).status === 0;

    await writeFile(join(dir, 'leak.ts'), `export const key = '${FAKE_KEY}';\n`);
    run('git', ['add', '-A'], dir, env);
    // Taken out of the working tree after staging: what would be committed still has it.
    await writeFile(join(dir, 'leak.ts'), 'export const key = process.env.KEY;\n');
    const stopped = commit();
    assert.notEqual(stopped.status, 0);
    assert.match(stopped.stderr, /leak\.ts:1: Anthropic key/);
    assert.match(stopped.stderr, /git commit --no-verify/);
    assert.equal(head(), false, 'nothing was committed');

    // A key in a file nobody is committing does not block.
    run('git', ['add', '-A'], dir, env);
    await writeFile(join(dir, 'scratch.ts'), `export const key = '${FAKE_KEY}';\n`);
    const through = commit();
    assert.equal(through.status, 0, through.stderr);
    assert.equal(head(), true);
  } finally { await cleanup(); }
});

test('without a usable node the hook stops the commit and says how to fix it', { skip: UNIX }, async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const env = await isolatedEnv(dir);
    await hookedRepo(dir, env);
    const hook = (path: string) => run('/bin/sh', [join('.githooks', 'pre-commit')], dir, { ...env, PATH: path });

    const none = join(dir, 'no-bin');
    await mkdir(none);
    const missing = hook(none);
    assert.equal(missing.status, 1);
    assert.match(missing.stderr, /node is not on the PATH/);
    assert.match(missing.stderr, /launchctl setenv PATH/);
    assert.match(missing.stderr, /--no-verify \(the check before a push still looks for secrets\)/);

    const old = join(dir, 'old-bin');
    await mkdir(old);
    await writeFile(join(old, 'node'), '#!/bin/sh\nif [ "$1" = "--version" ]; then echo v20.11.0; else echo 20; fi\n');
    await chmod(join(old, 'node'), 0o755);
    const tooOld = hook(old);
    assert.equal(tooOld.status, 1);
    assert.match(tooOld.stderr, /v20\.11\.0\) is too old/);
    assert.match(tooOld.stderr, /Node 24/);

    // A node that is there but does not run is not «too old»; still stopped.
    const broken = join(dir, 'broken-bin');
    await mkdir(broken);
    await writeFile(join(broken, 'node'), '#!/bin/sh\nexit 127\n');
    await chmod(join(broken, 'node'), 0o755);
    const fails = hook(broken);
    assert.equal(fails.status, 1);
    assert.match(fails.stderr, /failed to run/);
    assert.doesNotMatch(fails.stderr, /too old/);
  } finally { await cleanup(); }
});

test('pre-push runs check.ts --pre-push (the quick check, or the whole one with BATTUTA_CHECK_FULL=1), stops the push when it fails, and skips a push that only deletes', { skip: UNIX }, async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const env = await isolatedEnv(dir);
    await gitRepo(dir, env);
    // A stand-in npm: it notes what it was asked and fails `check` when told to.
    const bin = join(dir, 'fake-bin');
    await mkdir(bin);
    await writeFile(join(bin, 'npm'), '#!/bin/sh\necho "$*" >> "$CALLS"\necho "GIT_DIR=${GIT_DIR:-unset} GIT_INDEX_FILE=${GIT_INDEX_FILE:-unset}" >> "$CALLS.env"\n[ "$3" = check ] && exit "${CHECK_EXIT:-0}"\nexit 0\n');
    await chmod(join(bin, 'npm'), 0o755);
    const calls = join(dir, 'calls.txt');
    const PRE_PUSH = resolve(import.meta.dirname, '..', '.githooks', 'pre-push');
    const sha = 'a'.repeat(40);
    const zero = '0'.repeat(40);
    const push = (input: string, extra: NodeJS.ProcessEnv = {}, path = `${bin}:${process.env.PATH}`) =>
      spawnSync('/bin/sh', [PRE_PUSH], { cwd: dir, env: { ...env, PATH: path, CALLS: calls, ...extra }, input, encoding: 'utf8' });
    const asked = () => readFile(calls, 'utf8').catch(() => '');

    const deleting = push(`(delete) ${zero} refs/heads/old ${sha}\n(delete) ${'0'.repeat(64)} refs/heads/older ${sha}\n`);
    assert.equal(deleting.status, 0, deleting.stderr);
    assert.equal(await asked(), '', 'a push that only deletes runs nothing, with SHA-1 or SHA-256 ids');

    // From a worktree git sets GIT_DIR for the hook: the checks must not inherit it, or the tests'
    // throwaway repositories would be this one.
    const ok = push(`refs/heads/main ${sha} refs/heads/main ${zero}\n`, { GIT_DIR: join(dir, '.git'), GIT_INDEX_FILE: join(dir, '.git', 'index') });
    assert.equal(ok.status, 0, ok.stderr);
    assert.deepEqual([...new Set((await readFile(`${calls}.env`, 'utf8')).trim().split('\n'))], ['GIT_DIR=unset GIT_INDEX_FILE=unset'], 'the checks run without git’s repository variables');
    assert.match(ok.stderr, /pushing what is not checked out \( refs\/heads\/main \)/, 'a sha that is not HEAD is said out loud');
    assert.deepEqual((await asked()).trim().split('\n'), ['run --silent check -- --pre-push'], 'one call: check.ts decides what runs');

    const red = push(`refs/heads/main ${sha} refs/heads/main ${zero}\n`, { CHECK_EXIT: '1' });
    assert.equal(red.status, 1);
    assert.match(red.stderr, /the checks failed; the push is stopped/);
    assert.match(red.stderr, /--no-verify \(the whole check still runs: daily on main, and in the CI when it runs\)/);

    // Without npm it stops rather than let an unchecked push through.
    const gitOnly = join(dir, 'git-only');
    await mkdir(gitOnly);
    await symlink(execFileSync('/bin/sh', ['-c', 'command -v git'], { encoding: 'utf8' }).trim(), join(gitOnly, 'git'));
    const noNpm = push(`refs/heads/main ${sha} refs/heads/main ${zero}\n`, {}, `${gitOnly}:/usr/bin:/bin`);
    assert.equal(noNpm.status, 1);
    assert.match(noNpm.stderr, /npm is not on the PATH/);
  } finally { await cleanup(); }
});

test('pre-push: a run left out still comes after what the hook says first (changes not committed, refs not checked out)', { skip: UNIX }, async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const env = await isolatedEnv(dir);
    const repo = join(dir, 'repo');
    await gitRepo(repo, env);
    await writeFile(join(repo, 'a.txt'), 'a\n');
    execFileSync('git', ['add', '-A'], { cwd: repo, env });
    execFileSync('git', ['commit', '-q', '-m', 'one'], { cwd: repo, env });
    const head = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: repo, env, encoding: 'utf8' }).trim();
    // A stand-in npm, outside the repository: `check --pre-push` says the run is left out.
    const bin = join(dir, 'fake-bin');
    await mkdir(bin);
    await writeFile(join(bin, 'npm'), '#!/bin/sh\necho "$*" >> "$CALLS"\necho "check: npm run check already passed on this very tree" >&2\nexit 0\n');
    await chmod(join(bin, 'npm'), 0o755);
    const calls = join(dir, 'calls.txt');
    const PRE_PUSH = resolve(import.meta.dirname, '..', '.githooks', 'pre-push');
    const push = (sha: string) => spawnSync('/bin/sh', [PRE_PUSH], { cwd: repo, env: { ...env, PATH: `${bin}:${process.env.PATH}`, CALLS: calls }, input: `refs/heads/main ${sha} refs/heads/main ${'0'.repeat(40)}\n`, encoding: 'utf8' });
    const order = (stderr: string, first: RegExp) => {
      const a = stderr.search(first);
      const b = stderr.search(/already passed/);
      assert.ok(a >= 0 && b > a, `«${first.source}» before the run is left out:\n${stderr}`);
    };

    const clean = push(head);
    assert.equal(clean.status, 0, clean.stderr);
    assert.doesNotMatch(clean.stderr, /uncommitted|not checked out/, 'clean and checked out: nothing to say');
    assert.match(clean.stderr, /already passed/);
    assert.deepEqual((await readFile(calls, 'utf8')).trim().split('\n'), ['run --silent check -- --pre-push'], 'one call: check decides');

    order(push('b'.repeat(40)).stderr, /pushing what is not checked out \( refs\/heads\/main \)/);
    await writeFile(join(repo, 'new.txt'), 'x\n');
    order(push(head).stderr, /there are uncommitted changes/);
  } finally { await cleanup(); }
});
