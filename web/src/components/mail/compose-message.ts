import type { DraftPayload } from './draft-save.ts';
import { badAddress, MAX_RECIPIENTS, MAX_TEXT, parseAddresses } from './composer-body.ts';
import type { ComposeView } from './compose-store.ts';
import { cleanMailHtml, mailText } from './rich-text.ts';

/**
 * The message inside a compose window, read from its view: the person's text apart from the
 * signature and the quote, what goes out, what the draft saves and what still keeps it from leaving.
 */

/** What the person wrote, in the words of the window: an address wrong, nobody, too many or too long. */
export function problemOf(view: ComposeView, text: string): { key: 'mail.composeBadAddress' | 'mail.composeNoRecipient' | 'mail.composeTooMany' | 'mail.composeEmpty' | 'mail.replyTooLong'; address?: string } | null {
  const to = parseAddresses(view.to);
  const cc = parseAddresses(view.cc);
  const bcc = parseAddresses(view.bcc);
  const all = [...to, ...cc, ...bcc];
  const bad = all.find(badAddress);
  if (bad) return { key: 'mail.composeBadAddress', address: bad };
  if (!all.length) return { key: 'mail.composeNoRecipient' };
  if (new Set(all.map((a) => a.toLowerCase())).size > MAX_RECIPIENTS) return { key: 'mail.composeTooMany' };
  if (!text.trim() && !view.files.length) return { key: 'mail.composeEmpty' };
  // The textarea had its own cap; the editor has none, so the window says it before anything leaves.
  if (text.length > MAX_TEXT) return { key: 'mail.replyTooLong' };
  return null;
}

/**
 * The person's HTML with the signature Battuta put at its end taken out: what is left is theirs.
 * One that no longer ends with it was touched, and stays as the person left it.
 */
export function withoutSignature(html: string, signature: string): string {
  if (!signature || !html.endsWith(signature)) return html;
  return html.slice(0, html.length - signature.length).replace(/<p><br><\/p>$/, '');
}

/** The person's HTML with the signature at its end, one blank paragraph apart. */
export const withSignature = (html: string, signature: string): string =>
  signature ? `${withoutSignature(html, signature)}<p><br></p>${signature}` : html;

/**
 * What the message takes with it: the text (with its signature inside), and, when it is included,
 * the quoted message as a `blockquote`. The plain text is made from that HTML, as the server does
 * once more before it leaves.
 */
export function outgoingOf(view: ComposeView): { html: string; text: string } {
  const quote = view.quote && view.quoteIncluded ? `<blockquote>${cleanMailHtml(view.quote)}</blockquote>` : '';
  const html = cleanMailHtml([view.html, quote].filter(Boolean).join('<p><br></p>'));
  return { html, text: mailText(html) };
}

/** The editor's HTML without the signature: what the window counts as the person's text. */
export const bodyOf = (view: ComposeView): string => withoutSignature(view.html, view.signature);

/** Whether the window has something to keep: the text (not the signature or the quote) or a field. */
export const hasContentOf = (view: ComposeView, text: string): boolean =>
  !!text.trim() || !!view.subject.trim() || !!view.to.trim() || !!view.cc.trim() || !!view.bcc.trim() || view.files.length > 0;

export const hasContent = (view: ComposeView): boolean => hasContentOf(view, mailText(bodyOf(view)));

/** What the server takes for the draft: the same key (or id) is always the same row. */
export function payloadOf(view: ComposeView): DraftPayload {
  const to = parseAddresses(view.to);
  const cc = parseAddresses(view.cc);
  const bcc = parseAddresses(view.bcc);
  return {
    ...(view.draftId ? { id: view.draftId } : { key: view.key }),
    // A forward is a new message with the original quoted: it goes out from the address chosen.
    ...(view.kind === 'reply' || view.kind === 'reply-all' ? { message: view.message } : { account: view.account, from: view.from }),
    ...(to.length ? { to } : {}), ...(cc.length ? { cc } : {}), ...(bcc.length ? { bcc } : {}),
    subject: view.subject, ...outgoingOf(view),
    // Always: an empty list clears the files the draft had, one dropped in the editor included.
    attachments: view.files.map((file) => file.id),
  };
}
