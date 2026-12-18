import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { appendFile, mkdir, readFile, readdir, realpath, rm, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { Worktrees } from '../src/core/worktrees.ts';
import { backupIgnored, IgnoredTooBig } from '../src/system/worktrees.ts';
import { createApp } from '../src/wiring.ts';
import { FakeEngine } from '../src/engine/fake.ts';
import { hasLsof, tempDir } from './helpers.ts';

/**
 * Removing a worktree no longer copies its temporary folder (`.battuta-tmp`) to the
 * trash, and what else ignored it would copy has a cap: past it, the worktree is not removed and
 * becomes «dudoso» with the reason. A new installation's cleanup starts in real mode; an existing one
 * in test mode is offered the change in Estado, never changed on its own.
 */
const git = (cwd: string, ...a: string[]) => execFileSync('git', ['-c', 'user.email=t@e.st', '-c', 'user.name=t', ...a], { cwd, stdio: 'pipe' }).toString();
const exists = (p: string) => stat(p).then(() => true, () => false);

/** The worktree was used: its branch moved once, into main, so it is clean and merged but not untouched. */
function usedAndMerged(repo: string, p: string) {
  execFileSync('git', ['-c', 'user.email=t@e.st', '-c', 'user.name=t', 'commit', '-q', '--allow-empty', '-m', 'work'], { cwd: p });
  const branch = execFileSync('git', ['branch', '--show-current'], { cwd: p }).toString().trim();
  execFileSync('git', ['merge', '-q', '--ff-only', branch], { cwd: repo });
}

async function repoWithRemote() {
  const t = await tempDir();
  const dir = await realpath(t.dir);
  const remote = join(dir, 'remote.git');
  const repo = join(dir, 'repo');
  execFileSync('git', ['init', '-q', '--bare', '-b', 'main', remote]);
  execFileSync('git', ['clone', '-q', remote, repo], { stdio: 'pipe' });
  await writeFile(join(repo, 'a.txt'), 'uno\n');
  git(repo, 'add', '-A'); git(repo, 'commit', '-q', '-m', 'init'); git(repo, 'push', '-q', '-u', 'origin', 'main');
  await appendFile(join(repo, '.git', 'info', 'exclude'), '.battuta-tmp/\nnotes.local\nnode_modules/\n');
  const add = (name: string) => { const p = join(repo, '.battuta-worktrees', name); git(repo, 'worktree', 'add', '-q', '-b', `battuta/${name}`, p); return p; };
  return { ...t, dir, repo, add };
}

test('what goes to the trash before a removal: the ignored files but its temporary folder and what is rebuilt; past the cap, nothing', async () => {
  const f = await repoWithRemote();
  try {
    const w = f.add('w');
    await mkdir(join(w, '.battuta-tmp', 'chrome-profile'), { recursive: true });
    await writeFile(join(w, '.battuta-tmp', 'chrome-profile', 'big.bin'), Buffer.alloc(4096));
    await mkdir(join(w, 'node_modules', 'x'), { recursive: true });
    await writeFile(join(w, 'node_modules', 'x', 'i.js'), 'x');
    await writeFile(join(w, 'notes.local'), 'only here\n');
    const dest = join(f.dir, 'trash', 'w');
    assert.equal(await backupIgnored(w, dest, 1024), 1);
    assert.deepEqual(await readdir(dest), ['notes.local']);
    assert.equal(await readFile(join(dest, 'notes.local'), 'utf8'), 'only here\n');
    // Past the cap: nothing copied, and why.
    await writeFile(join(w, 'notes.local'), Buffer.alloc(2048));
    const other = join(f.dir, 'trash', 'w2');
    await assert.rejects(backupIgnored(w, other, 1024), (e: unknown) => e instanceof IgnoredTooBig && e.bytes >= 2048);
    assert.equal(await exists(other), false, 'nothing copied');
  } finally { await f.cleanup(); }
});

test('a worktree whose ignored files weigh more than the trash keeps is not removed: «dudoso», with the reason', { skip: !hasLsof() && 'removing needs lsof to tell no process has the folder open' }, async () => {
  const f = await repoWithRemote();
  try {
    let now = Date.now();
    const doubts: [string, string][] = [];
    const home = join(f.dir, 'home');
    // As the owners list does: a doubt makes it «unknown», a cleared one Battuta's again.
    const owner = new Map<string, 'ours' | 'unknown'>();
    const svc = new Worktrees({
      repoTrusted: async () => true, home, busy: () => false, now: () => now, ownerOf: (p) => owner.get(p) ?? 'ours', trashDir: join(home, 'trash'), trashIgnoredMax: 1024,
      onDoubt: (p, why) => { doubts.push([p, why]); owner.set(p, 'unknown'); }, onDoubtCleared: (p) => { owner.set(p, 'ours'); },
    });
    await svc.load();
    const heavy = f.add('heavy');
    await writeFile(join(heavy, 'notes.local'), Buffer.alloc(4096));
    // Its temporary folder does not count: it goes with the worktree.
    const light = f.add('light');
    await mkdir(join(light, '.battuta-tmp'), { recursive: true });
    await writeFile(join(light, '.battuta-tmp', 'shot.png'), Buffer.alloc(8192));
    for (const p of [heavy, light]) await svc.trash(f.repo, p, null);
    now += 8 * 864e5;
    const lines = await svc.sweep([f.repo], 'real');
    assert.equal(await exists(join(heavy, 'notes.local')), true, `kept: ${lines.join(' | ')}`);
    assert.equal(await exists(light), false, `its temporary folder went with it: ${lines.join(' | ')}`);
    assert.deepEqual(doubts.map(([p]) => p), [heavy]);
    assert.match(doubts[0]![1], /ignored files weigh/);
    assert.match((await svc.forProject(f.repo)).find((v) => v.path === heavy)?.doubt ?? '', /ignored files weigh/);
    // The next sweep weighs it again: still heavy, still kept.
    now += 864e5;
    await svc.sweep([f.repo], 'test');
    assert.equal(owner.get(heavy), 'unknown');
    // Its heavy file gone: the sweep finds the reason gone, and it is Battuta's again.
    await writeFile(join(heavy, 'notes.local'), 'small\n');
    now += 864e5;
    await svc.sweep([f.repo], 'test');
    assert.equal(owner.get(heavy), 'ours');
    assert.equal((await svc.forProject(f.repo)).find((v) => v.path === heavy)?.doubt, null);
    usedAndMerged(f.repo, heavy);
    assert.equal(await svc.onSessionClosed(f.repo, heavy), 'trashed', 'a worktree like any other');
    await svc.flush();
  } finally { await f.cleanup(); }
});

async function boot(home: string, dir: string) {
  const app = await createApp({ env: { BATTUTA_HOME: home, CLAUDE_CONFIG_DIR: join(dir, 'claude'), PATH: process.env.PATH, LANG: 'en_US.UTF-8' }, port: 0, webRoot: dir, engine: new FakeEngine() });
  const base = `http://127.0.0.1:${app.port}`;
  const { code } = (await (await fetch(`${base}/api/open-code`, { method: 'POST', headers: { 'x-battuta-token': app.token, 'content-type': 'application/json' }, body: '{}' })).json()) as { code: string };
  const { session } = (await (await fetch(`${base}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code }) })).json()) as { session: string };
  const h = { 'x-battuta-session': session, 'content-type': 'application/json' };
  const get = async <T>(path: string) => (await (await fetch(`${base}${path}`, { headers: h })).json()) as T;
  const post = (path: string, body: unknown) => fetch(`${base}${path}`, { method: 'POST', headers: h, body: JSON.stringify(body) });
  return { app, get, post };
}

test('the cleanup mode: a new installation starts real; an existing one in test is offered the change once, never changed', async () => {
  const { dir, cleanup } = await tempDir();
  const home = join(dir, 'home');
  try {
    let b = await boot(home, dir);
    assert.equal((await b.get<{ mode: string }>('/api/cleanup')).mode, 'real', 'a new installation');
    assert.equal((await b.get<{ cleanupOffer?: boolean }>('/api/state')).cleanupOffer, undefined);
    await b.app.close();
    // An installation from before: test mode, written when nobody chose it.
    const file = join(home, 'settings.json');
    const s = JSON.parse(await readFile(file, 'utf8')) as Record<string, unknown>;
    s.cleanupMode = 'test';
    delete s.cleanupChosen;
    await writeFile(file, JSON.stringify(s));
    b = await boot(home, dir);
    assert.equal((await b.get<{ mode: string }>('/api/cleanup')).mode, 'test', 'never changed on its own');
    assert.equal((await b.get<{ cleanupOffer?: boolean }>('/api/state')).cleanupOffer, true, 'offered in Estado');
    // The person answers (here: stays in test): not offered again, also after a restart.
    assert.equal((await b.post('/api/cleanup/mode', { mode: 'test' })).status, 204);
    assert.equal((await b.get<{ cleanupOffer?: boolean }>('/api/state')).cleanupOffer, undefined);
    await b.app.close();
    b = await boot(home, dir);
    assert.equal((await b.get<{ cleanupOffer?: boolean }>('/api/state')).cleanupOffer, undefined);
    assert.equal((await b.get<{ mode: string }>('/api/cleanup')).mode, 'test');
    await b.app.close();
    // A data folder with sessions but its settings file missing is not a new installation: test, and offered.
    await rm(file);
    b = await boot(home, dir);
    assert.equal((await b.get<{ mode: string }>('/api/cleanup')).mode, 'test');
    assert.equal((await b.get<{ cleanupOffer?: boolean }>('/api/state')).cleanupOffer, true);
    await b.app.close();
  } finally { await cleanup(); }
});

test('a worktree nobody committed in but whose session left files in its temporary folder goes to the trash, not away at once', async () => {
  const f = await repoWithRemote();
  try {
    const home = join(f.dir, 'home');
    const svc = new Worktrees({ repoTrusted: async () => true, home, busy: () => false, trashDir: join(home, 'trash'), ownerOf: () => 'ours' });
    await svc.load();
    // A report the session wrote and showed: kept 7 days with its worktree, and quietly (no toast).
    const report = f.add('report');
    await mkdir(join(report, '.battuta-tmp', 'out'), { recursive: true });
    await writeFile(join(report, '.battuta-tmp', 'out', 'informe.md'), '# Informe\n');
    assert.equal(await svc.onSessionClosed(f.repo, report), 'scratch');
    assert.equal(await readFile(join(report, '.battuta-tmp', 'out', 'informe.md'), 'utf8'), '# Informe\n');
    assert.ok((await svc.forProject(f.repo)).find((v) => v.path === report)?.trashedUntil, 'in the worktree trash');
    // The empty folder every launch makes is not something left: that one still goes at once.
    const empty = f.add('empty');
    await mkdir(join(empty, '.battuta-tmp', 'clone-x'), { recursive: true });
    const r = await svc.onSessionClosed(f.repo, empty);
    assert.equal(r, hasLsof() ? 'removed' : 'trashed');
    await svc.flush();
  } finally { await f.cleanup(); }
});
