import { crc32, deflateSync } from 'node:zlib';
import { B, bDistance, tileColour, tileDistance, TILE, type Point } from '../shared/mark.ts';

/**
 * Battuta's application icon (spec 4): its mark (src/shared/mark.ts, the same figure as the rail's),
 * a rounded square with a gradient to the accent and Inter ExtraBold's capital B in white. Drawn here,
 * in code, so the repository holds no binary image and every size comes out sharp. Three shapes:
 * - any: the rounded tile with transparent corners, for desktop docks and the browser tab;
 * - maskable: the tile's gradient over the whole square, the B well inside the central safe circle
 *   (Android crops it);
 * - full: the same, for iOS's home screen (apple-touch-icon), which rounds it itself;
 * - tab: the browser tab's own small icon (favicon): the rounded tile to the edges and the B larger,
 *   so that at 16 px it is still a B. The gradient grows with the B, so what lies behind the B is
 *   the same as on the other icons, with the same contrast.
 */
export type IconShape = 'any' | 'maskable' | 'full' | 'tab';

/** The share of the icon's side the tile takes: inset 6.25 % on a desktop icon, the whole square otherwise. */
const TILE_SHARE: Record<IconShape, number> = { any: 0.875, maskable: 1, full: 1, tab: 1 };
/** How much larger the B and its gradient are drawn than on the tile: on the tab, 0.56 of the icon high. */
const ZOOM: Record<IconShape, number> = { any: 1, maskable: 1, full: 1, tab: 1.35 };

/**
 * Where a point of the B (24-unit box) falls on an icon of this size and shape: the tile's centre on
 * the icon's, the B larger by its zoom.
 */
export function iconLayout(size: number, shape: IconShape): { scale: number; toPixel: (p: Point) => Point } {
  const scale = (TILE_SHARE[shape] * size) / TILE.size;
  const zoom = ZOOM[shape];
  return { scale, toPixel: ([x, y]) => [size / 2 + (x - 12) * scale * zoom, size / 2 + (y - 12) * scale * zoom] };
}

const coverage = (signedPixels: number) => Math.max(0, Math.min(1, 0.5 - signedPixels));

function chunk(type: string, data: Buffer): Buffer {
  const head = Buffer.alloc(8);
  head.writeUInt32BE(data.length, 0);
  head.write(type, 4, 'latin1');
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([head.subarray(4), data])) >>> 0, 0);
  return Buffer.concat([head, data, crc]);
}

function encodePng(size: number, rgba: Buffer): Buffer {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; // bits per channel
  ihdr[9] = 6; // RGBA
  const stride = size * 4;
  const raw = Buffer.alloc((stride + 1) * size);
  for (let y = 0; y < size; y++) rgba.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride);
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw, { level: 9 })), chunk('IEND', Buffer.alloc(0))]);
}

function draw(size: number, shape: IconShape): Buffer {
  const { scale } = iconLayout(size, shape);
  const zoom = ZOOM[shape];
  const rounded = shape === 'any' || shape === 'tab';
  const centre = size / 2;
  const rgba = Buffer.alloc(size * size * 4);
  for (let py = 0; py < size; py++) {
    for (let px = 0; px < size; px++) {
      const ux = 12 + (px + 0.5 - centre) / scale;
      const uy = 12 + (py + 0.5 - centre) / scale;
      const tile = rounded ? coverage(tileDistance(ux, uy) * scale) : 1;
      // The B and its gradient, larger by the zoom: measured where the point falls on the B.
      const vx = 12 + (ux - 12) / zoom;
      const vy = 12 + (uy - 12) / zoom;
      const unit = scale * zoom;
      // Away from the B (more than a pixel outside its box) there is no ink to measure.
      const near = vx > B.box.x0 - 1 / unit && vx < B.box.x1 + 1 / unit && vy > B.box.y0 - 1 / unit && vy < B.box.y1 + 1 / unit;
      const ink = near ? coverage(bDistance(vx, vy) * unit) : 0;
      const colour = tileColour(vx, vy);
      const i = (py * size + px) * 4;
      for (let k = 0; k < 3; k++) rgba[i + k] = Math.round(colour[k]! + (255 - colour[k]!) * ink);
      rgba[i + 3] = Math.round(255 * tile);
    }
  }
  return encodePng(size, rgba);
}

const made = new Map<string, Buffer>();

/** The icon as a PNG, drawn once per size and shape and kept (a few kilobytes each). */
export function appIconPng(size: number, shape: IconShape): Buffer {
  const key = `${size}:${shape}`;
  let png = made.get(key);
  if (!png) { png = draw(size, shape); made.set(key, png); }
  return png;
}
