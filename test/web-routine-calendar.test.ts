import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import { button, fakeServer, settle, stateOf, text, EMPTY_STATE_ROUTES } from './web-dom.ts';
import {
  addDays, byDay, byHour, calendarInputs, chipsOf, dayStart, daysOf, firstDayOfWeek, historyGaps, rangeOf, shift, titleOf, unitOf, weekStart, lookOf,
} from '../web/src/routine-calendar.ts';
import type { CalendarItem, CalendarView } from '../src/shared/api.ts';

// The grid is in the page's local time: this file runs in its own process.
process.env.TZ = 'Europe/Madrid';

const at = (s: string) => new Date(s).getTime();
const H = 3_600_000;

test('days are calendar days: across daylight saving a day is 23 or 25 hours and still one day', () => {
  const sat = at('2026-10-24T15:00:00+02:00');
  assert.equal(dayStart(sat), at('2026-10-24T00:00:00+02:00'));
  assert.equal(addDays(sat, 1), at('2026-10-25T00:00:00+02:00'));
  assert.equal(addDays(sat, 2) - addDays(sat, 1), 25 * H);
  assert.equal(addDays(at('2026-03-28T12:00:00+01:00'), 2) - addDays(at('2026-03-28T12:00:00+01:00'), 1), 23 * H);
  assert.equal(daysOf(addDays(sat, -3), addDays(sat, 4)).length, 7);
});

test('the week starts as the locale says: Monday in es and en-GB, Sunday in en-US; Monday without week info', () => {
  assert.equal(firstDayOfWeek('es', []), 1);
  assert.equal(firstDayOfWeek('en', ['en-GB']), 1);
  assert.equal(firstDayOfWeek('en', ['en-US', 'es-ES']), 0);
  // The browser in another language: Battuta's own.
  assert.equal(firstDayOfWeek('es', ['en-US']), 1);
  const thu = at('2026-11-05T10:00:00+01:00');
  assert.equal(weekStart(thu, 1), at('2026-11-02T00:00:00+01:00'));
  assert.equal(weekStart(thu, 0), at('2026-11-01T00:00:00+01:00'));
  assert.equal(weekStart(at('2026-11-01T10:00:00+01:00'), 1), at('2026-10-26T00:00:00+01:00'), 'a Sunday belongs to the week before');
});

test('the ranges: a day, a week (seven days, one of them 25 h) and a month as whole weeks, never more than one request', () => {
  const thu = at('2026-11-05T10:00:00+01:00');
  assert.deepEqual(rangeOf('day', thu, 1), { from: at('2026-11-05T00:00:00+01:00'), to: at('2026-11-06T00:00:00+01:00') });
  const autumn = rangeOf('week', at('2026-10-22T10:00:00+02:00'), 1);
  assert.equal(autumn.to - autumn.from, 7 * 24 * H + H);
  const nov = rangeOf('month', thu, 1);
  assert.equal(nov.from, at('2026-10-26T00:00:00+01:00'));
  assert.equal(nov.to, at('2026-12-07T00:00:00+01:00'));
  assert.equal(daysOf(nov.from, nov.to).length, 42);
  // February 2027 from a Monday: four whole weeks… plus the weeks around it.
  assert.equal(daysOf(...Object.values(rangeOf('month', at('2027-02-10T10:00:00+01:00'), 1)) as [number, number]).length % 7, 0);
  for (const m of ['day', 'week', 'month'] as const) {
    for (let k = 0; k < 24; k++) {
      const r = rangeOf(m, addDays(at('2026-01-01T10:00:00+01:00'), k * 17), 1);
      assert.ok(r.to - r.from <= 43 * 24 * H, `${m} ${k}`);
    }
  }
});

test('«Anterior» and «Siguiente» move a day, a week or a month; the 31st goes to the month\'s last day', () => {
  const jan31 = at('2027-01-31T10:00:00+01:00');
  assert.equal(shift('month', jan31, 1), at('2027-02-28T00:00:00+01:00'));
  assert.equal(shift('month', jan31, -1), at('2026-12-31T00:00:00+01:00'));
  assert.equal(shift('week', at('2026-10-22T10:00:00+02:00'), 1), at('2026-10-29T00:00:00+01:00'));
  assert.equal(shift('day', at('2026-10-25T10:00:00+01:00'), -1), at('2026-10-24T00:00:00+02:00'));
});

const item = (key: string, when: number, state: CalendarItem['state'], over: Partial<CalendarItem> = {}): CalendarItem => ({ key, at: when, state, ...over });

test('a cell\'s chips: up to three of one row and look apart, more as one chip with their count and times', () => {
  const day = at('2026-11-05T00:00:00+01:00');
  const hourly = Array.from({ length: 8 }, (_, i) => item('r-a', day + (9 + i) * H, 'next', { count: 60, until: day + (9 + i) * H + 59 * 60_000 }));
  const chips = chipsOf([item('r-b', day + 7 * H, 'ok'), item('r-b', day + 8 * H, 'failed'), ...hourly, item('r-c', day + 6 * H, 'skipped', { count: 4 })]);
  assert.deepEqual(chips.map((c) => [c.key, c.look, c.count]), [['r-c', 'skipped', 4], ['r-b', 'ok', 1], ['r-b', 'failed', 1], ['r-a', 'next', 480]]);
  const merged = chips.at(-1)!;
  assert.equal(merged.at, day + 9 * H);
  assert.equal(merged.until, day + 16 * H + 59 * 60_000);
  assert.equal(chipsOf(hourly.slice(0, 3)).length, 3, 'three stay apart');
  assert.equal(lookOf({ state: 'ok', recovered: true }), 'recovered');
  assert.equal(lookOf({ state: 'failed', recovered: true }), 'failed');
  // By day: a streak on the day it began.
  const per = byDay(chips.flatMap((c) => c.items), day, addDays(day, 2));
  assert.equal(per.get(day)!.length, 11);
  assert.equal(per.get(addDays(day, 1))!.length, 0);
});

test('a streak from before the days shown goes on the first day, and at 0 h in the day view, never on another day or hour', () => {
  const wed = at('2026-11-04T00:00:00+01:00');
  const streak = item('r-a', at('2026-11-03T23:00:00+01:00'), 'skipped', { count: 12, until: at('2026-11-04T11:00:00+01:00') });
  const later = item('r-b', at('2026-11-04T23:00:00+01:00'), 'ok');
  const per = byDay([streak, later], wed, addDays(wed, 7));
  assert.deepEqual(per.get(wed)!.map((i) => i.key), ['r-a', 'r-b']);
  assert.deepEqual(byHour([streak, later], wed).map((h) => [h.hour, h.items.map((i) => i.key)]), [[0, ['r-a']], [23, ['r-b']]]);
  // An item of the next day is not this day's.
  assert.deepEqual(byHour([item('r-c', addDays(wed, 1) + H, 'next')], wed), []);
  assert.deepEqual([unitOf('day'), unitOf('week'), unitOf('month')], ['hour', 'day', 'day']);
});

test('the calendar reads again for what moves a mark, not for the clock\'s look every 30 s nor a session\'s every change', () => {
  const r = { id: 'r1', schedule: '0 7 * * *', paused: false, kind: 'ai', missed: 'once', lastCheck: 1, runs: [{ id: 'x', status: 'running' }] };
  const s = { id: 's', status: 'open', state: 'idle', crons: [{ id: 'c', schedule: '0 9 * * *', recurring: true }] };
  const base = calendarInputs([r], [], [s], []);
  const looked = { ...r, lastCheck: 2 };
  const working = { ...s, state: 'running' };
  assert.equal(calendarInputs([looked], [], [working], []), base);
  assert.notEqual(calendarInputs([{ ...r, runs: [{ id: 'x', status: 'ok' }] }], [], [s], []), base);
  assert.notEqual(calendarInputs([r], [], [{ ...s, crons: [] }], []), base);
  assert.notEqual(calendarInputs([r], [{ id: 'm', at: 5, attempts: 0 }], [s], []), base);
  // A plan limit or a hold that starts, moves or ends: the AI runs' times change.
  const limited = calendarInputs([r], [], [s], [], { limit: { resetsAt: 10 }, gate: undefined });
  assert.notEqual(limited, base);
  assert.notEqual(calendarInputs([r], [], [s], [], { limit: { resetsAt: 20 }, gate: undefined }), limited);
  assert.notEqual(calendarInputs([r], [], [s], [], { limit: null, gate: { heldUntil: 5, draining: false } }), base);
  assert.equal(calendarInputs([r], [], [s], [], { limit: null, gate: { heldUntil: null, draining: false } }), base);
});

test('the stored-history note: only routines that let older runs go, and only when the view starts before their oldest', () => {
  const now = at('2026-11-05T12:00:00+01:00');
  const sources = [
    { key: 'r-a', cls: 'local' as const, title: 'a', since: now - 3 * 24 * H, trimmed: true },
    { key: 'r-b', cls: 'local' as const, title: 'b', since: now - 3 * 24 * H, trimmed: false },
    { key: 'r-c', cls: 'local' as const, title: 'c', since: now - 30 * 24 * H, trimmed: true },
  ];
  assert.deepEqual(historyGaps(sources, now - 7 * 24 * H, now).map((g) => g.title), ['a']);
  assert.deepEqual(historyGaps(sources, now - 60 * 24 * H, now).map((g) => g.title), ['a', 'c']);
  assert.deepEqual(historyGaps(sources, now + 24 * H, now), [], 'a view all to come needs no note');
});

test('titles: the day, the week as a range, the month', () => {
  const nov = rangeOf('week', at('2026-11-05T10:00:00+01:00'), 1);
  assert.match(titleOf('es', 'week', nov.from, nov.to, nov.from), /2.*8.*nov.*2026/);
  assert.match(titleOf('es', 'month', 0, 0, at('2026-11-05T10:00:00+01:00')), /noviembre.*2026/);
});

// — The screen, with the page's code in jsdom and a fake server, on a Thursday at noon —
const NOW = at('2026-11-05T12:00:00+01:00');
const runOk = { id: 'run1', routineId: 'r1', at: NOW - 24 * H, status: 'ok' as const, recovered: false, seen: true, said: 'Hecho' };
const calendar = (from: number, to: number, unit: 'hour' | 'day'): CalendarView => ({
  from, to, unit, now: NOW, kept: 50,
  sources: [
    { key: 'r-r1', cls: 'local', title: 'resumen-correo', kind: 'ai', since: NOW - 2 * 24 * H, trimmed: true },
    { key: 's-s1', cls: 'scheduled', title: '«Revisa el CI»' },
  ],
  items: [
    { key: 'r-r1', at: runOk.at, state: 'ok', run: runOk },
    { key: 'r-r1', at: NOW + H, state: 'next' },
    { key: 's-s1', at: NOW + 2 * H, state: 'next' },
  ].filter((i) => i.at >= from && i.at < to) as CalendarItem[],
});
const server = fakeServer({
  ...EMPTY_STATE_ROUTES,
  'GET /api/routines': { routines: [{ id: 'r1', name: 'resumen-correo', projectPath: '/w/demo', kind: 'ai', prompt: 'x', schedule: '0 7 * * *', missed: 'once', notify: 'problems', paused: false, createdAt: 1, lastCheck: 1, next: NOW + H, runs: [] }], scheduled: [], proposals: [], attention: [] },
  'GET /api/routines/calendar': (c: { query: URLSearchParams }) => calendar(Number(c.query.get('from')), Number(c.query.get('to')), c.query.get('unit') as 'hour' | 'day'),
});

test('the calendar opens on the week, only reads, and a past run opens in its routine\'s detail as it was', async () => {
  mock.timers.enable({ apis: ['Date', 'setInterval'], now: NOW });
  const { appState, t } = await import('../web/src/store.ts');
  const { loadRoutines } = await import('../web/src/routines.ts');
  const { render, h } = await import('preact');
  const { act } = await import('preact/test-utils');
  const { Routines } = await import('../web/src/screens/routines/index.ts');
  appState.value = stateOf({ lang: 'es' });
  await loadRoutines();
  const tr = t.value;
  location.hash = '#/routines/calendar';
  await settle();
  const box = document.createElement('div');
  document.body.append(box);
  await act(async () => { render(h(Routines, {}), box); });
  await act(() => settle(20));
  assert.deepEqual(server.calls.filter((c) => c.method !== 'GET'), [], 'GETs only');
  const asked = server.to('GET /api/routines/calendar');
  assert.ok(asked.length >= 1);
  assert.equal(Number(asked[0]!.query.get('to')) - Number(asked[0]!.query.get('from')) >= 7 * 24 * H - H, true, 'a week');
  assert.equal(box.querySelectorAll('.cal-week .cal-day').length, 7);
  assert.equal(asked[0]!.query.get('unit'), 'day');
  // With «Todas» the only-to-come rule is a sign in the legend, not a line.
  assert.equal(box.querySelector('.cal-info')?.getAttribute('aria-label'), tr('calendar.pastNote'));
  assert.ok(![...box.querySelectorAll('.cal-note')].some((n) => text(n) === tr('calendar.pastNote')));
  assert.equal(box.querySelector('.cal-bar .cal-list')?.textContent, tr('calendar.toList'), '«‹ Lista» on top, the way back');
  // The note: history kept only from two days ago, and the view starts before.
  assert.equal(Number(asked[0]!.query.get('from')), at('2026-11-02T00:00:00+01:00'), 'from Monday');
  assert.match(text(box.querySelector('.cal-note')), /«resumen-correo», desde el/);
  // The class filter applies here too.
  // Each filter carries its count after its name: picked by which filter it is, in «Filtros».
  await act(async () => { box.querySelector<HTMLButtonElement>('.ds-filter-trigger')!.click(); });
  await act(async () => { box.querySelector<HTMLInputElement>('.rt-filter2 input[data-filter=scheduled]')!.click(); });
  assert.deepEqual([...box.querySelectorAll('.cal-chip-name')].map((x) => x.textContent), ['«Revisa el CI»']);
  assert.ok([...box.querySelectorAll('.cal-note')].some((n) => text(n) === tr('calendar.pastNote')), 'with Programado, the line');
  await act(async () => { box.querySelector<HTMLInputElement>('.rt-filter2 input[data-filter=all]')!.click(); });
  // Month and back.
  await act(async () => { button(box.querySelector('.cal-bar [role="radiogroup"]')!, tr('calendar.mode.month')).click(); });
  await act(() => settle(20));
  assert.ok(box.querySelectorAll('.cal-month .cal-cell').length >= 28);
  await act(async () => { button(box.querySelector('.cal-bar [role="radiogroup"]')!, tr('calendar.mode.week')).click(); });
  await act(() => settle(20));
  // Yesterday's run opens in its routine's detail, on top, as it was.
  const past = [...box.querySelectorAll<HTMLButtonElement>('.cal-chip.look-ok')];
  assert.equal(past.length, 1);
  await act(async () => { past[0]!.click(); });
  await act(() => settle(20));
  assert.equal(location.hash, '#/routines/r-r1?tab=runs');
  assert.match(text(box.querySelector('.ac-canvas .rc-runs')), /Hecho/, 'the run, in its routine\'s runs');
  // Another address lets it go.
  location.hash = '#/routines';
  await act(() => settle(20));
  const { focusedRun } = await import('../web/src/routines.ts');
  assert.equal(focusedRun.value, null);
  assert.deepEqual(server.calls.filter((c) => c.method !== 'GET'), [], 'still GETs only');
  await act(async () => { render(null, box); });
  mock.timers.reset();
});
