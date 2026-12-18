/** Tags of a received message that only paint text and tables: an allowlist, shared by the server
 * sanitizer and the page's off-screen measurement of the same sanitized body. */
export const MAIL_BODY_KEEP_TAGS: ReadonlySet<string> = new Set([
  'a', 'abbr', 'address', 'b', 'blockquote', 'br', 'caption', 'center', 'cite', 'code', 'col', 'colgroup',
  'dd', 'div', 'dl', 'dt', 'em', 'figcaption', 'figure', 'font', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'hr',
  'i', 'img', 'li', 'ol', 'p', 'pre', 'q', 's', 'small', 'span', 'strike', 'strong', 'sub', 'sup', 'table',
  'tbody', 'td', 'tfoot', 'th', 'thead', 'tr', 'u', 'ul', 'wbr',
]);

/** Their content is script, styles or another document: removed whole, never unwrapped. */
export const MAIL_BODY_DROP_TAGS: ReadonlySet<string> = new Set([
  'applet', 'audio', 'base', 'canvas', 'embed', 'frame', 'frameset', 'head', 'iframe', 'link', 'map', 'math',
  'meta', 'noscript', 'object', 'script', 'select', 'style', 'svg', 'template', 'textarea', 'title', 'track',
  'video',
]);

/** Media that fetches from somewhere: never part of what Battuta sends, and only with consent on read. */
export const MAIL_BODY_MEDIA_TAGS: ReadonlySet<string> = new Set(['img', 'picture', 'source']);

/** Presentation attributes with no URL and no navigation: they cannot fetch or leave the frame. */
export const MAIL_BODY_KEEP_ATTRS: ReadonlySet<string> = new Set([
  'align', 'alt', 'bgcolor', 'border', 'cellpadding', 'cellspacing', 'clear', 'color', 'colspan', 'dir', 'face',
  'height', 'lang', 'noshade', 'nowrap', 'rowspan', 'size', 'span', 'start', 'title', 'type', 'valign',
  'value', 'width',
]);

/**
 * CSS properties a newsletter uses for its layout and typography. Anything that could fetch,
 * position over the frame or run CSS code (`position`, `inset`, `z-index`, `background`, `content`,
 * `transform`, `filter`, custom properties…) is left out, and values are checked separately.
 */
const KEEP_CSS_PROPS = new Set([
  'background-color',
  'border', 'border-top', 'border-right', 'border-bottom', 'border-left',
  'border-width', 'border-top-width', 'border-right-width', 'border-bottom-width', 'border-left-width',
  'border-style', 'border-top-style', 'border-right-style', 'border-bottom-style', 'border-left-style',
  'border-color', 'border-top-color', 'border-right-color', 'border-bottom-color', 'border-left-color',
  'border-collapse', 'border-spacing', 'border-radius',
  'clear', 'color', 'direction', 'display', 'float',
  'font', 'font-family', 'font-size', 'font-style', 'font-variant', 'font-weight',
  'height', 'letter-spacing', 'line-height', 'list-style-position', 'list-style-type',
  'margin', 'margin-top', 'margin-right', 'margin-bottom', 'margin-left',
  'max-height', 'max-width', 'min-height', 'min-width',
  'overflow-wrap', 'padding', 'padding-top', 'padding-right', 'padding-bottom', 'padding-left',
  'table-layout', 'text-align', 'text-decoration', 'text-indent', 'text-transform',
  'vertical-align', 'white-space', 'width', 'word-break', 'word-spacing',
]);
const KEEP_CSS_FUNCTIONS = new Set(['rgb', 'rgba', 'hsl', 'hsla', 'calc']);
const CSS_VALUE = /^[\p{L}\p{N}\s#%.,'"()+\-_/]+$/u;
/** The tallest body or inline CSS length accepted from a received message. */
export const MAIL_BODY_MAX_HEIGHT = 20_000;
const VIEWPORT_LENGTH = /(?:\d+(?:\.\d+)?|\.\d+)(?:e[+-]?\d+)?(?:[sld]?v[wh]|v(?:min|max)|vb|vi)(?![\p{L}\p{N}])/iu;
const CSS_LENGTH = /(-?(?:\d+(?:\.\d+)?|\.\d+)(?:e[+-]?\d+)?)(px|em|rem|ex|ch|cap|ic|lh|rlh|pt|pc|cm|mm|in|q|%)(?![\p{L}\p{N}])/giu;

/** One declaration's value, or null when it could fetch, escape the frame or run script. */
function safeCssValue(raw: string): string | null {
  const value = raw.replace(/\s+/g, ' ').trim().replace(/\s*!important$/i, '').trim();
  if (!value || value.length > 400) return null;
  if (value.includes('\\') || value.includes('/*') || value.includes('*/')) return null;
  if (!CSS_VALUE.test(value)) return null;
  if (VIEWPORT_LENGTH.test(value)) return null;
  for (const one of value.matchAll(CSS_LENGTH)) {
    if (Math.abs(Number(one[1])) > MAIL_BODY_MAX_HEIGHT) return null;
  }
  const lower = value.toLowerCase();
  for (const bad of ['url', 'expression', 'javascript', 'vbscript', 'data:', '@import', 'var(', 'env(', 'attr(']) {
    if (lower.includes(bad)) return null;
  }
  // Every parenthesis has to belong to one of the few harmless functions (colours and calc).
  let depth = 0;
  let quote = '';
  for (let i = 0; i < value.length; i++) {
    const ch = value[i]!;
    if (quote) { if (ch === quote) quote = ''; continue; }
    if (ch === '"' || ch === "'") { quote = ch; continue; }
    if (ch === '(') {
      const fn = /([a-z-]+)$/i.exec(value.slice(0, i))?.[1]?.toLowerCase();
      if (!fn || !KEEP_CSS_FUNCTIONS.has(fn)) return null;
      depth++;
    } else if (ch === ')') {
      depth--;
      if (depth < 0) return null;
    }
  }
  if (depth !== 0 || quote) return null;
  // Plain characters, quoted strings and unnested calls. One character per plain step, so each
  // alternative starts with a different character and the check is linear on any input.
  if (/['"()]/.test(value) && !/^(?:[\p{L}\p{N}\s#%.,+\-_/]|['"][^'"]*['"]|\([^()]*\))+$/u.test(value)) return null;
  return value;
}

/** Keeps only the allowed CSS declarations of an inline style; unsafe ones are dropped, not passed. */
export function safeInlineStyle(style: string): string {
  if (!style || style.length > 4_096) return '';
  const out: string[] = [];
  for (const part of style.split(';')) {
    const at = part.indexOf(':');
    if (at <= 0) continue;
    const prop = part.slice(0, at).trim().toLowerCase();
    if (!KEEP_CSS_PROPS.has(prop)) continue;
    const value = safeCssValue(part.slice(at + 1));
    if (value) out.push(`${prop}:${value}`);
    if (out.length >= 120) break;
  }
  return out.join(';');
}

/**
 * A plain-text version of an HTML-only message, for the model and the snippet. One linear pass:
 * comments, `head`, `script` and `style` (open or not) are skipped, each `<` is looked at once, and
 * entities are decoded exactly once (`&amp;lt;` stays `&lt;`, never `<`).
 *
 * A hidden `display:none` block is a known limit here: it is not parsed out; the page decides what
 * it shows.
 */
export function htmlToText(html: string): string {
  const lower = html.toLowerCase();
  let out = '';
  let i = 0;
  while (i < html.length) {
    const at = html.indexOf('<', i);
    if (at < 0) { out += html.slice(i); break; }
    out += html.slice(i, at);
    if (html.startsWith('<!--', at)) {
      const end = html.indexOf('-->', at + 4);
      if (end < 0) break;
      i = end + 3;
      continue;
    }
    const next = html[at + 1] ?? '';
    if (!/[A-Za-z/!]/.test(next)) { out += '<'; i = at + 1; continue; }
    let j = at + 1;
    let quote: '"' | "'" | null = null;
    while (j < html.length) {
      const c = html[j]!;
      if (quote) { if (c === quote) quote = null; }
      else if (c === '"' || c === "'") quote = c;
      else if (c === '>') break;
      j++;
    }
    if (j >= html.length) break; // an unclosed tag: what follows is not shown
    const tag = html.slice(at + 1, j);
    const name = /^\s*\/?\s*([A-Za-z0-9]+)/.exec(tag)?.[1]?.toLowerCase() ?? '';
    i = j + 1;
    if (name === 'script' || name === 'style') {
      const close = lower.indexOf(`</${name}`, i);
      if (close < 0) break; // unclosed script/style: it is hidden with everything after it
      const gt = html.indexOf('>', close);
      if (gt < 0) break;
      i = gt + 1;
      out += ' ';
      continue;
    }
    if (name === 'head') {
      const close = lower.indexOf('</head', i);
      if (close < 0) break;
      const gt = html.indexOf('>', close);
      if (gt < 0) break;
      i = gt + 1;
      out += ' ';
      continue;
    }
    out += name === 'br' || name === 'p' || name === 'div' || name === 'li' || name === 'tr' || /^h[1-6]$/.test(name) || name === 'blockquote' || name === 'pre' ? '\n' : ' ';
  }
  // One pass over the entities: &amp;lt; becomes &lt;, never <.
  return decodeEntitiesOnce(out)
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function decodeEntitiesOnce(s: string): string {
  return s.replace(/&(?:#([0-9]+)|#x([0-9a-f]+)|([a-z][a-z0-9]+));/gi, (_, d: string | undefined, h: string | undefined, n: string | undefined) => {
    if (d !== undefined) return safeChar(Number(d));
    if (h !== undefined) return safeChar(parseInt(h, 16));
    switch (n?.toLowerCase()) {
      case 'amp': return '&';
      case 'lt': return '<';
      case 'gt': return '>';
      case 'quot': return '"';
      case 'apos': return "'";
      case 'nbsp': return ' ';
      default: return '';
    }
  });
}

function safeChar(n: number): string {
  if (!Number.isInteger(n) || n <= 0 || n > 0x10ffff || (n >= 0xd800 && n <= 0xdfff)) return n >= 0xd800 && n <= 0xdfff ? '\uFFFD' : '';
  return String.fromCodePoint(n);
}
