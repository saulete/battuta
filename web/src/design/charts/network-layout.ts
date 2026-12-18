/**
 * Where a network of relations draws each node: the centre in the middle, what it touches in a ring
 * on either side, and each further ring farther out, on the side of what it hangs from; names outward,
 * never over another name or mark. No forces and no chance: the same nodes and relations give the
 * same drawing in any order they come. `NetworkChart` (network.tsx) only paints it.
 */
import { fitText, textWidth } from './scale.ts';
import { spreadColumn } from './label-pack.ts';

export type NodeKind = 'person' | 'org' | 'asset' | 'place';

export interface NetNode {
  id: string;
  label: string;
  /** A second line: its part in the story («Adjudicataria», «Vocal del consejo»). */
  sub?: string;
  kind: NodeKind;
}

export interface NetEdge {
  id: string;
  from: string;
  to: string;
  /** The relation's type, one of the chart's `types` («cargo», «propiedad»…). */
  type: string;
  /** What it says over its line and in the list («consejera», «40 %»). */
  label?: string;
  /** Not settled: a dashed line. */
  disputed?: boolean;
}

export interface NodeBox {
  id: string;
  node: NetNode;
  x: number;
  y: number;
  r: number;
  /** 0 the centre, 1 what it touches, 2 and 3 farther; -1 not joined to it. */
  ring: number;
  /** Where the name goes: -1 left of the mark, 1 right of it, 0 under it (the centre). */
  side: -1 | 0 | 1;
  label: string;
  sub: string;
  labelBox: { x0: number; x1: number; y0: number; y1: number };
  degree: number;
}

export interface EdgeLine {
  id: string;
  edge: NetEdge;
  path: string;
  /** Halfway along it: where its type is written when it is lit. */
  mid: { x: number; y: number };
}

export interface NetLayout {
  width: number;
  height: number;
  centerId: string | null;
  nodes: NodeBox[];
  edges: EdgeLine[];
  /** Nodes left out by the limit. */
  hidden: number;
  /** Relations to a node that does not exist, or to itself. */
  ignored: string[];
  /** For the keyboard: left to right, each from top to bottom; the loose row last. */
  columns: string[][];
}

/** Sizes, in px. */
export const NET = {
  r: 7,
  rCenter: 13,
  name: 13,
  sub: 12,
  /** Between a mark and its name. */
  near: 7,
  /** The longest name; past it, «…» and the whole name in the tip. */
  maxLabel: 190,
  minLabel: 84,
  /** Between two rows of a column. */
  rowGap: 10,
  /** The least length of a line between two columns. */
  reach: 56,
  pad: 12,
  minHeight: 240,
} as const;

const KIND_ORDER: Record<NodeKind, number> = { person: 0, org: 1, asset: 2, place: 3 };
const collator = new Intl.Collator('es', { sensitivity: 'base', numeric: true });
const byName = (a: NetNode, b: NetNode) => collator.compare(a.label, b.label) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

/** The relations that can be drawn, and those that cannot. */
function validEdges(nodes: readonly NetNode[], edges: readonly NetEdge[]): { ok: NetEdge[]; ignored: string[] } {
  const ids = new Set(nodes.map((n) => n.id));
  const drawable = (e: NetEdge) => ids.has(e.from) && ids.has(e.to) && e.from !== e.to;
  return {
    ok: edges.filter(drawable).sort((a, b) => (a.id < b.id ? -1 : 1)),
    ignored: edges.filter((e) => !drawable(e)).map((e) => e.id).sort(),
  };
}

function degrees(edges: readonly NetEdge[]): Map<string, number> {
  const d = new Map<string, number>();
  for (const e of edges) { d.set(e.from, (d.get(e.from) ?? 0) + 1); d.set(e.to, (d.get(e.to) ?? 0) + 1); }
  return d;
}

/** The given centre, or the node with most relations (by id when two tie). */
export function pickCenter(nodes: readonly NetNode[], edges: readonly NetEdge[], center?: string | null): string | null {
  if (center && nodes.some((n) => n.id === center)) return center;
  const { ok } = validEdges(nodes, edges);
  const d = degrees(ok);
  const best = [...nodes].sort((a, b) => (d.get(b.id) ?? 0) - (d.get(a.id) ?? 0) || (a.id < b.id ? -1 : 1))[0];
  return best?.id ?? null;
}

export interface NetInput {
  nodes: readonly NetNode[];
  edges: readonly NetEdge[];
  center?: string | null;
  /** How many nodes are drawn at most: those with most relations (60). */
  limit?: number;
  selected?: string | null;
  width: number;
}

interface Placed { n: NetNode; ring: number; side: -1 | 0 | 1; y: number; lw: number; lh: number; degree: number }

const labelHeight = (n: NetNode) => (n.sub ? NET.name + NET.sub + 6 : NET.name + 4);

/** Where every node and relation goes. */
export function layoutNetwork(input: NetInput): NetLayout {
  const W = Math.max(320, input.width);
  const { ok, ignored } = validEdges(input.nodes, input.edges);
  const deg = degrees(ok);
  const centerId = pickCenter(input.nodes, ok, input.center);
  if (!centerId) return { width: W, height: NET.minHeight, centerId: null, nodes: [], edges: [], hidden: 0, ignored, columns: [] };

  // The limit: the centre, the chosen one, and then those with most relations.
  const limit = Math.max(1, input.limit ?? 60);
  const ranked = input.nodes.slice().sort((a, b) => (deg.get(b.id) ?? 0) - (deg.get(a.id) ?? 0) || (a.id < b.id ? -1 : 1));
  const keep = new Set<string>([centerId]);
  if (input.selected && input.nodes.some((n) => n.id === input.selected)) keep.add(input.selected);
  for (const n of ranked) { if (keep.size >= Math.max(limit, keep.size)) break; keep.add(n.id); }
  const shown = input.nodes.filter((n) => keep.has(n.id));
  const edges = ok.filter((e) => keep.has(e.from) && keep.has(e.to));
  const byId = new Map(shown.map((n) => [n.id, n]));
  const nbrs = new Map<string, string[]>();
  for (const e of edges) { (nbrs.get(e.from) ?? nbrs.set(e.from, []).get(e.from)!).push(e.to); (nbrs.get(e.to) ?? nbrs.set(e.to, []).get(e.to)!).push(e.from); }

  // Rings: how many relations away from the centre (3 and more share the outer ring).
  const dist = new Map<string, number>([[centerId, 0]]);
  for (let queue = [centerId]; queue.length;) {
    const next: string[] = [];
    for (const id of queue) for (const m of [...(nbrs.get(id) ?? [])].sort()) if (!dist.has(m)) { dist.set(m, dist.get(id)! + 1); next.push(m); }
    queue = next;
  }
  const ringOf = (id: string) => (dist.has(id) ? Math.min(3, dist.get(id)!) : -1);

  const placed = new Map<string, Placed>();
  const center = byId.get(centerId)!;
  placed.set(centerId, { n: center, ring: 0, side: 0, y: 0, lw: 0, lh: labelHeight(center), degree: deg.get(centerId) ?? 0 });
  const space = (ns: readonly NetNode[]) => Math.max(2 * NET.r, ...ns.map(labelHeight)) + NET.rowGap;

  // Ring 1: by kind, then name, cut in two where the two sides weigh the same: each node with what
  // hangs from it (a node farther out counts for the first of its parents, by id).
  const ring1 = shown.filter((n) => ringOf(n.id) === 1).sort((a, b) => KIND_ORDER[a.kind] - KIND_ORDER[b.kind] || byName(a, b));
  const weight = new Map(ring1.map((n) => [n.id, 1]));
  for (const n of shown.filter((m) => ringOf(m.id) >= 2)) {
    const parent = (nbrs.get(n.id) ?? []).filter((p) => weight.has(p)).sort()[0];
    if (parent) weight.set(parent, weight.get(parent)! + 1);
  }
  const total = ring1.reduce((t, n) => t + weight.get(n.id)!, 0);
  let half = Math.ceil(ring1.length / 2);
  let best = Infinity;
  for (let k = 1, acc = 0; k < ring1.length; k++) {
    acc += weight.get(ring1[k - 1]!.id)!;
    const gap = Math.abs(total - 2 * acc);
    if (gap < best) { best = gap; half = k; }
  }
  for (const [side, list] of [[1, ring1.slice(0, half)], [-1, ring1.slice(half)]] as const) {
    const s = space(list);
    const ys = list.map((_, i) => (i - (list.length - 1) / 2) * s);
    list.forEach((n, i) => placed.set(n.id, { n, ring: 1, side, y: ys[i]!, lw: 0, lh: labelHeight(n), degree: deg.get(n.id) ?? 0 }));
  }
  // Rings 2 and 3: on the side of what they hang from, as near its height as the column allows.
  for (const ring of [2, 3]) {
    const members = shown.filter((n) => ringOf(n.id) === ring).map((n) => {
      const parents = (nbrs.get(n.id) ?? []).map((p) => placed.get(p)).filter((p): p is Placed => !!p && p.ring === ring - 1);
      const sum = parents.reduce((s, p) => s + p.side, 0);
      const side: -1 | 1 = sum < 0 ? -1 : 1;
      const mine = parents.filter((p) => p.side === side);
      const wish = mine.length ? mine.reduce((s, p) => s + p.y, 0) / mine.length : 0;
      return { n, side, wish };
    });
    for (const side of [1, -1] as const) {
      const col = members.filter((m) => m.side === side).sort((a, b) => a.wish - b.wish || byName(a.n, b.n));
      const s = space(col.map((m) => m.n));
      const ys = spreadColumn(col.map((m) => m.wish), s, -Infinity);
      col.forEach((m, i) => placed.set(m.n.id, { n: m.n, ring, side, y: ys[i]!, lw: 0, lh: labelHeight(m.n), degree: deg.get(m.n.id) ?? 0 }));
    }
  }

  // Columns across: the centre's name under it, each ring's names outward; the names are cut so the
  // rings fit the width, and the outer ring joins the one inside it when they still do not.
  const rings = [1, 2, 3].filter((r) => [...placed.values()].some((p) => p.ring === r));
  const nameW = (n: NetNode, cap: number) => Math.min(cap, Math.max(textWidth(n.label, NET.name) * 1.04, n.sub ? textWidth(n.sub, NET.sub) : 0));
  type Side = 1 | -1;
  const SIDES: Side[] = [1, -1];
  const ringsOn = (side: Side) => rings.filter((r) => [...placed.values()].some((p) => p.ring === r && p.side === side));
  const widest = (ring: number, side: Side, c: number) => Math.max(0, ...[...placed.values()].filter((p) => p.ring === ring && p.side === side).map((p) => nameW(p.n, c)));
  // Each side fits its own names. What gives way when it is short, in this order: the length of its
  // lines (down to half), its names (down to NET.minLabel), the centre's name (down to the others'),
  // the outer ring.
  const fits: Record<Side, { cap: number; reach: number }> = { 1: { cap: NET.maxLabel, reach: NET.reach }, [-1]: { cap: NET.maxLabel, reach: NET.reach } };
  let centerCap = 240;
  const offsets = (side: Side) => {
    const f = fits[side];
    const centerHalf = Math.max(nameW(center, centerCap), 40) / 2;
    const out = new Map<number, number>();
    let at = Math.max(centerHalf + NET.near + NET.r, f.reach + NET.rCenter);
    const mine = ringsOn(side);
    for (const r of mine) {
      out.set(r, at);
      at += NET.r + NET.near + widest(r, side, f.cap) + f.reach + NET.r;
    }
    const last = mine[mine.length - 1];
    return { out, centerHalf, half: last !== undefined ? out.get(last)! + NET.r + NET.near + widest(last, side, f.cap) : centerHalf };
  };
  const tooWide = (side: Side) => offsets(side).half > W / 2 - NET.pad;
  const squeeze = () => {
    for (const side of SIDES) {
      while (tooWide(side) && fits[side].reach > NET.reach / 2) fits[side] = { ...fits[side], reach: Math.max(NET.reach / 2, fits[side].reach - 4) };
      while (tooWide(side) && fits[side].cap > NET.minLabel) fits[side] = { ...fits[side], cap: Math.max(NET.minLabel, fits[side].cap - 8) };
    }
    while (SIDES.some(tooWide) && centerCap > Math.min(fits[1].cap, fits[-1].cap)) centerCap -= 8;
  };
  squeeze();
  if (SIDES.some(tooWide) && rings.includes(3)) {
    // Too narrow for three rings: the outer one moves into the second's column, below its own.
    for (const p of placed.values()) if (p.ring === 3) p.ring = 2;
    rings.pop();
    for (const side of SIDES) {
      const col = [...placed.values()].filter((p) => p.ring === 2 && p.side === side).sort((a, b) => a.y - b.y || byName(a.n, b.n));
      const s = space(col.map((p) => p.n));
      const ys = spreadColumn(col.map((p) => p.y), s, -Infinity);
      col.forEach((p, i) => { p.y = ys[i]!; });
    }
    squeeze();
  }
  for (const side of SIDES) {
    // Still short (a phone-sized box): the names are cut to what is left.
    while (tooWide(side) && fits[side].cap > 40) { fits[side] = { ...fits[side], cap: fits[side].cap - 4 }; centerCap = Math.min(centerCap, fits[side].cap); }
    // Room to spare: longer lines, up to twice as long, so the drawing takes its width.
    const n = ringsOn(side).length;
    if (!tooWide(side) && n) fits[side] = { ...fits[side], reach: Math.min(NET.reach * 2, fits[side].reach + (W / 2 - NET.pad - offsets(side).half) / n) };
  }
  const off = { 1: offsets(1), [-1]: offsets(-1) } as Record<Side, ReturnType<typeof offsets>>;
  const capOf = (side: number) => (side === 0 ? centerCap : fits[side as Side].cap);
  const centerHalf = off[1].centerHalf;

  // Heights: the centre at 0; everything moved down so the highest name is at the top pad.
  const all = [...placed.values()];
  const top = Math.min(-NET.rCenter, ...all.map((p) => p.y - Math.max(NET.r, p.lh / 2)));
  const bottom = Math.max(NET.rCenter + NET.near + labelHeight(center), ...all.map((p) => p.y + Math.max(NET.r, p.lh / 2)));
  const shift = NET.pad - top;
  const span = Math.max(1, bottom - top);
  const cx = W / 2;
  // A gentle bend: the ends of a column come in a little, like a ring; every column the same at a
  // given height, so two names side by side keep their gap.
  const bend = Math.min(36, W * 0.03);
  const mid = (top + bottom) / 2;
  const xAt = (ring: number, side: number, y: number) => {
    if (ring === 0) return cx;
    const k = (y - mid) / (span / 2);
    return cx + side * (off[side as Side].out.get(ring)! - bend * k * k);
  };

  const boxes: NodeBox[] = [];
  for (const p of all) {
    const y = p.y + shift;
    const x = xAt(p.ring, p.side, p.y);
    const r = p.ring === 0 ? NET.rCenter : NET.r;
    const label = fitText(p.n.label, p.ring === 0 ? centerHalf * 2 : capOf(p.side), NET.name);
    const sub = p.n.sub ? fitText(p.n.sub, p.ring === 0 ? centerHalf * 2 : capOf(p.side), NET.sub) : '';
    const w = Math.max(textWidth(label, NET.name) * 1.04, sub ? textWidth(sub, NET.sub) : 0);
    const lh = labelHeight(p.n);
    const labelBox = p.side === 0
      ? { x0: x - w / 2, x1: x + w / 2, y0: y + r + NET.near - 2, y1: y + r + NET.near - 2 + lh }
      : p.side > 0
        ? { x0: x + r + NET.near, x1: x + r + NET.near + w, y0: y - lh / 2, y1: y + lh / 2 }
        : { x0: x - r - NET.near - w, x1: x - r - NET.near, y0: y - lh / 2, y1: y + lh / 2 };
    boxes.push({ id: p.n.id, node: p.n, x: round(x), y: round(y), r, ring: p.ring, side: p.side, label, sub, labelBox: roundBox(labelBox), degree: p.degree });
  }

  // The loose ones, with no path to the centre: a row (or rows) under the rest.
  let height = span + 2 * NET.pad;
  const loose = shown.filter((n) => ringOf(n.id) === -1).sort((a, b) => KIND_ORDER[a.kind] - KIND_ORDER[b.kind] || byName(a, b));
  if (loose.length) {
    const cap = Math.min(fits[1].cap, fits[-1].cap);
    const cell = NET.r * 2 + NET.near + Math.min(cap, NET.maxLabel) + 24;
    const perRow = Math.max(1, Math.floor((W - 2 * NET.pad) / cell));
    const rowH = Math.max(...loose.map(labelHeight), 2 * NET.r) + NET.rowGap;
    const y0 = height + 16;
    loose.forEach((n, i) => {
      const x = NET.pad + NET.r + (i % perRow) * cell;
      const y = y0 + Math.floor(i / perRow) * rowH + rowH / 2;
      const label = fitText(n.label, Math.min(cap, NET.maxLabel), NET.name);
      const sub = n.sub ? fitText(n.sub, Math.min(cap, NET.maxLabel), NET.sub) : '';
      const w = Math.max(textWidth(label, NET.name) * 1.04, sub ? textWidth(sub, NET.sub) : 0);
      const lh = labelHeight(n);
      boxes.push({
        id: n.id, node: n, x: round(x), y: round(y), r: NET.r, ring: -1, side: 1, label, sub, degree: deg.get(n.id) ?? 0,
        labelBox: roundBox({ x0: x + NET.r + NET.near, x1: x + NET.r + NET.near + w, y0: y - lh / 2, y1: y + lh / 2 }),
      });
    });
    height = y0 + Math.ceil(loose.length / perRow) * rowH + NET.pad;
  }
  height = Math.max(NET.minHeight, Math.ceil(height));
  // A small drawing sits in the middle of its height.
  if (span + 2 * NET.pad < NET.minHeight && !loose.length) {
    const down = (NET.minHeight - span - 2 * NET.pad) / 2;
    for (const b of boxes) { b.y = round(b.y + down); b.labelBox = roundBox({ ...b.labelBox, y0: b.labelBox.y0 + down, y1: b.labelBox.y1 + down }); }
  }

  const at = new Map(boxes.map((b) => [b.id, b]));
  const lines = edges.map((e) => edgeLine(e, at.get(e.from)!, at.get(e.to)!, cx, height));
  boxes.sort((a, b) => (a.id < b.id ? -1 : 1));

  // Keyboard columns: left rings from the outside in, the centre, the right rings, the loose row.
  const columns: string[][] = [];
  const col = (ring: number, side: number) => boxes.filter((b) => b.ring === ring && b.side === side).sort((a, b) => a.y - b.y).map((b) => b.id);
  for (const r of [...rings].reverse()) columns.push(col(r, -1));
  columns.push([centerId]);
  for (const r of rings) columns.push(col(r, 1));
  const looseIds = boxes.filter((b) => b.ring === -1).sort((a, b) => a.y - b.y || a.x - b.x).map((b) => b.id);
  if (looseIds.length) columns.push(looseIds);
  return { width: W, height, centerId, nodes: boxes, edges: lines, hidden: input.nodes.length - shown.length, ignored, columns: columns.filter((c) => c.length) };
}

const round = (v: number) => Math.round(v * 10) / 10;
const roundBox = (b: { x0: number; x1: number; y0: number; y1: number }) => ({ x0: round(b.x0), x1: round(b.x1), y0: round(b.y0), y1: round(b.y1) });

/**
 * A relation's line, from the edge of one mark to the edge of the other. Straight between columns;
 * bowed outward between two of the same column; around the centre, above or below it, between the
 * two sides.
 */
function edgeLine(e: NetEdge, a: NodeBox, b: NodeBox, cx: number, height: number): EdgeLine {
  const sameCol = a.ring === b.ring && a.side === b.side && a.ring > 0;
  const across = a.side !== 0 && b.side !== 0 && a.side !== b.side && a.ring !== -1 && b.ring !== -1;
  let c: { x: number; y: number } | null = null;
  if (sameCol) c = { x: (a.x + b.x) / 2 + a.side * (24 + Math.abs(a.y - b.y) * 0.3), y: (a.y + b.y) / 2 };
  else if (across) {
    const up = (a.y + b.y) / 2 < height / 2;
    c = { x: cx, y: up ? Math.min(a.y, b.y) - 40 : Math.max(a.y, b.y) + 40 };
  }
  const from = c ?? b;
  const to = c ?? a;
  // Between two columns of one side, the line leaves the inner node from the end of its name, so it
  // never runs through it.
  const outward = !c && a.side === b.side && a.side !== 0 && a.ring > 0 && b.ring > 0 && a.ring !== b.ring;
  const inner = outward ? (a.ring < b.ring ? a : b) : null;
  const leave = (n: NodeBox, q: { x: number; y: number }) => (n === inner
    ? { x: n.side > 0 ? n.labelBox.x1 + 4 : n.labelBox.x0 - 4, y: n.y }
    : toward(n, q, n.r + 2));
  const p0 = leave(a, from);
  const p1 = leave(b, to);
  if (!c) {
    return { id: e.id, edge: e, path: `M${round(p0.x)},${round(p0.y)}L${round(p1.x)},${round(p1.y)}`, mid: { x: round((p0.x + p1.x) / 2), y: round((p0.y + p1.y) / 2) } };
  }
  const m = { x: 0.25 * p0.x + 0.5 * c.x + 0.25 * p1.x, y: 0.25 * p0.y + 0.5 * c.y + 0.25 * p1.y };
  return { id: e.id, edge: e, path: `M${round(p0.x)},${round(p0.y)}Q${round(c.x)},${round(c.y)} ${round(p1.x)},${round(p1.y)}`, mid: { x: round(m.x), y: round(m.y) } };
}

/** The point `d` from `p` toward `q`. */
function toward(p: { x: number; y: number }, q: { x: number; y: number }, d: number) {
  const dx = q.x - p.x;
  const dy = q.y - p.y;
  const len = Math.hypot(dx, dy) || 1;
  return { x: p.x + (dx / len) * d, y: p.y + (dy / len) * d };
}

export interface NetListItem { node: NetNode; edge: NetEdge; out: boolean }

/** The network as a list, for a phone: the centre, its relations by type, and the rest as sentences. */
export function networkList(input: { nodes: readonly NetNode[]; edges: readonly NetEdge[]; center?: string | null; types: readonly { id: string; label: string }[] }): {
  center: (NetNode & { count: number }) | null;
  groups: { type: string; label: string; items: NetListItem[] }[];
  others: { from: NetNode; to: NetNode; edge: NetEdge }[];
} {
  const { ok } = validEdges(input.nodes, input.edges);
  const centerId = pickCenter(input.nodes, ok, input.center);
  const byId = new Map(input.nodes.map((n) => [n.id, n]));
  if (!centerId) return { center: null, groups: [], others: [] };
  const mine = ok.filter((e) => e.from === centerId || e.to === centerId);
  const order = new Map(input.types.map((t, i) => [t.id, i]));
  const typeIds = [...new Set(mine.map((e) => e.type))].sort((a, b) => (order.get(a) ?? 99) - (order.get(b) ?? 99) || collator.compare(a, b));
  const groups = typeIds.map((type) => ({
    type,
    label: input.types.find((t) => t.id === type)?.label ?? type,
    items: mine.filter((e) => e.type === type)
      .map((e) => ({ node: byId.get(e.from === centerId ? e.to : e.from)!, edge: e, out: e.from === centerId }))
      .sort((a, b) => byName(a.node, b.node)),
  }));
  const others = ok.filter((e) => e.from !== centerId && e.to !== centerId)
    .map((e) => ({ from: byId.get(e.from)!, to: byId.get(e.to)!, edge: e }))
    .sort((a, b) => byName(a.from, b.from) || byName(a.to, b.to));
  return { center: { ...byId.get(centerId)!, count: mine.length }, groups, others };
}

/** «Ver los datos»: every relation, as text. */
export function networkTable(input: { nodes: readonly NetNode[]; edges: readonly NetEdge[]; types: readonly { id: string; label: string }[]; columns: readonly string[]; disputed: string }): { columns: readonly string[]; rows: string[][]; numeric: boolean[] } {
  const { ok } = validEdges(input.nodes, input.edges);
  const byId = new Map(input.nodes.map((n) => [n.id, n]));
  const type = (id: string) => input.types.find((t) => t.id === id)?.label ?? id;
  const rows = ok
    .map((e) => ({ e, a: byId.get(e.from)!, b: byId.get(e.to)! }))
    .sort((x, y) => byName(x.a, y.a) || byName(x.b, y.b))
    .map(({ e, a, b }) => [a.label, e.label ? `${type(e.type)} · ${e.label}` : type(e.type), b.label, e.disputed ? input.disputed : '']);
  return { columns: input.columns, rows, numeric: input.columns.map(() => false) };
}
