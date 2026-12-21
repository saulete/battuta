import { createHash } from 'node:crypto';

/**
 * The closed box a page is drawn in (spec 6, «Páginas»): one HTML document with the page engine and
 * Battuta's styles inside it, and no data. Battuta's page loads it in an
 * `<iframe sandbox="allow-scripts">` without `allow-same-origin`, so it has an origin of its own and
 * cannot reach Battuta, its session or its storage; then it hands it the page by `postMessage`. The
 * same document with the page's data written into it is the file a person downloads: it opens from
 * the disk with no network.
 *
 * Its policy lets run only its own script (by its hash), loads nothing (`default-src 'none'`, fonts
 * and pictures only as `data:`) and connects nowhere. Served by Battuta, the response adds the
 * sandbox itself, so the box stays closed even if opened on its own in a tab.
 */

/** The element the engine draws in, and the one a downloaded file carries its page in. */
export const PAGE_ROOT = '<div id="page-root"></div>';

const hash = (text: string) => `'sha256-${createHash('sha256').update(text, 'utf8').digest('base64')}'`;

/** What the document itself allows: written in it, so a downloaded copy keeps it. */
const policy = (script: string) =>
  `default-src 'none'; script-src ${hash(script)}; style-src 'unsafe-inline'; img-src data:; font-src data:; connect-src 'none'; form-action 'none'; base-uri 'none'; object-src 'none'; frame-src 'none'`;

/** Code and styles written inside the document never close their own tag or open an HTML comment. */
const inline = (text: string, tag: 'script' | 'style') => text.replace(new RegExp(`</(${tag})`, 'gi'), '<\\/$1').replace(/<!--/g, '<\\!--');

export interface PageFrame {
  html: string;
  /** The header policy of the served box: the document's own, the sandbox, and who may frame it. */
  csp: string;
}

/**
 * The box from the page's built files, as the route serves it and an app's kit makes files with it;
 * null when the page was never built. `script` rewrites the engine first (its policy then allows the
 * rewritten one).
 */
export async function builtFrame(assets: (name: string) => Promise<{ body: Buffer } | null | undefined>, script?: (js: string) => string): Promise<PageFrame | null> {
  const [js, css] = await Promise.all([assets('page-engine.js'), assets('page-engine.css')]);
  if (!js || !css) return null;
  const code = js.body.toString('utf8');
  return pageFrame(script ? script(code) : code, css.body.toString('utf8'));
}

/**
 * The engine's texts without the product's name, for a file that leaves without its mark: each
 * «Battuta» (the word as people read it, never an id like `battuta-page-data`) becomes `word`, with a
 * capital where a text or a sentence starts. The engine names it only in its texts.
 */
export function unbranded(js: string, word: string): string {
  const safe = word.replace(/["'`\\$<>]/g, '');
  const capital = safe.charAt(0).toUpperCase() + safe.slice(1);
  return js.replace(/\bBattuta\b/g, (_m, at: number) => (/(^|["'`]|[.!?]\s+|\\n)$/.test(js.slice(Math.max(0, at - 4), at)) ? capital : safe));
}

/** The box, from the engine's built script and styles (`web/dist/page-engine.*`). */
export function pageFrame(js: string, css: string): PageFrame {
  const script = inline(js, 'script');
  const own = policy(script);
  const html = [
    '<!doctype html>',
    '<html lang="es" data-skin="warm">',
    '<head>',
    '<meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    `<meta http-equiv="Content-Security-Policy" content="${own}">`,
    '<meta name="referrer" content="no-referrer">',
    '<title>Battuta</title>',
    `<style>${inline(css, 'style')}</style>`,
    '</head>',
    '<body>',
    PAGE_ROOT,
    `<script>${script}</script>`,
    '</body>',
    '</html>',
    '',
  ].join('\n');
  return { html, csp: `${own}; sandbox allow-scripts allow-popups allow-popups-to-escape-sandbox; frame-ancestors 'self'` };
}
