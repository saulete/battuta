import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import type { Signal } from '@preact/signals';
import type { RefObject } from 'preact';
import { t } from '../../store.ts';
import { overlayOpen } from '../../overlay.ts';
import { isMac } from '../../shell/shell-helpers.ts';
import { IconButton, Input } from '../../design/primitives.tsx';
import { findIn, startAt, type Match, type ReadAs } from './find-text.ts';
import { paint, pieceEl, rowEl, rowsInView, scrollTo, textRanges, unpaint } from './find-dom.ts';
import { findRequest, findReveal } from './find-state.ts';
import type { Row } from './rows.ts';

/** How long a jump waits for its row to unfold before it settles for the row itself. */
const SETTLE_MS = 800;

export const rowId = (r: Row): string => (r.kind === 'group' ? r.id : r.item.id);

/** ⌘F on a Mac, Ctrl+F elsewhere, with no other modifier. */
const isFindKey = (e: KeyboardEvent): boolean =>
  (isMac() ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey) && !e.shiftKey && !e.altKey && e.code === 'KeyF';

/**
 * «Buscar en el chat»: ⌘F / Ctrl+F (or the header's button) opens a bar over the chat. It searches the
 * whole conversation, also what is folded (reasoning, calls) and older than the page shown: jumping to
 * an occurrence shows its row, unfolds it and lights it. Esc closes it and the focus goes back.
 */
export function ChatFind({ sessionId, rows, how, scroller, reach, hits, leaveBottom }: {
  sessionId: string;
  rows: readonly Row[];
  how: ReadAs;
  scroller: RefObject<HTMLDivElement | null>;
  /** Shows the page of the chat that holds this row. */
  reach: (row: number) => void;
  /** The rows with an occurrence, for the conversation's map. */
  hits: Signal<ReadonlySet<number>>;
  /** The chat no longer follows its last message (the person went up to read). */
  leaveBottom: () => void;
}) {
  const tr = t.value;
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState('');
  const [at, setAt] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  const before = useRef<HTMLElement | null>(null);
  /**
   * A jump not yet on screen: to which occurrence, and since when it waits. By its index, so a draw
   * still holding the previous one (its observer sees the new row unfold first) cannot take it.
   */
  const pending = useRef<{ i: number; since: number } | null>(null);
  const { matches, capped } = useMemo(() => (open ? findIn(rows, q, how) : { matches: [] as Match[], capped: false }), [open, rows, q, how.cwd, how.hides]);

  const show = () => {
    if (!open) before.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setOpen(true);
    requestAnimationFrame(() => { input.current?.focus(); input.current?.select(); });
  };
  const close = () => {
    setOpen(false);
    unpaint();
    findReveal.value = null;
    hits.value = new Set();
    pending.current = null;
    const back = before.current;
    before.current = null;
    if (back?.isConnected) back.focus();
  };
  const go = (i: number) => {
    const m = matches[i];
    setAt(i);
    if (!m) return;
    if (m.fold) findReveal.value = { sessionId, id: m.seg };
    reach(m.row);
    pending.current = { i, since: Date.now() };
  };

  // The header's button, for this session: only a press made after this chat was drawn (the signal
  // keeps the last one, which must not open the bar again on coming back).
  const seen = useRef(findRequest.peek()?.n ?? 0);
  useEffect(() => findRequest.subscribe((r) => {
    if (!r || r.n <= seen.current) return;
    seen.current = r.n;
    if (r.sessionId === sessionId) show();
  }), [sessionId, open]);
  // ⌘F / Ctrl+F while this chat is on screen. An editor or a terminal with the focus keeps its own.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!isFindKey(e) || e.defaultPrevented || overlayOpen()) return;
      const el = scroller.current;
      // Not on screen (a work tab covers the chat on a phone): the key is not this chat's.
      if (!el?.isConnected || (typeof el.checkVisibility === 'function' && !el.checkVisibility())) return;
      if ((document.activeElement as HTMLElement | null)?.closest?.('.cm-editor, .xterm')) return;
      e.preventDefault();
      show();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open]);
  // A new search starts at the first occurrence from what is on screen.
  useEffect(() => {
    if (!open) return;
    const el = scroller.current;
    const first = el ? rowsInView(el).first : null;
    go(Math.max(0, startAt(matches, first ? Math.max(0, rows.findIndex((r) => rowId(r) === first)) : 0)));
  }, [q, open]);
  useEffect(() => { hits.value = new Set(matches.map((m) => m.row)); }, [matches]);
  // The marks follow what the chat draws: a row shown or unfolded, an answer still streaming.
  useEffect(() => {
    const col = scroller.current?.firstElementChild;
    // Closed: a draw already on its way when it closed may have painted again on a slow computer.
    if (!open) unpaint();
    if (!open || !col) return;
    let frame = 0;
    const draw = () => {
      frame = 0;
      const el = scroller.current;
      if (!el) return;
      const ranges = textRanges(col, q);
      const m = matches[at];
      const row = m ? rowEl(col, rowId(rows[m.row]!)) : null;
      const piece = m && row ? pieceEl(row, m.seg) : null;
      // Unfolded once its own row is drawn open; until then a range in the row's head is not this one.
      const ready = !!piece && (!m!.fold || (piece !== row && !piece.querySelector('[aria-expanded="false"]')));
      const mine = ready ? ranges.filter((r) => piece!.contains(r.startContainer)) : [];
      const current = mine[Math.min(m?.nth ?? 0, mine.length - 1)] ?? null;
      paint(ranges, current);
      const wait = pending.current;
      if (!wait || wait.i !== at || !piece) return;
      const late = Date.now() - wait.since > SETTLE_MS;
      if (!current && !late) return;
      pending.current = null;
      leaveBottom();
      const box = current ?? (piece === row ? row.firstElementChild : piece);
      if (box) scrollTo(el, box, 'center');
    };
    const soon = () => { if (!frame) frame = requestAnimationFrame(draw); };
    const watch = new MutationObserver(soon);
    watch.observe(col, { childList: true, subtree: true, characterData: true });
    soon();
    const late = setTimeout(soon, SETTLE_MS + 50);
    return () => { watch.disconnect(); cancelAnimationFrame(frame); clearTimeout(late); };
  }, [open, q, at, matches]);
  // Another session opened (the chat is drawn again for it): its marks and its unfolding go too.
  useEffect(() => () => { unpaint(); if (findReveal.peek()?.sessionId === sessionId) findReveal.value = null; }, []);

  if (!open) return null;
  const total = matches.length;
  const step = (d: 1 | -1) => { if (total) go((at + d + total) % total); };
  const count = !q.trim() ? '' : !total ? tr('session.find.none') : tr(capped ? 'session.find.countMore' : 'session.find.count', { n: at + 1, total });
  return (
    // Esc on any of its parts closes it alone: the session's Esc (stop the turn) is not reached.
    <div class="chat-find" role="search" aria-label={tr('session.find.label')} onKeyDown={(e) => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(); } }}>
      <Input
        ref={input}
        size="sm"
        type="search"
        class="chat-find-input"
        value={q}
        placeholder={tr('session.find.placeholder')}
        aria-label={tr('session.find.placeholder')}
        aria-keyshortcuts={isMac() ? 'Meta+F' : 'Control+F'}
        onInput={(e) => setQ((e.currentTarget as HTMLInputElement).value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter') { e.preventDefault(); step(e.shiftKey ? -1 : 1); }
        }}
      />
      <span class="chat-find-count meta ds-tnum" role="status" aria-live="polite">{count}</span>
      <IconButton icon="chevron-up" size="sm" label={tr('session.find.prev')} disabled={!total} onClick={() => step(-1)} />
      <IconButton icon="chevron-down" size="sm" label={tr('session.find.next')} disabled={!total} onClick={() => step(1)} />
      <IconButton icon="close" size="sm" label={tr('session.find.close')} onClick={close} />
    </div>
  );
}
