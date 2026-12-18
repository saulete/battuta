/**
 * The rail's width (spec 6). The drag keeps it between RAIL_MIN and RAIL_MAX; a narrow window
 * draws it narrower still (app.css), without touching the width saved in ui.json.
 */
export const RAIL_MIN = 180;
export const RAIL_MAX = 640;
/** Less than this, the pointer only shook: a click on the edge, not a drag. */
const CLICK_PX = 3;

/** The width a drag asks for: from where it started, by how far it went, within the bounds. */
export const railWanted = (start: number, dx: number) => Math.max(RAIL_MIN, Math.min(RAIL_MAX, Math.round(start + dx)));

/**
 * The width a drag of the rail's edge saves, or null to keep the saved one. `start` is the width
 * drawn when the drag began and `shown` the one drawn at its end. When the window's cap held the
 * rail back, the user asked for at least what they dragged to: the saved width never shrinks to the
 * cap, so a wide window gets the wide rail back. Narrower, it saves what is drawn.
 */
export function railSaved(o: { saved: number; start: number; dx: number; shown: number }): number | null {
  if (Math.abs(o.dx) < CLICK_PX) return null;
  const wanted = railWanted(o.start, o.dx);
  // One pixel of slack: a zoomed page draws fractions, and `shown` comes rounded.
  const next = wanted > o.shown + 1 ? Math.max(o.saved, wanted) : wanted;
  return next === o.saved ? null : next;
}
