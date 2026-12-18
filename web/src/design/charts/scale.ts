/**
 * The arithmetic of the charts, apart from what draws them: round ticks for an axis, how many of a
 * row of labels fit, and an estimate of a label's width. Pure, so it is tested on its own.
 */

/** A chart's colour: one of the eight hues of the palette, in order, or the quiet comparison grey. */
export type ChartColor = 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 'muted';

/** The class that paints a mark: `fill` for bars, slices and points, `stroke` for lines, `ink` for a border in HTML. */
export const colorClass = (c: ChartColor, kind: 'fill' | 'stroke' | 'bg' | 'ink'): string => `ds-${kind}-${c}`;

/** The hue of the n-th series (from 0): the palette in order, never cycled; past eight, grey. */
export const nthColor = (n: number): ChartColor => (n >= 0 && n < 8 ? ((n + 1) as ChartColor) : 'muted');

/** Heights of a chart's plot, in px: small, normal and large. */
export const CHART_HEIGHTS = { sm: 200, md: 280, lg: 400 } as const;
export type ChartHeight = keyof typeof CHART_HEIGHTS;

/** The axis text, `--s-text-meta`: what the label widths are estimated with. */
export const AXIS_FONT = 12;

/**
 * About how wide a label is, in px. No canvas to measure with in every place the pieces run (the
 * page's box, the tests), so a mean advance of Inter: digits and capitals a bit wider than the rest.
 */
export function textWidth(text: string, font = AXIS_FONT): number {
  let w = 0;
  for (const ch of text) w += /[0-9A-ZÁÉÍÓÚÑ€%]/.test(ch) ? 0.64 : /[\s.,:;'’|il]/.test(ch) ? 0.3 : 0.55;
  return w * font;
}

/** A label cut to `max` px with one «…», never in the middle of a number and its sign. */
export function fitText(text: string, max: number, font = AXIS_FONT): string {
  if (textWidth(text, font) <= max) return text;
  let out = text;
  while (out.length > 1 && textWidth(`${out}…`, font) > max) out = out.slice(0, -1);
  return `${out.trimEnd()}…`;
}

/** The round step nearest `span / count`: 1, 2, 2.5 or 5 times a power of ten. */
function niceStep(span: number, count: number): number {
  const raw = span / Math.max(1, count);
  const pow = 10 ** Math.floor(Math.log10(raw));
  const unit = raw / pow;
  const nice = unit < 1.5 ? 1 : unit < 2.25 ? 2 : unit < 3.5 ? 2.5 : unit < 7.5 ? 5 : 10;
  return nice * pow;
}

export interface Axis {
  min: number;
  max: number;
  ticks: number[];
}

/**
 * Round ticks covering `values`, about `count` of them. A magnitude (`zero`) always starts at 0 and
 * keeps it in sight with negatives too; a position (a ranking) starts near its smallest value.
 */
export function niceAxis(values: readonly number[], count = 5, zero = true): Axis {
  const finite = values.filter((v) => Number.isFinite(v));
  let lo = finite.length ? Math.min(...finite) : 0;
  let hi = finite.length ? Math.max(...finite) : 1;
  if (zero) { lo = Math.min(0, lo); hi = Math.max(0, hi); }
  if (lo === hi) { hi = lo === 0 ? 1 : lo + Math.abs(lo) * 0.5; if (!zero) lo -= Math.abs(lo) * 0.5; }
  const step = niceStep(hi - lo, count);
  const min = Math.floor(lo / step + 1e-9) * step;
  const max = Math.ceil(hi / step - 1e-9) * step;
  const ticks: number[] = [];
  for (let v = min; v <= max + step / 2; v += step) ticks.push(Math.round(v / step) * step);
  return { min, max, ticks };
}

/** Where a value falls between `from` (at `min`) and `to` (at `max`). */
export const place = (v: number, a: Axis, from: number, to: number): number =>
  a.max === a.min ? from : from + ((v - a.min) / (a.max - a.min)) * (to - from);

/**
 * How many slots a row of labels takes per label written: 1 when they all fit in their slot, 2 to
 * write one of every two, and so on. Never two labels touching (an 8 px gap at least).
 */
export function labelStep(labels: readonly string[], slot: number, font = AXIS_FONT, gap = 8): number {
  if (!labels.length || slot <= 0) return 1;
  const widest = Math.max(...labels.map((l) => textWidth(l, font)));
  return Math.max(1, Math.ceil((widest + gap) / slot));
}

/** The share of each value in their sum, from 0 to 1 (0 when they add up to nothing). */
export function shares(values: readonly number[]): number[] {
  const total = values.reduce((s, v) => s + Math.max(0, v), 0);
  return values.map((v) => (total > 0 ? Math.max(0, v) / total : 0));
}

/** Which of `steps` levels a value takes, from 0 (none) to steps - 1 (the largest). */
export function level(v: number | null, max: number, steps = 5): number | null {
  if (v === null || !Number.isFinite(v)) return null;
  if (v <= 0 || max <= 0) return 0;
  return Math.min(steps - 1, 1 + Math.floor((v / max) * (steps - 1) - 1e-9));
}

/**
 * A bar from its base to its end, with its free end rounded (4 px, less on a short bar) and the end
 * on the axis square: the bar stands on the line. Vertical (`x`, `w` across) or horizontal. A part
 * inside a pile is square at both ends (`round` 0).
 */
export function barPath(across: number, thick: number, base: number, end: number, vertical = true, round = 4): string {
  const len = Math.abs(end - base);
  const r = Math.min(round, thick / 2, len);
  const dir = end < base ? -1 : 1;
  const a0 = across;
  const a1 = across + thick;
  const e = end;
  const ei = end - dir * r;
  if (vertical) {
    return `M${a0},${base}V${ei}Q${a0},${e} ${a0 + r},${e}H${a1 - r}Q${a1},${e} ${a1},${ei}V${base}Z`;
  }
  return `M${base},${a0}H${ei}Q${e},${a0} ${e},${a0 + r}V${a1 - r}Q${e},${a1} ${ei},${a1}H${base}Z`;
}
