import { test } from 'node:test';
import assert from 'node:assert/strict';
import { lstat, mkdir, rm, writeFile, stat, symlink } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { clone, credentialsInUrl } from '../src/system/clone.ts';
import { which } from '../src/system/exec.ts';
import { tempDir } from './helpers.ts';

test('clone a local repo with progress; refuse a busy destination, odd URLs, and clean up a failed clone', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const src = join(dir, 'src');
    await mkdir(src);
    execFileSync('git', ['init', '-q', '-b', 'main', src]);
    await writeFile(join(src, 'a.txt'), 'x');
    execFileSync('git', ['-c', 'user.email=t@e.st', '-c', 'user.name=t', 'commit', '-q', '--allow-empty', '-m', 'init'], { cwd: src });
    const lines: string[] = [];
    const ok = await clone(src, join(dir, 'out'), (l) => lines.push(l));
    assert.equal(ok.ok, true);
    assert.equal(await stat(join(dir, 'out', '.git')).then(() => true, () => false), true);
    const busy = await clone(src, join(dir, 'out'), () => {});
    assert.deepEqual(busy, { ok: false, error: 'destination-busy', detail: '' });
    for (const bad of ['--upload-pack=touch /tmp/x', 'ext::sh -c touch', 'relative/path', 'ftp://x']) {
      assert.equal((await clone(bad, join(dir, 'o2'), () => {})).ok, false, bad);
    }
    const failed = await clone(join(dir, 'does-not-exist'), join(dir, 'o3'), () => {});
    assert.equal(failed.ok, false);
    assert.equal(await stat(join(dir, 'o3')).then(() => true, () => false), false, 'half-done clone removed');
  } finally { await cleanup(); }
});

/** A local repo with one commit, as the source of a clone. */
async function sourceRepo(dir: string): Promise<string> {
  const src = join(dir, 'src');
  await mkdir(src);
  execFileSync('git', ['init', '-q', '-b', 'main', src]);
  await writeFile(join(src, 'a.txt'), 'x');
  execFileSync('git', ['add', 'a.txt'], { cwd: src });
  execFileSync('git', ['-c', 'user.email=t@e.st', '-c', 'user.name=t', 'commit', '-q', '-m', 'init'], { cwd: src });
  return src;
}
const goodClone = (dest: string) => execFileSync('git', ['-C', dest, 'log', '--format=%s'], { stdio: 'pipe' }).toString().trim() === 'init'
  && execFileSync('git', ['-C', dest, 'status', '--porcelain'], { stdio: 'pipe' }).toString() === '';
const busy = { ok: false, error: 'destination-busy', detail: '' };
/** Another clone to the same place is under way: its own reason, the folder may not exist yet. */
const cloning = { ok: false, error: 'destination-cloning', detail: '' };

// The check and the mark were once apart (an await in between), so both clones started.
test('two clones to the same empty folder at once: one clones, the other says it is being cloned there', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const src = await sourceRepo(dir);
    const dest = join(dir, 'out');
    await mkdir(dest);
    const results = await Promise.all([clone(src, dest, () => {}), clone(src, dest, () => {})]);
    assert.equal(results.filter((r) => r.ok).length, 1, JSON.stringify(results));
    assert.deepEqual(results.find((r) => !r.ok), cloning);
    assert.ok(goodClone(dest), 'a good clone is left in the folder');
    // Nothing stays marked: once it is gone, the same destination clones again.
    await rm(dest, { recursive: true, force: true });
    assert.deepEqual(await clone(src, dest, () => {}), { ok: true });
    assert.ok(goodClone(dest));
  } finally { await cleanup(); }
});

test('two clones to a missing folder at once, written differently: the loser never removes the winner\'s clone', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const src = await sourceRepo(dir);
    const dest = join(dir, 'out');
    // Concatenated, not joined: path.join would normalize the «..» before clone() sees it.
    const spellings = [dest, `${dest}/`, `${dir}/x/../out`];
    assert.equal(new Set(spellings).size, 3, 'three different strings reach clone()');
    const results = await Promise.all(spellings.map((d) => clone(src, d, () => {})));
    assert.equal(results.filter((r) => r.ok).length, 1, JSON.stringify(results));
    for (const r of results.filter((r) => !r.ok)) assert.deepEqual(r, cloning);
    assert.ok(goodClone(dest), 'a good clone is left in the folder');
  } finally { await cleanup(); }
});

test('a clone that stops early or fails leaves its destination free for the next one', async () => {
  const { dir, cleanup } = await tempDir();
  const path = process.env.PATH;
  try {
    const src = await sourceRepo(dir);
    const dest = join(dir, 'out');
    process.env.PATH = '';
    try { assert.deepEqual(await clone(src, dest, () => {}), { ok: false, error: 'git-missing', detail: '' }); } finally { process.env.PATH = path; }
    assert.equal((await clone('ftp://x', dest, () => {})).ok, false);
    await writeFile(join(dir, 'file'), 'x');
    assert.deepEqual(await clone(src, join(dir, 'file'), () => {}), busy);
    const failed = await clone(join(dir, 'does-not-exist'), dest, () => {});
    assert.equal(failed.ok, false);
    assert.equal(failed.ok === false && failed.error, 'failed');
    assert.deepEqual(await clone(src, dest, () => {}), { ok: true });
    assert.ok(goodClone(dest));
  } finally { process.env.PATH = path; await cleanup(); }
});

// A broken link is something of the user's: stat would see nothing there, and a failed clone removed it.
test('a link as the destination counts as busy and is never removed', { skip: process.platform === 'win32' && 'symbolic links need a privilege on Windows' }, async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const src = await sourceRepo(dir);
    const link = join(dir, 'link');
    await symlink(join(dir, 'nowhere'), link);
    assert.deepEqual(await clone(src, link, () => {}), busy);
    assert.ok((await lstat(link)).isSymbolicLink(), 'the broken link is still there');
  } finally { await cleanup(); }
});

test('a failed clone removes the folder it made, and leaves an empty one that was already there', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const missing = join(dir, 'new', 'out');
    assert.equal((await clone(join(dir, 'does-not-exist'), missing, () => {})).ok, false);
    await assert.rejects(lstat(missing), 'the folder it made is gone');
    assert.ok((await stat(join(dir, 'new'))).isDirectory(), 'the parent it made stays');
    const empty = join(dir, 'empty');
    await mkdir(empty);
    assert.equal((await clone(join(dir, 'does-not-exist'), empty, () => {})).ok, false);
    assert.ok((await stat(empty)).isDirectory(), 'the empty folder that was there stays');
  } finally { await cleanup(); }
});

// Someone else (Finder, a terminal) makes the destination folder after Battuta looked at it and
// before git starts: a failed clone must never remove what they put there. Simulated with a git
// that first makes the folder, as another program would, and then runs the real git.
test('a destination that someone else makes right before git is never removed', { skip: process.platform === 'win32' && 'the stand-in git is a POSIX sh script' }, async () => {
  const { dir, cleanup } = await tempDir();
  const path = process.env.PATH;
  try {
    const realGit = await which('git');
    assert.ok(realGit);
    const bin = join(dir, 'bin');
    await mkdir(bin);
    const wrote = join(dir, 'someone-wrote');
    await writeFile(join(bin, 'git'), `#!/bin/sh\nfor a; do last="$a"; done\nif mkdir "$last" 2>/dev/null; then echo mine > "$last/theirs.txt"; touch "${wrote}"; fi\nexec "${realGit}" "$@"\n`, { mode: 0o755 });
    const src = await sourceRepo(dir);
    const dest = join(dir, 'out');
    process.env.PATH = `${bin}:${path}`;
    const r = await clone(src, dest, () => {});
    const theirs = await stat(join(dest, 'theirs.txt')).then(() => true, () => false);
    const someoneWrote = await stat(wrote).then(() => true, () => false);
    assert.ok(!someoneWrote || theirs, 'what someone else made is still there');
    if (!someoneWrote) assert.deepEqual(r, { ok: true });
  } finally { process.env.PATH = path; await cleanup(); }
});

test('an https address with a user or a password is refused before git runs: its arguments are readable by every user of the machine', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    // Stand-ins, not real credentials.
    for (const url of [
      'https://fake-token-as-user@example.com/o/r.git', 'https://someone:fake-password@example.com/o/r.git', 'ssh://git:fake-password@example.com/o/r.git',
      // Addresses that do not parse still reach git: read as written.
      'https://someone:fake-password@example.com:99999/o/r.git', 'https://someone:fake-password@ex^ample.com/r', 'ssh://git:fake-password@example.com:22:/r',
      // A key in the query.
      'https://example.com/o/r.git?access_token=fake-token', 'https://example.com/o/r.git?x=1&private_token=fake-token',
    ]) {
      assert.equal(credentialsInUrl(url), true, url);
      assert.deepEqual(await clone(url, join(dir, 'out'), () => {}), { ok: false, error: 'url-credentials', detail: '' }, url);
    }
    assert.equal(await stat(join(dir, 'out')).then(() => true, () => false), false, 'nothing made');
    // The usual ways stay: ssh's user is not a secret, and an https address without one asks git's credential manager.
    for (const url of ['ssh://git@example.com/o/r.git', 'git@example.com:o/r.git', 'https://example.com/o/r.git', 'https://@example.com/o/r.git', 'https://example.com/o/r.git?ref=main', '/local/repo']) assert.equal(credentialsInUrl(url), false, url);
  } finally { await cleanup(); }
});
