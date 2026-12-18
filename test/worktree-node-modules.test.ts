import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, readdir, readFile, realpath, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { cloneDir } from '../src/system/clone-dir.ts';
import { cloneNodeModules, installedMatchesLock } from '../src/core/worktree-node-modules.ts';
import { makeWorktree, type NewWorktreeDeps } from '../src/core/new-worktree.ts';
import { tempDir } from './helpers.ts';

// A new worktree's node_modules cloned from the main checkout's: about 10 MB instead of a whole
// install, only when nothing differs, and never anything left half made.

const git = (cwd: string, ...a: string[]) => execFileSync('git', ['-c', 'user.email=t@e.st', '-c', 'user.name=t', '-c', 'core.hooksPath=/dev/null', ...a], { cwd, stdio: 'pipe' }).toString().trim();
const exists = (p: string) => stat(p).then(() => true, () => false);
const node = process.execPath;

const pkg = (version: string, extra: Record<string, unknown> = {}) => ({ version, resolved: `https://registry.example/a-${version}.tgz`, integrity: `sha512-${version}`, ...extra });
const lockOf = (packages: Record<string, unknown>) => JSON.stringify({ name: 'p', lockfileVersion: 3, requires: true, packages: { '': { name: 'p' }, ...packages } }, null, 2);
const installedOf = (packages: Record<string, unknown>) => JSON.stringify({ name: 'p', lockfileVersion: 3, requires: true, packages });

test('what is installed is what the lockfile asks for', () => {
  const lock = lockOf({ 'node_modules/a': pkg('1.0.0'), 'node_modules/b-other-os': pkg('2.0.0', { optional: true }) });
  assert.equal(installedMatchesLock(lock, installedOf({ 'node_modules/a': pkg('1.0.0') })), true, 'an optional build of another system may be missing');
  assert.equal(installedMatchesLock(lock, installedOf({ 'node_modules/a': pkg('0.9.0') })), false, 'an older version (a pull without npm ci)');
  assert.equal(installedMatchesLock(lock, installedOf({})), false, 'a package the lockfile asks for is missing');
  assert.equal(installedMatchesLock(lock, installedOf({ 'node_modules/a': pkg('1.0.0'), 'node_modules/c': pkg('1.0.0') })), false, 'a package the lockfile does not have');
  assert.equal(installedMatchesLock(lock, installedOf({ 'node_modules/a': pkg('1.0.0', { integrity: 'sha512-other' }) })), false, 'another integrity');
  assert.equal(installedMatchesLock(lock, null), false, 'nothing installed');
  assert.equal(installedMatchesLock(lock, '{not json'), false, 'unreadable');
});

test('workspaces and links are not cloned: their folders would be missing or point elsewhere', () => {
  const workspaces = lockOf({ 'packages/a': { name: 'a', version: '1.0.0' }, 'node_modules/a': { resolved: 'packages/a', link: true }, 'packages/a/node_modules/x': pkg('1.0.0') });
  assert.equal(installedMatchesLock(workspaces, installedOf({ 'node_modules/a': { resolved: 'packages/a', link: true } })), false, 'a workspace: its own node_modules is not at the top');
  const fileDep = lockOf({ 'node_modules/lib': { resolved: '../lib', link: true }, '../lib': { version: '1.0.0' } });
  assert.equal(installedMatchesLock(fileDep, installedOf({ 'node_modules/lib': { resolved: '../lib', link: true } })), false, 'a file: dependency is a relative link');
  const onlyLink = lockOf({ 'node_modules/lib': { resolved: '../lib', link: true } });
  assert.equal(installedMatchesLock(onlyLink, installedOf({ 'node_modules/lib': { resolved: '../lib', link: true } })), false, 'a link alone says no');
});

/** A folder to clone and a scratch folder, in a temporary folder. */
async function dirs() {
  const t = await tempDir();
  const dir = await realpath(t.dir);
  const src = join(dir, 'src');
  await mkdir(join(src, 'pkg', '.bin'), { recursive: true });
  await writeFile(join(src, 'pkg', 'index.js'), 'module.exports = 1;\n');
  const scratch = join(dir, 'scratch');
  await mkdir(scratch);
  return { ...t, dir, src, scratch, dest: join(dir, 'dest') };
}

/** A program that copies like a clone would, then does `after` (a Node script). */
const fakeCopy = (after = '') => (src: string, dest: string): [string, string[]] => [node, ['-e', `require('fs').cpSync(${JSON.stringify(src)}, ${JSON.stringify(dest)}, { recursive: true }); ${after}`]];

test('a clone that works is moved into place whole, and the scratch folder is left empty', async () => {
  const d = await dirs();
  try {
    assert.equal(await cloneDir(d.src, d.dest, { scratch: d.scratch, command: fakeCopy() }), true);
    assert.equal(await readFile(join(d.dest, 'pkg', 'index.js'), 'utf8'), 'module.exports = 1;\n');
    assert.deepEqual(await readdir(d.scratch), []);
  } finally { await d.cleanup(); }
});

test('a clone that fails leaves nothing: no folder in place, nothing half made in the scratch folder', async () => {
  const d = await dirs();
  try {
    assert.equal(await cloneDir(d.src, d.dest, { scratch: d.scratch, command: fakeCopy('process.exit(1);') }), false);
    assert.equal(await exists(d.dest), false);
    assert.deepEqual(await readdir(d.scratch), []);
  } finally { await d.cleanup(); }
});

test('a clone past its time is stopped first, then its half is removed', async () => {
  const d = await dirs();
  try {
    // It keeps writing after its time: if it were not stopped before the removal, a file would come back.
    const keepsWriting = `const fs = require('fs'); let i = 0; setInterval(() => { try { fs.writeFileSync(require('path').join(${JSON.stringify(d.scratch)}, 'late-' + i++), 'x'); } catch {} }, 20);`;
    const started = Date.now();
    assert.equal(await cloneDir(d.src, d.dest, { scratch: d.scratch, timeoutMs: 300, command: fakeCopy(keepsWriting) }), false);
    assert.ok(Date.now() - started < 10_000, 'it does not wait for the program to end on its own');
    assert.equal(await exists(d.dest), false);
    const left = await readdir(d.scratch);
    // What it wrote before it was stopped may stay as loose files of the fake; nothing appears after.
    await new Promise((r) => setTimeout(r, 200));
    assert.deepEqual(await readdir(d.scratch), left, 'the program was stopped: nothing new is written');
    assert.equal(left.some((n) => n.startsWith('clone-')), false, 'its half copy is gone');
  } finally { await d.cleanup(); }
});

test('caches that keep the main checkout\'s paths are left out of the clone', async () => {
  const d = await dirs();
  try {
    await mkdir(join(d.src, '.cache', 'babel'), { recursive: true });
    await writeFile(join(d.src, '.cache', 'babel', 'x.json'), '{"from":"/main"}');
    await mkdir(join(d.src, '.vite'), { recursive: true });
    assert.equal(await cloneDir(d.src, d.dest, { scratch: d.scratch, drop: ['.cache', '.vite'], command: fakeCopy() }), true);
    assert.equal(await exists(join(d.dest, '.cache')), false);
    assert.equal(await exists(join(d.dest, '.vite')), false);
    assert.equal(await exists(join(d.dest, 'pkg', 'index.js')), true);
    assert.equal(await exists(join(d.src, '.cache', 'babel', 'x.json')), true, 'the main one is not touched');
  } finally { await d.cleanup(); }
});

test('one clone at a time', async () => {
  const d = await dirs();
  try {
    const log = join(d.dir, 'log');
    const step = (src: string, dest: string): [string, string[]] => [node, ['-e', `const fs = require('fs'); fs.appendFileSync(${JSON.stringify(log)}, 'start '); fs.cpSync(${JSON.stringify(src)}, ${JSON.stringify(dest)}, { recursive: true }); setTimeout(() => fs.appendFileSync(${JSON.stringify(log)}, 'end '), 200);`]];
    const [a, b] = await Promise.all([
      cloneDir(d.src, join(d.dir, 'one'), { scratch: d.scratch, command: step }),
      cloneDir(d.src, join(d.dir, 'two'), { scratch: d.scratch, command: step }),
    ]);
    assert.equal(a && b, true);
    assert.equal(await readFile(log, 'utf8'), 'start end start end ');
  } finally { await d.cleanup(); }
});

test('never over a folder already there, and nothing where there is no way to clone', async () => {
  const d = await dirs();
  try {
    await mkdir(join(d.dest, 'mine'), { recursive: true });
    assert.equal(await cloneDir(d.src, d.dest, { scratch: d.scratch, command: fakeCopy() }), false);
    assert.deepEqual(await readdir(d.dest), ['mine']);
    assert.equal(await cloneDir(d.src, join(d.dir, 'other'), { scratch: d.scratch, command: () => null }), false);
    assert.equal(await exists(join(d.dir, 'other')), false);
  } finally { await d.cleanup(); }
});

test('with this system\'s own clone: the whole folder, or nothing (a filesystem that cannot clone)', async () => {
  const d = await dirs();
  try {
    const ok = await cloneDir(d.src, d.dest, { scratch: d.scratch });
    if (ok) assert.equal(await readFile(join(d.dest, 'pkg', 'index.js'), 'utf8'), 'module.exports = 1;\n');
    else assert.equal(await exists(d.dest), false);
    if (process.platform === 'win32') assert.equal(ok, false, 'Windows has no clone');
    assert.deepEqual(await readdir(d.scratch), []);
  } finally { await d.cleanup(); }
});

/** A repository whose main checkout has an installed node_modules and its lockfile, both ignored. */
async function project(o: { ignoreModules?: boolean } = {}) {
  const t = await tempDir();
  const dir = await realpath(t.dir);
  const repo = join(dir, 'repo');
  execFileSync('git', ['init', '-q', '-b', 'main', repo]);
  const lock = lockOf({ 'node_modules/a': pkg('1.0.0') });
  await writeFile(join(repo, 'package-lock.json'), lock);
  if (o.ignoreModules !== false) await writeFile(join(repo, '.gitignore'), 'node_modules/\n');
  git(repo, 'add', '-A');
  git(repo, 'commit', '-q', '-m', 'init');
  await mkdir(join(repo, 'node_modules', 'a'), { recursive: true });
  await writeFile(join(repo, 'node_modules', '.package-lock.json'), installedOf({ 'node_modules/a': pkg('1.0.0') }));
  const wt = join(dir, 'wt');
  git(repo, 'worktree', 'add', '-q', '-b', 'w', wt);
  const calls: { src: string; dest: string }[] = [];
  const clone: typeof cloneDir = async (src, dest) => { calls.push({ src, dest }); return true; };
  return { ...t, dir, repo, wt, calls, clone };
}

test('cloned when the lockfiles are the same and the main install is that lockfile\'s', async () => {
  const p = await project();
  try {
    assert.equal(await cloneNodeModules(p.repo, p.wt, { clone: p.clone }), true);
    assert.deepEqual(p.calls, [{ src: join(p.repo, 'node_modules'), dest: join(p.wt, 'node_modules') }]);
  } finally { await p.cleanup(); }
});

test('not cloned: another lockfile in the worktree, a main install left behind, or node_modules not ignored', async () => {
  const p = await project();
  try {
    await writeFile(join(p.wt, 'package-lock.json'), lockOf({ 'node_modules/a': pkg('2.0.0') }));
    assert.equal(await cloneNodeModules(p.repo, p.wt, { clone: p.clone }), false, 'another lockfile');
    git(p.wt, 'checkout', '--', 'package-lock.json');
    await writeFile(join(p.repo, 'node_modules', '.package-lock.json'), installedOf({ 'node_modules/a': pkg('0.9.0') }));
    assert.equal(await cloneNodeModules(p.repo, p.wt, { clone: p.clone }), false, 'the main install is older than its lockfile');
    assert.deepEqual(p.calls, []);
  } finally { await p.cleanup(); }
  const q = await project({ ignoreModules: false });
  try {
    assert.equal(await cloneNodeModules(q.repo, q.wt, { clone: q.clone }), false, 'a cloned node_modules would show as new files');
    assert.deepEqual(q.calls, []);
  } finally { await q.cleanup(); }
});

test('a new worktree asks for the clone of the main checkout\'s folder into its own, and a failure changes nothing', async () => {
  const p = await project();
  try {
    const seen: [string, string][] = [];
    const deps = (ok: boolean): NewWorktreeDeps => ({
      forbidden: async () => false,
      repoTrusted: async () => true,
      owners: { record: () => {}, forget: () => {} },
      cloneModules: async (main, folder) => { seen.push([main, folder]); if (!ok) throw new Error('boom'); return true; },
    });
    const w = await makeWorktree(deps(true), p.repo, 'con-modulos', 'head');
    assert.deepEqual(seen, [[p.repo, w.root]]);
    const w2 = await makeWorktree(deps(false), p.repo, 'sin-modulos', 'head');
    assert.equal(await exists(w2.root), true, 'the worktree is made all the same');
  } finally { await p.cleanup(); }
});
