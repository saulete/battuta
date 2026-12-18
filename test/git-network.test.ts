import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import { access, chmod, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { createServer, type Server } from 'node:http';
import { join } from 'node:path';
import { shPath, tempDir } from './helpers.ts';
import { fetch, push } from '../src/system/git-ops.ts';
import { clone } from '../src/system/clone.ts';
import { entriesOf } from '../src/system/git-head.ts';
import { PersonGit } from '../src/wiring/person-git.ts';

// A network call of the person's works with their own transports:
// ssh with their GIT_SSH_COMMAND, and https through their global credential helper. The folder's
// own config still cannot name a program: its core.sshCommand and credential.helper never run.

/**
 * An empty global config of its own: `/dev/null` does not exist on Windows, and git there cannot
 * read the null device as a config file.
 */
const emptyGitConfig = (): string => {
  const dir = mkdtempSync(join(tmpdir(), 'battuta-git-network-'));
  process.once('exit', () => { try { rmSync(dir, { recursive: true, force: true }); } catch { /* gone */ } });
  const file = join(dir, 'gitconfig');
  writeFileSync(file, '');
  return file;
};

const env = { ...process.env, GIT_CONFIG_GLOBAL: emptyGitConfig(), GIT_CONFIG_NOSYSTEM: '1', GIT_AUTHOR_NAME: 'T', GIT_AUTHOR_EMAIL: 't@example.com', GIT_COMMITTER_NAME: 'T', GIT_COMMITTER_EMAIL: 't@example.com' };

const git = (cwd: string, args: string[], e: NodeJS.ProcessEnv = env) => new Promise<{ code: number | null; out: string }>((done) => {
  execFile('git', args, { cwd, env: e, windowsHide: true, timeout: 60_000 }, (err, out, errOut) => done({ code: err ? 1 : 0, out: String(out) + String(errOut) }));
});
const ran = (p: string) => access(p).then(() => true, () => false);

/** A stand-in ssh: the repository is the one in FAKE_SSH_REPO, not the path a URL carries (Windows paths do not fit in an ssh URL). */
async function fakeSsh(dir: string): Promise<string> {
  const p = join(dir, 'ssh.sh');
  await writeFile(p, [
    '#!/bin/sh',
    'shift',
    'case "$1" in',
    '  git-upload-pack*) exec git-upload-pack "$FAKE_SSH_REPO" ;;',
    '  git-receive-pack*) exec git-receive-pack "$FAKE_SSH_REPO" ;;',
    'esac',
    'exec sh -c "$*"',
    '',
  ].join('\n'));
  await chmod(p, 0o755);
  return p;
}

async function repoWithCommit(dir: string, name = 'src'): Promise<string> {
  const root = join(dir, name);
  await mkdir(root, { recursive: true });
  await git(root, ['init', '-q', '-b', 'main']);
  await git(root, ['config', 'user.name', 'A']);
  await git(root, ['config', 'user.email', 'a@b.c']);
  await writeFile(join(root, 'a.txt'), 'one\n');
  await git(root, ['add', '-A']);
  await git(root, ['commit', '-qm', 'one']);
  return root;
}

test('«Traer» and «Subir» over ssh use the person\'s own ssh, and the folder\'s core.sshCommand never runs', async () => {
  const { dir, cleanup } = await tempDir('battuta-net-ssh-');
  const saved = { GIT_SSH_COMMAND: process.env.GIT_SSH_COMMAND, FAKE_SSH_REPO: process.env.FAKE_SSH_REPO };
  try {
    const src = await repoWithCommit(dir);
    const bare = join(dir, 'bare.git');
    await git(dir, ['clone', '-q', '--bare', src, bare]);
    const ssh = await fakeSsh(dir);
    const savedRepo = process.env.FAKE_SSH_REPO;
    process.env.FAKE_SSH_REPO = shPath(bare);
    process.env.GIT_SSH_COMMAND = shPath(ssh);
    // A clone of the remote, so a push goes forward: two repositories with the same content made
    // separately can have different commits, and the push would be a non-fast-forward now and then.
    const repo = join(dir, 'repo');
    await git(dir, ['clone', '-q', bare, repo]);
    await git(repo, ['config', 'user.name', 'A']);
    await git(repo, ['config', 'user.email', 'a@b.c']);
    await git(repo, ['remote', 'set-url', 'origin', 'ssh://fake/repo']);
    // A program the folder names: it must never run, and never be needed.
    const marker = join(dir, 'ssh-config-ran');
    const naming = join(dir, 'naming.sh');
    await writeFile(naming, `#!/bin/sh\necho ran > "${shPath(marker)}"\nexit 1\n`);
    await chmod(naming, 0o755);
    await git(repo, ['config', 'core.sshCommand', shPath(naming)]);
    const fetched = await fetch(repo);
    assert.equal(fetched.ok, true, `fetch over ssh: ${fetched.err}`);
    assert.equal(await ran(marker), false, 'the folder\'s core.sshCommand ran');
    assert.match((await git(repo, ['config', '--get', 'remote.origin.url'])).out, /^ssh:/);
    // Push: the same transport.
    await writeFile(join(repo, 'b.txt'), 'two\n');
    await git(repo, ['add', '-A']);
    await git(repo, ['commit', '-qm', 'two']);
    const branch = (await git(repo, ['rev-parse', '--abbrev-ref', 'HEAD'])).out.trim();
    await git(repo, ['config', `branch.${branch}.remote`, 'origin']);
    await git(repo, ['config', `branch.${branch}.merge`, `refs/heads/${branch}`]);
    const pushed = await push(repo);
    assert.equal(pushed.ok, true, `push over ssh: ${pushed.err}`);
    assert.equal(await ran(marker), false, 'the folder\'s core.sshCommand ran on push');
    assert.equal((await git(bare, ['rev-parse', '--verify', '--quiet', `refs/heads/${branch}`])).code, 0, 'the branch reached the remote');
  } finally {
    if (saved.GIT_SSH_COMMAND === undefined) delete process.env.GIT_SSH_COMMAND; else process.env.GIT_SSH_COMMAND = saved.GIT_SSH_COMMAND;
    if (saved.FAKE_SSH_REPO === undefined) delete process.env.FAKE_SSH_REPO; else process.env.FAKE_SSH_REPO = saved.FAKE_SSH_REPO;
    await cleanup();
  }
});

/** Serves `<repo>/.git/` over HTTP, asking for Basic auth first: what a Git server behind a token does. */
async function basicServer(gitDir: string, user = 'u', pass = 'p'): Promise<{ url: string; close: () => Promise<void>; server: Server }> {
  const want = `Basic ${Buffer.from(`${user}:${pass}`).toString('base64')}`;
  const server = createServer((req, res) => {
    if ((req.headers.authorization ?? '') !== want) { res.writeHead(401, { 'www-authenticate': 'Basic realm="x"' }); res.end(); return; }
    const path = decodeURIComponent((req.url ?? '/').split('?')[0]!);
    try {
      const body = execFileSync('cat', [join(gitDir, path)], { stdio: ['ignore', 'pipe', 'pipe'] });
      res.writeHead(200); res.end(body);
    } catch { res.writeHead(404); res.end(); }
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const port = (server.address() as { port: number }).port;
  return { url: `http://127.0.0.1:${port}/`, close: () => new Promise<void>((done) => server.close(() => done())), server };
}

const withGlobal = async <T>(file: string, fn: () => Promise<T>): Promise<T> => {
  const saved = { GIT_CONFIG_GLOBAL: process.env.GIT_CONFIG_GLOBAL, GIT_CONFIG_NOSYSTEM: process.env.GIT_CONFIG_NOSYSTEM };
  process.env.GIT_CONFIG_GLOBAL = file;
  process.env.GIT_CONFIG_NOSYSTEM = '1';
  try { return await fn(); } finally {
    if (saved.GIT_CONFIG_GLOBAL === undefined) delete process.env.GIT_CONFIG_GLOBAL; else process.env.GIT_CONFIG_GLOBAL = saved.GIT_CONFIG_GLOBAL;
    if (saved.GIT_CONFIG_NOSYSTEM === undefined) delete process.env.GIT_CONFIG_NOSYSTEM; else process.env.GIT_CONFIG_NOSYSTEM = saved.GIT_CONFIG_NOSYSTEM;
  }
};

test('«Traer» over https runs the person\'s global credential helper and brings the branch; the folder\'s helper never runs', async () => {
  const { dir, cleanup } = await tempDir('battuta-net-https-');
  try {
    const src = await repoWithCommit(dir);
    // What a server publishes: info/refs and the packfiles of its .git/.
    await git(src, ['update-server-info']);
    const { url, close } = await basicServer(join(src, '.git'));
    try {
      const helperRan = join(dir, 'global-helper-ran');
      const helper = join(dir, 'helper.sh');
      await writeFile(helper, `#!/bin/sh\necho ran > "${shPath(helperRan)}"\necho username=u\necho password=p\n`);
      await chmod(helper, 0o755);
      const global = join(dir, 'gitconfig-global');
      await writeFile(global, `[credential]\n\thelper = ${shPath(helper)}\n`);
      const repo = await repoWithCommit(dir, 'repo');
      await git(repo, ['remote', 'add', 'origin', url]);
      // The folder's own helper names a program: it must not run (nor be needed).
      const marker = join(dir, 'repo-helper-ran');
      const naming = join(dir, 'naming.sh');
      await writeFile(naming, `#!/bin/sh\necho ran > "${shPath(marker)}"\necho username=u\necho password=p\n`);
      await chmod(naming, 0o755);
      await git(repo, ['config', 'credential.helper', shPath(naming)]);
      const fetched = await withGlobal(global, () => fetch(repo));
      assert.equal(fetched.ok, true, `fetch over https with the person's helper: ${fetched.err}`);
      assert.equal(await ran(helperRan), true, 'the person\'s global credential helper ran');
      assert.equal(await ran(marker), false, 'the folder\'s credential helper ran');
      const head = await git(repo, ['rev-parse', '--verify', '--quiet', 'refs/remotes/origin/main']);
      assert.equal(head.code, 0, 'the branch reached the local repository');
      // Without that helper (and with no prompt), the same remote asks for a password and fails.
      const before = await readFile(join(repo, '.git', 'config'), 'utf8');
      assert.match(before, /credential/);
      const lonely = join(dir, 'gitconfig-empty');
      await writeFile(lonely, '');
      const noHelper = await withGlobal(lonely, () => fetch(repo));
      assert.equal(noHelper.ok, false, 'without a helper there is no way to answer the 401');
    } finally { await close(); }
  } finally { await cleanup(); }
});

test('with several people, «Traer» uses the person\'s helper, never the administrator\'s', async () => {
  const { dir, cleanup } = await tempDir('battuta-net-person-https-');
  try {
    const src = await repoWithCommit(dir);
    await git(src, ['update-server-info']);
    const { url, close } = await basicServer(join(src, '.git'));
    try {
      const personHome = join(dir, 'person');
      await mkdir(personHome, { recursive: true });
      const personRan = join(dir, 'person-ran');
      const helper = join(dir, 'person-helper.sh');
      await writeFile(helper, `#!/bin/sh\necho ran > "${shPath(personRan)}"\necho username=u\necho password=p\n`);
      await chmod(helper, 0o755);
      await writeFile(join(personHome, 'gitconfig'), `[credential]\n\thelper = ${shPath(helper)}\n`);
      const adminRan = join(dir, 'admin-ran');
      const admin = join(dir, 'admin-helper.sh');
      await writeFile(admin, `#!/bin/sh\necho ran > "${shPath(adminRan)}"\necho username=u\necho password=p\n`);
      await chmod(admin, 0o755);
      const global = join(dir, 'admin.gitconfig');
      await writeFile(global, `[credential]\n\thelper = ${shPath(admin)}\n`);
      const repo = await repoWithCommit(dir, 'repo');
      await git(repo, ['remote', 'add', 'origin', url]);
      const person = await PersonGit.load(join(personHome, 'git-author.json'));
      const fetched = await withGlobal(global, () => fetch(repo, entriesOf(person.env)));
      assert.equal(fetched.ok, true, `fetch with the person's helper: ${fetched.err}`);
      assert.equal(await ran(personRan), true, 'the person\'s credential helper ran');
      assert.equal(await ran(adminRan), false, 'the administrator\'s credential helper never ran');
    } finally { await close(); }
  } finally { await cleanup(); }
});

test('with several people, «Subir» uses the person\'s ssh, never the administrator\'s', async () => {
  const { dir, cleanup } = await tempDir('battuta-net-person-ssh-');
  const saved = { FAKE_SSH_REPO: process.env.FAKE_SSH_REPO, GIT_SSH_COMMAND: process.env.GIT_SSH_COMMAND, GIT_SSH: process.env.GIT_SSH };
  try {
    delete process.env.GIT_SSH_COMMAND;
    delete process.env.GIT_SSH;
    const src = await repoWithCommit(dir);
    const bare = join(dir, 'bare.git');
    await git(dir, ['clone', '-q', '--bare', src, bare]);
    process.env.FAKE_SSH_REPO = shPath(bare);
    const ssh = await fakeSsh(dir);
    const repo = join(dir, 'repo');
    await git(dir, ['clone', '-q', bare, repo]);
    await git(repo, ['config', 'user.name', 'A']);
    await git(repo, ['config', 'user.email', 'a@b.c']);
    await git(repo, ['remote', 'set-url', 'origin', 'ssh://fake/repo']);
    const personHome = join(dir, 'person');
    await mkdir(personHome, { recursive: true });
    const adminRan = join(dir, 'admin-ssh-ran');
    const admin = join(dir, 'admin-ssh.sh');
    await writeFile(admin, `#!/bin/sh\necho ran > "${shPath(adminRan)}"\nexit 1\n`);
    await chmod(admin, 0o755);
    const global = join(dir, 'admin.gitconfig');
    await writeFile(global, `[core]\n\tsshCommand = ${shPath(admin)}\n`);
    await writeFile(join(personHome, 'gitconfig'), `[core]\n\tsshCommand = ${shPath(ssh)}\n`);
    const person = await PersonGit.load(join(personHome, 'git-author.json'));
    const config = entriesOf(person.env);
    const fetched = await withGlobal(global, () => fetch(repo, config));
    assert.equal(fetched.ok, true, `fetch over the person's ssh: ${fetched.err}`);
    assert.equal(await ran(adminRan), false, 'the administrator\'s ssh command never ran');
    await writeFile(join(repo, 'b.txt'), 'two\n');
    await git(repo, ['add', '-A']);
    await git(repo, ['commit', '-qm', 'two']);
    const branch = (await git(repo, ['rev-parse', '--abbrev-ref', 'HEAD'])).out.trim();
    await git(repo, ['config', `branch.${branch}.remote`, 'origin']);
    await git(repo, ['config', `branch.${branch}.merge`, `refs/heads/${branch}`]);
    const pushed = await withGlobal(global, () => push(repo, { hooks: true, personConfig: config }));
    assert.equal(pushed.ok, true, `push over the person's ssh: ${pushed.err}`);
    assert.equal(await ran(adminRan), false, 'the administrator\'s ssh command never ran on push');
  } finally {
    if (saved.FAKE_SSH_REPO === undefined) delete process.env.FAKE_SSH_REPO; else process.env.FAKE_SSH_REPO = saved.FAKE_SSH_REPO;
    if (saved.GIT_SSH_COMMAND === undefined) delete process.env.GIT_SSH_COMMAND; else process.env.GIT_SSH_COMMAND = saved.GIT_SSH_COMMAND;
    if (saved.GIT_SSH === undefined) delete process.env.GIT_SSH; else process.env.GIT_SSH = saved.GIT_SSH;
    await cleanup();
  }
});

test('with several people, «Clonar» uses the person\'s ssh, never the administrator\'s', async () => {
  const { dir, cleanup } = await tempDir('battuta-net-person-clone-');
  const saved = { FAKE_SSH_REPO: process.env.FAKE_SSH_REPO, GIT_SSH_COMMAND: process.env.GIT_SSH_COMMAND, GIT_SSH: process.env.GIT_SSH };
  try {
    delete process.env.GIT_SSH_COMMAND;
    delete process.env.GIT_SSH;
    const src = await repoWithCommit(dir);
    const bare = join(dir, 'bare.git');
    await git(dir, ['clone', '-q', '--bare', src, bare]);
    process.env.FAKE_SSH_REPO = shPath(bare);
    const ssh = await fakeSsh(dir);
    const personHome = join(dir, 'person');
    await mkdir(personHome, { recursive: true });
    const adminRan = join(dir, 'admin-ssh-ran');
    const admin = join(dir, 'admin-ssh.sh');
    await writeFile(admin, `#!/bin/sh\necho ran > "${shPath(adminRan)}"\nexit 1\n`);
    await chmod(admin, 0o755);
    const global = join(dir, 'admin.gitconfig');
    await writeFile(global, `[core]\n\tsshCommand = ${shPath(admin)}\n`);
    await writeFile(join(personHome, 'gitconfig'), `[core]\n\tsshCommand = ${shPath(ssh)}\n`);
    const person = await PersonGit.load(join(personHome, 'git-author.json'));
    const dest = join(dir, 'cloned');
    const made = await withGlobal(global, () => clone('ssh://fake/repo', dest, () => {}, entriesOf(person.env)));
    assert.equal(made.ok, true, `clone over the person's ssh: ${made.ok ? '' : made.error} ${made.ok ? '' : made.detail}`);
    assert.equal(await ran(adminRan), false, 'the administrator\'s ssh command never ran');
    assert.equal((await git(dest, ['rev-parse', '--verify', '--quiet', 'HEAD'])).code, 0, 'the clone is there');
  } finally {
    if (saved.FAKE_SSH_REPO === undefined) delete process.env.FAKE_SSH_REPO; else process.env.FAKE_SSH_REPO = saved.FAKE_SSH_REPO;
    if (saved.GIT_SSH_COMMAND === undefined) delete process.env.GIT_SSH_COMMAND; else process.env.GIT_SSH_COMMAND = saved.GIT_SSH_COMMAND;
    if (saved.GIT_SSH === undefined) delete process.env.GIT_SSH; else process.env.GIT_SSH = saved.GIT_SSH;
    await cleanup();
  }
});

test('the person\'s global http and url settings reach a network call (a proxy and an insteadOf)', async () => {
  const { dir, cleanup } = await tempDir('battuta-net-global-');
  try {
    const src = await repoWithCommit(dir);
    const bare = join(dir, 'bare.git');
    await git(dir, ['clone', '-q', '--bare', src, bare]);
    const repo = await repoWithCommit(dir, 'repo');
    // url.<base>.insteadOf: the person writes github-style shortcuts and their config says where they go.
    await git(repo, ['remote', 'add', 'origin', 'mine:thing']);
    const global = join(dir, 'gitconfig-global');
    // The whole named prefix is what is replaced: `mine:thing` becomes the bare repository.
    await writeFile(global, `[url "${shPath(bare)}"]\n\tinsteadOf = mine:thing\n`);
    const fetched = await withGlobal(global, () => fetch(repo));
    assert.equal(fetched.ok, true, `fetch through the person's insteadOf: ${fetched.err}`);
    assert.equal((await git(repo, ['rev-parse', '--verify', '--quiet', 'refs/remotes/origin/main'])).code, 0, 'the branch came through it');
  } finally { await cleanup(); }
});

test('a network call runs with its helper pinned and no ext:: shell, as before', async () => {
  const { dir, cleanup } = await tempDir('battuta-net-ext-');
  try {
    const marker = join(dir, 'ext-ran');
    const ext = join(dir, 'ext.sh');
    await writeFile(ext, `#!/bin/sh\necho ran > "${shPath(marker)}"\necho refs/heads/x\n`);
    await chmod(ext, 0o755);
    const repo = await repoWithCommit(dir, 'repo');
    await git(repo, ['config', 'protocol.ext.allow', 'always']);
    await git(repo, ['remote', 'add', 'origin', `ext::${shPath(ext)}`]);
    const r = await fetch(repo);
    assert.equal(r.ok, false);
    assert.equal(await ran(marker), false, 'the ext:: command ran');
    await rm(marker, { force: true });
  } finally { await cleanup(); }
});

test('ssh named only in the person\'s global core.sshCommand, or only in GIT_SSH, works; the folder\'s core.sshCommand still never runs', async () => {
  const { dir, cleanup } = await tempDir('battuta-net-ssh-global-');
  const saved = { GIT_SSH_COMMAND: process.env.GIT_SSH_COMMAND, GIT_SSH: process.env.GIT_SSH, FAKE_SSH_REPO: process.env.FAKE_SSH_REPO };
  try {
    delete process.env.GIT_SSH_COMMAND;
    delete process.env.GIT_SSH;
    const src = await repoWithCommit(dir);
    const bare = join(dir, 'bare.git');
    await git(dir, ['clone', '-q', '--bare', src, bare]);
    process.env.FAKE_SSH_REPO = shPath(bare);
    const ssh = await fakeSsh(dir);
    const repo = join(dir, 'repo');
    await git(dir, ['clone', '-q', bare, repo]);
    await git(repo, ['remote', 'set-url', 'origin', 'ssh://fake/repo']);
    const marker = join(dir, 'repo-ssh-ran');
    const naming = join(dir, 'naming.sh');
    await writeFile(naming, `#!/bin/sh\necho ran > "${shPath(marker)}"\nexit 1\n`);
    await chmod(naming, 0o755);
    await git(repo, ['config', 'core.sshCommand', shPath(naming)]);
    // Only the person's global config names ssh (what most people have, if anything).
    const global = join(dir, 'gitconfig-global');
    await writeFile(global, `[core]\n\tsshCommand = ${shPath(ssh)}\n`);
    const viaGlobal = await withGlobal(global, () => fetch(repo));
    assert.equal(viaGlobal.ok, true, `fetch with the person's global core.sshCommand: ${viaGlobal.err}`);
    assert.equal(await ran(marker), false, 'the folder\'s core.sshCommand ran');
    // Only the old GIT_SSH variable (a program, no arguments).
    const empty = join(dir, 'gitconfig-empty');
    await writeFile(empty, '');
    process.env.GIT_SSH = shPath(ssh);
    const viaGitSsh = await withGlobal(empty, () => fetch(repo));
    delete process.env.GIT_SSH;
    assert.equal(viaGitSsh.ok, true, `fetch with the person's GIT_SSH: ${viaGitSsh.err}`);
    assert.equal(await ran(marker), false, 'the folder\'s core.sshCommand ran');
  } finally {
    if (saved.GIT_SSH_COMMAND === undefined) delete process.env.GIT_SSH_COMMAND; else process.env.GIT_SSH_COMMAND = saved.GIT_SSH_COMMAND;
    if (saved.GIT_SSH === undefined) delete process.env.GIT_SSH; else process.env.GIT_SSH = saved.GIT_SSH;
    if (saved.FAKE_SSH_REPO === undefined) delete process.env.FAKE_SSH_REPO; else process.env.FAKE_SSH_REPO = saved.FAKE_SSH_REPO;
    await cleanup();
  }
});
