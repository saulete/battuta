import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chmod, mkdir, readFile, rename, rm, symlink, writeFile, realpath } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { Projects, isScratchpad, railKey, REFRESH_MS } from '../src/core/projects.ts';
import { until } from './until.ts';
import { localConversationReader } from '../src/system/local-reader.ts';
import { tempDir } from './helpers.ts';

async function fixture() {
  const t = await tempDir();
  const dir = await realpath(t.dir);
  const shop = join(dir, 'work', 'shop');
  await mkdir(shop, { recursive: true });
  execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: shop });
  execFileSync('git', ['-c', 'user.email=a@b.c', '-c', 'user.name=t', 'commit', '-q', '--allow-empty', '-m', 'init'], { cwd: shop });
  await writeFile(join(shop, 'package.json'), JSON.stringify({ name: 'tienda-web' }));
  const wt = join(shop, '.claude', 'worktrees', 'feature');
  execFileSync('git', ['worktree', 'add', '-q', '-b', 'worktree-feature', wt], { cwd: shop });
  const blog = join(dir, 'work', 'blog');
  await mkdir(blog, { recursive: true });
  const claude = join(dir, 'claude');
  const transcript = async (slug: string, id: string, cwd: string) => {
    await mkdir(join(claude, 'projects', slug), { recursive: true });
    await writeFile(join(claude, 'projects', slug, `${id}.jsonl`), JSON.stringify({ type: 'user', cwd, uuid: 'u' }) + '\n');
  };
  await transcript('-shop', 'a1', shop);
  await transcript('-shop-wt', 'a2', wt);
  await transcript('-blog', 'b1', blog);
  await transcript('-gone', 'g1', join(dir, 'work', 'deleted'));
  await transcript('-scratch', 's1', join(dir, 'tmp', 'claude-501', '-shop', '11111111-2222-3333-4444-555555555555', 'scratchpad'));
  return { ...t, dir, shop, wt, blog, claude, home: join(dir, 'home') };
}

test('projects come from the transcripts, worktrees join their repo, scratchpads are not projects', async () => {
  const f = await fixture();
  try {
    const p = new Projects({ reader: localConversationReader(f.claude), home: f.home });
    await p.load();
    const list = await p.scan();
    const byPath = new Map(list.map((x) => [x.path, x]));
    assert.equal(byPath.get(f.shop)?.name, 'tienda-web');
    assert.deepEqual(byPath.get(f.shop)?.worktrees, [f.wt]);
    assert.equal(byPath.get(f.shop)?.transcripts, 2);
    assert.equal(byPath.get(f.blog)?.name, 'blog');
    assert.equal(byPath.get(join(f.dir, 'work', 'deleted'))?.exists, false);
    assert.equal(list.some((x) => x.path.includes('scratchpad')), false);
    assert.equal(byPath.has(f.wt), false);
  } finally { await f.cleanup(); }
});

test('added folders, hidden, starred and renamed projects are remembered', async () => {
  const f = await fixture();
  try {
    const p = new Projects({ reader: localConversationReader(f.claude), home: f.home });
    await p.load();
    const extra = join(f.dir, 'work', 'nuevo');
    await mkdir(extra);
    const added = await p.add(extra);
    const shop = (await p.scan()).find((x) => x.path === f.shop)!;
    await p.update(shop.id, { hidden: true, starred: true, name: 'Tienda' });
    await p.flush();
    const again = new Projects({ reader: localConversationReader(f.claude), home: f.home });
    await again.load();
    const list = await again.scan();
    assert.ok(list.some((x) => x.id === added.id && x.path === extra));
    const s2 = list.find((x) => x.id === shop.id)!;
    assert.deepEqual([s2.hidden, s2.starred, s2.name], [true, true, 'Tienda']);
    await assert.rejects(p.add('relative/path'), /bad-folder/);
    await assert.rejects(p.add(join(f.dir, 'missing')), /bad-folder/);
  } finally { await f.cleanup(); }
});

test('a project made or added by hand counts as activity until it has conversations', async () => {
  const f = await fixture();
  try {
    const p = new Projects({ reader: localConversationReader(f.claude), home: f.home });
    await p.load();
    const before = Date.now();
    // Made with «Nuevo»: it is active from the start, so the rail and «Con actividad esta semana» show it.
    const made = (await p.create('Consultas Q4 & docs', { parent: f.dir })).project;
    assert.ok(made.lastActivity >= before && made.lastActivity <= Date.now(), 'made: active now');
    assert.equal(made.addedAt, made.lastActivity, 'the view carries addedAt: «recién añadido» comes from here, not from a 0');
    // Added by hand, with no conversations: the same.
    const extra = join(f.dir, 'work', 'anadido');
    await mkdir(extra);
    const added = await p.add(extra);
    assert.ok(added.lastActivity >= before, 'added: active now');
    assert.ok(added.addedAt !== undefined && added.addedAt >= before, 'and says when');
    // Kept in projects.json, not only in the scan that made it.
    await p.flush();
    const file = JSON.parse(await readFile(join(f.home, 'projects.json'), 'utf8')) as { projects: { path: string; addedAt?: number }[] };
    assert.ok((file.projects.find((x) => x.path === made.path)?.addedAt ?? 0) >= before, 'addedAt saved');
    const again = new Projects({ reader: localConversationReader(f.claude), home: f.home });
    await again.load();
    const listed = (await again.scan()).find((x) => x.id === made.id)!;
    assert.equal(listed.lastActivity, made.lastActivity, 'the same after a restart');
    assert.equal(listed.addedAt, made.addedAt, 'and still says when it was made');
    // With conversations, the newest one counts: adding it does not make it active.
    const shop = (await again.scan()).find((x) => x.path === f.shop)!;
    assert.ok(shop.lastActivity < made.lastActivity, 'its own conversations, not the day it was added');
    assert.equal(shop.addedAt, undefined, 'no addedAt: the page will not call it new');
  } finally { await f.cleanup(); }
});

test('adding a project again says when, again', async () => {
  const f = await fixture();
  try {
    const extra = join(f.dir, 'work', 'otra');
    await mkdir(extra);
    const p = new Projects({ reader: localConversationReader(f.claude), home: f.home });
    await p.load();
    const first = await p.add(extra);
    assert.ok(first.addedAt !== undefined);
    await p.update(first.id, { hidden: true });
    await p.flush();
    // Its stamp from a while ago, as if it had been added days before.
    const file = join(f.home, 'projects.json');
    const data = JSON.parse(await readFile(file, 'utf8')) as { projects: { path: string; addedAt?: number }[] };
    data.projects.find((x) => x.path === extra)!.addedAt = 1;
    await writeFile(file, JSON.stringify(data));
    const again = new Projects({ reader: localConversationReader(f.claude), home: f.home });
    await again.load();
    const back = await again.add(extra);
    assert.equal(back.hidden, false, 'back in Battuta');
    assert.ok((back.addedAt ?? 0) > 1, 're-adding stamps it again, not the old day');
    assert.equal(back.lastActivity, back.addedAt, 'and it counts as activity with the new stamp');
    // Kept in projects.json, not only in memory: a failed save never passes this.
    await again.flush();
    const saved = JSON.parse(await readFile(file, 'utf8')) as { projects: { path: string; addedAt?: number; hidden?: boolean }[] };
    const row = saved.projects.find((x) => x.path === extra)!;
    assert.ok((row.addedAt ?? 0) > 1, 'the new stamp reached the file');
    assert.equal(row.hidden, false);
    const reloaded = new Projects({ reader: localConversationReader(f.claude), home: f.home });
    await reloaded.load();
    const listed = (await reloaded.scan()).find((x) => x.path === extra)!;
    assert.deepEqual([listed.addedAt, listed.hidden, listed.lastActivity], [back.addedAt, false, back.addedAt], 'and a restart finds it the same');
  } finally { await f.cleanup(); }
});

test('one Mi Espacio: a file with two keeps the first, and marking a new one takes the old mark', async () => {
  const f = await fixture();
  try {
    const first = join(f.dir, 'Battuta', 'mi-espacio');
    const second = join(f.dir, 'Battuta', 'mi-espacio-2');
    await mkdir(first, { recursive: true });
    await mkdir(second, { recursive: true });
    await mkdir(f.home, { recursive: true });
    await writeFile(join(f.home, 'projects.json'), JSON.stringify({ version: 1, projects: [
      { path: first, name: 'Mi Espacio', added: true, space: true, addedAt: 1 },
      { path: second, name: 'Mi Espacio', added: true, space: true, addedAt: 2 },
    ] }));
    const p = new Projects({ reader: localConversationReader(f.claude), home: f.home });
    await p.load();
    const list = await p.scan();
    assert.equal(list.filter((x) => x.space).length, 1, 'only one space after loading');
    assert.equal(list.find((x) => x.space)?.path, first, 'the first one: the original');
    await p.flush();
    const saved = JSON.parse(await readFile(join(f.home, 'projects.json'), 'utf8')) as { projects: { path: string; space?: boolean }[] };
    assert.equal(saved.projects.filter((x) => x.space).length, 1, 'and the file is fixed');

    // Marking a space takes the mark from any other: one, never two.
    const other = await p.create('Mi Espacio', { parent: f.dir, space: true });
    const after = await p.scan();
    assert.equal(after.filter((x) => x.space).length, 1);
    assert.equal(after.find((x) => x.space)?.path, other.project.path);
  } finally { await f.cleanup(); }
});

test('a file with the original space taken out gives the mark to the one in sight', async () => {
  const f = await fixture();
  try {
    const original = join(f.dir, 'Battuta', 'mi-espacio');
    const second = join(f.dir, 'Battuta', 'mi-espacio-2');
    await mkdir(original, { recursive: true });
    await mkdir(second, { recursive: true });
    await mkdir(f.home, { recursive: true });
    await writeFile(join(f.home, 'projects.json'), JSON.stringify({ version: 1, projects: [
      { path: original, name: 'Mi Espacio', added: true, hidden: true, space: true, addedAt: 1 },
      { path: second, name: 'Mi Espacio', added: true, space: true, addedAt: 2 },
    ] }));
    const p = new Projects({ reader: localConversationReader(f.claude), home: f.home });
    await p.load();
    const list = await p.scan();
    assert.equal(list.filter((x) => x.space).length, 1);
    assert.equal(list.find((x) => x.space)?.path, second, 'the one in use keeps the mark, not the removed one');
  } finally { await f.cleanup(); }
});

test('a deleted space never takes the mark from the one the lists can show', async () => {
  const f = await fixture();
  try {
    const gone = join(f.dir, 'Battuta', 'mi-espacio');
    const good = join(f.dir, 'Battuta', 'mi-espacio-2');
    await mkdir(good, { recursive: true });
    await mkdir(f.home, { recursive: true });
    await writeFile(join(f.home, 'projects.json'), JSON.stringify({ version: 1, projects: [
      { path: gone, name: 'Mi Espacio', added: true, hidden: true, space: true, deleted: { to: 'system-trash', trashId: null }, addedAt: 1 },
      { path: good, name: 'Mi Espacio', added: true, space: true, addedAt: 2 },
    ] }));
    const p = new Projects({ reader: localConversationReader(f.claude), home: f.home });
    await p.load();
    const list = await p.scan();
    assert.equal(list.filter((x) => x.space).length, 1);
    assert.equal(list.find((x) => x.space)?.path, good, 'the one in sight and with a live folder keeps it');
  } finally { await f.cleanup(); }
});

test('«Devolver» makes a deleted project an added one again, or it never comes back to the lists', async () => {
  const f = await fixture();
  try {
    const extra = join(f.dir, 'work', 'devuelta');
    await mkdir(extra);
    const p = new Projects({ reader: localConversationReader(f.claude), home: f.home });
    await p.load();
    const added = await p.add(extra);
    // Deleted: out of the lists as an added one, and `markDeleted` drops `added`.
    await p.markDeleted(added.path, { to: 'system-trash', trashId: null });
    // Its folder comes back (by hand or from the trash) and «Devolver» is used: without `added`, it
    // would leave every list instead of coming back as an added project.
    const { project, list } = await p.update(added.id, { hidden: false });
    assert.ok(project && !project.hidden && !project.deleted, 'the answer says it is back in sight');
    assert.ok(list.some((x) => x.id === added.id && !x.hidden), 'and the list `update` answered already has it');
    const again = new Projects({ reader: localConversationReader(f.claude), home: f.home });
    await again.load();
    assert.ok((await again.scan()).some((x) => x.id === added.id), 'saved: a restart lists it too');
  } finally { await f.cleanup(); }
});

test('Mi Espacio goes first, above the starred ones, without needing a star', async () => {
  const f = await fixture();
  try {
    const p = new Projects({ reader: localConversationReader(f.claude), home: f.home });
    await p.load();
    const shop = (await p.scan()).find((x) => x.path === f.shop)!;
    // The order as it was: a starred one leads, then the newest activity.
    await p.update(shop.id, { starred: true });
    const before = (await p.scan()).map((x) => x.path);
    assert.equal(before[0], f.shop, 'a starred project leads the list as before');

    const space = (await p.create('Mi Espacio', { parent: f.dir, space: true })).project;
    const after = (await p.scan()).map((x) => x.path);
    assert.equal(after[0], space.path, 'Mi Espacio goes above the starred one');
    assert.deepEqual(after.slice(1), before, 'the rest keep their order');

    // Quiet or not, starred or not: it is still first.
    await p.update(shop.id, { starred: false });
    const blog = (await p.scan()).find((x) => x.path === f.blog)!;
    await p.update(blog.id, { starred: true });
    const list = await p.scan();
    assert.equal(list[0]?.id, space.id, 'first with another starred one, and with none');
    assert.equal(list[1]?.id, blog.id, 'the starred one is next');
    assert.equal(list.find((x) => x.id === space.id)?.space, true, 'the mark travels with the project');
  } finally { await f.cleanup(); }
});

test('which project a folder belongs to', async () => {
  const f = await fixture();
  try {
    const p = new Projects({ reader: localConversationReader(f.claude), home: f.home });
    await p.load();
    await p.scan();
    assert.equal(await p.projectOf(f.wt), f.shop);
    assert.equal(await p.projectOf(join(f.shop, 'src')), f.shop);
    assert.equal(isScratchpad('/x/claude-501/-a/11111111-2222-3333-4444-555555555555/scratchpad/sub'), true);
    assert.equal(isScratchpad('/x/project/scratchpad'), false);
  } finally { await f.cleanup(); }
});

test('a folder added inside another added one is its own project, whichever was added first', async () => {
  const f = await fixture();
  try {
    const outer = join(f.dir, 'Projects');
    const inner = join(outer, 'Inteligencia', 'caso');
    await mkdir(inner, { recursive: true });
    const p = new Projects({ reader: localConversationReader(f.claude), home: f.home });
    await p.load();
    await p.add(outer);
    await p.add(inner);
    await p.flush();
    const again = new Projects({ reader: localConversationReader(f.claude), home: f.home });
    await again.load();
    for (const q of [p, again]) {
      assert.equal(await q.projectOf(inner), inner);
      assert.equal(await q.projectOf(join(inner, 'informes')), inner);
      assert.equal(await q.projectOf(join(outer, 'otro')), outer);
      assert.equal(await q.projectOf(outer), outer);
    }
  } finally { await f.cleanup(); }
});

test('the project list is sent again only when what the rail shows changes', () => {
  const now = 100 * 864e5;
  const base = { exists: true, hidden: false, starred: false, worktrees: [], transcripts: 1 };
  const a = { ...base, id: 'a', path: '/a', name: 'a', lastActivity: now - 864e5 };
  const b = { ...base, id: 'b', path: '/b', name: 'b', lastActivity: now - 30 * 864e5 };
  const key = railKey([a, b], now);
  assert.equal(railKey([{ ...a, lastActivity: now - 1000 }, b], now), key, 'a newer message in an active project: same rail');
  assert.notEqual(railKey([a, { ...b, lastActivity: now - 1000 }], now), key, 'a quiet project became active');
  assert.notEqual(railKey([a, b, { ...b, id: 'c', path: '/c', name: 'c' }], now), key, 'a new project');
  assert.notEqual(railKey([b, a], now), key, 'another order');
  assert.notEqual(railKey([{ ...a, name: 'tienda' }, b], now), key, 'renamed');
});

test('find: callers at the same time share one scan; adding a project makes the next find scan again', async () => {
  const t = await tempDir();
  try {
    const p = new Projects({ reader: localConversationReader(join(t.dir, 'claude')), home: join(t.dir, 'home') });
    await p.load();
    // The passes really made over the transcripts.
    let scans = 0;
    const inner = p as unknown as { explore: () => Promise<unknown> };
    const real = inner.explore.bind(p);
    inner.explore = async () => { scans++; await new Promise((r) => setTimeout(r, 30)); return real(); };
    await Promise.all(Array.from({ length: 5 }, () => p.find('nope')));
    assert.equal(scans, 1);
    await p.find('nope');
    assert.equal(scans, 1, 'kept while it is young');
    const folder = join(t.dir, 'work');
    await mkdir(folder, { recursive: true });
    const added = await p.add(folder);
    const before = scans;
    assert.equal((await p.find(added.id))?.path, added.path, 'seen at once after adding it');
    assert.equal(scans, before, 'from the pass that adding it made');
  } finally { await t.cleanup(); }
});

test('«Quitar de la lista»: out of the list by its folder, new conversations there (also in a worktree) do not bring it back; «Devolver» or adding it again does', async () => {
  const f = await fixture();
  try {
    const p = new Projects({ reader: localConversationReader(f.claude), home: f.home });
    await p.load();
    const shop = (await p.scan()).find((x) => x.path === f.shop)!;
    await p.update(shop.id, { hidden: true });
    // Claude Code goes on there: a new conversation in the folder and one in its worktree.
    const more = async (slug: string, id: string, cwd: string) => {
      await mkdir(join(f.claude, 'projects', slug), { recursive: true });
      await writeFile(join(f.claude, 'projects', slug, `${id}.jsonl`), JSON.stringify({ type: 'user', cwd, uuid: 'u' }) + '\n');
    };
    await more('-shop-again', 'a3', f.shop);
    await more('-shop-wt-again', 'a4', f.wt);
    await p.flush();
    const again = new Projects({ reader: localConversationReader(f.claude), home: f.home });
    await again.load();
    const list = await again.scan();
    assert.deepEqual(list.filter((x) => x.path === f.shop).map((x) => [x.hidden, x.transcripts]), [[true, 4]], 'still removed, once');
    assert.equal(list.some((x) => x.path === f.wt), false, 'its worktree is not a project of its own');
    // The same field as «Ocultar» had: an old projects.json reads as removed, as is.
    assert.match(await readFile(join(f.home, 'projects.json'), 'utf8'), /"hidden": true/);
    await again.update(shop.id, { hidden: false });
    assert.equal((await again.scan()).find((x) => x.id === shop.id)!.hidden, false, '«Devolver»');
    await again.update(shop.id, { hidden: true });
    await again.add(f.shop);
    assert.equal((await again.scan()).find((x) => x.id === shop.id)!.hidden, false, 'added again: back');
  } finally { await f.cleanup(); }
});

test('after «Borrar el proyecto…» it stays removed and says where it went; «Olvidar» takes it out while its folder is not back; added again or «Devolver», it is back', async () => {
  const f = await fixture();
  try {
    const p = new Projects({ reader: localConversationReader(f.claude), home: f.home });
    await p.load();
    const extra = join(f.dir, 'work', 'solo');
    await mkdir(extra);
    await p.add(extra);
    // The folders went away, as the delete moves them.
    await rename(extra, join(f.dir, 'solo-in-trash'));
    await rename(f.blog, join(f.dir, 'blog-in-trash'));
    await p.markDeleted(extra, { to: 'battuta-trash', trashId: 'file-1-1' });
    await p.markDeleted(f.blog, { to: 'system-trash', trashId: null });
    let list = await p.scan();
    const solo = list.find((x) => x.path === extra)!;
    assert.deepEqual([solo.hidden, solo.exists, solo.deleted], [true, false, { to: 'battuta-trash', trashId: 'file-1-1' }], 'listed as deleted, even with no conversations');
    const blog = list.find((x) => x.path === f.blog)!;
    assert.deepEqual([blog.hidden, blog.deleted?.to], [true, 'system-trash'], 'its conversations do not bring it back');
    // «Olvidar»: out of the list while its folder is not there, conversations or not.
    await p.update(solo.id, { forgotten: true });
    await p.update(blog.id, { forgotten: true });
    list = await p.scan();
    assert.equal(list.some((x) => x.path === extra || x.path === f.blog), false);
    await assert.rejects(p.update(list.find((x) => x.path === f.shop)!.id, { forgotten: true }), /not-deleted/, 'only a deleted one');
    // Its folder back by hand (from the Trash): in «Quitados» again, to «Devolver».
    await rename(join(f.dir, 'blog-in-trash'), f.blog);
    list = await p.scan();
    assert.deepEqual([list.find((x) => x.path === f.blog)?.hidden, list.find((x) => x.path === f.blog)?.exists], [true, true]);
    await p.update(blog.id, { hidden: false });
    assert.equal((await p.scan()).find((x) => x.path === f.blog)?.deleted, undefined, '«Devolver»: no longer a deleted one');
    await rename(join(f.dir, 'solo-in-trash'), extra);
    await p.add(extra);
    const back = (await p.scan()).find((x) => x.path === extra)!;
    assert.deepEqual([back.hidden, back.deleted], [false, undefined], 'added again');
    // An older Battuta reads the file as is: the new fields are extra keys.
    assert.ok(JSON.parse(await readFile(join(f.home, 'projects.json'), 'utf8')).projects.every((x: { path: unknown }) => typeof x.path === 'string'));
  } finally { await f.cleanup(); }
});

test('a session started in the home does not make it a project: it is listed apart, «fuera de proyecto»; one in a folder inside the home is a project', async () => {
  const f = await fixture();
  try {
    const home = join(f.dir, 'ana');
    const inside = join(home, 'Projects', 'notas');
    await mkdir(inside, { recursive: true });
    const claude = join(f.dir, 'claude2');
    const transcript = async (slug: string, id: string, cwd: string) => {
      await mkdir(join(claude, 'projects', slug), { recursive: true });
      await writeFile(join(claude, 'projects', slug, `${id}.jsonl`), JSON.stringify({ type: 'user', cwd, uuid: 'u' }) + '\n');
    };
    await transcript('-home', 'h1', home);
    await transcript('-home-2', 'h2', home);
    await transcript('-lib', 'l1', join(home, 'Library', 'Application Support', 'x'));
    await transcript('-notas', 'n1', inside);
    const p = new Projects({ reader: localConversationReader(claude), home: f.home, userHome: home });
    await p.load();
    const list = await p.scan();
    assert.equal(list.some((x) => x.path === home), false, 'the home is no project');
    assert.equal(list.some((x) => x.path.startsWith(join(home, 'Library'))), false, 'nor what hangs from its Library');
    assert.ok(list.some((x) => x.path === inside), 'a folder inside the home is');
    const loose = await p.looseOnes();
    assert.deepEqual(loose.map((x) => [x.path, x.transcripts]).sort(), [[home, 2], [join(home, 'Library', 'Application Support', 'x'), 1]].sort());
    // Added by hand, the person decided: it is a project (and Documental still never walks it).
    await p.add(home);
    assert.ok((await p.scan()).some((x) => x.path === home));
    assert.equal((await p.scan()).find((x) => x.path === home)?.system, true, 'marked, so its page says Documental never walks it');
    assert.equal((await p.scan()).find((x) => x.path === inside)?.system, undefined);
    assert.equal((await p.looseOnes()).some((x) => x.path === home), false);
  } finally { await f.cleanup(); }
});

/** A made-up home with conversations in the folders given, read by a fresh Projects. */
async function homeWith(f: Awaited<ReturnType<typeof fixture>>, cwds: string[], name = 'claude3') {
  const claude = join(f.dir, name);
  for (const [i, cwd] of cwds.entries()) {
    await mkdir(cwd, { recursive: true });
    await mkdir(join(claude, 'projects', `-c${i}`), { recursive: true });
    await writeFile(join(claude, 'projects', `-c${i}`, `id${i}.jsonl`), JSON.stringify({ type: 'user', cwd, uuid: 'u' }) + '\n');
  }
  return claude;
}

test('a home the person starred, named or described before stays in Proyectos', async () => {
  const f = await fixture();
  try {
    const home = join(f.dir, 'ana');
    const claude = await homeWith(f, [home]);
    for (const set of [{ starred: true }, { name: 'Mi carpeta' }, { description: 'Lo mío' }]) {
      await mkdir(f.home, { recursive: true });
      await writeFile(join(f.home, 'projects.json'), JSON.stringify({ version: 1, projects: [{ path: home, ...set }] }));
      const p = new Projects({ reader: localConversationReader(claude), home: f.home, userHome: home });
      await p.load();
      assert.ok((await p.scan()).some((x) => x.path === home), JSON.stringify(set));
      assert.equal((await p.looseOnes()).some((x) => x.path === home), false);
    }
  } finally { await f.cleanup(); }
});

test('a home kept in git (its dotfiles): a folder inside it is its own project, never the home', async () => {
  const f = await fixture();
  try {
    const home = join(f.dir, 'ana');
    await mkdir(home, { recursive: true });
    execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: home });
    const inside = join(home, 'Projects', 'informe');
    const claude = await homeWith(f, [inside]);
    const p = new Projects({ reader: localConversationReader(claude), home: f.home, userHome: home });
    await p.load();
    assert.equal(await p.projectOf(inside), inside);
    const list = await p.scan();
    assert.ok(list.some((x) => x.path === inside));
    assert.equal(list.some((x) => x.path === home), false);
    // A session in the home itself too, in either order: the home never becomes the project of what is in it.
    for (const order of [[home, inside], [inside, home]]) {
      const q = new Projects({ reader: localConversationReader(claude), home: f.home, userHome: home });
      await q.load();
      for (const cwd of order) await q.projectOf(cwd);
      assert.equal(await q.projectOf(inside), inside, `after ${order.map((x) => (x === home ? 'home' : 'inside')).join(', ')}`);
      assert.equal(await q.projectOf(home), home);
    }
    const both = await homeWith(f, [home, inside], 'claude-both');
    const r = new Projects({ reader: localConversationReader(both), home: f.home, userHome: home });
    await r.load();
    const listed = await r.scan();
    assert.ok(listed.some((x) => x.path === inside) && !listed.some((x) => x.path === home));
  } finally { await f.cleanup(); }
});

test('Downloads, Desktop or Documents: no project by a session alone, a project when added by hand', async () => {
  const f = await fixture();
  try {
    const home = join(f.dir, 'ana');
    const downloads = join(home, 'Downloads');
    const claude = await homeWith(f, [downloads, join(home, 'Documents', 'informe')]);
    const p = new Projects({ reader: localConversationReader(claude), home: f.home, userHome: home });
    await p.load();
    assert.equal((await p.scan()).some((x) => x.path === downloads), false);
    assert.ok((await p.looseOnes()).some((x) => x.path === downloads));
    assert.ok((await p.scan()).some((x) => x.path === join(home, 'Documents', 'informe')), 'a folder inside one is a project');
    await p.add(downloads);
    assert.ok((await p.scan()).some((x) => x.path === downloads));
  } finally { await f.cleanup(); }
});

test('«Fuera de proyecto» also counts Battuta\'s sessions with no conversation; only folders that really are no project', async () => {
  const f = await fixture();
  try {
    const home = join(f.dir, 'ana');
    const claude = await homeWith(f, [join(home, 'Projects', 'x')]);
    const p = new Projects({ reader: localConversationReader(claude), home: f.home, userHome: home, forbidden: [join(home, '.ssh')] });
    await p.load();
    const loose = await p.looseOnes([
      { projectPath: home, updatedAt: 5 },
      { projectPath: join(home, 'Projects', 'x'), updatedAt: 5 },
      { projectPath: join(home, '.ssh'), updatedAt: 5 },
      { projectPath: join(f.dir, 'work', 'blog'), updatedAt: 5 },
    ]);
    assert.deepEqual(loose.map((x) => [x.path, x.sessions]), [[home, 1]]);
  } finally { await f.cleanup(); }
});

/** The passes over the transcripts a Projects makes, slowed down by `ms`, with how many ran at once. */
function slowPasses(p: Projects, ms: number) {
  const inner = p as unknown as { explore: () => Promise<unknown>; cache: { at: number } | null };
  const real = inner.explore.bind(p);
  const seen = { passes: 0, now: 0, most: 0 };
  inner.explore = async () => {
    seen.passes++; seen.now++; seen.most = Math.max(seen.most, seen.now);
    try { await new Promise((r) => setTimeout(r, ms)); return await real(); } finally { seen.now--; }
  };
  return { seen, age: (msAgo: number) => { if (inner.cache) inner.cache.at = Date.now() - msAgo; } };
}

test('the list at once from the cache, however slow a pass is; an old one starts a pass in the background that says what changed', async () => {
  const f = await fixture();
  try {
    const p = new Projects({ reader: localConversationReader(f.claude), home: f.home });
    await p.load();
    const first = await p.list();
    const slow = slowPasses(p, 400);
    const changed: string[][] = [];
    p.onChange((list) => changed.push(list.map((x) => x.path)));
    // Young: no pass at all.
    const t0 = performance.now();
    assert.deepEqual((await p.list()).map((x) => x.path), first.map((x) => x.path));
    assert.ok(performance.now() - t0 < 100);
    assert.equal(slow.seen.passes, 0);
    // A new conversation in a new folder, and the cached list is old: answered at once, refreshed behind.
    const more = join(f.dir, 'otra');
    await mkdir(more, { recursive: true });
    await mkdir(join(f.claude, 'projects', '-otra'), { recursive: true });
    await writeFile(join(f.claude, 'projects', '-otra', 's9.jsonl'), `${JSON.stringify({ type: 'user', cwd: more, sessionId: 's9' })}\n`);
    slow.age(REFRESH_MS + 1);
    const t1 = performance.now();
    const stale = await p.list();
    assert.ok(performance.now() - t1 < 100, 'never waits for the pass');
    assert.ok(!stale.some((x) => x.path === more), 'what it had');
    await until(() => changed.length === 1, 'the pass in the background');
    assert.ok(changed[0]!.includes(more), 'it says what changed');
    assert.ok((await p.list()).some((x) => x.path === more), 'and the list has it now');
    assert.equal(slow.seen.passes, 1);
  } finally { await f.cleanup(); }
});

test('never two passes at once: everyone who asks meanwhile shares one, and one more after it at most', async () => {
  const f = await fixture();
  try {
    const p = new Projects({ reader: localConversationReader(f.claude), home: f.home });
    await p.load();
    const slow = slowPasses(p, 200);
    await Promise.all([...Array.from({ length: 6 }, () => p.scan()), ...Array.from({ length: 6 }, () => p.list())]);
    assert.equal(slow.seen.most, 1, 'one at a time');
    assert.ok(slow.seen.passes <= 2, `${slow.seen.passes} passes for twelve readers`);
  } finally { await f.cleanup(); }
});

test('a change made here is in the next list: the readers wait for the pass that sees it, not for an old one', async () => {
  const f = await fixture();
  try {
    const p = new Projects({ reader: localConversationReader(f.claude), home: f.home });
    await p.load();
    const shop = (await p.list()).find((x) => x.path === f.shop)!;
    slowPasses(p, 150);
    await p.update(shop.id, { name: 'La tienda' });
    assert.equal((await p.list()).find((x) => x.id === shop.id)?.name, 'La tienda');
    p.invalidate();
    assert.equal((await p.list()).find((x) => x.id === shop.id)?.name, 'La tienda', 'invalidated: read again, still there');
  } finally { await f.cleanup(); }
});

test('a removed project whose folder went away outside Battuta can be forgotten; back, it is in «Quitados» again', async () => {
  const f = await fixture();
  try {
    const p = new Projects({ reader: localConversationReader(f.claude), home: f.home });
    await p.load();
    const extra = join(f.dir, 'work', 'solo');
    await mkdir(extra);
    await p.add(extra);
    const at = async (path: string) => (await p.scan()).find((x) => x.path === path);
    const solo = (await at(extra))!;
    const blog = (await at(f.blog))!;
    await rename(extra, join(f.dir, 'solo-moved'));
    await rename(f.blog, join(f.dir, 'blog-moved'));
    await assert.rejects(p.update(solo.id, { forgotten: true }), /not-deleted/, 'still in the lists: removed first');
    for (const id of [solo.id, blog.id]) await p.update(id, { hidden: true });
    assert.deepEqual([(await at(extra))?.exists, (await at(extra))?.deleted, (await at(extra))?.unreadable], [false, undefined, undefined]);
    await p.update(solo.id, { forgotten: true });
    await p.update(blog.id, { forgotten: true });
    assert.deepEqual([await at(extra), await at(f.blog)], [undefined, undefined], 'one added by hand and one with conversations');
    // Kept after a restart.
    await p.flush();
    const again = new Projects({ reader: localConversationReader(f.claude), home: f.home });
    await again.load();
    assert.equal((await again.scan()).some((x) => x.id === solo.id || x.id === blog.id), false);
    // The disk is connected again: back in «Quitados», not forgettable while there, and «Devolver» works.
    await rename(join(f.dir, 'blog-moved'), f.blog);
    assert.deepEqual([(await at(f.blog))?.hidden, (await at(f.blog))?.exists], [true, true]);
    await assert.rejects(p.update(blog.id, { forgotten: true }), /not-deleted/);
    await p.update(blog.id, { hidden: false });
    await rm(f.blog, { recursive: true });
    assert.equal((await at(f.blog))?.hidden, false, 'brought back, then missing: seen, no longer forgotten');
  } finally { await f.cleanup(); }
});

test('a folder that cannot be read is not a missing one: it says so and is never forgotten; a link to a disk that is not there is missing', {
  skip: process.platform === 'win32' ? 'Windows has no POSIX permission bits: chmod cannot make a folder unreadable there' : process.getuid?.() === 0 ? 'root reads everything' : false,
}, async () => {
  const f = await fixture();
  const cloud = join(f.dir, 'cloud');
  const closed = join(cloud, 'closed');
  const linked = join(f.dir, 'linked');
  try {
    const p = new Projects({ reader: localConversationReader(f.claude), home: f.home });
    await p.load();
    await mkdir(closed, { recursive: true });
    await mkdir(join(f.dir, 'disk', 'site'), { recursive: true });
    await symlink(join(f.dir, 'disk'), linked);
    const a = await p.add(closed);
    const b = await p.add(join(linked, 'site'));
    for (const id of [a.id, b.id]) await p.update(id, { hidden: true });
    await chmod(cloud, 0o000);
    await rename(join(f.dir, 'disk'), join(f.dir, 'disk-away'));
    const list = await p.scan();
    assert.deepEqual([list.find((x) => x.id === a.id)?.exists, list.find((x) => x.id === a.id)?.unreadable], [false, true]);
    assert.deepEqual([list.find((x) => x.id === b.id)?.exists, list.find((x) => x.id === b.id)?.unreadable], [false, undefined]);
    await assert.rejects(p.update(a.id, { forgotten: true }), /not-deleted/);
    await p.update(b.id, { forgotten: true });
    assert.deepEqual((await p.scan()).filter((x) => x.id === a.id || x.id === b.id).map((x) => x.id), [a.id]);
  } finally { await chmod(cloud, 0o755).catch(() => {}); await f.cleanup(); }
});
