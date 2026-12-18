import { Lexer, type Token } from 'marked';

/**
 * The pieces a document's copy carries with it (spec 6, «Entregables»): the pictures a Markdown or
 * HTML document shows by a relative path and, for an HTML page, its local style sheets. Never a
 * script (the viewer never runs one), never an address of the web, a `data:` one or one from the
 * root. One level only: the ways of naming a picture that are not followed (a `srcset`, a `<picture>`
 * source, an `<svg>` `<image>`, a `url()` in a style, what a style sheet names inside) are read too,
 * to be said missing with why, never a gap without a word. Markdown is read with the same lexer that
 * draws it (`marked`): references, `<…>` addresses, code spans and indented code as the page sees
 * them. Shared by the server, which keeps the pieces with the copy, and the page, which shows them.
 */
export type BundleKind = 'markdown' | 'html';
/** The most pieces read from one document (each kept or said missing within the copy's own limits). */
const REFS_MAX = 200;
/** The most of a document, and of a style sheet, read for its pieces: past it, the rest is said not read. */
export const REFS_TEXT_MAX = 512 * 1024;
export const STYLE_TEXT_MAX = 1024 * 1024;
export type AssetType = 'image' | 'style';
export interface AssetRef { ref: string; type: AssetType | null; notFollowed?: true }

const extOf = (name: string) => { const n = name.split('/').pop() ?? ''; const dot = n.lastIndexOf('.'); return dot > 0 ? n.slice(dot + 1).toLowerCase() : ''; };

/** Whether a document carries pieces, and how they are written in it. */
export function bundleKindOf(path: string): BundleKind | null {
  const ext = extOf(path);
  return ext === 'md' || ext === 'markdown' ? 'markdown' : ext === 'html' || ext === 'htm' ? 'html' : null;
}

const IMAGES = new Set(['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'avif']);
/** What a piece is by its name: a picture, a style sheet, or nothing a copy keeps (null). */
export function assetTypeOf(name: string): AssetType | null {
  const ext = extOf(name);
  return IMAGES.has(ext) ? 'image' : ext === 'css' ? 'style' : null;
}

/** A path in one spelling: no `.` or empty parts, a `..` applied where it can be (kept at the start). */
function tidy(path: string): string {
  const out: string[] = [];
  for (const part of path.split('/')) {
    if (!part || part === '.') continue;
    if (part === '..' && out.length && out[out.length - 1] !== '..') out.pop(); else out.push(part);
  }
  return out.join('/');
}

/**
 * An address as a piece of the document's own folders: relative, decoded when it decodes (a lone
 * `%` is part of the name), without query or anchor, in one spelling (`./a.png` is `a.png`); null for
 * anything else.
 */
export function pieceRef(raw: string): string | null {
  const s = raw.trim();
  if (!s || s.startsWith('#') || s.startsWith('/') || s.startsWith('\\') || s.startsWith('//') || /^[a-z][a-z0-9+.-]*:/i.test(s)) return null;
  const bare = s.replace(/[?#].*$/, '');
  let path: string;
  try { path = decodeURIComponent(bare); } catch { path = bare; }
  if (!path || /[\u0000-\u001f]/.test(path)) return null;
  const t = tidy(path.replace(/\\/g, '/'));
  // Never longer than an index keeps (what is written is always read back).
  return t && t.length <= 4096 ? t : null;
}

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
/** An attribute's value with its character references decoded, as a browser reads it. */
function decodeEntities(v: string): string {
  return v.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e: string) => {
    if (e[0] === '#') { const n = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10); return Number.isFinite(n) && n > 0 && n < 0x110000 ? String.fromCodePoint(n) : m; }
    return ENTITIES[e.toLowerCase()] ?? m;
  });
}

/**
 * The start tags of some HTML, each with its attributes (names in lower case, values decoded), read
 * as a browser does: quotes respected (an alt with «>» is no end), comments skipped; and the text of
 * each `<style>` element, for what it names. Linear: each character is looked at a bounded number of times.
 */
function htmlTags(html: string): { at: number; name: string; attrs: Map<string, string>; style?: string }[] {
  const out: { at: number; name: string; attrs: Map<string, string>; style?: string }[] = [];
  // Once for the whole text: each `<style>` finds its end in it, never by lowering the text again.
  const lower = html.toLowerCase();
  let i = 0;
  while (i < html.length) {
    const lt = html.indexOf('<', i);
    if (lt < 0) break;
    if (html.startsWith('<!--', lt)) { const end = html.indexOf('-->', lt + 4); i = end < 0 ? html.length : end + 3; continue; }
    const m = /^<([a-zA-Z][\w:-]*)/.exec(html.slice(lt, lt + 64));
    if (!m) { i = lt + 1; continue; }
    const name = m[1]!.toLowerCase();
    const attrs = new Map<string, string>();
    let j = lt + m[0].length;
    for (;;) {
      while (j < html.length && /[\s/]/.test(html[j]!)) j++;
      if (j >= html.length || html[j] === '>') { j++; break; }
      const a = /^[^\s=>/]+/.exec(html.slice(j, j + 256));
      if (!a) { j++; continue; }
      const key = a[0].toLowerCase();
      j += a[0].length;
      while (j < html.length && /\s/.test(html[j]!)) j++;
      let value = '';
      if (html[j] === '=') {
        j++;
        while (j < html.length && /\s/.test(html[j]!)) j++;
        const q = html[j];
        if (q === '"' || q === "'") { const end = html.indexOf(q, j + 1); value = html.slice(j + 1, end < 0 ? html.length : end); j = end < 0 ? html.length : end + 1; }
        else { const v = /^[^\s>]*/.exec(html.slice(j))![0]; value = v; j += v.length; }
      }
      if (!attrs.has(key)) attrs.set(key, decodeEntities(value));
    }
    const tag: { at: number; name: string; attrs: Map<string, string>; style?: string } = { at: lt, name, attrs };
    if (name === 'style') { const end = lower.indexOf('</style', j); tag.style = html.slice(j, end < 0 ? html.length : end); i = end < 0 ? html.length : end; }
    else i = j;
    out.push(tag);
  }
  return out;
}

/** How far the address inside one `url(` or `@import` is looked for. */
const STYLE_REF_MAX = 2048;

/**
 * What a style names by `url()` or `@import`, relative, in its order: what a copy never follows.
 * Read in linear time: from each `url(` or `@import` its address within STYLE_REF_MAX characters, the
 * scan going on past what it looked at, so a text full of them is never read twice.
 */
export function namedInStyle(css: string): string[] {
  const out: string[] = [];
  const lower = css.toLowerCase();
  const add = (raw: string) => { const r = pieceRef(raw.trim().replace(/^["']|["']$/g, '')); if (r && !out.includes(r) && out.length < REFS_MAX) out.push(r); };
  /** The address starting at `i` (quoted, or up to a space, `)` or `;`), and where its reading ended. */
  const address = (i: number, end: string): { ref: string | null; next: number } => {
    while (i < css.length && /\s/.test(css[i]!)) i++;
    const q = css[i] === '"' || css[i] === "'" ? css[i]! : '';
    const from = q ? i + 1 : i;
    const limit = Math.min(css.length, from + STYLE_REF_MAX);
    let j = from;
    while (j < limit && (q ? css[j] !== q : !end.includes(css[j]!) && !/\s/.test(css[j]!))) j++;
    return { ref: j < limit || j === css.length ? css.slice(from, j) : null, next: Math.max(j, i + 1) };
  };
  const found: { at: number; ref: string }[] = [];
  for (let i = lower.indexOf('@import'); i >= 0; i = lower.indexOf('@import', i)) {
    let k = i + 7;
    while (k < css.length && /\s/.test(css[k]!)) k++;
    if (lower.startsWith('url(', k)) k += 4;
    const a = address(k, ');');
    if (a.ref) found.push({ at: i, ref: a.ref });
    i = a.next;
  }
  for (let i = lower.indexOf('url('); i >= 0; i = lower.indexOf('url(', i)) {
    const before = lower.slice(Math.max(0, i - 12), i);
    const a = address(i + 4, ')');
    if (a.ref && !/@import\s*$/.test(before)) found.push({ at: i, ref: a.ref });
    i = a.next;
  }
  for (const f of found.sort((a, b) => a.at - b.at)) add(f.ref);
  return out;
}

/** The references of a `srcset` (each address before its size). */
const srcsetRefs = (v: string) => v.split(',').map((x) => x.trim().split(/\s+/)[0] ?? '').filter(Boolean);


/** What some HTML names: its pictures (and, for a page, its style sheets), and the ways not followed. */
function fromHtml(html: string, base: number, page: boolean, add: (at: number, raw: string, type: 'image' | 'style' | 'level') => void): void {
  for (const t of htmlTags(html)) {
    const at = base + t.at;
    const src = t.attrs.get('src');
    if (t.name === 'img' && src !== undefined) add(at, src, 'image');
    if ((t.name === 'img' || t.name === 'source') && t.attrs.has('srcset')) for (const r of srcsetRefs(t.attrs.get('srcset')!)) add(at, r, 'level');
    if (t.name === 'image') for (const k of ['href', 'xlink:href']) { const v = t.attrs.get(k); if (v !== undefined) add(at, v, 'level'); }
    if (t.attrs.has('style')) for (const r of namedInStyle(t.attrs.get('style')!)) add(at, r, 'level');
    if (t.style !== undefined) for (const r of namedInStyle(t.style)) add(at, r, 'level');
    if (page && t.name === 'link' && (t.attrs.get('rel') ?? '').toLowerCase().split(/\s+/).includes('stylesheet')) { const h = t.attrs.get('href'); if (h !== undefined) add(at, h, 'style'); }
  }
}

/**
 * A document's pieces, in the order they come, once each: for Markdown its pictures (`![…](…)`, by
 * reference too, and `<img src>`), as its lexer reads them (never inside code); for HTML its `<img
 * src>` and `<link rel="stylesheet" href>`. `type` null: a piece by a relative path that is neither a
 * picture nor a style sheet, said missing, never copied. `notFollowed`: a way of naming not followed.
 */
export function assetRefsOf(text: string, kind: BundleKind): AssetRef[] {
  const found: { at: number; ref: string; type: AssetType | null; notFollowed?: true }[] = [];
  const add = (at: number, raw: string, as: 'image' | 'style' | 'level') => {
    const ref = pieceRef(raw);
    if (!ref) return;
    if (as === 'level') { found.push({ at, ref, type: assetTypeOf(ref), notFollowed: true }); return; }
    found.push({ at, ref, type: assetTypeOf(ref) === as ? as : null });
  };
  if (kind === 'html') fromHtml(text, 0, true, add);
  else {
    let n = 0;
    const walk = (tokens: readonly Token[]) => {
      for (const tk of tokens) {
        n++;
        if (tk.type === 'image') add(n, (tk as { href: string }).href, 'image');
        else if (tk.type === 'html') fromHtml((tk as { text: string }).text, n, false, add);
        const inner = (tk as { tokens?: Token[] }).tokens;
        if (inner) walk(inner);
        const items = (tk as { items?: { tokens?: Token[] }[] }).items;
        if (items) for (const it of items) if (it.tokens) walk(it.tokens);
        const rows = tk.type === 'table' ? [(tk as { header: { tokens: Token[] }[] }).header, ...(tk as { rows: { tokens: Token[] }[][] }).rows] : [];
        for (const row of rows) for (const cell of row) walk(cell.tokens);
      }
    };
    try { walk(new Lexer({ gfm: true }).lex(text)); } catch { /* a text the lexer cannot read: no pieces */ }
  }
  const seen = new Set<string>();
  const out: AssetRef[] = [];
  for (const f of found.sort((a, b) => a.at - b.at)) {
    const key = `${f.notFollowed ? 'x' : ''}${f.ref}`;
    if (seen.has(f.ref) || seen.has(key) || out.length >= REFS_MAX) continue;
    seen.add(key);
    if (!f.notFollowed) seen.add(f.ref);
    out.push({ ref: f.ref, type: f.type, ...(f.notFollowed ? { notFollowed: true as const } : {}) });
  }
  return out;
}
