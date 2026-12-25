import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'preact/hooks';
import type { Signal } from '@preact/signals';
import type { RefObject } from 'preact';
import { t, appState } from '../../store.ts';
import { ago } from '../../format.ts';
import type { ReadAs } from './find-text.ts';
import { rowEl, rowsInView, scrollTo } from './find-dom.ts';
import { marksOf, nearest, pointedMark, sameMarks, sayingOf, type Mark } from './map-marks.ts';
import type { Row } from './rows.ts';
import { rowId } from './ChatFind.tsx';

/** What a screen reader hears of a message on each step: its start, not the whole preview. */
const HEARD = 90;
/** How many frames a jump waits for its row to be drawn (an older page being shown). */
const DRAW_FRAMES = 30;
/** From this many marks they touch each other in a window of the usual height: the assistant's go fainter. */
const PACKED = 150;

/** Whether the focus came from the keyboard: a press focuses the map too, and goes to its message. */
const byKeyboard = (el: HTMLElement): boolean => { try { return el.matches(':focus-visible'); } catch { return false; } };

/**
 * The map of the conversation: a narrow strip at the chat's edge with a mark per turn (the person,
 * the assistant, a card, an error), the stretch on screen, and the rows the search found. The
 * pointer over it shows who speaks in the nearest message and its first lines; a click goes there.
 * By keyboard it is one stop, a slider: the arrows go from mark to mark (Inicio, Fin, Re Pág, Av
 * Pág) with the same preview.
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
  // The same list while the marks do not change: an answer being written redraws none of them.
  const kept = useRef<Mark[]>([]);
  const marks = useMemo(() => {
    const now = marksOf(rows);
    return sameMarks(kept.current, now) ? kept.current : (kept.current = now);
  }, [rows]);
  const index = useMemo(() => new Map(rows.map((r, i) => [rowId(r), i])), [rows]);
  const [view, setView] = useState<{ first: number; last: number } | null>(null);
  const [cur, setCur] = useState<number | null>(null);
  const [tip, setTip] = useState<number | null>(null);
  /** The mark whose preview was closed (Esc, a press): it stays so until the pointer is on another. */
  const quiet = useRef<number | null>(null);
  /** The mark the pointer is on: a press goes to it, not to its own point (a press comes in whole pixels). */
  const aimed = useRef<number | null>(null);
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

  // Esc closes the preview wherever the focus is, and that Esc is its alone: it covers part of the
  // chat, and one meant for it must not stop the turn.
  useLayoutEffect(() => {
    if (tip === null) return;
    const onEsc = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.preventDefault();
      e.stopImmediatePropagation();
      quiet.current = tip;
      setTip(null);
    };
    window.addEventListener('keydown', onEsc, true);
    return () => window.removeEventListener('keydown', onEsc, true);
  }, [tip]);

  const n = rows.length;
  const pct = (row: number) => `${((row + 0.5) / n) * 100}%`;
  // The same marks while the conversation does not change: a scroll redraws the stretch on screen,
  // never thousands of marks (Preact skips a vnode it is given again).
  const drawn = useMemo(() => <>{marks.map((m) => <span key={m.row} class={`chat-map-mark is-${m.kind}`} aria-hidden="true" style={{ top: pct(m.row) }} />)}</>, [marks, n]);
  const hit = hits.value;
  const hitMarks = useMemo(() => <>{[...hit].map((row) => <span key={`h${row}`} class="chat-map-hit" aria-hidden="true" style={{ top: pct(row) }} />)}</>, [hit, n]);
  if (marks.length < 2) return null;
  const whoOf = (m: Mark) => tr(m.say, m.vars);
  const labelOf = (m: Mark) => {
    const body = sayingOf(rows[m.row]!, how, HEARD);
    return body ? `${whoOf(m)}: ${body}` : whoOf(m);
  };
  // The mark under the pointer: the strip is the whole conversation, top to bottom.
  const markAt = (clientY: number) => {
    const box = strip.current!.getBoundingClientRect();
    return pointedMark(marks, n, box.height ? Math.min(1, Math.max(0, (clientY - box.top) / box.height)) : 0, box.height);
  };
  const point = (i: number) => {
    aimed.current = i;
    if (i === quiet.current) return;
    quiet.current = null;
    setTip(i);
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
      // The chat may have taken itself for being at its end again while the older page was drawn.
      if (el && box) { leaveBottom(); scrollTo(el, box, 'start'); return; }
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
    if (to === null) return;
    e.preventDefault();
    const i = Math.min(marks.length - 1, Math.max(0, to));
    jump(i);
    quiet.current = null;
    setTip(i);
  };
  const shown = tip !== null ? marks[tip] : undefined;
  return (
    <>
    <div
      ref={strip}
      class={`chat-map${marks.length > PACKED ? ' is-packed' : ''}`}
      role="slider"
      tabIndex={0}
      aria-label={tr('session.find.map')}
      aria-orientation="vertical"
      aria-valuemin={1}
      aria-valuemax={marks.length}
      aria-valuenow={here + 1}
      aria-valuetext={labelOf(marks[here]!)}
      onPointerMove={(e) => { if (e.pointerType !== 'touch') point(markAt(e.clientY)); }}
      onPointerLeave={() => { quiet.current = null; aimed.current = null; setTip(null); }}
      onFocus={(e) => { if (byKeyboard(e.currentTarget)) setTip(here); }}
      // The mark chosen by keyboard holds while the strip has the focus; after, it follows the scroll.
      onBlur={() => { setTip(null); setCur(null); }}
      // The message it went to is there to be read: the preview does not stay over it.
      onClick={(e) => { const i = tip ?? aimed.current ?? markAt(e.clientY); aimed.current = i; jump(i); quiet.current = i; setTip(null); }}
      onKeyDown={onKey}
    >
      {/* What is seen: a narrow track in the middle of a wider strip that takes the press (24 px or more). */}
      <span class="chat-map-track" aria-hidden="true">
        {view ? <span class="chat-map-view" aria-hidden="true" style={{ top: `${(view.first / n) * 100}%`, height: `${((view.last - view.first + 1) / n) * 100}%` }} /> : null}
        {drawn}
        {hitMarks}
        {shown ? <span class={`chat-map-now is-${shown.kind}`} style={{ top: pct(shown.row) }} /> : null}
      </span>
    </div>
    {shown ? <Preview mark={shown} row={rows[shown.row]!} who={whoOf(shown)} text={sayingOf(rows[shown.row]!, how)} at={(shown.row + 0.5) / n} /> : null}
    </>
  );
}

/**
 * The message a mark is about, beside the map. As far down its own height as its mark is down the
 * map: beside the mark always, and never out of the map's top or bottom, with nothing to measure.
 */
function Preview({ mark, row, who, text, at }: { mark: Mark; row: Row; who: string; text: string; at: number }) {
  const when = row.kind === 'item' && row.item.kind === 'user' ? row.item.at : undefined;
  return (
    <div class="ds-popover chat-map-tip" aria-hidden="true" style={{ '--at': String(at) }}>
      <div class={`chat-map-tip-who is-${mark.kind}`}>{when ? `${who} · ${ago(appState.value!.lang, when)}` : who}</div>
      {text ? <div class="chat-map-tip-text">{text}</div> : null}
    </div>
  );
}
