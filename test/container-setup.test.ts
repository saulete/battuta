import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chmod, link, mkdir, readFile, readdir, stat, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { tempDir } from './helpers.ts';
import { chownLike, ownFolder, plainLog } from '../src/system/system-packages.ts';
import { ensureOwnedFolder, systemHomeOps, type HomeOps } from '../src/system/container-home.ts';
import { createApp } from '../src/wiring.ts';
import { FakeEngine } from '../src/engine/fake.ts';

/**
 * The container, single-user: root only prepares Battuta's own home folder, never
 * through a link, and Battuta starts as «node». The multi-user launcher's tests were removed with
 * it; what stayed was untested.
 */

const dockerfile = await readFile(new URL('../Dockerfile', import.meta.url), 'utf8');
/** The Dockerfile with its line continuations joined and its comments out. */
const lines = dockerfile.replace(/\\\n/g, ' ').split('\n').filter((l) => !l.trim().startsWith('#'));
const cmd = lines.find((l) => l.startsWith('CMD'))!;
const shell = (JSON.parse(cmd.slice(3).trim()) as string[]).at(-1)!;

test('the Dockerfile never gives /data to node: the setup makes it at start, as root, and setpriv hands over', () => {
  for (const l of lines) assert.doesNotMatch(l, /chown\b[^;&|]*\s\/data(\s|;|&|\||"|$)/, l);
  assert.doesNotMatch(shell, /chown|mkdir/);
  assert.ok(!lines.some((l) => /^USER\b/.test(l)), 'the container starts as root');
});

test('the start is root → the container setup → setpriv to node (last), with «;»: a failed setup never stops Battuta', () => {
  const steps = shell.split(';').map((s) => s.trim()).filter(Boolean);
  assert.equal(steps[0], 'node /app/src/container-setup.ts');
  // As node, with no way back to root: no setuid program raises it (no-new-privs) and no capability is left to gain.
  assert.match(steps.at(-1)!, /^exec setpriv --reuid=node --regid=node --init-groups --no-new-privs --bounding-set=-all node \/app\/src\/main\.ts start --background$/, 'Battuta last, as node');
  assert.doesNotMatch(shell, /&&/);
});

test('the image carries no Claude Agent SDK nor Claude Code: removed where installed, the build fails if any is left, and the volume copy is never on the PATH of the image, which root uses', () => {
  const install = lines.find((l) => /npm ci/.test(l))!;
  assert.match(install, /rm -rf \/app\/node_modules\/@anthropic-ai\/claude-agent-sdk \/app\/node_modules\/@anthropic-ai\/claude-agent-sdk-\*/, 'removed in the same layer');
  assert.match(install, /! ls -d \/app\/node_modules\/@anthropic-ai\/claude-agent-sdk\*/, 'the build fails if one is left');
  assert.ok(!lines.some((l) => /ln -s[^\n]*claude/.test(l) || /claude --version/.test(l)), 'no Claude Code linked or run at build');
  assert.ok(!lines.some((l) => /\bPATH=/.test(l)), 'root starts with the image\'s own PATH');
});

test('a login shell of Battuta\'s user finds the volume\'s Claude Code: /etc/profile sets PATH again, a profile.d file adds sdk/bin last', async (t) => {
  // The image puts the file in /etc/profile.d, which /etc/profile reads after it sets PATH.
  assert.ok(lines.some((l) => /install -m 0644 \/app\/src\/container-profile\.sh \/etc\/profile\.d\/battuta-sdk\.sh/.test(l)), 'installed in /etc/profile.d');
  if (process.platform === 'win32') return t.skip('needs a POSIX sh');
  const { dir, cleanup } = await tempDir();
  t.after(cleanup);
  const home = join(dir, '.battuta');
  await mkdir(join(home, 'sdk', 'bin'), { recursive: true });
  await writeFile(join(home, 'sdk', 'bin', 'claude'), '#!/bin/sh\necho claude\n');
  await chmod(join(home, 'sdk', 'bin', 'claude'), 0o755);
  // A fake «id» says who runs it: Battuta's user (1000) or root (0).
  const fakeId = async (uid: string) => {
    const bin = join(dir, `id-${uid}`);
    await mkdir(bin, { recursive: true });
    await writeFile(join(bin, 'id'), `#!/bin/sh\necho ${uid}\n`);
    await chmod(join(bin, 'id'), 0o755);
    return bin;
  };
  const profile = fileURLToPath(new URL('../src/container-profile.sh', import.meta.url));
  // What /etc/profile leaves (Debian's PATH for a user), then the profile.d file, then the lookup.
  // Under `set -u`, as a shell with that option would source it.
  const run = (idBin: string, extra = '') => execFileSync('/bin/sh', ['-c', `set -u; PATH="${idBin}:/usr/bin:/bin${extra}"; . "$0"; . "$0"; printf '%s\\n' "$PATH"; command -v claude || true`, profile], {
    env: { BATTUTA_HOME: home }, encoding: 'utf8',
  }).trim().split('\n');
  const bin = join(home, 'sdk', 'bin');
  const [path, found] = run(await fakeId('1000'));
  assert.equal(found, join(bin, 'claude'));
  assert.ok(path!.endsWith(`:${bin}`), 'last on the PATH');
  assert.equal(path!.split(':').filter((p) => p === bin).length, 1, 'once, also when read twice');
  // Root starts the container: its PATH never gets a folder Battuta's user can write.
  const [rootPath, rootFound] = run(await fakeId('0'));
  assert.ok(!rootPath!.includes(bin));
  assert.notEqual(rootFound, join(bin, 'claude'));
  // An empty PATH gets the folder alone: no leading «:», which would mean the current folder.
  const empty = execFileSync('/bin/sh', ['-c', `id() { echo 1000; }; PATH=; . "$0"; printf '%s' "$PATH"`, profile], { env: { BATTUTA_HOME: home }, encoding: 'utf8' });
  assert.equal(empty, bin);
  // Without BATTUTA_HOME, under `set -u`: nothing added and no error.
  assert.equal(execFileSync('/bin/sh', ['-c', `set -u; PATH=/usr/bin:/bin; . "$0"; printf '%s' "$PATH"`, profile], { env: {}, encoding: 'utf8' }), '/usr/bin:/bin');
  // Already on the PATH: left as it was.
  const [samePath] = run(await fakeId('1000'), `:${bin}`);
  assert.equal(samePath!.split(':').filter((p) => p === bin).length, 1);
});

test('the base image is pinned by its digest, with its tag for people and for Dependabot, which bumps it', async () => {
  const from = lines.filter((l) => /^FROM\b/.test(l));
  assert.equal(from.length, 1);
  assert.match(from[0]!, /^FROM node:\d+-[a-z]+-slim@sha256:[0-9a-f]{64}$/);
  const dependabot = await readFile(new URL('../.github/dependabot.yml', import.meta.url), 'utf8');
  assert.match(dependabot, /package-ecosystem: docker\n\s+directory: \//);
});

test('the image installs lsof: without it the worktree sweep cannot tell and removes nothing', () => {
  const installs = lines.filter((l) => /apt-get install/.test(l)).join(' ').split(/\s+/);
  assert.ok(installs.includes('lsof'), 'lsof');
});

test('the container setup works only in real folders of Battuta\'s inside its home folder, and never writes through a link', async (t) => {
  if (POSIX(t)) return;
  const { dir, cleanup } = await tempDir();
  try {
    const home = join(dir, 'home');
    await mkdir(join(home, '.battuta'), { recursive: true });
    assert.equal(await ownFolder(join(home, '.battuta'), home), true);
    assert.equal(await ownFolder(join(dir, 'elsewhere'), home), false, 'outside the home folder');
    assert.equal(await ownFolder(home, home), false, 'the home folder itself is not Battuta\'s part');
    await mkdir(join(dir, 'etc'));
    await symlink(join(dir, 'etc'), join(home, 'linked'));
    assert.equal(await ownFolder(join(home, 'linked'), home), false, 'a link Battuta left');

    const log = join(home, '.battuta', 'system-packages.log');
    assert.equal(await plainLog(log), true, 'missing: fine');
    await writeFile(log, 'x');
    assert.equal(await plainLog(log), true);
    await writeFile(join(dir, 'etc', 'shadow'), 'root:x');
    await symlink(join(dir, 'etc', 'shadow'), join(home, '.battuta', 'l1.log'));
    assert.equal(await plainLog(join(home, '.battuta', 'l1.log')), false, 'a link');
    await link(join(dir, 'etc', 'shadow'), join(home, '.battuta', 'l2.log'));
    assert.equal(await plainLog(join(home, '.battuta', 'l2.log')), false, 'a hard link');
  } finally {
    await cleanup();
  }
});

// symlinks, lchown and 0700 are POSIX: on Windows these tests skip with a reason, as the rest of
// the suite does for what it cannot do there.
const POSIX = (t: { skip(m?: string): void }) => {
  if (process.platform !== 'win32') return false;
  t.skip('symlinks, lchown and file modes are POSIX');
  return true;
};
const owner = () => ({ uid: process.getuid?.() ?? 0, gid: process.getgid?.() ?? 0 });

/** The real disk, with the lchown recorded and its owners pretended (the test does not run as root). */
function fakeHomeOps() {
  const owners = new Map<string, { uid: number; gid: number }>();
  const chowned: [string, number, number][] = [];
  const made: string[] = [];
  const ops: HomeOps = {
    lstat: (p) => { const e = systemHomeOps.lstat(p); const o = owners.get(p); return e && o ? { ...e, ...o } : e; },
    mkdir: (p, m) => { made.push(p); systemHomeOps.mkdir(p, m); },
    lchown: (p, uid, gid) => { chowned.push([p, uid, gid]); owners.set(p, { uid, gid }); },
  };
  return { ops, chowned, made, own: (p: string, uid: number, gid: number) => owners.set(p, { uid, gid }) };
}

test('last resort: a home folder missing (a failed start, an odd volume) is made, Battuta\'s, 0700, and Battuta starts', async (t) => {
  if (POSIX(t)) return;
  const { dir, cleanup } = await tempDir();
  try {
    const home = join(dir, 'home');
    const h = fakeHomeOps();
    const r = ensureOwnedFolder(home, home, owner(), h.ops);
    assert.deepEqual(r, { ok: true, created: [home] });
    assert.deepEqual(h.chowned, [[home, owner().uid, owner().gid]], 'given to Battuta with lchown, never left root\'s');
    assert.equal((await stat(home)).mode & 0o7777, 0o700);
    const again = fakeHomeOps();
    again.own(home, owner().uid, owner().gid);
    assert.deepEqual(ensureOwnedFolder(home, join(home, '.battuta'), owner(), again.ops), { ok: true, created: [join(home, '.battuta')] });
    assert.deepEqual(ensureOwnedFolder(home, join(home, '.battuta'), owner(), again.ops), { ok: true, created: [] }, 'idempotent');
    assert.deepEqual(again.made, [join(home, '.battuta')]);
    // Battuta's start in that home folder.
    const app = await createApp({ env: { HOME: home, BATTUTA_HOME: join(home, '.battuta'), CLAUDE_CONFIG_DIR: join(home, '.claude'), PATH: process.env.PATH }, port: 0, webRoot: dir, engine: new FakeEngine() });
    try {
      const r = await fetch(`http://127.0.0.1:${app.port}/api/open-code`, { method: 'POST', headers: { 'x-battuta-token': app.token, 'content-type': 'application/json' }, body: '{}' });
      assert.equal(r.status, 200, 'Battuta answers');
    } finally {
      await app.close();
    }
  } finally {
    await cleanup();
  }
});

test('last resort: a home folder planted as a link is not followed: nothing is made or chowned through it', async (t) => {
  if (POSIX(t)) return;
  const { dir, cleanup } = await tempDir();
  try {
    const target = join(dir, 'usr-local-bin');
    await mkdir(target, { mode: 0o755 });
    const home = join(dir, 'home');
    await symlink(target, home);
    const h = fakeHomeOps();
    const r = ensureOwnedFolder(home, join(home, '.battuta'), owner(), h.ops);
    assert.equal(r.ok, false);
    assert.match(r.ok ? '' : r.reason, /symbolic link: nothing was made or changed through it/);
    assert.deepEqual([h.made, h.chowned], [[], []]);
    assert.deepEqual(await readdir(target), []);

    // Inside a real home folder: a link as BATTUTA_HOME, something else, someone else's, a linked parent.
    const real = join(dir, 'h2');
    await mkdir(real);
    await symlink(target, join(real, '.battuta'));
    assert.match(String((ensureOwnedFolder(real, join(real, '.battuta'), owner(), h.ops) as { reason?: string }).reason), /symbolic link/);
    await writeFile(join(real, 'f'), '');
    assert.match(String((ensureOwnedFolder(real, join(real, 'f'), owner(), h.ops) as { reason?: string }).reason), /not a folder/);
    h.own(real, 4321, 4321);
    assert.match(String((ensureOwnedFolder(real, real, owner(), h.ops) as { reason?: string }).reason), /belongs to 4321:4321/);
    await symlink(dir, join(dir, 'data-link'));
    assert.match(String((ensureOwnedFolder(join(dir, 'data-link', 'h3'), join(dir, 'data-link', 'h3'), owner(), h.ops) as { reason?: string }).reason), /data-link is a symbolic link/);
    assert.equal(ensureOwnedFolder(real, join(dir, 'outside'), owner(), h.ops).ok, false);
    assert.deepEqual([h.made, h.chowned], [[], []]);
  } finally {
    await cleanup();
  }
});

test('ownFolder: a home folder that is a link is not Battuta\'s, even with a real folder inside it', async (t) => {
  if (POSIX(t)) return;
  const { dir, cleanup } = await tempDir();
  try {
    await mkdir(join(dir, 'real', '.battuta'), { recursive: true });
    await symlink(join(dir, 'real'), join(dir, 'home'));
    assert.equal(await ownFolder(join(dir, 'home', '.battuta'), join(dir, 'home')), false);
    assert.equal(await ownFolder(join(dir, 'real', '.battuta'), join(dir, 'real')), true);
  } finally {
    await cleanup();
  }
});

test('the chowns never follow a link: a dangling one is changed itself, not its (missing) target', async (t) => {
  if (POSIX(t)) return;
  const { dir, cleanup } = await tempDir();
  try {
    const dangling = join(dir, 'dangling');
    await symlink(join(dir, 'nowhere'), dangling);
    await writeFile(join(dir, 'ref'), 'ref');
    assert.doesNotThrow(() => systemHomeOps.lchown(dangling, owner().uid, owner().gid), 'the setup\'s');
    await assert.doesNotReject(chownLike(join(dir, 'ref'), [dangling]));
    assert.equal(await readdir(dir).then((x) => x.includes('nowhere')), false, 'nothing made at the target');
  } finally {
    await cleanup();
  }
});
