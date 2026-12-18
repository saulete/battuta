import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { SqliteDataStore } from '../src/system/data-store-sqlite.ts';
import { guardDataStore } from '../src/core/data-store.ts';
import { tempDir } from './helpers.ts';

/**
 * Deleting is deleting (spec 6 «Almacén de datos», an app's erase): a row deleted from the
 * SQLite store is overwritten in the file, so its text is not left readable on the disk once the
 * store closes (the journal folded back into the file).
 */
test('a deleted row leaves no readable trace in the store file', async () => {
  const { dir, cleanup } = await tempDir();
  const file = join(dir, 'store.sqlite');
  const raw = new SqliteDataStore({ file, idleMs: 1_000 });
  try {
    const store = guardDataStore(raw, { id: 'ana', name: 'Ana' });
    const ctx = { person: { id: 'ana', name: 'Ana' }, actor: { kind: 'person' as const, id: 'ana' } };
    await store.open({ name: 'test.notes', fields: { text: { type: 'text' } } });
    const secret = 'Nombre-de-tercero-inventado-7f3a9c';
    const keep = 'Se-queda-en-el-fichero-41b2';
    const [gone] = await store.insert(ctx, 'test.notes', [{ scope: { kind: 'home' }, data: { text: secret.repeat(40) } }]);
    await store.insert(ctx, 'test.notes', [{ scope: { kind: 'home' }, data: { text: keep } }]);
    await store.delete(ctx, 'test.notes', [gone!]);
    await raw.close();
    const bytes = await readFile(file);
    assert.equal(bytes.includes(Buffer.from(keep)), true, 'the row that stays is in the file');
    assert.equal(bytes.includes(Buffer.from(secret)), false, 'the deleted row is not');
  } finally { await raw.close().catch(() => {}); await cleanup(); }
});

/**
 * Erasing a project for good empties the write-ahead log right away, without closing the store:
 * what was deleted is not left in `-wal` while Battuta keeps running.
 */
test('checkpoint folds the write-ahead log into the file and empties it, with the store still open', async () => {
  const { dir, cleanup } = await tempDir();
  const file = join(dir, 'store.sqlite');
  const raw = new SqliteDataStore({ file, idleMs: 60_000 });
  try {
    const store = guardDataStore(raw, { id: 'ana', name: 'Ana' });
    const ctx = { person: { id: 'ana', name: 'Ana' }, actor: { kind: 'person' as const, id: 'ana' } };
    await store.open({ name: 'test.notes', fields: { text: { type: 'text' } } });
    const secret = 'Marcador-del-wal-inventado-93d1';
    const [gone] = await store.insert(ctx, 'test.notes', [{ scope: { kind: 'home' }, data: { text: secret.repeat(40) } }]);
    await store.delete(ctx, 'test.notes', [gone!]);
    assert.equal(typeof store.checkpoint, 'function');
    assert.equal(await store.checkpoint!(), true);
    const wal = await readFile(`${file}-wal`).catch(() => Buffer.alloc(0));
    assert.equal(wal.length, 0, 'the log is empty');
    assert.equal((await readFile(file)).includes(Buffer.from(secret)), false, 'nor is the row in the file');
    // Still open: a write after it works.
    await store.insert(ctx, 'test.notes', [{ scope: { kind: 'home' }, data: { text: 'sigue' } }]);
  } finally { await raw.close().catch(() => {}); await cleanup(); }
});
