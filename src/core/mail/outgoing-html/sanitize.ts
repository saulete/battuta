import { HTML_DROP_TAGS, sanitizeHtmlFragment, type Attr } from '../html-fragment.ts';
import { htmlToPlainText } from './text.ts';

/**
 * The closed list of what Battuta sends as HTML: paragraphs, line breaks, bold, italic, lists,
 * links and the quoted original. No colours, typefaces or sizes, and nothing that fetches or runs.
 */
export const OUTGOING_TAGS: ReadonlySet<string> = new Set(['p', 'br', 'strong', 'em', 'ul', 'ol', 'li', 'a', 'blockquote']);

/** A signature is a signature, not a letter: it never grows past this. */
export const SIGNATURE_HTML_MAX = 4_000;

/**
 * The tag an editor or a paste brings is the one from the closed list it means: a `div` is a
 * paragraph, a `b`/`i` are the bold and the italic of today, a `strike` is an emphasis.
 */
function mapped(tag: string): string {
  switch (tag) {
    case 'div': case 'section': case 'article': case 'header': case 'footer':
    case 'h1': case 'h2': case 'h3': case 'h4': case 'h5': case 'h6':
    case 'td': case 'th': return 'p';
    case 'b': case 'strong': return 'strong';
    case 'i': case 'em': case 'cite': case 'strike': case 's': return 'em';
    case 'ul': case 'ol': case 'li': case 'blockquote': case 'br': case 'a': return tag;
    case 'p': return 'p';
    default: return tag;
  }
}

/**
 * A link as the wire takes it: spaces and control characters go at its ends, and one left inside is
 * not a scheme the page ever sees. Only http, https and mailto remain.
 */
export function safeHref(value: string): string | null {
  const clean = value.replace(/^[\s\u0000-\u001f\u007f-\u009f]+|[\s\u0000-\u001f\u007f-\u009f]+$/g, '');
  if (/[\s\u0000-\u001f\u007f-\u009f]/.test(clean)) return null;
  return /^(?:https?:\/\/|mailto:)/i.test(clean) ? clean : null;
}

function outgoingAttrs(tag: string, attrs: Attr[]): Attr[] {
  if (tag !== 'a') return [];
  const href = attrs.map((a) => (a.name.toLowerCase() === 'href' ? safeHref(a.value) : null)).find((x): x is string => !!x);
  return href ? [{ name: 'href', value: href }] : [];
}

/** What leaves Battuta, cleaned once more: the person's format, never the editor's or a paste's. */
export function sanitizeOutgoingHtml(html: string): string {
  return sanitizeHtmlFragment(html, {
    keep: OUTGOING_TAGS,
    drop: HTML_DROP_TAGS,
    attrs: outgoingAttrs,
    map: mapped,
    // A link without an allowed href is not a link: its text stays.
    unwrap: (tag, attrs) => tag === 'a' && !attrs.some((a) => a.name === 'href'),
  });
}

/** A signature, cleaned as what it is: one with no visible text is no signature at all. */
export function sanitizeSignatureHtml(html: string): string {
  const clean = sanitizeOutgoingHtml(html).trim();
  return htmlToPlainText(clean).trim() ? clean : '';
}
