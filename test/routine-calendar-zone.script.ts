/**
 * Run by test/routine-calendar.test.ts with TZ set: over a whole year, the calendar's
 * month by day for a few crons is compared, day by day, with listing every run with nextRun. Prints
 * «mismatches N». Not a test file itself (its name does not end in .test.ts).
 */
import { routineCalendar } from '../src/core/routine-calendar.ts';
import { nextRun } from '../src/shared/cron.ts';

const dayStartOf = (t: number) => { const d = new Date(t); d.setHours(0, 0, 0, 0); return d.getTime(); };
let mismatches = 0;
const year = new Date(2026, 0, 1).getTime();
for (const expr of ['* * * * *', '*/7 * * * *', '0,30 0,1,2,3 * * *', '15 * 1,15 * 0']) {
  // A year in months of 43 days, as the page asks.
  for (let from = year; from < year + 366 * 864e5; from += 43 * 864e5) {
    const to = from + 43 * 864e5;
    const v = routineCalendar({ from, to, now: from - 1, unit: 'day', routines: [{ id: 'r', name: 'r', kind: 'script', schedule: expr, paused: false, missed: 'once', lastCheck: from - 1 }], runs: [], kept: {}, going: [], scheduled: [], sessions: [], cloud: [], limitedUntil: null });
    const drawn = new Map<number, number>();
    for (const i of v.items) drawn.set(dayStartOf(i.at), (drawn.get(dayStartOf(i.at)) ?? 0) + (i.count ?? 1));
    const listed = new Map<number, number>();
    for (let t = nextRun(expr, from - 1); t !== null && t < to; t = nextRun(expr, t)) listed.set(dayStartOf(t), (listed.get(dayStartOf(t)) ?? 0) + 1);
    for (const day of new Set([...drawn.keys(), ...listed.keys()])) if (drawn.get(day) !== listed.get(day)) mismatches += 1;
    if (v.sources[0]?.partialAfter !== undefined) mismatches += 1;
  }
}
console.log(`mismatches ${mismatches}`);
