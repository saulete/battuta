import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chmod, lstat, lutimes, mkdir, readdir, stat, symlink, utimes, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { sweepOldEntries, TEMP_DAYS } from '../src/system/temp-sweep.ts';
import { removeTree } from '../src/system/python/extract-tree.ts';
import { opencodeTmpDir } from '../src/core/opencode-launch.ts';
import { tempDir } from './helpers.ts';

const DAY = 24 * 60 * 60_000;
const NOW = Date.now();
/** Sets a path's times `days` ago, the link itself and never what it points to. */
const age = (path: string, days: number) => utimes(path, new Date(NOW - days * DAY), new Date(NOW - days * DAY));
const exists = (path: string) => lstat(path).then(() => true, () => false);

test('the temporary folder keeps three days', () => {
  assert.equal(TEMP_DAYS, 3);
});

test('an entry older than three days goes; one of today and an old folder with a file of today stay', async () => {
  const t = await tempDir();
  try {
    await writeFile(join(t.dir, 'old.txt'), 'x');
    await age(join(t.dir, 'old.txt'), 4);
    await writeFile(join(t.dir, 'new.txt'), 'x');
    await mkdir(join(t.dir, 'old-dir', 'deep'), { recursive: true });
    await writeFile(join(t.dir, 'old-dir', 'deep', 'f'), 'x');
    await age(join(t.dir, 'old-dir', 'deep', 'f'), 5);
    await age(join(t.dir, 'old-dir', 'deep'), 5);
    await age(join(t.dir, 'old-dir'), 5);
    await mkdir(join(t.dir, 'used', 'deep'), { recursive: true });
    await writeFile(join(t.dir, 'used', 'deep', 'today'), 'x');
    await age(join(t.dir, 'used', 'deep'), 6);
    await age(join(t.dir, 'used'), 6);

    const gone = await sweepOldEntries(t.dir, { now: NOW });

    assert.equal(gone, 2);
    assert.deepEqual((await readdir(t.dir)).sort(), ['new.txt', 'used']);
    assert.ok(await exists(join(t.dir, 'used', 'deep', 'today')));
  } finally { await t.cleanup(); }
});

test('a link inside that points outside: the link goes, never what it points to', async (ctx) => {
  const t = await tempDir();
  const out = await tempDir();
  try {
    const tmp = join(t.dir, 'tmp');
    await mkdir(join(tmp, 'old-dir'), { recursive: true });
    await mkdir(join(out.dir, 'keep'));
    await writeFile(join(out.dir, 'keep', 'file'), 'mine');
    await age(join(out.dir, 'keep', 'file'), 30);
    await age(join(out.dir, 'keep'), 30);
    try {
      await symlink(join(out.dir, 'keep'), join(tmp, 'old-dir', 'link'), 'junction');
      await symlink(join(out.dir, 'keep'), join(tmp, 'top-link'), 'junction');
    } catch { ctx.skip('links cannot be made here'); return; }
    // What the link points to is old, and so is everything in the folder: the link's own time counts.
    try {
      for (const l of [join(tmp, 'old-dir', 'link'), join(tmp, 'top-link')]) await lutimes(l, new Date(NOW - 10 * DAY), new Date(NOW - 10 * DAY));
    } catch { ctx.skip("a link's own time cannot be set here"); return; }
    await age(join(tmp, 'old-dir'), 10);

    await sweepOldEntries(tmp, { now: NOW });

    assert.equal(await exists(join(tmp, 'old-dir')), false);
    assert.equal(await exists(join(tmp, 'top-link')), false);
    assert.equal((await stat(join(out.dir, 'keep', 'file'))).isFile(), true, 'what the link pointed to is still there');
  } finally { await t.cleanup(); await out.cleanup(); }
});

test('a temporary folder that is a link is not swept at all', async (ctx) => {
  const t = await tempDir();
  try {
    await mkdir(join(t.dir, 'real'));
    await writeFile(join(t.dir, 'real', 'old'), 'x');
    await age(join(t.dir, 'real', 'old'), 10);
    try { await symlink(join(t.dir, 'real'), join(t.dir, 'tmp'), 'junction'); } catch { ctx.skip('links cannot be made here'); return; }
    assert.equal(await sweepOldEntries(join(t.dir, 'tmp'), { now: NOW }), 0);
    assert.ok(await exists(join(t.dir, 'real', 'old')));
  } finally { await t.cleanup(); }
});

test('an old tree with read-only folders, as the Python of the tests leaves it, goes whole; one of today keeps its permissions', async (ctx) => {
  if (process.platform === 'win32') { ctx.skip('no POSIX bits here'); return; }
  const t = await tempDir();
  const out = await tempDir();
  const tree = async (name: string, days: number): Promise<string> => {
    const top = join(t.dir, name);
    const inner = join(top, 'tree', 'python');
    await mkdir(inner, { recursive: true });
    await writeFile(join(inner, 'f'), 'x', { mode: 0o400 });
    await symlink(out.dir, join(inner, 'link'));
    await lutimes(join(inner, 'link'), new Date(NOW - days * DAY), new Date(NOW - days * DAY));
    for (const p of [join(inner, 'f'), inner, join(top, 'tree'), top]) await age(p, days);
    await chmod(inner, 0o500);
    await chmod(join(top, 'tree'), 0o500);
    return top;
  };
  try {
    await writeFile(join(out.dir, 'mine'), 'x');
    await chmod(out.dir, 0o500);
    await tree('old', 10);
    const today = await tree('today', 0);

    assert.equal(await sweepOldEntries(t.dir, { now: NOW }), 1);

    assert.deepEqual(await readdir(t.dir), ['today']);
    assert.equal((await stat(join(today, 'tree'))).mode & 0o777, 0o500, 'what stays is not touched');
    assert.equal((await stat(out.dir)).mode & 0o777, 0o500, 'nor what a link inside points to');
    assert.ok(await exists(join(out.dir, 'mine')));
  } finally {
    await chmod(out.dir, 0o700);
    await removeTree(t.dir);
    await t.cleanup();
    await out.cleanup();
  }
});

test('an entry that cannot be removed does not stop the others, and nothing throws', async (ctx) => {
  // Windows has no POSIX bits, and root removes anything: chmod cannot hold a folder there.
  if (process.platform === 'win32' || process.getuid?.() === 0) { ctx.skip('chmod cannot hold a folder here'); return; }
  const t = await tempDir();
  const locked = join(t.dir, 'locked');
  try {
    await mkdir(join(locked, 'inner'), { recursive: true });
    await writeFile(join(locked, 'inner', 'f'), 'x');
    await age(join(locked, 'inner', 'f'), 10);
    await age(join(locked, 'inner'), 10);
    await chmod(join(locked, 'inner'), 0o000);
    await age(locked, 10);
    for (const n of ['a', 'b', 'z']) { await writeFile(join(t.dir, n), 'x'); await age(join(t.dir, n), 10); }

    const gone = await sweepOldEntries(t.dir, { now: NOW });

    assert.equal(gone, 3);
    assert.deepEqual(await readdir(t.dir), ['locked']);
  } finally {
    await chmod(join(locked, 'inner'), 0o700).catch(() => {});
    await t.cleanup();
  }
});

test('a folder that is not there sweeps nothing', async () => {
  const t = await tempDir();
  try {
    assert.equal(await sweepOldEntries(join(t.dir, 'missing'), { now: NOW }), 0);
  } finally { await t.cleanup(); }
});

test("each person's OpenCode temporary folder is swept: their own, inside their data folder", async () => {
  const t = await tempDir();
  try {
    const people = [join(t.dir, 'people', 'ana'), join(t.dir, 'people', 'bo')];
    for (const home of people) {
      const tmp = opencodeTmpDir(home);
      assert.equal(tmp, join(home, 'assistants', 'opencode', 'tmp'));
      await mkdir(join(tmp, 'battuta-axe-chrome-x'), { recursive: true });
      await age(join(tmp, 'battuta-axe-chrome-x'), 7);
      await writeFile(join(tmp, 'fresh'), 'x');
    }
    for (const home of people) await sweepOldEntries(opencodeTmpDir(home), { now: NOW });
    for (const home of people) assert.deepEqual(await readdir(opencodeTmpDir(home)), ['fresh']);
  } finally { await t.cleanup(); }
});
