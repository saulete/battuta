import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, realpath, symlink, writeFile } from 'node:fs/promises';
import { join, win32 } from 'node:path';
import { firstTimeParentOf, type PlaceFacts } from '../src/system/paths.ts';
import { tempDir } from './helpers.ts';

// Where Mi Espacio and the demo go on a fresh install: `<home>/Battuta`, unless that folder is
// Battuta's own installation (a `git clone` into `~/battuta` on a disk that does not tell case
// apart) or a repository of its own; then `<home>/Battuta-workspace`. Anything else stays as it was.

/** Facts told by hand, for paths of another system. */
const facts = (o: { same?: [string, string]; top?: string | null }): PlaceFacts => ({
  sameFolder: (a, b) => !!o.same && a.toLowerCase() === o.same[0].toLowerCase() && b.toLowerCase() === o.same[1].toLowerCase(),
  repoTop: () => o.top ?? null,
  real: (p) => p,
});

test('Windows paths: the installation in C:\\Users\\Ana\\battuta and a repository there move it next door; a home that is a repository does not', () => {
  const home = 'C:\\Users\\Ana';
  const install = 'c:\\users\\ana\\battuta';
  assert.equal(firstTimeParentOf(home, install, facts({ same: ['C:\\Users\\Ana\\Battuta', install] }), win32), 'C:\\Users\\Ana\\Battuta-workspace');
  assert.equal(firstTimeParentOf(home, 'D:\\Battuta', facts({ top: 'C:\\Users\\Ana\\Battuta' }), win32), 'C:\\Users\\Ana\\Battuta-workspace');
  // The whole home is a repository (spelt in another case): the folder next door is in it too, so nothing changes.
  assert.equal(firstTimeParentOf(home, 'D:\\Battuta', facts({ top: 'c:\\users\\ana' }), win32), 'C:\\Users\\Ana\\Battuta');
  assert.equal(firstTimeParentOf(home, 'D:\\Battuta', facts({}), win32), 'C:\\Users\\Ana\\Battuta');
  // A name that only starts with «..» is still inside.
  assert.equal(firstTimeParentOf('C:\\..x', 'D:\\Battuta', facts({ top: 'C:\\..x' }), win32), 'C:\\..x\\Battuta');
});

/** A made-up home with Battuta cloned as `battuta`; `Battuta` is the same folder, by the disk's case or by a link. */
async function homeWithClone(): Promise<{ home: string; code: string; cleanup: () => Promise<void> }> {
  const t = await tempDir('battuta-place-');
  const home = join(await realpath(t.dir), 'home');
  const code = join(home, 'battuta');
  await mkdir(code, { recursive: true });
  execFileSync('git', ['init', '-q'], { cwd: code });
  if (!existsSync(join(home, 'Battuta'))) await symlink(code, join(home, 'Battuta'));
  return { home, code, cleanup: t.cleanup };
}

test('the clone in ~/battuta is ~/Battuta: Mi Espacio goes to ~/Battuta-workspace, whichever case the installation is spelt in', async () => {
  const { home, code, cleanup } = await homeWithClone();
  try {
    assert.equal(firstTimeParentOf(home, code), join(home, 'Battuta-workspace'));
    if (existsSync(join(home, 'BATTUTA'))) assert.equal(firstTimeParentOf(home, join(home, 'BATTUTA')), join(home, 'Battuta-workspace'));
  } finally { await cleanup(); }
});

test('a ~/Battuta that is a repository of its own, or a link into one, is not used; one with plain things in it is', async () => {
  const t = await tempDir('battuta-place-');
  const root = await realpath(t.dir);
  try {
    const install = join(root, 'elsewhere', 'battuta');
    await mkdir(install, { recursive: true });
    const repo = join(root, 'repo-home');
    await mkdir(join(repo, 'Battuta'), { recursive: true });
    execFileSync('git', ['init', '-q'], { cwd: join(repo, 'Battuta') });
    assert.equal(firstTimeParentOf(repo, install), join(repo, 'Battuta-workspace'));

    const linked = join(root, 'linked-home');
    const other = join(root, 'other-repo');
    await mkdir(join(other, 'docs'), { recursive: true });
    execFileSync('git', ['init', '-q'], { cwd: other });
    await mkdir(linked);
    await symlink(join(other, 'docs'), join(linked, 'Battuta'));
    assert.equal(firstTimeParentOf(linked, install), join(linked, 'Battuta-workspace'));

    const plain = join(root, 'plain-home');
    await mkdir(join(plain, 'Battuta'), { recursive: true });
    await writeFile(join(plain, 'Battuta', 'cosas.txt'), 'x');
    assert.equal(firstTimeParentOf(plain, install), join(plain, 'Battuta'));

    // Not there yet: as always.
    const fresh = join(root, 'fresh-home');
    await mkdir(fresh);
    assert.equal(firstTimeParentOf(fresh, install), join(fresh, 'Battuta'));

    // The home itself is a repository (dotfiles): the folder next door is in it too, nothing changes.
    const dotfiles = join(root, 'dotfiles-home');
    await mkdir(join(dotfiles, 'Battuta'), { recursive: true });
    execFileSync('git', ['init', '-q'], { cwd: dotfiles });
    assert.equal(firstTimeParentOf(dotfiles, install), join(dotfiles, 'Battuta'));
    // Also with a ~/Battuta-workspace that is a link out of it: never chosen, it would be refused.
    await mkdir(join(root, 'outside'));
    await symlink(join(root, 'outside'), join(dotfiles, 'Battuta-workspace'));
    assert.equal(firstTimeParentOf(dotfiles, install), join(dotfiles, 'Battuta'));
  } finally { await t.cleanup(); }
});
