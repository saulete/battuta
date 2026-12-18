import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { readRecords } from './test-record.ts';
import { DURATIONS_FILE, durationsOf, partFiles } from './test-shards.ts';
import { INVENTORY_FILE, compare, inventoryOf, report, totals, type Inventory } from './test-inventory.ts';
import { isMain } from './test.ts';

/**
 * What the records of a whole run (BATTUTA_TEST_RECORD, scripts/test-record.ts; in the CI, the
 * parts of the `tests` job) are used for, and the two files kept from them:
 *
 * - `check <records…>`: the run against the inventory kept (scripts/test-inventory.ts): fails when a
 *   test it has is gone or a skip or a todo is new.
 * - `write <folder> <records…>`: the run's file times (test-durations.json, scripts/test-shards.ts)
 *   and its inventory (test-inventory.json) in that folder. The CI's `inventory` job does it on every
 *   run and leaves them in its `test-baselines` artifact; to bring them here,
 *   `gh run download <run> -n test-baselines -D .ci/` and commit the two files. The times only
 *   need it now and then (when the parts drift apart); the inventory, when tests are added.
 * - `parts [n]`: how the suite comes out in n parts (6 by default, as the CI) with the times kept today.
 */
export function usage(): string {
  return 'usage: node scripts/test-baselines.ts check <records…> | write <folder> <records…> | parts [n]\n';
}

if (isMain(process.argv[1], import.meta.url)) {
  const [what, ...rest] = process.argv.slice(2);
  const fail = (text: string, code = 1) => { process.stderr.write(text); process.exit(code); };
  if (what === 'check' && rest.length) {
    const now = inventoryOf(readRecords(rest));
    if (!Object.keys(now).length) fail('test-baselines: the records have no tests.\n');
    let before: Inventory | null = null;
    try { before = JSON.parse(readFileSync(INVENTORY_FILE, 'utf8')) as Inventory; } catch { /* said below */ }
    if (!before) fail(`test-baselines: there is no inventory to compare with (${INVENTORY_FILE}).\n`);
    const r = report(compare(before!, now), before!, now);
    process[r.ok ? 'stdout' : 'stderr'].write(r.text);
    process.exitCode = r.ok ? 0 : 1;
  } else if (what === 'write' && rest.length >= 2) {
    const [dir, ...from] = rest as [string, ...string[]];
    const records = readRecords(from);
    const durations = durationsOf(records);
    const inventory = inventoryOf(records);
    if (!Object.keys(durations).length || !Object.keys(inventory).length) fail('test-baselines: the records have no file times or no tests.\n');
    const durationsTo = join(dir, DURATIONS_FILE.split('/').pop()!);
    const inventoryTo = join(dir, INVENTORY_FILE.split('/').pop()!);
    writeFileSync(durationsTo, `${JSON.stringify(durations, null, 1)}\n`);
    writeFileSync(inventoryTo, `${JSON.stringify(inventory, null, 1)}\n`);
    process.stdout.write(`test-baselines: ${Object.keys(durations).length} file times in ${durationsTo}; ${totals(inventory)} in ${inventoryTo}\n`);
  } else if (what === 'parts' && rest.length <= 1) {
    const n = Number(rest[0] ?? 6);
    if (!Number.isInteger(n) || n < 1) fail(usage(), 2);
    for (let i = 1; i <= n; i++) {
      const r = partFiles(`${i}/${n}`);
      process.stdout.write(`${'note' in r ? r.note : r.fallback}\n`);
      if (!('note' in r)) break;
    }
  } else fail(usage(), 2);
}
