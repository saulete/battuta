/**
 * Where a life line draws its periods (studies, jobs, companies, posts, homes) as bars on lanes, its
 * milestones as diamonds above, and the years with the age below. Time runs in a straight line: a
 * period twice as long is twice as long on screen. A bar's name goes inside, beside it, or cut with
 * «…»; a milestone's name is always written, its own or its group's with «+N». Pure and dated in
 * UTC (they are calendar dates, not instants): the same drawing on any machine.
 */
import { fitText, textWidth, type ChartColor } from './scale.ts';
import { packLabels } from './label-pack.ts';
import { formatWhen, parseWhen, type Moment } from './time.ts';

export interface PeriodLane {
  id: string;
  label: string;
  color?: ChartColor;
}

export interface Period {
  id: string;
  lane: string;
  title: string;
  /** «2009», «2009-03» or «2009-03-02». */
  from: string;
  /** Its end at the same precisions; none, or `null`, while it lasts: up to today. */
  to?: string | null;
  /** Not settled at all: hatched whole. */
  disputed?: boolean;
  /** Its end is disputed: it may have lasted until this date, hatched from its end to here. */
  disputedUntil?: string;
  detail?: string;
}

export interface Milestone {
  id: string;
  date: string;
  title: string;
  /** Written first when two share a place. */
  featured?: boolean;
  disputed?: boolean;
  detail?: string;
}

/** Sizes, in px. */
export const PC = {
  bar: 20,
  row: 26,
  pad: 8,
  /** The most rows a lane takes before a name stops claiming room beside its bar. */
  rows: 5,
  font: 12,
  /** A milestone's label rows, their height, and the room for the diamonds under them. */
  labelRows: 3,
  labelRow: 18,
  diamonds: 18,
  axis: 40,
  gap: 6,
} as const;

export interface BarBox {
  id: string;
  lane: string;
  laneIndex: number;
  row: number;
  x0: number;
  x1: number;
  /** Top, from the top of the drawing. */
  y: number;
  /** Where its name goes: inside the bar, beside it, cut inside, or only in the tip. */
  labelMode: 'inside' | 'right' | 'left' | 'cut' | 'tip';
  label: string;
  labelBox: { x0: number; x1: number };
  open: boolean;
  disputed: boolean;
  tail: { x0: number; x1: number } | null;
  period: Period;
  from: Moment;
  to: Moment | null;
}

export interface MilestoneMark {
  id: string;
  x: number;
  group: number;
  milestone: Milestone;
  at: Moment;
}

export interface MilestoneGroup {
  ids: string[];
  /** The diamond its guide comes down to. */
  x: number;
  row: number;
  x0: number;
  x1: number;
  side: 'right' | 'left';
  /** Its date, written strong; the lead milestone's title; «+N»; and the three together. */
  date: string;
  title: string;
  more: string;
  text: string;
}

export interface PeriodLayout {
  width: number;
  height: number;
  /** The milestones' strip: its top and height; the diamonds sit at its foot. */
  track: { y: number; h: number; rows: number };
  lanes: { id: string; label: string; color: ChartColor; y: number; h: number; rows: number }[];
  bars: BarBox[];
  milestones: MilestoneMark[];
  groups: MilestoneGroup[];
  ticks: { x: number; year: number; age: number | null; w: number }[];
  today: { x: number; age: number | null };
  axisY: number;
  unread: string[];
}

export interface PeriodInput {
  lanes: readonly PeriodLane[];
  periods: readonly Period[];
  milestones?: readonly Milestone[];
  /** «YYYY-MM-DD»: given by the page, never the clock of the machine that draws. */
  today: string;
  /** For the ages under the axis («1979» or a whole date). */
  birth?: string;
  /** Where the axis starts; the birth year, or the first period, without it. */
  from?: string;
  width: number;
  lang: string;
  ageText: (n: number) => string;
  todayText: string;
}

const UTC = 'UTC';
const laneColor = (l: PeriodLane, i: number): ChartColor => l.color ?? ((i % 8) + 1) as ChartColor;
const yearOf = (t: number) => new Date(t).getUTCFullYear();

/** The age on a day, from a birth year or date: whole years. */
export function ageAt(birth: string | undefined, t: number): number | null {
  const b = birth ? parseWhen(birth, UTC) : null;
  if (!b) return null;
  const d = new Date(t);
  const bd = new Date(b.start);
  let age = d.getUTCFullYear() - bd.getUTCFullYear();
  if (b.precision !== 'year' && (d.getUTCMonth() < bd.getUTCMonth() || (d.getUTCMonth() === bd.getUTCMonth() && d.getUTCDate() < bd.getUTCDate()))) age--;
  return age >= 0 ? age : null;
}

/** A milestone's label: «mar 2009» «Funda Nórdica», with «+N» when it speaks for others. */
function groupParts(lead: Milestone, at: Moment, n: number, lang: string, max: number): { date: string; title: string; more: string; text: string } {
  const date = formatWhen({ ...at, precision: at.precision === 'day' ? 'month' : at.precision }, UTC, lang);
  const more = n > 1 ? `+${n - 1}` : '';
  const title = fitText(lead.title, Math.max(40, max - textWidth(`${date}  ${more}`, PC.font)), PC.font);
  return { date, title, more, text: [date, title, more].filter(Boolean).join(' ') };
}

/** Where every period and milestone goes. */
export function layoutPeriods(input: PeriodInput): PeriodLayout {
  const width = Math.max(1, input.width);
  const laneAt = new Map(input.lanes.map((l, i) => [l.id, i]));
  const unread: string[] = [];
  const today = parseWhen(input.today, UTC)?.end ?? 0;
  const read = input.periods.flatMap((p) => {
    const from = parseWhen(p.from, UTC);
    const to = p.to ? parseWhen(p.to, UTC) : null;
    if (!from || laneAt.get(p.lane) === undefined || (p.to && !to)) { unread.push(p.id); return []; }
    const until = p.disputedUntil ? parseWhen(p.disputedUntil, UTC) : null;
    return [{ p, from, to, until, lane: laneAt.get(p.lane)! }];
  });
  const ms = (input.milestones ?? []).flatMap((m) => {
    const at = parseWhen(m.date, UTC);
    if (!at) { unread.push(m.id); return []; }
    return [{ m, at }];
  }).sort((a, b) => a.at.start - b.at.start || (a.m.id < b.m.id ? -1 : 1));

  // The axis: from the first of January of its first year to today, and a breath after.
  const starts = [
    ...(input.from ? [parseWhen(input.from, UTC)?.start] : []),
    ...(input.birth ? [parseWhen(input.birth, UTC)?.start] : []),
    ...read.map((r) => r.from.start), ...ms.map((m) => m.at.start),
  ].filter((t): t is number => typeof t === 'number');
  const first = starts.length ? Date.UTC(yearOf(Math.min(...starts)), 0, 1) : Date.UTC(yearOf(today) - 1, 0, 1);
  const d0 = input.from ? Math.max(first, parseWhen(input.from, UTC)!.start) : first;
  const d1 = today + (today - d0) * 0.015;
  const x = (t: number) => Math.max(0, Math.min(width, ((t - d0) / (d1 - d0)) * width));
  const todayX = round(x(today));

  // Milestones: diamonds that touch are one group; groups are written in rows over their diamond.
  // One that finds no room joins its nearest neighbour («+N»), and the rows are laid again, until
  // every group has its place: no diamond is left without a name.
  const marks = ms.map((o) => ({ id: o.m.id, x: round(x(o.at.start)), m: o.m, at: o.at }));
  let groups: { members: typeof marks }[] = [];
  for (const mk of marks) {
    const last = groups[groups.length - 1];
    if (last && mk.x - last.members[last.members.length - 1]!.x < 12) last.members.push(mk);
    else groups.push({ members: [mk] });
  }
  const maxLabel = Math.min(260, width * 0.6);
  const lead = (g: { members: typeof marks }) => g.members.find((m) => m.m.featured) ?? g.members[0]!;
  let placedGroups: MilestoneGroup[] = [];
  for (let guard = 0; guard <= marks.length; guard++) {
    const texts = groups.map((g) => groupParts(lead(g).m, lead(g).at, g.members.length, input.lang, maxLabel));
    const { placed, left } = packLabels(
      groups.map((g, i) => ({ id: String(i), x: lead(g).x, w: Math.min(width, textWidth(texts[i]!.text, PC.font) * 1.05 + 4) })),
      { width, rows: PC.labelRows, gap: 10, lead: -4 },
    );
    if (!left.length || groups.length <= 1) {
      placedGroups = placed.map((p) => {
        const g = groups[Number(p.id)]!;
        return { ids: g.members.map((m) => m.id), x: lead(g).x, row: p.row, x0: round(p.x0), x1: round(p.x1), side: p.side, ...texts[Number(p.id)]! };
      });
      // A single label wider than the drawing: cut to it, and written at the left.
      if (!placed.length && groups.length === 1) {
        const g = groups[0]!;
        const parts = groupParts(lead(g).m, lead(g).at, g.members.length, input.lang, width - 8);
        placedGroups = [{ ids: g.members.map((m) => m.id), x: lead(g).x, row: 0, x0: 0, x1: Math.min(width, textWidth(parts.text, PC.font)), side: 'right', ...parts }];
      }
      break;
    }
    // The first group with no room joins its nearest neighbour.
    const i = Number(left.sort((a, b) => Number(a) - Number(b))[0]);
    const prev = groups[i - 1];
    const next = groups[i + 1];
    const into = !next || (prev && lead(groups[i]!).x - lead(prev).x <= lead(next).x - lead(groups[i]!).x) ? i - 1 : i + 1;
    const a = Math.min(i, into);
    groups.splice(a, 2, { members: [...groups[a]!.members, ...groups[a + 1]!.members] });
  }
  groups = groups.filter((g) => placedGroups.some((p) => p.ids[0] === g.members[0]!.id));
  const labelRows = placedGroups.length ? Math.max(...placedGroups.map((g) => g.row + 1)) : 0;
  const trackH = ms.length ? labelRows * PC.labelRow + PC.diamonds : 0;
  const milestones: MilestoneMark[] = marks.map((mk) => ({ id: mk.id, x: mk.x, milestone: mk.m, at: mk.at, group: placedGroups.findIndex((g) => g.ids.includes(mk.id)) }));

  // Lanes: periods in rows. A name that does not fit in its bar claims room beside it while there
  // are rows; past them, the bars alone are packed and the name is cut or left to the tip.
  const lanes: PeriodLayout['lanes'] = [];
  const bars: BarBox[] = [];
  let y = trackH;
  input.lanes.forEach((lane, li) => {
    const mine = read.filter((r) => r.lane === li).sort((a, b) => a.from.start - b.from.start || (a.p.id < b.p.id ? -1 : 1));
    const rows: { x0: number; x1: number }[][] = [];
    const free = (r: number, a: number, b: number) => (rows[r] ?? []).every((o) => b + PC.gap <= o.x0 || a >= o.x1 + PC.gap);
    const laid: { r: (typeof mine)[number]; row: number; x0: number; x1: number; mode: BarBox['labelMode']; box: { x0: number; x1: number } }[] = [];
    for (const r of mine) {
      const end = r.to ? r.to.end : today;
      const x0 = round(x(r.from.start));
      const x1 = round(Math.max(x0 + 3, r.to ? x(end) : todayX));
      const tailEnd = r.until ? round(x(r.until.end)) : x1;
      const lw = textWidth(r.p.title, PC.font) + 16;
      const inside = lw <= x1 - x0;
      const options: { mode: BarBox['labelMode']; a: number; b: number; box: { x0: number; x1: number } }[] = inside
        ? [{ mode: 'inside', a: x0, b: Math.max(x1, tailEnd), box: { x0, x1 } }]
        : [
          { mode: 'right', a: x0, b: Math.max(tailEnd, x1) + 4 + lw - 8, box: { x0: Math.max(tailEnd, x1) + 4, x1: Math.max(tailEnd, x1) + 4 + lw - 8 } },
          { mode: 'left', a: x0 - 4 - (lw - 8), b: Math.max(x1, tailEnd), box: { x0: x0 - 4 - (lw - 8), x1: x0 - 4 } },
        ];
      let spot: (typeof laid)[number] | null = null;
      for (let row = 0; row < PC.rows && !spot; row++) {
        for (const o of options) {
          if (o.a >= 0 && o.b <= width && free(row, o.a, o.b)) { spot = { r, row, x0, x1, mode: o.mode, box: o.box }; break; }
        }
      }
      if (!spot) {
        // No row has room for the name beside it: the bar alone, its name cut inside or in the tip.
        let row = 0;
        while (!free(row, x0, Math.max(x1, tailEnd))) row++;
        spot = { r, row, x0, x1, mode: x1 - x0 >= 36 ? 'cut' : 'tip', box: { x0, x1 } };
      }
      (rows[spot.row] ??= []).push({ x0: Math.min(spot.x0, spot.box.x0), x1: Math.max(spot.x1, tailEnd, spot.box.x1) });
      laid.push(spot);
    }
    const nRows = Math.max(1, rows.length);
    const h = PC.pad * 2 + nRows * PC.row;
    for (const s of laid) {
      const tailX = s.r.until ? round(x(s.r.until.end)) : null;
      bars.push({
        id: s.r.p.id, lane: lane.id, laneIndex: li, row: s.row, x0: s.x0, x1: s.x1,
        y: y + PC.pad + s.row * PC.row + (PC.row - PC.bar) / 2,
        labelMode: s.mode,
        label: s.mode === 'cut' ? fitText(s.r.p.title, s.x1 - s.x0 - 12, PC.font) : s.r.p.title,
        labelBox: s.box, open: !s.r.to, disputed: !!s.r.p.disputed,
        tail: tailX !== null && tailX > s.x1 ? { x0: s.x1, x1: tailX } : null,
        period: s.r.p, from: s.r.from, to: s.r.to,
      });
    }
    lanes.push({ id: lane.id, label: lane.label, color: laneColor(lane, li), y, h, rows: nRows });
    y += h;
  });

  // Years under the axis, with the age: the smallest round step whose labels do not touch, and none
  // too near «hoy».
  const born = input.birth ? parseWhen(input.birth, UTC) : null;
  const labelW = (year: number) => Math.max(textWidth(String(year)), born ? textWidth(input.ageText(Math.max(0, year - yearOf(born.start)))) : 0);
  const todayAge = ageAt(input.birth, today);
  const todayW = Math.max(textWidth(input.todayText), todayAge !== null ? textWidth(input.ageText(todayAge)) : 0);
  let ticks: PeriodLayout['ticks'] = [];
  for (const step of [1, 2, 5, 10, 20, 50]) {
    const out: PeriodLayout['ticks'] = [];
    for (let yr = Math.ceil(yearOf(d0) / step) * step; Date.UTC(yr, 0, 1) <= today; yr += step) {
      const tx = round(x(Date.UTC(yr, 0, 1)));
      const age = born ? yr - yearOf(born.start) : null;
      out.push({ x: tx, year: yr, age: age !== null && age >= 0 ? age : null, w: labelW(yr) });
    }
    // A year is written centred on its line, «hoy» ending at its own: they keep their distance.
    const kept = out.filter((t) => todayX - t.x >= Math.max(t.w + 8, t.w / 2 + todayW + 8));
    const apart = kept.every((t, i) => i === 0 || t.x - kept[i - 1]!.x >= kept[i - 1]!.w + 8);
    if (apart) { ticks = kept; break; }
  }
  return {
    width, height: y + PC.axis, track: { y: 0, h: trackH, rows: labelRows }, lanes, bars, milestones, groups: placedGroups,
    ticks, today: { x: todayX, age: todayAge }, axisY: y, unread,
  };
}

const round = (v: number) => Math.round(v * 10) / 10;

export interface PeriodListItem {
  id: string;
  kind: 'period' | 'milestone';
  when: string;
  title: string;
  lane: string;
  color: ChartColor | null;
  disputed: boolean;
  t: number;
}

/** The life as a list for a phone: from today backwards, periods by their start and milestones. */
export function periodList(input: Omit<PeriodInput, 'width' | 'ageText'> & { milestonesLabel?: string }): PeriodListItem[] {
  const out: PeriodListItem[] = [];
  input.periods.forEach((p) => {
    const li = input.lanes.findIndex((l) => l.id === p.lane);
    const from = parseWhen(p.from, UTC);
    if (li < 0 || !from) return;
    const to = p.to ? parseWhen(p.to, UTC) : null;
    out.push({
      id: p.id, kind: 'period', title: p.title, lane: input.lanes[li]!.label, color: laneColor(input.lanes[li]!, li), t: from.start,
      // One year, written once: «2019», not «2019 – 2019».
      when: to && yearOf(to.start) === yearOf(from.start) ? String(yearOf(from.start)) : `${yearOf(from.start)} – ${to ? yearOf(to.start) : input.todayText}`,
      disputed: !!p.disputed || !!p.disputedUntil,
    });
  });
  (input.milestones ?? []).forEach((m) => {
    const at = parseWhen(m.date, UTC);
    if (!at) return;
    out.push({ id: m.id, kind: 'milestone', title: m.title, lane: input.milestonesLabel ?? '', color: null, t: at.start, when: formatWhen(at, UTC, input.lang), disputed: !!m.disputed });
  });
  return out.sort((a, b) => b.t - a.t || (a.id < b.id ? -1 : 1));
}

/** «Ver los datos»: every period and milestone, as text. */
export function periodTable(input: Omit<PeriodInput, 'width' | 'ageText'> & { columns: readonly string[]; milestonesLabel: string; disputed: string }): { columns: readonly string[]; rows: string[][]; numeric: boolean[] } {
  const fmt = (s: string | null | undefined) => { const m = s ? parseWhen(s, UTC) : null; return m ? formatWhen(m, UTC, input.lang) : ''; };
  const rows: { t: number; row: string[] }[] = [];
  input.periods.forEach((p) => {
    const lane = input.lanes.find((l) => l.id === p.lane);
    const from = parseWhen(p.from, UTC);
    if (!lane || !from) return;
    const state = p.disputed ? input.disputed : p.disputedUntil ? `${input.disputed}: ${fmt(p.disputedUntil)}` : '';
    rows.push({ t: from.start, row: [lane.label, p.title, fmt(p.from), p.to ? fmt(p.to) : input.todayText, state] });
  });
  (input.milestones ?? []).forEach((m) => {
    const at = parseWhen(m.date, UTC);
    if (at) rows.push({ t: at.start, row: [input.milestonesLabel, m.title, fmt(m.date), '', m.disputed ? input.disputed : ''] });
  });
  return { columns: input.columns, rows: rows.sort((a, b) => a.t - b.t).map((r) => r.row), numeric: input.columns.map(() => false) };
}
