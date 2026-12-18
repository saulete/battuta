import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SqliteDataStore } from '../src/system/data-store-sqlite.ts';
import { GuardedDataStore } from '../src/core/data-store.ts';
import { runDataStoreBattery, type BatteryChecks, type BatteryStore } from '../src/core/data-store-battery.ts';

const checks: BatteryChecks = {
  ok: (value, what) => assert.ok(value, what),
  equal: (actual, expected, what) => assert.deepEqual(actual, expected, what),
  rejects: async (fn, code, what) => {
    await assert.rejects(fn, (e: unknown) => (e as { code?: string }).code === code, what);
  },
};

test('the common battery on SQLite', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'battuta-store-sqlite-'));
  let n = 0;
  const open = async (): Promise<BatteryStore> => {
    const file = join(dir, `store-${++n}.sqlite`);
    let raw = new SqliteDataStore({ file, idleMs: 2_000 });
    return {
      store: new GuardedDataStore(raw),
      async reopen() {
        await raw.close();
        raw = new SqliteDataStore({ file, idleMs: 2_000 });
        return new GuardedDataStore(raw);
      },
      async close() { await raw.close(); },
    };
  };
  try {
    await runDataStoreBattery(open, checks);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
