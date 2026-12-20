import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chmod, link, mkdir, readFile, readdir, readlink, realpath, rename, rm, stat, symlink, writeFile, lstat, utimes } from 'node:fs/promises';
import type { MakeDirectoryOptions } from 'node:fs';
import { dirname, join } from 'node:path';
import { Files, copyName } from '../src/system/files.ts';
import { Trash } from '../src/core/trash.ts';
import { localConversationReader } from '../src/system/local-reader.ts';
import { moveNoClobber, moveTo, type MoveNoClobberOps } from '../src/system/trash.ts';
import { tempDir } from './helpers.ts';

const exists = (p: string) => lstat(p).then(() => true, () => false);

test('the copy name: «(anterior)» before the extension, then «(anterior 2)»…, a folder or a dotfile at the end', () => {
  assert.equal(copyName('acta.docx', 'anterior', 1, false), 'acta (anterior).docx');
  assert.equal(copyName('acta.docx', 'anterior', 2, false), 'acta (anterior 2).docx');
  assert.equal(copyName('Makefile', 'anterior', 1, false), 'Makefile (anterior)');
  assert.equal(copyName('.env', 'anterior', 1, false), '.env (anterior)');
  assert.equal(copyName('datos.tar.gz', 'previous', 3, false), 'datos.tar (previous 3).gz');
  assert.equal(copyName('v1.2', 'anterior', 1, true), 'v1.2 (anterior)', 'a folder has no extension');
  // Never longer than a name may be (255 bytes), never a separator.
  const long = copyName(`${'ñ'.repeat(200)}.txt`, 'anterior', 12, false);
  assert.ok(Buffer.byteLength(long) <= 255, `${Buffer.byteLength(long)}`);
  assert.ok(long.endsWith(' (anterior 12).txt'));
  for (const odd of ['a/b.txt', '../x', '..']) assert.throws(() => copyName(odd, 'anterior', 1, false), /outside/, odd);
});

async function fixture() {
  const t = await tempDir();
  const root = join(t.dir, 'repo');
  const trashDir = join(t.dir, 'trash', 'files');
  await mkdir(join(root, 'docs'), { recursive: true });
  await mkdir(join(root, '.git'), { recursive: true });
  await writeFile(join(t.dir, 'secret.txt'), 'no');
  const files = new Files(root, trashDir);
  /** A previous version kept in the trash, as «Reemplazar» or «Borrar» leave it. */
  const kept = async (name: string, text: string, tag = name) => {
    const to = join(trashDir, `1-${tag}`, name);
    await mkdir(join(trashDir, `1-${tag}`), { recursive: true });
    await writeFile(to, text);
    return to;
  };
  return { ...t, root, trashDir, files, kept };
}

test('«Restaurar como copia» puts the file next to the one in its place, never over it, and the next copy gets the next name', async () => {
  const f = await fixture();
  try {
    await writeFile(join(f.root, 'docs', 'acta.docx'), 'now');
    assert.equal(await f.files.restoreCopy('docs/acta.docx', await f.kept('acta.docx', 'before'), 'anterior'), 'docs/acta (anterior).docx');
    assert.equal(await readFile(join(f.root, 'docs', 'acta.docx'), 'utf8'), 'now', 'the one in its place is untouched');
    assert.equal(await readFile(join(f.root, 'docs', 'acta (anterior).docx'), 'utf8'), 'before');
    assert.equal(await f.files.restoreCopy('docs/acta.docx', await f.kept('acta.docx', 'older', 'b'), 'anterior'), 'docs/acta (anterior 2).docx');
    assert.equal(await readFile(join(f.root, 'docs', 'acta (anterior).docx'), 'utf8'), 'before', 'the first copy is untouched');
    assert.equal(await readFile(join(f.root, 'docs', 'acta (anterior 2).docx'), 'utf8'), 'older');
    // A folder kept in the trash comes back whole, also as a copy.
    await mkdir(join(f.root, 'img'));
    await mkdir(join(f.trashDir, '1-img', 'img'), { recursive: true });
    await writeFile(join(f.trashDir, '1-img', 'img', 'a.png'), 'png');
    assert.equal(await f.files.restoreCopy('img', join(f.trashDir, '1-img', 'img'), 'anterior'), 'img (anterior)');
    assert.equal(await readFile(join(f.root, 'img (anterior)', 'a.png'), 'utf8'), 'png');
  } finally { await f.cleanup(); }
});

test('the copy never leaves the folder: a link in a candidate name is taken, a linked folder, .git or a path from outside the trash is refused', async () => {
  const f = await fixture();
  try {
    await writeFile(join(f.root, 'docs', 'a.txt'), 'now');
    // A link with the copy's name (also a dangling one) is never written through: the next name.
    await symlink(join(f.dir, 'secret.txt'), join(f.root, 'docs', 'a (anterior).txt'));
    await symlink(join(f.dir, 'nothing-here.txt'), join(f.root, 'docs', 'a (anterior 2).txt'));
    assert.equal(await f.files.restoreCopy('docs/a.txt', await f.kept('a.txt', 'before'), 'anterior'), 'docs/a (anterior 3).txt');
    assert.equal(await readFile(join(f.dir, 'secret.txt'), 'utf8'), 'no');
    assert.equal(await exists(join(f.dir, 'nothing-here.txt')), false);
    // The folder became a link to outside the root: refused, the file stays in the trash.
    await mkdir(join(f.dir, 'elsewhere'));
    await writeFile(join(f.dir, 'elsewhere', 'b.txt'), 'there');
    await symlink(join(f.dir, 'elsewhere'), join(f.root, 'out'));
    const b = await f.kept('b.txt', 'before');
    await assert.rejects(f.files.restoreCopy('out/b.txt', b, 'anterior'), /outside/);
    assert.deepEqual(await readdir(join(f.dir, 'elsewhere')), ['b.txt']);
    assert.equal(await exists(b), true);
    // A link in its place now (to another file inside): the copy goes next to the link.
    await mkdir(join(f.root, 'other'));
    await writeFile(join(f.root, 'other', 'x.txt'), 'x');
    await symlink(join(f.root, 'other', 'x.txt'), join(f.root, 'docs', 'c.txt'));
    assert.equal(await f.files.restoreCopy('docs/c.txt', await f.kept('c.txt', 'c'), 'anterior'), 'docs/c (anterior).txt');
    assert.deepEqual(await readdir(join(f.root, 'other')), ['x.txt']);
    for (const bad of ['../secret.txt', '.', '.git',  '/etc/hosts', '.git/config', 'a\0b']) await assert.rejects(f.files.restoreCopy(bad, b, 'anterior'), /outside|forbidden/, bad);
    await assert.rejects(f.files.restoreCopy('docs/a.txt', join(f.dir, 'secret.txt'), 'anterior'), /outside/, 'only what is in the trash');
    assert.equal(await readFile(join(f.dir, 'secret.txt'), 'utf8'), 'no');
  } finally { await f.cleanup(); }
});

test('the trash: restore unchanged when the place is free; as a copy when it is taken; the entry and its folder go', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const home = join(dir, 'home');
    const root = join(dir, 'repo');
    await mkdir(root, { recursive: true });
    const trash = new Trash({ home, claudeHome: join(dir, 'claude'), reader: localConversationReader(join(dir, 'claude')) });
    await trash.load();
    const files = new Files(root, join(home, 'trash', 'files'));
    const keep = async (name: string, text: string, tag: string) => {
      const to = join(home, 'trash', 'files', `1-${tag}`, name);
      await mkdir(join(home, 'trash', 'files', `1-${tag}`), { recursive: true });
      await writeFile(to, text);
      return (await trash.keepFile(join(root, name), [{ from: join(root, name), to }], async () => {}, 1000, root)).id!;
    };
    const place = (r: string, rel: string, kept: string) => (r === root ? files.restoreCopy(rel, kept, 'anterior') : Promise.reject(new Error('another root')));

    // Free: «Restaurar» as always, to its own name.
    const free = await keep('a.txt', 'a', 'a');
    assert.equal(await trash.taken(free), false);
    await trash.restore(free);
    assert.equal(await readFile(join(root, 'a.txt'), 'utf8'), 'a');

    // Taken: «Restaurar» fails as before, «Restaurar como copia» puts it next to it.
    const old = await keep('a.txt', 'old', 'b');
    assert.equal(await trash.taken(old), true);
    await assert.rejects(trash.restore(old), /exists/);
    assert.ok(trash.list().some((e) => e.id === old), 'still in the trash after the clash');
    const r = await trash.restoreCopy(old, place);
    assert.equal(r?.path, 'a (anterior).txt');
    assert.equal(await readFile(join(root, 'a (anterior).txt'), 'utf8'), 'old');
    assert.equal(await readFile(join(root, 'a.txt'), 'utf8'), 'a');
    assert.equal(trash.list().some((e) => e.id === old), false, 'out of the trash');
    assert.deepEqual(await readdir(join(home, 'trash', 'files')), [], 'no empty <time>-<tag> folders left');

    // A session in the trash is never restored as a copy; an unknown id neither.
    assert.equal(await trash.restoreCopy('nope-1', place), null);
    await trash.flush();
  } finally { await cleanup(); }
});

test('an older entry (no root recorded) is restored as a copy in its own folder, never inside .git', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const home = join(dir, 'home');
    const root = join(dir, 'repo');
    await mkdir(join(root, 'docs'), { recursive: true });
    await writeFile(join(root, 'docs', 'n.md'), 'now');
    const trash = new Trash({ home, claudeHome: join(dir, 'claude'), reader: localConversationReader(join(dir, 'claude')) });
    await trash.load();
    const to = join(home, 'trash', 'files', '1-n', 'n.md');
    await mkdir(join(home, 'trash', 'files', '1-n'), { recursive: true });
    await writeFile(to, 'before');
    const id = (await trash.keepFile(join(root, 'docs', 'n.md'), [{ from: join(root, 'docs', 'n.md'), to }], async () => {}, 1000)).id!;
    const seen: string[][] = [];
    const r = await trash.restoreCopy(id, (r, rel, kept) => { seen.push([r, rel]); return new Files(r, join(home, 'trash', 'files')).restoreCopy(rel, kept, 'anterior'); });
    assert.deepEqual(seen, [[join(root, 'docs'), 'n.md']], 'its own folder is the root');
    assert.equal(r?.path, 'n (anterior).md');
    assert.equal(await readFile(join(root, 'docs', 'n (anterior).md'), 'utf8'), 'before');
    // An old entry whose place is inside a .git folder is refused.
    await mkdir(join(root, '.git'), { recursive: true });
    await writeFile(join(root, '.git', 'config'), 'x');
    const g = join(home, 'trash', 'files', '1-g', 'config');
    await mkdir(join(home, 'trash', 'files', '1-g'), { recursive: true });
    await writeFile(g, 'y');
    const gid = (await trash.keepFile(join(root, '.git', 'config'), [{ from: join(root, '.git', 'config'), to: g }], async () => {}, 1000)).id!;
    await assert.rejects(trash.restoreCopy(gid, () => Promise.resolve('never')), /forbidden/);
    assert.equal(await exists(g), true);
    await trash.flush();
  } finally { await cleanup(); }
});

const fail = (code: string) => () => Promise.reject(Object.assign(new Error(code), { code }));

test('across disks (EXDEV) a folder gets its contents copied into the one claimed; a failed copy leaves nothing behind', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const from = join(dir, 'trash', 'img');
    await mkdir(join(from, 'sub'), { recursive: true });
    await writeFile(join(from, 'a.png'), 'a');
    await writeFile(join(from, 'sub', 'b.png'), 'b');
    const to = join(dir, 'repo', 'img (anterior)');
    assert.equal(await moveNoClobber(from, to, { rename: fail('EXDEV'), link }), true);
    assert.equal(await readFile(join(to, 'a.png'), 'utf8'), 'a');
    assert.equal(await readFile(join(to, 'sub', 'b.png'), 'utf8'), 'b');
    assert.equal(await exists(from), false, 'out of the trash once the copy is whole');
    // The copy fails half way (a file it cannot read): the claimed folder goes, the trash keeps it.
    // Windows has no POSIX bits: chmod 0 does not make a file unreadable there.
    if (process.getuid?.() !== 0 && process.platform !== 'win32') {
      const from2 = join(dir, 'trash', 'docs');
      await mkdir(from2, { recursive: true });
      await writeFile(join(from2, 'ok.txt'), 'ok');
      await writeFile(join(from2, 'locked.txt'), 'no');
      await chmod(join(from2, 'locked.txt'), 0);
      const to2 = join(dir, 'repo', 'docs (anterior)');
      await assert.rejects(moveNoClobber(from2, to2, { rename: fail('EXDEV'), link }));
      assert.equal(await exists(to2), false, 'no empty «(anterior)» left');
      assert.equal(await exists(join(from2, 'ok.txt')), true);
      await chmod(join(from2, 'locked.txt'), 0o644);
    }
  } finally { await cleanup(); }
});

test('something another process puts in the claimed folder during the copy survives', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const from = join(dir, 'trash', 'img');
    await mkdir(from, { recursive: true });
    await writeFile(join(from, 'a.png'), 'mine');
    await writeFile(join(from, 'b.png'), 'mine too');
    const to = join(dir, 'repo', 'img (anterior)');
    // The folder is claimed, another process writes b.png into it, and the copy is another disk's.
    const racing = async (p: string, o?: MakeDirectoryOptions): Promise<void> => {
      await mkdir(p, o);
      if (p === to) await writeFile(join(to, 'b.png'), 'theirs');
    };
    const ops = { mkdir: racing as unknown as NonNullable<MoveNoClobberOps['mkdir']>, rename: fail('EXDEV') };
    await assert.rejects(moveNoClobber(from, to, ops), /exists/);
    assert.deepEqual((await readdir(to)).sort(), ['b.png'], 'what this call copied is taken back');
    assert.equal(await readFile(join(to, 'b.png'), 'utf8'), 'theirs', 'what another process wrote stays');
    assert.deepEqual((await readdir(from)).sort(), ['a.png', 'b.png'], 'the trash keeps its own');
  } finally { await cleanup(); }
});

test('a file that appears where a kept folder goes back is never replaced', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const from = join(dir, 'trash', 'img');
    await mkdir(from, { recursive: true });
    await writeFile(join(from, 'a.png'), 'mine');
    const to = join(dir, 'repo', 'img (anterior)');
    await mkdir(join(dir, 'repo'), { recursive: true });
    await writeFile(to, 'theirs');
    // The name is taken: the folder is not copied over the file, and the trash keeps it whole.
    assert.equal(await moveNoClobber(from, to), false);
    assert.equal(await readFile(to, 'utf8'), 'theirs');
    assert.equal(await readFile(join(from, 'a.png'), 'utf8'), 'mine');
  } finally { await cleanup(); }
});

test('a file where no hard link can be made (another disk, exFAT, SMB) is copied, with its mode and time, never over anything', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    for (const code of ['EXDEV', 'EPERM', 'ENOTSUP']) {
      const from = join(dir, `${code}.sh`);
      await writeFile(from, code);
      await chmod(from, 0o755);
      const t = new Date('2026-10-01T10:00:00Z');
      await utimes(from, t, t);
      const to = join(dir, 'repo', `${code} (anterior).sh`);
      assert.equal(await moveNoClobber(from, to, { rename, link: fail(code) }), true, code);
      assert.equal(await readFile(to, 'utf8'), code);
      if (process.platform !== 'win32') assert.equal((await stat(to)).mode & 0o777, 0o755);
      assert.equal((await stat(to)).mtimeMs, t.getTime());
      assert.equal(await exists(from), false);
    }
    // The name was taken meanwhile: the copy does not overwrite it, the source stays.
    const from = join(dir, 'x.txt');
    await writeFile(from, 'mine');
    await writeFile(join(dir, 'repo', 'x (anterior).txt'), 'theirs');
    assert.equal(await moveNoClobber(from, join(dir, 'repo', 'x (anterior).txt'), { rename, link: fail('EXDEV') }), false);
    assert.equal(await readFile(join(dir, 'repo', 'x (anterior).txt'), 'utf8'), 'theirs');
    assert.equal(await readFile(from, 'utf8'), 'mine');
  } finally { await cleanup(); }
});

test('a name that appears between the check and the claim is never overwritten: the next number', async () => {
  const f = await fixture();
  try {
    class Racing extends Files {
      protected override async claiming(abs: string): Promise<void> {
        if (abs.endsWith('a (anterior).txt')) await writeFile(abs, 'appeared');
      }
    }
    await writeFile(join(f.root, 'docs', 'a.txt'), 'now');
    const files = new Racing(f.root, f.trashDir);
    assert.equal(await files.restoreCopy('docs/a.txt', await f.kept('a.txt', 'before'), 'anterior'), 'docs/a (anterior 2).txt');
    assert.equal(await readFile(join(f.root, 'docs', 'a (anterior).txt'), 'utf8'), 'appeared');
    assert.equal(await readFile(join(f.root, 'docs', 'a (anterior 2).txt'), 'utf8'), 'before');
    // The folder of the project gone: «no encontrado».
    await rm(f.root, { recursive: true });
    await assert.rejects(f.files.restoreCopy('docs/a.txt', await f.kept('a.txt', 'x', 'c'), 'anterior'), /not-found/);
  } finally { await f.cleanup(); }
});

test('«Restaurar como copia»: a parent swapped for a link between the check and the move is refused, nothing lands there', async () => {
  const f = await fixture();
  try {
    const elsewhere = join(f.dir, 'elsewhere');
    await mkdir(elsewhere);
    await writeFile(join(f.root, 'docs', 'acta.docx'), 'now');
    const kept = await f.kept('acta.docx', 'before');
    const docs = await realpath(join(f.root, 'docs'));
    class Swapping extends Files {
      // Right after the place is checked and before anything moves: the copy would go through the link.
      protected override async claiming(abs: string): Promise<void> {
        if (!abs.endsWith('acta (anterior).docx')) return;
        await rename(docs, join(f.dir, 'docs-real'));
        await symlink(elsewhere, docs);
      }
    }
    await assert.rejects(new Swapping(f.root, f.trashDir).restoreCopy('docs/acta.docx', kept, 'anterior'), /outside|forbidden/);
    assert.deepEqual(await readdir(elsewhere), [], 'nothing through the link');
    assert.equal(await exists(kept), true, 'still in the trash');
  } finally { await f.cleanup(); }
});

test('«Restaurar como copia»: a parent swapped for a link during the mkdir of the move is refused, nothing lands there', async () => {
  const f = await fixture();
  try {
    const elsewhere = join(f.dir, 'elsewhere');
    await mkdir(elsewhere);
    await writeFile(join(f.root, 'docs', 'acta.docx'), 'now');
    const kept = await f.kept('acta.docx', 'before');
    const docs = await realpath(join(f.root, 'docs'));
    let armed = false;
    let swapped = false;
    const mkdirAtDocs = (async (p: string, o?: MakeDirectoryOptions) => {
      const made = await mkdir(p, o);
      if (armed && !swapped && p === docs) {
        await rename(docs, join(f.dir, 'docs-real'));
        await symlink(elsewhere, docs);
        swapped = true;
      }
      return made;
    }) as typeof mkdir;
    class Swapping extends Files {
      protected override moveNoClobberOps(): MoveNoClobberOps {
        return { mkdir: mkdirAtDocs };
      }
    }
    armed = true;
    await assert.rejects(new Swapping(f.root, f.trashDir).restoreCopy('docs/acta.docx', kept, 'anterior'), /outside|forbidden/);
    assert.equal(swapped, true, 'the swap happened inside the move');
    assert.deepEqual(await readdir(elsewhere), [], 'nothing through the link');
    assert.equal(await exists(kept), true, 'still in the trash');
  } finally { await f.cleanup(); }
});

test('moveNoClobber looks at the place before its mkdir and before claiming the name', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const from = join(dir, 'trash', 'a.txt');
    await mkdir(dirname(from), { recursive: true });
    await writeFile(from, 'a');
    const to = join(dir, 'deep', 'new', 'a (anterior).txt');
    const seen: string[] = [];
    const guard = async () => {
      seen.push((await exists(join(dir, 'deep'))) ? 'after-mkdir' : 'before-mkdir');
      // Refuse at the second look: the one right before the name is claimed.
      if (seen.length === 2) throw new Error('refused');
    };
    await assert.rejects(moveNoClobber(from, to, {}, guard), /refused/);
    assert.deepEqual(seen, ['before-mkdir', 'after-mkdir'], 'looked at before the mkdir and again before the claim');
    assert.equal(await exists(to), false, 'the name was never claimed');
    assert.equal(await exists(from), true, 'the file stays in the trash');
  } finally { await cleanup(); }
});

test('the trash: a dangling link in its place counts as taken; a session is never a copy; a double click makes one copy', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const home = join(dir, 'home');
    const root = join(dir, 'repo');
    await mkdir(root, { recursive: true });
    const claude = join(dir, 'claude');
    const trash = new Trash({ home, claudeHome: claude, reader: localConversationReader(claude) });
    await trash.load();
    const to = join(home, 'trash', 'files', '1-a', 'a.txt');
    await mkdir(dirname(to), { recursive: true });
    await writeFile(to, 'before');
    const id = (await trash.keepFile(join(root, 'a.txt'), [{ from: join(root, 'a.txt'), to }], async () => {}, 1000, root)).id!;
    assert.equal(await trash.taken(id), false);
    await symlink(join(dir, 'nothing-here'), join(root, 'a.txt'));
    assert.equal(await trash.taken(id), true, 'a dangling link is something');
    // Two clicks at once: one copy, the other gets nothing.
    const files = new Files(root, join(home, 'trash', 'files'));
    const place = (_r: string, rel: string, kept: string) => files.restoreCopy(rel, kept, 'anterior');
    const both = await Promise.all([trash.restoreCopy(id, place), trash.restoreCopy(id, place)]);
    assert.deepEqual(both.map((r) => r?.path ?? null).sort(), ['a (anterior).txt', null].sort());
    assert.deepEqual((await readdir(root)).sort(), ['a (anterior).txt', 'a.txt']);
    // A real session in the trash: «Restaurar» only, never as a copy.
    const sid = '0f0f0f0f-0000-4000-8000-000000000009';
    await mkdir(join(claude, 'projects', '-w'), { recursive: true });
    await writeFile(join(claude, 'projects', '-w', `${sid}.jsonl`), '{}\n');
    const e = await trash.moveSession(sid, { name: 'x' });
    let called = false;
    assert.equal(await trash.restoreCopy(e.id, () => { called = true; return Promise.resolve('x'); }), null);
    assert.equal(called, false);
    assert.ok(trash.list().some((x) => x.id === e.id));
    await trash.flush();
  } finally { await cleanup(); }
});

test('across disks, links inside a folder are copied as they are (a relative one still points to its neighbour), also by moveTo', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const folder = async (at: string) => {
      await mkdir(join(at, 'v2'), { recursive: true });
      await writeFile(join(at, 'v2', 'notes.md'), 'v2');
      await symlink('v2', join(at, 'latest'));
      await symlink('../v2/notes.md', join(at, 'v2', 'self-up.md'));
      return at;
    };
    const check = async (to: string, from: string) => {
      assert.equal(await readlink(join(to, 'latest')), 'v2', 'the link text is unchanged');
      // The link text is unchanged: Windows stores it with its own separators.
      assert.equal((await readlink(join(to, 'v2', 'self-up.md'))).split('\\').join('/'), '../v2/notes.md');
      assert.equal(await readFile(join(to, 'latest', 'notes.md'), 'utf8'), 'v2', 'and it still resolves, inside the copy');
      assert.equal(await exists(from), false);
    };
    const a = await folder(join(dir, 'trash', 'a', 'docs'));
    assert.equal(await moveNoClobber(a, join(dir, 'repo', 'docs (anterior)'), { rename: fail('EXDEV'), link }), true);
    await check(join(dir, 'repo', 'docs (anterior)'), a);
    const b = await folder(join(dir, 'trash', 'b', 'docs'));
    assert.equal(await moveTo(b, join(dir, 'repo', 'docs'), { rename: fail('EXDEV') }), true);
    await check(join(dir, 'repo', 'docs'), b);
  } finally { await cleanup(); }
});

test('across disks, something that appears in the claimed folder before the copy is never skipped: it fails and the trash keeps it', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const from = join(dir, 'trash', 'img');
    await mkdir(from, { recursive: true });
    await writeFile(join(from, 'a.png'), 'mine');
    await writeFile(join(from, 'b.png'), 'mine too');
    const to = join(dir, 'repo', 'img (anterior)');
    // The folder is there by then (made first where the system refuses a rename over one, or claimed
    // by the rename itself): someone writes into it, then the rename reports another disk.
    const racing = async () => {
      await mkdir(to, { recursive: true });
      await writeFile(join(to, 'b.png'), 'theirs');
      throw Object.assign(new Error('EXDEV'), { code: 'EXDEV' });
    };
    await assert.rejects(moveNoClobber(from, to, { rename: racing, link }), /exists/);
    assert.deepEqual((await readdir(from)).sort(), ['a.png', 'b.png'], 'the only copy stays in the trash');
    assert.equal(await readFile(join(from, 'b.png'), 'utf8'), 'mine too');
  } finally { await cleanup(); }
});

test('moveTo across disks: a folder another process makes at the destination before the copy is never removed nor merged into', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const from = join(dir, 'trash', 'img');
    await mkdir(from, { recursive: true });
    await writeFile(join(from, 'a.png'), 'mine');
    await writeFile(join(from, 'b.png'), 'mine too');
    const to = join(dir, 'repo', 'img');
    // Right after the parent is made, someone else makes the folder and writes into it.
    let raced = false;
    const racing = async (p: string, o?: MakeDirectoryOptions): Promise<void> => {
      await mkdir(p, o);
      if (raced) return;
      raced = true;
      await mkdir(to);
      await writeFile(join(to, 'b.png'), 'theirs');
    };
    await assert.rejects(moveTo(from, to, { rename: fail('EXDEV'), mkdir: racing as unknown as NonNullable<MoveNoClobberOps['mkdir']> }), /exist/i);
    assert.deepEqual(await readdir(to), ['b.png'], 'nothing of the trash lands in it');
    assert.equal(await readFile(join(to, 'b.png'), 'utf8'), 'theirs', 'what another process wrote stays');
    assert.deepEqual((await readdir(from)).sort(), ['a.png', 'b.png'], 'the trash keeps its own');
  } finally { await cleanup(); }
});

test('across disks, a whole copy whose source cannot be fully removed is a move done: what is left is said, never a failure', { skip: (process.platform === 'win32' || process.getuid?.() === 0) && 'a folder nobody may write needs POSIX bits and no root' }, async () => {
  const { dir, cleanup } = await tempDir();
  const locked: string[] = [];
  const said: unknown[][] = [];
  const error = console.error;
  console.error = (...a: unknown[]) => { said.push(a); };
  try {
    // Trash folders whose entries cannot be removed, as a file another program holds on Windows.
    const lock = async (name: string) => {
      const at = join(dir, 'trash', name);
      await mkdir(join(at, 'img'), { recursive: true });
      await writeFile(join(at, 'img', 'p.png'), 'img');
      locked.push(at);
      return at;
    };
    const a = await lock('a');
    await writeFile(join(a, 'note.txt'), 'note');
    const b = await lock('b');
    for (const at of locked) await chmod(at, 0o555);
    const cases: [string, () => Promise<boolean>][] = [
      [join(dir, 'repo', 'img (anterior)'), () => moveNoClobber(join(a, 'img'), join(dir, 'repo', 'img (anterior)'), { rename: fail('EXDEV'), link })],
      [join(dir, 'repo', 'note (anterior).txt'), () => moveNoClobber(join(a, 'note.txt'), join(dir, 'repo', 'note (anterior).txt'), { rename: fail('EXDEV'), link: fail('EXDEV') })],
      [join(dir, 'repo', 'img'), () => moveTo(join(b, 'img'), join(dir, 'repo', 'img'), { rename: fail('EXDEV') })],
    ];
    for (const [to, move] of cases) {
      said.length = 0;
      assert.equal(await move(), true, `${to}: the move is done`);
      assert.match(String(said[0]?.[0]), /^moved to .*, but some of .* is left/, `${to}: what is left is said`);
    }
    assert.equal(await readFile(join(dir, 'repo', 'img (anterior)', 'p.png'), 'utf8'), 'img');
    assert.equal(await readFile(join(dir, 'repo', 'note (anterior).txt'), 'utf8'), 'note');
    assert.equal(await readFile(join(dir, 'repo', 'img', 'p.png'), 'utf8'), 'img');
  } finally {
    console.error = error;
    for (const at of locked) await chmod(at, 0o755).catch(() => {});
    await cleanup();
  }
});

test('a relative link goes to the trash and back as the link itself, though it leads nowhere from there; nothing is moved over a dangling link', { skip: process.platform === 'win32' && 'symbolic links need a privilege on Windows' }, async () => {
  const t = await tempDir();
  try {
    const root = join(t.dir, 'repo');
    await mkdir(join(root, 'data'), { recursive: true });
    await writeFile(join(root, 'data', 'clientes.json'), '{}');
    const at = join(root, 'ventas.page.json');
    await symlink(join('data', 'clientes.json'), at);
    const kept = join(t.dir, 'trash', 'files', '1-x', 'ventas.page.json');
    assert.equal(await moveTo(at, kept), true);
    assert.equal(await readlink(kept), join('data', 'clientes.json'), 'the link itself, dangling where it is kept');
    assert.equal(await moveTo(kept, at), true, 'back, though it leads nowhere from the trash');
    assert.equal(await readlink(at), join('data', 'clientes.json'));
    assert.equal(await readFile(join(root, 'data', 'clientes.json'), 'utf8'), '{}', 'what it points to never moved');
    // A dangling link where a piece goes back is something there: refused, never replaced.
    await writeFile(join(t.dir, 'otro.txt'), 'x');
    await symlink(join(t.dir, 'nada'), join(root, 'roto'));
    await assert.rejects(moveTo(join(t.dir, 'otro.txt'), join(root, 'roto')), /exists/);
    assert.equal((await lstat(join(root, 'roto'))).isSymbolicLink(), true);
  } finally { await t.cleanup(); }
});
