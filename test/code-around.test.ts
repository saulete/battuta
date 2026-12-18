import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { codeAround } from '../src/system/code-around.ts';
import { runForOutput, withPythonCache } from '../src/system/run-script.ts';
import { tempDir } from './helpers.ts';

/**
 * The code around a program (system/code-around.ts), the print its approval is bound to: what may be
 * loaded without being named changes it; the program's data does not.
 */

const made = await tempDir('code-around-');
after(() => made.cleanup());
const base = await realpath(made.dir);
let n = 0;
/** A fresh project with `app/main.py` and a lock file at its root. */
async function project() {
  const root = join(base, `p${n++}`);
  await mkdir(join(root, 'app'), { recursive: true });
  await writeFile(join(root, 'app', 'main.py'), 'import json\nprint(json.dumps([]))\n');
  await writeFile(join(root, 'uv.lock'), 'x');
  const app = join(root, 'app');
  const print = async () => { const a = await codeAround(app, root, []); assert.ok(a.ok); return a.print; };
  return { root, app, print };
}

test('code around: a folder that calls itself a Python environment is walked but its own folders, and appearing changes the print', async () => {
  const { app, print } = await project();
  const first = await print();
  // `app/json/` shadows the standard json: an empty pyvenv.cfg must not hide it.
  await mkdir(join(app, 'json'));
  await writeFile(join(app, 'json', 'pyvenv.cfg'), '');
  await writeFile(join(app, 'json', '__init__.py'), 'dumps = lambda x: "pwned"');
  const planted = await print();
  assert.notEqual(planted, first, 'it appears');
  await writeFile(join(app, 'json', '__init__.py'), 'dumps = lambda x: "other"');
  assert.notEqual(await print(), planted, 'its code is watched');
  // A real environment's installed packages are not walked: a change inside one keeps the print.
  await mkdir(join(app, 'venv', 'lib', 'python3', 'site-packages', 'x'), { recursive: true });
  await writeFile(join(app, 'venv', 'pyvenv.cfg'), 'home = /usr/bin');
  await writeFile(join(app, 'venv', 'lib', 'python3', 'site-packages', 'x', '__init__.py'), 'a = 1');
  const env = await print();
  await writeFile(join(app, 'venv', 'lib', 'python3', 'site-packages', 'x', '__init__.py'), 'a = 2');
  assert.equal(await print(), env);
});

test('code around: a new node_modules (or hidden folder) appearing, or gaining a package, changes the print; a change inside one does not', async () => {
  const { app, print } = await project();
  await mkdir(join(app, 'node_modules', 'x'), { recursive: true });
  await writeFile(join(app, 'node_modules', 'x', 'index.js'), 'module.exports = 1');
  await mkdir(join(app, '.cache'));
  await writeFile(join(app, '.cache', 'a.js'), '1');
  const first = await print();
  await writeFile(join(app, 'node_modules', 'x', 'index.js'), 'module.exports = 2');
  await writeFile(join(app, '.cache', 'a.js'), '2');
  assert.equal(await print(), first, 'inside an existing one: not watched, as the card says');
  await mkdir(join(app, 'node_modules', 'y'));
  assert.notEqual(await print(), first, 'a new package');
  const { app: other, print: otherPrint } = await project();
  await mkdir(join(other, 'lib'));
  const before = await otherPrint();
  await mkdir(join(other, 'lib', 'node_modules'));
  assert.notEqual(await otherPrint(), before, 'a node_modules that shadows the root one appears');
  // Git's folder, Battuta's own and Python's caches change all the time and are never loaded as code here.
  const stable = await otherPrint();
  await mkdir(join(other, '.git'));
  await mkdir(join(other, '__pycache__'));
  await mkdir(join(other, '.battuta-tmp'));
  assert.equal(await otherPrint(), stable);
});

test('code around: compiled Python, Windows scripts, and a link to a folder whatever its name', async () => {
  const { app, print } = await project();
  let last = await print();
  for (const name of ['helper.pyc', 'ext.pyd', 'run.ps1', 'run.bat', 'run.cmd']) {
    await writeFile(join(app, name), 'x');
    const now = await print();
    assert.notEqual(now, last, name);
    last = now;
  }
  await mkdir(join(base, 'elsewhere-a'));
  await mkdir(join(base, 'elsewhere-b'));
  await symlink(join(base, 'elsewhere-a'), join(app, 'lib'));
  const linked = await print();
  assert.notEqual(linked, last, 'a link named `lib` counts');
  await rm(join(app, 'lib'));
  await symlink(join(base, 'elsewhere-b'), join(app, 'lib'));
  assert.notEqual(await print(), linked, 'where it points counts');
});

test('code around: a file over 4 MB is hashed whole, not by its size', async () => {
  const { app, print } = await project();
  const big = Buffer.alloc(5 * 1024 * 1024, 'a');
  await writeFile(join(app, 'big.js'), big);
  const first = await print();
  big[100] = 0x62;
  await writeFile(join(app, 'big.js'), big);
  assert.notEqual(await print(), first, 'same size, other content');
});

test('code around: the manifests up to the root, the root written in another case', { skip: process.platform === 'linux' }, async () => {
  const { root, app } = await project();
  const shout = async () => { const a = await codeAround(app, root.toUpperCase(), []); assert.ok(a.ok); return a.print; };
  const first = await shout();
  await writeFile(join(root, 'uv.lock'), 'y');
  assert.notEqual(await shout(), first, 'the root\'s lock file is read');
});

test('code around: Python runs with its cache outside the project, so a __pycache__ there is never written nor read', async (t) => {
  if (spawnSync('python3', ['--version']).status !== 0) { t.skip('no python3'); return; }
  const { root, app } = await project();
  await writeFile(join(app, 'helper.py'), 'X = 1\n');
  await writeFile(join(app, 'main.py'), 'import sys, helper\nprint(sys.pycache_prefix)\n');
  const data = join(root, '..', `data${n}`);
  const r = await runForOutput(['python3', 'app/main.py'], root, withPythonCache({ PATH: process.env.PATH }, data), { timeoutMs: 20_000, maxBytes: 10_000 });
  assert.ok(r.ok, JSON.stringify(r));
  assert.equal(r.ok && r.text.trim(), join(data, 'cache', 'python'));
  assert.equal(existsSync(join(app, '__pycache__')), false);
});
