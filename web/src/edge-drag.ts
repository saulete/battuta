/**
 * Dragging an edge by its handle (spec 6), with pointer capture: the handle takes
 * the pointer, so its moves and its end come to it. When the panel folds, or leaves the page, the
 * capture ends by itself and the drag goes with it: no listener is left on the window, and no move
 * can size what is no longer on screen.
 *
 * `onUp` hears the pointer let go (what was asked is saved); `onCancel` hears the browser take the
 * pointer (what was saved comes back). A capture lost because the handle left the page only cleans up.
 */
export function startEdgeDrag(e: PointerEvent, o: {
  onMove: (ev: PointerEvent) => void;
  onUp: (ev: PointerEvent) => void;
  onCancel: () => void;
}): void {
  const handle = e.currentTarget as Element | null;
  if (!handle) return;
  let done = false;
  const release = (): boolean => {
    if (done) return false;
    done = true;
    handle.removeEventListener('pointermove', move);
    handle.removeEventListener('pointerup', up);
    handle.removeEventListener('pointercancel', cancel);
    handle.removeEventListener('lostpointercapture', lost);
    // The browser's own release comes after `pointerup`; this one is for the rest.
    if (handle.hasPointerCapture?.(e.pointerId)) handle.releasePointerCapture?.(e.pointerId);
    return true;
  };
  const move = (ev: Event) => { if (!done) o.onMove(ev as PointerEvent); };
  const up = (ev: Event) => { if (release()) o.onUp(ev as PointerEvent); };
  const cancel = () => { if (release()) o.onCancel(); };
  // Lost by itself: the browser took the pointer (a touch scroll, say) or the handle is gone with the
  // panel. In the page, it is a cancelled gesture; out of it, there is nothing to put back.
  const lost = () => { if (handle.isConnected) cancel(); else release(); };
  handle.addEventListener('pointermove', move);
  handle.addEventListener('pointerup', up);
  handle.addEventListener('pointercancel', cancel);
  handle.addEventListener('lostpointercapture', lost);
  // Not everywhere has it (a plain mouse event in the tests, and older engines): without capture, the
  // handle's own listeners still hear what starts on it. A pointer the page no longer has is not an
  // error here either.
  try { handle.setPointerCapture?.(e.pointerId); } catch { /* the handle's own listeners still work */ }
}
