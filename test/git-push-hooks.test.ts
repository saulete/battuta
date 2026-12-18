import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { readFile, writeFile } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import * as g from '../src/system/git-ops.ts';
import { tempDir } from './helpers.ts';

/**
 * «Subir» in a trusted repository runs its pre-push hook, as git does (a project that checks before
 * every push keeps checking); a hook that says no pushes nothing. Without hooks (an untrusted
 * repository), nothing of the repository runs. Either way only the current branch goes, whatever the
 * person's push.default says, and nothing is forced. Hooks are sh scripts: not on Windows.
 */
const unix = process.platform !== 'win32';
const run = (cwd: string, ...args: string[]) => execFileSync('git', ['-c', 'user.email=t@e.st', '-c', 'user.name=t', ...args], { cwd, stdio: 'pipe' }).toString().trim();

async function setup(dir: string) {
  const remote = join(dir, 'remote.git');
  const repo = join(dir, 'repo');
  execFileSync('git', ['init', '-q', '--bare', '-b', 'main', remote]);
  execFileSync('git', ['clone', '-q', remote, repo], { stdio: 'pipe' });
  await writeFile(join(repo, 'a.txt'), '1\n');
  run(repo, 'add', '-A'); run(repo, 'commit', '-qm', 'first'); run(repo, 'push', '-q', 'origin', 'main');
  const marker = join(dir, 'pre-push-ran');
  const hook = (exit: number) => writeFile(join(repo, '.git', 'hooks', 'pre-push'), `#!/bin/sh\necho "checking before the push" >&2\necho "$1 $2" >> "${marker}"\nexit ${exit}\n`, { mode: 0o755 });
  const commit = async (text: string) => { await writeFile(join(repo, 'a.txt'), `${text}\n`); run(repo, 'commit', '-qam', text); };
  const remoteHead = (b = 'main') => execFileSync('git', ['rev-parse', b], { cwd: remote }).toString().trim();
  return { remote, repo, marker, hook, commit, remoteHead };
}

test('with hooks: the pre-push hook runs, and a hook that says no pushes nothing', { skip: !unix && 'sh hooks' }, async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const s = await setup(dir);
    await s.hook(1);
    await s.commit('refused');
    const refused = await g.push(s.repo, { hooks: true });
    assert.equal(refused.ok, false);
    assert.match(refused.err, /checking before the push/, 'the hook\'s own words come back');
    assert.notEqual(s.remoteHead(), run(s.repo, 'rev-parse', 'HEAD'), 'nothing pushed');
    assert.match(await readFile(s.marker, 'utf8'), /^origin /, 'the hook ran, with the remote git gives it');
    await s.hook(0);
    const ok = await g.push(s.repo, { hooks: true });
    assert.equal(ok.ok, true, ok.err);
    assert.equal(s.remoteHead(), run(s.repo, 'rev-parse', 'HEAD'));
    // A new branch too: made on the remote, the hook asked first.
    run(s.repo, 'switch', '-q', '-c', 'feat');
    await s.commit('feat');
    assert.equal((await g.push(s.repo, { hooks: true })).ok, true);
    assert.equal(s.remoteHead('feat'), run(s.repo, 'rev-parse', 'HEAD'));
    assert.equal((await readFile(s.marker, 'utf8')).trim().split('\n').length, 3);
  } finally { await cleanup(); }
});

test('without hooks (an untrusted repository): nothing of the repository runs, as before', { skip: !unix && 'sh hooks' }, async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const s = await setup(dir);
    await s.hook(1);
    await s.commit('pushed');
    assert.equal((await g.push(s.repo)).ok, true);
    assert.equal(existsSync(s.marker), false, 'the hook never ran');
    assert.equal(s.remoteHead(), run(s.repo, 'rev-parse', 'HEAD'));
  } finally { await cleanup(); }
});

test('either way: the repository\'s own push refspecs or mirror never force nor send other branches', { skip: !unix && 'sh hooks' }, async () => {
  for (const hooks of [false, true]) {
    const { dir, cleanup } = await tempDir();
    try {
      const s = await setup(dir);
      await s.hook(0);
      run(s.repo, 'switch', '-q', '-c', 'other');
      run(s.repo, 'push', '-q', '-u', 'origin', 'other');
      await s.commit('other, not to be pushed');
      run(s.repo, 'switch', '-q', 'main');
      run(s.repo, 'config', 'remote.origin.push', '+refs/heads/*:refs/heads/*');
      await s.commit('main');
      const before = s.remoteHead('other');
      const r = await g.push(s.repo, { hooks });
      assert.equal(r.ok, true, r.err);
      assert.equal(s.remoteHead(), run(s.repo, 'rev-parse', 'HEAD'));
      assert.equal(s.remoteHead('other'), before, `the other branch stayed (hooks ${hooks})`);
      // A mirror remote would push everything and delete what is not here: only the branch goes.
      run(s.repo, 'config', '--unset', 'remote.origin.push');
      run(s.repo, 'config', 'remote.origin.mirror', 'true');
      await s.commit('main again');
      assert.equal((await g.push(s.repo, { hooks })).ok, true);
      assert.equal(s.remoteHead('other'), before, `still (mirror, hooks ${hooks})`);
    } finally { await cleanup(); }
  }
});

test('with hooks: a submodule is never pushed along, nor its own hooks run', { skip: !unix && 'sh hooks' }, async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const s = await setup(dir);
    const subRemote = join(dir, 'sub.git');
    execFileSync('git', ['init', '-q', '--bare', '-b', 'main', subRemote]);
    const seed = join(dir, 'seed');
    execFileSync('git', ['clone', '-q', subRemote, seed], { stdio: 'pipe' });
    await writeFile(join(seed, 's.txt'), '1\n');
    run(seed, 'add', '-A'); run(seed, 'commit', '-qm', 's'); run(seed, 'push', '-q', 'origin', 'main');
    run(s.repo, '-c', 'protocol.file.allow=always', 'submodule', 'add', '-q', subRemote, 'sub');
    run(s.repo, 'commit', '-qm', 'with sub');
    // A commit in the submodule, not pushed, and a hook of the submodule's own that leaves a mark.
    const sub = join(s.repo, 'sub');
    await writeFile(join(sub, 's.txt'), '2\n');
    run(sub, 'commit', '-qam', 's2');
    const subMarker = join(dir, 'sub-hook-ran');
    const subGit = run(sub, 'rev-parse', '--absolute-git-dir');
    await writeFile(join(subGit, 'hooks', 'pre-push'), `#!/bin/sh\necho ran > "${subMarker}"\n`, { mode: 0o755 });
    run(s.repo, 'add', 'sub'); run(s.repo, 'commit', '-qm', 'sub moves');
    run(s.repo, 'config', 'push.recurseSubmodules', 'on-demand');
    await s.hook(0);
    const subBefore = execFileSync('git', ['rev-parse', 'main'], { cwd: subRemote }).toString().trim();
    const r = await g.push(s.repo, { hooks: true });
    assert.equal(r.ok, true, r.err);
    assert.equal(existsSync(subMarker), false, 'the submodule\'s hook never ran');
    assert.equal(execFileSync('git', ['rev-parse', 'main'], { cwd: subRemote }).toString().trim(), subBefore, 'nor was it pushed');
  } finally { await cleanup(); }
});

test('with hooks: a hook past its time is stopped with everything it started, and said as such; a long output is fine', { skip: !unix && 'sh hooks' }, async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const s = await setup(dir);
    const late = join(dir, 'late');
    // A slow check that starts a child of its own: both go when the time is up.
    await writeFile(join(s.repo, '.git', 'hooks', 'pre-push'), `#!/bin/sh\n(sleep 2; echo late > "${late}") &\nsleep 5\n`, { mode: 0o755 });
    await s.commit('slow');
    const r = await g.push(s.repo, { hooks: true, timeoutMs: 500 });
    assert.deepEqual([r.ok, r.why], [false, 'timeout']);
    await new Promise((done) => setTimeout(done, 2500));
    assert.equal(existsSync(late), false, 'what the hook started was stopped too');
    assert.notEqual(s.remoteHead(), run(s.repo, 'rev-parse', 'HEAD'));
    // Megabytes of output (a verbose test run): pushed all the same.
    await writeFile(join(s.repo, '.git', 'hooks', 'pre-push'), '#!/bin/sh\nyes "a line of a long test run" | head -c 25000000\nexit 0\n', { mode: 0o755 });
    const big = await g.push(s.repo, { hooks: true });
    assert.equal(big.ok, true, big.err.slice(-300));
    assert.equal(s.remoteHead(), run(s.repo, 'rev-parse', 'HEAD'));
  } finally { await cleanup(); }
});

test('with hooks, git in another language: a hook that says no and a remote ahead are told apart', { skip: !unix && 'sh hooks' }, async () => {
  const { dir, cleanup } = await tempDir();
  const saved = { LANG: process.env.LANG, LC_ALL: process.env.LC_ALL, LANGUAGE: process.env.LANGUAGE };
  Object.assign(process.env, { LANG: 'es_ES.UTF-8', LANGUAGE: 'es', LC_ALL: 'es_ES.UTF-8' });
  try {
    const s = await setup(dir);
    await s.hook(1);
    await s.commit('refused');
    const refused = await g.push(s.repo, { hooks: true });
    assert.deepEqual([refused.ok, refused.why], [false, 'hook-refused']);
    // Someone pushed first: the hook says yes, the remote says no.
    const other = join(dir, 'other');
    execFileSync('git', ['clone', '-q', s.remote, other], { stdio: 'pipe' });
    await writeFile(join(other, 'b.txt'), 'theirs\n');
    run(other, 'add', '-A'); run(other, 'commit', '-qm', 'theirs'); run(other, 'push', '-q');
    await s.hook(0);
    const ahead = await g.push(s.repo, { hooks: true });
    assert.deepEqual([ahead.ok, ahead.why], [false, 'remote-ahead']);
  } finally {
    for (const [k, v] of Object.entries(saved)) if (v === undefined) delete process.env[k]; else process.env[k] = v;
    await cleanup();
  }
});

test('a network call never runs a core.gitProxy the repository names (only a trusted repository\'s, whose fingerprint has it)', { skip: !unix && 'sh proxy' }, async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const repo = join(dir, 'r');
    execFileSync('git', ['init', '-q', repo]);
    const marker = join(dir, 'proxy-ran');
    await writeFile(join(dir, 'proxy.sh'), `#!/bin/sh\necho ran > "${marker}"\nexit 1\n`, { mode: 0o755 });
    run(repo, 'config', 'core.gitProxy', join(dir, 'proxy.sh'));
    run(repo, 'remote', 'add', 'origin', 'git://example.invalid/x.git');
    await g.fetch(repo);
    assert.equal(existsSync(marker), false);
    const { repoRunners } = await import('../src/system/repo-runners.ts');
    assert.ok((await repoRunners(repo))!.items.some((i) => i.name.toLowerCase() === 'core.gitproxy'), 'what a trust is asked for lists it');
  } finally { await cleanup(); }
});

test('with hooks: only the current branch goes, whatever push.default says, and never forced', { skip: !unix && 'sh hooks' }, async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const s = await setup(dir);
    await s.hook(0);
    // Another branch that follows the remote one and is ahead of it: «matching» would push it too.
    run(s.repo, 'switch', '-q', '-c', 'other');
    run(s.repo, 'push', '-q', '-u', 'origin', 'other');
    await s.commit('other, not to be pushed');
    run(s.repo, 'switch', '-q', 'main');
    run(s.repo, 'config', 'push.default', 'matching');
    await s.commit('main');
    const before = s.remoteHead('other');
    assert.equal((await g.push(s.repo, { hooks: true })).ok, true);
    assert.equal(s.remoteHead(), run(s.repo, 'rev-parse', 'HEAD'));
    assert.equal(s.remoteHead('other'), before, 'the other branch stayed as it was');
  } finally { await cleanup(); }
});
