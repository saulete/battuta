import { MARK_SVG, TILE } from '../../src/shared/mark.ts';
import { sanitizeBrandSvg } from './brand-logo.ts';

/**
 * The browser tab's icon follows the style (warm, corp, terra) and the mode: the tile in
 * `--brand-accent` and the B in `--brand-accent-ink`, as the top bar's mark, drawn in a canvas from
 * the same outline (src/shared/mark.ts) as the server's tab icon: the tile to the edges and the B
 * larger, so it reads at 16 px. A brand's own logo takes the B's place, drawn through an image from
 * its sanitized SVG and never put in the page. When anything fails (no canvas, a logo that does not
 * load, a canvas the browser will not read), the server's own icon stays; a brand's logo that fails
 * never turns into Battuta's B drawn in the style.
 */

const SIZE = 32;
/** The B on the tab: 0.56 of the icon high, as the server draws it (src/server/app-icon.ts). */
const B_GROW = (0.56 * 24) / 9.2;

export interface FaviconDeps {
  colors: () => { accent: string; ink: string } | null;
  canvas: () => HTMLCanvasElement;
  image: () => HTMLImageElement;
  path: (d: string) => Path2D;
}

const defaults = (doc: Document): FaviconDeps => ({
  colors: () => {
    const css = getComputedStyle(doc.documentElement);
    const accent = css.getPropertyValue('--brand-accent').trim();
    const ink = css.getPropertyValue('--brand-accent-ink').trim();
    return accent && ink ? { accent, ink } : null;
  },
  canvas: () => doc.createElement('canvas'),
  image: () => new Image(),
  path: (d) => new Path2D(d),
});

function roundedTile(ctx: CanvasRenderingContext2D, size: number): void {
  const r = (TILE.radius / TILE.size) * size;
  ctx.beginPath();
  ctx.moveTo(r, 0);
  ctx.arcTo(size, 0, size, size, r);
  ctx.arcTo(size, size, 0, size, r);
  ctx.arcTo(0, size, 0, 0, r);
  ctx.arcTo(0, 0, size, 0, r);
  ctx.closePath();
}

/** The brand's logo alone, or the tile with the B in the style's colours; the canvas as a PNG, or null. */
function draw(deps: FaviconDeps, colors: { accent: string; ink: string } | null, logo: HTMLImageElement | null): string | null {
  if (!logo && !colors) return null;
  const canvas = deps.canvas();
  canvas.width = SIZE;
  canvas.height = SIZE;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  if (logo) {
    // The brand's own colours: its logo alone, as the top bar shows it.
    ctx.drawImage(logo, 0, 0, SIZE, SIZE);
  } else if (colors) {
    roundedTile(ctx, SIZE);
    ctx.fillStyle = colors.accent;
    ctx.fill();
    ctx.save();
    ctx.translate(SIZE / 2, SIZE / 2);
    ctx.scale((SIZE / 24) * B_GROW, (SIZE / 24) * B_GROW);
    ctx.translate(-12, -12);
    ctx.fillStyle = colors.ink;
    ctx.fill(deps.path(MARK_SVG.b));
    ctx.restore();
  }
  try {
    return canvas.toDataURL('image/png');
  } catch {
    return null;
  }
}

/**
 * The sanitized logo as an SVG image can take it: the page shows it inline, where neither its
 * namespace nor a size is needed, but as an image it must say both (Firefox draws no SVG of no
 * size), and `currentColor` takes the ink, as in the top bar. Read in a document of its own, never
 * the page's.
 */
function asImageSvg(clean: string, ink: string | undefined): string | null {
  const svg = new DOMParser().parseFromString(clean, 'text/html').querySelector('svg');
  if (!svg) return null;
  svg.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
  svg.setAttribute('width', String(SIZE));
  svg.setAttribute('height', String(SIZE));
  if (ink) svg.setAttribute('color', ink);
  return svg.outerHTML;
}

function loadLogo(deps: FaviconDeps, svg: string): Promise<HTMLImageElement | null> {
  const clean = sanitizeBrandSvg(svg);
  const ready = clean ? asImageSvg(clean, deps.colors()?.ink) : null;
  if (!ready) return Promise.resolve(null);
  return new Promise((resolve) => {
    const img = deps.image();
    img.onload = () => resolve(img);
    img.onerror = () => resolve(null);
    img.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(ready)}`;
  });
}

let asked = 0;
/** What the icon on the tab was drawn from: the same again draws nothing (the page's state changes often). */
let drawnFrom: string | null = null;

/** Draws the tab's icon for the style on the page now (and the brand's logo, if any). */
export async function refreshFavicon(doc: Document, logoSvg: string | undefined, deps: FaviconDeps = defaults(doc)): Promise<void> {
  const link = doc.querySelector<HTMLLinkElement>('link[rel="icon"]');
  if (!link) return;
  // The server's own icon, kept to go back to.
  link.dataset.server ??= link.getAttribute('href') ?? '';
  const colors = deps.colors();
  const from = `${logoSvg ?? ''}|${colors?.accent ?? ''}|${colors?.ink ?? ''}`;
  if (from === drawnFrom && link.getAttribute('href') !== link.dataset.server) return;
  const mine = ++asked;
  let href: string | null = null;
  try {
    if (logoSvg) {
      // Only the logo: if it does not load, the server's icon, never the B.
      const logo = await loadLogo(deps, logoSvg);
      href = logo ? draw(deps, null, logo) : null;
    } else {
      href = draw(deps, colors, null);
    }
  } catch {
    href = null;
  }
  // A later call (another style meanwhile) wins.
  if (mine !== asked) return;
  link.setAttribute('href', href ?? link.dataset.server);
  if (href) link.setAttribute('type', 'image/png');
  drawnFrom = href ? from : null;
}

/** The system's light or dark, for a page in «Sistema»: the icon follows it too. */
export function followSystemScheme(win: Window, again: () => void): void {
  win.matchMedia?.('(prefers-color-scheme: dark)').addEventListener?.('change', again);
}
