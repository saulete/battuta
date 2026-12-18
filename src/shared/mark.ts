/**
 * Battuta's mark, the one figure behind the app icon (src/server/app-icon.ts), the browser tab's icon
 * and the rail's mark (web/src/shell/Topbar.tsx): a rounded square with a gradient at 160°, from a
 * light blue to the accent, and a capital B in white in its middle. The B is Inter ExtraBold's own
 * letter, kept here as its outline (no font is loaded): the same path draws the SVG and, flattened,
 * the PNG icons. Everything is in the 24-unit box of the page's icons; the square spans 1..23, a 22-unit tile.
 */
import { APP_COLORS } from './app-colors.ts';

export type Point = [number, number];

/** The tile: 22 units, corners rounded at 6/22 of its side. */
export const TILE = { x: 1, y: 1, size: 22, radius: 6 };
/**
 * The gradient, at 160° as in CSS (0° up, clockwise): light at the top left, the accent at the bottom
 * right. White keeps at least 3:1 everywhere behind the B, the WCAG AA threshold for large bold text
 * and graphics (the B is both); 4.5:1 would leave a gradient that hardly shows.
 */
export const GRADIENT = { angle: 160, from: '#7FA3FB', to: APP_COLORS.accent };

/**
 * The letter B of Inter ExtraBold (weight 800), Inter 4.1 by The Inter Project Authors, under the SIL
 * Open Font License 1.1 (OFL), which lets a letter's outline be used in a logo. Extracted once with
 * fontTools from Inter-ExtraBold.ttf: scaled to 9.2 units high (about 0.42 of the tile), centred on
 * (12, 12) by its bounding box, y pointing down. No font is shipped or loaded: only this outline.
 */
export const B_PATH = 'M8.354 16.6V7.4H12.17Q13.713 7.4 14.501 8.045Q15.288 8.69 15.288 9.734Q15.288 10.524 14.809 11.046Q14.331 11.568 13.578 11.722V11.821Q14.127 11.846 14.599 12.117Q15.072 12.389 15.359 12.877Q15.646 13.365 15.646 14.031Q15.646 14.772 15.272 15.353Q14.899 15.933 14.186 16.267Q13.473 16.6 12.454 16.6ZM10.534 14.84H11.941Q12.676 14.84 13.025 14.559Q13.374 14.278 13.374 13.784Q13.374 13.247 13 12.926Q12.627 12.605 11.985 12.605H10.534ZM10.534 11.191H11.799Q12.349 11.191 12.707 10.919Q13.065 10.648 13.065 10.148Q13.065 9.685 12.732 9.413Q12.398 9.141 11.836 9.141H10.534Z';

/** A path of M, L, H, V, Q, C and Z (as fontTools writes it) as closed polygons, each curve in short lines. */
export function flatten(d: string, steps = 10): Point[][] {
  const tokens = d.match(/[MLHVQCZ]|-?\d*\.?\d+(?:e-?\d+)?/gi) ?? [];
  const contours: Point[][] = [];
  let current: Point[] = [];
  let at: Point = [0, 0];
  let i = 0;
  const num = () => Number(tokens[i++]);
  while (i < tokens.length) {
    const cmd = tokens[i++]!;
    if (cmd === 'M') { if (current.length) contours.push(current); at = [num(), num()]; current = [at]; }
    else if (cmd === 'L') { at = [num(), num()]; current.push(at); }
    else if (cmd === 'H') { at = [num(), at[1]]; current.push(at); }
    else if (cmd === 'V') { at = [at[0], num()]; current.push(at); }
    else if (cmd === 'Q') {
      const c: Point = [num(), num()];
      const end: Point = [num(), num()];
      for (let s = 1; s <= steps; s++) {
        const t = s / steps;
        const u = 1 - t;
        current.push([u * u * at[0] + 2 * u * t * c[0] + t * t * end[0], u * u * at[1] + 2 * u * t * c[1] + t * t * end[1]]);
      }
      at = end;
    } else if (cmd === 'C') {
      const c1: Point = [num(), num()];
      const c2: Point = [num(), num()];
      const end: Point = [num(), num()];
      for (let s = 1; s <= steps; s++) {
        const t = s / steps;
        const u = 1 - t;
        current.push([u * u * u * at[0] + 3 * u * u * t * c1[0] + 3 * u * t * t * c2[0] + t * t * t * end[0], u * u * u * at[1] + 3 * u * u * t * c1[1] + 3 * u * t * t * c2[1] + t * t * t * end[1]]);
      }
      at = end;
    } else if (cmd === 'Z') { if (current.length) contours.push(current); current = []; }
    else throw new Error(`unexpected path command ${cmd}`);
  }
  if (current.length) contours.push(current);
  return contours;
}

/** The B drawn by the mark: its path, its outline as polygons, and its bounding box. */
export const B = (() => {
  const path = B_PATH;
  const contours = flatten(path);
  const all = contours.flat();
  const box = { x0: Math.min(...all.map((p) => p[0])), y0: Math.min(...all.map((p) => p[1])), x1: Math.max(...all.map((p) => p[0])), y1: Math.max(...all.map((p) => p[1])) };
  return { path, contours, box };
})();

/** Signed distance to the B (negative inside), in units of the 24-unit box; filled by the nonzero rule. */
export function bDistance(x: number, y: number): number {
  let d = Infinity;
  let winding = 0;
  for (const contour of B.contours) {
    for (let i = 0, j = contour.length - 1; i < contour.length; j = i++) {
      const [ax, ay] = contour[j]!;
      const [bx, by] = contour[i]!;
      const ex = bx - ax;
      const ey = by - ay;
      const t = Math.max(0, Math.min(1, ((x - ax) * ex + (y - ay) * ey) / (ex * ex + ey * ey || 1)));
      d = Math.min(d, Math.hypot(x - ax - ex * t, y - ay - ey * t));
      const side = ex * (y - ay) - ey * (x - ax);
      if (ay <= y && by > y && side > 0) winding++;
      else if (ay > y && by <= y && side < 0) winding--;
    }
  }
  return winding !== 0 ? -d : d;
}

/** Signed distance to the tile, rounded square (negative inside). */
export function tileDistance(x: number, y: number): number {
  const c = TILE.x + TILE.size / 2;
  const h = TILE.size / 2;
  const qx = Math.abs(x - c) - (h - TILE.radius);
  const qy = Math.abs(y - c) - (h - TILE.radius);
  return Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - TILE.radius;
}

/** The gradient's line across the tile, as CSS draws it: through the centre, long enough to reach the corners. */
const RAD = (GRADIENT.angle * Math.PI) / 180;
const DIR: Point = [Math.sin(RAD), -Math.cos(RAD)];
const HALF = (TILE.size * (Math.abs(DIR[0]) + Math.abs(DIR[1]))) / 2;
export const GRADIENT_LINE: { start: Point; end: Point } = {
  start: [12 - DIR[0] * HALF, 12 - DIR[1] * HALF],
  end: [12 + DIR[0] * HALF, 12 + DIR[1] * HALF],
};

const rgb = (hex: string): [number, number, number] => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)) as [number, number, number];
const FROM = rgb(GRADIENT.from);
const TO = rgb(GRADIENT.to);

/** The tile's colour at a point of the 24-unit box (sRGB, 0..255). */
export function tileColour(x: number, y: number): [number, number, number] {
  const t = Math.max(0, Math.min(1, ((x - 12) * DIR[0] + (y - 12) * DIR[1]) / (2 * HALF) + 0.5));
  return [0, 1, 2].map((k) => FROM[k]! + (TO[k]! - FROM[k]!) * t) as [number, number, number];
}

const n = (v: number) => String(Math.round(v * 1000) / 1000);
/** The mark for an SVG of the page's 24-unit icons. */
export const MARK_SVG = {
  tile: { x: n(TILE.x), y: n(TILE.y), size: n(TILE.size), radius: n(TILE.radius) },
  gradient: { x1: n(GRADIENT_LINE.start[0]), y1: n(GRADIENT_LINE.start[1]), x2: n(GRADIENT_LINE.end[0]), y2: n(GRADIENT_LINE.end[1]), from: GRADIENT.from, to: GRADIENT.to },
  b: B.path,
};
