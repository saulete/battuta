import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { lstat, open, readFile, readdir, readlink, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { extractTree, linkThroughLink, removeTree, treeText, type TreeRules } from '../src/system/python/extract-tree.ts';
import { tempDir } from './helpers.ts';
import { tarGzOf, type TarItem } from './archive-fixtures.ts';

/**
 * The Python Battuta brings is a tree, not one executable: every entry of the archive is checked
 * before anything is written, only files, folders and links that stay inside come out, and one bad
 * entry refuses the whole archive and leaves nothing behind (plan of Flujos, §3 and P1).
 */
const sha = (b: Buffer) => createHash('sha256').update(b).digest('hex');
const posix = process.platform !== 'win32';
const LINUX: TreeRules = { windows: false, foldCase: false };
const MAC: TreeRules = { windows: false, foldCase: true };
const WINDOWS: TreeRules = { windows: true, foldCase: true };

const exe = Buffer.from('#!/bin/sh\necho 3.13.18\n');
const osPy = Buffer.from('# os\n');
const longDir = `python/lib/python3.13/${'a'.repeat(60)}`;
const goodItems: TarItem[] = [
  { name: 'python/bin/python3.13', data: exe, mode: 0o775 },
  { name: 'python/bin/python3', type: '2', linkname: 'python3.13', mode: 0o777 },
  { name: 'python/lib/python3.13/os.py', data: osPy, mode: 0o664 },
  // Over 100 bytes: the ustar prefix carries the folders, as python-build-standalone writes them.
  { prefix: longDir, name: `${'b'.repeat(50)}.py`, data: Buffer.from('# long\n'), mode: 0o664 },
  { name: 'python/share/terminfo/1/1178', type: '2', linkname: '../a/adm1178', mode: 0o777 },
  { name: 'python/share/terminfo/a/adm1178', data: Buffer.from('ti'), mode: 0o664 },
];
/** Without links: Windows keeps none (and a test there may not make them). */
const plainItems = goodItems.filter((i) => i.type !== '2');

/** An archive written to a temporary folder, and where it may be taken out. */
async function setup(items: TarItem[], tail?: Buffer) {
  const t = await tempDir();
  const archive = join(t.dir, 'p.tar.gz');
  await writeFile(archive, tail ? tarGzOf(items, tail) : tarGzOf(items));
  const dest = join(t.dir, 'out');
  // What came out is read-only: removed as Battuta removes it.
  return { dir: t.dir, archive, dest, cleanup: async () => { await removeTree(dest); await t.cleanup(); } };
}

const limits = { files: 100, bytes: 1_000_000 };

/** Refused, and nothing left where it was to go. */
async function refused(items: TarItem[], rules: TreeRules, why: RegExp, o: Partial<typeof limits> = {}) {
  const s = await setup(items);
  try {
    await assert.rejects(extractTree(s.archive, s.dest, { ...limits, ...o, rules }), why);
    assert.deepEqual((await readdir(s.dir)).sort(), ['p.tar.gz'], 'nothing left behind');
  } finally { await s.cleanup(); }
}

test('a good tree: files, folders it implies, links that stay inside; read-only; its list in a fixed order', { skip: !posix }, async () => {
  const s = await setup(goodItems);
  try {
    const entries = await extractTree(s.archive, s.dest, { ...limits, rules: LINUX });
    const long = `${longDir}/${'b'.repeat(50)}.py`;
    assert.ok((await readFile(join(s.dest, long))).equals(Buffer.from('# long\n')), 'a path in the ustar prefix');
    assert.ok((await readFile(join(s.dest, 'python/bin/python3.13'))).equals(exe));
    if (posix) {
      assert.equal(await readlink(join(s.dest, 'python/bin/python3')), 'python3.13');
      assert.equal((await stat(join(s.dest, 'python/bin/python3.13'))).mode & 0o7777, 0o500, 'executable, nobody writes it');
      assert.equal((await stat(join(s.dest, 'python/lib/python3.13/os.py'))).mode & 0o7777, 0o400);
      assert.equal((await stat(join(s.dest, 'python/bin'))).mode & 0o7777, 0o500, 'folders read-only too');
    }
    const byPath = new Map(entries.map((e) => [e.path, e]));
    assert.deepEqual(byPath.get('python/lib/python3.13/os.py'), { path: 'python/lib/python3.13/os.py', type: 'f', size: osPy.length, sha256: sha(osPy) });
    assert.deepEqual(byPath.get('python/bin/python3'), { path: 'python/bin/python3', type: 'l', size: 0, target: 'python3.13' });
    assert.deepEqual(byPath.get('python/bin'), { path: 'python/bin', type: 'd', size: 0 });
    assert.ok(byPath.has('python') && byPath.has('python/share/terminfo/a'));
    // The list: one JSON array per line, by path, the same whatever the archive's order.
    const text = treeText(entries);
    const lines = text.trimEnd().split('\n');
    assert.equal(lines.length, entries.length);
    assert.deepEqual(JSON.parse(lines[0]!), ['python', 'd', 0, '']);
    assert.ok(lines.includes(JSON.stringify(['python/bin/python3.13', 'f', exe.length, sha(exe)])));
    assert.ok(lines.includes(JSON.stringify(['python/bin/python3', 'l', 0, 'python3.13'])));
    assert.deepEqual([...lines].sort(), lines, 'sorted by path');
    const r = await setup([...goodItems].reverse());
    try { assert.equal(treeText(await extractTree(r.archive, r.dest, { ...limits, rules: LINUX })), text); } finally { await r.cleanup(); }
  } finally { await s.cleanup(); }
});

test('a path with «..», or absolute, or with empty or «.» parts: refused', async () => {
  await refused([{ name: 'python/../../evil', data: exe }], LINUX, /\.\./);
  await refused([{ name: '../evil', data: exe }], LINUX, /\.\./);
  await refused([{ name: '/etc/evil', data: exe }], LINUX, /absolute/);
  await refused([{ name: 'python//x', data: exe }], LINUX, /empty|«\.»/);
  await refused([{ name: 'python/./x', data: exe }], LINUX, /empty|«\.»/);
});

test('a link that leads outside, absolute, or through another link: refused', { skip: !posix }, async () => {
  await refused([{ name: 'python/x', type: '2', linkname: '../../etc/passwd' }], LINUX, /outside/);
  await refused([{ name: 'python/x', type: '2', linkname: '/etc/passwd' }], LINUX, /outside|absolute/);
  // `u` is the root itself; `v` goes up through it: inside by its words, outside on disk.
  await refused([{ name: 'python/u', type: '2', linkname: '..' }, { name: 'python/v', type: '2', linkname: 'u/../..' }], LINUX, /through a link/);
  // The same through a link named in another case or another form of an accent, with Linux's rules
  // too: its package may be on a disk that joins them (a container's volume on a Mac's disk).
  await refused([{ name: 'python/d/U', type: '2', linkname: '..' }, { name: 'python/v', type: '2', linkname: 'd/u/../..' }], LINUX, /through a link/);
  await refused([{ name: 'python/d/u', type: '2', linkname: '..' }, { name: 'python/v', type: '2', linkname: 'd/U/../..' }], LINUX, /through a link/);
  await refused([{ name: 'python/d/cafe\u0301', type: '2', linkname: '..' }, { name: 'python/v', type: '2', linkname: 'd/caf\u00e9/../..' }], LINUX, /through a link/);
});

/** terminfo's own shape in Linux's package: folders `h` and `H`, `a` and `A`, and in `2` the links `2621a` and `2621A`. */
const TERMINFO: TarItem[] = [
  { name: 'python/t/h/hp2621', data: exe }, { name: 'python/t/H/hp2621A', data: osPy },
  { name: 'python/t/2/2621a', type: '2', linkname: '../h/hp2621' }, { name: 'python/t/2/2621A', type: '2', linkname: '../H/hp2621A' },
  { name: 'python/t/a/alias', type: '2', linkname: '../2/2621A' }, { name: 'python/t/A/alias', type: '2', linkname: '../2/2621a' },
];

test('links beside names that differ only in case, as Linux\'s terminfo has them: not taken for a way through a link', () => {
  assert.equal(linkThroughLink(TERMINFO.filter((i) => i.type === '2').map((i) => ({ parts: i.name.split('/'), target: i.linkname! }))), null);
  assert.deepEqual(linkThroughLink([{ parts: ['d', 'U'], target: '..' }, { parts: ['v'], target: 'd/u/../..' }]), ['v']);
});

test('a hard link, a device, a pipe or an extension header: refused', async () => {
  await refused([{ name: 'python/a', data: exe }, { name: 'python/b', type: '1', linkname: 'python/a' }], LINUX, /hard link/);
  await refused([{ name: 'python/dev', type: '3' }], LINUX, /type/);
  await refused([{ name: 'python/dev', type: '4' }], LINUX, /type/);
  await refused([{ name: 'python/fifo', type: '6' }], LINUX, /type/);
  await refused([{ name: 'PaxHeader', type: 'x', data: Buffer.from('30 path=../../evil\n') }, { name: 'python/a', data: exe }], LINUX, /type/);
  await refused([{ name: '././@LongLink', type: 'L', data: Buffer.from('python/a') }, { name: 'python/a', data: exe }], LINUX, /type/);
});

test('setuid, setgid, sticky and others\' writing are taken off', { skip: !posix }, async () => {
  const s = await setup([{ name: 'python/bin/x', data: exe, mode: 0o6777 }, { name: 'python/y', data: osPy, mode: 0o1666 }]);
  try {
    await extractTree(s.archive, s.dest, { ...limits, rules: LINUX });
    assert.equal((await stat(join(s.dest, 'python/bin/x'))).mode & 0o7777, 0o500);
    assert.equal((await stat(join(s.dest, 'python/y'))).mode & 0o7777, 0o400);
  } finally { await s.cleanup(); }
});

test('too many entries, or more bytes than allowed (also while inflating): refused', async () => {
  await refused(plainItems, LINUX, /entries/, { files: 3 });
  await refused([{ name: 'python/a', data: Buffer.alloc(5000) }], LINUX, /bytes|inflates/, { bytes: 1000 });
  // A small archive that inflates to endless zero blocks after its end: the inflating stops at the cap.
  const s = await setup([{ name: 'python/a', data: Buffer.alloc(10) }], Buffer.alloc(4 * 1024 * 1024));
  try { await assert.rejects(extractTree(s.archive, s.dest, { files: 10, bytes: 100, rules: LINUX }), /inflates/); } finally { await s.cleanup(); }
});

test('a path twice, a file over a folder, or a folder over a file: refused', async () => {
  await refused([{ name: 'python/a', data: exe }, { name: 'python/a', data: osPy }], LINUX, /twice/);
  await refused([{ name: 'python/a/b', data: exe }, { name: 'python/a', data: osPy }], LINUX, /twice/);
  await refused([{ name: 'python/a', data: exe }, { name: 'python/a/b', data: osPy }], LINUX, /not a folder/);
});

test('two paths that differ only in case or in the form of an accent: refused where the disk joins them (macOS, Windows)', async () => {
  await refused([{ name: 'python/Os.py', data: exe }, { name: 'python/os.py', data: osPy }], MAC, /twice/);
  await refused([{ name: 'python/Lib/a', data: exe }, { name: 'python/lib/b', data: osPy }], WINDOWS, /twice/);
  await refused([{ name: 'python/café', data: exe }, { name: 'python/café', data: osPy }], MAC, /twice/);
  // Linux keeps them apart, as python-build-standalone's own terminfo has them (only checked on a
  // disk that keeps them apart too: elsewhere the second is refused, created in exclusive).
  if (process.platform !== 'linux') return;
  const s = await setup([{ name: 'python/t/2621a', data: exe }, { name: 'python/t/2621A', data: osPy }]);
  try { assert.equal((await extractTree(s.archive, s.dest, { ...limits, rules: LINUX })).filter((e) => e.type === 'f').length, 2); } finally { await s.cleanup(); }
  // Links too, beside folders that differ only in case: none of them is a way through a link.
  const l = await setup(TERMINFO);
  try { assert.equal((await extractTree(l.archive, l.dest, { ...limits, rules: LINUX })).filter((e) => e.type === 'l').length, 4); } finally { await l.cleanup(); }
});

test('writing through a folder that is a link: refused, whatever the order', { skip: !posix }, async () => {
  await refused([{ name: 'python/sub/x', data: exe }, { name: 'python/l', type: '2', linkname: 'sub' }, { name: 'python/l/evil', data: osPy }], LINUX, /through a link/);
  // A link where the archive already put a folder.
  await refused([{ name: 'python/l/x', data: exe }, { name: 'python/l', type: '2', linkname: 'sub' }], LINUX, /twice/);
  // Through a link whose case differs, where the disk joins them.
  await refused([{ name: 'python/L', type: '2', linkname: 'sub' }, { name: 'python/l/evil', data: osPy }], MAC, /through a link/);
});

test('on Windows: a reserved name, «:», a backslash, a trailing dot or any link: refused', async () => {
  for (const name of ['python/CON', 'python/lib/nul.txt', 'python/Aux.py', 'python/com1', 'python/LPT9.log', 'python/lib/con/x']) {
    await refused([{ name, data: exe }], WINDOWS, /reserved/);
  }
  await refused([{ name: 'python/a:b', data: exe }], WINDOWS, /Windows/);
  await refused([{ name: 'python\\a', data: exe }], WINDOWS, /Windows/);
  await refused([{ name: 'python/a.', data: exe }], WINDOWS, /Windows/);
  await refused([{ name: 'python/x', type: '2', linkname: 'y' }], WINDOWS, /link/);
  // The same names elsewhere are plain names.
  const s = await setup([{ name: 'python/CON', data: exe }]);
  try { await extractTree(s.archive, s.dest, { ...limits, rules: LINUX }); } finally { await s.cleanup(); }
});

test('an archive cut short or not a tar.gz: refused, nothing left', async () => {
  const whole = tarGzOf(plainItems);
  for (const bytes of [whole.subarray(0, Math.floor(whole.length / 2)), Buffer.from('hello'), gzipSync(Buffer.alloc(1024))]) {
    const t = await tempDir();
    try {
      await writeFile(join(t.dir, 'p.tar.gz'), bytes);
      await assert.rejects(extractTree(join(t.dir, 'p.tar.gz'), join(t.dir, 'out'), { ...limits, rules: LINUX }), /archive/);
      assert.deepEqual(await readdir(t.dir), ['p.tar.gz']);
    } finally { await t.cleanup(); }
  }
});

test('a disk that fills up while it writes: the disk\'s error, nothing left', async () => {
  const s = await setup(plainItems);
  try {
    let writes = 0;
    const full: typeof open = (async (...a: Parameters<typeof open>) => {
      const fh = await open(...a);
      const write = fh.write.bind(fh);
      (fh as unknown as { write: unknown }).write = async (...w: unknown[]) => {
        if (++writes > 2) throw Object.assign(new Error('ENOSPC: no space left on device, write'), { code: 'ENOSPC' });
        return (write as (...x: unknown[]) => unknown)(...w);
      };
      return fh;
    }) as typeof open;
    await assert.rejects(extractTree(s.archive, s.dest, { ...limits, rules: LINUX, open: full }), /ENOSPC/);
    assert.deepEqual(await readdir(s.dir), ['p.tar.gz'], 'nothing left behind');
  } finally { await s.cleanup(); }
});

test('the place must be new: an existing folder is never written into', async () => {
  const s = await setup(goodItems);
  try {
    await writeFile(s.dest, 'someone\'s');
    await assert.rejects(extractTree(s.archive, s.dest, { ...limits, rules: LINUX }), /EEXIST/);
    assert.equal(await readFile(s.dest, 'utf8'), 'someone\'s', 'left as it was');
    assert.ok((await lstat(s.dest)).isFile());
  } finally { await s.cleanup(); }
});
