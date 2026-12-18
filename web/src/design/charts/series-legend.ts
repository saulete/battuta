/**
 * The legend of a chart of several series: at most six, the rest added up into «Otros» in the quiet
 * grey, and one entry per series with its mark (a dot, or how its comparison is drawn) and, when
 * there are two value axes, the axis it is read on. Pure.
 */
import type { ChartSeries } from './columns.tsx';
import type { ChartColor } from './scale.ts';

/** Series a legend names one by one; one more would be «Otros». */
export const LEGEND_MAX = 6;

/** Columns past which a mark per column is a crowd: the period before is then a dashed line. */
export const MARKS_MAX = 45;

/** A legend entry: the series' name, its hue, its mark, and a word after the name («eje derecho»). */
export interface LegendItem {
  label: string;
  color: ChartColor;
  /** `dot` a series; `dash` a comparison drawn as a dashed line; `tick` one drawn as a mark over a column. */
  mark?: 'dot' | 'dash' | 'tick';
  note?: string;
}

/**
 * Up to `max` series as they come (the order is the page's: the largest first), and the rest added
 * up position by position into `others`, in grey. Seven fit as they are. Only series of the same
 * axis are added up (never sessions with a rate): each axis folds its own rest into its own
 * «Otros», read on that axis. A comparison stays as it came, after the rest, unless the series it
 * compares went into «Otros»: then it has nothing left to compare and goes too.
 */
export function foldSeries(series: readonly ChartSeries[], others: string, max = LEGEND_MAX): ChartSeries[] {
  const main = series.filter((s) => !s.compare);
  if (main.length <= max + 1) return [...series];
  const side = (s: ChartSeries) => s.axis ?? 'left';
  const kept = main.slice(0, max);
  const rest = main.slice(max);
  const folded = (['left', 'right'] as const).flatMap((axis): ChartSeries[] => {
    const mine = rest.filter((s) => side(s) === axis);
    if (mine.length <= 1) return mine;
    const n = Math.max(...mine.map((s) => s.values.length));
    const values = Array.from({ length: n }, (_, i) => {
      const here = mine.map((s) => s.values[i] ?? null).filter((v): v is number => v !== null);
      return here.length ? here.reduce((a, b) => a + b, 0) : null;
    });
    return [{ name: others, values, color: 'muted', ...(axis === 'right' ? { axis } : {}) }];
  });
  const gone = rest.filter((s) => !folded.includes(s));
  const compares = series.filter((c) => c.compare && !gone.some((m) => m.color === c.color && side(m) === side(c)));
  return [...kept, ...folded, ...compares];
}

/**
 * The legend of these series as `form` draws them. With a series on the right axis, each entry says
 * its axis (`words.left`, `words.right`); with one axis, none does. Columns past `MARKS_MAX`
 * categories draw the period before as a dashed line, and so does its entry.
 */
export function seriesLegend(series: readonly ChartSeries[], form: 'columns' | 'lines' | 'area' | 'bars', words?: { left: string; right: string }): LegendItem[] {
  const two = series.some((s) => s.axis === 'right');
  const many = Math.max(0, ...series.map((s) => s.values.length)) > MARKS_MAX;
  const ticks = form === 'bars' || (form === 'columns' && !many);
  return series.map((s) => {
    const item: LegendItem = { label: s.name, color: s.color, mark: s.compare ? (ticks ? 'tick' : 'dash') : 'dot' };
    if (two && words) item.note = s.axis === 'right' ? words.right : words.left;
    return item;
  });
}
