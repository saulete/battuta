import { useEffect, useRef, useState } from 'preact/hooks';
import type { VNode } from 'preact';
import { appState, t } from '../../store.ts';
import { resolveActiveSkin } from '../../ui-prefs.ts';
import { Dialog, useMedia } from '../../design/primitives.tsx';
import { NARROW_QUERY } from '../../design/layout.ts';
import { FlowSteps, StepCard } from '../FlowSteps.tsx';
import { flowToMermaid, type DrawStep } from './source.ts';
import { drawingWords } from './words.ts';
import './flow-drawing.css';

/**
 * The drawing of a flow (plan of Flujos, tanda 3): its boxes and branches, drawn by Mermaid with the
 * tokens of the theme, on the page of a routine or beside the chat of a session that is writing it.
 * A box opens its step's own card; everything the flow's files say is data, escaped before Mermaid
 * reads it and sanitised again when its SVG comes back. If Mermaid does not draw it, the list of
 * steps is there.
 */

export interface FlowDrawingProps {
  steps: DrawStep[];
  noun: { one: string; many: string };
  /** `page`: the width of the screen, its card to the right on a desk; `sheet`: a narrow place, its card from the bottom. */
  place?: 'page' | 'sheet';
}

/** The colours of the diagram, from the tokens in force: the page's, not Mermaid's own theme. */
function themeNow(): Record<string, string> {
  const css = getComputedStyle(document.documentElement);
  const token = (name: string): string => css.getPropertyValue(name).trim();
  return {
    background: 'transparent',
    primaryColor: token('--brand-surface'),
    primaryTextColor: token('--brand-ink'),
    primaryBorderColor: token('--brand-ink'),
    mainBkg: token('--brand-surface'),
    nodeBorder: token('--brand-ink'),
    lineColor: token('--brand-ink'),
    textColor: token('--brand-ink'),
    secondaryColor: token('--brand-surface'),
    tertiaryColor: token('--brand-surface'),
    clusterBkg: token('--brand-surface'),
    clusterBorder: token('--brand-chrome'),
    edgeLabelBackground: token('--brand-surface'),
    fontFamily: token('--brand-font-sans'),
    fontSize: token('--s-text-ui'),
  };
}

/** What a box is, as its tint: soft colours of the theme, one per kind, and the type line in the same colour. */
interface Tint { fill: string; stroke: string }

function tintOf(step: DrawStep): Tint {
  if (step.split) return { fill: 'var(--s-accent-soft)', stroke: 'var(--brand-accent)' };
  if (step.kind === 'ai') return { fill: 'var(--s-accent-soft)', stroke: 'var(--brand-accent)' };
  if (step.kind === 'approval') return { fill: 'var(--s-amber-soft)', stroke: 'var(--s-amber)' };
  if (step.place) return { fill: 'var(--s-green-soft)', stroke: 'var(--s-green)' };
  if (step.reach?.call) return { fill: 'var(--s-soft)', stroke: 'var(--brand-accent)' };
  return { fill: 'var(--s-green-soft)', stroke: 'var(--s-green)' };
}

const SHAPE = ':scope > rect, :scope > polygon, :scope > path, :scope > circle, :scope > ellipse';

/** The type above the sentence, small and in the box's colour. Mermaid writes it as the first line. */
function dressTypeLine(node: SVGGElement, tint: Tint): void {
  const first = node.querySelector<SVGElement>('text .text-outer-tspan');
  if (!first) return;
  first.style.setProperty('font-size', 'var(--s-text-label)');
  first.style.setProperty('font-weight', '600');
  first.style.setProperty('fill', tint.stroke);
  for (const part of first.querySelectorAll<SVGElement>('tspan')) {
    part.style.setProperty('font-weight', '600');
    part.style.setProperty('fill', tint.stroke);
  }
}

/** Paints one box with the theme's tints and leaves it reachable and named. */
function dress(node: SVGGElement, step: DrawStep, n: number, tr: typeof t.value): void {
  node.setAttribute('data-flow-step', step.id);
  node.setAttribute('data-kind', step.split ? 'split' : step.place ? 'place' : step.reach?.call ? 'connector' : step.kind);
  if (step.pending) node.setAttribute('data-pending', 'true');
  node.setAttribute('role', 'button');
  node.setAttribute('tabindex', '0');
  const what = step.explica.length > 90 ? `${step.explica.slice(0, 89).trimEnd()}…` : step.explica;
  node.setAttribute('aria-label', tr('flows.drawing.openStep', { n, what }));
  const tint = tintOf(step);
  for (const shape of node.querySelectorAll<SVGElement>(SHAPE)) {
    shape.style.setProperty('fill', tint.fill);
    shape.style.setProperty('stroke', tint.stroke);
    if (step.reach?.call) shape.style.setProperty('stroke-dasharray', '5 3');
  }
  dressTypeLine(node, tint);
  if (step.pending) node.style.setProperty('opacity', '0.55');
}

/** The start and the end: a quiet pill, not one more case step. */
function quiet(node: SVGGElement): void {
  for (const shape of node.querySelectorAll<SVGElement>(SHAPE)) {
    shape.style.setProperty('fill', 'var(--brand-surface)');
    shape.style.setProperty('stroke', 'var(--brand-ink)');
  }
}

/** The id Mermaid gives a box: its render's name, then `flowchart-`, the step's id and its number. */
const stepIdOf = (node: Element): string | null => {
  const m = /(?:^|-)flowchart-([A-Za-z][A-Za-z0-9_]{0,39})-\d+$/.exec(node.getAttribute('id') ?? '');
  return m?.[1] ?? null;
};

/** How much the page may grow a drawing, and how wide it may get: comfortable, never a giant of two steps. */
const GROW_MAX = 1.5;
const WIDTH_MAX = 820;
/** The least a drawing may shrink on a phone before it slides: under it, its words stop being read. */
const MIN_SCALE = 0.78;

/**
 * The size of the drawing on its own page: as wide as the sheet, centered, and never grown into a
 * giant of two steps. Mermaid draws it with its words at the page's small type, so a sheet has it
 * shrunk by the aside; growing it back is what makes the boxes readable. A phone fits it to the
 * width and only slides it when fitting would make its words too small. The column beside the chat
 * keeps the drawing's own size.
 */
function sizeDrawing(svg: SVGSVGElement, place: 'page' | 'sheet', narrow: boolean): void {
  const naturalW = svg.viewBox.baseVal.width || Number(svg.getAttribute('width')) || 0;
  const naturalH = svg.viewBox.baseVal.height || Number(svg.getAttribute('height')) || 0;
  if (!naturalW || !naturalH) return;
  if (narrow) {
    // A floor for the words: past it, the sheet slides sideways instead of shrinking more.
    svg.style.minWidth = `${Math.round(naturalW * MIN_SCALE)}px`;
    return;
  }
  if (place !== 'page') return;
  const fit = Math.min(naturalW * GROW_MAX, WIDTH_MAX);
  svg.setAttribute('width', String(Math.round(fit)));
  svg.setAttribute('height', String(Math.round(naturalH * (fit / naturalW))));
}

/** Whether the system asks for dark, and whether it changes while the page is open. */
function useSystemDark(): boolean {
  const [dark, setDark] = useState(() => matchMedia('(prefers-color-scheme: dark)').matches);
  useEffect(() => {
    const media = matchMedia('(prefers-color-scheme: dark)');
    const on = () => setDark(media.matches);
    media.addEventListener('change', on);
    return () => media.removeEventListener('change', on);
  }, []);
  return dark;
}

export function FlowDrawing(props: FlowDrawingProps): VNode {
  const { steps, noun, place = 'page' } = props;
  const tr = t.value;
  const narrow = useMedia(NARROW_QUERY);
  const systemDark = useSystemDark();
  const dark = appState.value?.theme === 'dark' || (appState.value?.theme !== 'light' && systemDark);
  const skin = resolveActiveSkin(appState.value).skin;
  const [drawn, setDrawn] = useState(false);
  const [failed, setFailed] = useState(false);
  const [selected, setSelected] = useState<number | null>(null);
  const stage = useRef<HTMLDivElement>(null);
  const open = useRef<(id: string) => void>(() => {});
  const words = drawingWords(noun, tr);
  const source = steps.length ? flowToMermaid(steps, words) : '';
  const index = selected !== null ? steps[selected] : undefined;

  open.current = (id) => {
    const at = steps.findIndex((s) => s.id === id);
    if (at >= 0) setSelected(at);
  };

  // Each drawing is Mermaid's, sanitised by the reader's own path; after it, its boxes are made
  // reachable and painted. A new source (the session wrote again) draws again; a stale draw is dropped.
  useEffect(() => {
    const root = stage.current;
    if (!root || !source) return;
    let on = true;
    setFailed(false);
    setDrawn(false);
    root.replaceChildren();
    const pre = document.createElement('pre');
    pre.setAttribute('data-battuta-mermaid', '1');
    pre.textContent = source;
    root.append(pre);
    void import('../../lib/markdown.ts')
      .then((m) => m.renderDiagrams(root, dark, { themeVariables: themeNow(), useMaxWidth: false, nodeSpacing: 48, rankSpacing: 60 }))
      .then(() => {
        if (!on) return;
        const figure = root.querySelector('figure.diagram');
        const svg = figure?.querySelector('svg');
        if (!figure || !svg) { setFailed(true); return; }
        sizeDrawing(svg, place, narrow);
        svg.setAttribute('role', 'group');
        svg.setAttribute('aria-label', tr('flows.drawing.label'));
        figure.setAttribute('role', 'group');
        figure.setAttribute('aria-label', tr('flows.drawing.label'));
        const byId = new Map(steps.map((s, i) => [s.id, { step: s, n: i + 1 }]));
        for (const node of svg.querySelectorAll<SVGGElement>('g.node')) {
          const id = stepIdOf(node);
          if (id === 'INICIO' || id === 'FIN') { quiet(node); continue; }
          const found = id ? byId.get(id) : undefined;
          if (found) dress(node, found.step, found.n, tr);
        }
        setDrawn(true);
      })
      .catch(() => { if (on) setFailed(true); });
    return () => { on = false; };
  }, [source, dark, skin, place, narrow]);

  // One listener for every box: a click or Enter opens its step's card, which the reader already has.
  useEffect(() => {
    const root = stage.current;
    if (!root) return;
    const boxOf = (target: EventTarget | null): string | null => (target instanceof Element ? target.closest('g.node[data-flow-step]')?.getAttribute('data-flow-step') ?? null : null);
    const onClick = (e: Event) => { const id = boxOf(e.target); if (id) open.current(id); };
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Enter' && e.key !== ' ') return;
      const id = boxOf(e.target);
      if (!id) return;
      e.preventDefault();
      open.current(id);
    };
    root.addEventListener('click', onClick);
    root.addEventListener('keydown', onKey);
    return () => {
      root.removeEventListener('click', onClick);
      root.removeEventListener('keydown', onKey);
    };
  }, []);

  if (steps.length === 0) return <p class="fdd-empty">{tr('flows.drawing.empty')}</p>;

  const close = () => {
    const id = selected;
    setSelected(null);
    if (id === null) return;
    const back = steps[id];
    if (back) requestAnimationFrame(() => stage.current?.querySelector<SVGGElement>(`g.node[data-flow-step="${back.id}"]`)?.focus());
  };

  if (failed) {
    return (
      <div class="fdd fdd--list">
        <p class="fdd-meta" role="status">{tr('flows.drawing.fallback')}</p>
        <FlowSteps steps={steps} noun={noun} variant={place === 'sheet' ? 'inline' : 'aside'} />
      </div>
    );
  }

  return (
    <div class={`fdd fdd--${place}`}>
      {place === 'page' && <p class="fdd-hint">{tr('flows.steps.pick')}</p>}
      <div class="fdd-main">
        <div
          ref={stage}
          class={`fdd-stage${drawn ? ' is-drawn' : ''}${source ? '' : ' is-empty'}`}
          role="group"
          aria-label={tr('flows.drawing.label')}
          aria-busy={source && !drawn ? 'true' : undefined}
        />
        {!drawn && <p class="fdd-meta" role="status">{tr('flows.drawing.loading')}</p>}
      </div>
      {index !== undefined && (
        <Dialog title={tr('flows.steps.step', { n: selected! + 1 })} onClose={close} closeLabel={tr('flows.steps.close')} size="wide" class="fv-step-dialog">
          <StepCard steps={steps} step={index} index={selected! + 1} noun={noun} head={false} plain />
        </Dialog>
      )}
    </div>
  );
}
