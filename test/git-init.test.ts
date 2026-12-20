import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmod, lstat, mkdir, readdir, readFile, realpath, rename, rm, writeFile, open, stat, symlink } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { planInit, initRepo, landRepo, looksSecret, syncedService, DEFAULT_GITIGNORE, INIT_MESSAGE, BIG_FILE } from '../src/system/git-init.ts';
import { tempDir, underDiskRoot } from './helpers.ts';

// Never the machine's git config nor its identity: an empty global config, no system config.
let fakeHome = '';
before(async () => {
  const { dir } = await tempDir('battuta-gitinit-home-');
  fakeHome = await realpath(dir);
  await writeFile(join(fakeHome, '.gitconfig'), '');
  process.env.HOME = fakeHome;
  process.env.GIT_CONFIG_GLOBAL = join(fakeHome, '.gitconfig');
  process.env.GIT_CONFIG_NOSYSTEM = '1';
  for (const k of ['GIT_AUTHOR_NAME', 'GIT_AUTHOR_EMAIL', 'GIT_COMMITTER_NAME', 'GIT_COMMITTER_EMAIL', 'EMAIL', 'GIT_DIR', 'GIT_WORK_TREE']) delete process.env[k];
});
// The fake home went with the rest: this file used to leave one in tmp on every run.
after(async () => { if (fakeHome) await rm(fakeHome, { recursive: true, force: true }).catch(() => {}); });

const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, stdio: 'pipe' }).toString().trim();
const opts = () => ({ home: fakeHome, forbidden: [join(fakeHome, '.ssh')] });
const who = { name: 'Ana Prueba', email: 'ana@example.invalid' };

async function folder(files: Record<string, string> = {}): Promise<{ dir: string; cleanup: () => Promise<void> }> {
  const t = await tempDir();
  const dir = join(await realpath(t.dir), 'proyecto');
  await mkdir(dir);
  for (const [p, text] of Object.entries(files)) { await mkdir(join(dir, p, '..'), { recursive: true }); await writeFile(join(dir, p), text); }
  return { dir, cleanup: t.cleanup };
}

test('a plain folder becomes a repo on main, with the basic .gitignore and a first commit of everything', async () => {
  const { dir, cleanup } = await folder({ 'README.md': '# hola\n', 'src/a.js': 'x\n', '.DS_Store': 'junk', 'node_modules/p/i.js': 'dep', '.env.local': 'SECRET=1' });
  try {
    const plan = await planInit(dir, opts());
    assert.equal(plan.refused, null);
    assert.equal(plan.hasGitignore, false);
    assert.equal(plan.identity, null, 'no identity anywhere');
    // What the first commit takes: the files plus the .gitignore it writes, never the ignored ones.
    assert.equal(plan.files, 3);
    assert.equal(plan.tooBig, false);
    const r = await initRepo(dir, { ...opts(), identity: who });
    assert.deepEqual(r, { ok: true });
    assert.equal(git(dir, 'symbolic-ref', '--short', 'HEAD'), 'main');
    assert.equal(await readFile(join(dir, '.gitignore'), 'utf8'), DEFAULT_GITIGNORE);
    assert.equal(git(dir, 'log', '--format=%s'), INIT_MESSAGE);
    assert.deepEqual(git(dir, 'ls-files').split('\n').sort(), ['.gitignore', 'README.md', 'src/a.js']);
    assert.equal(git(dir, 'status', '--porcelain'), '', 'nothing left out');
    assert.equal(git(dir, 'log', '--format=%an <%ae>'), 'Ana Prueba <ana@example.invalid>');
    // Without a template, its usual folders are there all the same (empty), for tools that write in them.
    for (const d of ['hooks', 'info']) assert.ok((await stat(join(dir, '.git', d))).isDirectory(), d);
    // The gitdir was built outside, but the repo does not keep that path pinned: the folder
    // can move and the repository still works.
    assert.throws(() => git(dir, 'config', '--get', 'core.worktree'));
    const elsewhere = `${dir}-movido`;
    await rename(dir, elsewhere);
    try {
      assert.equal(git(elsewhere, 'status', '--porcelain'), '', 'works after the folder moved');
      assert.equal(git(elsewhere, 'log', '--format=%s'), INIT_MESSAGE);
    } finally { await rename(elsewhere, dir); }
  } finally { await cleanup(); }
});

// Windows needs rights to make a link.
test('a project reached through a link works on the folder it points to', { skip: process.platform === 'win32' && 'symbolic links need a privilege on Windows' }, async () => {
  const { dir, cleanup } = await folder({ 'a.txt': 'a' });
  try {
    const link = join(dir, '..', 'enlace');
    await symlink(dir, link);
    const plan = await planInit(link, opts());
    assert.equal(plan.refused, null);
    assert.equal(plan.folder, dir);
    assert.deepEqual(await initRepo(link, { ...opts(), identity: who }), { ok: true });
    assert.equal(git(dir, 'log', '--format=%s'), INIT_MESSAGE);
  } finally { await cleanup(); }
});

test('an existing .gitignore is kept as it is', async () => {
  const { dir, cleanup } = await folder({ '.gitignore': 'dist/\n', 'dist/out.js': '1', 'node_modules/x.js': 'kept: not in this .gitignore', 'a.txt': 'a' });
  try {
    const plan = await planInit(dir, opts());
    assert.equal(plan.hasGitignore, true);
    assert.equal(plan.files, 3, '.gitignore, a.txt and node_modules/x.js');
    assert.deepEqual(await initRepo(dir, { ...opts(), identity: who }), { ok: true });
    assert.equal(await readFile(join(dir, '.gitignore'), 'utf8'), 'dist/\n');
    assert.deepEqual(git(dir, 'ls-files').split('\n').sort(), ['.gitignore', 'a.txt', 'node_modules/x.js']);
  } finally { await cleanup(); }
});

test('without an identity it asks; the one given is stored in the repo, never in the global config', async () => {
  const { dir, cleanup } = await folder({ 'a.txt': 'a' });
  try {
    assert.equal((await planInit(dir, opts())).identity, null);
    assert.deepEqual(await initRepo(dir, opts()), { ok: false, error: 'no-identity' });
    await assert.rejects(stat(join(dir, '.git')), 'nothing done when it refuses');
    assert.deepEqual(await initRepo(dir, { ...opts(), identity: who }), { ok: true });
    assert.equal(git(dir, 'config', '--local', 'user.name'), who.name);
    assert.equal(git(dir, 'config', '--local', 'user.email'), who.email);
    assert.equal(await readFile(process.env.GIT_CONFIG_GLOBAL!, 'utf8'), '', 'the global config is untouched');
  } finally { await cleanup(); }
});

test('with an identity in git it is used and nothing is asked', async () => {
  const { dir, cleanup } = await folder({ 'a.txt': 'a' });
  const global = process.env.GIT_CONFIG_GLOBAL!;
  try {
    await writeFile(global, '[user]\n\tname = Global Persona\n\temail = global@example.invalid\n');
    assert.deepEqual((await planInit(dir, opts())).identity, { name: 'Global Persona', email: 'global@example.invalid' });
    assert.deepEqual(await initRepo(dir, opts()), { ok: true });
    assert.equal(git(dir, 'log', '--format=%an'), 'Global Persona');
    assert.throws(() => git(dir, 'config', '--local', 'user.name'), 'no local identity written');
  } finally { await writeFile(global, ''); await cleanup(); }
});

test('a bad identity is refused before anything is done', async () => {
  const { dir, cleanup } = await folder({ 'a.txt': 'a' });
  try {
    for (const identity of [{ name: '', email: 'a@b.c' }, { name: 'A\nB', email: 'a@b.c' }, { name: 'A', email: 'nope' }, { name: 'A', email: 'a b@c.d' }]) {
      assert.deepEqual(await initRepo(dir, { ...opts(), identity }), { ok: false, error: 'bad-identity' });
    }
    await assert.rejects(stat(join(dir, '.git')));
  } finally { await cleanup(); }
});

test('synced folders are told apart by their path, and the plan warns', async () => {
  const h = '/h';
  assert.equal(syncedService(join(h, 'Library', 'Mobile Documents', 'com~apple~CloudDocs', 'p'), h), 'iCloud');
  assert.equal(syncedService(join(h, 'Library', 'CloudStorage', 'Dropbox', 'p'), h), 'Dropbox');
  assert.equal(syncedService(join(h, 'Library', 'CloudStorage', 'OneDrive-Empresa', 'p'), h), 'OneDrive');
  assert.equal(syncedService(join(h, 'Library', 'CloudStorage', 'GoogleDrive-a@b.c', 'Mi unidad', 'p'), h), 'Google Drive');
  assert.equal(syncedService(join(h, 'Library', 'CloudStorage', 'Box-Box', 'p'), h), 'Box');
  assert.equal(syncedService(join(h, 'Dropbox', 'p'), h), 'Dropbox');
  assert.equal(syncedService(join(h, 'OneDrive - Empresa', 'p'), h), 'OneDrive');
  assert.equal(syncedService(join(h, 'Google Drive', 'p'), h), 'Google Drive');
  assert.equal(syncedService(join(h, 'Projects', 'p'), h), null);
  assert.equal(syncedService(join(h, 'Projects', 'dropbox-sdk'), h), null);
  const t = await tempDir();
  try {
    const dir = join(await realpath(t.dir), 'Dropbox', 'notas');
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, 'a.txt'), 'a');
    const plan = await planInit(dir, opts());
    assert.equal(plan.synced, 'Dropbox');
    assert.equal(plan.refused, null, 'it warns, and still allows');
    assert.deepEqual(await initRepo(dir, { ...opts(), identity: who }), { ok: true });
  } finally { await t.cleanup(); }
});

test('a very big file is warned about, and the commit waits for the user to go on', async () => {
  const { dir, cleanup } = await folder({ 'a.txt': 'a' });
  try {
    // A sparse file: big for git, nothing on the disk.
    const f = await open(join(dir, 'video.mov'), 'w');
    await f.truncate(BIG_FILE + 1);
    await f.close();
    const plan = await planInit(dir, opts());
    assert.equal(plan.tooBig, true);
    assert.deepEqual(plan.big, [{ path: 'video.mov', bytes: BIG_FILE + 1 }]);
    assert.ok(plan.bytes > BIG_FILE);
    assert.deepEqual(await initRepo(dir, { ...opts(), identity: who }), { ok: false, error: 'too-big' });
    await assert.rejects(stat(join(dir, '.git')), 'nothing done until the user goes on');
    await assert.rejects(stat(join(dir, '.gitignore')));
    assert.deepEqual(await initRepo(dir, { ...opts(), identity: who, confirmBig: true }), { ok: true }, 'the user goes on');
    assert.ok(git(dir, 'ls-files').split('\n').includes('video.mov'));
  } finally { await cleanup(); }
});

test('refusals: already a repo, inside another repo, the home folder, a forbidden or top folder, a missing one', async () => {
  const t = await tempDir();
  try {
    const base = await realpath(t.dir);
    const repo = join(base, 'repo');
    await mkdir(join(repo, 'sub'), { recursive: true });
    git(repo, 'init', '-q', '-b', 'main');
    assert.equal((await planInit(repo, opts())).refused, 'already-repo');
    const inside = await planInit(join(repo, 'sub'), opts());
    assert.equal(inside.refused, 'inside-repo');
    assert.equal(inside.parentRepo, repo);
    assert.deepEqual(await initRepo(join(repo, 'sub'), { ...opts(), identity: who }), { ok: false, error: 'inside-repo' });
    await assert.rejects(stat(join(repo, 'sub', '.git')));
    // A broken .git (a file, a half copied folder) is not touched either.
    const broken = join(base, 'broken');
    await mkdir(broken);
    await writeFile(join(broken, '.git'), 'gitdir: /nowhere\n');
    assert.equal((await planInit(broken, opts())).refused, 'already-repo');
    assert.equal((await planInit(fakeHome, opts())).refused, 'home');
    await mkdir(join(fakeHome, '.ssh'), { recursive: true });
    assert.equal((await planInit(join(fakeHome, '.ssh'), opts())).refused, 'forbidden');
    // Spelt with other case, or with a long s, on a disk that does not tell them apart: the same.
    for (const name of ['.SSH', '.\u017f\u017fh']) {
      await mkdir(join(fakeHome, name, 'keys'), { recursive: true });
      assert.equal((await planInit(join(fakeHome, name, 'keys'), opts())).refused, 'forbidden', name);
    }
    assert.equal((await planInit('/', opts())).refused, 'forbidden');
    assert.equal((await planInit(join(fakeHome, '..'), opts())).refused, 'forbidden', 'a folder holding the home folder');
    assert.equal((await planInit(join(base, 'nope'), opts())).refused, 'not-found');
    assert.equal((await planInit('relative/path', opts())).refused, 'not-found');
  } finally { await t.cleanup(); }
});

test('a folder right under the disk root has its own reason', async () => {
  assert.equal((await planInit(underDiskRoot(), opts())).refused, 'top-level');
});

test('files that look like keys are named, and the commit waits for the user to go on', async () => {
  const { dir, cleanup } = await folder({
    'a.txt': 'a', 'id_rsa': 'k', 'id_rsa.pub': 'public, meant to be shared', 'certs/server.pem': 'k', 'config/credentials.json': '{}', '.npmrc': 'k', 'gcp-service-account-prod.json': '{}',
    '.env.example': 'KEY=', '.env.local': 'ignored by the basic .gitignore',
  });
  try {
    const plan = await planInit(dir, opts());
    assert.deepEqual(plan.suspicious, ['.npmrc', 'certs/server.pem', 'config/credentials.json', 'gcp-service-account-prod.json', 'id_rsa']);
    assert.deepEqual(await initRepo(dir, { ...opts(), identity: who }), { ok: false, error: 'suspicious' });
    await assert.rejects(stat(join(dir, '.git')), 'nothing done until the user goes on');
    assert.deepEqual(await initRepo(dir, { ...opts(), identity: who, confirmSecrets: true }), { ok: true });
    const files = git(dir, 'ls-files').split('\n');
    assert.ok(files.includes('.env.example'), 'the example of .env goes in');
    assert.ok(!files.includes('.env.local'));
  } finally { await cleanup(); }
});

test('an .env that its own .gitignore lets through looks like a key', async () => {
  const { dir, cleanup } = await folder({ '.gitignore': 'dist/\n', '.env': 'SECRET=1', '.env.sample': 'KEY=' });
  try {
    assert.deepEqual((await planInit(dir, opts())).suspicious, ['.env']);
  } finally { await cleanup(); }
});

test('a repository inside the folder is refused, named; an ignored one is not', async () => {
  const { dir, cleanup } = await folder({ 'a.txt': 'a', 'lib/other/x.txt': 'x', 'node_modules/pkg/i.js': 'x' });
  try {
    git(join(dir, 'lib', 'other'), 'init', '-q');
    git(join(dir, 'node_modules', 'pkg'), 'init', '-q');
    const plan = await planInit(dir, opts());
    assert.equal(plan.refused, 'contains-repo');
    assert.deepEqual(plan.nestedRepos, ['lib/other']);
    assert.deepEqual(await initRepo(dir, { ...opts(), identity: who }), { ok: false, error: 'contains-repo' });
    await assert.rejects(stat(join(dir, '.git')));
  } finally { await cleanup(); }
});

// The hooks and the signing program are shell scripts.
test('signing, hooks and templates of the user\'s config do not stop or hang the first commit', { skip: process.platform === 'win32' }, async () => {
  const { dir, cleanup } = await folder({ 'a.txt': 'a' });
  try {
    const hooks = join(fakeHome, 'hooks');
    const template = join(fakeHome, 'template', 'hooks');
    await mkdir(template, { recursive: true });
    await mkdir(hooks, { recursive: true });
    const marker = join(fakeHome, 'hook-ran');
    for (const d of [hooks, template]) {
      await writeFile(join(d, 'pre-commit'), '#!/bin/sh\nexit 1\n', { mode: 0o755 });
      await writeFile(join(d, 'post-commit'), `#!/bin/sh\ntouch '${marker}'\nsleep 600\n`, { mode: 0o755 });
      await writeFile(join(d, 'post-index-change'), `#!/bin/sh\ntouch '${marker}'\nsleep 600\n`, { mode: 0o755 });
    }
    await writeFile(process.env.GIT_CONFIG_GLOBAL!, `[core]\n\thooksPath = ${hooks}\n[init]\n\ttemplateDir = ${join(fakeHome, 'template')}\n[commit]\n\tgpgsign = true\n[gpg]\n\tprogram = /usr/bin/false\n`);
    assert.deepEqual(await initRepo(dir, { ...opts(), identity: who }), { ok: true });
    assert.equal(git(dir, 'log', '--format=%s'), INIT_MESSAGE);
    await assert.rejects(stat(marker), 'no hook ran');
  } finally { await writeFile(process.env.GIT_CONFIG_GLOBAL!, ''); await cleanup(); }
});

// An unreadable file makes `git add` fail (not as root, who reads everything; not on Windows).
test('a failed step leaves the folder as it was', { skip: process.platform === 'win32' ? 'Windows has no POSIX permission bits: chmod cannot make a file unreadable there' : process.getuid?.() === 0 ? 'root reads everything' : false }, async () => {
  const { dir, cleanup } = await folder({ 'a.txt': 'a', 'locked.txt': 'x' });
  try {
    await chmod(join(dir, 'locked.txt'), 0o000);
    const r = await initRepo(dir, { ...opts(), identity: who });
    assert.equal(r.ok, false);
    assert.equal(!r.ok && r.error, 'git');
    await assert.rejects(stat(join(dir, '.git')), 'the new .git is removed');
    await assert.rejects(stat(join(dir, '.gitignore')), 'and the .gitignore it wrote');
    assert.equal(await readFile(join(dir, 'a.txt'), 'utf8'), 'a');
  } finally { await chmod(join(dir, 'locked.txt'), 0o644).catch(() => {}); await cleanup(); }
});

// A folder that cannot be written (root writes anyway; Windows has no such mode bits).
test('a read-only folder says why, never «already a repository»', { skip: process.platform === 'win32' ? 'Windows has no POSIX permission bits: chmod cannot make a folder read-only there' : process.getuid?.() === 0 ? 'root writes everywhere' : false }, async () => {
  const { dir, cleanup } = await folder({ 'a.txt': 'a' });
  try {
    await chmod(dir, 0o555);
    const r = await initRepo(dir, { ...opts(), identity: who });
    assert.equal(r.ok, false);
    assert.equal(!r.ok && r.error, 'git');
    assert.match(!r.ok ? r.detail ?? '' : '', /EACCES|permission/i);
    assert.equal((await planInit(dir, opts())).refused, null, 'the plan does not say «already a repository» either');
    await assert.rejects(stat(join(dir, '.git')));
  } finally { await chmod(dir, 0o755).catch(() => {}); await cleanup(); }
});

test('a session that starts working meanwhile stops it before the commit', async () => {
  const { dir, cleanup } = await folder({ 'a.txt': 'a' });
  try {
    assert.deepEqual(await initRepo(dir, { ...opts(), identity: who, busy: () => true }), { ok: false, error: 'busy' });
    await assert.rejects(stat(join(dir, '.git')));
    await assert.rejects(stat(join(dir, '.gitignore')));
  } finally { await cleanup(); }
});

// Whether «Iniciar git» has the clone's race: the folder is resolved first and
// then checked and marked with no await in between, so two at once (even written differently) cannot both start.
test('two «Iniciar git» at once on the same folder: one makes the repo, the others are told it is busy', async () => {
  const { dir, cleanup } = await folder({ 'a.txt': 'a' });
  try {
    // Concatenated, not joined: path.join would normalize the «..» before initRepo() sees it.
    const spellings = [dir, `${dir}/`, `${dir}/../proyecto`];
    assert.equal(new Set(spellings).size, 3, 'three different strings reach initRepo()');
    const results = await Promise.all(spellings.map((f) => initRepo(f, { ...opts(), identity: who })));
    assert.equal(results.filter((r) => r.ok).length, 1, JSON.stringify(results));
    for (const r of results.filter((r) => !r.ok)) assert.deepEqual(r, { ok: false, error: 'busy' });
    // The folder is a whole repository: the one first commit, nothing left out.
    assert.equal(git(dir, 'log', '--format=%s'), INIT_MESSAGE);
    assert.deepEqual(git(dir, 'ls-files').split('\n').sort(), ['.gitignore', 'a.txt']);
    assert.equal(git(dir, 'status', '--porcelain'), '');
  } finally { await cleanup(); }
});

test('GIT_DIR and friends in Battuta\'s own environment never send git elsewhere', async () => {
  const { dir, cleanup } = await folder({ 'a.txt': 'a' });
  const other = await tempDir();
  const otherRepo = await realpath(other.dir);
  git(otherRepo, 'init', '-q', '-b', 'main');
  try {
    process.env.GIT_DIR = join(otherRepo, '.git');
    process.env.GIT_WORK_TREE = otherRepo;
    process.env.GIT_INDEX_FILE = join(otherRepo, '.git', 'index');
    assert.equal((await planInit(dir, opts())).refused, null);
    assert.deepEqual(await initRepo(dir, { ...opts(), identity: who }), { ok: true });
  } finally {
    for (const k of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE']) delete process.env[k];
  }
  try {
    assert.equal(git(dir, 'log', '--format=%s'), INIT_MESSAGE);
    assert.throws(() => git(otherRepo, 'log'), 'the other repository got no commit');
  } finally { await cleanup(); await other.cleanup(); }
});

test('the repository is built outside the folder: at every git command there is no .git in it, and its gitdir is elsewhere', { skip: process.platform === 'win32' && 'the stand-in git is a #! sh script, which Windows cannot run as a program' }, async () => {
  const t = await tempDir('battuta-watchgit-');
  const real = execFileSync('/bin/sh', ['-c', 'command -v git']).toString().trim();
  const log = join(t.dir, 'seen.log');
  await writeFile(join(t.dir, 'git'), [
    '#!/bin/sh',
    'cwd=""; gd=""; prev=""',
    'for a in "$@"; do',
    '  [ "$prev" = "-C" ] && cwd="$a"',
    '  case "$a" in --git-dir=*) gd="${a#--git-dir=}" ;; esac',
    '  prev="$a"',
    'done',
    '[ -n "$cwd" ] && [ -e "$cwd/.git" ] && echo "a .git in the folder: $cwd" >> "$LOG"',
    '[ -n "$cwd" ] && [ -n "$gd" ] && case "$gd" in "$cwd"/*) echo "gitdir inside it: $gd" >> "$LOG" ;; esac',
    `exec "${real}" "$@"`,
  ].join('\n') + '\n');
  await chmod(join(t.dir, 'git'), 0o755);
  const { dir, cleanup } = await folder({ 'README.md': '# hola\n' });
  try {
    const out = execFileSync(process.execPath, [join(dirname(fileURLToPath(import.meta.url)), 'repo-init-gitdir.script.ts'), dir, fakeHome], {
      env: { ...process.env, PATH: `${t.dir}:${process.env.PATH}`, LOG: log },
    }).toString().trim().split('\n').pop()!;
    assert.deepEqual(JSON.parse(out), { ok: true });
    assert.equal(await readFile(log, 'utf8').catch(() => ''), '', 'no git command saw a .git in the folder, and every one wrote in a gitdir outside it');
    // It lands at the end, and it is a real repository.
    assert.ok((await stat(join(dir, '.git'))).isDirectory());
    assert.equal(git(dir, 'log', '--format=%s'), INIT_MESSAGE);
    assert.equal(git(dir, 'status', '--porcelain'), '');
  } finally { await cleanup(); await t.cleanup(); }
});

test('the gitdir lands in one step, never touching a .git that appeared meanwhile, and across disks it copies first', async () => {
  const t = await tempDir();
  try {
    // Same disk: one rename.
    const repo = join(t.dir, 'repo.git');
    await mkdir(repo);
    await writeFile(join(repo, 'HEAD'), 'ref: x\n');
    const a = join(t.dir, 'a');
    await mkdir(a);
    const dot = join(a, '.git');
    assert.equal(await landRepo(repo, dot, true), 'ok');
    assert.equal(await readFile(join(dot, 'HEAD'), 'utf8'), 'ref: x\n');
    // A .git that appeared meanwhile is someone else's: left alone, never merged.
    const repo2 = join(t.dir, 'repo2.git');
    await mkdir(repo2);
    await writeFile(join(repo2, 'HEAD'), 'ref: ours\n');
    assert.equal(await landRepo(repo2, dot, true), 'exists');
    assert.equal(await landRepo(repo2, dot, false), 'exists');
    assert.equal(await readFile(join(dot, 'HEAD'), 'utf8'), 'ref: x\n', 'the other .git is untouched');
    // Across disks: a copy under a name of its own and one rename; the throwaway gitdir goes.
    const b = join(t.dir, 'b');
    await mkdir(b);
    await mkdir(join(repo2, 'objects'));
    assert.equal(await landRepo(repo2, join(b, '.git'), false), 'ok');
    assert.ok((await stat(join(b, '.git', 'objects'))).isDirectory());
    assert.equal(await lstat(repo2).then(() => true, () => false), false);
    // A copy that fails halfway leaves nothing behind, in the folder or in the way. The failure is
    // made by an unreadable file, which Windows has no POSIX bits for.
    if (process.platform !== 'win32') {
      const repo3 = join(t.dir, 'repo3.git');
      await mkdir(repo3);
      await writeFile(join(repo3, 'secret'), 'x');
      await chmod(join(repo3, 'secret'), 0o000);
      const c = join(t.dir, 'c');
      await mkdir(c);
      assert.equal(await landRepo(repo3, join(c, '.git'), false), 'failed');
      assert.deepEqual(await readdir(c), [], 'no half copy nor a staging name');
      await chmod(join(repo3, 'secret'), 0o600);
    }
  } finally { await t.cleanup(); }
});

test('Claude Code\'s credentials file, with its leading dot, looks like a key', () => {
  for (const p of ['.credentials.json', 'x/.credentials.json', 'credentials.json', '.Credentials.JSON']) assert.equal(looksSecret(p), true, p);
  assert.equal(looksSecret('my-credentials.json.md'), false);
});

test('the home folder through the macOS firmlink is still the home folder, and what holds it through it is refused', { skip: process.platform !== 'darwin' }, async () => {
  const data = '/System/Volumes/Data';
  assert.equal((await planInit(data + fakeHome, opts())).refused, 'home');
  assert.equal((await planInit(data + dirname(fakeHome), opts())).refused, 'forbidden');
  assert.equal((await planInit(data, opts())).refused, 'forbidden');
});

/**
 * A fake git first in PATH that, at the step named SWAP_ON, swaps SWAP_FROM for a link to SWAP_TO
 * (before that step, or after it with SWAP_AFTER), then runs the real git.
 */
async function swapper(): Promise<{ bin: string; cleanup: () => Promise<void> }> {
  const t = await tempDir('battuta-fakegit-');
  const real = execFileSync('/bin/sh', ['-c', 'command -v git']).toString().trim();
  await writeFile(join(t.dir, 'git'), [
    '#!/bin/sh',
    'swap() { mv "$SWAP_FROM" "$SWAP_FROM.moved" && ln -s "$SWAP_TO" "$SWAP_FROM"; }',
    'for a in "$@"; do',
    '  if [ "$a" = "$SWAP_ON" ] && [ ! -L "$SWAP_FROM" ]; then',
    `    if [ -n "$SWAP_AFTER" ]; then "${real}" "$@"; s=$?; swap; exit $s; fi`,
    '    swap',
    '  fi',
    'done',
    `exec "${real}" "$@"`,
  ].join('\n') + '\n');
  await chmod(join(t.dir, 'git'), 0o755);
  return { bin: t.dir, cleanup: t.cleanup };
}

test('«Iniciar git» on a folder swapped for a link into a forbidden place while it plans or works: refused, nothing made there, nothing of it removed', { skip: process.platform === 'win32' && 'the stand-in git is a #! sh script and the swap makes symbolic links, which need a privilege on Windows' }, async () => {
  const fake = await swapper();
  const here = dirname(fileURLToPath(import.meta.url));
  const script = join(here, 'repo-init-swap.script.ts');
  const preload = join(here, 'fs-swap.preload.cjs');
  /**
   * One run in its own process. `git`: the fake git's step (SWAP_ON), swapping before it or `after`.
   * `inject`: instead, a swap right after Battuta's own mkdir or writeFile of `at` (fs-swap.preload).
   * `dotGit`: the folder's .git is swapped (for a link to the forbidden place, or to its own .git when
   * versioned), not the folder. `versioned`: the forbidden place has a .git and a .gitignore of its own.
   */
  const run = async (o: { git?: string; after?: boolean; inject?: { on: 'mkdir' | 'writeFile'; at: string }; versioned?: boolean }) => {
    const { dir, cleanup } = await folder({ 'README.md': '# hola\n' });
    // The forbidden place: Claude Code's folder with its credentials; maybe a repository already (a versioned ~/.claude).
    const claude = join(dir, '..', 'claude');
    await mkdir(claude);
    await writeFile(join(claude, '.credentials.json'), '{"token":"x"}');
    if (o.versioned) { await mkdir(join(claude, '.git')); await writeFile(join(claude, '.git', 'keep'), 'theirs'); await writeFile(join(claude, '.gitignore'), 'theirs\n'); }
    const swap = { SWAP_FROM: dir, SWAP_TO: claude };
    const log = join(dir, '..', 'made-inside.log');
    try {
      const out = execFileSync(process.execPath, ['--require', preload, script, dir, claude, fakeHome], {
        env: {
          ...process.env, PATH: `${fake.bin}:${process.env.PATH}`, ...swap, WATCH_INSIDE: claude, WATCH_LOG: log,
          ...(o.git ? { SWAP_ON: o.git } : {}), ...(o.after ? { SWAP_AFTER: '1' } : {}),
          ...(o.inject ? { INJECT_ON: o.inject.on, INJECT_PATH: join(dir, o.inject.at) } : {}),
        },
      }).toString().trim().split('\n').pop()!;
      const made = await readFile(log, 'utf8').catch(() => '');
      return { result: JSON.parse(out) as { ok: boolean; error?: string }, claude, dir, made, cleanup };
    } catch (e) { await cleanup(); throw e; }
  };
  /** The forbidden place as it was: nothing made there, not even for a moment, and its own files untouched. */
  const intact = async (r: Awaited<ReturnType<typeof run>>, versioned: boolean, what: string) => {
    assert.deepEqual(r.result, { ok: false, error: 'forbidden' }, what);
    assert.equal(r.made, '', `${what}: no folder made in the forbidden place`);
    assert.deepEqual((await readdir(r.claude)).sort(), versioned ? ['.credentials.json', '.git', '.gitignore'] : ['.credentials.json'], `${what}: nothing written there`);
    if (versioned) {
      assert.deepEqual(await readdir(join(r.claude, '.git')), ['keep'], `${what}: its .git is not ours: never removed, never written`);
      assert.equal(await readFile(join(r.claude, '.git', 'keep'), 'utf8'), 'theirs');
      assert.equal(await readFile(join(r.claude, '.gitignore'), 'utf8'), 'theirs\n', `${what}: its .gitignore untouched`);
    }
  };
  try {
    // Swapped while git lists the folder (planning): nothing is made, in either place.
    const a = await run({ git: 'ls-files' });
    try {
      await intact(a, false, 'ls-files');
      assert.ok((await lstat(a.dir)).isSymbolicLink(), 'the swap happened');
      assert.deepEqual((await readdir(`${a.dir}.moved`)).sort(), ['README.md'], 'nor in the folder it was');
    } finally { await a.cleanup(); }
    // Swapped after planning's last step, right before .git would be made: the look right before
    // the mkdir refuses, and no .git appears in the forbidden place even for a moment.
    const before = await run({ git: 'GIT_AUTHOR_IDENT', after: true });
    try {
      await intact(before, false, 'before the mkdir');
      assert.ok((await lstat(before.dir)).isSymbolicLink(), 'the swap happened');
    } finally { await before.cleanup(); }
    // Swapped right after the .gitignore is written, into a versioned ~/.claude: the identity read
    // just then would be the user's, so nothing is undone through it.
    {
      const r = await run({ inject: { on: 'writeFile', at: '.gitignore' }, versioned: true });
      try {
        await intact(r, true, 'after the writeFile of .gitignore');
        assert.ok((await lstat(r.dir)).isSymbolicLink(), 'the swap happened');
      } finally { await r.cleanup(); }
    }
    // Swapped after the first step that writes, into a forbidden place that is a repository already:
    // stopped before the next step, and the undo leaves its .git alone.
    const b = await run({ git: 'config', after: true, versioned: true });
    try { await intact(b, true, 'after config'); } finally { await b.cleanup(); }
    // Swapped right after `git init` or after `add -A`, into a versioned ~/.claude: the repository is
    // being built in a gitdir away from the folder, so git writes nothing there; the look
    // after the step refuses, the throwaway gitdir goes with it, and the .gitignore it wrote is taken
    // back. A .git of the forbidden place is never touched, and none lands in the folder.
    for (const on of ['init', 'add'] as const) {
      const c = await run({ git: on, after: true, versioned: true });
      try {
        await intact(c, true, on);
        assert.ok((await lstat(c.dir)).isSymbolicLink(), `${on}: the swap happened`);
        assert.equal((await readdir(`${c.dir}.moved`)).includes('.git'), false, `${on}: no .git lands in the folder it was`);
      } finally { await c.cleanup(); }
    }
  } finally { await fake.cleanup(); }
});

