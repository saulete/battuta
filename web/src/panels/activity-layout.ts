import type { ActivityActor, ActivityEvent } from '../../../src/shared/activity.ts';

/**
 * Where each chip goes in an Activity lane. Pure on purpose: the page only paints what
 * this returns, and the tests can prove that two chips never share a pixel. Main events fill up to
 * three rows; whatever does not fit becomes a counted cluster in its own row. Hooks live on a
 * separate sub-line, with their own clusters. A lane with nothing painted is empty: no lane.
 */

export const CHIP_HEIGHT = 20;
export const HOOK_SIZE = 10;
const ERROR_SIZE = 9;
const ROW_GAP = 4;
const HOOK_GAP = 5;
const GROUP_ROW_HEIGHT = 20;
const ERROR_GAP = 4;
const EDGE = 3;
const GAP = 2;
const MAIN_ROWS = 3;
const CLUSTER_ROWS = 1;
const HOOK_ROWS = 2;
const ERROR_ROWS = 2;

/** The lane's smallest height, as designed; it grows with what it paints. */
export const LANE_MIN: Record<ActivityActor['kind'], number> = { you: 68, session: 140, agent: 128 };
/** At most this many subagent lanes are painted; the rest wait behind «N more». */
export const PAINTED_AGENTS = 12;

export interface LaneChip {
  id: string;
  kind: 'event' | 'cluster';
  layer: 'main' | 'hook' | 'error';
  /** The one event of an event chip. */
  event?: ActivityEvent;
  /** Members: one for an event chip, one or more for a cluster. */
  events: ActivityEvent[];
  /** Left edge (or anchor, when `end`) as a percentage of the lane width. */
  left: number;
  /** Visual width as a percentage of the lane width. */
  width: number;
  /** Top edge in lane pixels. */
  top: number;
  /** True when the chip hangs from its right edge so it stays inside the lane. */
  end?: boolean;
}

export interface LaneLayout {
  chips: LaneChip[];
  /** Main rows used, the cluster row included (0 when the lane paints only hooks). */
  rows: number;
  /** Hook sub-rows used, clusters included. */
  hooks: number;
  /** Error sub-rows used, clusters included. */
  errors: number;
  height: number;
  empty: boolean;
}

interface Box { l: number; r: number }
interface Group { events: ActivityEvent[]; leftPx: number; widthPx: number; end?: boolean }

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

function labelOf(e: ActivityEvent): string {
  if (e.kind === 'message') return e.text;
  if (e.kind === 'skill') return e.name;
  if (e.kind === 'agent') return e.description;
  if (e.kind === 'milestone') return `PR #${e.prNumber ?? ''}${e.count && e.count > 1 ? ` ×${e.count}` : ''}`;
  // A flag paints a short word, not the whole message: measuring the message would crowd the lane.
  if (e.kind === 'error') return 'Error';
  if (e.kind === 'compact') return 'compact';
  return e.kind;
}

/** A generous pixel estimate: the rendered chip caps its width at the same number. */
function chipPx(e: ActivityEvent): number {
  const length = labelOf(e).length;
  if (e.kind === 'message') return clamp(length * 5.8 + 26, 42, 180);
  if (e.kind === 'agent') return clamp(length * 6 + 34, 70, 200);
  return clamp(length * 6.4 + 26, 36, 220);
}

const clusterPx = (n: number, layer: 'main' | 'hook' | 'error') =>
  layer === 'hook' ? 24 + String(n).length * 6 : layer === 'error' ? 34 + String(n).length * 6 : 50 + String(n).length * 6;

/** A folded hook group is a pill, not a diamond: «Stop · callback ×62 · 15 s». */
function hookGroupPx(e: Extract<ActivityEvent, { kind: 'hook' }>): number {
  const g = e.hookGroup!;
  const label = `${e.hookEvent} · ${e.hookName} ×${g.count}`;
  return clamp(label.length * 6 + (g.durationMs ? 20 : 0) + 26, 64, 240);
}

/** A lone overflow event is painted as itself in the overflow row; a real group gets a count. */
const groupPx = (g: Group, layer: 'main' | 'hook' | 'error') => {
  if (g.events.length === 1) {
    const e = g.events[0]!;
    if (e.kind === 'hook' && e.hookGroup) return hookGroupPx(e);
    return layer === 'hook' ? HOOK_SIZE : layer === 'error' ? ERROR_SIZE : chipPx(e);
  }
  return clusterPx(g.events.length, layer);
};

function fits(boxes: Box[], l: number, r: number): boolean {
  let lo = 0;
  let hi = boxes.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (boxes[mid]!.l < l) lo = mid + 1; else hi = mid;
  }
  const prev = boxes[lo - 1];
  const next = boxes[lo];
  return (!prev || prev.r + GAP <= l) && (!next || r + GAP <= next.l);
}

function insert(boxes: Box[], box: Box): void {
  let lo = 0;
  let hi = boxes.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (boxes[mid]!.l < box.l) lo = mid + 1; else hi = mid;
  }
  boxes.splice(lo, 0, box);
}

const MIN_CHIP = 24;

interface Fitted { leftPx: number; widthPx: number; end: boolean }

/** Keeps a chip inside the lane: shrinks it at the edges and hangs it right near the end. */
function fitChip(leftPx: number, px: number, widthPx: number, min: number): Fitted {
  const room = Math.max(min, widthPx - EDGE * 2);
  const width = Math.min(px, room);
  if (leftPx + width <= widthPx - EDGE) {
    return { leftPx: clamp(leftPx, EDGE, Math.max(EDGE, widthPx - EDGE - width)), widthPx: width, end: false };
  }
  // The moment is the right edge: the chip grows leftwards, never past the label column.
  if (leftPx - EDGE >= min) {
    return { leftPx: Math.min(leftPx, widthPx - EDGE), widthPx: Math.min(width, leftPx - EDGE), end: true };
  }
  // Too little room to hang left: keep the moment at the left edge and truncate at the right.
  const left = Math.max(EDGE, Math.min(leftPx, widthPx - EDGE));
  const w = Math.min(px, Math.max(min, widthPx - EDGE - left));
  return { leftPx: Math.min(left, Math.max(EDGE, widthPx - EDGE - w)), widthPx: w, end: false };
}

function fitGroup(g: Group, widthPx: number, layer: 'main' | 'hook' | 'error'): Group {
  const wanted = Math.max(g.widthPx, groupPx(g, layer));
  if (layer === 'hook') {
    if (g.events.length === 1) {
      const e = g.events[0]!;
      if (e.kind === 'hook' && e.hookGroup) {
        const f = fitChip(g.leftPx, wanted, widthPx, MIN_CHIP);
        return { ...g, leftPx: f.leftPx, widthPx: f.widthPx, end: f.end };
      }
      return { ...g, leftPx: clamp(g.leftPx, HOOK_SIZE / 2, Math.max(HOOK_SIZE / 2, widthPx - HOOK_SIZE / 2)), widthPx: HOOK_SIZE, end: false };
    }
    const w = Math.min(wanted, Math.max(HOOK_SIZE, widthPx - EDGE * 2));
    return { ...g, leftPx: clamp(g.leftPx, EDGE, Math.max(EDGE, widthPx - EDGE - w)), widthPx: w, end: false };
  }
  if (layer === 'error') {
    if (g.events.length === 1) {
      return { ...g, leftPx: clamp(g.leftPx, ERROR_SIZE / 2, Math.max(ERROR_SIZE / 2, widthPx - ERROR_SIZE / 2)), widthPx: ERROR_SIZE, end: false };
    }
    const w = Math.min(wanted, Math.max(ERROR_SIZE, widthPx - EDGE * 2));
    return { ...g, leftPx: clamp(g.leftPx, EDGE, Math.max(EDGE, widthPx - EDGE - w)), widthPx: w, end: false };
  }
  const f = fitChip(g.leftPx, wanted, widthPx, MIN_CHIP);
  // A cluster is a span: its left edge stays at the first event, even if the chip has to shrink.
  if (g.events.length > 1 && f.end) {
    const w = Math.min(wanted, Math.max(MIN_CHIP, widthPx - EDGE * 2));
    return { ...g, leftPx: clamp(g.leftPx, EDGE, Math.max(EDGE, widthPx - EDGE - w)), widthPx: w, end: false };
  }
  return { ...g, leftPx: f.leftPx, widthPx: f.widthPx, end: f.end };
}

/** Left-to-right merge so the cluster row never has two chips touching, edge clamps included. */
function mergeGroups(groups: Group[], widthPx: number, layer: 'main' | 'hook' | 'error'): Group[] {
  const list = groups.map((g) => fitGroup(g, widthPx, layer)).sort((a, b) => a.leftPx - b.leftPx);
  for (;;) {
    const i = list.findIndex((g, n) => n > 0 && g.leftPx < list[n - 1]!.leftPx + list[n - 1]!.widthPx + GAP);
    if (i < 0) break;
    const a = list[i - 1]!;
    const b = list[i]!;
    const events = [...a.events, ...b.events].sort((x, y) => x.at - y.at);
    Object.assign(a, fitGroup({
      events, leftPx: Math.min(a.leftPx, b.leftPx),
      widthPx: Math.max(a.widthPx, b.widthPx, groupPx({ events, leftPx: 0, widthPx: 0 }, layer)),
    }, widthPx, layer));
    list.splice(i, 1);
  }
  return list;
}

export function layoutLane(
  events: ActivityEvent[],
  lane: ActivityActor,
  range: { from: number; to: number },
  opts: { widthPx: number },
): LaneLayout {
  const own = events.filter((e) => e.actorId === lane.id && e.kind !== 'tool');
  const span = Math.max(1, range.to - range.from);
  const widthPx = Math.max(120, opts.widthPx);
  if (!own.length) return { chips: [], rows: 0, hooks: 0, errors: 0, height: LANE_MIN[lane.kind], empty: true };

  const at = (e: ActivityEvent) => clamp(((e.at - range.from) / span) * widthPx, 0, widthPx);
  const mainTop = lane.kind === 'agent' ? 18 : 6;
  const chips: LaneChip[] = [];

  // Milestones, skills and agents first: with hundreds of messages in a lane, the one PR of the
  // session and the skill names must not be the things left out. Errors have their own sub-line.
  const tier = (e: ActivityEvent): number =>
    e.kind === 'milestone' ? 0 : e.kind === 'skill' ? 1 : e.kind === 'agent' ? 2 : e.kind === 'compact' ? 3 : 4;
  const main = own.filter((e) => e.kind !== 'hook' && e.kind !== 'error').sort((a, b) => tier(a) - tier(b) || a.at - b.at);
  const errorEvents = own.filter((e) => e.kind === 'error').sort((a, b) => a.at - b.at);
  const hookEvents = own.filter((e) => e.kind === 'hook').sort((a, b) => a.at - b.at);

  const rows: Box[][] = Array.from({ length: MAIN_ROWS }, () => []);
  const overflow = new Map<number, Group>();
  for (const e of main) {
    const atPx = at(e);
    const fitted = fitChip(atPx, chipPx(e), widthPx, MIN_CHIP);
    const box = fitted.end
      ? { l: fitted.leftPx - fitted.widthPx, r: fitted.leftPx }
      : { l: fitted.leftPx, r: fitted.leftPx + fitted.widthPx };
    const row = rows.findIndex((r) => fits(r, box.l, box.r));
    if (row >= 0) {
      insert(rows[row]!, box);
      chips.push({
        id: e.id, kind: 'event', layer: 'main', event: e, events: [e],
        left: (fitted.leftPx / widthPx) * 100, width: (fitted.widthPx / widthPx) * 100,
        top: mainTop + row * (CHIP_HEIGHT + ROW_GAP), ...(fitted.end ? { end: true } : {}),
      });
      continue;
    }
    const bucket = Math.floor(atPx / 70);
    const g = overflow.get(bucket);
    if (g) { g.events.push(e); g.widthPx = Math.max(g.widthPx, clusterPx(g.events.length, 'main')); }
    else overflow.set(bucket, { events: [e], leftPx: atPx, widthPx: clusterPx(1, 'main') });
  }

  const mainRows = rows.reduce((n, r, i) => (r.length ? i + 1 : n), 0);
  let usedRows = mainRows;
  if (overflow.size) {
    const groups = mergeGroups([...overflow.values()], widthPx, 'main');
    const top = mainTop + mainRows * (CHIP_HEIGHT + ROW_GAP);
    for (const g of groups) {
      if (g.events.length === 1) {
        const e = g.events[0]!;
        chips.push({
          id: e.id, kind: 'event', layer: 'main', event: e, events: [e],
          left: (g.leftPx / widthPx) * 100, width: (g.widthPx / widthPx) * 100, top,
          ...(g.end ? { end: true } : {}),
        });
      } else chips.push({
        id: `cluster:${g.events[0]!.id}`, kind: 'cluster', layer: 'main', events: g.events,
        left: (g.leftPx / widthPx) * 100, width: (g.widthPx / widthPx) * 100, top,
      });
    }
    usedRows += CLUSTER_ROWS;
  }

  // Errors: small marks on their own sub-line, never a chip that fights for a main row.
  let errorRows = 0;
  let bottom = mainTop + usedRows * (CHIP_HEIGHT + ROW_GAP) - ROW_GAP;
  if (errorEvents.length) {
    const errorTop = mainTop + usedRows * (CHIP_HEIGHT + ROW_GAP) + (usedRows ? 4 : 0);
    const errorBoxes: Box[][] = Array.from({ length: ERROR_ROWS }, () => []);
    const errorOverflow = new Map<number, Group>();
    for (const e of errorEvents) {
      const center = clamp(at(e), ERROR_SIZE / 2, Math.max(ERROR_SIZE / 2, widthPx - ERROR_SIZE / 2));
      const box = { l: center - ERROR_SIZE / 2, r: center + ERROR_SIZE / 2 };
      const row = errorBoxes.findIndex((r) => fits(r, box.l, box.r));
      if (row >= 0) {
        insert(errorBoxes[row]!, box);
        chips.push({
          id: e.id, kind: 'event', layer: 'error', event: e, events: [e],
          left: (center / widthPx) * 100, width: (ERROR_SIZE / widthPx) * 100,
          top: errorTop + row * (ERROR_SIZE + ERROR_GAP),
        });
        continue;
      }
      const bucket = Math.floor(center / 30);
      const g = errorOverflow.get(bucket);
      if (g) { g.events.push(e); g.widthPx = Math.max(g.widthPx, clusterPx(g.events.length, 'error')); }
      else errorOverflow.set(bucket, { events: [e], leftPx: center, widthPx: clusterPx(1, 'error') });
    }
    errorRows = Math.max(1, errorBoxes.reduce((n, r, i) => (r.length ? i + 1 : n), 0));
    if (errorOverflow.size) {
      const groups = mergeGroups([...errorOverflow.values()], widthPx, 'error');
      const top = errorTop + errorRows * (ERROR_SIZE + ERROR_GAP);
      for (const g of groups) {
        if (g.events.length === 1) {
          const e = g.events[0]!;
          chips.push({
            id: e.id, kind: 'event', layer: 'error', event: e, events: [e],
            left: (g.leftPx / widthPx) * 100, width: (g.widthPx / widthPx) * 100, top,
          });
        } else chips.push({
          id: `cluster:${g.events[0]!.id}`, kind: 'cluster', layer: 'error', events: g.events,
          left: (g.leftPx / widthPx) * 100, width: (g.widthPx / widthPx) * 100, top,
        });
      }
      errorRows += 1;
    }
    bottom = errorTop + errorRows * (ERROR_SIZE + ERROR_GAP) - ERROR_GAP;
  }

  // Hooks: important diamonds in two rows, folded groups on their own row, and a cluster row.
  let hookRows = 0;
  if (hookEvents.length) {
    const hookTop = mainTop + usedRows * (CHIP_HEIGHT + ROW_GAP) + (usedRows || errorRows ? 4 : 0) + errorRows * (ERROR_SIZE + ERROR_GAP);
    const marks = hookEvents.filter((e) => !(e.kind === 'hook' && e.hookGroup));
    const folded = hookEvents.filter((e): e is Extract<ActivityEvent, { kind: 'hook' }> => e.kind === 'hook' && !!e.hookGroup);
    const hookRowsBoxes: Box[][] = Array.from({ length: HOOK_ROWS }, () => []);
    const hookOverflow = new Map<number, Group>();
    for (const e of marks) {
      const center = clamp(at(e), HOOK_SIZE / 2, Math.max(HOOK_SIZE / 2, widthPx - HOOK_SIZE / 2));
      const box = { l: center - HOOK_SIZE / 2, r: center + HOOK_SIZE / 2 };
      const row = hookRowsBoxes.findIndex((r) => fits(r, box.l, box.r));
      if (row >= 0) {
        insert(hookRowsBoxes[row]!, box);
        chips.push({
          id: e.id, kind: 'event', layer: 'hook', event: e, events: [e],
          left: (center / widthPx) * 100, width: (HOOK_SIZE / widthPx) * 100,
          top: hookTop + row * (HOOK_SIZE + HOOK_GAP),
        });
        continue;
      }
      const bucket = Math.floor(center / 30);
      const g = hookOverflow.get(bucket);
      if (g) { g.events.push(e); g.widthPx = Math.max(g.widthPx, groupPx(g, 'hook')); }
      else hookOverflow.set(bucket, { events: [e], leftPx: center, widthPx: groupPx({ events: [e], leftPx: 0, widthPx: 0 }, 'hook') });
    }
    const markRows = hookRowsBoxes.reduce((n, r, i) => (r.length ? i + 1 : n), 0);
    const groupTop = hookTop + markRows * (HOOK_SIZE + HOOK_GAP) + (markRows ? 4 : 0);
    const groupBoxes: Box[] = [];
    for (const e of folded) {
      const fitted = fitChip(at(e), hookGroupPx(e), widthPx, MIN_CHIP);
      const box = fitted.end
        ? { l: fitted.leftPx - fitted.widthPx, r: fitted.leftPx }
        : { l: fitted.leftPx, r: fitted.leftPx + fitted.widthPx };
      if (fits(groupBoxes, box.l, box.r)) {
        insert(groupBoxes, box);
        chips.push({
          id: e.id, kind: 'event', layer: 'hook', event: e, events: [e],
          left: (fitted.leftPx / widthPx) * 100, width: (fitted.widthPx / widthPx) * 100,
          top: groupTop, ...(fitted.end ? { end: true } : {}),
        });
        continue;
      }
      const bucket = Math.floor(fitted.leftPx / 70);
      const g = hookOverflow.get(bucket);
      if (g) { g.events.push(e); g.widthPx = Math.max(g.widthPx, groupPx(g, 'hook')); }
      else hookOverflow.set(bucket, { events: [e], leftPx: fitted.leftPx, widthPx: groupPx({ events: [e], leftPx: 0, widthPx: 0 }, 'hook') });
    }
    const groupRows = folded.length ? 1 : 0;
    let clusterRows = 0;
    if (hookOverflow.size) {
      const groups = mergeGroups([...hookOverflow.values()], widthPx, 'hook');
      const top = groupTop + groupRows * GROUP_ROW_HEIGHT;
      for (const g of groups) {
        if (g.events.length === 1) {
          const e = g.events[0]!;
          chips.push({
            id: e.id, kind: 'event', layer: 'hook', event: e, events: [e],
            left: (g.leftPx / widthPx) * 100, width: (g.widthPx / widthPx) * 100, top,
            ...(g.end ? { end: true } : {}),
          });
        } else chips.push({
          id: `cluster:${g.events[0]!.id}`, kind: 'cluster', layer: 'hook', events: g.events,
          left: (g.leftPx / widthPx) * 100, width: (g.widthPx / widthPx) * 100, top,
        });
      }
      clusterRows = 1;
    }
    hookRows = Math.max(1, markRows + groupRows + clusterRows);
    const hookTops = chips.filter((c) => c.layer === 'hook').map((c) => c.top);
    bottom = Math.max(...hookTops) + (groupRows ? GROUP_ROW_HEIGHT : HOOK_SIZE);
  }

  return {
    chips,
    rows: usedRows,
    hooks: hookRows,
    errors: errorRows,
    height: Math.ceil(Math.max(LANE_MIN[lane.kind], bottom + 8)),
    empty: false,
  };
}
