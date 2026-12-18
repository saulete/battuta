import type { CalendarItem, CalendarSource, CalendarState } from '../../src/shared/api.ts';
import type { Key, Lang } from '../../src/shared/i18n/t.ts';

/**
 * The calendar's grid: days in the page's local time, built with the calendar's own
 * arithmetic (setDate), never by adding 24 h, so a day of 23 or 25 hours (daylight saving) is still
 * one day. Pure functions: what the screen draws is decided here and tested.
 */

export type CalendarMode = 'day' | 'week' | 'month';
export const MODES: readonly CalendarMode[] = ['day', 'week', 'month'];

/** Midnight of the day `at` falls in, local time. */
export const dayStart = (at: number): number => { const d = new Date(at); d.setHours(0, 0, 0, 0); return d.getTime(); };
/** `n` calendar days after the day of `at` (midnight), whatever their length. */
export const addDays = (at: number, n: number): number => { const d = new Date(dayStart(at)); d.setDate(d.getDate() + n); return d.getTime(); };

/**
 * The first day of the week, 0 Sunday to 6 Saturday, as the locale says (Intl.Locale's week info).
 * The browser's own locale counts when it is of Battuta's language (en-GB starts on Monday, en-US on
 * Sunday); else Battuta's language. Without week info in the browser, Monday (ISO 8601).
 */
export function firstDayOfWeek(lang: Lang, browser: readonly string[] = typeof navigator === 'undefined' ? [] : navigator.languages ?? [navigator.language]): number {
  const tag = browser.find((b) => b.toLowerCase().split(/[-_]/)[0] === lang) ?? lang;
  try {
    const loc = new Intl.Locale(tag) as Intl.Locale & { getWeekInfo?: () => { firstDay: number }; weekInfo?: { firstDay: number } };
    const first = loc.getWeekInfo?.().firstDay ?? loc.weekInfo?.firstDay;
    // Intl counts 1 Monday to 7 Sunday.
    if (typeof first === 'number' && first >= 1 && first <= 7) return first % 7;
  } catch { /* an odd tag: the default */ }
  return 1;
}

/** Midnight of the first day of the week `at` falls in. */
export function weekStart(at: number, first: number): number {
  const d = new Date(dayStart(at));
  return addDays(d.getTime(), -((d.getDay() - first + 7) % 7));
}

/**
 * What a view shows around `anchor`: a day; a week; a month as whole weeks (five or six), so the
 * days of the months on either side fill its first and last rows. At most 42 days: one request.
 */
export function rangeOf(mode: CalendarMode, anchor: number, first: number): { from: number; to: number } {
  if (mode === 'day') { const from = dayStart(anchor); return { from, to: addDays(from, 1) }; }
  if (mode === 'week') { const from = weekStart(anchor, first); return { from, to: addDays(from, 7) }; }
  const d = new Date(anchor);
  const from = weekStart(new Date(d.getFullYear(), d.getMonth(), 1).getTime(), first);
  const next = new Date(d.getFullYear(), d.getMonth() + 1, 1).getTime();
  // Up to the end of the week holding the month's last day.
  const to = weekStart(addDays(next, -1), first);
  return { from, to: addDays(to, 7) };
}

/** The midnights of [from, to). */
export function daysOf(from: number, to: number): number[] {
  const out: number[] = [];
  for (let t = dayStart(from); t < to && out.length < 62; t = addDays(t, 1)) out.push(t);
  return out;
}

/** «Anterior» and «Siguiente»: a day, a week or a month away (the 31st goes to the month's last day). */
export function shift(mode: CalendarMode, anchor: number, dir: 1 | -1): number {
  if (mode === 'day') return addDays(anchor, dir);
  if (mode === 'week') return addDays(anchor, 7 * dir);
  const d = new Date(dayStart(anchor));
  const day = d.getDate();
  d.setDate(1);
  d.setMonth(d.getMonth() + dir);
  const last = new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate();
  d.setDate(Math.min(day, last));
  return d.getTime();
}

/**
 * The look of an item: its run's status, «recuperada» for one that went late and ended well, or
 * «próxima». One that went late and failed shows failed (its tooltip says it was late).
 */
export type Look = CalendarState | 'recovered';
export const lookOf = (i: Pick<CalendarItem, 'state' | 'recovered'>): Look => (i.recovered && i.state === 'ok' ? 'recovered' : i.state);
/** In the legend's order. */
export const LOOKS: readonly Look[] = ['ok', 'failed', 'skipped', 'recovered', 'asked', 'running', 'next'];
export const LOOK_KEY: Record<Look, Key> = {
  ok: 'calendar.state.ok', failed: 'calendar.state.failed', skipped: 'calendar.state.skipped', recovered: 'calendar.state.recovered',
  asked: 'calendar.state.asked', running: 'calendar.state.running', next: 'calendar.state.next',
};

/** One mark on the grid: one item, or several of one row with the same look in one cell. */
export interface Chip { id: string; key: string; look: Look; at: number; until: number; count: number; items: CalendarItem[] }

/** How many of one row with one look a cell shows apart before they become one chip «×N» (the server's day rule too). */
const APART = 3;

/** What each view asks the server for: the day by hours, the week and the month by days. */
export const unitOf = (mode: CalendarMode): 'hour' | 'day' => (mode === 'day' ? 'hour' : 'day');

/**
 * What the calendar reads again for, from what the server pushes: the routines and their runs, the
 * scheduled messages, the sessions' own tasks, the cloud's list, and what holds the AI runs back:
 * the plan limit (held until when) and Battuta closed to new work. Not the clock's 30 s
 * look (`lastCheck`), nor a session's every change: only what moves a mark.
 */
export function calendarInputs(
  routines: { id: string; schedule: string; paused: boolean; kind: string; missed: string; model?: string; assistant?: string; runs: { id: string; status: string; skipped?: number }[] }[],
  scheduled: { id: string; at: number; attempts: number; sending?: boolean }[],
  sessions: { id: string; status: string; crons: { id: string; schedule: string; recurring: boolean }[] }[],
  cloud: { id: string; enabled: boolean; next: number | null; schedule: string | null; runOnceAt: number | null }[],
  hold: { limit: { resetsAt: number | null } | null; gate: { heldUntil: number | null; draining: boolean } | undefined } = { limit: null, gate: undefined },
  /** The assistants' switches: turning one off or on marks its routines as not starting, or not. */
  switches: { claude?: boolean; opencode?: boolean } = {},
): string {
  return JSON.stringify([
    // Its model too: the plan limit only holds Claude's AI runs, so changing it may move a mark.
    routines.map((r) => [r.id, r.schedule, r.paused, r.kind, r.missed, r.model ?? null, r.assistant ?? null, r.runs.map((x) => [x.id, x.status, x.skipped ?? 0])]),
    scheduled.map((x) => [x.id, x.at, x.attempts, !!x.sending]),
    sessions.filter((x) => x.status === 'open' && x.crons.length).map((x) => [x.id, x.crons.map((c) => [c.id, c.schedule, c.recurring])]),
    cloud.map((c) => [c.id, c.enabled, c.next, c.schedule, c.runOnceAt]),
    [hold.limit ? hold.limit.resetsAt ?? 'on' : null, hold.gate?.heldUntil ?? null, !!hold.gate?.draining],
    [switches.claude ?? null, switches.opencode ?? null],
  ]);
}

/** How many times an item stands for: a skipped streak or an hour of an every-minute cron. */
const timesOf = (i: CalendarItem) => i.count ?? 1;

/**
 * The chips of one cell (a day, or an hour of the day view), in time order. A row with more than
 * three of one look there becomes one chip with their count and from-to times, so an every-minute
 * cron is one line, not sixty.
 */
export function chipsOf(items: CalendarItem[]): Chip[] {
  const groups = new Map<string, CalendarItem[]>();
  for (const i of items) {
    const g = `${i.key}|${lookOf(i)}`;
    const list = groups.get(g);
    if (list) list.push(i); else groups.set(g, [i]);
  }
  const out: Chip[] = [];
  for (const list of groups.values()) {
    const merge = list.length > APART;
    for (const part of merge ? [list] : list.map((i) => [i])) {
      const first = part[0]!;
      out.push({
        id: `${first.key}|${first.at}|${lookOf(first)}`, key: first.key, look: lookOf(first), at: first.at,
        until: Math.max(...part.map((i) => i.until ?? i.at)), count: part.reduce((n, i) => n + timesOf(i), 0), items: part,
      });
    }
  }
  return out.sort((a, b) => a.at - b.at || a.key.localeCompare(b.key));
}

/**
 * The items of each day of [from, to), by midnight. A skipped streak goes on the day it began, or on
 * the first day shown if it began before (the server sends it so; an older one is placed there too).
 */
export function byDay(items: CalendarItem[], from: number, to: number): Map<number, CalendarItem[]> {
  const out = new Map<number, CalendarItem[]>(daysOf(from, to).map((d) => [d, []]));
  for (const i of items) out.get(dayStart(Math.max(i.at, from)))?.push(i);
  return out;
}

/** The items of the day starting at `day` by their hour (0 to 23), for the day view; only the hours that have some. One from before goes at 0. */
export function byHour(items: CalendarItem[], day: number): { hour: number; items: CalendarItem[] }[] {
  const end = addDays(day, 1);
  const out = new Map<number, CalendarItem[]>();
  for (const i of items) {
    if (i.at >= end) continue;
    const h = i.at < day ? 0 : new Date(i.at).getHours();
    const list = out.get(h);
    if (list) list.push(i); else out.set(h, [i]);
  }
  return [...out.entries()].sort((a, b) => a[0] - b[0]).map(([hour, list]) => ({ hour, items: list }));
}

/**
 * The local routines whose kept history starts after the view's first day, when older runs were let
 * go: before that date an empty calendar is not «it did not run» (the stored-history limit).
 */
export function historyGaps(sources: CalendarSource[], from: number, now: number): { title: string; since: number }[] {
  if (from >= now) return [];
  return sources.flatMap((s) => (s.cls === 'local' && s.trimmed && typeof s.since === 'number' && s.since > from ? [{ title: s.title, since: s.since }] : []))
    .sort((a, b) => b.since - a.since);
}

/** The title of a view: «6 nov 2026», «3 – 9 nov 2026», «noviembre de 2026». */
export function titleOf(lang: Lang, mode: CalendarMode, from: number, to: number, anchor: number): string {
  if (mode === 'day') return new Intl.DateTimeFormat(lang, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }).format(from);
  if (mode === 'month') return new Intl.DateTimeFormat(lang, { month: 'long', year: 'numeric' }).format(anchor);
  const f = new Intl.DateTimeFormat(lang, { day: 'numeric', month: 'short', year: 'numeric' }) as Intl.DateTimeFormat & { formatRange?: (a: number, b: number) => string };
  const last = addDays(to, -1);
  return f.formatRange ? f.formatRange(from, last) : `${f.format(from)} – ${f.format(last)}`;
}
