import type { MailAccountView } from '../settings.ts';
import { sanitizeOutgoingHtml } from './sanitize.ts';
import { htmlToPlainText } from './text.ts';

/**
 * What Battuta sends as the body of a message: HTML of the closed list (outgoing-html/sanitize.ts)
 * and the plain text made from it (outgoing-html/text.ts), so the two halves always say the same.
 * The person's rich text comes from the editor or a paste; the server cleans it once more here.
 */
export { OUTGOING_TAGS, SIGNATURE_HTML_MAX, safeHref, sanitizeOutgoingHtml, sanitizeSignatureHtml } from './sanitize.ts';
export { htmlToPlainText, plainTextToHtml } from './text.ts';

/**
 * The signature that goes with a message from an address: its own if it has one, and otherwise the
 * account's main signature. An alias is never left unsigned because nobody wrote a second one.
 */
export function signatureOf(account: Pick<MailAccountView, 'address' | 'signatures'>, address: string): string {
  return account.signatures[address.trim().toLowerCase()] ?? account.signatures[account.address.trim().toLowerCase()] ?? '';
}

export interface OutgoingBody {
  /** Clean HTML of the closed list; empty when the person wrote only text. */
  html: string;
  /** The plain-text half: made from the HTML when there is one. */
  text: string;
}

/** The two halves of a body, whichever of them the caller brought. */
export function outgoingBody(o: { html?: string | null; text?: string | null }): OutgoingBody {
  const html = typeof o.html === 'string' && o.html.trim() ? sanitizeOutgoingHtml(o.html) : '';
  const text = typeof o.text === 'string' ? o.text : '';
  if (!html) return { html: '', text };
  const made = htmlToPlainText(html);
  return { html, text: made || text };
}
