import { test } from 'node:test';
import assert from 'node:assert/strict';
import { scheduleOf, cronOf, type Schedule } from '../src/shared/schedule.ts';
import { parseCron } from '../src/shared/cron.ts';

/**
 * The schedule picker's two ways (spec 6): a cron read as one of the picker's modes, and a mode
 * written back as a cron. What fits no mode is «Avanzado» and keeps its expression as it is.
 */
const round = (expr: string) => cronOf(scheduleOf(expr));

test('each mode goes and comes back the same', () => {
  const cases: [string, Schedule][] = [
    ['0 9 * * *', { mode: 'daily', hour: 9, minute: 0 }],
    ['30 7 * * 1-5', { mode: 'weekdays', hour: 7, minute: 30 }],
    ['0 9 * * 1,4', { mode: 'days', days: [1, 4], hour: 9, minute: 0 }],
    ['0 9 * * 1', { mode: 'days', days: [1], hour: 9, minute: 0 }],
    ['15 8 3 * *', { mode: 'monthly', day: 3, hour: 8, minute: 15 }],
    ['15 */2 * * *', { mode: 'hours', every: 2, minute: 15 }],
    ['5 * * * *', { mode: 'hours', every: 1, minute: 5 }],
  ];
  for (const [expr, s] of cases) {
    assert.deepEqual(scheduleOf(expr), s, expr);
    assert.equal(cronOf(s), expr, expr);
  }
});

test('the usual ways of writing the same thing are read as their mode', () => {
  assert.deepEqual(scheduleOf('00 09 * * *'), { mode: 'daily', hour: 9, minute: 0 });
  assert.deepEqual(scheduleOf('  0   9 * * *  '), { mode: 'daily', hour: 9, minute: 0 });
  assert.deepEqual(scheduleOf('0 9 * * 7'), { mode: 'days', days: [0], hour: 9, minute: 0 }, '7 is Sunday');
  assert.deepEqual(scheduleOf('0 9 * * 4,1'), { mode: 'days', days: [1, 4], hour: 9, minute: 0 });
  assert.deepEqual(scheduleOf('5 */1 * * *'), { mode: 'hours', every: 1, minute: 5 });
  assert.equal(round('0 9 * * 4,1'), '0 9 * * 1,4');
});

test('days: Monday first and Sunday last when written; all seven is every day; Monday to Friday is «weekdays»', () => {
  assert.equal(cronOf({ mode: 'days', days: [0, 1, 6], hour: 9, minute: 0 }), '0 9 * * 1,6,0');
  assert.equal(cronOf({ mode: 'days', days: [0, 1, 2, 3, 4, 5, 6], hour: 9, minute: 0 }), '0 9 * * *');
  assert.equal(cronOf({ mode: 'days', days: [1, 2, 3, 4, 5], hour: 9, minute: 0 }), '0 9 * * 1-5');
  assert.throws(() => cronOf({ mode: 'days', days: [], hour: 9, minute: 0 }), /no-days/);
});

test('what fits no mode is «Avanzado», with its expression untouched', () => {
  for (const expr of ['*/5 * * * *', '0 0-23/2 * * *', '0 9,15 * * *', '0 9 30 * *', '0 9 * 1 *', '0 9 1 * 1', '0 9 * * 0,7', '0 9 * * 1-3,5', '0 */5 * * *', '0 9 L * *']) {
    const s = scheduleOf(expr);
    assert.equal(s.mode, 'advanced', expr);
    assert.equal(cronOf(s), expr, `${expr} kept`);
  }
});

test('every mode writes a cron the scheduler takes', () => {
  const all: Schedule[] = [
    { mode: 'daily', hour: 0, minute: 0 }, { mode: 'weekdays', hour: 23, minute: 59 },
    { mode: 'days', days: [3], hour: 12, minute: 5 }, { mode: 'monthly', day: 28, hour: 6, minute: 0 },
    ...[1, 2, 3, 4, 6, 8, 12].map((every): Schedule => ({ mode: 'hours', every, minute: 30 })),
  ];
  for (const s of all) assert.ok(parseCron(cronOf(s)), JSON.stringify(s));
  assert.throws(() => cronOf({ mode: 'monthly', day: 29, hour: 6, minute: 0 }), /bad-day/);
  assert.throws(() => cronOf({ mode: 'hours', every: 5, minute: 0 }), /bad-every/);
  assert.throws(() => cronOf({ mode: 'daily', hour: 24, minute: 0 }), /bad-time/);
});
