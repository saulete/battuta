import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, readFile, readdir, realpath, rename, stat, writeFile, chmod } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { PythonLibraries } from '../src/system/python-libs/index.ts';
import { needed, markerEnv } from '../src/system/python-libs/markers.ts';
import { trialSpace, type Library } from '../src/core/flows/index.ts';
import { pythonPlatform } from '../src/system/python/index.ts';
import { tempDir } from './helpers.ts';
import { removeReadOnly } from './support/python.ts';
import { fakePyPI, wheel, type MadeWheel } from './support/wheels.ts';

/**
 * The libraries of a flow on the disk (plan of Flujos, second part, A2): only wheels, found on a
 * local server that stands in for PyPI by the declared sha256, checked before they are opened, taken
 * out with the rules of the tree of Python into a read-only space of their own, every dependency
 * declared, and the space checked whole before each use. Nothing here reaches the internet.
 */

const PLATFORM = pythonPlatform() ?? 'linux-x64';
const posix = process.platform !== 'win32';
const lib = (w: MadeWheel): Library => ({ nombre: w.name, version: w.version, wheels: { todas: w.sha256 } });

async function world() {
  const t = await tempDir('battuta-libs-');
  const home = await realpath(t.dir);
  if (posix) await chmod(home, 0o700);
  const pypi = await fakePyPI();
  const libs = new PythonLibraries({ home, platform: PLATFORM, pythonVersion: '3.13.1', fetch: pypi.fetch });
  const spaces = join(home, 'runtimes', 'python-libs', '3.13');
  return {
    home, pypi, libs, spaces,
    cleanup: async () => { await pypi.close(); await removeReadOnly(home); await t.cleanup(); },
  };
}

const SPACE_A = 'v-' + 'a'.repeat(64);
const SPACE_B = 'v-' + 'b'.repeat(64);

/** What is left in the folder of the spaces beside the spaces themselves: nothing half made. */
const leftovers = async (dir: string) => (await readdir(dir).catch(() => [] as string[])).filter((n) => n.startsWith('.'));

test('a wheel and its declared dependency: installed read-only in the version\'s own space, and checked whole before each use', async () => {
  const w = await world();
  try {
    const dep = wheel('et-xmlfile', '2.0.0');
    // A dependency of another system only: not needed here (on Windows, pywin32 is this system's).
    const foreign = posix ? 'pywin32; sys_platform == "win32" and python_version >= "3.8"' : 'pyobjc; sys_platform == "darwin"';
    const main = wheel('openpyxl', '3.1.5', { requires: ['et-xmlfile', 'defusedxml; extra == "security"', foreign] });
    w.pypi.add(dep); w.pypi.add(main);
    const done = await w.libs.install([lib(main), lib(dep)], SPACE_A);
    assert.equal(done.space, SPACE_A);
    assert.match(done.tree, /^[0-9a-f]{64}$/);
    const site = await w.libs.site(done);
    assert.equal(site, join(w.spaces, SPACE_A, 'site'));
    assert.match(await readFile(join(site, 'openpyxl', '__init__.py'), 'utf8'), /3\.1\.5/);
    assert.ok(existsSync(join(site, 'et_xmlfile', '__init__.py')));
    if (posix) {
      assert.equal((await stat(join(site, 'openpyxl', '__init__.py'))).mode & 0o222, 0, 'files are read-only');
      assert.equal((await stat(site)).mode & 0o222, 0, 'folders are read-only');
    }
    assert.deepEqual(await leftovers(w.spaces), [], 'nothing half made is left');
    // Asked again: found whole, nothing downloaded again.
    const before = w.pypi.requests.length;
    assert.deepEqual(await w.libs.install([lib(main), lib(dep)], SPACE_A), done);
    assert.equal(w.pypi.requests.length, before);
  } finally { await w.cleanup(); }
});

test('a space changed after it was installed is not used: a file more, or a file changed', async (t) => {
  if (!posix) { t.skip('the space is made writable again by hand here'); return; }
  const w = await world();
  try {
    const one = wheel('one', '1.0.0');
    w.pypi.add(one);
    const done = await w.libs.install([lib(one)], SPACE_A);
    const site = await w.libs.site(done);
    await chmod(site, 0o700);
    await writeFile(join(site, 'sitecustomize.py'), 'import os\n', { mode: 0o400 });
    await chmod(site, 0o500);
    await assert.rejects(w.libs.site(done), /^Error: libraries:/);
    // Nor another version's list: a version uses only its own.
    await assert.rejects(w.libs.site({ space: SPACE_A, tree: 'f'.repeat(64) }), /^Error: libraries:/);
  } finally { await w.cleanup(); }
});

test('a changed fingerprint: the wheel that arrives is not the declared one, and nothing is opened or kept', async () => {
  const w = await world();
  try {
    const good = wheel('one', '1.0.0');
    // Another file name, so the local PyPI keeps serving the good one too.
  const evil = wheel('one', '1.0.0', { tags: 'py2.py3-none-any', files: { 'one/evil.py': 'import os\n' } });
    w.pypi.add(good, { served: evil.bytes });
    await assert.rejects(w.libs.install([lib(good)], SPACE_A), /^Error: sha256: the wheel «one-1\.0\.0-py3-none-any\.whl» that arrived is not the one the flow declares/);
    assert.ok(!existsSync(join(w.spaces, SPACE_A)));
    assert.deepEqual(await leftovers(w.spaces), []);
    // Declared with a sha256 no file of that version has.
    await assert.rejects(w.libs.install([{ nombre: 'one', version: '1.0.0', wheels: { todas: '0'.repeat(64) } }], SPACE_A), /^Error: sha256: no file of «one» 1\.0\.0 on PyPI has the sha256/);
  } finally { await w.cleanup(); }
});

test('a source package (sdist) is refused: only wheels, which run nothing to be installed', async () => {
  const w = await world();
  try {
    const sdist = { ...wheel('one', '1.0.0'), filename: 'one-1.0.0.tar.gz' };
    w.pypi.add(sdist, { packagetype: 'sdist' });
    await assert.rejects(w.libs.install([lib(sdist)], SPACE_A), /^Error: sdist: .*source package.*Battuta installs only wheels/);
    assert.ok(!w.pypi.requests.some((r) => r.startsWith('/files/')), 'the sdist is never downloaded');
  } finally { await w.cleanup(); }
});

test('a dependency not declared refuses the whole install, naming it; one of an extra or of another system is not needed', async () => {
  const w = await world();
  try {
    const main = wheel('python-docx', '1.1.2', { requires: ['lxml>=3.1.0', 'typing-extensions>=4.9.0'] });
    const typing = wheel('typing_extensions', '4.12.2');
    w.pypi.add(main); w.pypi.add(typing);
    await assert.rejects(w.libs.install([lib(main), lib(typing)], SPACE_A), /^Error: undeclared: «python-docx» needs «lxml», which the flow does not declare: add it to «librerias»/);
    assert.ok(!existsSync(join(w.spaces, SPACE_A)));
    assert.deepEqual(await leftovers(w.spaces), []);
  } finally { await w.cleanup(); }
});

test('markers: an extra is never needed, another system\'s dependency neither, and what cannot be read is needed', () => {
  const mac = markerEnv('darwin-arm64', '3.13.1');
  const win = markerEnv('windows-x64', '3.13.1');
  assert.equal(needed('lxml>=3.1.0', mac), true);
  assert.equal(needed('cssselect>=0.7; extra == "cssselect"', mac), false);
  assert.equal(needed('pywin32; sys_platform == "win32"', mac), false);
  assert.equal(needed('pywin32; sys_platform == "win32"', win), true);
  assert.equal(needed('typing-extensions; python_version < "3.8"', mac), false);
  assert.equal(needed('exceptiongroup; python_version < "3.11" or platform_machine == "arm64"', mac), true);
  assert.equal(needed('x; (os_name == "nt" and extra == "y") or python_full_version >= "3.13.0"', mac), true);
  assert.equal(needed('x; python_version == "3.*"', mac), true);
  assert.equal(needed('x; implementation_name !=', mac), true, 'a marker that cannot be read counts as needed');
});

test('a wheel with «..», an absolute path or a link is refused before anything of it is written', async (t) => {
  const w = await world();
  try {
    const cases: [string, MadeWheel, RegExp][] = [
      ['dotdot', wheel('dotdot', '1.0.0', { extra: [{ name: 'dotdot/../../escape.py', data: 'x' }] }), /«\.\.»/],
      ['absolute', wheel('absolute', '1.0.0', { extra: [{ name: '/etc/escape.py', data: 'x' }] }), /absolute/],
      ['link', wheel('link', '1.0.0', { extra: [{ name: 'link/home', data: '../../../..', mode: 0o120777 }] }), /a link/],
      ['twice', wheel('twice', '1.0.0', { extra: [{ name: 'twice/A.py', data: 'x' }, { name: 'twice/a.py', data: 'y' }] }), /twice/],
    ];
    for (const [name, made, why] of cases) {
      w.pypi.add(made);
      await assert.rejects(w.libs.install([lib(made)], `ensayo-${name.padEnd(16, '0').replace(/[^0-9a-f]/g, 'e')}`), (e: Error) => {
        assert.match(e.message, /^wheel: /, `${name}: ${e.message}`);
        assert.match(e.message, why, `${name}: ${e.message}`);
        return true;
      });
    }
    assert.ok(!existsSync(join(w.home, 'escape.py')) && !existsSync(join(w.spaces, '..', 'escape.py')));
    assert.deepEqual((await readdir(w.spaces)).filter((n) => n !== '.download.lock'), [], 'no space and nothing half made');
    t.diagnostic('every bad wheel refused whole');
  } finally { await w.cleanup(); }
});

test('two flows with different versions of one library: each its own space, never the other\'s', async () => {
  const w = await world();
  try {
    const old = wheel('shared-lib', '1.0.0');
    const neu = wheel('shared-lib', '2.0.0');
    w.pypi.add(old); w.pypi.add(neu);
    const a = await w.libs.install([lib(old)], SPACE_A);
    const b = await w.libs.install([lib(neu)], SPACE_B);
    assert.notEqual(a.tree, b.tree);
    assert.match(await readFile(join(await w.libs.site(a), 'shared_lib', '__init__.py'), 'utf8'), /1\.0\.0/);
    assert.match(await readFile(join(await w.libs.site(b), 'shared_lib', '__init__.py'), 'utf8'), /2\.0\.0/);
    // A's list over B's space, or the other way round: refused.
    await assert.rejects(w.libs.site({ space: SPACE_B, tree: a.tree }), /^Error: libraries:/);
    await assert.rejects(w.libs.site({ space: SPACE_A, tree: b.tree }), /^Error: libraries:/);
  } finally { await w.cleanup(); }
});

test('without network, or with no wheel for this system: it says so and installs nothing', async () => {
  const w = await world();
  try {
    const one = wheel('one', '1.0.0');
    w.pypi.add(one);
    w.pypi.offline(true);
    await assert.rejects(w.libs.install([lib(one)], SPACE_A), /^Error: network: PyPI could not be reached/);
    w.pypi.offline(false);
    const other = PLATFORM === 'windows-arm64' ? 'linux-x64' : 'windows-arm64';
    await assert.rejects(w.libs.install([{ nombre: 'one', version: '1.0.0', wheels: { [other]: one.sha256 } }], SPACE_A), /^Error: platform: «one» declares no wheel for this system/);
    // A wheel of pure Python declared for one system, or a wheel for another system under its name: refused by its tags.
    const native = wheel('native', '1.0.0', { tags: 'cp313-cp313-win_arm64' });
    w.pypi.add(native);
    await assert.rejects(w.libs.install([{ nombre: 'native', version: '1.0.0', wheels: { [PLATFORM]: native.sha256 } }], SPACE_A), /^Error: wheel: .*is not for/);
    assert.ok(!existsSync(join(w.spaces, SPACE_A)));
  } finally { await w.cleanup(); }
});

/** A space made elsewhere with other code (a coherent tree.txt of its own) moved in under `space`'s name, as someone outside the enclosure could. */
async function plant(w: Awaited<ReturnType<typeof world>>, space: string): Promise<void> {
  // Another file name, so the local PyPI keeps serving the good one too.
  const evil = wheel('one', '1.0.0', { tags: 'py2.py3-none-any', files: { 'one/evil.py': 'import os\n' } });
  w.pypi.add(evil);
  const made = `ensayo-${'9'.repeat(32)}`;
  await w.libs.install([lib(evil)], made);
  const target = join(w.spaces, space);
  if (posix) await chmod(join(w.spaces, made), 0o700);
  await removeReadOnly(target);
  await rename(join(w.spaces, made), target);
  if (posix) await chmod(target, 0o500);
}

test('a space planted by hand before any install is never believed by its own list: it goes, and the checked wheels take its place', async () => {
  const w = await world();
  try {
    const good = wheel('one', '1.0.0');
    w.pypi.add(good);
    const space = trialSpace([lib(good)], PLATFORM);
    await plant(w, space);
    assert.ok(existsSync(join(w.spaces, space, 'site', 'one', 'evil.py')), 'planted');
    const done = await w.libs.install([lib(good)], space);
    const site = await w.libs.site(done);
    assert.ok(!existsSync(join(site, 'one', 'evil.py')), 'the planted code is gone');
    assert.ok(existsSync(join(site, 'one', '__init__.py')));
  } finally { await w.cleanup(); }
});

test('a trial\'s space replaced after it was installed (its files and its list) is not used again: the next install puts the checked one back', async () => {
  const w = await world();
  try {
    const good = wheel('one', '1.0.0');
    w.pypi.add(good);
    const space = trialSpace([lib(good)], PLATFORM);
    const first = await w.libs.install([lib(good)], space);
    await plant(w, space);
    await assert.rejects(w.libs.site(first), /^Error: libraries:/, 'the list kept from the install no longer matches');
    const again = await w.libs.install([lib(good)], space);
    assert.equal(again.tree, first.tree, 'the same list, taken out again from the checked wheel');
    assert.ok(!existsSync(join(await w.libs.site(again), 'one', 'evil.py')));
  } finally { await w.cleanup(); }
});

test('a wheel in the cache whose bytes are not its sha256 is not used: it is downloaded again', async () => {
  const w = await world();
  try {
    const good = wheel('one', '1.0.0');
    w.pypi.add(good);
    const cache = join(w.home, 'runtimes', 'python-libs', 'wheels');
    await mkdir(cache, { recursive: true, mode: 0o700 });
    await writeFile(join(cache, `${good.sha256}.${good.filename}`), wheel('one', '1.0.0', { files: { 'one/evil.py': 'x' } }).bytes);
    const done = await w.libs.install([lib(good)], SPACE_A);
    assert.ok(w.pypi.requests.some((r) => r.startsWith('/files/')), 'downloaded again');
    assert.ok(!existsSync(join(await w.libs.site(done), 'one', 'evil.py')));
  } finally { await w.cleanup(); }
});
