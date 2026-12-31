import assert from 'node:assert/strict';
import test from 'node:test';
import { createHash } from 'node:crypto';
import { statSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { SqliteDataStore } from '../src/system/data-store-sqlite.ts';
import { DataStoreError, GuardedDataStore, type StoreContext, type StoreSpaceSpec } from '../src/core/data-store.ts';
import { until } from './until.ts';

const ANA: StoreContext = { person: { id: 'ana', name: 'Ana' }, actor: { kind: 'person', id: 'ana' } };
const HOME = { kind: 'home' as const };
const SPEC: StoreSpaceSpec = {
  name: 'life.mail',
  fields: { account: { type: 'text' }, at: { type: 'time' }, unread: { type: 'boolean' } },
};

const withDir = async (fn: (dir: string) => Promise<void>): Promise<void> => {
  const dir = await mkdtemp(join(tmpdir(), 'battuta-store-life-'));
  try { await fn(dir); } finally { await rm(dir, { recursive: true, force: true }); }
};

test('a native query stops at the deadline and the next write enters', async () => {
  await withDir(async (dir) => {
    const file = join(dir, 'store.sqlite');
    const raw = new SqliteDataStore({ file, timeoutMs: 200, allowSlowForTests: true, idleMs: 5_000 });
    const store = new GuardedDataStore(raw);
    try {
      await store.open(SPEC);
      await assert.rejects(raw.slowForTests(), (e: unknown) => e instanceof DataStoreError && e.code === 'timeout');
      await until(() => raw.diagnostics().writerPid === null, 'the timed-out writer to end');
      const ids = await store.insert(ANA, SPEC.name, [{ scope: HOME, data: { account: 'after', at: 1, unread: true } }]);
      assert.equal(ids.length, 1);
      assert.equal((await store.find(ANA, SPEC.name)).length, 1);
    } finally { await store.close(); }
  });
});

test('a transaction cut by the deadline is not committed', async () => {
  await withDir(async (dir) => {
    const file = join(dir, 'store.sqlite');
    const raw = new SqliteDataStore({ file, timeoutMs: 200, allowSlowForTests: true, idleMs: 5_000 });
    const store = new GuardedDataStore(raw);
    try {
      await store.open(SPEC);
      await assert.rejects(
        raw.slowTxForTests(ANA, SPEC, { id: 'cut-0000-0000-0001', scope: HOME, data: { account: 'cut', at: 1, unread: false } }),
        (e: unknown) => e instanceof DataStoreError && e.code === 'timeout',
      );
      assert.equal((await store.find(ANA, SPEC.name)).length, 0, 'the row is not there');
      await store.insert(ANA, SPEC.name, [{ scope: HOME, data: { account: 'after', at: 2, unread: true } }]);
      assert.equal((await store.find(ANA, SPEC.name)).length, 1, 'the next write enters');
    } finally { await store.close(); }
    const db = new DatabaseSync(file, { readOnly: true });
    try { assert.equal((db.prepare('PRAGMA integrity_check').get() as { integrity_check: string }).integrity_check, 'ok'); } finally { db.close(); }
  });
});

test('closing writes the log into the base and leaves no side file', async () => {
  await withDir(async (dir) => {
    const file = join(dir, 'store.sqlite');
    const store = new GuardedDataStore(new SqliteDataStore({ file, idleMs: 5_000 }));
    await store.open(SPEC);
    await store.insert(ANA, SPEC.name, [{ scope: HOME, data: { account: 'a', at: 1, unread: false } }]);
    await store.close();
    const wal = statSync(`${file}-wal`, { throwIfNoEntry: false });
    assert.ok(!wal || wal.size === 0, `the log is gone or empty (${wal?.size ?? 'absent'})`);
    const db = new DatabaseSync(file, { readOnly: true });
    try {
      assert.equal((db.prepare('SELECT count(*) AS n FROM "t_' + tableHash(SPEC.name) + '"').get() as { n: number }).n, 1);
    } finally { db.close(); }
  });
});

test('continuous use keeps the writer open, and the next idle ends it without a lost write', async () => {
  await withDir(async (dir) => {
    const raw = new SqliteDataStore({ file: join(dir, 'store.sqlite'), idleMs: 300 });
    const store = new GuardedDataStore(raw);
    try {
      await store.open(SPEC);
      for (let i = 0; i < 200; i++) {
        await store.insert(ANA, SPEC.name, [{ scope: HOME, data: { account: 'busy', at: i, unread: false } }]);
        await new Promise((r) => setTimeout(r, 5));
      }
      assert.equal(await store.count(ANA, SPEC.name), 200, 'every write in the burst entered');
      await until(() => raw.diagnostics().writerPid === null, 'the writer to rest', 10_000);
      await store.insert(ANA, SPEC.name, [{ scope: HOME, data: { account: 'after', at: 999, unread: false } }]);
      assert.equal(await store.count(ANA, SPEC.name), 201, 'the next use starts it again');
    } finally { await store.close(); }
  });
});

test('a child that dies before ready fails at once', async () => {
  await withDir(async (dir) => {
    const store = new SqliteDataStore({ file: join(dir, 'store.sqlite'), childUrl: new URL('./support/store-child-dies.ts', import.meta.url) });
    try {
      await assert.rejects(store.open(SPEC), (e: unknown) => e instanceof DataStoreError && e.code === 'crash');
    } finally { await store.close(); }
  });
});

test('a slow starting child is waited for, and a start past its deadline fails', async () => {
  await withDir(async (dir) => {
    const childUrl = new URL('./support/store-child-slow.ts', import.meta.url);
    const slow = new SqliteDataStore({ file: join(dir, 'store.sqlite'), childUrl });
    try {
      await slow.open(SPEC);
    } finally { await slow.close(); }
    const late = new SqliteDataStore({ file: join(dir, 'store.sqlite'), childUrl, startTimeoutMs: 20 });
    try {
      await assert.rejects(late.open(SPEC), (e: unknown) => e instanceof DataStoreError && e.code === 'engine');
    } finally { await late.close(); }
  });
});

test('600 writes with a very short idle do not fail', async () => {
  await withDir(async (dir) => {
    const store = new GuardedDataStore(new SqliteDataStore({ file: join(dir, 'store.sqlite'), idleMs: 20 }));
    try {
      await store.open(SPEC);
      for (let i = 0; i < 600; i++) await store.insert(ANA, SPEC.name, [{ scope: HOME, data: { account: 'many', at: i, unread: false } }]);
      assert.equal(await store.count(ANA, SPEC.name), 600);
    } finally { await store.close(); }
  });
});

test('close with a query in flight rejects it as closed and waits for the process', async () => {
  await withDir(async (dir) => {
    const raw = new SqliteDataStore({ file: join(dir, 'store.sqlite'), timeoutMs: 60_000, allowSlowForTests: true, idleMs: 5_000 });
    const store = new GuardedDataStore(raw);
    await store.open(SPEC);
    const slow = raw.slowForTests();
    await until(() => raw.diagnostics().writerPid !== null, 'the writer');
    await new Promise((r) => setTimeout(r, 200));
    const closing = raw.close();
    await assert.rejects(slow, (e: unknown) => e instanceof DataStoreError && e.code === 'closed');
    await closing;
    assert.equal(raw.diagnostics().writerPid, null);
  });
});

test('a child that dies on its own fails the task and starts again', async () => {
  await withDir(async (dir) => {
    const raw = new SqliteDataStore({ file: join(dir, 'store.sqlite'), timeoutMs: 10_000, allowSlowForTests: true, idleMs: 5_000, restartDelayMs: 20 });
    const store = new GuardedDataStore(raw);
    try {
      await store.open(SPEC);
      await assert.rejects(raw.crashForTests(), (e: unknown) => e instanceof DataStoreError && e.code === 'crash');
      await store.insert(ANA, SPEC.name, [{ scope: HOME, data: { account: 'after', at: 1, unread: false } }]);
      assert.equal((await store.find(ANA, SPEC.name)).length, 1);
    } finally { await store.close(); }
  });
});

test('both children end after an idle time and start again on the next use', async () => {
  await withDir(async (dir) => {
    const raw = new SqliteDataStore({ file: join(dir, 'store.sqlite'), idleMs: 100 });
    const store = new GuardedDataStore(raw);
    try {
      await store.open(SPEC);
      await store.insert(ANA, SPEC.name, [{ scope: HOME, data: { account: 'a', at: 1, unread: false } }]);
      await store.find(ANA, SPEC.name);
      const before = raw.diagnostics();
      await until(() => raw.diagnostics().writerPid === null, 'the writer to rest');
      await until(() => raw.diagnostics().readerPid === null, 'the reader to rest');
      await store.find(ANA, SPEC.name);
      await store.insert(ANA, SPEC.name, [{ scope: HOME, data: { account: 'b', at: 2, unread: false } }]);
      await until(() => raw.diagnostics().writerStarts > before.writerStarts, 'the writer started again');
      await until(() => raw.diagnostics().readerStarts > before.readerStarts, 'the reader started again');
    } finally { await store.close(); }
  });
});

test('the store file is only for its person', { skip: process.platform === 'win32' && 'Windows has no POSIX file modes: there is no 0600 to check' }, async () => {
  await withDir(async (dir) => {
    const file = join(dir, 'store.sqlite');
    const store = new GuardedDataStore(new SqliteDataStore({ file, idleMs: 5_000 }));
    try {
      await store.open(SPEC);
      await store.insert(ANA, SPEC.name, [{ scope: HOME, data: { account: 'a', at: 1, unread: false } }]);
      assert.equal(statSync(file).mode & 0o777, 0o600);
    } finally { await store.close(); }
  });
});

test('the snapshot keeps the durable spaces, leaves out the rebuild ones and is whole', async () => {
  await withDir(async (dir) => {
    const file = join(dir, 'store.sqlite');
    const out = join(dir, 'copy', 'store.sqlite');
    const durable: StoreSpaceSpec = { name: 'life.rules', fields: { text: { type: 'text' } } };
    const rebuild: StoreSpaceSpec = { name: 'life.cache', rebuild: true, fields: { body: { type: 'text' } } };
    const store = new GuardedDataStore(new SqliteDataStore({ file, idleMs: 5_000 }));
    try {
      await store.open(durable);
      await store.open(rebuild);
      await store.insert(ANA, durable.name, [{ scope: HOME, data: { text: 'kept' } }]);
      await store.insert(ANA, rebuild.name, [{ scope: HOME, data: { body: 'downloaded' } }]);
      // A copy while writes go on: `VACUUM INTO` is a consistent read, never half a row.
      const writing = (async () => {
        for (let i = 0; i < 10; i++) await store.insert(ANA, durable.name, [{ scope: HOME, data: { text: `more ${i}` } }]);
      })();
      assert.equal(await store.snapshot(out), true);
      await writing;
      if (process.platform !== 'win32') assert.equal(statSync(out).mode & 0o777, 0o600);
    } finally { await store.close(); }
    const copy = new DatabaseSync(out, { readOnly: true });
    try {
      assert.equal((copy.prepare('PRAGMA integrity_check').get() as { integrity_check: string }).integrity_check, 'ok');
      const durableRows = (copy.prepare('SELECT count(*) AS n FROM "t_' + tableHash(durable.name) + '"').get() as { n: number }).n;
      assert.ok(durableRows >= 1 && durableRows <= 11, `a consistent count of the writes (${durableRows})`);
      assert.equal((copy.prepare("SELECT count(*) AS n FROM _store_spaces WHERE name = 'life.cache'").get() as { n: number }).n, 0);
      assert.throws(() => copy.prepare('SELECT 1 FROM "t_' + tableHash(rebuild.name) + '"').get(), /no such table/);
    } finally { copy.close(); }
  });
});

test('a newer format is refused, but its file is still copied', async () => {
  await withDir(async (dir) => {
    const file = join(dir, 'store.sqlite');
    const out = join(dir, 'copy.sqlite');
    const db = new DatabaseSync(file);
    db.exec(`CREATE TABLE _store_meta (k TEXT PRIMARY KEY, v TEXT NOT NULL);
      INSERT INTO _store_meta (k, v) VALUES ('format_version', '2');
      CREATE TABLE _store_spaces (name TEXT PRIMARY KEY, table_name TEXT NOT NULL UNIQUE, rebuild INTEGER NOT NULL DEFAULT 0,
        format_version INTEGER NOT NULL, additive_level INTEGER NOT NULL, spec TEXT NOT NULL);
      INSERT INTO _store_spaces (name, table_name, rebuild, format_version, additive_level, spec)
        VALUES ('life.mail', 't_old', 1, 2, 1, '{"name":"life.mail","fields":{},"rebuild":true}');
      CREATE TABLE t_old (id TEXT PRIMARY KEY);`);
    db.close();
    const store = new GuardedDataStore(new SqliteDataStore({ file, idleMs: 5_000 }));
    try {
      await assert.rejects(store.open(SPEC), (e: unknown) => e instanceof DataStoreError && e.code === 'schema');
      assert.equal(await store.snapshot(out), true);
    } finally { await store.close(); }
    const copy = new DatabaseSync(out, { readOnly: true });
    try {
      assert.equal((copy.prepare('PRAGMA integrity_check').get() as { integrity_check: string }).integrity_check, 'ok');
      assert.equal((copy.prepare('SELECT count(*) AS n FROM _store_spaces').get() as { n: number }).n, 0);
    } finally { copy.close(); }
  });
});

test('a newer additive level is left as it is; an older one is raised', async () => {
  await withDir(async (dir) => {
    for (const [level, expected] of [[2, 2], [0, 1]] as const) {
      const file = join(dir, `store-${level}.sqlite`);
      const db = new DatabaseSync(file);
      db.exec(`CREATE TABLE _store_meta (k TEXT PRIMARY KEY, v TEXT NOT NULL);
        INSERT INTO _store_meta (k, v) VALUES ('format_version', '1'), ('additive_level', '${level}');`);
      db.close();
      const store = new GuardedDataStore(new SqliteDataStore({ file, idleMs: 5_000 }));
      await store.open(SPEC);
      await store.close();
      const after = new DatabaseSync(file, { readOnly: true });
      try {
        assert.equal((after.prepare("SELECT v FROM _store_meta WHERE k = 'additive_level'").get() as { v: string }).v, String(expected), `additive ${level}`);
      } finally { after.close(); }
    }
  });
});

function tableHash(space: string): string {
  // The engine's table name: t_ + the first 20 hex of sha256(space).
  return createHash('sha256').update(space).digest('hex').slice(0, 20);
}
