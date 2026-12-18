/**
 * How a timeline is walked: its levels (years, months, days), the window slid back and forth, «Ir a»
 * a date, and the filters by entity and by lane. Pure, like its layout (timeline-layout.ts): the
 * chart (timeline.tsx) keeps the state and calls these.
 */
import { parseWhen, zoneOk } from './time.ts';
import { TL, clampWindow, type TimelineEvent, type TimelineLevel } from './timeline-layout.ts';

const DAY = 86_400_000;

/** The levels, from the widest. */
export const LEVELS: readonly TimelineLevel[] = ['year', 'month', 'day'];

/** What each level shows at once: ten years, a year, a month. */
export const LEVEL_SPAN: Readonly<Record<TimelineLevel, number>> = { year: 10 * 365.25 * DAY, month: 365.25 * DAY, day: 31 * DAY };

/** The level a window reads as, when the person did not choose one: by its width. */
export function levelOf(win: readonly [number, number]): TimelineLevel {
  const span = win[1] - win[0];
  return span >= 1.5 * 365.25 * DAY ? 'year' : span >= 45 * DAY ? 'month' : 'day';
}

/** The window of a level around `at`, inside the whole (a whole shorter than it is shown whole). */
export function levelWindow(level: TimelineLevel, at: number, domain: readonly [number, number]): [number, number] {
  const span = LEVEL_SPAN[level];
  return clampWindow([at - span / 2, at + span / 2], domain);
}

/** The window slid by `share` of its own width (1: the next period; -0.25: a quarter back). */
export function panWindow(win: readonly [number, number], domain: readonly [number, number], share: number): [number, number] {
  const d = share * (win[1] - win[0]);
  return clampWindow([win[0] + d, win[1] + d], domain);
}

/** Whether there is time beyond the window that way. */
export function canPan(win: readonly [number, number], domain: readonly [number, number], dir: 1 | -1): boolean {
  return dir === 1 ? win[1] < domain[1] - 1 : win[0] > domain[0] + 1;
}

/** «Ir a» takes a date of a year, a month or a day: «2025», «2025-04», «2025-04-02». */
const GO_TO = /^\d{4}(-\d{2}(-\d{2})?)?$/;

/**
 * The window that «Ir a» opens: centred on the date, as close as what it says. A year is shown by
 * its months, a month by its days, a day within its month (or closer, if the window already was).
 * `null` for what is not a date of those three forms.
 */
export function goToWindow(text: string, win: readonly [number, number], domain: readonly [number, number], timeZone: string): { window: [number, number]; level: TimelineLevel } | null {
  const t = text.trim();
  if (!GO_TO.test(t)) return null;
  const m = parseWhen(t, zoneOk(timeZone) ? timeZone : 'UTC');
  if (!m) return null;
  const level: TimelineLevel = m.precision === 'year' ? 'month' : 'day';
  const span = m.precision === 'day' ? Math.min(win[1] - win[0], LEVEL_SPAN.day) : LEVEL_SPAN[level];
  const at = (m.start + m.end) / 2;
  return { window: clampWindow([at - span / 2, at + span / 2], domain), level };
}

/** The least window: ten minutes when a fact says an hour; two days when none does (no hours to see). */
export function minSpanOf(events: readonly TimelineEvent[], timeZone: string): number {
  const zone = zoneOk(timeZone) ? timeZone : 'UTC';
  return events.some((e) => parseWhen(e.when, zone)?.hasTime) ? TL.minSpan : TL.hourView;
}

/** The entities the facts name, each once, by name. */
export function entitiesOf(events: readonly TimelineEvent[], lang: string): { id: string; label: string }[] {
  const seen = new Map<string, string>();
  for (const e of events) for (const x of e.entities ?? []) if (!seen.has(x.id)) seen.set(x.id, x.label);
  return [...seen].map(([id, label]) => ({ id, label })).sort((a, b) => a.label.localeCompare(b.label, lang) || (a.id < b.id ? -1 : 1));
}

/**
 * The facts left by the page's filter (`visible`) and the chart's own (an entity, a lane), together;
 * `null` when nothing is filtered.
 */
export function filterVisible(events: readonly TimelineEvent[], f: { visible?: ReadonlySet<string> | null; entity?: string; lane?: string }): ReadonlySet<string> | null {
  if (!f.entity && !f.lane) return f.visible ?? null;
  return new Set(events.filter((e) => (!f.visible || f.visible.has(e.id))
    && (!f.lane || e.lane === f.lane)
    && (!f.entity || (e.entities ?? []).some((x) => x.id === f.entity))).map((e) => e.id));
}
