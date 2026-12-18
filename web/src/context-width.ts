/**
 * The context panel's width (spec 6). The drag keeps it between CONTEXT_MIN and CONTEXT_MAX; a
 * narrow window draws it narrower still (app.css), without touching the width saved in ui.json.
 * Same rule as the rail's (rail-width.ts), on the panel's left edge: dragging left widens it.
 */
export const CONTEXT_MIN = 240;
export const CONTEXT_MAX = 480;
export const CONTEXT_DEFAULT = 280;
/** The button that opens a folded panel (session.css): it takes that much room in the row too. */
export const CONTEXT_UNFOLD = 24;
/** Less than this, the pointer only shook: a click on the edge, not a drag. */
const CLICK_PX = 3;

/** The width a drag asks for: from where it started, by how far it went the other way (dx < 0 widens). */
export const contextWanted = (start: number, dx: number) => Math.max(CONTEXT_MIN, Math.min(CONTEXT_MAX, Math.round(start - dx)));

/**
 * The width a drag of the panel's edge saves, or null to keep the saved one. `start` is the width
 * drawn when the drag began and `shown` the one drawn at its end. When the window's cap held the
 * panel back, the user asked for at least what they dragged to: the saved width never shrinks to
 * the cap, so a wide window gets the wide panel back (as the rail does).
 */
export function contextSaved(o: { saved: number; start: number; dx: number; shown: number }): number | null {
  if (Math.abs(o.dx) < CLICK_PX) return null;
  const wanted = contextWanted(o.start, o.dx);
  // One pixel of slack: a zoomed page draws fractions, and `shown` comes rounded.
  const next = wanted > o.shown + 1 ? Math.max(o.saved, wanted) : wanted;
  return next === o.saved ? null : next;
}
