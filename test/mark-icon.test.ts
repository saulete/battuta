import { test } from 'node:test';
import assert from 'node:assert/strict';
import { decodePng } from './png.ts';

const { TILE, GRADIENT, B_PATH, B, bDistance, tileColour, flatten } = await import('../src/shared/mark.ts');
const { appIconPng, iconLayout } = await import('../src/server/app-icon.ts');
const { APP_COLORS } = await import('../src/shared/app-colors.ts');

type Pt = [number, number];
const WHITE = [255, 255, 255];
const luminance = ([r, g, b]: number[]) => {
  const f = (c: number) => { c /= 255; return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; };
  return 0.2126 * f(r!) + 0.7152 * f(g!) + 0.0722 * f(b!);
};
const whiteOn = (c: number[]) => 1.05 / (luminance(c) + 0.05);
const hex = (c: string) => [1, 3, 5].map((i) => parseInt(c.slice(i, i + 2), 16));
const box = B.box;
/** Points of the B: its stem, and the middle of each counter, the inner outlines (the tile shows through). */
const STEM: Pt = [box.x0 + 1.0, 12];
const HOLES: Pt[] = B.contours.slice(1).map((c) => {
  const xs = c.map((p) => p[0]);
  const ys = c.map((p) => p[1]);
  return [(Math.min(...xs) + Math.max(...xs)) / 2, (Math.min(...ys) + Math.max(...ys)) / 2];
});

test('the mark is a rounded square with a 160° gradient to the accent and Inter ExtraBold\'s capital B in the middle', () => {
  assert.equal(TILE.size, 22);
  assert.ok(Math.abs(TILE.radius / TILE.size - 6 / 22) < 1e-9, 'corners rounded at 6/22 of the side');
  assert.equal(GRADIENT.angle, 160);
  assert.equal(GRADIENT.to, APP_COLORS.accent);
  // Light at the top left, the accent at the bottom right.
  assert.ok(luminance(tileColour(TILE.x, TILE.y)) > luminance(tileColour(TILE.x + TILE.size, TILE.y + TILE.size)));
  assert.deepEqual(tileColour(TILE.x + TILE.size, TILE.y + TILE.size).map(Math.round), hex(APP_COLORS.accent));
  // The B: Inter ExtraBold's own outline; centred, about 0.42 of the tile high, heavy, two counters.
  assert.equal(B.path, B_PATH);
  assert.equal(B.contours.length, 3, 'one outline and two counters');
  assert.ok(Math.abs((box.x0 + box.x1) / 2 - 12) < 1e-9 && Math.abs((box.y0 + box.y1) / 2 - 12) < 1e-9, 'centred');
  const height = (box.y1 - box.y0) / TILE.size;
  assert.ok(height > 0.38 && height < 0.46, `cap height ${height.toFixed(2)} of the tile`);
  assert.ok(bDistance(...STEM) < -0.8, 'a heavy stem');
  for (const hole of HOLES) assert.ok(bDistance(...hole) > 0, 'its counters are open');
});

// WCAG AA asks 3:1 of large bold text and of graphics; the B is both, at every size it is drawn.
test('white on the tile keeps 3:1 everywhere behind the B', () => {
  let worst = Infinity;
  for (let x = box.x0 - 0.5; x <= box.x1 + 0.5; x += 0.1) for (let y = box.y0 - 0.5; y <= box.y1 + 0.5; y += 0.1) worst = Math.min(worst, whiteOn(tileColour(x, y)));
  assert.ok(worst >= 3, `worst ${worst.toFixed(2)}`);
});

test('every icon draws that figure: the B white, its counters and the rest the tile\'s gradient', () => {
  for (const [size, shape] of [[512, 'any'], [192, 'any'], [512, 'maskable'], [180, 'full'], [32, 'tab']] as const) {
    const png = decodePng(appIconPng(size, shape));
    const { toPixel } = iconLayout(size, shape);
    const at = (p: Pt) => { const [x, y] = toPixel(p); return png.px(Math.floor(x), Math.floor(y)); };
    const what = `${size} ${shape}`;
    assert.deepEqual(at(STEM).slice(0, 3), WHITE, `${what}: the B's stem`);
    for (const hole of HOLES) {
      const c = at(hole);
      assert.ok(Math.abs(c[0] - tileColour(...hole)[0]) <= 2 && Math.abs(c[2] - tileColour(...hole)[2]) <= 2, `${what}: a counter shows the tile (${c.join(',')})`);
    }
    // The tile's own colours, light near the top left and the accent near the bottom right.
    const near = at([TILE.x + 4, TILE.y + 4]);
    const far = at([TILE.x + TILE.size - 4, TILE.y + TILE.size - 4]);
    assert.ok(luminance(near) > luminance(far), `${what}: the gradient`);
    if (shape === 'any' || shape === 'tab') assert.equal(png.px(1, 1)[3], 0, `${what}: transparent outside the rounded tile`);
    else assert.equal(png.px(0, 0)[3], 255, `${what}: the whole square filled`);
  }
});

test('the B stays inside the maskable icon\'s safe circle, and fills the icon as on the landing', () => {
  const size = 512;
  for (const shape of ['maskable', 'full', 'any'] as const) {
    const png = decodePng(appIconPng(size, shape));
    let far = 0;
    let top = size;
    let bottom = 0;
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        const [r, g, b] = png.px(x, y);
        if (r < 250 || g < 250 || b < 250) continue;
        far = Math.max(far, Math.hypot(x + 0.5 - size / 2, y + 0.5 - size / 2));
        top = Math.min(top, y);
        bottom = Math.max(bottom, y);
      }
    }
    // Android crops a maskable icon to a circle of 80 % of its side: 40 % from the centre.
    assert.ok(far <= size * 0.4, `${shape} reaches ${(far / size).toFixed(3)} of the side`);
    const height = (bottom - top) / size;
    assert.ok(height >= 0.33 && height <= 0.48, `${shape}: the B is ${height.toFixed(3)} of the icon high`);
  }
});

test('the letter is a real outline of the right size, its curves read into short lines', () => {
  const ys = B.contours.flat().map((p) => p[1]);
  assert.ok(Math.abs(Math.max(...ys) - Math.min(...ys) - 9.2) < 0.01, '9.2 units high');
  // The path's curves are flattened into short lines that keep to the letter.
  assert.deepEqual(flatten('M0 0H2V2Q0 2 0 0Z')[0]!.slice(0, 3), [[0, 0], [2, 0], [2, 2]]);
});

/** The share of a PNG's height that is white: the B's height on the icon. */
function bHeight(png: ReturnType<typeof decodePng>): number {
  let top = png.height;
  let bottom = 0;
  for (let y = 0; y < png.height; y++) for (let x = 0; x < png.width; x++) {
    const [r, g, b] = png.px(x, y);
    if (r >= 250 && g >= 250 && b >= 250) { top = Math.min(top, y); bottom = Math.max(bottom, y + 1); }
  }
  return (bottom - top) / png.height;
}

test('the tab gets its own 32 px icon: the tile to the edges and a bigger B, the background behind it as on the others', () => {
  const tab = decodePng(appIconPng(32, 'tab'));
  assert.equal(tab.width, 32);
  const share = bHeight(tab);
  assert.ok(share >= 0.5, `the B is ${share.toFixed(2)} of the tab icon high`);
  assert.ok(share > bHeight(decodePng(appIconPng(192, 'any'))) + 0.1, 'bigger than on the desktop icon');
  // The gradient is drawn with the B, so what lies behind the B keeps the same 3:1.
  const { toPixel } = iconLayout(32, 'tab');
  for (const p of [[box.x0 - 0.3, box.y0 - 0.3], [box.x1 + 0.3, box.y0 - 0.3], [box.x0 - 0.3, box.y1 + 0.3]] as Pt[]) {
    const [x, y] = toPixel(p);
    assert.ok(whiteOn(tab.px(Math.floor(x), Math.floor(y))) >= 2.95, `beside the B at ${p.map((v) => v.toFixed(1))}`);
  }
});
