import { test } from 'node:test';
import assert from 'node:assert/strict';
import { nextRun, dueBetween } from '../src/shared/cron.ts';

// Node follows a change of TZ at run time; this file runs in its own process.
process.env.TZ = 'Europe/Madrid';

const at = (s: string) => new Date(s).getTime();

test('daylight saving (Madrid): the skipped hour runs right after the jump; the repeated hour once for fixed jobs, twice for every-N jobs', () => {
  // 29 Mar 2026: 02:00 → 03:00.
  assert.equal(nextRun('30 2 * * *', at('2026-03-29T01:50:00+01:00')), at('2026-03-29T03:00:00+02:00'));
  assert.equal(nextRun('30 2 * * *', at('2026-03-29T03:00:00+02:00')), at('2026-03-30T02:30:00+02:00'));
  assert.equal(nextRun('0 9 * * *', at('2026-03-28T10:00:00+01:00')), at('2026-03-29T09:00:00+02:00'));
  // 25 Oct 2026: 03:00 → 02:00, the hour 02:xx happens twice.
  assert.equal(nextRun('30 2 * * *', at('2026-10-25T02:30:00+02:00')), at('2026-10-26T02:30:00+01:00'), 'fixed: once');
  assert.deepEqual(dueBetween('*/30 * * * *', at('2026-10-25T01:50:00+02:00'), at('2026-10-25T03:10:00+01:00')).length, 5, '02:00 and 02:30 twice, then 03:00: every real half hour');
});
