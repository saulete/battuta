import { useEffect, useId, useMemo, useRef, useState } from 'preact/hooks';
import type { VNode } from 'preact';
import { Button } from '../buttons.tsx';
import { EmptyNotice } from '../notice.tsx';
import { ChartSurface, useBoxWidth } from './surface.tsx';
import { colorClass, type ChartColor } from './scale.ts';
import { NET, layoutNetwork, networkList, type NetEdge, type NetNode, type NodeBox, type NodeKind } from './network-layout.ts';
import './story.css';

export type { NetEdge, NetNode, NodeKind } from './network-layout.ts';
export { networkTable } from './network-layout.ts';

/** The words of a network, in the page's language. */
export interface NetworkTexts {
  /** The name of each kind: «Persona», «Organización», «Bien», «Lugar». */
  kinds: Record<NodeKind, string>;
  /** «discutida»: a relation not settled. */
  disputed: string;
  /** «Relación» and «discutida», the two lines of the legend. */
  relation: string;
  /** «N relaciones», in the tip and the list. */
  relations: (n: number) => string;
  /** «Se ven 60 de 150: los de más relaciones». */
  shown: (n: number, total: number) => string;
  /** «Ver 60 más». */
  showMore: (n: number) => string;
  /** «Entre los demás», the last group of the list. */
  others: string;
  /** How to walk it, said after its name. */
  keys: string;
  empty: string;
}

export interface NetworkChartProps {
  label: string;
  nodes: readonly NetNode[];
  edges: readonly NetEdge[];
  /** The relation types, in the order the list groups them, with their names. */
  types: readonly { id: string; label: string }[];
  /** Who the network is about; without it, the node with most relations. */
  center?: string | null;
  /** How many nodes are drawn at first (60): those with most relations; «Ver más» adds as many. */
  limit?: number;
  selected?: string | null;
  onSelect?: (id: string | null) => void;
  /** The hue of each kind; the palette's first four without it. */
  kindColors?: Partial<Record<NodeKind, ChartColor>>;
  texts: NetworkTexts;
  class?: string;
}

/** Below this width, the network is a list grouped by relation: a phone does not hold a drawing of it. */
export const NETWORK_LIST_BELOW = 600;
const KINDS: NodeKind[] = ['person', 'org', 'asset', 'place'];
const DEFAULT_COLORS: Record<NodeKind, ChartColor> = { person: 1, org: 2, asset: 3, place: 4 };

/** Each kind its shape, so it is read without its colour: a circle, a square, a diamond, a pin. */
export function kindPath(kind: NodeKind, x: number, y: number, r: number): string {
  const f = (v: number) => Math.round(v * 10) / 10;
  if (kind === 'org') { const h = r * 0.9; return `M${f(x - h)},${f(y - h)}h${f(2 * h)}v${f(2 * h)}h${f(-2 * h)}Z`; }
  if (kind === 'asset') { const d = r * 1.2; return `M${f(x)},${f(y - d)}L${f(x + d)},${f(y)}L${f(x)},${f(y + d)}L${f(x - d)},${f(y)}Z`; }
  if (kind === 'place') {
    // A map pin: a round head and its point below.
    const q = r * 0.85;
    const cy = y - r * 0.25;
    return `M${f(x)},${f(y + r * 1.15)}L${f(x - q * 0.86)},${f(cy + q * 0.5)}A${f(q)},${f(q)} 0 1 1 ${f(x + q * 0.86)},${f(cy + q * 0.5)}Z`;
  }
  return `M${f(x - r)},${f(y)}a${f(r)},${f(r)} 0 1 0 ${f(2 * r)},0a${f(r)},${f(r)} 0 1 0 ${f(-2 * r)},0Z`;
}

/** A kind's shape as a small mark beside text (the legend, the list). */
function KindMark({ kind, color }: { kind: NodeKind; color: ChartColor }): VNode {
  return (
    <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true" class="ds-net-mark">
      <path d={kindPath(kind, 7, 7, 5)} class={colorClass(color, 'fill')} />
    </svg>
  );
}

/**
 * A network of relations around one node: the centre, what it touches on either side and what hangs
 * from those farther out, each kind with its shape. Lines stay quiet; choosing a node lights its
 * relations with their names and dims the rest. Walked with the arrows (↑ ↓ within a column, ← →
 * across). Past 60 nodes, those with most relations, and «Ver más». Below 600 px, a list.
 */
export function NetworkChart(props: NetworkChartProps): VNode {
  const { label, nodes, edges, types, center, texts, class: cls } = props;
  const [boxRef, width] = useBoxWidth();
  const surfaceRef = useRef<HTMLDivElement | null>(null);
  const [limit, setLimit] = useState(props.limit ?? 60);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [sel, setSel] = useState<string | null>(props.selected ?? null);
  useEffect(() => { setSel(props.selected ?? null); }, [props.selected]);
  const select = (id: string | null) => { setSel(id); props.onSelect?.(id); };
  const colors = { ...DEFAULT_COLORS, ...props.kindColors };
  const layout = useMemo(() => layoutNetwork({ nodes, edges, center, limit, selected: sel, width }), [nodes, edges, center, limit, sel, width]);
  const arrow = `ds-net-a${useId().replace(/[^a-zA-Z0-9]/g, '')}`;
  const at = new Map(layout.nodes.map((n) => [n.id, n]));
  const typeName = (id: string) => types.find((t) => t.id === id)?.label ?? id;

  if (!nodes.length) return <div ref={boxRef} class={['ds-net', cls ?? ''].filter(Boolean).join(' ')}><EmptyNotice>{texts.empty}</EmptyNotice></div>;
  if (width < NETWORK_LIST_BELOW) return <div ref={boxRef} class={['ds-net', cls ?? ''].filter(Boolean).join(' ')}>{list()}</div>;

  // The node whose relations are lit: the one under the pointer or the arrows, else the chosen one.
  const focus = activeId ?? sel;
  const near = new Set<string>(focus ? [focus] : []);
  if (focus) for (const e of layout.edges) { if (e.edge.from === focus) near.add(e.edge.to); if (e.edge.to === focus) near.add(e.edge.from); }
  const lit = (e: { edge: NetEdge }) => !!focus && (e.edge.from === focus || e.edge.to === focus);

  const onKeyDown = (e: KeyboardEvent) => {
    const cols = layout.columns;
    const ci = activeId ? cols.findIndex((c) => c.includes(activeId)) : -1;
    const here = activeId ? at.get(activeId) : undefined;
    const go = (id: string | undefined) => { if (id) setActiveId(id); };
    const nearestIn = (col: string[] | undefined) => (col && here ? col.reduce((b, id) => (Math.abs(at.get(id)!.y - here.y) < Math.abs(at.get(b)!.y - here.y) ? id : b)) : col?.[0]);
    switch (e.key) {
      case 'ArrowDown':
      case 'ArrowUp': {
        e.preventDefault();
        if (ci < 0) { go(layout.centerId ?? undefined); return; }
        const col = cols[ci]!;
        const i = col.indexOf(activeId!) + (e.key === 'ArrowDown' ? 1 : -1);
        go(col[Math.max(0, Math.min(col.length - 1, i))]);
        return;
      }
      case 'ArrowLeft':
      case 'ArrowRight': {
        e.preventDefault();
        if (ci < 0) { go(layout.centerId ?? undefined); return; }
        go(nearestIn(cols[ci + (e.key === 'ArrowRight' ? 1 : -1)]));
        return;
      }
      case 'Home': e.preventDefault(); go(layout.centerId ?? undefined); return;
      case 'End': e.preventDefault(); go(cols[cols.length - 1]?.[cols[cols.length - 1]!.length - 1]); return;
      case 'Enter':
      case ' ': if (activeId) { e.preventDefault(); select(sel === activeId ? null : activeId); } return;
      case 'Escape': if (activeId) { e.preventDefault(); e.stopPropagation(); setActiveId(null); } return;
    }
  };

  const active = activeId ? at.get(activeId) : undefined;
  const tip = active ? {
    title: active.node.label,
    lines: [
      ...(active.node.sub ? [{ text: active.node.sub }] : []),
      { text: `${texts.kinds[active.node.kind]} · ${texts.relations(active.degree)}` },
    ],
    x: active.side < 0 ? active.labelBox.x0 - 200 : active.labelBox.x1 + 4,
    y: active.y - 12,
  } : null;

  return (
    <div ref={boxRef} class={['ds-net', cls ?? ''].filter(Boolean).join(' ')}>
      <ul class="ds-chart-legend ds-net-legend" aria-hidden="true">
        {KINDS.filter((k) => nodes.some((n) => n.kind === k)).map((k) => (
          <li key={k} class="ds-chart-legend-item"><KindMark kind={k} color={colors[k]} />{texts.kinds[k]}</li>
        ))}
        <li class="ds-chart-legend-item"><svg width="22" height="10" aria-hidden="true"><line x1="1" x2="21" y1="5" y2="5" class="ds-net-key" /></svg>{texts.relation}</li>
        {edges.some((e) => e.disputed) ? <li class="ds-chart-legend-item"><svg width="22" height="10" aria-hidden="true"><line x1="1" x2="21" y1="5" y2="5" class="ds-net-key ds-net-key--disputed" /></svg>{texts.disputed}</li> : null}
      </ul>
      <ChartSurface label={`${label}. ${texts.keys}`} boxRef={surfaceRef} onKeyDown={onKeyDown} onLeave={() => setActiveId(null)} tip={tip} width={width}>
        <svg width={layout.width} height={layout.height} viewBox={`0 0 ${layout.width} ${layout.height}`} aria-hidden="true" class="ds-chart-svg ds-net-svg">
          <defs>
            <marker id={arrow} viewBox="0 0 8 8" refX="7" refY="4" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
              <path d="M0,0L8,4L0,8Z" class="ds-net-arrow" />
            </marker>
          </defs>
          {/* The background lets go of a choice. */}
          <rect x={0} y={0} width={layout.width} height={layout.height} class="ds-chart-hit" onClick={() => select(null)} />
          {layout.edges.map((e) => (
            <path
              key={e.id}
              d={e.path}
              class={['ds-net-edge', e.edge.disputed ? 'ds-net-edge--disputed' : '', lit(e) ? 'ds-net-edge--on' : '', focus && !lit(e) ? 'ds-net-dim' : ''].filter(Boolean).join(' ')}
              marker-end={lit(e) ? `url(#${arrow})` : undefined}
            />
          ))}
          {layout.nodes.map((n) => nodeMark(n))}
          {/* What a lit relation is, over its line, after the nodes so no name covers it. */}
          {layout.edges.filter(lit).map((e) => (
            <text key={e.id} x={e.mid.x} y={e.mid.y} dy="-0.4em" text-anchor="middle" class="ds-net-edge-label">
              {e.edge.label ? `${typeName(e.edge.type)} · ${e.edge.label}` : typeName(e.edge.type)}
            </text>
          ))}
        </svg>
      </ChartSurface>
      {layout.hidden > 0 ? (
        <div class="ds-net-more">
          <span class="ds-meta">{texts.shown(layout.nodes.length, nodes.length)}</span>
          <Button variant="secondary" size="sm" onClick={() => setLimit(limit + 60)}>{texts.showMore(Math.min(60, layout.hidden))}</Button>
        </div>
      ) : null}
    </div>
  );

  function nodeMark(n: NodeBox): VNode {
    const color = colors[n.node.kind];
    const dim = focus && !near.has(n.id);
    const nameY = n.side === 0 ? n.labelBox.y0 + NET.name : n.y - (n.sub ? 4 : -4);
    const anchor = n.side === 0 ? 'middle' : n.side > 0 ? 'start' : 'end';
    const tx = n.side === 0 ? n.x : n.side > 0 ? n.labelBox.x0 : n.labelBox.x1;
    return (
      <g
        key={n.id}
        class={['ds-net-node', n.id === activeId ? 'ds-net-node--on' : '', n.id === sel ? 'ds-net-node--sel' : '', dim ? 'ds-net-dim' : ''].filter(Boolean).join(' ')}
        onMouseEnter={() => setActiveId(n.id)}
        onClick={(e) => { e.stopPropagation(); setActiveId(n.id); select(sel === n.id ? null : n.id); }}
      >
        {/* A target larger than the mark, for a finger or an unsteady hand. */}
        <circle cx={n.x} cy={n.y} r={n.r + 6} class="ds-chart-hit" />
        <path d={kindPath(n.node.kind, n.x, n.y, n.r)} class={`ds-net-shape ${colorClass(color, 'fill')}`} />
        <text x={tx} y={nameY} text-anchor={anchor} class={n.ring === 0 ? 'ds-net-name ds-net-name--center' : 'ds-net-name'}>{n.label}</text>
        {n.sub ? <text x={tx} y={nameY + NET.sub + 3} text-anchor={anchor} class="ds-net-sub">{n.sub}</text> : null}
      </g>
    );
  }

  function list(): VNode {
    const data = networkList({ nodes, edges, center, types });
    const c = data.center;
    const item = (node: NetNode, body: VNode | string) => (
      <button type="button" class="ds-net-item" aria-pressed={sel === node.id} onClick={() => select(sel === node.id ? null : node.id)}>
        <KindMark kind={node.kind} color={colors[node.kind]} />
        <span class="ds-net-item-body"><span class="ds-net-item-name">{node.label}</span>{body}</span>
      </button>
    );
    return (
      <div class="ds-net-list" aria-label={label} role="region">
        {c ? (
          <div class="ds-net-list-center">
            {item(c, <span class="ds-meta">{[c.sub, texts.relations(c.count)].filter(Boolean).join(' · ')}</span>)}
          </div>
        ) : null}
        {data.groups.map((g) => (
          <section key={g.type} class="ds-net-group">
            <h4 class="ds-net-group-title">{`${g.label} (${g.items.length})`}</h4>
            <ul class="ds-net-items">
              {g.items.map((it) => (
                <li key={it.edge.id}>{item(it.node, (
                  <span class="ds-meta">
                    {`${it.out ? '→' : '←'} ${it.edge.label ?? g.label}`}
                    {it.edge.disputed ? <span class="ds-tag-disputed">{texts.disputed}</span> : null}
                  </span>
                ))}</li>
              ))}
            </ul>
          </section>
        ))}
        {data.others.length ? (
          <section class="ds-net-group">
            <h4 class="ds-net-group-title">{`${texts.others} (${data.others.length})`}</h4>
            <ul class="ds-net-sentences">
              {data.others.map((o) => (
                <li key={o.edge.id}>
                  <button type="button" class="ds-net-sentence" aria-pressed={sel === o.from.id} onClick={() => select(sel === o.from.id ? null : o.from.id)}>
                    <strong>{o.from.label}</strong>{' → '}<strong>{o.to.label}</strong>{' '}
                    <span class="ds-meta">{o.edge.label ?? typeName(o.edge.type)}</span>
                    {o.edge.disputed ? <span class="ds-tag-disputed">{texts.disputed}</span> : null}
                  </button>
                </li>
              ))}
            </ul>
          </section>
        ) : null}
      </div>
    );
  }
}
