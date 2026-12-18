import type { VNode } from 'preact';
import { BannerBar, EmptyNotice, Indicator, IndicatorRow } from '../../../design/primitives.tsx';
import { change, compareOf, comparedBy, isChange, isCross, isYear, sparkGrain, type AnyMeasure, type Chosen, type HighlightsBlock, type IndicatorsBlock, type NoteBlock, type OriginBlock, type PanelBlock } from '../../../../../src/shared/pages/templates/panel/index.ts';
import { scoped } from '../../../../../src/shared/pages/templates/panel/chart-data.ts';
import { Markdown } from '../../markdown.tsx';
import { ChartBlockView } from './chart-block.tsx';
import { filterNames, formatOf, keyLabel, partialOf, periodOf, shown, thinBefore, vs, type PanelCtx } from './context.ts';
import { FunnelBlockView } from './funnel-block.tsx';
import { RowsBlockView, TableBlockView } from './table-blocks.tsx';

/**
 * A panel's blocks drawn with Battuta's pieces. Everything is computed here from the sources and the
 * filters chosen, the same in Battuta's box and in a downloaded file. A period with nothing in it says
 * so, never a blank; a cross a filter would bend on one side only says that instead of a number.
 */

export type { PanelCtx } from './context.ts';

/**
 * The small line under a figure: by month in the year (as it has always been), by day, week or month
 * over another period, as long as the period is; with its last stretch dashed while it runs.
 */
function sparkOf(c: PanelCtx, m: AnyMeasure, chosen: Chosen): { values: (number | null)[]; color: 1; partialLast: boolean } | undefined {
  const w = c.q.windowOf(m, chosen, 'current', c.tab);
  const by = isYear(chosen.period) || !w ? 'month' : sparkGrain(w);
  const t = c.q.timeline(m, by, chosen, 'current', c.tab);
  const values = by === 'month' ? c.q.byMonth(m, chosen, 'current', c.tab) : t.values;
  if (values.length < 3) return undefined;
  const partial = partialOf(c, { kind: 'time', by, keys: t.keys, now: values, before: null, window: w, asAlways: isYear(chosen.period) }, periodOf(c, m)?.last ?? null);
  return { values, color: 1, partialLast: !!partial && partial.index === values.length - 1 };
}

/**
 * A row of figures, each against what it is compared with: its own comparison, else its block's,
 * else the page's; by default the year before, as always. A change in % is not compared again.
 */
function Indicators({ b, c }: { b: IndicatorsBlock; c: PanelCtx }): VNode {
  return (
    <IndicatorRow label={b.title}>
      {b.items.map((it, i) => {
        const cmp = compareOf(it.compare, b.compare, c.compare, !isChange(it.measure));
        const chosen = comparedBy(scoped(c.chosen, b.period), cmp);
        const format = formatOf(it.measure, it.format);
        const v = c.q.value(it.measure, chosen, 'current', c.tab);
        const before = cmp ? c.q.value(it.measure, chosen, 'previous', c.tab) : null;
        const d = change(v, before);
        const thin = d !== null && thinBefore(c, it.measure, chosen);
        const direction = d === null || d === 0 ? 'flat' : d > 0 ? 'up' : 'down';
        const good = direction === 'flat' ? null : (it.better === 'down') === (direction === 'down');
        const bent = isCross(it.measure) ? c.q.oneSided(it.measure, chosen, c.tab) : [];
        const whole = it.of && v !== null ? c.q.value(it.of.measure, chosen, 'current', c.tab) : null;
        const note = bent.length ? c.tr('pages.engine.crossBent', { filters: filterNames(c, bent) })
          : v === null ? c.tr('pages.engine.noData')
            : it.of && whole ? c.tr('pages.engine.shareOf', { share: c.fmt.value(v / whole, 'percent'), label: it.of.label })
              : [it.note ?? (d === null ? undefined : vs(c, it.measure, chosen)), thin ? c.tr('pages.engine.thinBefore') : undefined].filter(Boolean).join(' · ') || undefined;
        return (
          <Indicator
            key={i}
            label={it.label}
            value={shown(c, v, format)}
            delta={d === null ? undefined : { text: c.fmt.change(d), direction, good, ...(thin ? { muted: true } : {}) }}
            note={note}
            spark={it.spark === false || v === null ? undefined : sparkOf(c, it.measure, chosen)}
          />
        );
      })}
    </IndicatorRow>
  );
}

/** Facts computed from the data, never read into it: the best month, the first value, the biggest rise and fall. */
function Highlights({ b, c: outer }: { b: HighlightsBlock; c: PanelCtx }): VNode {
  // The rise and the fall against the page's comparison, or the year before.
  const c = { ...outer, chosen: comparedBy(scoped(outer.chosen, b.period), compareOf(undefined, undefined, outer.compare, true) ?? { kind: 'year', said: false }) };
  const format = formatOf(b.measure, b.format);
  const tr = c.tr;
  const items: VNode[] = [];
  const t = c.q.timeline(b.measure, 'month', c.chosen, 'current', c.tab);
  const months = c.q.byMonth(b.measure, c.chosen, 'current', c.tab);
  const best = months.reduce<number>((at, v, i) => ((v ?? -Infinity) > (months[at] ?? -Infinity) ? i : at), 0);
  const day = t.keys[best] ?? `0000-${String(c.chosen.from + best).padStart(2, '0')}-01`;
  const years = t.keys.length > 1 && t.keys[0]!.slice(0, 4) !== t.keys.at(-1)!.slice(0, 4);
  const monthName = c.words.monthsLong[Number(day.slice(5, 7)) - 1]!;
  if (months[best] != null) items.push(<Indicator key="m" label={tr('pages.highlights.bestMonth')} name value={years ? tr('pages.engine.monthYear', { month: monthName, year: day.slice(0, 4) }) : monthName} note={c.fmt.value(months[best]!, format)} />);
  if (b.column) {
    const now = c.q.byColumn(b.measure, b.column, c.chosen, 'current', c.tab);
    if (now[0]) items.push(<Indicator key="t" label={tr('pages.highlights.top', { column: b.column })} name value={keyLabel(c, now[0].key)} note={c.fmt.value(now[0].value, format)} />);
    const before = new Map(c.q.byColumn(b.measure, b.column, c.chosen, 'previous', c.tab).map((g) => [g.key, g.value]));
    const moves = now.map((g) => ({ key: g.key, d: change(g.value, before.get(g.key) ?? null) })).filter((m): m is { key: string; d: number } => m.d !== null);
    const rise = moves.filter((m) => m.d > 0).sort((x, y) => y.d - x.d)[0];
    const fall = moves.filter((m) => m.d < 0).sort((x, y) => x.d - y.d)[0];
    if (rise) items.push(<Indicator key="r" label={tr('pages.highlights.rise')} name value={keyLabel(c, rise.key)} delta={{ text: c.fmt.change(rise.d), direction: 'up', good: true }} note={vs(c, b.measure)} />);
    if (fall) items.push(<Indicator key="f" label={tr('pages.highlights.fall')} name value={keyLabel(c, fall.key)} delta={{ text: c.fmt.change(fall.d), direction: 'down', good: false }} note={vs(c, b.measure)} />);
  }
  if (!items.length) return <EmptyNotice status>{tr('pages.engine.noData')}</EmptyNotice>;
  // Beside a chart (`span: half`), two by two.
  return <IndicatorRow label={b.title ?? tr('pages.highlights.title')} class={b.span && b.span !== 'wide' ? `ds-span-${b.span}` : undefined}>{items}</IndicatorRow>;
}

/** A block, or what keeps it from being drawn, in its place. */
export function PanelBlockView({ b, c, Origin }: { b: PanelBlock; c: PanelCtx; Origin: (p: { b: OriginBlock }) => VNode }): VNode {
  switch (b.type) {
    case 'indicators': return <Indicators b={b} c={c} />;
    case 'chart': return <ChartBlockView b={b} c={c} />;
    case 'table': return <TableBlockView b={b} c={c} />;
    case 'funnel': return <FunnelBlockView b={b} c={c} />;
    case 'rows': return <RowsBlockView b={b} c={c} />;
    case 'highlights': return <Highlights b={b} c={c} />;
    case 'origin': return <Origin b={b} />;
    case 'text': return <Markdown text={b.text} />;
    case 'note': return <BannerBar tone={(b as NoteBlock).tone ?? 'neutral'} icon="info"><Markdown text={b.text} /></BannerBar>;
  }
}
