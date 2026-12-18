import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { ConnectedFolders } from '../src/core/connected-folders.ts';
import { tempDir } from './helpers.ts';

test('connections are added, listed, persisted and removed', async () => {
  const t = await tempDir();
  try {
    const store = new ConnectedFolders(t.dir);
    await store.load();
    const a = await store.add({ name: 'Clientes', remote: 'gdrive:Clientes' });
    assert.equal(a.name, 'Clientes');
    assert.equal(a.remote, 'gdrive:Clientes');
    assert.equal(store.all().length, 1);
    assert.equal(store.get(a.id)?.remote, 'gdrive:Clientes');

    const again = new ConnectedFolders(t.dir);
    await again.load();
    assert.deepEqual(again.all(), store.all());

    assert.equal(await again.remove(a.id), true);
    assert.equal(again.all().length, 0);
    assert.equal(await again.remove(a.id), false);
  } finally {
    await t.cleanup();
  }
});

test('the cache lives under the home and cannot escape', async () => {
  const t = await tempDir();
  try {
    const store = new ConnectedFolders(t.dir);
    await store.load();
    const a = await store.add({ name: 'Clientes', remote: '/tmp/clientes' });
    assert.equal(store.cacheDir(a.id), join(t.dir, 'connected', a.id));
    assert.equal(store.cachePath(a.id, 'a/b.txt'), join(t.dir, 'connected', a.id, 'a', 'b.txt'));
    assert.throws(() => store.cachePath(a.id, '../escape.txt'), /escaped/);
    assert.throws(() => store.cacheDir('nope'), /unknown/);
  } finally {
    await t.cleanup();
  }
});

test('a name or remote that cannot be used is refused', async () => {
  const t = await tempDir();
  try {
    const store = new ConnectedFolders(t.dir);
    await store.load();
    await assert.rejects(store.add({ name: '   ', remote: 'gdrive:X' }), /name/);
    await assert.rejects(store.add({ name: 'X', remote: '   ' }), /remote/);
    await assert.rejects(store.add({ name: 'X', remote: '-flag' }), /remote/);
  } finally {
    await t.cleanup();
  }
});
