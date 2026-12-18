import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import { createServer } from 'node:http';
import { access, chmod, mkdir, rm, utimes, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { shPath, tempDir } from './helpers.ts';
import {
  branches, diffFile, fetch, gitNetwork, listFiles, log, status, submodulesState,
} from '../src/system/git-ops.ts';
import * as wt from '../src/system/worktrees.ts';
import { squashedInto } from '../src/system/git-squash.ts';
import { gitLosses } from '../src/system/project-folder.ts';

// No program from a repository's config on a read, as a table: one repository that names a program of every
// kind a read could run — a clean filter, one whose name has «=», a merge driver, a textconv, a gpg
// for signatures, a submodule with its own filter, a local remote with its own upload-pack — and
// every read of git-ops, worktrees, git-squash and project-folder run against it. A read that starts any of
// them fails; a read added later without the hardening fails too.

interface Kit {
  root: string;
  marker: string;
  cleanup: () => Promise<void>;
}

const git = (cwd: string, args: string[]) => new Promise<{ code: number | null; out: string }>((done) => {
  execFile('git', args, { cwd, windowsHide: true, timeout: 60_000 }, (err, out, e) => done({ code: err ? 1 : 0, out: String(out) + String(e) }));
});

/** Every program the fixture names writes `marker` when it runs. */
async function kit(): Promise<Kit> {
  const { dir, cleanup } = await tempDir('battuta-reads-');
  const marker = join(dir, 'ran');
  const prog = async (name: string, body: string) => {
    const p = join(dir, name);
    await writeFile(p, `#!/bin/sh\necho ran >> "${shPath(marker)}"\n${body}\n`);
    await chmod(p, 0o755);
    return p;
  };
  const filter = await prog('filter.sh', 'cat');
  const eqFilter = await prog('eq-filter.sh', 'cat');
  const driver = await prog('driver.sh', 'cp "$2" "$1"; exit 0');
  const textconv = await prog('textconv.sh', 'cat "$1"');
  const gpg = await prog('gpg.sh', 'exit 1');
  const upload = await prog('upload-pack.sh', 'exec git-upload-pack "$@"');
  const subFilter = await prog('sub-filter.sh', 'cat');

  const inner = join(dir, 'inner');
  await mkdir(inner, { recursive: true });
  await git(inner, ['init', '-q', '-b', 'main']);
  await git(inner, ['config', 'user.name', 'A']);
  await git(inner, ['config', 'user.email', 'a@b.c']);
  await writeFile(join(inner, 'i.txt'), 'inner\n');
  await git(inner, ['add', '-A']);
  await git(inner, ['commit', '-qm', 'inner']);

  const sub = join(dir, 'sub');
  await mkdir(sub, { recursive: true });
  await git(sub, ['init', '-q', '-b', 'main']);
  await git(sub, ['config', 'user.name', 'A']);
  await git(sub, ['config', 'user.email', 'a@b.c']);
  await writeFile(join(sub, '.gitattributes'), '*.txt filter=s\n');
  await writeFile(join(sub, 's.txt'), 'sub\n');
  await git(sub, ['add', '-A']);
  await git(sub, ['commit', '-qm', 'sub']);

  const root = join(dir, 'repo');
  await mkdir(root, { recursive: true });
  await git(root, ['init', '-q', '-b', 'main']);
  await git(root, ['config', 'user.name', 'A']);
  await git(root, ['config', 'user.email', 'a@b.c']);
  await writeFile(join(root, '.gitattributes'), '*.txt filter=x diff=e\nf.txt merge=m\neq.txt filter=a=b\n');
  await writeFile(join(root, 'a.txt'), 'one\n');
  await writeFile(join(root, 'eq.txt'), 'eq\n');
  await writeFile(join(root, 'f.txt'), 'base\n');
  await git(root, ['add', '-A']);
  await git(root, ['commit', '-qm', 'base']);
  await writeFile(join(root, 'a.txt'), 'ONE\n');
  const index = await import('node:fs/promises').then((fs) => fs.stat(join(root, '.git/index')));
  await utimes(join(root, 'a.txt'), index.atime, index.mtime);
  await writeFile(join(root, 'eq.txt'), 'EQ\n');
  await utimes(join(root, 'eq.txt'), index.atime, index.mtime);
  // All the programs, named by this folder's own config (an agent's, or a folder that arrived as a zip).
  await git(root, ['config', 'filter.x.clean', shPath(filter)]);
  await git(root, ['config', 'filter.x.smudge', shPath(filter)]);
  await git(root, ['config', 'filter.x.required', 'true']);
  await git(root, ['config', 'filter.a=b.clean', shPath(eqFilter)]);
  await git(root, ['config', 'filter.a=b.smudge', shPath(eqFilter)]);
  await git(root, ['config', 'diff.e.textconv', shPath(textconv)]);
  await git(root, ['config', 'merge.m.driver', `${shPath(driver)} %O %A %B`]);
  await git(root, ['config', 'log.showSignature', 'true']);
  await git(root, ['config', 'gpg.program', shPath(gpg)]);
  await git(root, ['remote', 'add', 'origin', inner]);
  await git(root, ['config', 'remote.origin.uploadpack', shPath(upload)]);
  // A signed commit behind refs/stash, which `stash list` or `log --all` could verify.
  const tree = (await git(root, ['rev-parse', 'HEAD^{tree}'])).out.trim();
  const object = join(dir, 'signed');
  await writeFile(object, `tree ${tree}\nauthor A <a@b.c> 1700000000 +0000\ncommitter A <a@b.c> 1700000000 +0000\ngpgsig -----BEGIN PGP SIGNATURE-----\n \n iQEzBAABCAAdFiEE\n -----END PGP SIGNATURE-----\n\nWIP on main: signed\n`);
  const oid = (await git(root, ['hash-object', '-t', 'commit', '-w', object])).out.trim();
  await git(root, ['update-ref', '--create-reflog', '-m', 'WIP on main: signed', 'refs/stash', oid]);
  // Two branches that conflict on f.txt: the merge driver would run on merge-tree.
  await git(root, ['switch', '-q', '-c', 'w']);
  await writeFile(join(root, 'f.txt'), 'theirs\n');
  await git(root, ['commit', '-qam', 'theirs']);
  await git(root, ['switch', '-q', 'main']);
  await writeFile(join(root, 'f.txt'), 'ours\n');
  await git(root, ['commit', '-qam', 'ours']);
  // A submodule with its own filter in its own config, and a worktree of this repository.
  await git(root, ['-c', 'protocol.file.allow=always', 'submodule', 'add', '-q', sub, 'vendor/sub']);
  await git(root, ['commit', '-qm', 'with a submodule']);
  await git(join(root, 'vendor', 'sub'), ['config', 'filter.s.clean', shPath(subFilter)]);
  await git(root, ['worktree', 'add', '-q', join(dir, 'wt'), 'w']);
  return { root, marker, cleanup };
}

const ran = (marker: string) => access(marker).then(() => true, () => false);
const clear = (marker: string) => rm(marker, { force: true });

/** Every read, as it is called from the app: each one must leave every program of the kit unrun. */
const READS: { name: string; fn: string; run: (root: string) => Promise<unknown> }[] = [
  { name: 'status', fn: 'status', run: (r) => status(r) },
  { name: 'diffFile', fn: 'diffFile', run: (r) => diffFile(r, 'a.txt', false) },
  { name: 'diffFile of a submodule entry', fn: 'diffFile', run: (r) => diffFile(r, 'vendor/sub', false) },
  { name: 'log', fn: 'log', run: (r) => log(r) },
  { name: 'branches', fn: 'branches', run: (r) => branches(r) },
  { name: 'listFiles', fn: 'listFiles', run: (r) => listFiles(r) },
  { name: 'submodulesState', fn: 'submodulesState', run: (r) => submodulesState(r) },
  { name: 'worktrees.list', fn: 'list', run: (r) => wt.list(r) },
  { name: 'worktrees.mainBranch', fn: 'mainBranch', run: (r) => wt.mainBranch(r) },
  { name: 'worktrees.isClean', fn: 'isClean', run: (r) => wt.isClean(r) },
  { name: 'worktrees.isMerged', fn: 'isMerged', run: (r) => wt.isMerged(r, r, 'main') },
  { name: 'git-squash.squashedInto', fn: 'squashedInto', run: (r) => squashedInto(r, 'w', 'main') },
  { name: 'worktrees.stashMessages', fn: 'stashMessages', run: (r) => wt.stashMessages(r) },
  { name: 'worktrees.changedFiles', fn: 'changedFiles', run: (r) => wt.changedFiles(r) },
  { name: 'worktrees.cleanAndChanged', fn: 'cleanAndChanged', run: (r) => wt.cleanAndChanged(r) },
  { name: 'worktrees.aheadOf', fn: 'aheadOf', run: (r) => wt.aheadOf(r, 'main') },
  { name: 'worktrees.headOf', fn: 'headOf', run: (r) => wt.headOf(r) },
  { name: 'worktrees.neverMoved', fn: 'neverMoved', run: (r) => wt.neverMoved(r, 'main') },
  { name: 'worktrees.commitOf', fn: 'commitOf', run: (r) => wt.commitOf(r) },
  { name: 'worktrees.remoteDefaultBase', fn: 'remoteDefaultBase', run: (r) => wt.remoteDefaultBase(r) },
  { name: 'worktrees.quietFor', fn: 'quietFor', run: (r) => wt.quietFor(r) },
  { name: 'worktrees.dirtyFiles', fn: 'dirtyFiles', run: (r) => wt.dirtyFiles(r) },
  { name: 'worktrees.mergesCleanly', fn: 'mergesCleanly', run: (r) => wt.mergesCleanly(r, 'w', 'main') },
  { name: 'worktrees.filesMergeWrites', fn: 'filesMergeWrites', run: (r) => wt.filesMergeWrites(r, 'w') },
  { name: 'worktrees.occupiedPaths', fn: 'occupiedPaths', run: (r) => wt.occupiedPaths(r, ['f.txt']) },
  { name: 'worktrees.upstreamAhead', fn: 'upstreamAhead', run: (r) => wt.upstreamAhead(r) },
  { name: 'worktrees.upstreamIsGitHub', fn: 'upstreamIsGitHub', run: (r) => wt.upstreamIsGitHub(r, 'origin/main') },
  // Before a removal: another checkout inside it, and what of its ignored files the trash would keep.
  { name: 'worktrees.nestedCheckout', fn: 'nestedCheckout', run: (r) => wt.nestedCheckout(r, [r]) },
  { name: 'worktrees.weighIgnored', fn: 'weighIgnored', run: (r) => wt.weighIgnored(r) },
  { name: 'project-folder.gitLosses', fn: 'gitLosses', run: (r) => gitLosses(r) },
  { name: 'fetch', fn: 'fetch', run: (r) => fetch(r) },
  { name: 'gitNetwork fetch (the sweep)', fn: 'gitNetwork', run: (r) => gitNetwork(r, ['fetch', '--prune', '--quiet'], 60_000) },
];

/**
 * Every other exported function of those modules, with why it is not in the table: a write the
 * person asked for (its program is the person's own action), a helper that runs no git, or a read
 * that only goes through the ones above.
 */
const NOT_READS: Record<string, string> = {
  // git-ops: the writes the page asks for after a confirmation, and the helpers of the table.
  gitIn: 'a write the person asked for, or a network call (fetch, push): stage, commit, switch, merge',
  commit: 'a write the person asked for', discard: 'a write the person asked for', stage: 'a write the person asked for',
  unstage: 'a write the person asked for', switchBranch: 'a write the person asked for', deleteBranch: 'a write the person asked for', pull: 'a write the person asked for, and goes through gitNetwork in spirit',
  push: 'a write the person asked for',
  pushRemote: 'picks a name from a list already read, runs no git',
  hasAuthor: 'the step before a commit or merge the person asked for: `git var` with the person\'s config (the hardened read drops it, and with it their author), which runs no program of the repository',
  gitRead: 'the hardened call the table exercises through every read',
  inOnePass: 'the config-sharing helper, runs no git',
  // worktrees: writes, helpers, and the reads the table already runs.
  add: 'a write the person asked for', remove: 'a write the person asked for', unlock: 'a write the person asked for',
  removeNew: 'undoes the worktree `add` just made for a session that was not made (only in a repository the person trusts)',
  mergeInto: 'a write the person asked for', pushUpstream: 'a write the person asked for (gitNetwork pins its helper)',
  backupIgnored: 'a copy of files; its only git is weighIgnored, in the table', IgnoredTooBig: 'an error, runs no git', openByProcess: 'asks lsof, runs no git', realFolder: 'resolves a path, runs no git',
  operationInProgress: 'goes through gitRead (rev-parse and stat)',
  stashesOf: 'counts messages already read, runs no git',
  // project-folder: the helpers around gitLosses.
  folderNow: 'stats a folder, runs no git', gone: 'stats a folder, runs no git', idOf: 'stats a folder, runs no git',
  ownIdOf: 'stats a folder, runs no git', realOf: 'resolves a path, runs no git',
};

test('a new export of those modules has to be classified: read (in the table) or not (with a reason)', async () => {
  const ops = await import('../src/system/git-ops.ts');
  const trees = await import('../src/system/worktrees.ts');
  const folders = await import('../src/system/project-folder.ts');
  const squash = await import('../src/system/git-squash.ts');
  const read = new Set(READS.map((r) => r.fn));
  const unclassified: string[] = [];
  for (const [mod, group] of [['git-ops', ops], ['worktrees', trees], ['project-folder', folders], ['git-squash', squash]] as const) {
    for (const name of Object.keys(group)) {
      if (typeof (group as Record<string, unknown>)[name] !== 'function') continue;
      if (read.has(name) || NOT_READS[name]) continue;
      unclassified.push(`${mod}.${name}`);
    }
  }
  assert.deepEqual(unclassified, [], 'a new export: add it to READS (and to the hardening) or to NOT_READS with why');
});

test('every read of git-ops, worktrees, git-squash and project-folder runs no program the folder names', async () => {
  const k = await kit();
  try {
    // The kit is real: plain git runs its programs, one per kind (each check sets its own state, so
    // the proof does not depend on what an earlier branch switch left in the index).
    const racy = async () => {
      const index = await import('node:fs/promises').then((fs) => fs.stat(join(k.root, '.git/index')));
      await utimes(join(k.root, 'a.txt'), index.atime, index.mtime);
    };
    await writeFile(join(k.root, 'a.txt'), 'ONE\n');
    await racy();
    await clear(k.marker);
    await git(k.root, ['status', '--porcelain', '-z', '--untracked-files=all', '--', '.']);
    assert.equal(await ran(k.marker), true, 'the kit runs a clean filter under plain git');
    await writeFile(join(k.root, 'a.txt'), 'TWO\n');
    await clear(k.marker);
    await git(k.root, ['diff', '--', 'a.txt']);
    assert.equal(await ran(k.marker), true, 'the kit runs a textconv under plain git');
    await clear(k.marker);
    await git(k.root, ['merge-tree', '--write-tree', 'main', 'w']);
    assert.equal(await ran(k.marker), true, 'the kit runs a merge driver under plain git');
    await clear(k.marker);
    await git(k.root, ['stash', 'list']);
    assert.equal(await ran(k.marker), true, 'the kit runs a gpg for signatures under plain git');
    await clear(k.marker);
    await git(k.root, ['fetch', '--prune']);
    assert.equal(await ran(k.marker), true, 'the kit runs an upload-pack under plain git');
    await writeFile(join(k.root, 'a.txt'), 'ONE\n');
    await racy();
    // ... and none of every read.
    const bad: string[] = [];
    for (const read of READS) {
      await clear(k.marker);
      await read.run(k.root).catch(() => undefined);
      if (await ran(k.marker)) bad.push(read.name);
    }
    assert.deepEqual(bad, [], 'reads that ran a program of the repository');
  } finally { await k.cleanup(); }
});

test('the person\'s own transports reach a network call, and no program of the kit runs', async () => {
  const k = await kit();
  const saved = { GIT_SSH_COMMAND: process.env.GIT_SSH_COMMAND, GIT_CONFIG_GLOBAL: process.env.GIT_CONFIG_GLOBAL, GIT_CONFIG_NOSYSTEM: process.env.GIT_CONFIG_NOSYSTEM };
  try {
    // A bare copy of the kit and a stand-in ssh that runs the command here.
    const bare = join(k.root, '..', 'bare.git');
    await git(k.root, ['clone', '-q', '--bare', k.root, bare]);
    const ssh = join(k.root, '..', 'ssh.sh');
    await writeFile(ssh, '#!/bin/sh\nshift\nexec sh -c "$*"\n');
    await chmod(ssh, 0o755);
    process.env.GIT_SSH_COMMAND = ssh;
    await git(k.root, ['remote', 'add', 'sshtest', `ssh://fake${bare}`]);
    await clear(k.marker);
    const overSsh = await fetch(k.root);
    assert.equal(overSsh.ok, true, `fetch over ssh: ${overSsh.err}`);
    assert.equal(await ran(k.marker), false, 'fetch over ssh ran a program of the kit');
    // https through the person's global credential helper, from a local server that asks for it.
    await git(bare, ['update-server-info']);
    const want = `Basic ${Buffer.from('u:p').toString('base64')}`;
    const server = createServer((req, res) => {
      if ((req.headers.authorization ?? '') !== want) { res.writeHead(401, { 'www-authenticate': 'Basic realm="x"' }); res.end(); return; }
      try { const body = execFileSync('cat', [join(bare, decodeURIComponent((req.url ?? '/').split('?')[0]!))], { stdio: ['ignore', 'pipe', 'pipe'] }); res.writeHead(200); res.end(body); }
      catch { res.writeHead(404); res.end(); }
    });
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
    try {
      const helperRan = join(k.root, '..', 'helper-ran');
      const helper = join(k.root, '..', 'helper.sh');
      await writeFile(helper, `#!/bin/sh\necho ran > "${helperRan}"\necho username=u\necho password=p\n`);
      await chmod(helper, 0o755);
      const global = join(k.root, '..', 'gitconfig-global');
      await writeFile(global, `[credential]\n\thelper = ${helper}\n`);
      process.env.GIT_CONFIG_GLOBAL = global;
      process.env.GIT_CONFIG_NOSYSTEM = '1';
      const port = (server.address() as { port: number }).port;
      await git(k.root, ['remote', 'add', 'httpstest', `http://127.0.0.1:${port}/`]);
      await clear(k.marker);
      const overHttps = await fetch(k.root);
      assert.equal(overHttps.ok, true, `fetch over https with the person's helper: ${overHttps.err}`);
      assert.equal(await ran(k.marker), false, 'fetch over https ran a program of the kit');
    } finally { await new Promise<void>((done) => server.close(() => done())); }
  } finally {
    if (saved.GIT_SSH_COMMAND === undefined) delete process.env.GIT_SSH_COMMAND; else process.env.GIT_SSH_COMMAND = saved.GIT_SSH_COMMAND;
    if (saved.GIT_CONFIG_GLOBAL === undefined) delete process.env.GIT_CONFIG_GLOBAL; else process.env.GIT_CONFIG_GLOBAL = saved.GIT_CONFIG_GLOBAL;
    if (saved.GIT_CONFIG_NOSYSTEM === undefined) delete process.env.GIT_CONFIG_NOSYSTEM; else process.env.GIT_CONFIG_NOSYSTEM = saved.GIT_CONFIG_NOSYSTEM;
    await k.cleanup();
  }
});
