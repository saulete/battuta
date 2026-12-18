import { useEffect, useId, useMemo, useRef, useState } from 'preact/hooks';
import type { VNode } from 'preact';
import { BannerBar } from '../bars.tsx';
import { EmptyNotice } from '../notice.tsx';
import { Hatch } from './axes.tsx';
import { ChartSurface, useBoxWidth } from './surface.tsx';
import { colorClass, fitText } from './scale.ts';
import { formatDay, formatWhen, parseWhen, zoneOk } from './time.ts';
import {
  TL, clampWindow, countWidth, layoutTimeline, timelineDomain, timelineList, zoomWindow,
  type EventMark, type GroupMark, type TimelineEvent, type TimelineLane, type TimelineLevel, type TimelineMark,
} from './timeline-layout.ts';
import { canPan, entitiesOf, filterVisible, goToWindow, levelOf, levelWindow, minSpanOf, panWindow } from './timeline-nav.ts';
import { TimelineBar, TimelineTools } from './timeline-controls.tsx';
import { TimelineDetail, type DetailFact } from './timeline-detail.tsx';
import type { TimelineTexts } from './timeline-texts.ts';
import './story.css';

export type { TimelineEvent, TimelineLane, TimelineLevel } from './timeline-layout.ts';
export type { TimelineTexts, TimelineNavTexts } from './timeline-texts.ts';
export { timelineTable } from './timeline-layout.ts';

export interface TimelineChartProps {
  /** What it shows, for a screen reader. */
  label: string;
  lanes: readonly TimelineLane[];
  events: readonly TimelineEvent[];
  /** The zone every hour is read and written in (IANA: «Europe/Madrid»); never the browser's. */
  timeZone: string;
  /** The language its dates are written in («es», «en»). */
  lang: string;
  /** The facts left by a filter: the rest are drawn faint, and nothing moves. */
  visible?: ReadonlySet<string> | null;
  selected?: string | null;
  onSelect?: (id: string | null) => void;
  /** The window it opens on, as two dates («2025-01», «2025-06»); the whole time without it. */
  window?: readonly [string, string];
  texts: TimelineTexts;
  /** For a test to find it or a screen to place it; never to change its size or colour. */
  class?: string;
}

/** Below this width, a list by date: a phone, or a narrow column. */
export const TIMELINE_LIST_BELOW = 600;
const laneNameWidth = (w: number) => (w >= 800 ? 150 : 116);
const anchorOf = (m: TimelineMark) => (m.kind === 'event' ? m.x : m.xs[0] ?? m.x0);
const mid = (m: { start: number; end: number }) => (m.start + m.end) / 2;

/**
 * Facts on lanes along time: each a mark on its moment with its label beside it, never on another;
 * what has no room is counted in a «+N», and the facts of one day in a lane are one mark with their
 * count. Seen by years, months or days; zoomed with ⌘/Ctrl and the wheel or the buttons; slid by
 * dragging (a finger too), with Shift and the wheel or the arrows, Re Pág and Av Pág or the period
 * buttons; walked with the arrows. A fact chosen opens its detail under the drawing. With its
 * navigation words (`texts.nav`) it also offers «Ir a» a date and filters by entity and lane.
 * Below 600 px, a list by date, with the same filters, «Ir a» and detail.
 */
export function TimelineChart(props: TimelineChartProps): VNode {
  const { label, lanes, events, timeZone, lang, visible, texts, class: cls } = props;
  const nav = texts.nav;
  const [boxRef, width] = useBoxWidth();
  const surfaceRef = useRef<HTMLDivElement | null>(null);
  const headRef = useRef<HTMLHeadingElement | null>(null);
  const zone = zoneOk(timeZone) ? timeZone : 'UTC';
  const domain = useMemo(() => timelineDomain(events, zone), [events, zone]);
  const least = useMemo(() => minSpanOf(events, zone), [events, zone]);
  const startWindow = (): [number, number] | null => {
    if (!props.window || !domain) return null;
    const a = parseWhen(props.window[0], zone);
    const b = parseWhen(props.window[1], zone);
    return a && b ? clampWindow([a.start, b.end], domain) : null;
  };
  const [win, setWin] = useState<[number, number] | null>(startWindow);
  const [level, setLevel] = useState<TimelineLevel | null>(null);
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(new Set());
  const [activeId, setActiveId] = useState<string | null>(null);
  const [sel, setSel] = useState<string | null>(props.selected ?? null);
  /** The facts the detail shows: those of the mark pressed (a day's), while one of them is chosen. */
  const [openIds, setOpenIds] = useState<readonly string[] | null>(null);
  const [entity, setEntity] = useState('');
  const [laneFilter, setLaneFilter] = useState('');
  const focusDetail = useRef(false);
  const returnTo = useRef<HTMLElement | null>(null);
  useEffect(() => { setSel(props.selected ?? null); }, [props.selected]);
  useEffect(() => {
    if (focusDetail.current && headRef.current) { focusDetail.current = false; headRef.current.focus(); }
  });
  const select = (id: string | null) => { setSel(id); props.onSelect?.(id); };
  const shown = useMemo(() => filterVisible(events, { visible, entity, lane: laneFilter }), [events, visible, entity, laneFilter]);
  const entityList = useMemo(() => entitiesOf(events, lang), [events, lang]);

  const laneW = laneNameWidth(width);
  const plotW = Math.max(120, width - laneW - 8);
  const layout = useMemo(
    () => layoutTimeline({ events, lanes, timeZone, lang, width: plotW, window: win, visible: shown, expanded, level }),
    [events, lanes, timeZone, lang, plotW, win, shown, expanded, level],
  );
  const current = layout.window;
  const tOf = (px: number) => current[0] + (px / plotW) * (current[1] - current[0]);
  const walk = layout.marks.filter((m) => !m.ghost);
  const active = walk.find((m) => m.id === activeId)
    ?? (activeId ? walk.find((m) => (m.kind === 'group' ? m.ids : m.shown).includes(activeId)) : undefined) ?? null;
  const listMode = width < TIMELINE_LIST_BELOW;

  const detailIds = sel ? (openIds?.includes(sel) ? openIds : [sel]) : [];
  const detail: DetailFact[] = nav ? detailIds.flatMap((id) => {
    const e = events.find((x) => x.id === id);
    const m = e ? parseWhen(e.when, zone) : null;
    return e && m ? [{ e, m }] : [];
  }) : [];

  /** Where a level or a zoom centres: the lit mark, else the chosen fact, else the middle. */
  const focusTime = (): number => {
    if (active) return tOf(anchorOf(active));
    const chosen = detail[0];
    return chosen && mid(chosen.m) >= current[0] && mid(chosen.m) <= current[1] ? mid(chosen.m) : (current[0] + current[1]) / 2;
  };
  const zoom = (factor: number, at?: number) => {
    if (!domain) return;
    setLevel(null);
    setWin(zoomWindow(current, domain, factor, at ?? focusTime(), least));
  };
  const pan = (share: number) => { if (domain) setWin(panWindow(current, domain, share)); };
  const whole = () => { setWin(null); setLevel(null); setExpanded(new Set()); };
  const chooseLevel = (l: TimelineLevel) => { if (!domain) return; setLevel(l); setWin(levelWindow(l, focusTime(), domain)); };

  /** A «+N» opens: zoomed into what it holds, or, if they share one moment, its lane opened whole. */
  const openGroup = (g: GroupMark) => {
    if (!domain) return;
    if (g.t1 - g.t0 > TL.minSpan && Math.max(...g.xs) - Math.min(...g.xs) > 0.5) {
      const pad = (g.t1 - g.t0) * 0.15;
      setLevel(null);
      setWin(clampWindow([g.t0 - pad, g.t1 + pad], domain));
    } else setExpanded(new Set([...expanded, g.lane]));
    setActiveId(g.ids[0] ?? null);
  };
  /** A fact chosen opens its detail (a day's mark, all its facts); chosen again, it lets go. */
  const openFacts = (ids: readonly string[], from: HTMLElement | null) => {
    if (sel && ids.includes(sel)) { closeDetail(false); return; }
    setOpenIds(ids);
    select(ids[0] ?? null);
    if (nav) { returnTo.current = from; focusDetail.current = true; }
  };
  const closeDetail = (refocus = true) => {
    select(null);
    setOpenIds(null);
    if (refocus) (returnTo.current?.isConnected ? returnTo.current : surfaceRef.current)?.focus();
  };
  const press = (m: TimelineMark) => (m.kind === 'group' ? openGroup(m) : openFacts(m.shown.length ? m.shown : [m.id], surfaceRef.current));

  /** «Ir a»: the window centred on the date; in the list, the first fact from that date on. */
  const goTo = (text: string): boolean => {
    if (!domain) return false;
    const g = goToWindow(text, current, domain, zone);
    if (!g) return false;
    if (listMode) {
      const at = parseWhen(text.trim(), zone)!.start;
      const items = timelineList({ events, lanes, timeZone, lang, visible: shown }).flatMap((d) => d.items);
      const it = items.find((x) => x.start >= at) ?? items[items.length - 1];
      const el = it ? [...(boxRef.current?.querySelectorAll<HTMLElement>('[data-tl-item]') ?? [])].find((x) => x.dataset.tlItem === it.id) : null;
      el?.scrollIntoView?.({ block: 'center' });
      el?.focus();
    } else {
      setWin(g.window);
      setLevel(g.level);
    }
    return true;
  };

  /** Past the last fact in the window, the window slides to the next one, so the lit fact stays in sight. */
  const beyond = (dir: 1 | -1): boolean => {
    if (!domain) return false;
    const order = events
      .filter((e) => !shown || shown.has(e.id))
      .map((e) => ({ e, m: parseWhen(e.when, zone) }))
      .filter((o) => o.m && lanes.some((l) => l.id === o.e.lane))
      .map((o) => ({ id: o.e.id, t: mid(o.m!) }))
      .filter((o) => dir * (o.t - (dir === 1 ? current[1] : current[0])) > 0)
      .sort((a, b) => dir * (a.t - b.t));
    const next = order[0];
    if (!next) return false;
    const span = current[1] - current[0];
    setWin(clampWindow([next.t - span / 2, next.t + span / 2], domain));
    setActiveId(next.id);
    return true;
  };

  const onKeyDown = (e: KeyboardEvent) => {
    const i = active ? walk.indexOf(active) : -1;
    const go = (m: TimelineMark | undefined) => { if (m) setActiveId(m.id); };
    if (e.shiftKey && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) { e.preventDefault(); pan(e.key === 'ArrowLeft' ? -0.25 : 0.25); return; }
    switch (e.key) {
      case 'PageUp': e.preventDefault(); pan(-1); return;
      case 'PageDown': e.preventDefault(); pan(1); return;
      case 'ArrowRight': e.preventDefault(); if (i + 1 < walk.length) go(walk[i + 1]); else beyond(1); return;
      case 'ArrowLeft': e.preventDefault(); if (i > 0) go(walk[i - 1]); else if (i === 0) beyond(-1); else go(walk[0]); return;
      case 'ArrowUp':
      case 'ArrowDown': {
        e.preventDefault();
        if (!active) { go(walk[0]); return; }
        const dir = e.key === 'ArrowDown' ? 1 : -1;
        // The nearest fact in time in the next lane that has one in sight.
        for (let li = active.laneIndex + dir; li >= 0 && li < lanes.length; li += dir) {
          const there = walk.filter((m) => m.laneIndex === li);
          if (!there.length) continue;
          go(there.reduce((b, m) => (Math.abs(anchorOf(m) - anchorOf(active)) < Math.abs(anchorOf(b) - anchorOf(active)) ? m : b)));
          return;
        }
        return;
      }
      case 'Home': e.preventDefault(); go(walk[0]); return;
      case 'End': e.preventDefault(); go(walk[walk.length - 1]); return;
      case '+':
      case '=': e.preventDefault(); zoom(0.5); return;
      case '-':
      case '_': e.preventDefault(); zoom(2); return;
      case 'Enter':
      case ' ': if (active) { e.preventDefault(); press(active); } return;
      case 'Escape':
        if (detail.length) { e.preventDefault(); e.stopPropagation(); closeDetail(false); } else if (activeId) { e.preventDefault(); e.stopPropagation(); setActiveId(null); }
        return;
    }
  };

  // ⌘/Ctrl and the wheel (or a pinch) zooms around the pointer; Shift and the wheel, or a sideways
  // swipe, slides. The wheel alone is left to the page: it scrolls as everywhere else.
  const onWheel = (e: WheelEvent) => {
    const svg = e.currentTarget as SVGSVGElement;
    const px = e.clientX - svg.getBoundingClientRect().left - laneW;
    if (e.ctrlKey || e.metaKey) { e.preventDefault(); zoom(Math.exp(Math.max(-1, Math.min(1, e.deltaY * 0.01))), tOf(px)); return; }
    const sideways = e.shiftKey ? e.deltaY || e.deltaX : Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : 0;
    if (sideways) { e.preventDefault(); pan(sideways / plotW); }
  };
  // A drag anywhere on the drawing (a mouse or a finger) slides it; a press that does not move is a click.
  const drag = useRef<{ x: number; win: [number, number]; id: number; moved: boolean } | null>(null);
  const dragged = useRef(false);
  const onPointerDown = (e: PointerEvent) => {
    dragged.current = false;
    if (e.button !== 0 || !domain) return;
    drag.current = { x: e.clientX, win: current, id: e.pointerId, moved: false };
  };
  const onPointerMove = (e: PointerEvent) => {
    const d = drag.current;
    if (!d || !domain) return;
    if (!d.moved && Math.abs(d.x - e.clientX) <= 3) return;
    if (!d.moved) {
      d.moved = true;
      try { (e.currentTarget as Element).setPointerCapture?.(d.id); } catch { /* the chart's own listeners still work */ }
    }
    const dt = ((d.x - e.clientX) / plotW) * (d.win[1] - d.win[0]);
    setWin(clampWindow([d.win[0] + dt, d.win[1] + dt], domain));
  };
  const onPointerUp = () => { if (drag.current?.moved) dragged.current = true; drag.current = null; };
  const onMarkClick = (m: TimelineMark) => {
    if (dragged.current) { dragged.current = false; return; }
    setActiveId(m.id);
    press(m);
  };

  const hatch = `ds-tl-h${useId().replace(/[^a-zA-Z0-9]/g, '')}`;
  const top = TL.axis;
  const rowY = (laneY: number, row: number) => top + laneY + TL.pad + row * TL.row + (TL.row - TL.pill) / 2;
  const laneOf = (m: TimelineMark) => layout.lanes[m.laneIndex]!;
  const boxClass = ['ds-tl', cls ?? ''].filter(Boolean).join(' ');
  const tools = nav && domain ? (
    <TimelineTools
      nav={nav}
      entities={entityList}
      entity={entity}
      onEntity={setEntity}
      lanes={lanes}
      lane={laneFilter}
      onLane={setLaneFilter}
      onGoTo={goTo}
    />
  ) : null;
  const detailPanel = (): VNode | null => (detail.length && nav ? (
    <TimelineDetail facts={detail} lanes={lanes} zone={zone} lang={lang} texts={texts} nav={nav} onClose={() => closeDetail()} headRef={headRef} />
  ) : null);

  if (listMode) return <div ref={boxRef} class={boxClass}>{list()}</div>;

  const tip = active ? tipFor(active) : null;
  const height = top + layout.height + 4;
  const atWhole = !domain || current[1] - current[0] >= domain[1] - domain[0] - 1;
  const day = (t: number) => formatDay({ start: t, end: t, precision: 'day', hasTime: false }, zone, lang);
  return (
    <div ref={boxRef} class={boxClass}>
      {layout.badZone ? <BannerBar tone="amber" role="status">{texts.badZone(timeZone)}</BannerBar> : null}
      {!domain ? <EmptyNotice>{texts.empty}</EmptyNotice> : (
        <>
          <TimelineBar
            range={`${day(current[0])} – ${day(current[1] - 1)}`}
            texts={texts}
            level={level ?? levelOf(current)}
            canBack={canPan(current, domain, -1)}
            canForward={canPan(current, domain, 1)}
            canZoomOut={!atWhole}
            canAll={!!win || expanded.size > 0 || level !== null}
            onLevel={chooseLevel}
            onPan={(dir) => pan(dir)}
            onZoom={(f) => zoom(f)}
            onAll={whole}
          />
          {tools}
          <ChartSurface label={`${label}. ${texts.keys}`} boxRef={surfaceRef} onKeyDown={onKeyDown} onLeave={() => setActiveId(null)} tip={tip} width={width}>
            <svg
              width={width}
              height={height}
              viewBox={`0 0 ${width} ${height}`}
              aria-hidden="true"
              class="ds-chart-svg ds-tl-svg"
              onWheel={onWheel}
              onPointerDown={onPointerDown}
              onPointerMove={onPointerMove}
              onPointerUp={onPointerUp}
              onPointerCancel={onPointerUp}
            >
              <defs>
                {layout.lanes.map((l) => <Hatch key={l.id} id={`${hatch}-${l.color}`} color={String(l.color)} />)}
                {/* In the plot's own space: a whisker of a year does not run under the lane names. */}
                <clipPath id={`${hatch}-clip`}><rect x={-4} y={0} width={plotW + 8} height={height} /></clipPath>
              </defs>
              {axis()}
              {layout.lanes.map((l, i) => {
                const name = fitText(l.label, laneW - 20, TL.font);
                return (
                  <g key={l.id}>
                    {i > 0 ? <line x1={0} x2={width} y1={top + l.y} y2={top + l.y} class="ds-tl-sep" /> : null}
                    <rect x={0} y={top + l.y + 6} width={3} height={l.h - 12} rx={1.5} class={colorClass(l.color, 'fill')} />
                    {/* A name cut short keeps its whole self in the pointer's tip. */}
                    <text x={12} y={top + l.y + TL.pad + TL.row / 2} dy="0.32em" class="ds-tl-lane-name">{name}{name !== l.label ? <title>{l.label}</title> : null}</text>
                    <text x={12} y={top + l.y + TL.pad + TL.row / 2 + 16} dy="0.32em" class="ds-chart-text ds-tnum">{l.count}</text>
                  </g>
                );
              })}
              <g transform={`translate(${laneW} 0)`}>
                {/* The background shows where a drag takes; the marks over it take the pointer. */}
                <rect x={0} y={top} width={plotW} height={layout.height} class="ds-chart-hit ds-tl-drag" />
                <g clip-path={`url(#${hatch}-clip)`}>
                  {layout.marks.map((m) => (m.kind === 'event' ? eventMark(m) : groupMark(m)))}
                </g>
              </g>
            </svg>
          </ChartSurface>
          {detailPanel()}
        </>
      )}
    </div>
  );

  function axis(): VNode {
    return (
      <g class="ds-tl-axis">
        {layout.ticks.map((k) => (
          <g key={k.x}>
            <line x1={laneW + k.x} x2={laneW + k.x} y1={k.major ? 4 : top - 10} y2={top + layout.height} class={k.major ? 'ds-chart-zero ds-tl-tick--major' : 'ds-chart-rule'} />
            {k.major ? <text x={laneW + k.x + 4} y={14} class="ds-chart-text ds-chart-text--strong">{k.major}</text> : null}
            <text x={laneW + k.x + 4} y={top - 14} class="ds-chart-text ds-tnum">{k.label}</text>
          </g>
        ))}
        <line x1={0} x2={width} y1={top} y2={top} class="ds-chart-zero" />
      </g>
    );
  }

  function eventMark(m: EventMark): VNode {
    const lane = laneOf(m);
    const y = rowY(lane.y, m.row);
    const cy = y + TL.pill / 2;
    const on = active?.id === m.id;
    const chosen = !!sel && m.members.some((e) => e.id === sel);
    const dot = m.precise
      ? <circle cx={m.x} cy={cy} r={TL.mark} class={`ds-tl-dot ${colorClass(lane.color, 'fill')}`} />
      : <circle cx={m.x} cy={cy} r={TL.mark - 0.5} class={`ds-tl-dot ds-tl-dot--open ${colorClass(lane.color, 'stroke')}`} />;
    // What the date covers, as a line under the pill with its two ends: «sometime in March».
    const wy = y + TL.pill + 2;
    const whisker = !m.precise
      ? <path d={`M${m.spanX0},${wy - 3}V${wy}H${m.spanX1}V${wy - 3}`} class={`ds-tl-whisker ${colorClass(lane.color, 'stroke')}`} />
      : null;
    if (m.ghost) return <g key={m.id} class="ds-tl-ghost">{whisker}{dot}</g>;
    if (!m.labelled) return <g key={m.id} class="ds-tl-loose">{dot}</g>;
    const textX = m.side === 'right' ? m.x0 + TL.lead + TL.mark + 6 : m.x0 + 10;
    // A day's facts: their count after the label, before the mark when the label hangs left of it.
    const cw = countWidth(m.members.length);
    const countX = m.side === 'right' ? m.x1 - cw - 6 : m.x1 - TL.lead - TL.mark - 3 - cw;
    return (
      <g
        key={m.id}
        class={['ds-tl-pill', on ? 'ds-tl-pill--on' : '', chosen ? 'ds-tl-pill--sel' : '', m.disputed ? 'ds-tl-pill--disputed' : '', m.unreviewed ? 'ds-tl-pill--unreviewed' : ''].filter(Boolean).join(' ')}
        onMouseEnter={() => setActiveId(m.id)}
        onClick={() => onMarkClick(m)}
      >
        {whisker}
        <rect x={m.x0} y={y} width={m.x1 - m.x0} height={TL.pill} rx={TL.pill / 2} class="ds-tl-pill-box" />
        {m.disputed ? <rect x={m.x0} y={y} width={m.x1 - m.x0} height={TL.pill} rx={TL.pill / 2} fill={`url(#${hatch}-${lane.color})`} class="ds-tl-pill-hatch" /> : null}
        {dot}
        <text x={textX} y={cy} dy="0.34em" class="ds-tl-pill-text">{m.label}</text>
        {cw ? (
          <g class="ds-tl-count">
            <rect x={countX} y={y + 3} width={cw} height={TL.pill - 6} rx={(TL.pill - 6) / 2} class="ds-tl-count-box" />
            <text x={countX + cw / 2} y={cy} dy="0.34em" text-anchor="middle" class="ds-tl-count-text ds-tnum">{m.shown.length || m.members.length}</text>
          </g>
        ) : null}
      </g>
    );
  }

  function groupMark(g: GroupMark): VNode {
    const lane = laneOf(g);
    const y = rowY(lane.y, g.row);
    const chipW = g.x1 - Math.max(...g.xs) - TL.mark - 4;
    const flipped = chipW < 10;
    const cx0 = flipped ? g.x0 : Math.max(...g.xs) + TL.mark + 4;
    const cw = flipped ? Math.min(...g.xs) - TL.mark - 4 - g.x0 : chipW;
    if (g.ghost) return <g key={g.id} />;
    return (
      <g
        key={g.id}
        class={['ds-tl-chip', active?.id === g.id ? 'ds-tl-chip--on' : ''].filter(Boolean).join(' ')}
        onMouseEnter={() => setActiveId(g.id)}
        onClick={() => onMarkClick(g)}
      >
        <rect x={cx0} y={y + 2} width={cw} height={TL.pill - 4} rx={(TL.pill - 4) / 2} class="ds-tl-chip-box" />
        <text x={cx0 + cw / 2} y={y + TL.pill / 2} dy="0.34em" text-anchor="middle" class="ds-tl-chip-text ds-tnum">{`+${g.ids.length}`}</text>
      </g>
    );
  }

  function tipFor(m: TimelineMark) {
    const lane = laneOf(m);
    // Beside the mark, at its row: the rows under it stay in sight.
    const y = rowY(lane.y, m.row) - 4;
    const x = laneW + m.x1 + 4;
    const titles = (ids: readonly string[]) => {
      const some = ids.map((id) => events.find((e) => e.id === id)?.title ?? '').slice(0, 4);
      return [...some.map((t) => ({ text: t })), ...(ids.length > some.length ? [{ text: '…' }] : [])];
    };
    if (m.kind === 'group') return { title: `${lane.label} · ${texts.more(m.ids.length)}`, lines: titles(m.ids), x, y };
    if (m.shown.length > 1) {
      const said = nav ? nav.sameDay(m.shown.length) : texts.more(m.shown.length);
      return { title: `${formatWhen(m.moment, zone, lang)} · ${lane.label} · ${said}`, lines: titles(m.shown), x, y };
    }
    const flags = [...(m.disputed ? [{ text: texts.disputed }] : []), ...(m.unreviewed && texts.unreviewed ? [{ text: texts.unreviewed }] : [])];
    return {
      title: `${formatWhen(m.moment, zone, lang)} · ${lane.label}`,
      lines: [{ text: m.event.title }, ...flags, ...(m.event.detail ? [{ text: m.event.detail }] : [])],
      x, y,
    };
  }

  function list(): VNode {
    const groups = timelineList({ events, lanes, timeZone, lang, visible: shown });
    return (
      <>
        {layout.badZone ? <BannerBar tone="amber" role="status">{texts.badZone(timeZone)}</BannerBar> : null}
        {tools}
        {!groups.length ? <EmptyNotice>{texts.empty}</EmptyNotice> : (
          <ol class="ds-tl-list" aria-label={label}>
            {groups.map((g) => (
              <li key={g.day} class="ds-tl-list-day">
                <h4 class="ds-tl-day">{g.day}</h4>
                <ul class={g.items.some((it) => it.hour) ? 'ds-tl-items ds-tl-items--timed' : 'ds-tl-items'}>
                  {g.items.map((it) => (
                    <li key={it.id}>
                      <button
                        type="button"
                        class="ds-tl-item"
                        data-tl-item={it.id}
                        aria-pressed={nav ? undefined : sel === it.id}
                        aria-expanded={nav ? sel === it.id : undefined}
                        onClick={(e) => openFacts([it.id], e.currentTarget as HTMLElement)}
                      >
                        {g.items.some((x) => x.hour) ? <span class="ds-tl-item-hour ds-tnum">{it.hour}</span> : null}
                        <span class={`ds-chart-swatch ${colorClass(it.color, 'bg')}`} aria-hidden="true" />
                        <span class="ds-tl-item-body">
                          <span class="ds-tl-item-title">
                            {it.title}
                            {it.disputed ? <span class="ds-tl-tag">{texts.disputed}</span> : null}
                            {it.unreviewed && texts.unreviewed ? <span class="ds-tl-tag ds-tl-tag--unreviewed">{texts.unreviewed}</span> : null}
                          </span>
                          <span class="ds-meta">{it.lane}</span>
                          {it.detail ? <span class="ds-meta">{it.detail}</span> : null}
                        </span>
                      </button>
                      {sel === it.id ? detailPanel() : null}
                    </li>
                  ))}
                </ul>
              </li>
            ))}
          </ol>
        )}
      </>
    );
  }
}
