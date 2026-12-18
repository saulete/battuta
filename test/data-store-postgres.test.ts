import assert from 'node:assert/strict';
import test from 'node:test';
import pg from 'pg';
import { GuardedDataStore } from '../src/core/data-store.ts';
import { runDataStoreBattery, type BatteryChecks, type BatteryStore } from '../src/core/data-store-battery.ts';
import { PostgresTestStore } from './support/postgres-data-store.ts';

/**
 * The common battery against a real Postgres. The CI's `tests` job brings a service and sets
 * `BATTUTA_TEST_POSTGRES`; with `BATTUTA_TEST_STORE_REQUIRED=1` (only that job), not having it is a
 * failure, never a green skip. Elsewhere it skips with a message.
 */
const URL = process.env.BATTUTA_TEST_POSTGRES;
const REQUIRED = process.env.BATTUTA_TEST_STORE_REQUIRED === '1';

const checks: BatteryChecks = {
  ok: (value, what) => assert.ok(value, what),
  equal: (actual, expected, what) => assert.deepEqual(actual, expected, what),
  rejects: async (fn, code, what) => {
    await assert.rejects(fn, (e: unknown) => (e as { code?: string }).code === code, what);
  },
};

async function drop(url: string, schema: string): Promise<void> {
  const c = new pg.Client({ connectionString: url });
  await c.connect();
  try { await c.query(`DROP SCHEMA IF EXISTS "${schema.replace(/"/g, '""')}" CASCADE`); } finally { await c.end(); }
}

test('the common battery on Postgres', { skip: URL || REQUIRED ? false : 'BATTUTA_TEST_POSTGRES is not set' }, async () => {
  assert.ok(URL, 'BATTUTA_TEST_POSTGRES is required here (BATTUTA_TEST_STORE_REQUIRED=1)');
  let n = 0;
  const open = async (): Promise<BatteryStore> => {
    const schema = `battuta_${process.pid}_${Date.now()}_${++n}`.toLowerCase().slice(0, 60);
    let pool = new pg.Pool({ connectionString: URL, max: 4 });
    return {
      store: new GuardedDataStore(new PostgresTestStore(pool, schema)),
      async reopen() {
        await pool.end();
        pool = new pg.Pool({ connectionString: URL, max: 4 });
        return new GuardedDataStore(new PostgresTestStore(pool, schema));
      },
      async close() {
        await pool.end();
        await drop(URL!, schema);
      },
    };
  };
  await runDataStoreBattery(open, checks);
});
