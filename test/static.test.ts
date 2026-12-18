import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, writeFile, symlink } from 'node:fs/promises';
import { join } from 'node:path';
import { createStaticReader } from '../src/system/static.ts';
import { tempDir } from './helpers.ts';

test('serves files inside the root with their type, nothing outside', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const root = join(dir, 'dist');
    await mkdir(root);
    await writeFile(join(root, 'app.js'), 'x');
    await writeFile(join(root, 'app.css'), 'y');
    await writeFile(join(dir, 'secret.json'), 'no');
    await mkdir(join(root, 'sub'));
    const read = createStaticReader(root);
    const js = await read('app.js');
    assert.equal(js?.type, 'text/javascript; charset=utf-8');
    assert.equal(js?.body.toString(), 'x');
    assert.equal((await read('app.css'))?.type, 'text/css; charset=utf-8');
    // Allowed extensions on purpose, so only the containment check can refuse them.
    for (const bad of ['../secret.json', '/etc/hosts.json', '..%2fsecret.json', 'nope.js', '', 'sub/../../secret.json', 'sub', 'a\0.js']) {
      assert.equal(await read(bad), null, bad);
    }
    if (process.platform !== 'win32') {
      await symlink(join(dir, 'secret.json'), join(root, 'link.json'));
      assert.equal(await read('link.json'), null, 'symlink escaping the root');
    }
  } finally { await cleanup(); }
});

test('the page version follows the bundle, so a deploy is not served from a cache', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const root = join(dir, 'dist');
    await mkdir(root);
    await writeFile(join(root, 'app.js'), 'first');
    await writeFile(join(root, 'app.css'), 'styles');
    const first = await createStaticReader(root).version!();
    assert.match(first, /^[A-Za-z0-9_-]{12}$/);
    // The same files, another reader: the same version; a changed bundle: another one.
    assert.equal(await createStaticReader(root).version!(), first);
    await writeFile(join(root, 'app.js'), 'second');
    assert.notEqual(await createStaticReader(root).version!(), first);
    // No bundle (an older page): no query, and the page still works.
    assert.equal(await createStaticReader(join(dir, 'empty')).version!(), '');
  } finally { await cleanup(); }
});
