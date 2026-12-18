import { sanitizeHtmlFragment, type Attr } from './html-fragment.ts';
import { MAIL_BODY_DROP_TAGS, MAIL_BODY_KEEP_ATTRS, MAIL_BODY_KEEP_TAGS, MAIL_BODY_MEDIA_TAGS, safeInlineStyle } from '../../shared/mail-html.ts';

/** The body route's own policy: a network document does not inherit the page's CSP. */
export const MAIL_BODY_POLICY = (images: boolean): string => [
  "default-src 'none'", "style-src 'unsafe-inline'", `img-src ${images ? 'https:' : "'none'"}`,
  "media-src 'none'", "font-src 'none'", "form-action 'none'", "base-uri 'none'", "frame-src 'none'",
  "object-src 'none'", "frame-ancestors 'self'",
  // Opened by its address, outside the page's frame: boxed as the frame boxes it (MAIL_SANDBOX).
  'sandbox allow-popups allow-popups-to-escape-sandbox',
].join('; ');

const escape = (s: string): string => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

const attrOf = (attrs: Attr[], name: string): string | null => attrs.find((a) => a.name.toLowerCase() === name)?.value ?? null;

/** Keeps only the attributes that cannot fetch, navigate or rejoin the page. */
function attrsOf(tag: string, attrs: Attr[]): Attr[] {
  const out: Attr[] = [];
  for (const a of attrs) {
    const name = a.name.toLowerCase();
    if (name === 'style') {
      const style = safeInlineStyle(a.value);
      if (style) out.push({ name, value: style });
      continue;
    }
    if (name === 'href' && tag === 'a') {
      const href = a.value.trim();
      if (/^(?:https?:\/\/|mailto:)/i.test(href)) out.push({ name, value: href });
      continue;
    }
    if (name === 'src' && tag === 'img') {
      const src = a.value.trim();
      if (/^https:\/\//i.test(src)) out.push({ name, value: src });
      continue;
    }
    if (MAIL_BODY_KEEP_ATTRS.has(name)) out.push({ name, value: a.value });
  }
  if (tag === 'a' && out.some((a) => a.name === 'href')) out.push({ name: 'target', value: '_blank' }, { name: 'rel', value: 'noopener noreferrer' });
  if (tag === 'img') out.push({ name: 'referrerpolicy', value: 'no-referrer' });
  return out;
}

/**
 * The body before it enters the frame: the iframe's sandbox and CSP are the real barriers; this
 * removes scripts, app classes and ids, backgrounds, srcsets, remote images before consent, URLs
 * and positioning from inline styles, and any link that is not http(s) or mailto.
 */
export function mailBodyHtml(html: string, images: boolean): string {
  return sanitizeHtmlFragment(html, {
    keep: MAIL_BODY_KEEP_TAGS, drop: MAIL_BODY_DROP_TAGS, attrs: attrsOf,
    // A remote image only with consent and from https; its wrapper (`picture`, `source`) keeps its
    // children, as it did before the walk moved out of here.
    allow: (tag, attrs) => {
      if (!images) return !MAIL_BODY_MEDIA_TAGS.has(tag);
      return tag !== 'img' || /^https:\/\//i.test(attrOf(attrs, 'src') ?? '');
    },
  });
}

/** The complete document of the body route, with its own CSP and no scroll of its own. */
export function bodyDoc(html: string | null, text: string, images: boolean): string {
  const body = html !== null ? mailBodyHtml(html, images) : `<pre>${escape(text)}</pre>`;
  return `<!doctype html><html><head><meta charset="utf-8"><meta name="referrer" content="no-referrer"><base target="_blank"><style>:root{color-scheme:light dark}html{margin:0;padding:0}.mail-body{margin:0;padding:2px;background:transparent;color:CanvasText;font:15px/1.55 system-ui,-apple-system,'Segoe UI',Roboto,sans-serif;overflow-wrap:anywhere}a{color:LinkText}img{max-width:100%;height:auto}blockquote{border-left:3px solid color-mix(in srgb,CanvasText 25%,transparent);margin:10px 0;padding-left:12px}pre{white-space:pre-wrap;font:inherit}</style></head><body class="mail-body">${body}</body></html>`;
}
