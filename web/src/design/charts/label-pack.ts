/**
 * Where the names of a chart go so that two never touch: in rows beside their anchor (a timeline's
 * facts, a life's milestones), gathered into «+N» groups when no row has room, or spread down a
 * column (a network's side). Pure and deterministic: the same items give the same places in any
 * order they come.
 */

export interface PackItem {
  id: string;
  /** Where the label hangs from: its mark. */
  x: number;
  /** The label's width, its mark included. */
  w: number;
}

export interface Placed {
  id: string;
  row: number;
  x0: number;
  x1: number;
  /** `right`: the label starts at its mark; `left`: it ends there. */
  side: 'right' | 'left';
}

export interface PackOptions {
  /** The plot's width: no label leaves it. */
  width: number;
  /** How many rows there are. */
  rows: number;
  /** The least room between two labels of a row. */
  gap: number;
  /** How far the label reaches back past its mark (the mark sits inside the label). */
  lead: number;
}

/** The items in a fixed order: by place, then by name; the order they came in does not count. */
const byPlace = <T extends { id: string; x: number }>(a: T, b: T) => a.x - b.x || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

/**
 * Each label in the first row where it fits: right of its mark, or else left of it (when it would
 * leave the plot or run into the next). What fits in no row is left out, by id, for a group.
 */
export function packLabels(items: readonly PackItem[], o: PackOptions): { placed: Placed[]; left: string[] } {
  const rows: { x0: number; x1: number }[][] = Array.from({ length: Math.max(0, o.rows) }, () => []);
  const free = (r: number, x0: number, x1: number) => x0 >= 0 && x1 <= o.width && rows[r]!.every((b) => x1 + o.gap <= b.x0 || x0 >= b.x1 + o.gap);
  const placed: Placed[] = [];
  const left: string[] = [];
  for (const it of [...items].sort(byPlace)) {
    let spot: Placed | null = null;
    for (let r = 0; r < rows.length && !spot; r++) {
      const right = { x0: it.x - o.lead, x1: it.x - o.lead + it.w };
      const leftSide = { x0: it.x + o.lead - it.w, x1: it.x + o.lead };
      if (free(r, right.x0, right.x1)) spot = { id: it.id, row: r, ...right, side: 'right' };
      else if (free(r, leftSide.x0, leftSide.x1)) spot = { id: it.id, row: r, ...leftSide, side: 'left' };
    }
    if (spot) { rows[spot.row]!.push(spot); placed.push(spot); } else left.push(it.id);
  }
  return { placed, left };
}

export interface Run {
  ids: string[];
  /** Where its first and last marks are. */
  first: number;
  last: number;
  /** The whole group, marks and «+N». */
  x0: number;
  x1: number;
}

/**
 * Anchors with no room for their own label, gathered left to right: a group takes in the next anchor
 * while it falls before the group's «+N» ends. `mark` is a mark's half width; `chip(n)` the width of
 * «+n». No two groups overlap, and none leaves the plot.
 */
export function clusterRuns(items: readonly { id: string; x: number }[], o: { width: number; gap: number; mark: number; chip: (n: number) => number }): Run[] {
  const runs: Run[] = [];
  const end = (r: Run) => r.last + o.mark + 4 + o.chip(r.ids.length);
  for (const it of [...items].sort(byPlace)) {
    const cur = runs[runs.length - 1];
    if (cur && it.x - o.mark <= end(cur) + o.gap) {
      cur.ids.push(it.id);
      cur.last = Math.max(cur.last, it.x);
      cur.x1 = end(cur);
    } else {
      const run: Run = { ids: [it.id], first: it.x, last: it.x, x0: Math.max(0, it.x - o.mark), x1: 0 };
      run.x1 = end(run);
      runs.push(run);
    }
  }
  // A group that would leave the plot on the right writes its «+N» before its marks instead.
  for (const r of runs) {
    if (r.x1 > o.width) {
      const w = o.chip(r.ids.length) + 4;
      r.x0 = Math.max(0, r.first - o.mark - w);
      r.x1 = Math.min(o.width, r.last + o.mark);
    }
  }
  return runs;
}

/**
 * Positions down a column, in the given order, at least `space` apart, each as near its wish as it
 * can be (the least squared distance), none above `top`. Groups that would collide are moved as a
 * block, centred on their wishes.
 */
export function spreadColumn(wishes: readonly number[], space: number, top: number): number[] {
  // Each block: its first index, its size, and where its first item goes.
  const blocks: { from: number; n: number; at: number }[] = [];
  wishes.forEach((w, i) => {
    blocks.push({ from: i, n: 1, at: w });
    for (;;) {
      const b = blocks[blocks.length - 1]!;
      const a = blocks[blocks.length - 2];
      if (!a || a.at + a.n * space <= b.at) break;
      // Merged, the block sits where its items' wishes, each less its offset in the block, average.
      const n = a.n + b.n;
      let sum = 0;
      for (let k = 0; k < n; k++) sum += wishes[a.from + k]! - k * space;
      blocks.splice(blocks.length - 2, 2, { from: a.from, n, at: sum / n });
    }
  });
  const out: number[] = [];
  for (const b of blocks) for (let k = 0; k < b.n; k++) out.push(b.at + k * space);
  // Above the top: the whole column moves down, keeping its spacing where it has to.
  for (let i = 0; i < out.length; i++) out[i] = Math.max(out[i]!, i === 0 ? top : out[i - 1]! + space);
  return out.map((y) => Math.round(y * 100) / 100);
}
