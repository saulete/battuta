import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, symlink, realpath, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { uniqueFolders, realSpellingNow, canonical } from '../src/system/fsinfo.ts';
import { tempDir } from './helpers.ts';

/** A path blocked by a file is not a missing name: strictly resolved, it is an error, not a path to trust. */
test('realSpellingNow in strict mode fails on ENOTDIR; lenient, it keeps what it could not resolve', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const blocked = join(dir, 'blocker', 'data');
    await writeFile(join(dir, 'blocker'), 'x\n');
    const real = await realpath(dir);
    // A file on the way (Windows answers ENOENT for that path): still a blocked path, not a missing name.
    await assert.rejects(realSpellingNow(blocked, { strict: true }), { code: 'ENOTDIR' });
    assert.equal(await realSpellingNow(blocked), join(real, 'blocker', 'data'));
    // A missing name is still walked up to the nearest existing ancestor.
    assert.equal(await realSpellingNow(join(dir, 'gone', 'deeper'), { strict: true }), join(real, 'gone', 'deeper'));
  } finally { await cleanup(); }
});

test('canonical does not remember a path that was not there', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const real = join(dir, 'real');
    await mkdir(real);
    const link = join(dir, 'link');
    // Not there yet: resolved as given, and not kept as the answer.
    assert.equal(canonical(link), link);
    await symlink(real, link, process.platform === 'win32' ? 'junction' : 'dir');
    // `canonical` and `realpathSync` spell a Windows path the same way; the async realpath may not.
    assert.equal(canonical(link), canonical(real));
  } finally { await cleanup(); }
});

test('one folder written two ways (through a link and by its real path) counts once, the first spelling kept', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const real = join(await realpath(dir), 'repo');
    const other = join(await realpath(dir), 'other');
    await mkdir(real);
    await mkdir(other);
    const link = join(dir, 'link-to-repo');
    await symlink(real, link, process.platform === 'win32' ? 'junction' : 'dir');
    assert.deepEqual(uniqueFolders([link, real, other, `${real}/`, other]), [link, other]);
    assert.deepEqual(uniqueFolders([join(dir, 'gone'), join(dir, 'gone')]), [join(dir, 'gone')], 'a missing folder still counts once');
  } finally { await cleanup(); }
});
