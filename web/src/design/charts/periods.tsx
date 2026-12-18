import { useEffect, useId, useMemo, useRef, useState } from 'preact/hooks';
import type { VNode } from 'preact';
import { Button } from '../buttons.tsx';
import { EmptyNotice } from '../notice.tsx';
import { Hatch } from './axes.tsx';
import { ChartSurface, useBoxWidth } from './surface.tsx';
import { colorClass, fitText } from './scale.ts';
import { formatWhen } from './time.ts';
import { PC, layoutPeriods, periodList, type BarBox, type Milestone, type MilestoneMark, type Period, type PeriodLane } from './period-layout.ts';
import './story.css';

export type { Milestone, Period, PeriodLane } from './period-layout.ts';
export { periodTable } from './period-layout.ts';

export type PeriodSelection = { kind: 'period' | 'milestone'; id: string };

/** The words of a life line, in the page's language. */
export interface PeriodTexts {
  /** «hoy»: the end of the axis and of an open period. */
  today: string;
  /** «47 años». */
  age: (n: number) => string;
  /** «Hitos»: the strip of milestones. */
  milestones: string;
  disputed: string;
  /** «Ver los 12 restantes», under the list on a phone. */
  more: (n: number) => string;
  keys: string;
  empty: string;
}

export interface PeriodChartProps {
  label: string;
  lanes: readonly PeriodLane[];
  periods: readonly Period[];
  milestones?: readonly Milestone[];
  /** «YYYY-MM-DD», from the page: an open period reaches it. */
  today: string;
  birth?: string;
  from?: string;
  lang: string;
  selected?: PeriodSelection | null;
  onSelect?: (sel: PeriodSelection | null) => void;
  texts: PeriodTexts;
  class?: string;
}

/** Below this width, a list from today backwards. */
export const PERIODS_LIST_BELOW = 600;
const LIST_FIRST = 8;
const laneNameWidth = (w: number) => (w >= 800 ? 150 : 116);

type Mark = { kind: 'period'; lane: number; x: number; bar: BarBox } | { kind: 'milestone'; lane: -1; x: number; m: MilestoneMark };
const markId = (m: Mark) => (m.kind === 'period' ? m.bar.id : m.m.id);

/**
 * A life in lanes along the years: periods as bars (an open one up to today), milestones as diamonds
 * above with their names, the years and the age under the axis, and what is disputed hatched. Every
 * name is written somewhere: in its bar, beside it, or cut with «…»; a milestone's, its own or its
 * group's «+N». Below 600 px, a list from today backwards.
 */
export function PeriodChart(props: PeriodChartProps): VNode {
  const { label, lanes, periods, milestones = [], today, birth, from, lang, texts, class: cls } = props;
  const [boxRef, width] = useBoxWidth();
  const surfaceRef = useRef<HTMLDivElement | null>(null);
  const [active, setActive] = useState<string | null>(null);
  const [sel, setSel] = useState<PeriodSelection | null>(props.selected ?? null);
  const [all, setAll] = useState(false);
  useEffect(() => { setSel(props.selected ?? null); }, [props.selected?.kind, props.selected?.id]);
  const select = (s: PeriodSelection | null) => { setSel(s); props.onSelect?.(s); };
  const isSel = (kind: string, id: string) => sel?.kind === kind && sel.id === id;
  const toggle = (s: PeriodSelection) => select(sel && sel.id === s.id && sel.kind === s.kind ? null : s);
  const laneW = laneNameWidth(width);
  const plotW = Math.max(120, width - laneW - 12);
  const layout = useMemo(
    () => layoutPeriods({ lanes, periods, milestones, today, birth, from, width: plotW, lang, ageText: texts.age, todayText: texts.today }),
    [lanes, periods, milestones, today, birth, from, plotW, lang, texts.age, texts.today],
  );
  const hatch = `ds-pc-h${useId().replace(/[^a-zA-Z0-9]/g, '')}`;
  const wrap = (body: VNode | VNode[]) => <div ref={boxRef} class={['ds-pc', cls ?? ''].filter(Boolean).join(' ')}>{body}</div>;

  if (!periods.length && !milestones.length) return wrap(<EmptyNotice>{texts.empty}</EmptyNotice>);
  if (width < PERIODS_LIST_BELOW) return wrap(list());

  // The keyboard's marks, lane by lane (the milestones first), each lane by date.
  const marks: Mark[] = [
    ...layout.milestones.map((m) => ({ kind: 'milestone' as const, lane: -1 as const, x: m.x, m })),
    ...layout.bars.map((bar) => ({ kind: 'period' as const, lane: bar.laneIndex, x: bar.x0, bar })),
  ].sort((a, b) => a.lane - b.lane || a.x - b.x || (markId(a) < markId(b) ? -1 : 1));
  const lit = marks.find((m) => markId(m) === active) ?? null;
  const onKeyDown = (e: KeyboardEvent) => {
    const go = (m: Mark | undefined) => { if (m) setActive(markId(m)); };
    if (!lit) {
      if (['ArrowRight', 'ArrowLeft', 'ArrowUp', 'ArrowDown', 'Home'].includes(e.key)) { e.preventDefault(); go(marks[0]); }
      return;
    }
    const same = marks.filter((m) => m.lane === lit.lane);
    const i = same.indexOf(lit);
    switch (e.key) {
      case 'ArrowRight': e.preventDefault(); go(same[Math.min(same.length - 1, i + 1)]); return;
      case 'ArrowLeft': e.preventDefault(); go(same[Math.max(0, i - 1)]); return;
      case 'ArrowUp':
      case 'ArrowDown': {
        e.preventDefault();
        const lanesWith = [...new Set(marks.map((m) => m.lane))].sort((a, b) => a - b);
        const li = lanesWith.indexOf(lit.lane) + (e.key === 'ArrowDown' ? 1 : -1);
        const there = marks.filter((m) => m.lane === lanesWith[li]);
        if (there.length) go(there.reduce((b, m) => (Math.abs(m.x - lit.x) < Math.abs(b.x - lit.x) ? m : b)));
        return;
      }
      case 'Home': e.preventDefault(); go(marks[0]); return;
      case 'End': e.preventDefault(); go(marks[marks.length - 1]); return;
      case 'Enter':
      case ' ': e.preventDefault(); toggle({ kind: lit.kind, id: markId(lit) }); return;
      case 'Escape': e.preventDefault(); e.stopPropagation(); setActive(null); return;
    }
  };

  const top = 0;
  const trackBottom = top + layout.track.h;
  const diamondY = trackBottom - PC.diamonds / 2;
  const tip = lit ? tipFor(lit) : null;
  const height = layout.height + 4;
  return wrap(
    <ChartSurface label={`${label}. ${texts.keys}`} boxRef={surfaceRef} onKeyDown={onKeyDown} onLeave={() => setActive(null)} tip={tip} width={width}>
      <svg width={width} height={height} viewBox={`0 0 ${width} ${height}`} aria-hidden="true" class="ds-chart-svg ds-pc-svg">
        <defs>{layout.lanes.map((l) => <Hatch key={l.id} id={`${hatch}-${l.color}`} color={String(l.color)} />)}</defs>
        {/* Lanes: a line between them, the hue on the left, the name. */}
        {layout.track.h ? <text x={12} y={diamondY} dy="0.32em" class="ds-pc-track-name">{texts.milestones}</text> : null}
        {layout.lanes.map((l, i) => (
          <g key={l.id}>
            {i > 0 || layout.track.h ? <line x1={0} x2={width} y1={l.y} y2={l.y} class="ds-tl-sep" /> : null}
            <rect x={0} y={l.y + 5} width={3} height={l.h - 10} rx={1.5} class={colorClass(l.color, 'fill')} />
            <text x={12} y={l.y + PC.pad + PC.row / 2} dy="0.32em" class="ds-tl-lane-name">{fitText(l.label, laneW - 20, 13)}</text>
          </g>
        ))}
        <g transform={`translate(${laneW} 0)`}>
          {/* The years: a quiet line through the lanes; under the axis, the year and the age. */}
          {layout.ticks.map((t) => (
            <g key={t.year}>
              <line x1={t.x} x2={t.x} y1={trackBottom} y2={layout.axisY + 4} class="ds-chart-rule" />
              <text x={t.x} y={layout.axisY + 16} text-anchor="middle" class="ds-chart-text ds-tnum">{t.year}</text>
              {t.age !== null && t.age > 0 ? <text x={t.x} y={layout.axisY + 31} text-anchor="middle" class="ds-chart-text ds-pc-age">{texts.age(t.age)}</text> : null}
            </g>
          ))}
          <line x1={0} x2={plotW} y1={layout.axisY} y2={layout.axisY} class="ds-chart-zero" />
          <line x1={layout.today.x} x2={layout.today.x} y1={0} y2={layout.axisY + 4} class="ds-pc-today" />
          <text x={layout.today.x} y={layout.axisY + 16} text-anchor="end" class="ds-chart-text ds-chart-text--strong">{texts.today}</text>
          {layout.today.age !== null ? <text x={layout.today.x} y={layout.axisY + 31} text-anchor="end" class="ds-chart-text ds-pc-age">{texts.age(layout.today.age)}</text> : null}
          {layout.bars.map(barMark)}
          {layout.groups.map((g) => {
            const ly = trackBottom - PC.diamonds - g.row * PC.labelRow - 5;
            const tx = g.side === 'right' ? g.x0 : g.x1;
            const on = g.ids.some((id) => id === active || isSel('milestone', id));
            return (
              <g key={g.ids[0]} class={['ds-pc-group', on ? 'ds-pc-group--on' : ''].filter(Boolean).join(' ')}>
                <line x1={g.x} x2={g.x} y1={ly + 3} y2={diamondY - 6} class="ds-pc-guide" />
                <text x={tx} y={ly} text-anchor={g.side === 'right' ? 'start' : 'end'} class="ds-pc-group-text">
                  <tspan class="ds-pc-group-date">{g.date}</tspan>{` ${g.title}`}
                  {g.more ? <tspan class="ds-pc-group-more">{` ${g.more}`}</tspan> : null}
                </text>
              </g>
            );
          })}
          {layout.milestones.map((m) => {
            const d = 6;
            return (
              <g
                key={m.id}
                class={['ds-pc-milestone', m.id === active ? 'ds-pc-milestone--on' : '', isSel('milestone', m.id) ? 'ds-pc-milestone--sel' : ''].filter(Boolean).join(' ')}
                onMouseEnter={() => setActive(m.id)}
                onClick={() => { setActive(m.id); toggle({ kind: 'milestone', id: m.id }); }}
              >
                <circle cx={m.x} cy={diamondY} r={11} class="ds-chart-hit" />
                <path d={`M${m.x},${diamondY - d}L${m.x + d},${diamondY}L${m.x},${diamondY + d}L${m.x - d},${diamondY}Z`} class={m.milestone.disputed ? 'ds-pc-diamond ds-pc-diamond--disputed' : 'ds-pc-diamond'} />
              </g>
            );
          })}
        </g>
      </svg>
    </ChartSurface>,
  );

  function barMark(b: BarBox): VNode {
    const lane = layout.lanes[b.laneIndex]!;
    const w = Math.max(3, b.x1 - b.x0);
    const r = Math.min(4, w / 2);
    // An open period ends square at today: it has not ended.
    const shape = b.open
      ? `M${b.x0 + r},${b.y}H${b.x1}V${b.y + PC.bar}H${b.x0 + r}Q${b.x0},${b.y + PC.bar} ${b.x0},${b.y + PC.bar - r}V${b.y + r}Q${b.x0},${b.y} ${b.x0 + r},${b.y}Z`
      : null;
    const cy = b.y + PC.bar / 2;
    const text = b.labelMode === 'inside' || b.labelMode === 'cut'
      ? <text x={b.x0 + 8} y={cy} dy="0.34em" class="ds-pc-bar-text">{b.label}</text>
      : b.labelMode === 'right'
        ? <text x={b.labelBox.x0} y={cy} dy="0.34em" class="ds-pc-bar-text ds-pc-bar-text--out">{b.label}</text>
        : b.labelMode === 'left'
          ? <text x={b.labelBox.x1} y={cy} dy="0.34em" text-anchor="end" class="ds-pc-bar-text ds-pc-bar-text--out">{b.label}</text>
          : null;
    return (
      <g
        key={b.id}
        class={['ds-pc-bar', b.id === active ? 'ds-pc-bar--on' : '', isSel('period', b.id) ? 'ds-pc-bar--sel' : '', b.open ? 'ds-pc-bar--open' : ''].filter(Boolean).join(' ')}
        onMouseEnter={() => setActive(b.id)}
        onClick={() => { setActive(b.id); toggle({ kind: 'period', id: b.id }); }}
      >
        {b.tail ? <rect x={b.tail.x0} y={b.y + 2} width={b.tail.x1 - b.tail.x0} height={PC.bar - 4} fill={`url(#${hatch}-${lane.color})`} class="ds-pc-tail" /> : null}
        {shape
          ? <path d={shape} class={`ds-pc-bar-box ${colorClass(lane.color, 'fill')}`} />
          : <rect x={b.x0} y={b.y} width={w} height={PC.bar} rx={r} class={`ds-pc-bar-box ${colorClass(lane.color, 'fill')}`} />}
        {b.disputed ? <rect x={b.x0} y={b.y} width={w} height={PC.bar} rx={r} fill={`url(#${hatch}-${lane.color})`} class="ds-pc-hatch" /> : null}
        <rect x={b.x0} y={b.y} width={Math.min(3, w)} height={PC.bar} class={colorClass(lane.color, 'fill')} />
        {text}
      </g>
    );
  }

  function tipFor(m: Mark) {
    if (m.kind === 'milestone') {
      const g = layout.groups[m.m.group];
      return {
        title: formatWhen(m.m.at, 'UTC', lang),
        lines: [{ text: m.m.milestone.title }, ...(m.m.milestone.disputed ? [{ text: texts.disputed }] : []), ...(m.m.milestone.detail ? [{ text: m.m.milestone.detail }] : [])],
        x: laneW + m.x + 8, y: Math.max(0, trackBottom - (g ? (g.row + 2) * PC.labelRow : 0)),
      };
    }
    const b = m.bar;
    const when = `${formatWhen(b.from, 'UTC', lang)} – ${b.to ? formatWhen(b.to, 'UTC', lang) : texts.today}`;
    return {
      title: b.period.title,
      lines: [{ text: `${layout.lanes[b.laneIndex]!.label} · ${when}` }, ...(b.disputed || b.tail ? [{ text: texts.disputed }] : []), ...(b.period.detail ? [{ text: b.period.detail }] : [])],
      x: laneW + Math.min(b.x1, Math.max(b.x0, b.labelBox.x1)) + 8, y: b.y - 4,
    };
  }

  function list(): VNode {
    const items = periodList({ lanes, periods, milestones, today, birth, from, lang, todayText: texts.today, milestonesLabel: texts.milestones });
    const shown = all ? items : items.slice(0, LIST_FIRST);
    return (
      <>
        <ol class="ds-pc-list" aria-label={label}>
          {shown.map((it) => (
            <li key={it.id}>
              <button type="button" class="ds-pc-item" aria-pressed={isSel(it.kind, it.id)} onClick={() => toggle({ kind: it.kind, id: it.id })}>
                <span class="ds-pc-item-when ds-tnum">{it.when}</span>
                {it.color ? <span class={`ds-chart-swatch ${colorClass(it.color, 'bg')}`} aria-hidden="true" /> : <span class="ds-pc-item-diamond" aria-hidden="true" />}
                <span class="ds-tl-item-body">
                  <span class="ds-tl-item-title">{it.title}{it.disputed ? <span class="ds-tl-tag">{texts.disputed}</span> : null}</span>
                  <span class="ds-meta">{it.lane}</span>
                </span>
              </button>
            </li>
          ))}
        </ol>
        {!all && LIST_FIRST < items.length ? <Button variant="link" size="sm" onClick={() => setAll(true)}>{texts.more(items.length - LIST_FIRST)}</Button> : null}
      </>
    );
  }
}
