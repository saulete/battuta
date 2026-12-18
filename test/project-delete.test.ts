import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chmod, cp, lstat, mkdir, readFile, readdir, realpath, rename, rmdir, symlink, unlink, writeFile } from 'node:fs/promises';
import { readdirSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { basename, join, parse } from 'node:path';
import { DeleteError, ProjectDelete, type ProjectDeleteDeps } from '../src/core/project-delete.ts';
import { Trash } from '../src/core/trash.ts';
import { systemTrash, MAC_TRASH, OSASCRIPT, FINDER_SCRIPT } from '../src/system/os-trash.ts';
import { forbiddenPaths } from '../src/system/files.ts';
import { localConversationReader } from '../src/system/local-reader.ts';
import { projectId } from '../src/core/projects.ts';
import type { ProjectView, SessionSummary } from '../src/shared/api.ts';
import { tempDir } from './helpers.ts';

/**
 * «Borrar el proyecto…» with stand-ins around it: a made-up home, made-up projects, and a
 * Trash that is never the system's. Each refusal, the last look before moving, and the order.
 */
type S = Pick<SessionSummary, 'id' | 'name' | 'projectPath' | 'cwd' | 'status' | 'state' | 'alsoOutside'>;
const view = (path: string, over: Partial<ProjectView> = {}): ProjectView => ({ id: projectId(path), path, name: basename(path), exists: true, hidden: false, starred: false, worktrees: [], transcripts: 0, lastActivity: 0, ...over });
const exists = (p: string) => lstat(p).then(() => true, () => false);

/** A folder right under this system's disk root: a child of the root of the current drive. */
const underDiskRoot = (): string => {
  const root = parse(process.cwd()).root;
  const child = readdirSync(root, { withFileTypes: true }).find((e) => e.isDirectory());
  return child ? join(root, child.name) : root;
};

async function world() {
  const t = await tempDir('battuta-pdel-');
  const base = await realpath(t.dir);
  const home = join(base, 'user');
  const battutaHome = join(home, '.battuta');
  const claudeHome = join(home, '.claude');
  const work = join(base, 'work');
  const shop = join(work, 'shop');
  const blog = join(work, 'blog');
  for (const d of [home, battutaHome, claudeHome, join(home, '.ssh'), shop, blog]) await mkdir(d, { recursive: true });
  await writeFile(join(shop, 'index.html'), '<h1>shop</h1>\n');
  await writeFile(join(blog, 'post.md'), '# hola\n');
  const forbidden = forbiddenPaths({ home, claudeHome, battutaHome });
  const list: ProjectView[] = [view(shop), view(blog)];
  const sessions: S[] = [];
  const calls: string[] = [];
  const marked: string[] = [];
  const routines: { id: string; name: string; projectPath: string; paused: boolean }[] = [];
  const trashed: string[] = [];
  const sysTrash = join(base, 'system-trash');
  await mkdir(sysTrash);
  const trash = new Trash({ home: battutaHome, claudeHome, reader: localConversationReader(claudeHome) });
  await trash.load();
  const deps: ProjectDeleteDeps = {
    projects: {
      find: async (id) => list.find((p) => p.id === id) ?? null,
      scan: async () => list,
      forbiddenOnes: async () => ({ projects: [] }),
      markDeleted: async (path) => { marked.push(path); },
    },
    forbidden, home, projectsFolders: () => [work],
    sessions: {
      list: () => sessions,
      close: async (id) => { calls.push(`close ${id}`); const s = sessions.find((x) => x.id === id)!; s.status = 'closed'; s.state = 'closed'; },
      remove: async (id) => { calls.push(`remove ${id}`); sessions.splice(sessions.findIndex((x) => x.id === id), 1); },
    },
    outsideLive: async () => [],
    routines: { list: () => routines, pause: async (id) => { calls.push(`pause ${id}`); routines.find((r) => r.id === id)!.paused = true; } },
    // A stand-in for the Mac's Trash: a folder of the test, never the real one.
    osTrash: async (p) => { calls.push(`os-trash ${p}`); trashed.push(p); await rename(p, join(sysTrash, basename(p))); return { ok: true }; },
    battutaTrash: { keep: (label, moved, root, run) => trash.keepFile(label, moved, run, Date.now(), root) },
    trashFiles: join(battutaHome, 'trash', 'files'),
  };
  return { ...t, base, home, battutaHome, claudeHome, work, shop, blog, forbidden, list, sessions, calls, marked, routines, trashed, sysTrash, trash, deps };
}

/** A delete as the page sends it: with the fingerprint of the plan it just showed. */
const del = async (d: ProjectDelete, id: string, name: string) => d.delete(id, name, (await d.plan(id).catch(() => null))?.fingerprint ?? 'none');
const code = async (p: Promise<unknown>) => { try { await p; return 'ok'; } catch (e) { if (e instanceof DeleteError) return e.code; throw e; } };

test('each refusal, checked by the server: forbidden, home, above a guarded folder, top level, projects folder, holding other projects, a link, gone, alive from outside', async () => {
  const w = await world();
  try {
    const refused = async (p: ProjectView, over: Partial<ProjectDeleteDeps> = {}) => {
      w.list.push(p);
      const d = new ProjectDelete({ ...w.deps, ...over });
      const plan = await d.plan(p.id);
      // The delete refuses the same, even with the right name: nothing moved, nothing marked.
      assert.equal(await code(del(d, p.id, p.name)), plan.refused);
      w.list.splice(w.list.indexOf(p), 1);
      return plan;
    };
    // In a forbidden place (an old projects.json, say): also when reached through a link.
    const keys = join(w.home, '.ssh', 'repo');
    await mkdir(keys);
    assert.equal((await refused(view(keys))).refused, 'forbidden');
    const toKeys = join(w.base, 'keys-link');
    await symlink(join(w.home, '.ssh'), toKeys, 'dir');
    assert.equal((await refused(view(join(toKeys, 'repo')))).refused, 'forbidden', 'through a link on the way');
    assert.equal((await refused(view(w.home))).refused, 'home');
    // Above Battuta's or Claude's folder, or any forbidden one: by path, and by identity.
    const holder = join(w.base, 'holder');
    await mkdir(join(holder, 'data'), { recursive: true });
    assert.equal((await refused(view(holder), { forbidden: [...w.forbidden, join(holder, 'data', 'battuta-home')] })).refused, 'ancestor');
    assert.equal((await refused(view(w.base))).refused, 'ancestor', 'the folder holding the home folder');
    assert.equal((await refused(view(underDiskRoot()))).refused, 'top-level');
    assert.equal((await refused(view(w.work))).refused, 'projects-folder');
    const otherDefault = join(w.base, 'projects-default');
    await mkdir(otherDefault);
    assert.equal((await refused(view(otherDefault), { projectsFolders: () => [w.work, otherDefault] })).refused, 'projects-folder', 'the default one too');
    // One that holds the projects folder: ~/Dev with ~/Dev/Projects in it.
    const dev = join(w.base, 'dev');
    await mkdir(join(dev, 'Projects'), { recursive: true });
    assert.equal((await refused(view(dev), { projectsFolders: () => [join(dev, 'Projects')] })).refused, 'projects-folder', 'holding it');
    assert.equal((await refused(view(dev), { projectsFolders: () => [join(dev, 'Projects', 'not-made-yet')] })).refused, 'projects-folder', 'holding it before it is made');
    const viaLink = join(w.base, 'dev-link');
    await symlink(dev, viaLink);
    assert.equal((await refused(view(dev), { projectsFolders: () => [join(viaLink, 'Projects')] })).refused, 'projects-folder', 'set through a link');
    // Holding other projects, one removed or forbidden, or a routine's folder, included.
    const umbrella = join(w.base, 'umbrella');
    const inner = join(umbrella, 'inner');
    await mkdir(inner, { recursive: true });
    w.list.push(view(inner, { hidden: true }));
    const r = await refused(view(umbrella));
    assert.deepEqual([r.refused, r.inside], ['contains-projects', [inner]]);
    w.list.pop();
    assert.equal((await refused(view(umbrella), { routines: { list: () => [{ id: 'r9', name: 'r9', projectPath: inner, paused: true }], pause: async () => {} } })).refused, 'contains-projects', 'a routine\'s folder');
    assert.equal((await refused(view(umbrella), { projects: { ...w.deps.projects, forbiddenOnes: async () => ({ projects: [{ path: inner }] }) } })).refused, 'contains-projects', 'a forbidden one');
    // A link as the project: what it points at is not deleted from here.
    const link = join(w.base, 'shop-link');
    await symlink(w.shop, link);
    assert.equal((await refused(view(link))).refused, 'link');
    assert.equal((await refused(view(join(w.base, 'gone')))).refused, 'missing');
    // Alive from outside (the IDE): Battuta cannot close it.
    const ide = await refused(view(umbrella), { outsideLive: async () => [{ id: 'ide-1', name: 'en el IDE', cwd: join(inner, 'src') }] });
    assert.deepEqual([ide.refused, ide.outside], ['outside-running', [{ id: 'ide-1', name: 'en el IDE' }]]);
    w.sessions.push({ id: 'o1', name: 'acabando fuera', projectPath: umbrella, cwd: umbrella, status: 'open', state: 'orphan', alsoOutside: false });
    assert.equal((await refused(view(umbrella))).refused, 'outside-running', 'one of Battuta\'s finishing outside');
    w.sessions.pop();
    assert.deepEqual(w.calls, [], 'nothing closed, nothing moved');
    assert.deepEqual(w.marked, []);
    assert.ok(await exists(join(w.home, '.ssh', 'repo')) && await exists(w.shop) && await exists(inner));
  } finally { await w.cleanup(); }
});

test('the name is checked by the server; unknown project, 404', async () => {
  const w = await world();
  try {
    const d = new ProjectDelete(w.deps);
    const shop = w.list[0]!;
    for (const bad of ['', '   ', 'Shop', 'sho', 'shop!']) assert.equal(await code(del(d, shop.id, bad)), 'bad-confirm', JSON.stringify(bad));
    assert.equal(await code(del(d, 'nope', 'shop')), 'not-found');
    assert.equal(await code(d.plan('nope')), 'not-found');
    assert.deepEqual(w.calls, []);
    assert.equal(await code(del(d, shop.id, '  shop ')), 'ok', 'spaces around do not count');
    // Unicode: an «ñ» typed as n + combining tilde is the same «ñ» (NFC on both sides).
    const year = join(w.work, 'año');
    await mkdir(year);
    w.list.push(view(year, { name: 'Año'.normalize('NFC') }));
    assert.equal(await code(del(d, w.list.at(-1)!.id, 'An\u0303o')), 'ok');
  } finally { await w.cleanup(); }
});

test('the list shown is the one deleted: anything new to lose since the plan stops it (plan-changed), nothing moved', async () => {
  const w = await world();
  try {
    const d = new ProjectDelete(w.deps);
    const shop = w.list[0]!;
    execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: w.shop });
    execFileSync('git', ['-c', 'user.email=a@b.c', '-c', 'user.name=t', 'commit', '-q', '--allow-empty', '-m', 'one'], { cwd: w.shop });
    for (const change of [
      async () => { await writeFile(join(w.shop, 'nuevo.txt'), 'sin commit\n'); },
      async () => { w.sessions.push({ id: 'z', name: 'nueva', projectPath: w.shop, cwd: w.shop, status: 'open', state: 'idle', alsoOutside: false }); },
      async () => { w.routines.push({ id: 'rz', name: 'nueva rutina', projectPath: w.shop, paused: false }); },
    ]) {
      const seen = (await d.plan(shop.id)).fingerprint;
      assert.equal((await d.plan(shop.id)).fingerprint, seen, 'the same while nothing changes');
      await change();
      assert.equal(await code(d.delete(shop.id, 'shop', seen)), 'plan-changed');
    }
    assert.deepEqual(w.calls, [], 'nothing closed, nothing moved');
    assert.ok(await exists(join(w.shop, 'nuevo.txt')));
    // A session that only went from working to idle is not a change of the list.
    w.sessions[0]!.state = 'running';
    const seen = (await d.plan(shop.id)).fingerprint;
    w.sessions[0]!.state = 'idle';
    assert.equal(await code(d.delete(shop.id, 'shop', seen)), 'ok');
  } finally { await w.cleanup(); }
});

test('a session that cannot be closed stops it (close-failed, not a crash); a move the system refuses on a server is trash-failed with its reason', async () => {
  const w = await world();
  try {
    const shop = w.list[0]!;
    w.sessions.push({ id: 'a', name: 'terca', projectPath: w.shop, cwd: w.shop, status: 'open', state: 'idle', alsoOutside: false });
    const stuck = new ProjectDelete({ ...w.deps, sessions: { ...w.deps.sessions, close: async () => { throw new Error('the process does not answer'); } } });
    await assert.rejects(del(stuck, shop.id, 'shop'), (e: unknown) => e instanceof DeleteError && e.code === 'close-failed' && e.detail === 'terca: the process does not answer');
    assert.ok(await exists(join(w.shop, 'index.html')));
    // On a server: the folder's parent cannot be written, so the rename is refused (EACCES).
    // Windows has no POSIX bits to make a folder unwritable.
    w.sessions.length = 0;
    const server = new ProjectDelete({ ...w.deps, osTrash: null });
    if (process.platform !== 'win32') {
      await chmod(w.work, 0o555);
      try {
        await assert.rejects(del(server, shop.id, 'shop'), (e: unknown) => e instanceof DeleteError && e.code === 'trash-failed' && !!e.detail?.startsWith('EACCES'));
      } finally { await chmod(w.work, 0o755); }
    }
    assert.ok(await exists(join(w.shop, 'index.html')), 'nothing moved');
    assert.deepEqual(w.trash.list(), [], 'no entry left behind');
    assert.deepEqual(w.marked, []);
  } finally { await w.cleanup(); }
});

test('open sessions are closed first, then the folder goes, then the sessions go to the trash and its routines are paused; the project is marked', async () => {
  const w = await world();
  try {
    w.sessions.push(
      { id: 'a', name: 'trabajando', projectPath: w.shop, cwd: w.shop, status: 'open', state: 'running', alsoOutside: false },
      { id: 'b', name: 'cerrada', projectPath: w.shop, cwd: w.shop, status: 'closed', state: 'closed', alsoOutside: false },
      { id: 'c', name: 'de otro', projectPath: w.blog, cwd: w.blog, status: 'open', state: 'idle', alsoOutside: false },
    );
    w.routines.push(
      { id: 'r1', name: 'resumen diario', projectPath: w.shop, paused: false },
      { id: 'r2', name: 'ya en pausa', projectPath: w.shop, paused: true },
      { id: 'r3', name: 'de otro', projectPath: w.blog, paused: false },
    );
    const d = new ProjectDelete(w.deps);
    const shop = w.list[0]!;
    const plan = await d.plan(shop.id);
    assert.deepEqual([plan.refused, plan.to, plan.total, plan.sessions], [null, 'system-trash', 2, [{ id: 'a', name: 'trabajando', working: true }]]);
    assert.deepEqual(plan.routines, [{ id: 'r1', name: 'resumen diario' }], 'the ones that will be paused');
    const done = await del(d, shop.id, 'shop');
    assert.deepEqual(done, { to: 'system-trash', trashId: null, sessions: 2, sessionsLeft: 0, paused: 1 });
    assert.deepEqual(w.calls, ['close a', `os-trash ${w.shop}`, 'remove a', 'remove b', 'pause r1']);
    assert.deepEqual(w.routines.map((r) => r.paused), [true, true, false], 'paused, not removed; another project\'s stays');
    assert.deepEqual(w.marked, [w.shop]);
    assert.equal(await exists(w.shop), false);
    assert.ok(await exists(join(w.sysTrash, 'shop', 'index.html')), 'whole, in the (stand-in) Trash');
    assert.equal(w.sessions.length, 1, 'the other project\'s session stays');
  } finally { await w.cleanup(); }
});

test('the system Trash fails: nothing is deleted and the reason is said; it says ok but the folder is still there: the same', async () => {
  const w = await world();
  try {
    w.sessions.push({ id: 'a', name: 'abierta', projectPath: w.shop, cwd: w.shop, status: 'open', state: 'idle', alsoOutside: false });
    const shop = w.list[0]!;
    const no = new ProjectDelete({ ...w.deps, osTrash: async () => ({ ok: false, reason: 'Finder: no permission (-1743)' }) });
    await assert.rejects(del(no, shop.id, 'shop'), (e: unknown) => e instanceof DeleteError && e.code === 'trash-failed' && e.detail === 'Finder: no permission (-1743)' && e.closed === 1);
    const liar = new ProjectDelete({ ...w.deps, osTrash: async () => ({ ok: true }) });
    await assert.rejects(del(liar, shop.id, 'shop'), (e: unknown) => e instanceof DeleteError && e.code === 'trash-failed');
    const thrower = new ProjectDelete({ ...w.deps, osTrash: async () => { throw new Error('spawn ENOENT'); } });
    await assert.rejects(del(thrower, shop.id, 'shop'), (e: unknown) => e instanceof DeleteError && e.code === 'trash-failed' && e.detail === 'spawn ENOENT');
    assert.ok(await exists(join(w.shop, 'index.html')), 'the folder is whole, never removed some other way');
    assert.deepEqual(w.calls, ['close a'], 'closed (it can be resumed), never removed');
    assert.deepEqual(w.marked, []);
    assert.equal(w.sessions.length, 1);
  } finally { await w.cleanup(); }
});

test('swapped right before the move (for a link, or another folder at its path): nothing moves', async () => {
  const w = await world();
  try {
    const shop = w.list[0]!;
    const victim = join(w.base, 'victim');
    await mkdir(victim);
    await writeFile(join(victim, 'keep.txt'), 'mine\n');
    const aside = join(w.base, 'shop-aside');
    for (const [label, swap] of [
      ['a link to another folder', async () => { await rename(w.shop, aside); await symlink(victim, w.shop); }],
      ['a link into a forbidden place', async () => { await rename(w.shop, aside); await symlink(join(w.home, '.ssh'), w.shop); }],
      ['another folder with its name', async () => { await rename(w.shop, aside); await mkdir(w.shop); }],
    ] as const) {
      for (const osTrash of [w.deps.osTrash, null]) {
        const d = new ProjectDelete({ ...w.deps, osTrash, beforeMove: swap });
        assert.equal(await code(del(d, shop.id, 'shop')), 'changed', `${label}, ${osTrash ? 'Mac' : 'server'}`);
        assert.ok(await exists(join(victim, 'keep.txt')) && await exists(join(aside, 'index.html')), label);
        assert.equal(await exists(join(w.home, '.ssh')), true);
        // Back as it was for the next round.
        if ((await lstat(w.shop)).isSymbolicLink()) await unlink(w.shop); else await rmdir(w.shop);
        await rename(aside, w.shop);
      }
    }
    assert.deepEqual(w.trashed, [], 'the Trash was never asked');
    assert.deepEqual(w.trash.list(), [], 'nothing in Battuta\'s trash either');
    assert.deepEqual(w.marked, []);
    // A session opened in it meanwhile: not moved either.
    const d = new ProjectDelete({ ...w.deps, beforeMove: async () => { w.sessions.push({ id: 'n', name: 'nueva', projectPath: w.shop, cwd: w.shop, status: 'open', state: 'starting', alsoOutside: false }); } });
    assert.equal(await code(del(d, shop.id, 'shop')), 'sessions-open');
    assert.ok(await exists(join(w.shop, 'index.html')));
    w.sessions.length = 0;
    // A project added inside it between the plan and the move: refused too.
    const sub = join(w.shop, 'sub');
    await mkdir(sub);
    for (const osTrash of [w.deps.osTrash, null]) {
      const added = new ProjectDelete({ ...w.deps, osTrash, beforeMove: async () => { w.list.push(view(sub)); } });
      assert.equal(await code(del(added, shop.id, 'shop')), 'contains-projects', osTrash ? 'Mac' : 'server');
      w.list.pop();
    }
    assert.ok(await exists(join(sub)) && w.trashed.length === 0);
  } finally { await w.cleanup(); }
});

test('on a server, to Battuta\'s trash; a stop midway loses nothing: the copy cut short goes at the next start, a move that landed stays restorable', async () => {
  const w = await world();
  try {
    const shop = w.list[0]!;
    const trashJson = join(w.battutaHome, 'trash.json');
    await mkdir(join(w.shop, 'src'), { recursive: true });
    await writeFile(join(w.shop, 'src', 'app.js'), 'x'.repeat(5000));
    // 1. Stopped while the copy (another disk) was under way: its entry is on disk as «moving»,
    // half a copy is in the trash and the folder is still whole in its place.
    let atStop = '';
    let to = '';
    const cut = new ProjectDelete({
      ...w.deps, osTrash: null,
      battutaTrash: { keep: (label, moved, root, run) => w.trash.keepFile(label, moved, async () => {
        void run;
        atStop = await readFile(trashJson, 'utf8');
        to = moved[0]!.to;
        await mkdir(to, { recursive: true });
        await cp(join(w.shop, 'index.html'), join(to, 'index.html'));
        throw new Error('the process stopped here');
      }, Date.now(), root) },
    });
    await assert.rejects(del(cut, shop.id, 'shop'), (e: unknown) => e instanceof DeleteError && e.code === 'trash-failed' && !!e.detail?.includes('stopped here'));
    assert.match(atStop, /"state":\s*"moving"/, 'the entry was on disk before anything moved');
    assert.ok(to.startsWith(join(w.battutaHome, 'trash', 'files')));
    // As the stop left the disk: the pending entry and the partial copy.
    await writeFile(trashJson, atStop);
    if (!(await exists(join(to, 'index.html')))) { await mkdir(to, { recursive: true }); await cp(join(w.shop, 'index.html'), join(to, 'index.html')); }
    const next = new Trash({ home: w.battutaHome, claudeHome: w.claudeHome, reader: localConversationReader(w.claudeHome) });
    await next.load();
    assert.deepEqual(next.list(), [], 'no entry for a move that never ended');
    assert.equal(await exists(to), false, 'the copy cut short is gone');
    assert.ok(await exists(join(w.shop, 'src', 'app.js')), 'the folder is whole in its place');
    assert.deepEqual(w.marked, []);

    // 2. Stopped right after the folder landed in the trash, before its entry was completed.
    const trash = new Trash({ home: w.battutaHome, claudeHome: w.claudeHome, reader: localConversationReader(w.claudeHome) });
    await trash.load();
    const landed = new ProjectDelete({
      ...w.deps, osTrash: null,
      battutaTrash: { keep: (label, moved, root, run) => trash.keepFile(label, moved, async () => {
        await run();
        atStop = await readFile(trashJson, 'utf8');
        throw new Error('the process stopped here');
      }, Date.now(), root) },
    });
    await assert.rejects(del(landed, shop.id, 'shop'), (e: unknown) => e instanceof DeleteError && e.code === 'trash-failed' && !!e.detail?.includes('stopped here'));
    assert.equal(await exists(w.shop), false);
    await writeFile(trashJson, atStop);
    const after = new Trash({ home: w.battutaHome, claudeHome: w.claudeHome, reader: localConversationReader(w.claudeHome) });
    await after.load();
    const [e] = after.list();
    assert.ok(e && e.kind === 'file' && !e.lost && e.sessionId === w.shop, 'a plain entry, with the folder it came from');
    assert.ok(await after.restore(e.id));
    assert.ok(await exists(join(w.shop, 'src', 'app.js')), 'restored whole to its place');

    // 3. The whole way: an entry, its 7 days, and the project marked.
    const done = await del(new ProjectDelete({ ...w.deps, osTrash: null, battutaTrash: { keep: (label, moved, root, run) => after.keepFile(label, moved, run, Date.now(), root) } }), shop.id, 'shop');
    assert.equal(done.to, 'battuta-trash');
    const entry = after.list().find((x) => x.id === done.trashId)!;
    assert.ok(entry.expires - entry.at === 7 * 864e5);
    assert.ok(await exists(join(entry.moved[0]!.to, 'src', 'app.js')));
    assert.equal(await exists(w.shop), false);
    assert.deepEqual(w.marked, [w.shop]);
  } finally { await w.cleanup(); }
});

test('what would be lost: changes per checkout, commits not pushed per branch, worktrees inside and outside', async () => {
  const w = await world();
  try {
    const g = (cwd: string, ...a: string[]) => execFileSync('git', ['-c', 'user.email=a@b.c', '-c', 'user.name=t', ...a], { cwd, stdio: 'pipe' }).toString();
    const origin = join(w.base, 'origin.git');
    execFileSync('git', ['init', '-q', '--bare', origin]);
    g(w.shop, 'init', '-q', '-b', 'main');
    g(w.shop, 'add', '-A');
    g(w.shop, 'commit', '-q', '-m', 'one');
    g(w.shop, 'remote', 'add', 'origin', origin);
    g(w.shop, 'push', '-q', '-u', 'origin', 'main');
    g(w.shop, 'commit', '-q', '--allow-empty', '-m', 'two');
    g(w.shop, 'branch', 'idea');
    g(w.shop, 'worktree', 'add', '-q', '-b', 'inside-wt', join(w.shop, '.claude', 'worktrees', 'wt'));
    g(w.shop, 'worktree', 'add', '-q', '-b', 'outside-wt', join(w.base, 'elsewhere', 'wt2'));
    g(join(w.base, 'elsewhere', 'wt2'), 'commit', '-q', '--allow-empty', '-m', 'three');
    await writeFile(join(w.shop, 'index.html'), '<h1>changed</h1>\n');
    await writeFile(join(w.shop, 'new.txt'), 'new\n');
    await writeFile(join(w.shop, '.claude', 'worktrees', 'wt', 'draft.md'), 'x\n');
    const plan = await new ProjectDelete(w.deps).plan(w.list[0]!.id);
    assert.equal(plan.refused, null);
    assert.equal(plan.git, true);
    assert.deepEqual(plan.dirty, [{ path: w.shop, files: 2 }, { path: join(w.shop, '.claude', 'worktrees', 'wt'), files: 1 }]);
    // main: 1 ahead of origin/main; idea (no upstream): its 2 commits, 1 of them not on any remote;
    // inside-wt the same; outside-wt: 2.
    assert.deepEqual(plan.unpushed, [
      { branch: 'idea', commits: 1, upstream: null }, { branch: 'inside-wt', commits: 1, upstream: null },
      { branch: 'main', commits: 1, upstream: 'origin/main' }, { branch: 'outside-wt', commits: 2, upstream: null },
    ]);
    assert.deepEqual(plan.worktrees, [
      { path: join(w.base, 'elsewhere', 'wt2'), branch: 'outside-wt', inside: false },
      { path: join(w.shop, '.claude', 'worktrees', 'wt'), branch: 'inside-wt', inside: true },
    ]);
    assert.deepEqual([plan.stashes, plan.detached, plan.branchesCut, plan.unchecked], [0, [], false, []]);
    // Without git: nothing of git, everything goes.
    const blog = await new ProjectDelete(w.deps).plan(w.list[1]!.id);
    assert.deepEqual([blog.git, blog.dirty, blog.unpushed, blog.worktrees, blog.unchecked], [false, [], [], [], []]);
  } finally { await w.cleanup(); }
});

test('what would be lost, the rest: stashes, a detached checkout with commits on no branch, more than 100 branches, an untracked folder counted once', async () => {
  const w = await world();
  try {
    const g = (cwd: string, ...a: string[]) => execFileSync('git', ['-c', 'user.email=a@b.c', '-c', 'user.name=t', ...a], { cwd, stdio: 'pipe' }).toString();
    g(w.shop, 'init', '-q', '-b', 'main');
    g(w.shop, 'add', '-A');
    g(w.shop, 'commit', '-q', '-m', 'one');
    await writeFile(join(w.shop, 'index.html'), '<h1>stashed</h1>\n');
    g(w.shop, 'stash', '-q');
    const wt = join(w.shop, '.claude', 'worktrees', 'loose');
    g(w.shop, 'worktree', 'add', '-q', '--detach', wt);
    g(wt, 'commit', '-q', '--allow-empty', '-m', 'on no branch');
    g(wt, 'commit', '-q', '--allow-empty', '-m', 'on no branch either');
    // A node_modules with no .gitignore: one line, never a walk of every file in it.
    await mkdir(join(w.shop, 'node_modules', 'a', 'b'), { recursive: true });
    for (let i = 0; i < 50; i++) await writeFile(join(w.shop, 'node_modules', 'a', 'b', `f${i}.js`), '1\n');
    for (let i = 0; i < 101; i++) g(w.shop, 'branch', `b${String(i).padStart(3, '0')}`);
    const plan = await new ProjectDelete(w.deps).plan(w.list[0]!.id);
    assert.equal(plan.stashes, 1);
    assert.deepEqual(plan.detached, [{ path: wt, commits: 2 }]);
    assert.deepEqual(plan.dirty, [{ path: w.shop, files: 1 }]);
    assert.equal(plan.branchesCut, true);
    assert.deepEqual(plan.unchecked, []);
  } finally { await w.cleanup(); }
});

test('what git cannot answer is said as unchecked, never as nothing to lose: a damaged repository, a damaged index', async () => {
  const w = await world();
  try {
    const d = new ProjectDelete(w.deps);
    execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: w.shop });
    execFileSync('git', ['-c', 'user.email=a@b.c', '-c', 'user.name=t', 'commit', '-q', '--allow-empty', '-m', 'one'], { cwd: w.shop });
    execFileSync('git', ['add', '-A'], { cwd: w.shop });
    // The index, damaged: git status fails, the rest still answers.
    await writeFile(join(w.shop, '.git', 'index'), 'not an index at all');
    let plan = await d.plan(w.list[0]!.id);
    assert.equal(plan.git, true);
    assert.deepEqual([plan.dirty, plan.unchecked], [[], ['dirty']]);
    // The repository itself, damaged (its HEAD): not taken for «not a repository».
    await writeFile(join(w.shop, '.git', 'HEAD'), 'garbage\n');
    plan = await d.plan(w.list[0]!.id);
    assert.deepEqual([plan.git, plan.unchecked], [false, ['git']]);
    // A plain folder, with no .git at all: «not a repository», nothing unchecked.
    plan = await d.plan(w.list[1]!.id);
    assert.deepEqual([plan.git, plan.unchecked], [false, []]);
  } finally { await w.cleanup(); }
});

test('the Mac\'s Trash: `/usr/bin/trash` by its full path when there, else Finder with the path as an argument; ok only once the folder left', { skip: process.platform === 'win32' ? 'the Mac\'s Trash and its commands do not exist on Windows' : false }, async () => {
  const runs: [string, string[]][] = [];
  const t = await tempDir();
  try {
    const dir = join(await realpath(t.dir), 'it\'s "quoted" & -rf');
    await mkdir(dir);
    assert.equal(systemTrash({ platform: 'linux' }), null, 'a server: Battuta\'s own trash');
    const leaves = systemTrash({ platform: 'darwin', has: async () => true, run: async (f, a) => { runs.push([f, a]); await rename(dir, `${dir}-gone`); return { code: 0, err: '' }; } })!;
    assert.deepEqual(await leaves(dir), { ok: true });
    assert.deepEqual(runs.pop(), [MAC_TRASH, ['-s', dir]]);
    await rename(`${dir}-gone`, dir);
    const finder = systemTrash({ platform: 'darwin', has: async () => false, run: async (f, a) => { runs.push([f, a]); return { code: 1, err: 'execution error: Not authorized to send Apple events to Finder. (-1743)' }; } })!;
    assert.deepEqual(await finder(dir), { ok: false, reason: 'execution error: Not authorized to send Apple events to Finder. (-1743)' });
    const [file, args] = runs.pop()!;
    assert.equal(file, OSASCRIPT);
    assert.deepEqual(args.slice(0, -1), FINDER_SCRIPT.flatMap((l) => ['-e', l]));
    assert.equal(args.at(-1), dir, 'the path is the last argument, never in the script');
    assert.ok(FINDER_SCRIPT.every((l) => !l.includes(dir)));
    const stays = systemTrash({ platform: 'darwin', has: async () => true, run: async () => ({ code: 0, err: '' }) })!;
    assert.deepEqual(await stays(dir), { ok: false, reason: 'the folder is still in its place' });
    assert.deepEqual(await stays('relative/path'), { ok: false, reason: 'not an absolute path' });
    assert.ok(await exists(dir));
    assert.deepEqual((await readdir(await realpath(t.dir))).sort(), [basename(dir)]);
  } finally { await t.cleanup(); }
});
