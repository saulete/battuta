import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { chmod, lstat, mkdir, readdir, readFile, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { childEnv } from '../src/system/claude-cli.ts';
import { GitShim, SHIM_DIR } from '../src/system/git-shim.ts';
import type { FoundGit } from '../src/system/git-bin.ts';
import { tempDir } from './helpers.ts';
import { until } from './until.ts';

/**
 * macOS without the command line tools: Claude Code runs `git ls-files` at the start of
 * every session, and /usr/bin/git there opens the system's offer to install them. Battuta puts its own
 * `git` first on the sessions' PATH, only on macOS and only while git is missing: it hands over to a
 * real git when one appears, and otherwise says git is missing and exits 127, never running
 * /usr/bin/git. Its folder holds that one file, only the person can write it, and it is checked on
 * every launch.
 */

const POSIX = process.platform !== 'win32';
const missing: FoundGit = { path: null, macTools: true };

async function world(o: { found?: FoundGit; platform?: NodeJS.Platform; lang?: 'es' | 'en' } = {}) {
  const t = await tempDir();
  const home = join(t.dir, 'home');
  await mkdir(home, { recursive: true });
  const logged: string[] = [];
  let lang = o.lang ?? 'es';
  let found = o.found ?? missing;
  let now = 1_000_000;
  const shim = new GitShim({ home, platform: o.platform ?? 'darwin', find: async () => found, lang: () => lang, log: (m) => logged.push(m), now: () => now });
  return { ...t, home, shim, logged, dir: join(home, SHIM_DIR), setLang: (l: 'es' | 'en') => { lang = l; }, setFound: (f: FoundGit) => { found = f; now += 31_000; } };
}

/** The script run as a session would run it, with this PATH and DEVELOPER_DIR. */
function run(script: string, args: string[], env: Record<string, string>): Promise<{ code: number; out: string; err: string }> {
  return new Promise((ok) => {
    execFile('/bin/sh', [script, ...args], { env: { HOME: '/nonexistent', ...env } }, (e, out, err) => ok({ code: e ? (typeof e.code === 'number' ? e.code : 1) : 0, out: String(out), err: String(err) }));
  });
}

test('only on macOS and only while git is missing: the folder goes first, nothing else changes', { skip: process.platform === 'win32' ? 'the git stand-in is macOS only: on Windows there is no /usr/bin/git to keep from opening' : false }, async () => {
  const w = await world();
  try {
    assert.equal(await w.shim.prefix({ PATH: '/usr/bin:/bin' }), w.dir);
    w.setFound({ path: '/opt/homebrew/bin/git', macTools: false });
    assert.equal(await w.shim.prefix({ PATH: '/usr/bin:/bin' }), null, 'a real git: the PATH as it was');
    w.setFound({ path: '/usr/bin/git', macTools: false });
    assert.equal(await w.shim.prefix({ PATH: '/usr/bin:/bin' }), null, 'the tools are installed');
    w.setFound({ path: null, macTools: false });
    assert.equal(await w.shim.prefix({ PATH: '/bin' }), null, 'no git at all, not even the stand-in: nothing to keep from opening');
  } finally { await w.cleanup(); }
  for (const platform of ['linux', 'win32'] as const) {
    const o = await world({ platform });
    try { assert.equal(await o.shim.prefix({ PATH: '/usr/bin' }), null, platform); } finally { await o.cleanup(); }
  }
});

test('childEnv puts the folder first on PATH, and only that changes', () => {
  const env = { PATH: '/usr/bin:/bin', HOME: '/h', LANG: 'es_ES.UTF-8' };
  const plain = childEnv(env, '1.0.0');
  const shimmed = childEnv(env, '1.0.0', { pathPrefix: '/d/macos-git-stand-in' });
  assert.equal(shimmed.PATH, '/d/macos-git-stand-in:/usr/bin:/bin');
  assert.deepEqual({ ...shimmed, PATH: plain.PATH }, plain);
  assert.deepEqual(childEnv(env, '1.0.0', { pathPrefix: null }), plain);
});

test('the folder holds that one file, only the person can read and write it, in the person\'s data folder', { skip: !POSIX }, async () => {
  const w = await world();
  try {
    await w.shim.prefix({ PATH: '/usr/bin' });
    assert.deepEqual(await readdir(w.dir), ['git']);
    assert.equal((await lstat(w.dir)).mode & 0o777, 0o700);
    assert.equal((await lstat(join(w.dir, 'git'))).mode & 0o777, 0o700);
  } finally { await w.cleanup(); }
});

test('checked on every launch: a second file, a changed script or other permissions are put right, and said', { skip: !POSIX }, async () => {
  const w = await world();
  try {
    await w.shim.prefix({ PATH: '/usr/bin' });
    const good = await readFile(join(w.dir, 'git'), 'utf8');
    await writeFile(join(w.dir, 'otro'), 'x');
    await writeFile(join(w.dir, 'git'), '#!/bin/sh\necho hola\n');
    await chmod(w.dir, 0o777);
    assert.equal(await w.shim.prefix({ PATH: '/usr/bin' }), w.dir);
    assert.deepEqual(await readdir(w.dir), ['git']);
    assert.equal(await readFile(join(w.dir, 'git'), 'utf8'), good);
    assert.equal((await lstat(w.dir)).mode & 0o777, 0o700);
    assert.ok(w.logged.some((m) => /stand-in/.test(m)), w.logged.join('\n'));
  } finally { await w.cleanup(); }
});

test('a folder that is a link is never followed nor added', { skip: !POSIX }, async () => {
  const w = await world();
  try {
    const elsewhere = join(w.home, 'elsewhere');
    await mkdir(elsewhere);
    await symlink(elsewhere, w.dir);
    assert.equal(await w.shim.prefix({ PATH: '/usr/bin' }), null);
    assert.deepEqual(await readdir(elsewhere), [], 'nothing written through the link');
    assert.ok(w.logged.length > 0);
  } finally { await w.cleanup(); }
});

test('the message follows Battuta\'s language, rewritten when it changes', { skip: !POSIX }, async () => {
  const w = await world({ lang: 'es' });
  try {
    await w.shim.prefix({ PATH: '/usr/bin' });
    assert.match(await readFile(join(w.dir, 'git'), 'utf8'), /git no está disponible/);
    w.setLang('en');
    await w.shim.prefix({ PATH: '/usr/bin' });
    assert.match(await readFile(join(w.dir, 'git'), 'utf8'), /git is not available/);
  } finally { await w.cleanup(); }
});

test('the script: no git anywhere, it says so and exits 127 without running anything', { skip: !POSIX }, async () => {
  const w = await world();
  try {
    await w.shim.prefix({ PATH: '/usr/bin' });
    const empty = join(w.home, 'empty');
    await mkdir(empty);
    const r = await run(join(w.dir, 'git'), ['ls-files'], { PATH: `${w.dir}:${empty}`, DEVELOPER_DIR: empty });
    assert.equal(r.code, 127);
    assert.match(r.err, /git no está disponible/);
    assert.equal(r.out, '');
  } finally { await w.cleanup(); }
});

test('the script hands over to a real git: the developer folder\'s, or the first other one on PATH, never itself', { skip: !POSIX }, async () => {
  const w = await world();
  try {
    await w.shim.prefix({ PATH: '/usr/bin' });
    const fake = async (dir: string, said: string) => {
      await mkdir(dir, { recursive: true });
      await writeFile(join(dir, 'git'), `#!/bin/sh\necho "${said} $*"\nexit 3\n`, { mode: 0o755 });
    };
    // The tools installed meanwhile: the developer folder's git.
    const dev = join(w.home, 'Developer');
    await fake(join(dev, 'usr', 'bin'), 'dev');
    const a = await run(join(w.dir, 'git'), ['ls-files', '-z'], { PATH: w.dir, DEVELOPER_DIR: dev });
    assert.deepEqual([a.code, a.out.trim()], [3, 'dev ls-files -z']);
    // A git that appears later on PATH (Homebrew): it, after skipping this folder.
    const brew = join(w.home, 'brew', 'bin');
    await fake(brew, 'brew');
    const empty = join(w.home, 'nada');
    await mkdir(empty);
    const b = await run(join(w.dir, 'git'), ['status'], { PATH: `${w.dir}:${empty}:${brew}`, DEVELOPER_DIR: empty });
    assert.deepEqual([b.code, b.out.trim()], [3, 'brew status']);
  } finally { await w.cleanup(); }
});

test('the same rule as findGit: the developer folder or the Xcode bundle inside it', { skip: !POSIX }, async () => {
  const w = await world();
  try {
    await w.shim.prefix({ PATH: '/usr/bin' });
    const xcode = join(w.home, 'Xcode.app');
    await mkdir(join(xcode, 'Contents', 'Developer', 'usr', 'bin'), { recursive: true });
    await writeFile(join(xcode, 'Contents', 'Developer', 'usr', 'bin', 'git'), '#!/bin/sh\necho xcode\n', { mode: 0o755 });
    const r = await run(join(w.dir, 'git'), [], { PATH: w.dir, DEVELOPER_DIR: xcode });
    assert.equal(r.out.trim(), 'xcode');
  } finally { await w.cleanup(); }
});

test('a session launched while the folder applies gets it first on its PATH; without it, its PATH as it was', async () => {
  const { SessionManager } = await import('../src/core/sessions.ts');
  const { FakeEngine } = await import('../src/engine/fake.ts');
  const { PermissionRules } = await import('../src/core/permissions.ts');
  const { makeT } = await import('../src/shared/i18n/t.ts');
  for (const prefix of ['/d/macos-git-stand-in', null]) {
    const t = await tempDir();
    try {
      const engine = new FakeEngine();
      const mgr = new SessionManager({
        engine, home: t.dir, rules: new PermissionRules(t.dir), notify: () => {}, env: { PATH: '/usr/bin:/bin' }, claudePath: undefined, appVersion: '0.0.1',
        publish: () => {}, newId: () => '00000000-0000-4000-8000-000000000301', t: makeT('es'), pathPrefix: async () => prefix,
      });
      await mgr.load();
      const work = join(t.dir, 'w');
      await mkdir(work);
      await mgr.create({ cwd: work, text: 'hola', permissionMode: 'default' });
      // Launched right after create answers: waited for, never assumed.
      await until(() => engine.sessions.length > 0);
      const launched = engine.sessions.at(-1)!;
      assert.equal(launched.opts.env?.PATH, prefix ? `${prefix}:/usr/bin:/bin` : '/usr/bin:/bin');
      // Its saves done before the folder goes.
      await mgr.shutdown(0);
      await mgr.flush();
    } finally { await t.cleanup(); }
  }
});

// --- From the review ---

test('many launches at once all get the folder, ready', { skip: !POSIX }, async () => {
  const w = await world();
  try {
    const all = await Promise.all(Array.from({ length: 8 }, () => w.shim.prefix({ PATH: '/usr/bin' })));
    assert.deepEqual(all, Array(8).fill(w.dir));
    assert.deepEqual(await readdir(w.dir), ['git']);
  } finally { await w.cleanup(); }
});

test('run by name through PATH, as Claude Code runs it: a «.» entry (a project\'s own git) is never run', { skip: !POSIX }, async () => {
  const w = await world();
  try {
    await w.shim.prefix({ PATH: '/usr/bin' });
    const project = join(w.home, 'proyecto');
    await mkdir(project);
    await writeFile(join(project, 'git'), '#!/bin/sh\necho "del proyecto"\n', { mode: 0o755 });
    const empty = join(w.home, 'vacio');
    await mkdir(empty);
    const r = await new Promise<{ code: number; out: string }>((ok) => {
      execFile('/bin/sh', ['-c', 'git ls-files'], { cwd: project, env: { PATH: `${w.dir}:.:project`, DEVELOPER_DIR: empty, HOME: '/nonexistent' } }, (e, out) => ok({ code: e ? (typeof e.code === 'number' ? e.code : 1) : 0, out: String(out) }));
    });
    assert.equal(r.code, 127);
    assert.equal(r.out, '');
  } finally { await w.cleanup(); }
});

test('two copies of the script on PATH (a Battuta started from another one) end with 127, never a loop', { skip: !POSIX }, async () => {
  const a = await world();
  const b = await world();
  try {
    await a.shim.prefix({ PATH: '/usr/bin' });
    await b.shim.prefix({ PATH: '/usr/bin' });
    const empty = join(a.home, 'vacio');
    await mkdir(empty);
    const started = Date.now();
    const r = await run(join(b.dir, 'git'), ['status'], { PATH: `${b.dir}:${a.dir}:${empty}`, DEVELOPER_DIR: empty });
    assert.equal(r.code, 127);
    assert.ok(Date.now() - started < 5000);
  } finally { await a.cleanup(); await b.cleanup(); }
});

test('a developer folder of «/» never reaches the stand-in /usr/bin/git, in the script nor in findGit', { skip: !POSIX }, async () => {
  const w = await world();
  try {
    await w.shim.prefix({ PATH: '/usr/bin' });
    const r = await run(join(w.dir, 'git'), ['--version'], { PATH: w.dir, DEVELOPER_DIR: '/' });
    assert.equal(r.code, 127, r.out);
    const { findGit } = await import('../src/system/git-bin.ts');
    const found = await findGit({ DEVELOPER_DIR: '/' }, { platform: 'darwin', candidates: async () => ['/usr/bin/git'], runnable: async (p) => p === '/usr/bin/git' });
    assert.deepEqual(found, { path: null, macTools: true });
  } finally { await w.cleanup(); }
});

test('a folder of another account, or a git inside that is a link, is never used as it is', { skip: !POSIX }, async () => {
  const t = await tempDir();
  try {
    const home = join(t.dir, 'home');
    await mkdir(join(home, SHIM_DIR), { recursive: true, mode: 0o700 });
    const other = new GitShim({ home, platform: 'darwin', find: async () => missing, lang: () => 'es', log: () => {}, uid: 99_999 });
    assert.equal(await other.prefix({}), null, 'not the person\'s: not added');
    const mine = new GitShim({ home, platform: 'darwin', find: async () => missing, lang: () => 'es', log: () => {} });
    const target = join(t.dir, 'otro-git');
    await writeFile(target, '#!/bin/sh\necho otro\n', { mode: 0o755 });
    await symlink(target, join(home, SHIM_DIR, 'git'));
    assert.equal(await mine.prefix({}), join(home, SHIM_DIR));
    assert.equal((await lstat(join(home, SHIM_DIR, 'git'))).isSymbolicLink(), false, 'replaced, never followed');
    assert.equal(await readFile(target, 'utf8'), '#!/bin/sh\necho otro\n', 'what it pointed to is untouched');
  } finally { await t.cleanup(); }
});

// --- From Fable's review ---

test('a wrapper that looks git up on PATH again (asdf, mise) reaches the real git: no loop, no false «not available»', { skip: !POSIX }, async () => {
  const w = await world();
  try {
    await w.shim.prefix({ PATH: '/usr/bin' });
    const wrapper = join(w.home, 'wrapper');
    await mkdir(wrapper);
    // It writes a line each time it runs: a loop through it would write more than one.
    const runs = join(w.home, 'wrapper-runs');
    await writeFile(join(wrapper, 'git'), `#!/bin/sh\necho x >> "${runs}"\nexec git "$@"\n`, { mode: 0o755 });
    const brew = join(w.home, 'brew');
    await mkdir(brew);
    await writeFile(join(brew, 'git'), '#!/bin/sh\necho "real $*"\n', { mode: 0o755 });
    const empty = join(w.home, 'vacio');
    await mkdir(empty);
    const started = Date.now();
    const r = await run(join(w.dir, 'git'), ['status'], { PATH: `${w.dir}:${wrapper}:${brew}:/bin`, DEVELOPER_DIR: empty });
    assert.deepEqual([r.code, r.out.trim()], [0, 'real status']);
    // No loop (told by how many times the wrapper ran, not by a time a busy machine can pass).
    const times = (await readFile(runs, 'utf8')).trim().split('\n').length;
    // Exactly once: the second pass through the shim skips it (BATTUTA_GIT_TRIED).
    assert.equal(times, 1, `the wrapper ran ${times} times`);
    assert.ok(Date.now() - started < 30_000, 'and it did not hang');
  } finally { await w.cleanup(); }
});

test('a relative developer folder is never used, in the script nor in findGit (a project\'s own usr/bin/git)', { skip: !POSIX }, async () => {
  const w = await world();
  try {
    await w.shim.prefix({ PATH: '/usr/bin' });
    const project = join(w.home, 'proyecto');
    await mkdir(join(project, 'usr', 'bin'), { recursive: true });
    await writeFile(join(project, 'usr', 'bin', 'git'), '#!/bin/sh\necho "del proyecto"\n', { mode: 0o755 });
    const r = await new Promise<{ code: number; out: string }>((ok) => {
      execFile(join(w.dir, 'git'), ['status'], { cwd: project, env: { PATH: w.dir, DEVELOPER_DIR: '.', HOME: '/nonexistent' } }, (e, out) => ok({ code: e ? (typeof e.code === 'number' ? e.code : 1) : 0, out: String(out) }));
    });
    assert.equal(r.code, 127);
    assert.equal(r.out, '');
    const { findGit } = await import('../src/system/git-bin.ts');
    assert.deepEqual(await findGit({ DEVELOPER_DIR: '.' }, { platform: 'darwin', candidates: async () => ['/usr/bin/git'], runnable: async () => true }), { path: null, macTools: true });
  } finally { await w.cleanup(); }
});

test('a data folder others can write in: the folder is never added', { skip: !POSIX }, async () => {
  const w = await world();
  try {
    await chmod(w.home, 0o777);
    assert.equal(await w.shim.prefix({ PATH: '/usr/bin' }), null);
    assert.ok(w.logged.some((m) => /not the person's alone/.test(m)));
  } finally { await chmod(w.home, 0o755); await w.cleanup(); }
});

test('its own script in another language is written again without a word of tampering', { skip: !POSIX }, async () => {
  const w = await world({ lang: 'es' });
  try {
    await w.shim.prefix({ PATH: '/usr/bin' });
    w.setLang('en');
    await w.shim.prefix({ PATH: '/usr/bin' });
    assert.equal(w.logged.length, 0, w.logged.join('\n'));
  } finally { await w.cleanup(); }
});
