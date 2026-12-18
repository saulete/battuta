import { test } from 'node:test';
import assert from 'node:assert/strict';
import './web-dom.ts';

/**
 * The browser tab's icon follows the style: the tile in the accent, the B in its ink, drawn in a
 * canvas from the same outline as the page's mark. A brand's own logo takes the B's place: drawn
 * through an image (never put in the page), and when anything fails the server's icon stays; it
 * never falls back to Battuta's B. jsdom draws nothing, so a stand-in canvas says what was drawn.
 */
const { refreshFavicon } = await import('../web/src/favicon.ts');

interface Drawn { fills: string[]; paths: number; images: number }
function fakeCanvas(drawn: Drawn, broken = false) {
  return () => {
    const ctx = {
      fillStyle: '',
      beginPath() {}, moveTo() {}, arcTo() {}, closePath() {}, save() {}, restore() {}, translate() {}, scale() {}, clearRect() {},
      fill(p?: unknown) { drawn.fills.push(this.fillStyle); if (p) drawn.paths++; },
      drawImage() { drawn.images++; },
    };
    return {
      width: 0, height: 0,
      getContext: () => (broken ? null : ctx),
      toDataURL: () => `data:image/png;base64,${drawn.fills.join('|')}|${drawn.images}`,
    } as unknown as HTMLCanvasElement;
  };
}
const sources: string[] = [];
function fakeImage(ok: boolean) {
  return () => {
    const img = { onload: null as null | (() => void), onerror: null as null | (() => void), set src(v: string) { sources.push(v); queueMicrotask(() => (ok ? img.onload?.() : img.onerror?.())); } };
    return img as unknown as HTMLImageElement;
  };
}
function page() {
  document.head.innerHTML = '<link rel="icon" href="/favicon-32.png" sizes="32x32" type="image/png">';
  return () => document.querySelector<HTMLLinkElement>('link[rel="icon"]')!.getAttribute('href');
}
const deps = (drawn: Drawn, colors: { accent: string; ink: string } | null, o: { broken?: boolean; imageOk?: boolean } = {}) => ({
  colors: () => colors,
  canvas: fakeCanvas(drawn, o.broken),
  image: fakeImage(o.imageOk ?? true),
  path: () => ({}) as Path2D,
});

test('the tile in the accent and the B in its ink; another style, another icon', async () => {
  const href = page();
  const warm: Drawn = { fills: [], paths: 0, images: 0 };
  await refreshFavicon(document, undefined, deps(warm, { accent: '#276254', ink: '#ffffff' }));
  assert.deepEqual(warm.fills, ['#276254', '#ffffff']);
  assert.equal(warm.paths, 1, 'the B, from its outline');
  const first = href();
  assert.match(first ?? '', /^data:image\/png/);
  const terra: Drawn = { fills: [], paths: 0, images: 0 };
  await refreshFavicon(document, undefined, deps(terra, { accent: '#9e432c', ink: '#ffffff' }));
  assert.notEqual(href(), first, 'terra draws its own');
});

test('with a brand\'s logo: the logo through an image, no B', async () => {
  const href = page();
  const drawn: Drawn = { fills: [], paths: 0, images: 0 };
  await refreshFavicon(document, '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><circle cx="5" cy="5" r="4"/></svg>', deps(drawn, { accent: '#276254', ink: '#ffffff' }));
  assert.equal(drawn.paths, 0, 'no B');
  assert.equal(drawn.images, 1, 'the logo, drawn');
  assert.match(href() ?? '', /^data:image\/png/);
  assert.equal(document.body.querySelector('svg circle'), null, 'never put in the page');
});

test('a logo written without its namespace or size still draws as an image, in the ink for currentColor', async () => {
  page();
  sources.length = 0;
  const drawn: Drawn = { fills: [], paths: 0, images: 0 };
  await refreshFavicon(document, '<svg viewBox="0 0 24 24"><path d="M2 2h20v20H2z" fill="currentColor"/></svg>', deps(drawn, { accent: '#276254', ink: '#1a1a1a' }));
  const svg = decodeURIComponent(sources.at(-1)!.replace(/^data:image\/svg\+xml;charset=utf-8,/, ''));
  assert.match(svg, /^<svg[^>]* xmlns="http:\/\/www\.w3\.org\/2000\/svg"/, 'an SVG image needs its namespace');
  assert.match(svg, /^<svg[^>]* width="32"[^>]* height="32"/, 'and a size of its own (Firefox)');
  assert.match(svg, /^<svg[^>]* color="#1a1a1a"/, 'currentColor in the ink, as in the top bar');
});

test('anything failing leaves the server\'s icon: a logo that does not load, no canvas, no colours', async () => {
  const href = page();
  await refreshFavicon(document, '<svg xmlns="http://www.w3.org/2000/svg"/>', deps({ fills: [], paths: 0, images: 0 }, { accent: '#276254', ink: '#ffffff' }, { imageOk: false }));
  assert.equal(href(), '/favicon-32.png', 'a logo that fails: not Battuta\'s B');
  await refreshFavicon(document, undefined, deps({ fills: [], paths: 0, images: 0 }, { accent: '#276254', ink: '#ffffff' }, { broken: true }));
  assert.equal(href(), '/favicon-32.png', 'no canvas');
  await refreshFavicon(document, undefined, deps({ fills: [], paths: 0, images: 0 }, null));
  assert.equal(href(), '/favicon-32.png', 'no colours');
});
