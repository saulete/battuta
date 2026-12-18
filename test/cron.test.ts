import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseCron, nextRun, dueBetween } from '../src/shared/cron.ts';

const at = (s: string) => new Date(s).getTime();

test('parses the five fields with ranges, steps, lists and both Sundays', () => {
  assert.ok(parseCron('*/15 9-17 * * 1-5'));
  assert.ok(parseCron('0 8 1,15 * 0'));
  assert.ok(parseCron('30 6 * * 7'));
  for (const bad of ['', '* * * *', '61 * * * *', '* 24 * * *', 'a b c d e', '*/0 * * * *', '5-1 * * * *']) assert.equal(parseCron(bad), null, bad);
});

test('next run, local time', () => {
  assert.equal(nextRun('0 9 * * *', at('2026-11-01T08:30:00')), at('2026-11-01T09:00:00'));
  assert.equal(nextRun('0 9 * * *', at('2026-11-01T09:00:00')), at('2026-11-02T09:00:00'));
  assert.equal(nextRun('*/15 * * * *', at('2026-11-01T10:07:10')), at('2026-11-01T10:15:00'));
  assert.equal(nextRun('0 8 * * 1', at('2026-11-01T12:00:00')), at('2026-11-02T08:00:00'), '1 Nov 2026 is a Sunday');
  assert.equal(nextRun('0 8 * * 0', at('2026-11-01T12:00:00')), at('2026-11-08T08:00:00'));
  assert.equal(nextRun('0 8 * * 7', at('2026-11-01T12:00:00')), at('2026-11-08T08:00:00'));
  assert.equal(nextRun('0 0 31 2 *', at('2026-01-01T00:00:00')), null, 'never');
});

test('runs due in a window (for missed runs after sleeping)', () => {
  assert.deepEqual(dueBetween('0 * * * *', at('2026-11-01T08:30:00'), at('2026-11-01T11:10:00')), [at('2026-11-01T09:00:00'), at('2026-11-01T10:00:00'), at('2026-11-01T11:00:00')]);
  assert.deepEqual(dueBetween('0 9 * * *', at('2026-11-01T09:00:00'), at('2026-11-01T09:00:30')), []);
});
