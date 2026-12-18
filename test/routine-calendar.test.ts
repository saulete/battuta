import { test } from 'node:test';
import assert from 'node:assert/strict';
import { routineCalendar, PROJECTION_PER_SOURCE, PROJECTION_TOTAL, MAX_ITEMS, type CalendarInput } from '../src/core/routine-calendar.ts';
import { Routines, RUNS_KEPT, type Run } from '../src/core/routines.ts';
import { nextRun, dueBetween, lastDue, countBetween } from '../src/shared/cron.ts';
import { tempDir } from './helpers.ts';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

// The calendar is in local time, as the clock is: this file runs in its own process.
process.env.TZ = 'Europe/Madrid';

const at = (s: string) => new Date(s).getTime();
const H = 3_600_000;
const DAY = 24 * H;
const NOW = at('2026-11-04T12:00:00+01:00');
const routine = (over: Partial<CalendarInput['routines'][number]> = {}): CalendarInput['routines'][number] => ({ id: 'r1', name: 'resumen', kind: 'script', schedule: '0 7 * * *', paused: false, missed: 'once', lastCheck: NOW, ...over });
const run = (over: Partial<Run> & { at: number }): Run => ({ id: `run-${over.at}`, routineId: 'r1', status: 'ok', recovered: false, seen: true, ...over });
const input = (over: Partial<CalendarInput> = {}): CalendarInput => ({ from: NOW - 3 * DAY, to: NOW + 4 * DAY, now: NOW, routines: [routine()], runs: [], kept: {}, going: [], scheduled: [], sessions: [], cloud: [], limitedUntil: null, ...over });
const dayStartOf = (t: number) => { const d = new Date(t); d.setHours(0, 0, 0, 0); return d.getTime(); };
const chain = (expr: string, from: number, to: number) => dueBetween(expr, from - 1, to - 1).filter((t) => t >= from && t < to);

/**
 * The cron work a call does, counted instead of timed: a count is the same on a loaded
 * machine, a stopwatch is not. Every nextRun reads the time-zone offset once before it walks and once
 * per minute it walks (src/shared/cron.ts); countBetween (by day) reads it twice per day
 * it counts. Nothing else on this path reads it.
 */
function cronWork<T>(f: () => T): { value: T; steps: number } {
  const proto = Date.prototype;
  const own = proto.getTimezoneOffset;
  let steps = 0;
  proto.getTimezoneOffset = function (this: Date) { steps += 1; return own.call(this); };
  try {
    const value = f();
    return { value, steps };
  } finally { proto.getTimezoneOffset = own; }
}
/** Occurrences a view projected: one per projection step, a grouped item counting all of its own. */
const projected = (v: { items: { count?: number }[] }) => v.items.reduce((n, i) => n + (i.count ?? 1), 0);
/** Room over a bound worked out from the algorithm, so one more legitimate read in cron.ts is not a failure. */
const MARGIN = 1.5;

test('the past is the kept runs of the range, each with its status; «recuperada» and a skipped streak as one item with its count', () => {
  const runs = [
    run({ at: NOW - 2 * DAY, status: 'ok' }),
    run({ at: NOW - 2 * DAY + H, status: 'failed', error: 'x' }),
    run({ at: NOW - DAY, status: 'asked' }),
    run({ at: NOW - DAY + H, status: 'ok', recovered: true }),
    run({ at: NOW - 10 * 60_000, status: 'running' }),
    // A streak that began before the range and lasted into it.
    run({ at: NOW - 4 * DAY, status: 'skipped', skipped: 7, lastSkipAt: NOW - 3 * DAY + H, skippedFor: 'x' }),
    // Of a routine that is gone: not drawn.
    run({ at: NOW - DAY, routineId: 'gone' }),
  ];
  const v = routineCalendar(input({ runs, routines: [routine({ paused: true })] }));
  assert.deepEqual(v.items.map((i) => [i.at, i.state, i.recovered ?? false, i.count ?? 1]), [
    // Began before the range: on its first day, with its whole span.
    [NOW - 3 * DAY, 'skipped', false, 7],
    [NOW - 2 * DAY, 'ok', false, 1],
    [NOW - 2 * DAY + H, 'failed', false, 1],
    [NOW - DAY, 'asked', false, 1],
    [NOW - DAY + H, 'ok', true, 1],
    [NOW - 10 * 60_000, 'running', false, 1],
  ]);
  assert.equal(v.items[0]!.until, NOW - 3 * DAY + H);
  assert.equal(v.items[1]!.run?.id, runs[0]!.id, 'the run itself, to open it');
  assert.ok(v.items.every((i) => i.key === 'r-r1'));
});

test('each routine says how far back its kept history goes, and whether older runs were let go', () => {
  const v = routineCalendar(input({ routines: [routine(), routine({ id: 'r2', name: 'copia' }), routine({ id: 'r3', name: 'nueva' })], kept: { r1: { oldest: NOW - 10 * DAY, count: RUNS_KEPT }, r2: { oldest: NOW - 30 * DAY, count: 12 } } }));
  const by = new Map(v.sources.map((s) => [s.key, s]));
  assert.deepEqual([by.get('r-r1')!.since, by.get('r-r1')!.trimmed], [NOW - 10 * DAY, true]);
  assert.deepEqual([by.get('r-r2')!.since, by.get('r-r2')!.trimmed], [NOW - 30 * DAY, false]);
  assert.deepEqual([by.get('r-r3')!.since, by.get('r-r3')!.trimmed], [null, false]);
  assert.equal(v.kept, RUNS_KEPT);
});

test('what is to come is the scheduler\'s own cron from now on; a paused routine has none', () => {
  const v = routineCalendar(input());
  const next = v.items.filter((i) => i.state === 'next');
  assert.deepEqual(next.map((i) => i.at), chain('0 7 * * *', NOW, NOW + 4 * DAY));
  assert.equal(next.length, 4);
  assert.equal(routineCalendar(input({ routines: [routine({ paused: true })] })).items.length, 0);
  // A range all in the past projects nothing.
  assert.equal(routineCalendar(input({ from: NOW - 3 * DAY, to: NOW - DAY })).items.length, 0);
});

test('daylight saving (Madrid): a day of 25 hours and one of 23 project exactly what the clock runs', () => {
  // 25 Oct 2026, 03:00 → 02:00: a fixed job once; every half hour, each real half hour (50).
  const autumn = { now: at('2026-10-24T12:00:00+02:00'), from: at('2026-10-25T00:00:00+02:00'), to: at('2026-10-26T00:00:00+01:00') };
  assert.equal(autumn.to - autumn.from, 25 * H);
  const fixed = routineCalendar(input({ ...autumn, routines: [routine({ schedule: '30 2 * * *', lastCheck: autumn.now })] })).items;
  assert.deepEqual(fixed.map((i) => i.at), [at('2026-10-25T02:30:00+02:00')]);
  const halves = routineCalendar(input({ ...autumn, routines: [routine({ schedule: '*/30 * * * *', lastCheck: autumn.now })] })).items;
  assert.equal(halves.reduce((n, i) => n + (i.count ?? 1), 0), 50);
  assert.equal(halves.length, 25, 'one item per real hour, the repeated one twice');
  assert.deepEqual(halves.flatMap((i) => [i.at, i.until ?? i.at]), chain('*/30 * * * *', autumn.from, autumn.to));
  // 29 Mar 2026, 02:00 → 03:00: what fell in the skipped hour runs right after the jump.
  const spring = { now: at('2026-03-28T12:00:00+01:00'), from: at('2026-03-29T00:00:00+01:00'), to: at('2026-03-30T00:00:00+02:00') };
  const skipped = routineCalendar(input({ ...spring, routines: [routine({ schedule: '30 2 * * *', lastCheck: spring.now })] })).items;
  assert.deepEqual(skipped.map((i) => i.at), [at('2026-03-29T03:00:00+02:00')]);
  assert.equal(skipped[0]!.at, nextRun('30 2 * * *', spring.from));
});

test('an every-minute cron never explodes: one item per hour with its count, and a cap that says where it stopped', () => {
  const week = routineCalendar(input({ from: NOW, to: NOW + 7 * DAY, routines: [routine({ schedule: '* * * * *' })] }));
  assert.equal(week.items.length, 7 * 24);
  assert.ok(week.items.every((i) => i.count === 60 || i === week.items[0]));
  assert.equal(week.items.reduce((n, i) => n + (i.count ?? 1), 0), 7 * 24 * 60 - 1, 'from the minute after now');
  assert.equal(week.sources[0]!.partialAfter, undefined);
  const month = routineCalendar(input({ from: NOW, to: NOW + 42 * DAY, routines: [routine({ schedule: '* * * * *' })] }));
  assert.equal(month.items.reduce((n, i) => n + (i.count ?? 1), 0), PROJECTION_PER_SOURCE);
  assert.ok(month.sources[0]!.partialAfter! > NOW && month.sources[0]!.partialAfter! < NOW + 42 * DAY);
  assert.ok(month.items.length <= Math.ceil(PROJECTION_PER_SOURCE / 60) + 1);
});

test('a plan limit holds an AI routine: what falls due under it goes once when it ends, late («recuperada»), as the clock does', () => {
  const limitedUntil = NOW + 2.5 * H;
  const hourly = routine({ kind: 'ai', schedule: '0 * * * *' });
  const v = routineCalendar(input({ from: NOW, to: NOW + 5 * H, routines: [hourly], limitedUntil }));
  assert.deepEqual(v.items.map((i) => [i.at, i.recovered ?? false]), [[limitedUntil, true], [NOW + 3 * H, false], [NOW + 4 * H, false]]);
  // «Saltar» if late: nothing until after the limit.
  const skip = routineCalendar(input({ from: NOW, to: NOW + 5 * H, routines: [{ ...hourly, missed: 'skip' }], limitedUntil }));
  assert.deepEqual(skip.items.map((i) => i.at), [NOW + 3 * H, NOW + 4 * H]);
  // A script is not held.
  assert.equal(routineCalendar(input({ from: NOW, to: NOW + 5 * H, routines: [{ ...hourly, kind: 'script' }], limitedUntil })).items.length, 4);
  // Nor is another provider's AI run: Claude's plan is Claude's.
  const other = { ...hourly, model: 'ollama-cloud/gpt-oss:120b' };
  assert.deepEqual(routineCalendar(input({ from: NOW, to: NOW + 3 * H, routines: [other], limitedUntil })).items.map((i) => [i.at, i.recovered ?? false]), [[NOW + H, false], [NOW + 2 * H, false]]);
  // Nor is OpenCode without a model (its free models), nor a template whose default is another provider's.
  const free = { ...hourly, assistant: 'opencode' as const };
  const template = { ...hourly, template: 'informe' };
  const defaultModel = () => 'ollama-cloud/gpt-oss:120b';
  for (const r of [free, template]) assert.deepEqual(routineCalendar(input({ from: NOW, to: NOW + 3 * H, routines: [r], limitedUntil, defaultModel })).items.map((i) => [i.at, i.recovered ?? false]), [[NOW + H, false], [NOW + 2 * H, false]], r.assistant ?? 'template');
  // A template with no such default runs on Claude: held.
  assert.deepEqual(routineCalendar(input({ from: NOW, to: NOW + 3 * H, routines: [template], limitedUntil, defaultModel: () => undefined })).items.map((i) => [i.at, i.recovered ?? false]), [[limitedUntil, true]]);
});

/** The clock itself, with a fake now: what its next tick starts. */
async function clockSays(lastCheckAgo: number, missed: 'once' | 'skip', schedule: string): Promise<{ calendar: { at: number; recovered: boolean }[]; tick: { at: number; recovered: boolean }[] }> {
  const { dir, cleanup } = await tempDir();
  let clock = NOW - lastCheckAgo;
  const r = new Routines({ home: dir, now: () => clock, runAi: async () => 's', runScript: async () => ({ exitCode: 0, logPath: '/dev/null', durationMs: 1 }), send: async () => {}, publish: () => {} });
  try {
    await r.load();
    const made = await r.add({ name: 'x', projectPath: dir, kind: 'script', command: ['true'], schedule, missed, notify: 'problems' });
    clock = NOW;
    const v = r.view();
    const { runs, kept } = r.runsBetween(NOW - DAY, NOW + 2 * 60_000);
    const cal = routineCalendar({ from: NOW - DAY, to: NOW + 2 * 60_000, now: NOW, routines: v.routines, runs, kept, going: [], scheduled: [], sessions: [], cloud: [], limitedUntil: null });
    await r.tick();
    const after = r.view().routines.find((x) => x.id === made.id)!.runs;
    await r.flush();
    return { calendar: cal.items.map((i) => ({ at: i.at, recovered: !!i.recovered })), tick: after.map((x) => ({ at: x.at, recovered: x.recovered })) };
  } finally {
    await cleanup();
  }
}

test('what fell due before the clock looks: the calendar says what the next tick does (on time, «recuperada» once, or skipped)', async () => {
  // Due 40 s ago, last look a minute ago: on time, at its own minute, alone (it is before «now»;
  // the next ones are not, so they are never one mark with it).
  const onTime = await clockSays(60_000, 'once', '* * * * *');
  assert.deepEqual(onTime.calendar.map((x) => x.recovered), [false, false]);
  assert.ok(onTime.calendar[1]!.at > NOW);
  assert.equal(onTime.calendar[0]!.at, Math.floor(NOW / 60_000) * 60_000);
  assert.deepEqual(onTime.tick.map((x) => x.recovered), [false]);
  // Asleep for three hours (due at 9:30, 10:30 and 11:30): once, marked «recuperada», now.
  const late = await clockSays(3 * H, 'once', '30 * * * *');
  assert.deepEqual(late.calendar, [{ at: NOW, recovered: true }]);
  assert.deepEqual(late.tick, [{ at: NOW, recovered: true }]);
  // The same with «Saltar»: nothing.
  const skipped = await clockSays(3 * H, 'skip', '30 * * * *');
  assert.deepEqual(skipped.calendar, []);
  assert.deepEqual(skipped.tick, []);
});

test('scheduled messages at their time (one that gave up, failed); a session\'s own tasks while it is open, a one-off once', () => {
  const v = routineCalendar(input({
    routines: [],
    scheduled: [
      { id: 's1', text: 'Revisa si el CI pasó', at: NOW + DAY, attempts: 0 },
      { id: 's2', text: 'Otro', at: NOW - H, attempts: 3 },
      { id: 's3', text: 'Fuera', at: NOW + 10 * DAY, attempts: 0 },
    ],
    sessions: [{ id: 'x', crons: [{ id: 'c1', schedule: '0 9 * * *', recurring: true, prompt: 'vigilar-dependencias: mira si hay versiones nuevas' }, { id: 'c2', schedule: '30 18 * * *', recurring: false, prompt: 'una vez' }] }],
  }));
  assert.deepEqual(v.items.filter((i) => i.key.startsWith('s-')).map((i) => [i.key, i.state]), [['s-s2', 'failed'], ['s-s1', 'next']]);
  assert.deepEqual(v.items.filter((i) => i.key === 'c-x-c1').map((i) => i.at), chain('0 9 * * *', NOW, NOW + 4 * DAY));
  assert.equal(v.items.filter((i) => i.key === 'c-x-c2').length, 1);
  const titles = new Map(v.sources.map((s) => [s.key, s.title]));
  assert.equal(titles.get('c-x-c1'), 'vigilar-dependencias');
  assert.equal(titles.get('s-s1'), '«Revisa si el CI pasó»');
  assert.equal(titles.has('s-s3'), false);
});

test('the cloud\'s: its next as claude.ai said; further ones only when its cron, read here, gives that same next', () => {
  const next9 = at('2026-11-05T09:00:00+01:00');
  const cloud = (over: Partial<CalendarInput['cloud'][number]>) => ({ id: 'n1', name: 'informe', schedule: '0 9 * * 1-5', runOnceAt: null, enabled: true, next: next9, ended: null, ...over });
  const agrees = routineCalendar(input({ routines: [], cloud: [cloud({})] }));
  assert.deepEqual(agrees.items.map((i) => i.at), chain('0 9 * * 1-5', NOW, NOW + 4 * DAY));
  // Its cron is in another time zone: only the next it gave.
  const other = routineCalendar(input({ routines: [], cloud: [cloud({ next: at('2026-11-05T10:00:00+01:00') })] }));
  assert.deepEqual(other.items.map((i) => i.at), [at('2026-11-05T10:00:00+01:00')]);
  assert.equal(routineCalendar(input({ routines: [], cloud: [cloud({ enabled: false })] })).items.length, 0);
  assert.deepEqual(routineCalendar(input({ routines: [], cloud: [cloud({ schedule: null, next: null, runOnceAt: NOW + DAY })] })).items.map((i) => i.at), [NOW + DAY]);
});

test('a routine with a run still going says so: its next one would be skipped if it does not end first', () => {
  const v = routineCalendar(input({ going: ['r1'] }));
  assert.equal(v.sources[0]!.going, true);
});

test('a skipped streak that began before the range is drawn on its first day, keeping its whole span', () => {
  const tue23 = at('2026-11-03T23:00:00+01:00');
  const wed = at('2026-11-04T00:00:00+01:00');
  const streak = run({ at: tue23, status: 'skipped', skipped: 12, lastSkipAt: at('2026-11-04T11:00:00+01:00'), skippedFor: 'x' });
  for (const unit of ['hour', 'day'] as const) {
    const v = routineCalendar(input({ from: wed, to: wed + DAY, unit, runs: [streak], routines: [routine({ paused: true })] }));
    assert.deepEqual(v.items.map((i) => [i.at, i.state, i.count, i.until]), [[wed, 'skipped', 12, at('2026-11-04T11:00:00+01:00')]], unit);
    assert.equal(v.items[0]!.run?.at, tue23, 'the run says when it began');
  }
});

test('by day (week and month), a row is at most four items a day whatever its cron: size goes with days × rows; and the answer has its own cap', () => {
  const from = dayStartOf(NOW);
  const rows = 50;
  const hourly = Array.from({ length: rows }, (_, i) => routine({ id: `h${i}`, name: `h${i}`, schedule: '0 * * * *' }));
  const t0 = performance.now();
  const { value: v, steps } = cronWork(() => routineCalendar(input({ from, to: from + 43 * DAY, unit: 'day', routines: hourly })));
  const ms = performance.now() - t0;
  assert.ok(v.items.length <= rows * 43, `${v.items.length} items`);
  assert.ok(JSON.stringify(v).length < 500_000, `${JSON.stringify(v).length} bytes`);
  // By day, the rest of a day already «×N» is counted, not listed: every row is drawn
  // whole, 43 days of 24 runs but today's up to its noon (13 of them), and nothing is cut.
  const occurrences = projected(v);
  assert.equal(occurrences, rows * (43 * 24 - 13), `${occurrences} occurrences`);
  assert.ok(v.sources.every((s) => s.partialAfter === undefined), 'no row is cut');
  // The work, counted: per row and day four nextRun (the three kept apart and the one that merges)
  // and one more to the next day, each reading the offset once and walking at most an hour of an
  // hourly cron, plus the look and the start: (43 × 5 + 2) × 61 per row, far under the old bound.
  assert.ok(steps <= rows * (43 * 5 + 2) * 61 * MARGIN, `${steps} steps`);
  // Only a safety net, far above any loaded machine: the count above is what is checked.
  assert.ok(ms < 10_000, `${ms} ms`);
  // By hour nothing is counted (each hour is its own item): there the total cap still holds the
  // work, and says where each row stopped.
  const byHour = cronWork(() => routineCalendar(input({ from, to: from + 43 * DAY, unit: 'hour', routines: hourly })));
  assert.ok(projected(byHour.value) <= PROJECTION_TOTAL);
  assert.ok(byHour.steps >= projected(byHour.value), `the count sees the cron's work (${byHour.steps} steps)`);
  assert.ok(byHour.steps <= (PROJECTION_TOTAL + 2 * rows) * 61 * MARGIN, `${byHour.steps} steps`);
  assert.ok(byHour.value.sources.some((s) => s.partialAfter !== undefined));
  // A day with more than three of one state is one item with its count; three stay apart.
  const daily3 = routineCalendar(input({ from, to: from + 2 * DAY, unit: 'day', routines: [routine({ schedule: '0 6,12,18 * * *', lastCheck: from })], now: from }));
  assert.deepEqual(daily3.items.map((i) => i.count ?? 1), [1, 1, 1, 1, 1, 1]);
  const kept = Array.from({ length: 6 }, (_, i) => run({ at: from - DAY + i * H, status: 'ok' }));
  const past = routineCalendar(input({ from: from - DAY, to: from, unit: 'day', runs: kept, routines: [routine({ paused: true })] }));
  assert.deepEqual(past.items.map((i) => [i.count, i.run?.id]), [[6, kept[5]!.id]], 'opens the latest');
  // The answer's cap: past it, the latest are left out and it says from when.
  const many = Array.from({ length: 30 }, (_, i) => routine({ id: `m${i}`, schedule: '0 * * * *' }));
  const big = routineCalendar(input({ from: NOW, to: NOW + 7 * DAY, unit: 'hour', routines: many }));
  assert.equal(big.items.length, MAX_ITEMS);
  assert.ok(big.cutAfter! >= big.items.at(-1)!.at);
});

test('what fell due long ago is never listed: a week overdue under the plan limit costs a few calls, and says the same as the clock', () => {
  const limitedUntil = NOW + H;
  const rows = 50;
  const t0 = performance.now();
  const { value: v, steps } = cronWork(() => routineCalendar(input({ from: NOW, to: NOW + 2 * H, routines: Array.from({ length: rows }, (_, i) => routine({ id: `a${i}`, kind: 'ai', schedule: '* * * * *', lastCheck: NOW - 7 * DAY })), limitedUntil })));
  const ms = performance.now() - t0;
  // Counted, not timed: per row, lastDue halves the week (its first run, the halvings, the last one),
  // then one nextRun per minute from the limit's end to the range's; an every-minute nextRun reads
  // the offset twice (before it walks, and its one minute): 7 700 at most, 7 600 today. Listing the
  // week would be about 20 000 reads per row, a million in all.
  const halving = Math.ceil(Math.log2((limitedUntil - (NOW - 7 * DAY)) / 60_000)) + 2;
  const after = (NOW + 2 * H - limitedUntil) / 60_000 + 1;
  assert.ok(steps <= rows * 2 * (halving + after) * MARGIN, `${steps} steps`);
  assert.ok(steps >= rows * 2 * after, `the count sees the cron's work (${steps} steps)`);
  // Only a safety net: the count above is what is checked.
  assert.ok(ms < 10_000, `${ms} ms`);
  const first = v.items.filter((i) => i.key === 'r-a0');
  assert.deepEqual([first[0]!.at, first[0]!.state, first[0]!.recovered ?? false], [limitedUntil, 'next', false], 'its last due is the minute the limit ends: on time');
});

test('closed to new work: what fell due goes on time when it opens, never «recuperada» nor skipped', () => {
  const v = routineCalendar(input({ from: NOW - DAY, to: NOW + H, routines: [routine({ schedule: '30 * * * *', lastCheck: NOW - 3 * H, missed: 'skip' })], held: true }));
  assert.deepEqual(v.items.map((i) => [i.at, i.recovered ?? false]).slice(0, 1), [[at('2026-11-04T11:30:00+01:00'), false]]);
});

test('lastDue is the last of dueBetween, without listing them (Madrid, both daylight-saving days included)', () => {
  const exprs = ['* * * * *', '*/7 * * * *', '0 * * * *', '30 2 * * *', '0 9 * * 1-5', '15 */3 * * *', '0 0 1 * *', '*/30 * * * *', '0 0 29 2 *'];
  const starts = ['2026-03-28T20:00:00+01:00', '2026-10-24T20:00:00+02:00', '2026-11-04T12:00:00+01:00', '2026-01-31T23:59:00+01:00'].map(at);
  for (const e of exprs) {
    for (const s of starts) {
      for (const len of [30_000, 90 * 60_000, DAY + 37 * 60_000, 6 * DAY]) {
        const all = dueBetween(e, s, s + len);
        assert.ok(all.length < 10_000);
        assert.equal(lastDue(e, s, s + len), all.at(-1) ?? null, `${e} ${new Date(s).toISOString()} +${len}`);
      }
    }
  }
});

test('a scheduled message\'s title is one line', () => {
  const v = routineCalendar(input({ routines: [], scheduled: [{ id: 's1', text: '  Revisa\n\nel   CI\tpor favor ', at: NOW + H, attempts: 0 }] }));
  assert.equal(v.sources[0]!.title, '«Revisa el CI por favor»');
});

test('the month of a very frequent routine is drawn whole: the rest of a day «×N» is counted, the same as listing it', () => {
  const from = dayStartOf(NOW);
  const to = from + 43 * DAY;
  // Every run, listed with nextRun as the scheduler would, with no cap (dueBetween stops at 10 000).
  const list = (expr: string, start: number, end: number) => { const out: number[] = []; for (let t = nextRun(expr, start - 1); t !== null && t < end; t = nextRun(expr, t)) out.push(t); return out; };
  /** Per day, how many runs the calendar draws for a row: from its items' counts. */
  const perDay = (items: { at: number; count?: number }[]) => {
    const out = new Map<number, number>();
    for (const i of items) out.set(dayStartOf(i.at), (out.get(dayStartOf(i.at)) ?? 0) + (i.count ?? 1));
    return out;
  };
  const listedPerDay = (times: number[]) => {
    const out = new Map<number, number>();
    for (const t of times) out.set(dayStartOf(t), (out.get(dayStartOf(t)) ?? 0) + 1);
    return out;
  };
  // A range that ends mid-day too: the last day is counted up to it.
  for (const [expr, end] of [['* * * * *', to], ['*/5 * * * *', to], ['*/7 9-17 * * 1-5', to], ['0,30 * 1,15 * *', to], ['*/10 * 1,15 * 1-5', to], ['15 * * * 0', to], ['0,15,30,45 0-3 * * *', to], ['*/20 * * 11 *', to], ['*/20 * * 12 *', to], ['* * * * *', to - 5 * 3_600_000 - 30_000], ['*/5 * * * *', from + 3 * DAY + 7 * 3_600_000]] as const) {
    const v = routineCalendar(input({ from, to: end, unit: 'day', routines: [routine({ schedule: expr, lastCheck: NOW })] }));
    assert.equal(v.sources[0]!.partialAfter, undefined, `${expr}: not cut`);
    const start = NOW + 60_000;
    assert.deepEqual(perDay(v.items), listedPerDay(list(expr, start, end)), expr);
    // The item of a day opens at its first run and ends at its last.
    for (const i of v.items.filter((x) => (x.count ?? 1) > 1)) {
      const day = list(expr, Math.max(start, dayStartOf(i.at)), Math.min(end, dayStartOf(i.at) + DAY + 3_600_000)).filter((t) => dayStartOf(t) === dayStartOf(i.at));
      assert.deepEqual([i.at, i.until], [day[0], day[day.length - 1]], `${expr} ${new Date(i.at).toISOString()}`);
    }
  }
});

test('countBetween: a day\'s runs counted as listing them would, a day it does not run is 0, and no answer on the days the clocks change', () => {
  const day = (iso: string) => at(iso);
  const cases: [string, string][] = [
    ['* * * * *', '2026-11-04T00:00:00+01:00'], ['*/5 * * * *', '2026-11-04T00:00:00+01:00'],
    ['*/10 * * * 1-5', '2026-11-08T00:00:00+01:00'], ['*/10 * * * 1-5', '2026-11-09T00:00:00+01:00'],
    ['0 * 1,15 * *', '2026-11-15T00:00:00+01:00'], ['0 * 1,15 * *', '2026-11-16T00:00:00+01:00'],
    // Day of month and day of week both given: either one (classic cron). 16 Nov 2026 is a Monday.
    ['0 * 1,15 * 1', '2026-11-16T00:00:00+01:00'], ['0 * 1,15 * 1', '2026-11-17T00:00:00+01:00'],
    // Fixed (minute and hour given), more than three a day; and a month it does not run.
    ['0,15,30,45 0-3 * * *', '2026-11-04T00:00:00+01:00'], ['0 * * 2 *', '2026-11-04T00:00:00+01:00'], ['0 * * 2 *', '2027-02-04T00:00:00+01:00'],
  ];
  for (const [expr, iso] of cases) {
    const start = day(iso);
    // Strictly after `after`: midnight's own run is the one the projection already listed.
    const listed = chain(expr, start, start + DAY).filter((t) => t > start && t < start + DAY);
    const counted = countBetween(expr, start, start + DAY);
    assert.deepEqual(counted, { count: listed.length, last: listed.length ? listed[listed.length - 1]! : null }, `${expr} ${iso}`);
  }
  // On a day the clocks change it says nothing; the projection lists that day with nextRun.
  assert.equal(countBetween('* * * * *', at('2026-10-25T00:00:00+02:00'), at('2026-10-26T00:00:00+01:00')), null);
  assert.equal(countBetween('* * * * *', at('2026-03-29T00:00:00+01:00'), at('2026-03-30T00:00:00+02:00')), null);
  // Past the day's end: no answer either.
  assert.equal(countBetween('* * * * *', at('2026-11-04T00:00:00+01:00'), at('2026-11-05T00:00:01+01:00')), null);
});

test('the days the clocks change are drawn as listing them would, in the month of an every-minute routine and of a fixed one', () => {
  for (const [fromIso, changeIso] of [['2026-10-20T00:00:00+02:00', '2026-10-25T00:00:00+02:00'], ['2026-03-24T00:00:00+01:00', '2026-03-29T00:00:00+01:00']] as const) {
    const from = at(fromIso);
    const to = from + 10 * DAY;
    const change = at(changeIso);
    // Every minute, and a fixed job with more than three a day in the band the clocks change in
    // (its spring run right after the jump, its autumn run once).
    for (const expr of ['* * * * *', '0,30 1,2,3 * * *']) {
      const v = routineCalendar(input({ from, to, now: from - 1, unit: 'day', routines: [routine({ schedule: expr, lastCheck: from - 1 })] }));
      const drawn = new Map<number, number>();
      for (const i of v.items) drawn.set(dayStartOf(i.at), (drawn.get(dayStartOf(i.at)) ?? 0) + (i.count ?? 1));
      const listed = new Map<number, number>();
      for (let t = nextRun(expr, from - 1); t !== null && t < to; t = nextRun(expr, t)) listed.set(dayStartOf(t), (listed.get(dayStartOf(t)) ?? 0) + 1);
      assert.deepEqual(drawn, listed, `${expr} ${changeIso}`);
      if (expr === '* * * * *') assert.ok(listed.get(change) === 23 * 60 || listed.get(change) === 25 * 60, `${listed.get(change)}`);
    }
  }
});

test('in zones where the clocks change at midnight or by half an hour, the count is the listing', async () => {
  // In a process of its own: the zone is read when the process starts. The three at once.
  const script = join(dirname(fileURLToPath(import.meta.url)), 'routine-calendar-zone.script.ts');
  const zones = ['America/Santiago', 'Australia/Lord_Howe', 'Asia/Beirut'];
  const outs = await Promise.all(zones.map((tz) => promisify(execFile)(process.execPath, [script], { env: { ...process.env, TZ: tz }, encoding: 'utf8' })));
  zones.forEach((tz, i) => assert.equal(outs[i]!.stdout.trim(), 'mismatches 0', tz));
});

test('by day, a day with nothing left after it merges costs nothing and never cuts the row', () => {
  const from = dayStartOf(NOW);
  // Four a day, the last at 23:00: once merged, nothing is left to count that day.
  const v = routineCalendar(input({ from, to: from + 10 * DAY, now: from, unit: 'day', routines: [routine({ schedule: '0 6,12,18,23 * * *', lastCheck: from })] }));
  assert.equal(v.sources[0]!.partialAfter, undefined);
  assert.equal(projected(v), 10 * 4);
  assert.deepEqual(v.items.map((i) => i.count), Array.from({ length: 10 }, () => 4));
});
