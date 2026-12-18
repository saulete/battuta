import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { chmod, mkdir, readFile, readdir, realpath, rm, stat, symlink, utimes, writeFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { hasLsof, tempDir } from './helpers.ts';
import { WorktreeOwners, type Ownership } from '../src/core/worktree-owners.ts';
import { Worktrees } from '../src/core/worktrees.ts';
import { lastChangeIn } from '../src/system/fsinfo.ts';

/** These tests are about ownership and the sweep: their repositories are trusted (repository trust has its own tests). */
const trustAll = async () => true;
const git = (cwd: string, ...a: string[]) => execFileSync('git', ['-c', 'user.email=t@e.st', '-c', 'user.name=t', ...a], { cwd }).toString();
const exists = (p: string) => stat(p).then(() => true, () => false);

test('the owners list: missing until seeded, then trusted; a folder inside a worktree makes it Battuta\'s; paths resolved', async () => {
  const t = await tempDir();
  try {
    const dir = await realpath(t.dir);
    const file = join(dir, 'home', 'worktree-owners.json');
    const ours = join(dir, 'repo', '.claude', 'worktrees', 'ours');
    const kilo = join(dir, 'kilo', 'pool', 'w1');
    const sub = join(dir, 'repo', '.claude', 'worktrees', 'sub');
    await mkdir(join(sub, 'packages', 'api'), { recursive: true });
    await mkdir(ours, { recursive: true });
    await mkdir(kilo, { recursive: true });

    const o = new WorktreeOwners({ file });
    assert.equal(await o.load(), 'missing');
    assert.equal(o.ownerOf(ours), 'unknown', 'not seeded yet: nothing is known');
    await o.seed([ours, join(sub, 'packages', 'api')]);
    assert.equal(o.status, 'ok');
    assert.equal(o.ownerOf(ours), 'ours');
    assert.equal(o.ownerOf(sub), 'ours', 'a session worked in a subfolder of it (a project inside a monorepo)');
    assert.equal(o.ownerOf(kilo), 'foreign');
    // A worktree made from inside another one (another tool's): the inner one does not make the outer ours.
    const outer = join(dir, 'kilo', 'pool', 'w2');
    const inner = join(outer, '.claude', 'worktrees', 'y');
    await mkdir(join(inner, 'src'), { recursive: true });
    await o.record(join(inner, 'src'));
    assert.equal(o.ownerOf(outer, [join(dir, 'kilo-main'), outer, inner]), 'foreign');
    assert.equal(o.ownerOf(inner, [join(dir, 'kilo-main'), outer, inner]), 'ours');
    await o.seed([kilo]);
    assert.equal(o.ownerOf(kilo), 'foreign', 'seeded once only');

    // Through a link: stored by its real path.
    const link = join(dir, 'link');
    await symlink(join(dir, 'repo'), link);
    const viaLink = join(link, '.claude', 'worktrees', 'later');
    await mkdir(viaLink, { recursive: true });
    await o.record(viaLink);
    await o.flush();
    const saved = JSON.parse(await readFile(file, 'utf8')) as { version: number; folders: Record<string, number> };
    assert.equal(saved.version, 1);
    assert.ok(saved.folders[join(dir, 'repo', '.claude', 'worktrees', 'later')], Object.keys(saved.folders).join(', '));

    const again = new WorktreeOwners({ file });
    assert.equal(await again.load(), 'ok');
    assert.equal(again.ownerOf(join(dir, 'repo', '.claude', 'worktrees', 'later')), 'ours');
    assert.equal(again.ownerOf(ours), 'ours');
    assert.equal(again.ownerOf(kilo), 'foreign');
  } finally { await t.cleanup(); }
});

test('a broken owners file: every worktree unknown, a copy kept, nothing written over it in that run; the next start seeds again', async () => {
  const t = await tempDir();
  try {
    const dir = await realpath(t.dir);
    const home = join(dir, 'home');
    await mkdir(home, { recursive: true });
    const file = join(home, 'worktree-owners.json');
    const w = join(dir, 'w');
    await mkdir(w);
    for (const bad of ['{ not json', JSON.stringify({ version: 2, folders: {} }), JSON.stringify({ version: 1, folders: { [w]: 'yesterday' } })]) {
      await writeFile(file, bad);
      const o = new WorktreeOwners({ file });
      assert.equal(await o.load(), 'unreadable', bad);
      assert.equal(o.ownerOf(w), 'unknown');
      await o.record(w);
      await o.flush();
      assert.equal(o.ownerOf(w), 'unknown', 'still unknown: never from a list that could not be read');
      assert.equal(await exists(file), false, 'not replaced by a partial list');
      assert.ok((await readdir(home)).some((n) => n.startsWith('worktree-owners.json.broken-')), 'the broken one is kept aside');
      const next = new WorktreeOwners({ file });
      assert.equal(await next.load(), 'missing', 'the next start seeds a new list');
    }
  } finally { await t.cleanup(); }
});

test('a list that cannot be written when seeding stays unknown; the list is bounded', async () => {
  const t = await tempDir();
  try {
    const dir = await realpath(t.dir);
    // Its folder is a plain file: the list cannot even be read.
    await writeFile(join(dir, 'home'), 'a file, not a folder');
    const o = new WorktreeOwners({ file: join(dir, 'home', 'worktree-owners.json') });
    assert.equal(await o.load(), 'unreadable');
    assert.equal(o.ownerOf(join(dir, 'w')), 'unknown');
    // A folder that cannot be written: the seed fails and nothing is known.
    if (process.platform !== 'win32' && process.getuid?.() !== 0) {
      await mkdir(join(dir, 'ro'));
      await chmod(join(dir, 'ro'), 0o555);
      const ro = new WorktreeOwners({ file: join(dir, 'ro', 'worktree-owners.json') });
      assert.equal(await ro.load(), 'missing');
      await ro.seed([join(dir, 'w')]);
      assert.equal(ro.status, 'missing');
      assert.equal(ro.ownerOf(join(dir, 'w')), 'unknown');
      await chmod(join(dir, 'ro'), 0o755);
    }

    let now = 1_000;
    const small = new WorktreeOwners({ file: join(dir, 'small', 'owners.json'), max: 3, now: () => now });
    await small.load();
    await small.seed([]);
    for (const n of ['a', 'b', 'c', 'd', 'e']) { now += 1000; await mkdir(join(dir, n)); await small.record(join(dir, n)); }
    await small.flush();
    const saved = JSON.parse(await readFile(join(dir, 'small', 'owners.json'), 'utf8')) as { folders: Record<string, number> };
    assert.deepEqual(Object.keys(saved.folders).map((k) => basename(k)).sort(), ['c', 'd', 'e'], 'the oldest go');
  } finally { await t.cleanup(); }
});

async function repoWithRemote() {
  const t = await tempDir();
  const dir = await realpath(t.dir);
  const remote = join(dir, 'remote.git');
  const repo = join(dir, 'repo');
  execFileSync('git', ['init', '-q', '--bare', '-b', 'main', remote]);
  execFileSync('git', ['clone', '-q', remote, repo]);
  git(repo, 'config', 'user.email', 't@e.st');
  git(repo, 'config', 'user.name', 't');
  await writeFile(join(repo, 'a.txt'), 'uno\n');
  git(repo, 'add', '-A');
  git(repo, 'commit', '-q', '-m', 'init');
  git(repo, 'push', '-q', '-u', 'origin', 'main');
  // Clean, merged and quiet for two days: what the sweep sends to the trash.
  const add = async (name: string, at = join(repo, '.claude', 'worktrees', name)) => {
    git(repo, 'worktree', 'add', '-q', '-b', `worktree-${name}`, at);
    const old = new Date(Date.now() - 2 * 864e5);
    await utimes(join(repo, '.git', 'worktrees', name, 'logs', 'HEAD'), old, old);
    return at;
  };
  return { ...t, dir, repo, add };
}

test('the sweep acts only on Battuta\'s own worktrees, in test and in real mode: never another tool\'s nor one it cannot tell', async (t) => {
  if (!hasLsof()) { t.skip('lsof is not installed: the sweep cannot tell whether a worktree is in use'); return; }
  const f = await repoWithRemote();
  try {
    const home = join(f.dir, 'home');
    const ours = await f.add('ours');
    const foreign = await f.add('kilo', join(f.dir, 'kilo-pool', 'kilo'));
    const unknown = await f.add('unknown');
    const owner: Record<string, Ownership> = { [ours]: 'ours', [foreign]: 'foreign', [unknown]: 'unknown' };
    let now = Date.now();
    const svc = new Worktrees({ repoTrusted: trustAll, home, busy: () => false, now: () => now, trashDir: join(home, 'trash'), ownerOf: (p) => owner[p] ?? 'unknown' });
    await svc.load();

    const test1 = await svc.sweep([f.repo], 'test');
    assert.deepEqual(test1.map((l) => l.replace(/^would trash (.*?): .*/, '$1')), [ours], test1.join(' | '));
    assert.equal(svc.trashedPaths().size, 0, 'test mode marks nothing');
    const log = await readFile(join(home, 'cleanup.log'), 'utf8');
    assert.ok(!log.includes(foreign) && !log.includes(unknown), 'no line about the others');

    const real = await svc.sweep([f.repo], 'real');
    assert.deepEqual([...svc.trashedPaths()], [ours], real.join(' | '));

    // Sent to the trash by hand meanwhile (the trash button of an unknown one; an older mark of a foreign one).
    await svc.trash(f.repo, foreign, 'worktree-kilo');
    await svc.trash(f.repo, unknown, 'worktree-unknown');
    now += 8 * 864e5;
    const later = await svc.sweep([f.repo], 'real');
    assert.equal(await exists(ours), false, `Battuta's own is removed after 7 days: ${later.join(' | ')}`);
    assert.equal(await exists(foreign), true, 'another tool\'s stays');
    assert.equal(await exists(unknown), true, 'one it cannot tell stays');
    assert.equal(svc.trashedPaths().has(foreign), false, 'and comes back to its project page');
    assert.equal(svc.trashedPaths().has(unknown), false, 'after its 7 days it only leaves the trash list, never removed');
    assert.ok(later.every((l) => !l.includes(foreign) && !l.includes(unknown)), later.join(' | '));
    await svc.flush();

    // Without a list at all, nothing is swept.
    const blind = new Worktrees({ repoTrusted: trustAll, home: join(f.dir, 'home2'), busy: () => false });
    await blind.load();
    assert.deepEqual(await blind.sweep([f.repo], 'real'), []);
    assert.equal(blind.trashedPaths().size, 0);
    await blind.flush();
  } finally { await f.cleanup(); }
});

test('with the owners file missing or broken, the real sweep touches nothing; once trusted, only Battuta\'s', async (t) => {
  if (!hasLsof()) { t.skip('lsof is not installed: the sweep cannot tell whether a worktree is in use'); return; }
  const f = await repoWithRemote();
  try {
    const home = join(f.dir, 'home');
    await mkdir(home, { recursive: true });
    const file = join(home, 'worktree-owners.json');
    const mine = await f.add('mine');
    const other = await f.add('other');
    for (const setup of [async () => {}, async () => { await writeFile(file, '{ broken'); }]) {
      await setup();
      const owners = new WorktreeOwners({ file });
      await owners.load();
      const svc = new Worktrees({ repoTrusted: trustAll, home: join(home, `wt-${Math.random()}`), busy: () => false, ownerOf: (p) => owners.ownerOf(p) });
      await svc.load();
      assert.deepEqual(await svc.sweep([f.repo], 'real'), []);
      assert.equal(svc.trashedPaths().size, 0);
      const views = await svc.forProject(f.repo);
      assert.deepEqual(views.map((v) => v.owner), ['unknown', 'unknown']);
      await svc.flush();
    }
    const owners = new WorktreeOwners({ file });
    assert.equal(await owners.load(), 'missing');
    await mkdir(join(mine, 'src'));
    await owners.seed([join(mine, 'src')]);
    const svc = new Worktrees({ repoTrusted: trustAll, home: join(home, 'wt-final'), busy: () => false, ownerOf: (p) => owners.ownerOf(p) });
    await svc.load();
    await svc.sweep([f.repo], 'real');
    assert.deepEqual([...svc.trashedPaths()], [mine]);
    assert.equal((await svc.forProject(f.repo)).find((v) => v.path === other)?.owner, 'foreign');
    await svc.flush();
  } finally { await f.cleanup(); }
});

test('parked: never another tool\'s; an unknown one is; how long it has been stopped, from its session\'s close or its files', async () => {
  const f = await repoWithRemote();
  try {
    const home = join(f.dir, 'home');
    const kilo = await f.add('kilo');
    const mine = await f.add('mine');
    const lost = await f.add('lost');
    for (const p of [kilo, mine, lost]) await writeFile(join(p, 'work.txt'), 'half done\n');
    const owner: Record<string, Ownership> = { [kilo]: 'foreign', [mine]: 'ours', [lost]: 'unknown' };
    const closedAt = Date.now() - 3 * 3600_000;
    let now = Date.now();
    const svc = new Worktrees({ repoTrusted: trustAll, home, busy: () => false, now: () => now, ownerOf: (p) => owner[p]!, stoppedAt: (p) => (p === mine ? closedAt : null) });
    await svc.load();
    // Its files last changed ten days ago (folders too): that is when it stopped.
    const tenDays = new Date(Date.now() - 10 * 864e5);
    await mkdir(join(lost, 'src'));
    await writeFile(join(lost, 'src', 'x.ts'), 'x\n');
    for (const p of [join(lost, 'src', 'x.ts'), join(lost, 'src'), join(lost, 'work.txt'), join(lost, 'a.txt'), lost]) await utimes(p, tenDays, tenDays);
    const views = await svc.forProject(f.repo);
    const v = (p: string) => views.find((x) => x.path === p)!;
    assert.deepEqual([v(kilo).owner, v(kilo).parked, v(kilo).stoppedSince], ['foreign', false, null], 'another tool\'s is never parked');
    assert.deepEqual([v(mine).owner, v(mine).parked, v(mine).stoppedSince], ['ours', true, closedAt], 'from its last session\'s close');
    assert.deepEqual([v(lost).owner, v(lost).parked], ['unknown', true]);
    assert.equal(v(lost).stoppedSince, Math.floor(tenDays.getTime()), 'from its files\' last change');
    assert.equal('quietDays' in v(mine), false, 'the HEAD-based days are gone');

    // The walk is reused for 15 minutes while its top folder does not change…
    const stopped = async () => (await svc.forProject(f.repo)).find((x) => x.path === lost)!.stoppedSince;
    await writeFile(join(lost, 'src', 'later.ts'), 'later\n');
    const twoDays = new Date(Date.now() - 2 * 864e5);
    await utimes(join(lost, 'src', 'later.ts'), twoDays, twoDays);
    await utimes(join(lost, 'src'), twoDays, twoDays);
    now += 10 * 60_000;
    assert.equal(await stopped(), Math.floor(tenDays.getTime()), 'reused within 15 minutes');
    now += 6 * 60_000;
    assert.equal(await stopped(), Math.floor(twoDays.getTime()), 'walked again after 15 minutes');
    // …and walked again at once when a file comes or goes at its top.
    await writeFile(join(lost, 'top.txt'), 'new\n');
    const st = await stat(join(lost, 'top.txt'));
    assert.equal(await stopped(), Math.floor(Math.max(st.mtimeMs, (await stat(lost)).mtimeMs)), 'its top folder changed');
    await svc.flush();
  } finally { await f.cleanup(); }
});

test('the last change of a folder leaves out .git and node_modules, and is bounded', async () => {
  const t = await tempDir();
  try {
    const old = new Date(Date.now() - 5 * 864e5);
    await mkdir(join(t.dir, 'node_modules', 'x'), { recursive: true });
    await mkdir(join(t.dir, '.git'), { recursive: true });
    await writeFile(join(t.dir, 'a.txt'), 'a\n');
    await writeFile(join(t.dir, 'node_modules', 'x', 'new.js'), 'new\n');
    await writeFile(join(t.dir, '.git', 'index'), 'new\n');
    await utimes(join(t.dir, 'a.txt'), old, old);
    const older = new Date(Date.now() - 6 * 864e5);
    await utimes(t.dir, older, older);
    assert.equal(await lastChangeIn(t.dir), Math.floor(old.getTime()));
    // The folder itself counts too: a file removed at its top changes only its time.
    await utimes(t.dir, new Date(old.getTime() + 1000), new Date(old.getTime() + 1000));
    assert.equal(await lastChangeIn(t.dir), Math.floor(old.getTime() + 1000));
    assert.equal(await lastChangeIn(join(t.dir, 'nothing-here')), null);
    assert.equal(await lastChangeIn(join(t.dir, 'a.txt')), null, 'not a folder');
    assert.notEqual(await lastChangeIn(t.dir, { maxEntries: 1 }), null, 'bounded: the newest seen so far');
  } finally { await t.cleanup(); }
});

test('the owners list: a folder past another checkout\'s root does not count; recorded again within a day, untouched; undecided at the first start', async () => {
  const t = await tempDir();
  try {
    const dir = await realpath(t.dir);
    // A home folder that is a worktree (dotfiles), with a Battuta project inside it, its own repo.
    const homeWt = join(dir, 'home-wt');
    const project = join(homeWt, 'Projects', 'app');
    const inProject = join(project, '.claude', 'worktrees', 'z');
    await mkdir(join(project, '.git'), { recursive: true });
    await mkdir(inProject, { recursive: true });
    await writeFile(join(inProject, '.git'), 'gitdir: elsewhere\n');
    let now = 1_000_000;
    const file = join(dir, 'owners.json');
    const o = new WorktreeOwners({ file, now: () => now });
    await o.load();
    await mkdir(join(dir, 'old-one'));
    await o.seed([project, inProject], [join(dir, 'old-one')]);
    assert.equal(o.ownerOf(homeWt), 'foreign', 'a project inside it, another repo, does not make it Battuta\'s');
    assert.equal(o.ownerOf(inProject), 'ours');
    assert.equal(o.ownerOf(join(dir, 'old-one')), 'unknown', 'kept undecided');
    assert.equal(o.ownerOf(join(dir, 'other')), 'foreign');
    await o.record(join(dir, 'old-one'));
    assert.equal(o.ownerOf(join(dir, 'old-one')), 'ours', 'a Battuta session there decides it');

    const at = () => (JSON.parse(readFileSync(file, 'utf8')) as { folders: Record<string, { at: number }> }).folders[inProject]?.at;
    await o.flush();
    const first = at();
    now += 3600_000;
    await o.record(inProject);
    await o.flush();
    assert.equal(at(), first, 'within a day: neither written nor moved');
    now += 25 * 3600_000;
    await o.record(inProject);
    await o.flush();
    assert.equal(at(), now, 'after a day: recorded again');
  } finally { await t.cleanup(); }
});

test('through forProject and the sweep: a worktree nested in another\'s, one holding a Battuta project, the trash loop', async (t) => {
  if (!hasLsof()) { t.skip('lsof is not installed: the sweep cannot tell whether a worktree is in use'); return; }
  const f = await repoWithRemote();
  try {
    await writeFile(join(f.repo, '.git', 'info', 'exclude'), '.claude/\nproj/\n');
    const quiet = async (name: string) => { const old = new Date(Date.now() - 2 * 864e5); await utimes(join(f.repo, '.git', 'worktrees', name, 'logs', 'HEAD'), old, old); };
    // Another tool's worktree, and a Battuta worktree of the same repo made inside it.
    const outer = join(f.dir, 'pool', 'outer');
    git(f.repo, 'worktree', 'add', '-q', '-b', 'tool-outer', outer);
    const inner = join(outer, '.claude', 'worktrees', 'inner');
    git(f.repo, 'worktree', 'add', '-q', '-b', 'worktree-inner', inner);
    // A worktree that holds a Battuta project of its own (another repo) with a Battuta worktree.
    const holder = join(f.dir, 'holder');
    git(f.repo, 'worktree', 'add', '-q', '-b', 'tool-holder', holder);
    const project = join(holder, 'proj');
    await mkdir(project);
    git(project, 'init', '-q', '-b', 'main');
    await writeFile(join(project, 'p.txt'), 'p\n');
    git(project, 'add', '-A'); git(project, 'commit', '-q', '-m', 'p');
    const projectWt = join(project, '.claude', 'worktrees', 'z');
    git(project, 'worktree', 'add', '-q', '-b', 'worktree-z', projectWt);
    for (const n of ['outer', 'inner', 'holder']) await quiet(n);

    const owners = new WorktreeOwners({ file: join(f.dir, 'home', 'worktree-owners.json') });
    await owners.load();
    await owners.seed([inner, project, join(projectWt, 'src')]);
    let now = Date.now();
    const svc = new Worktrees({ repoTrusted: trustAll, home: join(f.dir, 'home'), busy: () => false, now: () => now, trashDir: join(f.dir, 'home', 'trash'), ownerOf: (p, others) => owners.ownerOf(p, others), onRemoved: (p) => { void owners.forget(p); } });
    await svc.load();
    const views = await svc.forProject(f.repo);
    const owner = (p: string) => views.find((v) => v.path === p)?.owner;
    assert.deepEqual([owner(outer), owner(inner), owner(holder)], ['foreign', 'ours', 'foreign']);

    // A mark left on another tool's worktree comes out of the trash at once, untouched.
    await svc.trash(f.repo, outer, 'tool-outer');
    const lines = await svc.sweep([f.repo], 'real');
    assert.deepEqual([...svc.trashedPaths()], [inner], lines.join(' | '));
    assert.ok(lines.every((l) => !l.includes(outer + ':') && !l.includes(holder)), lines.join(' | '));

    // Seven days later, with the outer one marked again: only Battuta's inner one is removed.
    await svc.trash(f.repo, outer, 'tool-outer');
    now += 8 * 864e5;
    const later = await svc.sweep([f.repo], 'real');
    assert.equal(await exists(inner), false, later.join(' | '));
    assert.equal(await exists(outer), true, 'the outer one stays, though Battuta\'s was inside it');
    assert.equal(await exists(holder), true);
    assert.equal(svc.trashedPaths().has(outer), false);
    await owners.flush();
    assert.equal(owners.ownerOf(inner), 'foreign', 'removed by Battuta: forgotten, so a worktree made there later is not taken for Battuta\'s');
    await svc.flush();
  } finally { await f.cleanup(); }
});

test('the very folder Battuta recorded: removed by hand and made again there, it is not Battuta\'s, nor swept; an entry without identity is only «unknown»', async (t) => {
  if (!hasLsof()) { t.skip('lsof is not installed: the sweep cannot tell whether a worktree is in use'); return; }
  const f = await repoWithRemote();
  try {
    const home = join(f.dir, 'home');
    const file = join(home, 'worktree-owners.json');
    const foo = await f.add('foo');
    const owners = new WorktreeOwners({ file });
    await owners.load();
    await owners.seed([]);
    await owners.record(foo);
    const svc = new Worktrees({ repoTrusted: trustAll, home, busy: () => false, ownerOf: (p, others) => owners.ownerOf(p, others), onRemoved: (p) => { void owners.forget(p); } });
    await svc.load();
    assert.equal((await svc.forProject(f.repo)).find((v) => v.path === foo)?.owner, 'ours');

    // Removed by hand (Battuta never forgot it), then made again at the same place by another tool.
    git(f.repo, 'worktree', 'remove', foo);
    git(f.repo, 'branch', '-D', 'worktree-foo');
    await f.add('foo');
    assert.equal((await svc.forProject(f.repo)).find((v) => v.path === foo)?.owner, 'foreign');
    assert.deepEqual(await svc.sweep([f.repo], 'real'), [], 'clean, merged and quiet, but not Battuta\'s');
    assert.equal(svc.trashedPaths().size, 0);
    await owners.flush();
    assert.equal(Object.keys((JSON.parse(await readFile(file, 'utf8')) as { folders: object }).folders).length, 0, 'the stale entry is dropped');

    // A record on its way when the folder went: nothing is recorded for a folder that is not there.
    const bar = await f.add('bar');
    git(f.repo, 'worktree', 'remove', bar);
    git(f.repo, 'branch', '-D', 'worktree-bar');
    await owners.record(bar);
    await owners.forget(bar);
    await owners.record(bar);
    await f.add('bar');
    assert.equal(owners.ownerOf(bar), 'foreign');

    // An entry from before identities: kept for the trash and Te toca («unknown»), never swept;
    // the next Battuta session there gives it its identity.
    await owners.flush();
    await writeFile(file, JSON.stringify({ version: 1, folders: { [foo]: Date.now() } }));
    const old = new WorktreeOwners({ file });
    assert.equal(await old.load(), 'ok');
    const svcOld = new Worktrees({ repoTrusted: trustAll, home: join(f.dir, 'home-old'), busy: () => false, ownerOf: (p, others) => old.ownerOf(p, others) });
    await svcOld.load();
    assert.equal((await svcOld.forProject(f.repo)).find((v) => v.path === foo)?.owner, 'unknown');
    assert.deepEqual(await svcOld.sweep([f.repo], 'real'), []);
    await old.record(foo);
    assert.equal(old.ownerOf(foo), 'ours');
    await old.flush();
    await svc.flush();
    await svcOld.flush();
  } finally { await f.cleanup(); }
});

test('a recorded folder replaced by a link counts as not there; the last change follows a worktree path that is a link', async () => {
  const t = await tempDir();
  try {
    const dir = await realpath(t.dir);
    const w = join(dir, 'w');
    const sub = join(w, 'sub');
    await mkdir(sub, { recursive: true });
    const o = new WorktreeOwners({ file: join(dir, 'owners.json') });
    await o.load();
    await o.seed([sub]);
    assert.equal(o.ownerOf(w), 'ours');
    await rm(sub, { recursive: true });
    await mkdir(join(dir, 'elsewhere'));
    await symlink(join(dir, 'elsewhere'), sub);
    assert.equal(o.ownerOf(w), 'foreign', 'a link where the folder was is not that folder');

    const real = join(dir, 'real-wt');
    await mkdir(real);
    await writeFile(join(real, 'a.txt'), 'a\n');
    const old = new Date(Date.now() - 3 * 864e5);
    await utimes(join(real, 'a.txt'), old, old);
    await utimes(real, old, old);
    await symlink(real, join(dir, 'linked-wt'));
    assert.equal(await lastChangeIn(join(dir, 'linked-wt')), Math.floor(old.getTime()));
    await o.flush();
  } finally { await t.cleanup(); }
});

test('a «dudoso» that holds a Battuta project stays «dudoso» when a worktree of that project is recorded; one inside it of its own decides it', async () => {
  const t = await tempDir();
  try {
    const dir = await realpath(t.dir);
    // ~ as a dotfiles worktree (dudoso), with a Battuta project inside it (its own repo) and a worktree of it.
    const homeWt = join(dir, 'home-wt');
    const app = join(homeWt, 'Projects', 'app');
    const appWt = join(app, '.claude', 'worktrees', 'x');
    await mkdir(join(app, '.git'), { recursive: true });
    await mkdir(appWt, { recursive: true });
    await writeFile(join(appWt, '.git'), 'gitdir: elsewhere\n');
    const o = new WorktreeOwners({ file: join(dir, 'owners.json') });
    await o.load();
    await o.seed([], [homeWt]);
    assert.equal(o.ownerOf(homeWt), 'unknown');
    await o.record(appWt);
    await o.record(join(app, 'src'));
    await mkdir(join(app, 'src'), { recursive: true });
    await o.record(join(app, 'src'));
    assert.equal(o.ownerOf(appWt), 'ours');
    assert.equal(o.ownerOf(homeWt), 'unknown', 'still «dudoso»: that work was in another repo inside it');
    // A Battuta session in a folder of its own (no other checkout on the way): Battuta's.
    await mkdir(join(homeWt, 'notes'), { recursive: true });
    await o.record(join(homeWt, 'notes'));
    assert.equal(o.ownerOf(homeWt), 'ours');
    await o.flush();
  } finally { await t.cleanup(); }
});

test('a worktree Battuta would not remove becomes «dudoso», also after a restart; a session working in it again decides it', async () => {
  const t = await tempDir();
  try {
    const dir = await realpath(t.dir);
    const file = join(dir, 'home', 'worktree-owners.json');
    const w = join(dir, 'repo', '.battuta-worktrees', 'w');
    await mkdir(join(w, 'sub'), { recursive: true });
    const o = new WorktreeOwners({ file });
    await o.load();
    await o.seed([]);
    await o.record(join(w, 'sub'));
    assert.equal(o.ownerOf(w), 'ours');
    // A Battuta worktree nested in it (often why it is kept) stays Battuta's.
    const nested = join(w, '.battuta-tmp', 'n');
    await mkdir(nested, { recursive: true });
    await o.record(nested);
    await o.doubt(w, [w, nested]);
    // Asked with the repository's other worktrees, as the list asks it.
    assert.equal(o.ownerOf(w, [w, nested]), 'unknown', 'neither Battuta\'s nor another tool\'s: kept in view, never swept');
    assert.equal(o.ownerOf(nested, [w, nested]), 'ours', 'the nested one keeps its record');
    await o.flush();
    const again = new WorktreeOwners({ file });
    await again.load();
    assert.equal(again.ownerOf(w, [w, nested]), 'unknown', 'written down');
    await again.record(w);
    assert.equal(again.ownerOf(w, [w, nested]), 'ours');
    await again.flush();
  } finally { await t.cleanup(); }
});
