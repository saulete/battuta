/**
 * Where a timeline draws each fact: its lane, its place in time, its row and its label, the «+N»
 * groups for what has no room, and the ticks of the axis. Pure: the same facts, window and width give
 * the same drawing, in any zone the machine is in. `TimelineChart` (timeline.tsx) only paints it.
 */
import { fitText, textWidth, type ChartColor } from './scale.ts';
import { clusterRuns, packLabels } from './label-pack.ts';
import { formatDay, formatHour, formatWhen, parseWhen, partsIn, tickLabels, timeTicks, wallToUtc, zoneOk, type Moment, type TickUnit } from './time.ts';

export interface TimelineEvent {
  id: string;
  /** The lane's id. */
  lane: string;
  title: string;
  /** As a page writes it: «2024», «2024-03», «2024-03-12», «2024-03-12T12:30», «…T11:30:00Z». */
  when: string;
  /** Not settled: one source says one thing and another, another. Hatched. */
  disputed?: boolean;
  /** One more line, in the tip and the list. */
  detail?: string;
  /** Added by a session and not yet looked at by a person: a dashed outline, and said in the detail. */
  unreviewed?: boolean;
  /** Who or what it is about: offered as a filter, and named in its detail. */
  entities?: readonly { id: string; label: string }[];
  /** Where it comes from, in its detail; a link opens in a new tab. */
  source?: { label: string; url?: string };
}

/** How close a timeline looks: the whole by years, a year by months, a month by days. */
export type TimelineLevel = 'year' | 'month' | 'day';

export interface TimelineLane {
  id: string;
  label: string;
  /** Its hue; without it, the lane's place in the palette. */
  color?: ChartColor;
}

/** Sizes of the drawing, in px. */
export const TL = {
  axis: 44,
  row: 30,
  pill: 22,
  pad: 8,
  /** The most rows a lane takes before its facts are counted in a «+N» (the last row is for those). */
  rows: 5,
  font: 13,
  /** The longest label; past it, «…» and the whole title in the tip. */
  maxLabel: 300,
  /** The mark's radius, and how far into the pill it sits. */
  mark: 4,
  lead: 13,
  gap: 8,
  /** The least window: ten minutes. */
  minSpan: 600_000,
  /** Under this window a fact with an hour is drawn at its hour, and the axis may write hours. */
  hourView: 2 * 86_400_000,
} as const;

export interface LaneBox {
  id: string;
  label: string;
  color: ChartColor;
  /** Top, from the top of the plot (under the axis), and height. */
  y: number;
  h: number;
  rows: number;
  count: number;
}

interface MarkBase {
  id: string;
  lane: string;
  laneIndex: number;
  row: number;
  /** The label's box, in plot px. */
  x0: number;
  x1: number;
}

export interface EventMark extends MarkBase {
  kind: 'event';
  /** Where it is in time: its middle. */
  x: number;
  /** What its date covers (a month, a year): a whisker from here to there. */
  spanX0: number;
  spanX1: number;
  /**
   * Drawn as a point: what its date covers is too short to see at this zoom (a day over years). A
   * month, or a day among hours, is a ring with its whisker.
   */
  precise: boolean;
  /** Its label is written; otherwise it is counted in a «+N». */
  labelled: boolean;
  label: string;
  side: 'right' | 'left';
  /** Filtered out: a faint mark, so nothing else moves. */
  ghost: boolean;
  disputed: boolean;
  unreviewed: boolean;
  /** Its moment: the fact's own, or the whole day of the facts it stands for. */
  moment: Moment;
  /** The first of its facts the filters leave (or the first of all): its label and its tip. */
  event: TimelineEvent;
  /** The facts it stands for, in order of time: one, or every fact of that day in its lane. */
  members: TimelineEvent[];
  /** Of them, the ids the filters leave. */
  shown: string[];
}

export interface GroupMark extends MarkBase {
  kind: 'group';
  /** The facts it counts, visible ones only. */
  ids: string[];
  xs: number[];
  /** The time it covers, to zoom into it. */
  t0: number;
  t1: number;
  ghost: boolean;
}

export type TimelineMark = EventMark | GroupMark;

export interface AxisTick {
  x: number;
  label: string;
  w: number;
  major: string;
}

export interface TimelineLayout {
  zone: string;
  badZone: boolean;
  window: [number, number];
  domain: [number, number] | null;
  plotWidth: number;
  height: number;
  lanes: LaneBox[];
  /** In the keyboard's order: by time, then lane. */
  marks: TimelineMark[];
  ticks: AxisTick[];
  /** Facts with no readable date or no lane. */
  unread: string[];
}

export interface TimelineInput {
  events: readonly TimelineEvent[];
  lanes: readonly TimelineLane[];
  timeZone: string;
  lang: string;
  /** The plot's width: the chart less the lane names. */
  width: number;
  window?: [number, number] | null;
  visible?: ReadonlySet<string> | null;
  /** Lanes opened whole: every fact in its row, no «+N». */
  expanded?: ReadonlySet<string>;
  /** Chosen by the person: the axis is written in that unit or a larger one, never a finer one. */
  level?: TimelineLevel | null;
  /** The facts of one day in one lane as one mark with their count; on unless `false`. */
  sameDay?: boolean;
}

const laneColor = (l: TimelineLane, i: number): ChartColor => l.color ?? ((i % 8) + 1) as ChartColor;

interface Read { e: TimelineEvent; m: Moment; lane: number }

/** The facts that can be drawn, with their dates read in the zone. */
function readAll(events: readonly TimelineEvent[], lanes: readonly TimelineLane[], zone: string) {
  const laneAt = new Map(lanes.map((l, i) => [l.id, i]));
  const ok: Read[] = [];
  const unread: string[] = [];
  for (const e of events) {
    const m = parseWhen(e.when, zone);
    const lane = laneAt.get(e.lane);
    if (!m || lane === undefined) unread.push(e.id);
    else ok.push({ e, m, lane });
  }
  return { ok, unread };
}

/** The whole time of the facts, with a little air either side; `null` with none. */
export function timelineDomain(events: readonly TimelineEvent[], timeZone: string): [number, number] | null {
  const zone = zoneOk(timeZone) ? timeZone : 'UTC';
  const ms = events.map((e) => parseWhen(e.when, zone)).filter((m): m is Moment => !!m);
  if (!ms.length) return null;
  const a = Math.min(...ms.map((m) => m.start));
  const b = Math.max(...ms.map((m) => m.end));
  const air = Math.max((b - a) * 0.04, TL.minSpan / 2);
  return [a - air, b + air];
}

/** A window `factor` times as wide around `at`, kept within the whole and never under `least` (ten minutes). */
export function zoomWindow(win: readonly [number, number], domain: readonly [number, number], factor: number, at: number, least: number = TL.minSpan): [number, number] {
  const whole = domain[1] - domain[0];
  const span = Math.min(whole, Math.max(least, (win[1] - win[0]) * factor));
  const share = (at - win[0]) / Math.max(1, win[1] - win[0]);
  return clampWindow([at - share * span, at - share * span + span], domain);
}

/** A window slid back inside the whole. */
export function clampWindow(win: readonly [number, number], domain: readonly [number, number]): [number, number] {
  const span = Math.min(win[1] - win[0], domain[1] - domain[0]);
  const a = Math.min(Math.max(win[0], domain[0]), domain[1] - span);
  return [a, a + span];
}

/**
 * The finest unit the axis may write: the level the person chose; else hours only when the window
 * is under two days and a fact in it says an hour, so a fact of a day never sits on an axis of hours.
 */
export function finestUnit(level: TimelineLevel | null | undefined, win: readonly [number, number], timedInView: boolean): TickUnit {
  if (level) return level;
  return timedInView && win[1] - win[0] < TL.hourView ? 'minute' : 'day';
}

/** The axis: round ticks of the zone, as many as fit without two labels touching. */
function axisTicks(win: [number, number], zone: string, lang: string, width: number, finest: TickUnit): AxisTick[] {
  const x = (t: number) => ((t - win[0]) / (win[1] - win[0])) * width;
  for (let count = Math.max(2, Math.floor(width / 70)); count >= 1; count--) {
    const { ticks } = timeTicks(win[0], win[1], zone, count, finest);
    const out = ticks.map((k) => {
      const { minor, major } = tickLabels(k, zone, lang);
      return { x: x(k.t), label: minor, w: textWidth(minor), major: k.major ? major : '' };
    // A label that would leave the plot on the right is not written (its line still is).
    }).filter((k) => k.x >= 0 && k.x + 4 + Math.max(k.w, k.major ? textWidth(k.major) : 0) <= width);
    const fits = out.every((k, i) => i === 0 || k.x - out[i - 1]!.x >= out[i - 1]!.w + TL.gap);
    if (fits || count === 1) return out;
  }
  return [];
}

/** The pill of a fact: its mark, its label and its padding; and the count of a day's facts. */
const pillWidth = (label: string) => TL.lead + TL.mark + 6 + textWidth(label, TL.font) + 10;
export const countWidth = (n: number) => (n > 1 ? textWidth(String(n), TL.font) + 12 : 0);
const chipWidth = (n: number) => textWidth(`+${n}`, TL.font) + 14;

/** What one mark stands for: a fact, or the facts of one day in a lane. */
interface Unit { id: string; members: Read[]; m: Moment }

/**
 * The facts of a lane as marks: those of the same day together (one of a day, or one with an hour
 * when the window is wide enough not to show hours), the rest each on its own.
 */
function dayUnits(mine: readonly Read[], zone: string, merge: boolean, hourView: boolean): Unit[] {
  const out: Unit[] = [];
  const byDay = new Map<string, Unit>();
  for (const o of mine) {
    const ofDay = merge && (o.m.precision === 'day' || (o.m.hasTime && !hourView));
    if (!ofDay) { out.push({ id: o.e.id, members: [o], m: o.m }); continue; }
    const p = partsIn(o.m.start, zone);
    const key = `${p.y}-${p.mo}-${p.d}`;
    let u = byDay.get(key);
    if (!u) {
      u = { id: o.e.id, members: [], m: { start: wallToUtc(p.y, p.mo, p.d, 0, 0, 0, zone), end: wallToUtc(p.y, p.mo, p.d + 1, 0, 0, 0, zone), precision: 'day', hasTime: false } };
      byDay.set(key, u);
      out.push(u);
    }
    u.members.push(o);
  }
  return out.map((u) => (u.members.length === 1 ? { ...u, m: u.members[0]!.m } : u));
}

/** Where every fact goes, for this window and width. */
export function layoutTimeline(input: TimelineInput): TimelineLayout {
  const badZone = !zoneOk(input.timeZone);
  const zone = badZone ? 'UTC' : input.timeZone;
  const { ok, unread } = readAll(input.events, input.lanes, zone);
  const domain = timelineDomain(ok.map((o) => o.e), zone);
  const win: [number, number] = domain ? (input.window ? clampWindow(input.window, domain) : domain) : [0, 1];
  const width = Math.max(1, input.width);
  const x = (t: number) => ((t - win[0]) / (win[1] - win[0])) * width;
  const isShown = (e: TimelineEvent) => !input.visible || input.visible.has(e.id);
  const hourView = win[1] - win[0] < TL.hourView;
  const marks: TimelineMark[] = [];
  const lanes: LaneBox[] = [];
  let timedInView = false;
  let y = 0;
  input.lanes.forEach((lane, li) => {
    const mine = ok.filter((o) => o.lane === li).sort((a, b) => a.m.start - b.m.start || (a.e.id < b.e.id ? -1 : 1));
    // Only what has its middle in the window is drawn; what is filtered out keeps its place.
    const inView = dayUnits(mine, zone, input.sameDay !== false, hourView)
      .map((u) => ({ ...u, mid: x((u.m.start + u.m.end) / 2) })).filter((u) => u.mid >= 0 && u.mid <= width);
    if (inView.some((u) => u.members.some((o) => o.m.hasTime))) timedInView = true;
    const open = input.expanded?.has(lane.id) ?? false;
    const labelRows = open ? Math.max(1, inView.length) : TL.rows - 1;
    // The label is the first fact's, whatever the filters leave: a filter never moves a mark.
    const labels = new Map(inView.map((u) => [u.id, fitText(u.members[0]!.e.title, TL.maxLabel, TL.font)]));
    const { placed, left } = packLabels(inView.map((u) => ({ id: u.id, x: u.mid, w: pillWidth(labels.get(u.id)!) + countWidth(u.members.length) })), { width, rows: labelRows, gap: TL.gap, lead: TL.lead });
    const at = new Map(placed.map((p) => [p.id, p]));
    const used = placed.reduce((m, p) => Math.max(m, p.row + 1), 0);
    const leftSet = new Set(left);
    const runs = clusterRuns(inView.filter((u) => leftSet.has(u.id)).map((u) => ({ id: u.id, x: u.mid })), { width, gap: TL.gap, mark: TL.mark, chip: chipWidth });
    const groupRow = used;
    const rows = Math.max(1, used + (runs.length ? 1 : 0));
    for (const u of inView) {
      const p = at.get(u.id);
      const members = u.members.map((o) => o.e);
      const shown = members.filter(isShown);
      const span0 = x(u.m.start);
      const span1 = x(u.m.end);
      marks.push({
        kind: 'event', id: u.id, lane: lane.id, laneIndex: li, row: p ? p.row : groupRow,
        x: u.mid, x0: p ? p.x0 : u.mid - TL.mark, x1: p ? p.x1 : u.mid + TL.mark,
        spanX0: span0, spanX1: span1, precise: span1 - span0 < 3,
        labelled: !!p, label: labels.get(u.id)!, side: p ? p.side : 'right',
        ghost: shown.length === 0, disputed: (shown.length ? shown : members).some((e) => e.disputed),
        unreviewed: (shown.length ? shown : members).some((e) => e.unreviewed),
        moment: u.m, event: shown[0] ?? members[0]!, members, shown: shown.map((e) => e.id),
      });
    }
    runs.forEach((r, k) => {
      const units = inView.filter((u) => r.ids.includes(u.id));
      const facts = units.flatMap((u) => u.members);
      marks.push({
        kind: 'group', id: `${lane.id}:+${k}`, lane: lane.id, laneIndex: li, row: groupRow, x0: r.x0, x1: r.x1,
        ids: facts.filter((o) => isShown(o.e)).map((o) => o.e.id), xs: units.map((u) => u.mid),
        t0: Math.min(...units.map((u) => u.m.start)), t1: Math.max(...units.map((u) => u.m.end)),
        ghost: !facts.some((o) => isShown(o.e)),
      });
    });
    const h = TL.pad * 2 + rows * TL.row;
    lanes.push({ id: lane.id, label: lane.label, color: laneColor(lane, li), y, h, rows, count: mine.length });
    y += h;
  });
  const anchor = (m: TimelineMark) => (m.kind === 'event' ? m.x : m.xs[0] ?? m.x0);
  marks.sort((a, b) => anchor(a) - anchor(b) || a.laneIndex - b.laneIndex || a.row - b.row || (a.id < b.id ? -1 : 1));
  const finest = finestUnit(input.level, win, timedInView);
  let ticks = domain ? axisTicks(win, zone, input.lang, width, finest) : [];
  // A window too short for a tick of the level chosen (years over months) takes the finer ones.
  if (domain && !ticks.length && input.level) ticks = axisTicks(win, zone, input.lang, width, finestUnit(null, win, timedInView));
  return { zone, badZone, window: win, domain, plotWidth: width, height: y, lanes, marks, ticks, unread };
}

export interface ListItem {
  id: string;
  hour: string;
  title: string;
  lane: string;
  color: ChartColor;
  disputed: boolean;
  unreviewed: boolean;
  detail?: string;
  /** When it starts, to find it by date («Ir a»). */
  start: number;
}

/** The facts as a list for a phone: grouped by their day (or month, or year), in order of time. */
export function timelineList(input: Omit<TimelineInput, 'width' | 'window' | 'expanded'>): { day: string; items: ListItem[] }[] {
  const zone = zoneOk(input.timeZone) ? input.timeZone : 'UTC';
  const { ok } = readAll(input.events, input.lanes, zone);
  const shown = ok.filter((o) => !input.visible || input.visible.has(o.e.id))
    .sort((a, b) => a.m.start - b.m.start || a.lane - b.lane || (a.e.id < b.e.id ? -1 : 1));
  const out: { day: string; items: ListItem[] }[] = [];
  for (const o of shown) {
    const day = formatDay(o.m, zone, input.lang);
    let g = out[out.length - 1];
    if (!g || g.day !== day) { g = { day, items: [] }; out.push(g); }
    const lane = input.lanes[o.lane]!;
    g.items.push({
      id: o.e.id, hour: o.m.hasTime ? formatHour(o.m.start, zone, input.lang) : '', title: o.e.title,
      lane: lane.label, color: laneColor(lane, o.lane), disputed: !!o.e.disputed, unreviewed: !!o.e.unreviewed,
      detail: o.e.detail, start: o.m.start,
    });
  }
  return out;
}

/** «Ver los datos»: every visible fact, in order of time. */
export function timelineTable(input: Omit<TimelineInput, 'width' | 'window' | 'expanded'> & { columns: readonly string[]; disputed: string; unreviewed?: string }): { columns: readonly string[]; rows: string[][]; numeric: boolean[] } {
  const zone = zoneOk(input.timeZone) ? input.timeZone : 'UTC';
  const { ok } = readAll(input.events, input.lanes, zone);
  const rows = ok.filter((o) => !input.visible || input.visible.has(o.e.id))
    .sort((a, b) => a.m.start - b.m.start || a.lane - b.lane || (a.e.id < b.e.id ? -1 : 1))
    .map((o) => [
      formatWhen(o.m, zone, input.lang), input.lanes[o.lane]!.label, o.e.title,
      [o.e.disputed ? input.disputed : '', o.e.unreviewed && input.unreviewed ? input.unreviewed : ''].filter(Boolean).join(' · '),
    ]);
  return { columns: input.columns, rows, numeric: input.columns.map(() => false) };
}
