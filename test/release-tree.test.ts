import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chmod, mkdir, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { treeHash, treeOf, type TreeEntry } from '../src/system/release-tree.ts';
import { tempDir } from './helpers.ts';

const skip = process.platform === 'win32' ? 'versions are unpacked on macOS and Linux' : false;

test('the tree hash names every entry: its kind, path, content or link; not its mode', () => {
  const base: TreeEntry[] = [
    { type: 'dir', path: 'app' },
    { type: 'file', path: 'app/a.ts', sha256: 'a'.repeat(64) },
    { type: 'link', path: 'app/l', link: 'a.ts' },
  ];
  const h = treeHash(base);
  assert.match(h, /^[0-9a-f]{64}$/);
  // Order does not matter: entries are sorted.
  assert.equal(treeHash([...base].reverse()), h);
  // Anything else does.
  assert.notEqual(treeHash([base[0]!, { ...base[1]!, sha256: 'b'.repeat(64) }, base[2]!]), h);
  assert.notEqual(treeHash([base[0]!, base[1]!, { ...base[2]!, link: 'b.ts' }]), h);
  assert.notEqual(treeHash([base[0]!, base[1]!]), h);
  assert.notEqual(treeHash([...base, { type: 'file', path: 'app/extra', sha256: 'a'.repeat(64) }]), h);
  // A name that could forge a line is refused, and so are two names that are one in NFC.
  assert.throws(() => treeHash([{ type: 'dir', path: 'a\nf\tx' }]), /name/);
  assert.throws(() => treeHash([{ type: 'dir', path: 'canción' }, { type: 'dir', path: 'canción' }]), /same name/);
});

test('names in either Unicode form give the same hash (macOS tar writes them decomposed)', () => {
  const nfc = 'app/canción.txt';
  const nfd = 'app/canción.txt';
  assert.notEqual(nfc, nfd);
  assert.equal(treeHash([{ type: 'file', path: nfc, sha256: 'a'.repeat(64) }]), treeHash([{ type: 'file', path: nfd, sha256: 'a'.repeat(64) }]));
});

test('treeOf reads a folder without following links; Finder\'s leftovers and what is skipped are left out; modes do not count', { skip }, async () => {
  const { dir, cleanup } = await tempDir();
  try {
    await mkdir(join(dir, 'app', 'src'), { recursive: true });
    await writeFile(join(dir, 'VERSION'), '0.3.1\n');
    await writeFile(join(dir, 'app', 'src', 'main.ts'), 'main');
    await writeFile(join(dir, 'app', 'run'), '#!/bin/sh\n');
    await symlink('src/main.ts', join(dir, 'app', 'link'));
    await writeFile(join(dir, 'release.json'), '{}');
    const skipKept = { skip: (rel: string) => rel === 'release.json' };
    const entries = await treeOf(dir, skipKept);
    assert.deepEqual(entries.map((e) => `${e.type} ${e.path}${e.link ? ` -> ${e.link}` : ''}`).sort(), [
      'dir app', 'dir app/src', 'file VERSION', 'file app/run', 'file app/src/main.ts', 'link app/link -> src/main.ts',
    ]);
    const before = treeHash(entries);
    // Looking at the folder in the Finder, or a terminal making a helper executable, changes nothing.
    await writeFile(join(dir, '.DS_Store'), 'finder');
    await writeFile(join(dir, 'app', '._run'), 'finder');
    await chmod(join(dir, 'app', 'run'), 0o755);
    assert.equal(treeHash(await treeOf(dir, skipKept)), before);
    await writeFile(join(dir, 'app', 'src', 'main.ts'), 'changed');
    assert.notEqual(treeHash(await treeOf(dir, skipKept)), before);
  } finally { await cleanup(); }
});
