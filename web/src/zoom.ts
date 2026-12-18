/**
 * How a picture seen in large is placed: `scale` 1 is fitted to the screen, and `x`/`y`
 * move it from the centre, in screen pixels. Pure, so the wheel, the click and the pinch share it.
 */
export interface View { scale: number; x: number; y: number }
type Size = { w: number; h: number };

export const FIT: View = { scale: 1, x: 0, y: 0 };
export const MAX_SCALE = 8;
/** What a click on a fitted picture zooms to. */
export const CLICK_SCALE = 2.5;

/**
 * The view scaled to `scale` (kept between fitted and MAX_SCALE) with the picture's point under
 * `at` staying under it. `at` and `centre` are screen points; the picture is drawn centred on
 * `centre`, moved by x/y and scaled from its middle. Back to fitted, it is centred again.
 */
export function zoomTo(v: View, scale: number, at: { x: number; y: number }, centre: { x: number; y: number }): View {
  const s = Math.min(MAX_SCALE, Math.max(1, scale));
  if (s === 1) return FIT;
  // The picture's own point under `at`, from its middle, before and after.
  const ux = (at.x - centre.x - v.x) / v.scale;
  const uy = (at.y - centre.y - v.y) / v.scale;
  return { scale: s, x: at.x - centre.x - s * ux, y: at.y - centre.y - s * uy };
}

/** The wheel: one notch (about 100) zooms by about a fifth, up or down. */
export const wheelScale = (scale: number, deltaY: number): number => scale * Math.exp(-deltaY * 0.002);

/** Moved by a drag, only while zoomed in (fitted, it stays centred). */
export const panBy = (v: View, dx: number, dy: number): View => (v.scale === 1 ? v : { ...v, x: v.x + dx, y: v.y + dy });

/**
 * Kept on the screen: a picture wider (or taller) than the area moves only until its edge reaches
 * the area's; one that fits that way stays centred. `fitted` is the picture's size at scale 1.
 */
export function keepInside(v: View, fitted: Size, area: Size): View {
  if (v.scale === 1) return FIT;
  const mx = Math.max(0, (fitted.w * v.scale - area.w) / 2);
  const my = Math.max(0, (fitted.h * v.scale - area.h) / 2);
  return { scale: v.scale, x: Math.min(mx, Math.max(-mx, v.x)), y: Math.min(my, Math.max(-my, v.y)) };
}
