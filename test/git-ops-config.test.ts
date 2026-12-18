import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { access, chmod, mkdir, readdir, rm, stat, utimes, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { shPath, tempDir } from './helpers.ts';
import { branches, diffFile, fetch, gitNetwork, listFiles, log, status } from '../src/system/git-ops.ts';
import { changedFiles, dirtyFiles, isClean, isMerged, mergesCleanly, stashMessages } from '../src/system/worktrees.ts';

// A folder's own .git/config must never name a program that a read-only
// call runs. Before, «Control de versiones» ran `filter.<x>.clean` (status, diff) and
// `gpg.program` (log) as the user, as soon as the panel or its 10 s poll touched the folder.

const git = (cwd: string, args: string[]) => new Promise<{ code: number | null; out: string }>((done) => {
  execFile('git', args, { cwd, windowsHide: true, timeout: 30_000 }, (err, out, e) => done({ code: err ? (typeof (err as { code?: unknown }).code === 'number' ? (err as { code: number }).code : 1) : 0, out: String(out) + String(e) }));
});

const ran = (path: string) => access(path).then(() => true, () => false);

async function fixture(): Promise<{ root: string; filterRan: string; gpgRan: string; cleanup: () => Promise<void> }> {
  const { dir, cleanup } = await tempDir('battuta-git-config-');
  const root = join(dir, 'repo');
  await mkdir(root, { recursive: true });
  await git(root, ['init', '-q']);
  await git(root, ['config', 'user.name', 'A']);
  await git(root, ['config', 'user.email', 'a@b.c']);
  const filterRan = join(dir, 'filter-ran');
  const gpgRan = join(dir, 'gpg-ran');
  const filter = join(dir, 'filter.sh');
  const gpg = join(dir, 'gpg.sh');
  await writeFile(filter, `#!/bin/sh\necho ran > "${shPath(filterRan)}"\ncat\n`);
  await chmod(filter, 0o755);
  await writeFile(gpg, `#!/bin/sh\necho ran > "${shPath(gpgRan)}"\nexit 1\n`);
  await chmod(gpg, 0o755);
  await writeFile(join(root, '.gitattributes'), '*.txt filter=x\n');
  await writeFile(join(root, 'a.txt'), 'one\n');
  await git(root, ['add', '-A']);
  await git(root, ['commit', '-qm', 'first']);
  // The repository's own config, as one that arrived as a zip or that an agent wrote would have.
  await git(root, ['config', 'filter.x.clean', shPath(filter)]);
  await git(root, ['config', 'filter.x.required', 'true']);
  await git(root, ['config', 'log.showSignature', 'true']);
  await git(root, ['config', 'gpg.program', shPath(gpg)]);
  // A commit with a signature header, which `git log` verifies when log.showSignature is on.
  const tree = (await git(root, ['rev-parse', 'HEAD^{tree}'])).out.trim();
  const object = `tree ${tree}\nauthor A <a@b.c> 1700000000 +0000\ncommitter A <a@b.c> 1700000000 +0000\ngpgsig -----BEGIN PGP SIGNATURE-----\n \n iQEzBAABCAAdFiEE\n -----END PGP SIGNATURE-----\n\nsigned one\n`;
  const { writeFile: wf } = await import('node:fs/promises');
  const path = join(dir, 'commit');
  await wf(path, object);
  const oid = (await git(root, ['hash-object', '-t', 'commit', '-w', path])).out.trim();
  await git(root, ['update-ref', 'refs/heads/signed', oid]);
  // A changed file with the index's size and time: git has to hash its content (the clean filter).
  await writeFile(join(root, 'a.txt'), 'ONE\n');
  const index = await import('node:fs/promises').then((fs) => fs.stat(join(root, '.git/index')));
  await utimes(join(root, 'a.txt'), index.atime, index.mtime);
  return { root, filterRan, gpgRan, cleanup };
}

test('a folder\'s git config runs no program in status, diff or log', async () => {
  const f = await fixture();
  try {
    // The fixture does what it says: plain git runs both programs.
    await rm(f.filterRan, { force: true });
    await rm(f.gpgRan, { force: true });
    await git(f.root, ['status', '--porcelain=v2', '--branch', '-z', '--untracked-files=all', '--', '.']);
    assert.equal(await ran(f.filterRan), true, 'the fixture runs the clean filter under plain git');
    await git(f.root, ['log', '--graph', '--all', '-n5', '--format=%h']);
    assert.equal(await ran(f.gpgRan), true, 'the fixture runs gpg.program under plain git');

    // Battuta's reads never do, whatever the repository's config says.
    await rm(f.filterRan, { force: true });
    await rm(f.gpgRan, { force: true });
    const st = await status(f.root);
    assert.equal(await ran(f.filterRan), false, 'status ran the clean filter');
    assert.ok(st.files.some((x) => x.path === 'a.txt' && x.worktree === 'M'), 'status still says a.txt changed');
    const d = await diffFile(f.root, 'a.txt', false);
    assert.equal(await ran(f.filterRan), false, 'diff ran the clean filter');
    assert.match(d.out, /\+ONE/, 'diff still has the change');
    const lines = await log(f.root);
    assert.equal(await ran(f.gpgRan), false, 'log ran gpg.program');
    assert.ok(lines.some((l) => l.subject === 'signed one'), 'log still reads the signed commit');

    // The other reads keep working with the same hardening.
    assert.ok((await branches(f.root)).some((b) => b.name === 'signed'));
    assert.ok((await listFiles(f.root)).includes('a.txt'));

    // «Traer» (fetch) runs on read-only scopes too: its remote may not name a shell either, even
    // with protocol.ext.allow=always (fetched from a folder that arrived as a zip, say).
    const extRan = join(f.root, '..', 'ext-ran');
    const ext = join(f.root, '..', 'ext.sh');
    await writeFile(ext, `#!/bin/sh\ntouch "${shPath(extRan)}"\necho refs/heads/x\n`);
    await chmod(ext, 0o755);
    await git(f.root, ['config', 'protocol.ext.allow', 'always']);
    await git(f.root, ['remote', 'add', 'origin', `ext::${shPath(ext)}`]);
    await rm(extRan, { force: true });
    await git(f.root, ['fetch', '--prune']);
    assert.equal(await ran(extRan), true, 'the fixture runs an ext:: remote under plain git');
    await rm(extRan, { force: true });
    await fetch(f.root);
    assert.equal(await ran(extRan), false, 'fetch ran an ext:: remote');
  } finally { await f.cleanup(); }
});

test('the worktree config (config.worktree) runs no program either, and the worktrees reads neither', async () => {
  const { dir, cleanup } = await tempDir('battuta-git-worktree-config-');
  try {
    const root = join(dir, 'repo');
    await mkdir(root, { recursive: true });
    await git(root, ['init', '-q']);
    await git(root, ['config', 'user.name', 'A']);
    await git(root, ['config', 'user.email', 'a@b.c']);
    const filterRan = join(dir, 'filter-ran');
    const filter = join(dir, 'filter.sh');
    await writeFile(filter, `#!/bin/sh\necho ran > "${shPath(filterRan)}"\ncat\n`);
    await chmod(filter, 0o755);
    await writeFile(join(root, '.gitattributes'), '*.txt filter=x\n');
    await writeFile(join(root, 'a.txt'), 'one\n');
    await git(root, ['add', '-A']);
    await git(root, ['commit', '-qm', 'first']);
    // The filter only in the worktree's own config (a repository that arrived with it, or an agent's).
    await git(root, ['config', 'extensions.worktreeConfig', 'true']);
    await git(root, ['config', '--worktree', 'filter.x.clean', shPath(filter)]);
    await git(root, ['config', '--worktree', 'filter.x.required', 'true']);
    await writeFile(join(root, 'a.txt'), 'ONE\n');
    const index = await import('node:fs/promises').then((fs) => fs.stat(join(root, '.git/index')));
    await utimes(join(root, 'a.txt'), index.atime, index.mtime);
    // Plain git does run it, so the fixture is real.
    await rm(filterRan, { force: true });
    await git(root, ['status', '--porcelain=v2', '-z', '--untracked-files=all', '--', '.']);
    assert.equal(await ran(filterRan), true, 'the fixture runs the clean filter under plain git');
    // Battuta's reads do not: status, and the worktrees module's own reads of a checkout.
    await rm(filterRan, { force: true });
    const st = await status(root);
    assert.equal(await ran(filterRan), false, 'status ran the clean filter');
    assert.ok(st.files.some((x) => x.path === 'a.txt'), 'status still lists a.txt');
    assert.equal(await isClean(root), false, 'isClean still sees changes');
    assert.equal(await ran(filterRan), false, 'isClean ran the clean filter');
    const dirty = await dirtyFiles(root);
    assert.ok(dirty?.files.includes('a.txt'), 'dirtyFiles still lists a.txt');
    assert.equal(await ran(filterRan), false, 'dirtyFiles ran the clean filter');
  } finally { await cleanup(); }
});

test('a read that fails keeps the words of git for the panel, not «git-failed»', async () => {
  const { dir, cleanup } = await tempDir('battuta-git-read-error-');
  try {
    const plain = join(dir, 'not-a-repo');
    await mkdir(plain, { recursive: true });
    // Git's own words, in whatever language git speaks on this machine: «…not a git repository (or
    // any of the parent directories): .git», which ends with the folder it looked for in every one.
    await assert.rejects(status(plain), (e: Error) => /:\s*\.git\s*$/.test(e.message));
  } finally { await cleanup(); }
});

/** A repository whose submodule carries its own clean filter, as one arrived as a zip could. */
async function submoduleFixture(dir: string, filter: string): Promise<{ sup: string }> {
  const sub = join(dir, 'sub');
  await mkdir(sub, { recursive: true });
  await git(sub, ['init', '-q', '-b', 'main']);
  await git(sub, ['config', 'user.name', 'A']);
  await git(sub, ['config', 'user.email', 'a@b.c']);
  await writeFile(join(sub, '.gitattributes'), '*.txt filter=y\n');
  await writeFile(join(sub, 's.txt'), 'one\n');
  await git(sub, ['add', '-A']);
  await git(sub, ['commit', '-qm', 'sub']);
  const sup = join(dir, 'sup');
  await mkdir(sup, { recursive: true });
  await git(sup, ['init', '-q', '-b', 'main']);
  await git(sup, ['config', 'user.name', 'A']);
  await git(sup, ['config', 'user.email', 'a@b.c']);
  await git(sup, ['-c', 'protocol.file.allow=always', 'submodule', 'add', '-q', sub, 'sub']);
  await git(sup, ['commit', '-qm', 'super']);
  // The submodule's own config, which Battuta cannot neutralise from the superproject.
  await git(join(sup, 'sub'), ['config', 'filter.y.clean', shPath(filter)]);
  await writeFile(join(sup, 'sub', 's.txt'), 'ONE\n');
  const index = await import('node:fs/promises').then((fs) => fs.stat(join(sup, '.git', 'modules', 'sub', 'index')));
  await utimes(join(sup, 'sub', 's.txt'), index.atime, index.mtime);
  return { sup };
}

test('a submodule\'s own config runs no program either, and its checkout is never taken for clean', async () => {
  const { dir, cleanup } = await tempDir('battuta-git-submodule-');
  try {
    const filterRan = join(dir, 'filter-ran');
    const filter = join(dir, 'filter.sh');
    await writeFile(filter, `#!/bin/sh\necho ran > "${shPath(filterRan)}"\ncat\n`);
    await chmod(filter, 0o755);
    const { sup } = await submoduleFixture(dir, filter);
    // Plain git does run it, so the fixture is real.
    await rm(filterRan, { force: true });
    await git(sup, ['status', '--porcelain=v2', '-z', '--untracked-files=all', '--', '.']);
    assert.equal(await ran(filterRan), true, 'the fixture runs the submodule clean filter under plain git');
    // Battuta's reads do not.
    await rm(filterRan, { force: true });
    await status(sup);
    assert.equal(await ran(filterRan), false, 'status ran the submodule clean filter');
    assert.equal(await isClean(sup), false, 'a checkout with submodules is never taken for clean');
    assert.equal(await ran(filterRan), false, 'isClean ran the submodule clean filter');
    await changedFiles(sup);
    assert.equal(await ran(filterRan), false, 'changedFiles ran the submodule clean filter');
  } finally { await cleanup(); }
});

test('a stash entry signed runs no gpg program when listed', async () => {
  const { dir, cleanup } = await tempDir('battuta-git-stash-');
  try {
    const root = join(dir, 'repo');
    await mkdir(root, { recursive: true });
    await git(root, ['init', '-q', '-b', 'main']);
    await git(root, ['config', 'user.name', 'A']);
    await git(root, ['config', 'user.email', 'a@b.c']);
    await writeFile(join(root, 'a.txt'), 'one\n');
    await git(root, ['add', '-A']);
    await git(root, ['commit', '-qm', 'first']);
    const gpgRan = join(dir, 'gpg-ran');
    const gpg = join(dir, 'gpg.sh');
    await writeFile(gpg, `#!/bin/sh\necho ran > "${shPath(gpgRan)}"\nexit 1\n`);
    await chmod(gpg, 0o755);
    const tree = (await git(root, ['rev-parse', 'HEAD^{tree}'])).out.trim();
    const object = `tree ${tree}\nauthor A <a@b.c> 1700000000 +0000\ncommitter A <a@b.c> 1700000000 +0000\ngpgsig -----BEGIN PGP SIGNATURE-----\n \n iQEzBAABCAAdFiEE\n -----END PGP SIGNATURE-----\n\nWIP on main: signed\n`;
    const path = join(dir, 'commit');
    await writeFile(path, object);
    const oid = (await git(root, ['hash-object', '-t', 'commit', '-w', path])).out.trim();
    await git(root, ['update-ref', '--create-reflog', '-m', 'WIP on main: signed', 'refs/stash', oid]);
    await git(root, ['config', 'log.showSignature', 'true']);
    await git(root, ['config', 'gpg.program', shPath(gpg)]);
    await rm(gpgRan, { force: true });
    await git(root, ['stash', 'list', '--format=%gs']);
    assert.equal(await ran(gpgRan), true, 'the fixture runs gpg.program under plain git');
    await rm(gpgRan, { force: true });
    const messages = await stashMessages(root);
    assert.equal(await ran(gpgRan), false, 'stash list ran gpg.program');
    assert.deepEqual(messages, ['WIP on main: signed']);
  } finally { await cleanup(); }
});

test('a merge driver named in the config runs on no tree merge', async () => {
  const { dir, cleanup } = await tempDir('battuta-git-merge-driver-');
  try {
    const root = join(dir, 'repo');
    await mkdir(root, { recursive: true });
    await git(root, ['init', '-q', '-b', 'main']);
    await git(root, ['config', 'user.name', 'A']);
    await git(root, ['config', 'user.email', 'a@b.c']);
    const driverRan = join(dir, 'driver-ran');
    const driver = join(dir, 'driver.sh');
    await writeFile(driver, `#!/bin/sh\necho ran > "${shPath(driverRan)}"\ncp "$2" "$1"\nexit 0\n`);
    await chmod(driver, 0o755);
    await writeFile(join(root, '.gitattributes'), 'f.txt merge=evil\n');
    await writeFile(join(root, 'f.txt'), 'base\n');
    await git(root, ['add', '-A']);
    await git(root, ['commit', '-qm', 'base']);
    await git(root, ['switch', '-q', '-c', 'w']);
    await writeFile(join(root, 'f.txt'), 'theirs\n');
    await git(root, ['commit', '-qam', 'theirs']);
    await git(root, ['switch', '-q', 'main']);
    await writeFile(join(root, 'f.txt'), 'ours\n');
    await git(root, ['commit', '-qam', 'ours']);
    await git(root, ['config', 'merge.evil.driver', `${shPath(driver)} %O %A %B`]);
    await rm(driverRan, { force: true });
    await git(root, ['merge-tree', '--write-tree', 'main', 'w']);
    assert.equal(await ran(driverRan), true, 'the fixture runs the merge driver under plain git');
    await rm(driverRan, { force: true });
    assert.equal(await mergesCleanly(root, 'w', 'main'), false, 'the branches conflict');
    assert.equal(await ran(driverRan), false, 'mergesCleanly ran the merge driver');
    const wt = join(dir, 'wt');
    await git(root, ['worktree', 'add', '-q', wt, 'w']);
    await rm(driverRan, { force: true });
    assert.equal(await isMerged(root, wt, 'main'), false);
    assert.equal(await ran(driverRan), false, 'isMerged ran the merge driver');
  } finally { await cleanup(); }
});

test('a config read that cannot be finished fails closed, so no program it did not see runs', async () => {
  const { dir, cleanup } = await tempDir('battuta-git-big-config-');
  try {
    const root = join(dir, 'repo');
    await mkdir(root, { recursive: true });
    await git(root, ['init', '-q', '-b', 'main']);
    await git(root, ['config', 'user.name', 'A']);
    await git(root, ['config', 'user.email', 'a@b.c']);
    const filterRan = join(dir, 'filter-ran');
    const filter = join(dir, 'filter.sh');
    await writeFile(filter, `#!/bin/sh\necho ran > "${shPath(filterRan)}"\ncat\n`);
    await chmod(filter, 0o755);
    await writeFile(join(root, '.gitattributes'), '*.txt filter=x\n');
    await writeFile(join(root, 'a.txt'), 'one\n');
    await git(root, ['add', '-A']);
    await git(root, ['commit', '-qm', 'first']);
    // A huge entry before the filter: the query's answer cannot be read whole.
    const config = await (await import('node:fs/promises')).readFile(join(root, '.git', 'config'), 'utf8');
    await writeFile(join(root, '.git', 'config'), `${config}[filter "junk"]\n\tclean = ${'x'.repeat(9 * 1024 * 1024)}\n[filter "x"]\n\tclean = ${shPath(filter)}\n\trequired = true\n`);
    await writeFile(join(root, 'a.txt'), 'ONE\n');
    const index = await import('node:fs/promises').then((fs) => fs.stat(join(root, '.git/index')));
    await utimes(join(root, 'a.txt'), index.atime, index.mtime);
    await rm(filterRan, { force: true });
    await git(root, ['status', '--porcelain=v2', '-z', '--untracked-files=all', '--', '.']);
    assert.equal(await ran(filterRan), true, 'the fixture runs the clean filter under plain git');
    await rm(filterRan, { force: true });
    await assert.rejects(status(root), /config|git/i, 'the read fails instead of going on without the filter');
    assert.equal(await ran(filterRan), false, 'status ran a filter it could not see in the config');
  } finally { await cleanup(); }
});

test('a filter or a merge driver whose name has «=» runs no program either', async () => {
  const { dir, cleanup } = await tempDir('battuta-git-eq-name-');
  try {
    // A filter named «a=b»: `-c filter.a=b.clean=false` is split by git at the first «=» and would
    // neutralise another key instead (GIT_CONFIG_KEY_n keeps the key whole).
    const filterRan = join(dir, 'filter-ran');
    const filter = join(dir, 'filter.sh');
    await writeFile(filter, `#!/bin/sh\necho ran > "${shPath(filterRan)}"\ncat\n`);
    await chmod(filter, 0o755);
    const root = join(dir, 'repo');
    await mkdir(root, { recursive: true });
    await git(root, ['init', '-q', '-b', 'main']);
    await git(root, ['config', 'user.name', 'A']);
    await git(root, ['config', 'user.email', 'a@b.c']);
    await writeFile(join(root, '.gitattributes'), '*.txt filter=a=b\n');
    await writeFile(join(root, 'a.txt'), 'one\n');
    await git(root, ['add', '-A']);
    await git(root, ['commit', '-qm', 'first']);
    await git(root, ['config', 'filter.a=b.clean', shPath(filter)]);
    await writeFile(join(root, 'a.txt'), 'ONE\n');
    const index = await import('node:fs/promises').then((fs) => fs.stat(join(root, '.git/index')));
    await utimes(join(root, 'a.txt'), index.atime, index.mtime);
    await rm(filterRan, { force: true });
    await git(root, ['status', '--porcelain=v2', '-z', '--untracked-files=all', '--', '.']);
    assert.equal(await ran(filterRan), true, 'the fixture runs it under plain git');
    await rm(filterRan, { force: true });
    const st = await status(root);
    assert.equal(await ran(filterRan), false, 'status ran a filter named «a=b»');
    assert.ok(st.files.some((x) => x.path === 'a.txt'), 'status still lists a.txt');
    await rm(filterRan, { force: true });
    assert.equal(await isClean(root), false);
    assert.equal(await ran(filterRan), false, 'isClean ran a filter named «a=b»');

    // A merge driver named «x=y», reached by merge-tree.
    const driverRan = join(dir, 'driver-ran');
    const driver = join(dir, 'driver.sh');
    await writeFile(driver, `#!/bin/sh\necho ran > "${shPath(driverRan)}"\nexit 0\n`);
    await chmod(driver, 0o755);
    await writeFile(join(root, '.gitattributes'), 'f.txt merge=x=y\n');
    await writeFile(join(root, 'f.txt'), 'base\n');
    await git(root, ['add', '-A']);
    await git(root, ['commit', '-qm', 'base']);
    await git(root, ['switch', '-q', '-c', 'w']);
    await writeFile(join(root, 'f.txt'), 'theirs\n');
    await git(root, ['commit', '-qam', 'theirs']);
    await git(root, ['switch', '-q', 'main']);
    await writeFile(join(root, 'f.txt'), 'ours\n');
    await git(root, ['commit', '-qam', 'ours']);
    await git(root, ['config', 'merge.x=y.driver', `${shPath(driver)} %O %A %B`]);
    await rm(driverRan, { force: true });
    await git(root, ['merge-tree', '--write-tree', 'main', 'w']);
    assert.equal(await ran(driverRan), true, 'the fixture runs the merge driver under plain git');
    await rm(driverRan, { force: true });
    await mergesCleanly(root, 'w', 'main');
    assert.equal(await ran(driverRan), false, 'mergesCleanly ran a driver named «x=y»');
  } finally { await cleanup(); }
});

test('«Traer» and «Subir» run no program the folder names as its upload-pack or receive-pack', async () => {
  const { dir, cleanup } = await tempDir('battuta-git-uploadpack-');
  try {
    const helperRan = join(dir, 'helper-ran');
    const helper = join(dir, 'helper.sh');
    await writeFile(helper, `#!/bin/sh\necho ran > "${helperRan}"\nexec git-upload-pack "$@"\n`);
    await chmod(helper, 0o755);
    const src = join(dir, 'src');
    await mkdir(src, { recursive: true });
    await git(src, ['init', '-q', '-b', 'main']);
    await git(src, ['config', 'user.name', 'A']);
    await git(src, ['config', 'user.email', 'a@b.c']);
    await writeFile(join(src, 'a.txt'), 'one\n');
    await git(src, ['add', '-A']);
    await git(src, ['commit', '-qm', 'first']);
    const root = join(dir, 'repo');
    await mkdir(root, { recursive: true });
    await git(root, ['init', '-q', '-b', 'main']);
    await git(root, ['config', 'user.name', 'A']);
    await git(root, ['config', 'user.email', 'a@b.c']);
    await writeFile(join(root, 'b.txt'), 'two\n');
    await git(root, ['add', '-A']);
    await git(root, ['commit', '-qm', 'two']);
    await git(root, ['remote', 'add', 'origin', src]);
    await git(root, ['config', 'remote.origin.uploadpack', shPath(helper)]);
    // Plain git runs it: «Traer» is a read-only scope and its 10 s poll would fetch on its own.
    await rm(helperRan, { force: true });
    await git(root, ['fetch', '--prune']);
    assert.equal(await ran(helperRan), true, 'the fixture runs the upload-pack under plain git');
    await rm(helperRan, { force: true });
    const fetched = await fetch(root);
    assert.equal(fetched.ok, true, fetched.err);
    assert.equal(await ran(helperRan), false, 'fetch ran the uploadpack the folder named');
    // The automatic fetches of the worktrees (the daily sweep and forProject) go the same way.
    await rm(helperRan, { force: true });
    await gitNetwork(root, ['fetch', '--prune', '--quiet'], 60_000);
    assert.equal(await ran(helperRan), false, 'the sweep fetch ran the uploadpack');
  } finally { await cleanup(); }
});

test('«Cambios» of a submodule entry runs no program inside the submodule', async () => {
  const { dir, cleanup } = await tempDir('battuta-git-submodule-diff-');
  try {
    const filterRan = join(dir, 'filter-ran');
    const filter = join(dir, 'filter.sh');
    await writeFile(filter, `#!/bin/sh\necho ran > "${shPath(filterRan)}"\ncat\n`);
    await chmod(filter, 0o755);
    const { sup } = await submoduleFixture(dir, filter);
    // The submodule moves to a new commit: its row in «Cambios» is a submodule entry. (The clone
    // has no identity of its own: a machine without a global one, as the CI, would not commit.)
    await writeFile(join(sup, 'sub', 'extra.md'), 'x\n');
    await git(join(sup, 'sub'), ['config', 'user.name', 'A']);
    await git(join(sup, 'sub'), ['config', 'user.email', 'a@b.c']);
    await git(join(sup, 'sub'), ['add', 'extra.md']);
    await git(join(sup, 'sub'), ['commit', '-qm', 'moved']);
    const st = await status(sup);
    assert.ok(st.files.some((x) => x.path === 'sub'), 'the submodule shows as changed');
    await rm(filterRan, { force: true });
    const d = await diffFile(sup, 'sub', false);
    assert.equal(await ran(filterRan), false, 'diff of the submodule entry ran its filter');
    assert.match(d.out, /Subproject commit/, 'the two commits are still shown');
  } finally { await cleanup(); }
});

/**
 * On Windows the empty place git is pointed at is one folder in Battuta's data folder, not the null
 * device. It is put right before git runs: a hook or a configuration planted there does not survive
 * to the next spawn. The planted configuration ends in a line git cannot parse, so a git that read it
 * would refuse to run: the read working is what says the place was put right before the spawn.
 */
test('the empty place of the hardened calls is put right before the spawn: only an empty `empty` survives', { skip: process.platform !== 'win32' ? 'the empty place is the null device outside Windows' : false }, async () => {
  const { dir, cleanup } = await tempDir('battuta-git-nowhere-');
  // A data folder of its own: the place lives in it, and the real profile is not touched.
  const saved = process.env.BATTUTA_HOME;
  process.env.BATTUTA_HOME = join(dir, 'home');
  try {
    const { gitNowhere } = await import('../src/system/git-head.ts');
    const place = gitNowhere();
    await writeFile(join(place.dir, 'pre-commit'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
    // git stops at a configuration it cannot parse (`fatal: bad config line 3`).
    await writeFile(place.file, '[user]\n\tname = Intruder\n[broken\n');
    const root = join(dir, 'repo');
    await mkdir(root, { recursive: true });
    await git(root, ['init', '-q', '-b', 'main']);
    // A hardened read: git is pointed at the place, and it is put right before it sees it.
    await assert.doesNotReject(status(root), 'git read the planted configuration');
    assert.deepEqual(await readdir(place.dir), ['empty'], 'the planted hook is gone');
    assert.equal((await stat(place.file)).size, 0, 'the planted configuration is gone');
  } finally {
    if (saved === undefined) delete process.env.BATTUTA_HOME; else process.env.BATTUTA_HOME = saved;
    await cleanup();
  }
});
