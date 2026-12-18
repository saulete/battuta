import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cp, lstat, mkdir, readFile, readdir, realpath, rename, symlink, unlink, writeFile } from 'node:fs/promises';
import type { MakeDirectoryOptions } from 'node:fs';
import { basename, join } from 'node:path';
import { Trash, TrashRefused } from '../src/core/trash.ts';
import { forbiddenPaths } from '../src/system/files.ts';
import { moveTo } from '../src/system/trash.ts';
import { localConversationReader } from '../src/system/local-reader.ts';
import { tempDir } from './helpers.ts';

/**
 * Every trash restore checks where it writes: a parent swapped for a
 * link (to ~/.ssh or anywhere else), a folder on the way that became a link, or a forbidden place
 * refuses, and nothing moves. Made-up home and folders only.
 */
const exists = (p: string) => lstat(p).then(() => true, () => false);
const refusedWith = (reason: string) => (e: unknown) => e instanceof TrashRefused && e.reason === reason;

async function world() {
  const t = await tempDir('battuta-trash-place-');
  const base = await realpath(t.dir);
  const home = join(base, 'user');
  const claude = join(home, '.claude');
  const battuta = join(home, '.battuta');
  const work = join(base, 'work');
  const shop = join(work, 'shop');
  await mkdir(join(home, '.ssh'), { recursive: true });
  await writeFile(join(home, '.ssh', 'id_ed25519'), 'secret\n');
  await mkdir(join(shop, 'docs'), { recursive: true });
  await writeFile(join(shop, 'index.html'), '<h1>shop</h1>\n');
  await writeFile(join(shop, 'docs', 'a.md'), '# a\n');
  const forbidden = forbiddenPaths({ home, claudeHome: claude, battutaHome: battuta });
  const make = (ops?: ConstructorParameters<typeof Trash>[0]['ops']) => new Trash({ home: battuta, claudeHome: claude, reader: localConversationReader(claude), forbidden, ...(ops ? { ops } : {}) });
  const trash = make();
  await trash.load();
  /** A folder or file to the trash as «Borrar el proyecto…» and Ficheros send them. */
  const keep = async (from: string, root: string) => {
    const to = join(battuta, 'trash', 'files', `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`, basename(from));
    const { id } = await trash.keepFile(from, [{ from, to }], async () => { await moveTo(from, to); }, Date.now(), root);
    return id!;
  };
  return { ...t, base, home, claude, battuta, work, shop, trash, keep, make, forbidden };
}

test('the parent swapped for a link to ~/.ssh: «Restaurar» refuses and nothing lands in ~/.ssh; put back, it restores', async () => {
  const w = await world();
  try {
    const id = await w.keep(w.shop, w.work);
    assert.equal(await exists(w.shop), false);
    // `work` is now a link to ~/.ssh: a plain mkdir + rename would put the folder in ~/.ssh/shop.
    await rename(w.work, join(w.base, 'work-real'));
    await symlink(join(w.home, '.ssh'), w.work);
    await assert.rejects(w.trash.restore(id), refusedWith('place-changed'));
    await assert.rejects(w.trash.restoreCopy(id, async () => { throw new Error('never asked'); }), refusedWith('place-changed'), 'as a copy too');
    assert.deepEqual((await readdir(join(w.home, '.ssh'))).sort(), ['id_ed25519'], 'nothing landed in ~/.ssh');
    assert.ok(w.trash.list().some((e) => e.id === id), 'still in the trash, restorable');
    // Put back as it was: it restores.
    await unlink(w.work);
    await rename(join(w.base, 'work-real'), w.work);
    assert.ok(await w.trash.restore(id));
    assert.equal(await readFile(join(w.shop, 'index.html'), 'utf8'), '<h1>shop</h1>\n');
  } finally { await w.cleanup(); }
});

test('the parent swapped for a link to anywhere else, or a folder on the way that became a link: refused, nothing moved', async () => {
  const w = await world();
  try {
    const elsewhere = join(w.base, 'elsewhere');
    await mkdir(elsewhere);
    const id = await w.keep(w.shop, w.work);
    await rename(w.work, join(w.base, 'work-real'));
    await symlink(elsewhere, w.work);
    await assert.rejects(w.trash.restore(id), refusedWith('place-changed'));
    assert.deepEqual(await readdir(elsewhere), []);
    await unlink(w.work);
    await rename(join(w.base, 'work-real'), w.work);
    assert.ok(await w.trash.restore(id));
    // A file of Ficheros, its project unchanged, but a folder below it now a link.
    const file = join(w.shop, 'docs', 'a.md');
    const fid = await w.keep(file, w.shop);
    await cp(join(w.shop, 'docs'), join(w.base, 'docs-real'), { recursive: true });
    await import('node:fs/promises').then((f) => f.rm(join(w.shop, 'docs'), { recursive: true }));
    await symlink(elsewhere, join(w.shop, 'docs'));
    await assert.rejects(w.trash.restore(fid), refusedWith('place-changed'));
    assert.deepEqual(await readdir(elsewhere), [], 'nothing through the link');
    // The folder on the way gone (not swapped): the restore makes it again.
    await unlink(join(w.shop, 'docs'));
    assert.ok(await w.trash.restore(fid));
    assert.equal(await readFile(file, 'utf8'), '# a\n');
  } finally { await w.cleanup(); }
});

test('an entry from before (no real path written down) going back into a forbidden place: refused as forbidden', async () => {
  const w = await world();
  try {
    const id = await w.keep(w.shop, w.work);
    await w.trash.flush();
    // As an older Battuta wrote it: no `rootReal`.
    const file = join(w.battuta, 'trash.json');
    const data = JSON.parse(await readFile(file, 'utf8')) as { entries: Record<string, unknown>[] };
    for (const e of data.entries) delete e.rootReal;
    await writeFile(file, JSON.stringify(data));
    await rename(w.work, join(w.base, 'work-real'));
    await symlink(join(w.home, '.ssh'), w.work);
    const again = w.make();
    await again.load();
    await assert.rejects(again.restore(id), refusedWith('forbidden'));
    assert.deepEqual((await readdir(join(w.home, '.ssh'))).sort(), ['id_ed25519']);
  } finally { await w.cleanup(); }
});

test('a session: its folder in Claude Code\'s projects swapped for a link: refused, nothing moved', async () => {
  const w = await world();
  try {
    const slug = join(w.claude, 'projects', '-w-shop');
    const sid = '0f0f0f0f-0000-4000-8000-000000000002';
    await mkdir(slug, { recursive: true });
    await writeFile(join(slug, `${sid}.jsonl`), '{"type":"user"}\n');
    const e = await w.trash.moveSession(sid, { name: 'x' });
    await rename(slug, join(w.base, 'slug-real'));
    await symlink(join(w.home, '.ssh'), slug);
    await assert.rejects(w.trash.restore(e.id), refusedWith('place-changed'));
    assert.deepEqual((await readdir(join(w.home, '.ssh'))).sort(), ['id_ed25519']);
    await unlink(slug);
    await rename(join(w.base, 'slug-real'), slug);
    assert.ok(await w.trash.restore(e.id), 'a session still goes back into Claude Code\'s folder');
  } finally { await w.cleanup(); }
});

/**
 * A mkdir that, on its `nth` call for `dir` while armed, makes the folder and then swaps `dir` for a
 * link to `target` (its real folder moved to `aside`): the place changes after the look that came
 * before the mkdir and before the rename.
 */
function swapAfterMkdir(dir: string, aside: string, target: string, nth = 1) {
  let calls = 0;
  const state = { armed: false, swapped: false };
  const op = (async (p: string, o?: MakeDirectoryOptions) => {
    const made = await mkdir(p, o);
    if (state.armed && p === dir && ++calls === nth) {
      await rename(dir, aside);
      await symlink(target, dir);
      state.swapped = true;
    }
    return made;
  }) as typeof mkdir;
  return { ops: { rename, mkdir: op }, state };
}

/** A session with its transcript and a folder of subagents, sent to the trash. */
async function sessionInTrash(w: Awaited<ReturnType<typeof world>>, sid: string) {
  const slug = join(w.claude, 'projects', '-w-shop');
  await mkdir(join(slug, sid, 'subagents'), { recursive: true });
  await writeFile(join(slug, `${sid}.jsonl`), '{"type":"user"}\n');
  await writeFile(join(slug, sid, 'subagents', 'a.jsonl'), '{}\n');
  const e = await w.trash.moveSession(sid, { name: 'x' });
  await w.trash.flush();
  return { slug, e };
}

test('the parent swapped for a link to ~/.ssh right before the rename: refused, nothing lands in ~/.ssh, still in the trash', async () => {
  const w = await world();
  try {
    const id = await w.keep(w.shop, w.work);
    await w.trash.flush();
    const hook = swapAfterMkdir(w.work, join(w.base, 'work-real'), join(w.home, '.ssh'));
    const trash = w.make(hook.ops);
    await trash.load();
    hook.state.armed = true;
    await assert.rejects(trash.restore(id), refusedWith('place-changed'));
    assert.ok(hook.state.swapped, 'the swap happened inside the move');
    assert.deepEqual((await readdir(join(w.home, '.ssh'))).sort(), ['id_ed25519'], 'nothing landed in ~/.ssh');
    assert.deepEqual(await readdir(join(w.base, 'work-real')), [], 'nor in the folder moved aside');
    assert.ok(trash.list().some((e) => e.id === id), 'still in the trash, restorable');
  } finally { await w.cleanup(); }
});

test('a session: its folder swapped for a link right before the first piece\'s rename: refused, both pieces stay in the trash', async () => {
  const w = await world();
  try {
    const { slug, e } = await sessionInTrash(w, '0f0f0f0f-0000-4000-8000-000000000003');
    const hook = swapAfterMkdir(slug, join(w.base, 'slug-real'), join(w.home, '.ssh'), 1);
    const trash = w.make(hook.ops);
    await trash.load();
    hook.state.armed = true;
    await assert.rejects(trash.restore(e.id), refusedWith('place-changed'));
    assert.ok(hook.state.swapped);
    assert.deepEqual((await readdir(join(w.home, '.ssh'))).sort(), ['id_ed25519']);
    assert.deepEqual(await readdir(join(w.base, 'slug-real')), []);
    for (const m of e.moved) assert.ok(await exists(m.to), `${m.to} still in the trash`);
  } finally { await w.cleanup(); }
});

test('a session: its folder swapped for a link right before the second piece\'s rename: refused, nothing in ~/.ssh, finished once put back', async () => {
  const w = await world();
  try {
    const sid = '0f0f0f0f-0000-4000-8000-000000000004';
    const { slug, e } = await sessionInTrash(w, sid);
    // The folder of subagents goes back first; the swap comes with the transcript's mkdir.
    const hook = swapAfterMkdir(slug, join(w.base, 'slug-real'), join(w.home, '.ssh'), 2);
    const trash = w.make(hook.ops);
    await trash.load();
    hook.state.armed = true;
    await assert.rejects(trash.restore(e.id), refusedWith('place-changed'));
    assert.ok(hook.state.swapped);
    assert.deepEqual((await readdir(join(w.home, '.ssh'))).sort(), ['id_ed25519'], 'nothing landed in ~/.ssh');
    // The first piece went back into the real folder, which was then moved away with it: left
    // there, never looked for through the link. The transcript is still in the trash.
    assert.deepEqual(await readdir(join(w.base, 'slug-real')), [sid]);
    const transcript = e.moved.find((m) => m.to.endsWith('transcript.jsonl'))!;
    assert.ok(await exists(transcript.to), 'the transcript is still in the trash');
    assert.ok(trash.list().some((x) => x.id === e.id));
    // Put back as it was: «Restaurar» brings back what is left, and the session is whole.
    hook.state.armed = false;
    await unlink(slug);
    await rename(join(w.base, 'slug-real'), slug);
    assert.ok(await trash.restore(e.id));
    assert.equal(await readFile(join(slug, `${sid}.jsonl`), 'utf8'), '{"type":"user"}\n');
    assert.equal(await readFile(join(slug, sid, 'subagents', 'a.jsonl'), 'utf8'), '{}\n');
  } finally { await w.cleanup(); }
});

test('across disks (EXDEV): the parent swapped for a link to ~/.ssh before the copy: refused, nothing copied into ~/.ssh', async () => {
  const w = await world();
  try {
    const id = await w.keep(w.shop, w.work);
    await w.trash.flush();
    // The rename swaps the parent and then fails as across disks: only the look before the copy is left.
    const state = { armed: false, swapped: false };
    const exdev = (async () => {
      if (state.armed && !state.swapped) {
        await rename(w.work, join(w.base, 'work-real'));
        await symlink(join(w.home, '.ssh'), w.work);
        state.swapped = true;
      }
      throw Object.assign(new Error('EXDEV'), { code: 'EXDEV' });
    }) as unknown as typeof rename;
    const trash = w.make({ rename: exdev });
    await trash.load();
    state.armed = true;
    await assert.rejects(trash.restore(id), refusedWith('place-changed'));
    assert.ok(state.swapped, 'the swap happened before the copy');
    assert.deepEqual((await readdir(join(w.home, '.ssh'))).sort(), ['id_ed25519'], 'nothing copied into ~/.ssh');
    assert.ok(trash.list().some((e) => e.id === id), 'still in the trash, restorable');
  } finally { await w.cleanup(); }
});

test('an entry from before (no real path written down) whose folder is now a link to an allowed place: refused, nothing moved', async () => {
  const w = await world();
  try {
    const elsewhere = join(w.base, 'elsewhere');
    await mkdir(elsewhere);
    const id = await w.keep(w.shop, w.work);
    await w.trash.flush();
    const file = join(w.battuta, 'trash.json');
    const data = JSON.parse(await readFile(file, 'utf8')) as { entries: Record<string, unknown>[] };
    for (const e of data.entries) delete e.rootReal;
    await writeFile(file, JSON.stringify(data));
    await rename(w.work, join(w.base, 'work-real'));
    await symlink(elsewhere, w.work);
    const again = w.make();
    await again.load();
    await assert.rejects(again.restore(id), refusedWith('place-changed'));
    await assert.rejects(again.restoreCopy(id, async () => { throw new Error('never asked'); }), refusedWith('place-changed'), 'as a copy too');
    assert.deepEqual(await readdir(elsewhere), [], 'nothing went to elsewhere/shop');
    // The folder real again: the old entry still restores.
    await unlink(w.work);
    await rename(join(w.base, 'work-real'), w.work);
    assert.ok(await again.restore(id));
    assert.equal(await readFile(join(w.shop, 'index.html'), 'utf8'), '<h1>shop</h1>\n');
  } finally { await w.cleanup(); }
});
