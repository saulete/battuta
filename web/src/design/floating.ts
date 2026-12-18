import { useLayoutEffect, useRef } from 'preact/hooks';
import type { RefObject } from 'preact';
import { NARROW_QUERY } from './layout.ts';

/**
 * Floating pieces (tooltips and menus): drawn in a layer of their own above the whole page, so no
 * box clips them, none grows a scroll bar for them and the header never covers them; placed where
 * there is room, on the side asked for or the other one, and kept inside the window.
 *
 * The layer is the browser's top layer (`popover="manual"`, shown by hand: the page keeps its own Esc
 * and outside click). Without the Popover API the piece is `position: fixed` above the page instead.
 * The element stays where it is in the page, next to what opens it: the keyboard, the focus and a
 * screen reader find it as before.
 */

export type FloatSide = 'top' | 'bottom' | 'left' | 'right';
export type FloatAlign = 'start' | 'center' | 'end';

export interface FloatRect {
  top: number;
  left: number;
  width: number;
  height: number;
}

export interface FloatOptions {
  /** The side it opens towards when it fits; the opposite one when only that fits. */
  side?: FloatSide;
  /** Along the side: from the anchor's start, centred on it, or to its end. */
  align?: FloatAlign;
  /** Between the anchor and the piece. */
  gap?: number;
  /** The least space kept to the window's edges. */
  margin?: number;
  /** Where the room starts at the top (the app's header, for a menu): nothing is placed above it. */
  edgeTop?: number;
}

export interface FloatPlacement {
  top: number;
  left: number;
  side: FloatSide;
  /** Set when it fits on neither side: the room it has on the roomier one. */
  maxHeight?: number;
  maxWidth?: number;
}

export const FLOAT_GAP = 6;
export const FLOAT_MARGIN = 8;

const OPPOSITE: Record<FloatSide, FloatSide> = { top: 'bottom', bottom: 'top', left: 'right', right: 'left' };

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(v, hi));

/** Where along the cross axis, aligned to the anchor and kept inside the window. */
function cross(start: number, length: number, size: number, viewLength: number, align: FloatAlign, margin: number): number {
  const at = align === 'start' ? start : align === 'end' ? start + length - size : start + (length - size) / 2;
  return size > viewLength - margin * 2 ? margin : clamp(at, margin, viewLength - size - margin);
}

/**
 * Where a piece of `size` goes beside `anchor` in a window of `view`: on `side` when it fits there,
 * else the opposite side when that fits, else the side with more room (with a `maxHeight` or
 * `maxWidth` that fits it). A left or right piece with room on neither side goes below or above.
 * Never on top of the anchor while it fits on a side.
 */
export function placeFloating(
  anchor: FloatRect,
  size: { width: number; height: number },
  view: { width: number; height: number },
  { side = 'bottom', align = 'start', gap = FLOAT_GAP, margin = FLOAT_MARGIN, edgeTop = 0 }: FloatOptions = {},
): FloatPlacement {
  const right = anchor.left + anchor.width;
  const bottom = anchor.top + anchor.height;
  const room: Record<FloatSide, number> = {
    top: anchor.top - gap - margin - edgeTop,
    bottom: view.height - bottom - gap - margin,
    left: anchor.left - gap - margin,
    right: view.width - right - gap - margin,
  };
  const vertical = (s: FloatSide) => s === 'top' || s === 'bottom';
  const need = (s: FloatSide) => (vertical(s) ? size.height : size.width);
  const fits = (s: FloatSide) => room[s] >= need(s);
  let chosen: FloatSide;
  if (fits(side)) chosen = side;
  else if (fits(OPPOSITE[side])) chosen = OPPOSITE[side];
  else if (!vertical(side) && (fits('bottom') || fits('top'))) chosen = fits('bottom') ? 'bottom' : 'top';
  else chosen = room[side] >= room[OPPOSITE[side]] ? side : OPPOSITE[side];
  const squeezed = !fits(chosen);
  const length = squeezed ? Math.max(0, room[chosen]) : need(chosen);
  const out: FloatPlacement = { top: 0, left: 0, side: chosen };
  if (vertical(chosen)) {
    out.top = chosen === 'bottom' ? bottom + gap : anchor.top - gap - length;
    out.left = cross(anchor.left, anchor.width, size.width, view.width, align, margin);
    if (squeezed) out.maxHeight = length;
  } else {
    out.left = chosen === 'right' ? right + gap : anchor.left - gap - length;
    out.top = edgeTop + cross(anchor.top - edgeTop, anchor.height, size.height, view.height - edgeTop, align, margin);
    if (squeezed) out.maxWidth = length;
  }
  return out;
}

/** Whether the browser has the top layer for popovers. */
export const hasPopoverApi = (): boolean =>
  typeof HTMLElement !== 'undefined' && typeof (HTMLElement.prototype as { showPopover?: unknown }).showPopover === 'function';

/** Into the top layer (no-op without the API, or if already there). */
export function raise(el: HTMLElement): void {
  if (!hasPopoverApi()) return;
  if (!el.hasAttribute('popover')) el.setAttribute('popover', 'manual');
  try {
    if (!el.matches(':popover-open')) el.showPopover();
  } catch {
    // Not connected yet, or already shown by another path: it stays as a fixed piece.
  }
}

/** Out of the top layer. */
export function lower(el: HTMLElement): void {
  if (!hasPopoverApi() || !el.hasAttribute('popover')) return;
  try {
    if (el.matches(':popover-open')) el.hidePopover();
  } catch {
    // Already gone from the page.
  }
}

/** Puts `el` at `placement` (fixed, relative to the window). */
export function applyPlacement(el: HTMLElement, p: FloatPlacement): void {
  el.style.top = `${Math.round(p.top)}px`;
  el.style.left = `${Math.round(p.left)}px`;
  el.style.maxHeight = p.maxHeight !== undefined ? `${Math.floor(p.maxHeight)}px` : '';
  el.style.maxWidth = p.maxWidth !== undefined ? `${Math.floor(p.maxWidth)}px` : '';
  el.dataset.side = p.side;
}

const clearPlacement = (el: HTMLElement) => {
  el.style.top = '';
  el.style.left = '';
  el.style.maxHeight = '';
  el.style.maxWidth = '';
  delete el.dataset.side;
};

/** Below this the pieces asked to (`sheet`) become a sheet from the bottom, placed by their CSS. */
const narrow = () => typeof matchMedia === 'function' && matchMedia(NARROW_QUERY).matches;

/** How many menus are open now: a tooltip never shows over one. */
let openMenus = 0;
const menuListeners = new Set<() => void>();
export const menusOpen = (): number => openMenus;
export function onMenusChange(fn: () => void): () => void {
  menuListeners.add(fn);
  return () => menuListeners.delete(fn);
}
const menusChanged = (by: number) => {
  openMenus = Math.max(0, openMenus + by);
  for (const fn of menuListeners) fn();
};

export interface UseFloatingOptions extends FloatOptions {
  /** On a phone, a sheet from the bottom drawn by its CSS instead of hanging from the anchor. */
  sheet?: boolean;
  /** A menu or a dialog (not a tooltip): counted, so no tooltip shows while it is open. */
  menu?: boolean;
  /**
   * The anchor is gone (out of the page, hidden) or scrolled out of sight (under the header, out of
   * its box): the piece should close instead of floating free over the page.
   */
  onAway?: () => void;
}

/** Drawn with no box (hidden, or its row went away) while the page has a layout (the piece has a size). */
function collapsed(a: HTMLElement, panel: HTMLElement): boolean {
  const r = a.getBoundingClientRect();
  const p = panel.getBoundingClientRect();
  return r.width === 0 && r.height === 0 && (p.width > 0 || p.height > 0);
}

/** Whether `a` can still be seen where it is: not removed, not hidden, not scrolled out of its box or under the header. */
function anchorShown(a: HTMLElement, panel: HTMLElement): boolean {
  if (!a.isConnected || collapsed(a, panel)) return false;
  const r = a.getBoundingClientRect();
  if (r.width === 0 && r.height === 0) return true;
  if (r.bottom <= 0 || r.top >= window.innerHeight || r.right <= 0 || r.left >= window.innerWidth) return false;
  if (typeof document.elementFromPoint !== 'function') return true;
  const x = Math.min(Math.max(r.left + r.width / 2, 0), window.innerWidth - 1);
  const y = Math.min(Math.max(r.top + r.height / 2, 0), window.innerHeight - 1);
  const at = document.elementFromPoint(x, y);
  // Nothing reported (a test page): taken as seen. Else it must be the anchor, or the piece itself over it.
  return !at || a.contains(at) || at.contains(a) || panel.contains(at);
}

/**
 * While `open`, `panel` floats beside `anchor` in the top layer, placed again when the window or
 * anything around it scrolls or changes size.
 */
export function useFloating(
  anchor: RefObject<HTMLElement | null> | (() => HTMLElement | null),
  panel: RefObject<HTMLElement | null>,
  open: boolean,
  opts: UseFloatingOptions = {},
): void {
  const { side, align, gap, margin, sheet = false, menu = true } = opts;
  const awayRef = useRef(opts.onAway);
  awayRef.current = opts.onAway;
  useLayoutEffect(() => {
    const el = panel.current;
    if (!open || !el) return;
    const anchorEl = () => (typeof anchor === 'function' ? anchor() : anchor.current);
    el.dataset.floating = 'open';
    raise(el);
    let frame = 0;
    // Set when the page scrolled since the last place: the anchor may have gone out of sight.
    let scrolled = false;
    const place = () => {
      frame = 0;
      const a = anchorEl();
      if (!el.isConnected) return;
      const sheetNow = sheet && narrow();
      // Its anchor went away (removed, hidden, or scrolled out of sight): it closes, never floats free.
      // A sheet does not hang from its anchor: it stays.
      if (!a || (!sheetNow && (!a.isConnected || collapsed(a, el) || (scrolled && !anchorShown(a, el))))) {
        scrolled = false;
        awayRef.current?.();
        return;
      }
      scrolled = false;
      if (sheetNow) {
        clearPlacement(el);
        el.dataset.sheet = '';
        return;
      }
      delete el.dataset.sheet;
      // Measured at its own size, not the room the last place left it; its own scroll kept (clearing
      // the room for a moment would put a squeezed list back at its top).
      const top = el.scrollTop;
      el.style.maxHeight = '';
      el.style.maxWidth = '';
      const r = a.getBoundingClientRect();
      // A menu never covers the app's header (`data-float-edge`), unless it opens from it.
      const edge = menu ? document.querySelector<HTMLElement>('[data-float-edge]') : null;
      const edgeTop = edge && !edge.contains(a) ? Math.max(0, edge.getBoundingClientRect().bottom) : 0;
      const p = placeFloating(
        { top: r.top, left: r.left, width: r.width, height: r.height },
        { width: el.offsetWidth, height: el.offsetHeight },
        { width: window.innerWidth, height: window.innerHeight },
        { side, align, gap, margin, edgeTop },
      );
      applyPlacement(el, p);
      if (top) el.scrollTop = top;
    };
    const later = () => {
      if (!frame) frame = requestAnimationFrame(place);
    };
    // A scroll inside the piece itself (its own list) moves nothing around it.
    const onScroll = (e: Event) => {
      if (e.target instanceof Node && el.contains(e.target)) return;
      scrolled = true;
      later();
    };
    place();
    window.addEventListener('resize', later);
    document.addEventListener('scroll', onScroll, true);
    const RO = typeof ResizeObserver === 'function' ? ResizeObserver : null;
    const ro = RO ? new RO(later) : null;
    ro?.observe(el);
    const a = anchorEl();
    if (a) ro?.observe(a);
    if (menu) menusChanged(1);
    return () => {
      if (frame) cancelAnimationFrame(frame);
      window.removeEventListener('resize', later);
      document.removeEventListener('scroll', onScroll, true);
      ro?.disconnect();
      if (menu) menusChanged(-1);
      delete el.dataset.floating;
      lower(el);
    };
  }, [open, side, align, gap, margin, sheet, menu]);
}
