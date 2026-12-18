import { strict as assert } from 'node:assert';
import { mkdir, mkdtemp, realpath, rm, stat } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { isAbsolute, join, relative } from 'node:path';
import { test } from 'node:test';
import { tempBase, tempDir } from './helpers.ts';

const inside = (child: string, parent: string) => { const r = relative(parent, child); return r === '' || (!r.startsWith('..') && !isAbsolute(r)); };

// A temporary folder inside the home (a session launched from Battuta leaves TMPDIR under
// ~/.battuta) is refused by the app under test, so test folders are made elsewhere.
test('test folders are never made inside the home, even when the system temporary folder is there', async () => {
  const root = await mkdtemp(join(tmpdir(), 'battuta-tempbase-'));
  try {
    const home = join(root, 'home');
    const homeTmp = join(home, '.battuta', 'assistants', 'opencode', 'tmp');
    const anywhere = join(home, 'tmp-anywhere');
    const outside = join(root, 'outside');
    await mkdir(homeTmp, { recursive: true });
    await mkdir(anywhere, { recursive: true });
    await mkdir(outside, { recursive: true });
    assert.equal(await tempBase({ candidates: [homeTmp, outside], home }), outside);
    assert.equal(await tempBase({ candidates: [anywhere, outside], home }), outside, 'any folder in the home, not only ~/.battuta');
    assert.equal(await tempBase({ candidates: [join(root, 'missing'), outside], home }), outside, 'a candidate that does not exist is skipped');
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('tempDir() makes its folder outside the home', { skip: process.platform === 'win32' && 'the system temporary folder is inside the home on Windows' }, async () => {
  const { dir, cleanup } = await tempDir();
  try { assert.ok(!inside(await realpath(dir), await realpath(homedir())), `${dir} is inside the home`); } finally { await cleanup(); }
});

// On macOS a folder made under /tmp takes the group of /tmp (wheel), not the process's, and
// the test launcher declares the process's group: the agent folder check refuses it.
test('tempDir() makes folders with the group of the process', { skip: process.platform === 'win32' && 'no POSIX groups on Windows' }, async () => {
  const { dir, cleanup } = await tempDir();
  try { assert.equal((await stat(dir)).gid, process.getgid!()); } finally { await cleanup(); }
});

test('a temporary folder whose new folders take another group is skipped', { skip: process.platform !== 'darwin' && 'only macOS gives /tmp folders the group of /tmp' }, async () => {
  const probe = await mkdtemp('/tmp/battuta-probe-');
  const gid = (await stat(probe)).gid;
  await rm(probe, { recursive: true, force: true });
  if (gid === process.getgid!()) return;
  const root = await mkdtemp(join(tmpdir(), 'battuta-tempbase-'));
  try {
    const outside = join(root, 'outside');
    await mkdir(outside);
    assert.equal(await tempBase({ candidates: ['/tmp', outside], home: join(root, 'home') }), outside);
  } finally { await rm(root, { recursive: true, force: true }); }
});
