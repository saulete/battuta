import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import type { Signal } from '@preact/signals';
import type { RefObject } from 'preact';
import { t } from '../../store.ts';
import type { ReadAs } from './find-text.ts';
import { rowEl, rowsInView, scrollTo } from './find-dom.ts';
import { marksOf, type Mark, type MarkKind } from './map-marks.ts';
import type { Row } from './rows.ts';
import { rowId } from './ChatFind.tsx';

const KIND_WORD: Record<MarkKind, 'session.find.markPerson' | 'session.find.markAssistant' | 'session.find.markCard' | 'session.find.markError'> = {
  person: 'session.find.markPerson', assistant: 'session.find.markAssistant', card: 'session.find.markCard', error: 'session.find.markError',
};
/** How many frames a jump waits for its row to be drawn (an older page being shown). */
const DRAW_FRAMES = 30;

/** The mark nearest to a row: marks are in the chat's order. */
function nearest(marks: readonly Mark[], row: number): number {
  let lo = 0;
  let hi = marks.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (marks[mid]!.row < row) lo = mid + 1;
    else hi = mid;
  }
  return lo > 0 && Math.abs(marks[lo - 1]!.row - row) <= Math.abs(marks[lo]!.row - row) ? lo - 1 : lo;
}

/**
 * The map of the conversation: a narrow strip at the chat's edge with a mark per turn (the person,
 * the assistant, a card, an error), the stretch on screen, and the rows the search found. The
 * pointer resting on it shows the start of the nearest message; a click goes there. By keyboard it
 * is one stop, a slider: the arrows go from mark to mark (Inicio, Fin, Re Pág, Av Pág).
 */
export function ChatMap({ rows, how, scroller, reach, hits, leaveBottom }: {
  rows: readonly Row[];
  how: ReadAs;
  scroller: RefObject<HTMLDivElement | null>;
  reach: (row: number) => void;
  hits: Signal<ReadonlySet<number>>;
  leaveBottom: () => void;
}) {
  const tr = t.value;
  const strip = useRef<HTMLDivElement>(null);
  const marks = useMemo(() => marksOf(rows, how), [rows, how.cwd, how.hides]);
  const index = useMemo(() => new Map(rows.map((r, i) => [rowId(r), i])), [rows]);
  const [view, setView] = useState<{ first: number; last: number } | null>(null);
  const [cur, setCur] = useState<number | null>(null);
  const [tip, setTip] = useState<number | null>(null);
  const jumpFrame = useRef(0);

  // The stretch on screen follows the chat's scroll, read once per frame.
  useEffect(() => {
    const el = scroller.current;
    if (!el) return;
    let frame = 0;
    const read = () => {
      frame = 0;
      const span = rowsInView(el);
      const first = span.first ? index.get(span.first) : undefined;
      const last = span.last ? index.get(span.last) : undefined;
      setView(first === undefined || last === undefined ? null : { first, last });
    };
    const soon = () => { if (!frame) frame = requestAnimationFrame(read); };
    el.addEventListener('scroll', soon, { passive: true });
    soon();
    return () => { el.removeEventListener('scroll', soon); cancelAnimationFrame(frame); };
  }, [index]);
  useEffect(() => () => cancelAnimationFrame(jumpFrame.current), []);

  const n = rows.length;
  const pct = (row: number) => `${((row + 0.5) / n) * 100}%`;
  // The same marks while the conversation does not change: a scroll redraws the stretch on screen,
  // never thousands of marks (Preact skips a vnode it is given again).
  const drawn = useMemo(() => marks.map((m) => <span key={m.row} class={`chat-map-mark is-${m.kind}`} aria-hidden="true" style={{ top: pct(m.row) }} />), [marks, n]);
  const hit = hits.value;
  const hitMarks = useMemo(() => [...hit].map((row) => <span key={`h${row}`} class="chat-map-hit" aria-hidden="true" style={{ top: pct(row) }} />), [hit, n]);
  if (marks.length < 2) return null;
  const labelOf = (m: Mark) => {
    const said = m.say ? tr(m.say, m.vars) : '';
    const head = said && m.text ? said : tr(KIND_WORD[m.kind]);
    const body = m.text || said;
    return body && body !== head ? `${head}: ${body}` : head;
  };
  // The mark under the pointer: the strip is the whole conversation, top to bottom.
  const markAt = (clientY: number) => {
    const box = strip.current!.getBoundingClientRect();
    const frac = box.height ? Math.min(1, Math.max(0, (clientY - box.top) / box.height)) : 0;
    return nearest(marks, Math.floor(frac * n));
  };
  const jump = (i: number) => {
    const m = marks[i];
    if (!m) return;
    setCur(i);
    reach(m.row);
    leaveBottom();
    const id = rowId(rows[m.row]!);
    let frames = 0;
    cancelAnimationFrame(jumpFrame.current);
    // An older page shows on the next draw: the row is reached once it is there.
    const tryIt = () => {
      const el = scroller.current;
      const row = el?.firstElementChild ? rowEl(el.firstElementChild, id) : null;
      const box = row?.firstElementChild;
      if (el && box) { scrollTo(el, box, 'start'); return; }
      if (++frames < DRAW_FRAMES) jumpFrame.current = requestAnimationFrame(tryIt);
    };
    tryIt();
  };
  const here = cur ?? (view ? nearest(marks, view.first) : marks.length - 1);
  const onKey = (e: KeyboardEvent) => {
    const to = e.key === 'ArrowDown' || e.key === 'ArrowRight' ? here + 1
      : e.key === 'ArrowUp' || e.key === 'ArrowLeft' ? here - 1
        : e.key === 'PageDown' ? here + 10 : e.key === 'PageUp' ? here - 10
          : e.key === 'Home' ? 0 : e.key === 'End' ? marks.length - 1 : null;
    if (e.key === 'Escape' && tip !== null) { e.preventDefault(); setTip(null); return; }
    if (to === null) return;
    e.preventDefault();
    const i = Math.min(marks.length - 1, Math.max(0, to));
    jump(i);
    setTip(i);
  };
  const shownTip = tip !== null ? marks[tip] : undefined;
  const box = shownTip && strip.current ? strip.current.getBoundingClientRect() : null;
  return (
    <div
      ref={strip}
      class="chat-map"
      role="slider"
      tabIndex={0}
      aria-label={tr('session.find.map')}
      aria-orientation="vertical"
      aria-valuemin={1}
      aria-valuemax={marks.length}
      aria-valuenow={here + 1}
      aria-valuetext={labelOf(marks[here]!)}
      onPointerMove={(e) => { if (e.pointerType !== 'touch') setTip(markAt(e.clientY)); }}
      onPointerLeave={() => setTip(null)}
      // The mark chosen by keyboard holds while the strip has the focus; after, it follows the scroll.
      onBlur={() => { setTip(null); setCur(null); }}
      onClick={(e) => jump(markAt(e.clientY))}
      onKeyDown={onKey}
    >
      {/* What is seen: a narrow track in the middle of a wider strip that takes the press (24 px or more). */}
      <span class="chat-map-track" aria-hidden="true">
        {view ? <span class="chat-map-view" aria-hidden="true" style={{ top: `${(view.first / n) * 100}%`, height: `${((view.last - view.first + 1) / n) * 100}%` }} /> : null}
        {drawn}
        {hitMarks}
      </span>
      {shownTip && box ? (
        <div class="ds-tooltip chat-map-tip" aria-hidden="true" style={{ top: `${box.top + ((shownTip.row + 0.5) / n) * box.height}px`, left: `${box.left}px` }}>
          {labelOf(shownTip)}
        </div>
      ) : null}
    </div>
  );
}
