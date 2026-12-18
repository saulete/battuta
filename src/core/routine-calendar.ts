import { countBetween, lastDue, nextRun, parseCron } from '../shared/cron.ts';
import { dueOutcome, MAX_ATTEMPTS, RUNS_KEPT, spendsClaudePlan, type DefaultModelOf, type Routine, type Run, type Scheduled } from './routines.ts';
import type { CloudRoutine } from './cloud.ts';
import type { CalendarItem, CalendarSource, CalendarUnit, CalendarView, RunView } from '../shared/api.ts';

/**
 * Rutinas en un calendario (spec 6): what happened and what will happen in [from, to).
 * Pure: the caller hands over what Battuta holds now. The past is the runs Battuta kept; what is to
 * come is projected with the scheduler's own cron (`nextRun`, `lastDue`) and its own rule for what
 * fell due late (`dueOutcome`), so the calendar says what the clock will do.
 *
 * What one request costs is bounded twice: the projection by occurrences computed (per row and in
 * total), and the answer by items. Items are grouped by cell: by hour for the day view; by day for
 * the week and the month, where a row with more than three of one state in a day is one item with
 * its count (the page's own rule), so the size goes with days × rows, not with how often they run.
 */

/** The longest range one request may ask for: a month's grid (six weeks) and a day of daylight saving. */
export const CALENDAR_MAX_RANGE_MS = 43 * 864e5;
/** Occurrences projected for one row in one request: a week of an every-minute cron (10 080) fits. */
export const PROJECTION_PER_SOURCE = 12_000;
/** And for all rows together (about 100 ms at worst): past it, the rest are drawn as far as they got. */
export const PROJECTION_TOTAL = 25_000;
/** Items in one answer, whatever they stand for: past it, the latest are left out and the answer says from when. */
export const MAX_ITEMS = 4_000;
/** How many of one row and state a cell keeps apart before they become one item: in an hour, one; in a day, three. */
export const APART: Record<CalendarUnit, number> = { hour: 1, day: 3 };

export interface CalendarInput {
  from: number;
  to: number;
  now: number;
  /** The cell items are grouped by (default: hour). */
  unit?: CalendarUnit;
  routines: Pick<Routine, 'id' | 'name' | 'kind' | 'schedule' | 'paused' | 'missed' | 'lastCheck' | 'model' | 'assistant' | 'template'>[];
  /** The kept runs of the range (Routines.runsBetween). */
  runs: Run[];
  /** Per routine, how many runs it keeps and the oldest. */
  kept: Record<string, { oldest: number; count: number }>;
  /** Routines with a run still going (running, or waiting for an answer). */
  going: string[];
  scheduled: Pick<Scheduled, 'id' | 'text' | 'at' | 'attempts' | 'sending'>[];
  /** Open sessions and their own scheduled tasks (they die with the process). */
  sessions: { id: string; crons: { id: string; schedule: string; recurring: boolean; prompt: string }[] }[];
  cloud: CloudRoutine[];
  /** Until when the plan limit holds: Claude AI runs wait for it (spec 6). */
  limitedUntil: number | null;
  /** The default model of each assistant: a template without a model runs with it, held only when it is Claude's. */
  defaultModel?: DefaultModelOf;
  /** A routine whose assistant is turned off here: drawn as not starting, never as held. */
  assistantOff?: (r: Pick<Routine, 'kind' | 'assistant'>) => boolean;
  /** Battuta is closed to new work: what fell due goes on time when it opens. */
  held?: boolean;
}

/**
 * The start of the local hour or day an instant falls in, as an instant. The hour by its own
 * minutes, so the hour that repeats when the clocks go back is two hours, not one (setMinutes would
 * pick the first); the day by midnight (the clocks never change at midnight here).
 */
const hourOf = (t: number) => { const d = new Date(t); return t - (d.getMinutes() * 60_000 + d.getSeconds() * 1000 + d.getMilliseconds()); };
const dayOf = (t: number) => { const d = new Date(t); d.setHours(0, 0, 0, 0); return d.getTime(); };
const cellOf = (unit: CalendarUnit) => (unit === 'day' ? dayOf : hourOf);

/**
 * What is to come of one row, grouped by cell as it is computed: a cell keeps up to `APART` apart,
 * then they become one item with its count, so an every-minute cron is never sixty items an hour.
 * `budget` is shared by the whole request.
 */
class Projection {
  readonly items: CalendarItem[] = [];
  private used = 0;
  private cell: number | null = null;
  private apart: number[] = [];
  private merged: CalendarItem | null = null;
  private readonly key: string;
  private readonly unit: CalendarUnit;
  private readonly budget: { left: number };
  constructor(key: string, unit: CalendarUnit, budget: { left: number }) { this.key = key; this.unit = unit; this.budget = budget; }

  add(at: number): void {
    const cell = cellOf(this.unit)(at);
    if (cell !== this.cell) { this.flush(); this.cell = cell; }
    if (this.merged) { this.merged.count = (this.merged.count ?? 1) + 1; this.merged.until = at; return; }
    this.apart.push(at);
    if (this.apart.length > APART[this.unit]) { this.merged = { key: this.key, at: this.apart[0]!, state: 'next', count: this.apart.length, until: at }; this.apart = []; }
  }

  /** One item as it is (the run that goes late at the clock's next look): never grouped. */
  alone(item: CalendarItem): void {
    this.flush();
    this.items.push(item);
  }

  private flush(): void {
    for (const at of this.apart) this.items.push({ key: this.key, at, state: 'next' });
    if (this.merged) this.items.push(this.merged);
    this.apart = [];
    this.merged = null;
  }

  done(): CalendarItem[] {
    this.flush();
    return this.items;
  }

  /** One more occurrence allowed? */
  private step(): boolean {
    if (this.used >= PROJECTION_PER_SOURCE || this.budget.left <= 0) return false;
    this.used += 1;
    this.budget.left -= 1;
    return true;
  }

  /**
   * Every occurrence of `expr` in [start, end), or up to the budget; the time it stopped at, if it
   * did. By day (the week and the month), once a day is one item «×N», the rest of that day is
   * counted, not listed: one step of the budget, so an every-minute routine fills the
   * whole month. On a day the clocks change it is listed as before.
   */
  cron(expr: string, start: number, end: number, once = false): number | undefined {
    // nextRun is strictly after its argument, at whole minutes: one ms before `start` includes it.
    let t = nextRun(expr, start - 1);
    // A day countBetween cannot count (the clocks change in it): listed, and not asked again.
    let listedDay: number | null = null;
    while (t !== null && t < end) {
      if (!this.step()) return t;
      this.add(t);
      if (once) return undefined;
      if (this.unit === 'day' && this.merged && listedDay !== dayOf(t)) {
        const d = new Date(t);
        const stop = Math.min(new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1).getTime(), end);
        const rest = countBetween(expr, t, stop);
        if (rest) {
          // Nothing left that day: nothing to pay for (and the row is not cut for it).
          if (rest.count && rest.last !== null) {
            // Cut here: from its next run (within this day, since some are left).
            if (!this.step()) { const n = nextRun(expr, t); return n !== null && n < end ? n : undefined; }
            this.merged.count = (this.merged.count ?? 1) + rest.count;
            this.merged.until = rest.last;
          }
          if (stop >= end) break;
          t = nextRun(expr, stop - 1);
          continue;
        }
        listedDay = dayOf(t);
      }
      t = nextRun(expr, t);
    }
    return undefined;
  }
}

/** Kept runs by cell (the week and the month): more than `APART` of one row and state in a day are one item, opening the latest. */
function groupKept(items: CalendarItem[], unit: CalendarUnit): CalendarItem[] {
  if (unit === 'hour') return items;
  const groups = new Map<string, CalendarItem[]>();
  for (const i of items) {
    const g = `${i.key}|${i.state}|${i.recovered ? 1 : 0}|${dayOf(i.at)}`;
    const list = groups.get(g);
    if (list) list.push(i); else groups.set(g, [i]);
  }
  return [...groups.values()].flatMap((list) => {
    if (list.length <= APART[unit]) return list;
    const latest = list.reduce((a, b) => (b.at > a.at ? b : a));
    return [{
      key: latest.key, state: latest.state, ...(latest.recovered ? { recovered: true } : {}),
      at: Math.min(...list.map((i) => i.at)), until: Math.max(...list.map((i) => i.until ?? i.at)),
      count: list.reduce((n, i) => n + (i.count ?? 1), 0), ...(latest.run ? { run: latest.run } : {}),
    }];
  });
}

export function routineCalendar(x: CalendarInput): CalendarView {
  const { from, to, now } = x;
  const unit = x.unit ?? 'hour';
  const sources: CalendarSource[] = [];
  let items: CalendarItem[] = [];
  const budget = { left: PROJECTION_TOTAL };
  const going = new Set(x.going);
  const ahead = Math.max(from, now);

  // — Local routines: the kept runs, then what the clock will start —
  const known = new Set(x.routines.map((r) => r.id));
  const kept: CalendarItem[] = [];
  for (const run of x.runs) {
    if (!known.has(run.routineId)) continue;
    const key = `r-${run.routineId}`;
    const view = run as RunView;
    // A skipped streak that began before the range is drawn on its first day, with its whole span.
    if (run.status === 'skipped') kept.push({ key, at: Math.max(run.at, from), state: 'skipped', run: view, count: run.skipped ?? 1, until: run.lastSkipAt ?? run.at });
    else kept.push({ key, at: Math.max(run.at, from), state: run.status, run: view, ...(run.recovered ? { recovered: true } : {}) });
  }
  items.push(...groupKept(kept, unit));
  for (const r of x.routines) {
    const key = `r-${r.id}`;
    const k = x.kept[r.id];
    const off = !!x.assistantOff?.(r);
    const source: CalendarSource = { key, cls: 'local', title: r.name, kind: r.kind, since: k?.oldest ?? null, trimmed: (k?.count ?? 0) >= RUNS_KEPT, ...(going.has(r.id) ? { going: true } : {}), ...(off ? { assistantOff: true } : {}) };
    sources.push(source);
    if (r.paused || !parseCron(r.schedule)) continue;
    const p = new Projection(key, unit, budget);
    // The clock's next look: what fell due since its last one starts once (spec 6), now or, for a
    // Claude AI run under the plan limit, when the limit ends; on time, late («recuperada») or skipped.
    // Only the last one counts, so the window is never listed (it can be days long). OpenCode's, or
    // another provider's model, is not held by Claude's plan (spec 6).
    const held = !off && spendsClaudePlan(r, x.defaultModel) && x.limitedUntil !== null && x.limitedUntil > now ? x.limitedUntil : null;
    const look = held ?? now;
    const last = lastDue(r.schedule, r.lastCheck, look);
    if (last !== null) {
      const outcome = dueOutcome(r.missed, last, look, x.held);
      // On time it starts within the clock's 30 s, so at its own minute; held, when the limit ends.
      const at = outcome === 'on-time' && held === null ? last : look;
      // Alone, never grouped with the ones after it: it is due already (before «now»), they are not.
      if (outcome !== 'skip' && at >= from && at < to) p.alone({ key, at, state: 'next', ...(outcome === 'recovered' ? { recovered: true } : {}) });
    }
    // Then every time it is due after that look.
    const stopped = p.cron(r.schedule, Math.max(look + 1, r.lastCheck + 1, from), to);
    if (stopped !== undefined) source.partialAfter = stopped;
    items.push(...p.done());
  }

  // — Scheduled messages: once, at their time; one that gave up after its tries, failed —
  for (const s of x.scheduled) {
    if (s.at < from || s.at >= to) continue;
    const key = `s-${s.id}`;
    sources.push({ key, cls: 'scheduled', title: `«${s.text.replace(/\s+/g, ' ').trim().slice(0, 60)}»` });
    items.push({ key, at: s.at, state: s.attempts >= MAX_ATTEMPTS ? 'failed' : s.sending ? 'running' : 'next' });
  }

  // — A session's own tasks, while it is open: a one-off only once —
  for (const s of x.sessions) {
    for (const c of s.crons) {
      if (!parseCron(c.schedule) || ahead >= to) continue;
      const key = `c-${s.id}-${c.id}`;
      const source: CalendarSource = { key, cls: 'session', title: c.prompt.split(/[:\n]/)[0]!.replace(/\s+/g, ' ').trim().slice(0, 60) };
      const p = new Projection(key, unit, budget);
      const stopped = p.cron(c.schedule, ahead, to, !c.recurring);
      if (stopped !== undefined) source.partialAfter = stopped;
      const mine = p.done();
      if (!mine.length) continue;
      sources.push(source);
      items.push(...mine);
    }
  }

  // — The cloud's: its next run, as claude.ai said it; further ones only when its cron, read here,
  // gives that same next (its time zone is the cloud's, not known here otherwise) —
  for (const c of x.cloud) {
    if (!c.enabled) continue;
    const key = `n-${c.id}`;
    const source: CalendarSource = { key, cls: 'cloud', title: c.name || c.id };
    const at = c.next ?? c.runOnceAt;
    const first = at === null ? null : Math.floor(at / 60_000) * 60_000;
    const p = new Projection(key, unit, budget);
    if (first !== null && c.schedule && parseCron(c.schedule) && nextRun(c.schedule, first - 1) === first) {
      const stopped = p.cron(c.schedule, Math.max(ahead, first), to);
      if (stopped !== undefined) source.partialAfter = stopped;
    } else if (at !== null && at >= ahead && at < to) {
      p.add(at);
    }
    const mine = p.done();
    if (!mine.length) continue;
    sources.push(source);
    items.push(...mine);
  }

  items.sort((a, b) => a.at - b.at);
  // The answer's own bound: the latest are left out, and the page says from when.
  let cutAfter: number | undefined;
  if (items.length > MAX_ITEMS) { cutAfter = items[MAX_ITEMS]!.at; items = items.slice(0, MAX_ITEMS); }
  return { from, to, now, unit, sources, items, kept: RUNS_KEPT, ...(cutAfter !== undefined ? { cutAfter } : {}) };
}
