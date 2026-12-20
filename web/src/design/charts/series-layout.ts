/**
 * The arithmetic of charts with several series, apart from what draws them: piles of stacked parts,
 * a right axis whose rules fall on the left one's, an inverted axis for marks that stand on the
 * floor, and how wide each column of a group is. Pure, so it is tested on its own.
 */
import { niceAxis, type Axis } from './scale.ts';

/** Where a stacked part starts and ends, in values. */
export interface Part { from: number; to: number }

/**
 * The parts of each series piled position by position, in the order given: positives up from zero,
 * negatives down from it, so a fall never hides under a rise. A missing value is a part of no height.
 */
export function stack(values: readonly (readonly (number | null)[])[]): Part[][] {
  const n = Math.max(0, ...values.map((v) => v.length));
  const up = new Array<number>(n).fill(0);
  const down = new Array<number>(n).fill(0);
  return values.map((row) => Array.from({ length: n }, (_, i) => {
    const v = row[i] ?? null;
    if (v === null || v === 0) return { from: up[i]!, to: up[i]! };
    const pile = v > 0 ? up : down;
    const from = pile[i]!;
    pile[i] = from + v;
    return { from, to: pile[i]! };
  }));
}

/** The lowest and highest a pile reaches: what its value axis covers. */
export function stackExtent(parts: readonly (readonly Part[])[]): [number, number] {
  let lo = 0;
  let hi = 0;
  for (const row of parts) for (const p of row) { lo = Math.min(lo, p.from, p.to); hi = Math.max(hi, p.from, p.to); }
  return [lo, hi];
}

/** The round steps, in order: 1, 2, 2.5 and 5 times a power of ten. */
function roundAbove(raw: number): number {
  const pow = 10 ** Math.floor(Math.log10(raw));
  const unit = raw / pow;
  return (unit <= 1 ? 1 : unit <= 2 ? 2 : unit <= 2.5 ? 2.5 : unit <= 5 ? 5 : 10) * pow;
}

/**
 * A second value axis with exactly `steps` round steps, so that its ticks fall on the left axis's
 * rules and one set of lines serves both. The smallest round step that covers the values.
 */
export function alignedAxis(values: readonly number[], steps: number, zero = true): Axis {
  const finite = values.filter((v) => Number.isFinite(v));
  let lo = finite.length ? Math.min(...finite) : 0;
  let hi = finite.length ? Math.max(...finite) : 1;
  if (zero) { lo = Math.min(0, lo); hi = Math.max(0, hi); }
  if (lo === hi) { hi = lo === 0 ? 1 : lo + Math.abs(lo) * 0.5; if (!zero) lo -= Math.abs(lo) * 0.5; }
  const n = Math.max(1, steps);
  let step = roundAbove((hi - lo) / n);
  let min = Math.floor(lo / step + 1e-9) * step;
  // The floor of `lo` may leave the top short: the next round step then.
  for (let guard = 0; min + n * step < hi - 1e-9 && guard < 8; guard++) {
    step = roundAbove(step * 1.01);
    min = Math.floor(lo / step + 1e-9) * step;
  }
  const ticks = Array.from({ length: n + 1 }, (_, k) => Math.round((min + k * step) / step) * step);
  return { min: ticks[0]!, max: ticks[n]!, ticks };
}

/**
 * The two value axes of a chart read on both sides. With no negatives, the left one round and the
 * right one aligned to its steps. With a negative on either side, zero has to fall on the same
 * rule for both, or a column at 0 on the right would stand on −20 of the left: both take the same
 * number of round steps with zero on the same tick, the fewest steps and the least empty room.
 */
export function pairedAxes(leftValues: readonly number[], rightValues: readonly number[], zero = true, count = 5): { left: Axis; right: Axis } {
  const left = niceAxis(leftValues, count, zero);
  const steps = left.ticks.length - 1;
  const span = (values: readonly number[]): [number, number] => {
    const finite = values.filter((v) => Number.isFinite(v));
    return [Math.min(0, ...finite), Math.max(0, ...finite)];
  };
  const [lLo, lHi] = span(leftValues);
  const [rLo, rHi] = span(rightValues);
  if (!zero || (lLo >= 0 && rLo >= 0)) return { left, right: alignedAxis(rightValues, steps, zero) };
  /** The round step that fits `lo` in `below` steps under zero and `hi` in `above` over it. */
  const stepFor = (lo: number, hi: number, below: number, above: number): number | null => {
    if ((lo < 0 && below === 0) || (hi > 0 && above === 0)) return null;
    const need = Math.max(below ? -lo / below : 0, above ? hi / above : 0);
    return need > 0 ? roundAbove(need) : 1;
  };
  let best: { cost: number; n: number; k: number; l: number; r: number } | null = null;
  for (let n = Math.max(2, steps); n <= steps + 3; n++) {
    for (let k = 0; k <= n; k++) {
      const l = stepFor(lLo, lHi, k, n - k);
      const r = stepFor(rLo, rHi, k, n - k);
      if (l === null || r === null) continue;
      // The share of each axis left empty, and a little for each step more than the left took alone.
      const cost = (n * l) / Math.max(lHi - lLo, 1e-12) + (n * r) / Math.max(rHi - rLo, 1e-12) + 0.1 * (n - steps);
      if (!best || cost < best.cost - 1e-9) best = { cost, n, k, l, r };
    }
  }
  const axis = (step: number, n: number, k: number): Axis => {
    const ticks = Array.from({ length: n + 1 }, (_, j) => Math.round((j - k) * step / step) * step);
    return { min: ticks[0]!, max: ticks[n]!, ticks };
  };
  return { left: axis(best!.l, best!.n, best!.k), right: axis(best!.r, best!.n, best!.k) };
}

/**
 * The axis of a measure where less is better. When every value is a position or a rank (1 or more),
 * its best end is 1, the best there can be, not the best there is: an average position of 5 never
 * reads as the top. Anything else (a rate, a time) keeps its round axis.
 */
export function bestFirstAxis(values: readonly number[], count = 5): Axis {
  const finite = values.filter((v) => Number.isFinite(v));
  if (!finite.length || Math.min(...finite) < 1) return niceAxis(values, count, false);
  const a = niceAxis([1, ...finite], count, false);
  const step = a.ticks.length > 1 ? a.ticks[1]! - a.ticks[0]! : 1;
  // 1, then the round steps above it that leave room for its label.
  const ticks = [1, ...a.ticks.filter((t) => t > 1 && t - 1 >= step * 0.4)];
  return { min: 1, max: ticks.at(-1)!, ticks };
}

/**
 * The axis of a measure where less is better (a position, 1 the best), for marks that stand on the
 * floor: the best on top, and a round step below the largest when it would lie on the floor, so
 * the worst still stands a little.
 */
export function floorAxis(values: readonly number[], count = 5): Axis {
  const a = bestFirstAxis(values, count);
  const finite = values.filter((v) => Number.isFinite(v));
  if (!finite.length || a.ticks.length < 2) return a;
  const step = a.ticks.at(-1)! - a.ticks.at(-2)!;
  if (a.max - Math.max(...finite) >= step / 2) return a;
  const max = Math.round((a.max + step) / step) * step;
  return { min: a.min, max, ticks: [...a.ticks, max] };
}

/**
 * How wide each column of a group is in a slot: 72 % of the slot shared by the series, 2 px between
 * them and 28 px at most. When that would spill into the next slot (many days, several series), the
 * gaps go and the columns thin to fit.
 */
export function columnGeometry(slot: number, groups: number): { bar: number; gap: number; used: number } {
  const k = Math.max(1, groups);
  const group = slot * 0.72;
  let gap = k > 1 ? 2 : 0;
  let bar = Math.max(2, Math.min(28, (group - gap * (k - 1)) / k));
  if (bar * k + gap * (k - 1) > slot) {
    gap = 0;
    bar = Math.min(slot / k, Math.max(1, group / k));
  }
  return { bar, gap, used: bar * k + gap * (k - 1) };
}

/** A named place across the categories (a time, a distance): `at` is a category's position, 0 the first, a fraction between two. */
export interface ChartMark { at: number; label: string }

/**
 * Where each mark falls, in px: on the centre of its category, or between two centres in
 * proportion. One before the first category or past the last (or not a number) is left out.
 */
export function marksAcross(marks: readonly ChartMark[] | undefined, count: number, left: number, slot: number): { x: number; label: string }[] {
  return marksIn(marks, count).map((m) => ({ x: left + slot * (m.at + 0.5), label: m.label }));
}

/** The marks that fall between the first category and the last: the ones drawn. */
export function marksIn(marks: readonly ChartMark[] | undefined, count: number): ChartMark[] {
  return (marks ?? []).filter((m) => Number.isFinite(m.at) && m.at >= 0 && m.at <= count - 1);
}
