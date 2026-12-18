import type { MailMessageView } from '../../../../src/shared/mail.ts';
import type { Key } from '../../../../src/shared/i18n/t.ts';
import { attachmentEncodedBytes } from '../../../../src/shared/mail-attachments.ts';
import { t } from '../../store.ts';
import { plainToHtml } from './rich-text.ts';

/**
 * What writing a message shares with opening its window: the cap of the text, the key of one
 * opening of the editor, the words of a send that failed and the check of an address before it
 * leaves. The screen pieces take them from here, so a reply and a new message never word it twice.
 */

/**
 * What the server takes in one message, once cleaned: characters. The window measures its own text
 * before a save, and the server checks it again.
 */
export const MAX_TEXT = 150_000;
/** The fifty recipients of a send, counted with To, Cc and Cco together. */
export const MAX_RECIPIENTS = 50;

const encoder = new TextEncoder();
export const bytesOf = (s: string): number => encoder.encode(s).length;

/** «25 MB», «180 KB», in the page's language: what the cap and a file's size read as. */
export function formatBytes(bytes: number, lang: string): string {
  const nf = new Intl.NumberFormat(lang, { maximumFractionDigits: 1 });
  if (bytes < 1024 * 1024) return `${nf.format(Math.max(1, Math.round(bytes / 1024)))} KB`;
  return `${nf.format(bytes / 1024 / 1024)} MB`;
}

/**
 * The message's bytes with these files, as the server measures them before a save and a send: the
 * text, each file encoded with its headers, and the outer ones. The page refuses a file over the
 * cap before uploading it; the server checks again.
 */
export function attachmentsBytes(files: ReadonlyArray<{ size: number }>, textBytes: number): number {
  return textBytes + 400 + files.reduce((sum, file) => sum + attachmentEncodedBytes(file.size), 0);
}

/** A key per opening of the editor: random, and made without a secure context (a server over http). */
export function newKey(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

/** A send that did not go: what to say, in the editor's own words. */
export function failedKey(code: string | undefined): Key {
  switch (code) {
    case 'needs-approval':
    case 'denied': return 'mail.draftDenied';
    case 'smtp': return 'mail.draftSmtpFailed';
    case 'stale': return 'mail.draftStaleFailed';
    case 'not-pending': return 'mail.draftDecided';
    case 'not-found': return 'mail.draftGone';
    case 'no-store': return 'mail.draftNoStore';
    case 'no-account': return 'mail.replyNoAccount';
    case 'no-recipient': return 'mail.replyNoRecipient';
    case 'too-many-recipients': return 'mail.composeTooMany';
    case 'bad-sender': return 'mail.composeBadSender';
    case 'too-long':
    case 'too-big':
    case 'too-large':
    case 'invalid': return 'mail.replyTooLong';
    case 'empty': return 'mail.replyEmpty';
    default: return 'mail.draftSendFailed';
  }
}

/**
 * The same quoted message as the basic HTML of the window, without the «> » marks: it is shown
 * folded under the text and, when the person sends it, it goes as a `blockquote` with its own text
 * derived from it. The plain quote of the reply under a thread is `quoteOf`.
 */
export function quoteHtmlOf(m: MailMessageView, lang: string, tr: typeof t.value): string {
  const when = new Date(m.receivedAt).toLocaleString(lang, { dateStyle: 'medium', timeStyle: 'short' });
  const name = m.fromName && m.fromName !== m.from ? `${m.fromName} <${m.from}>` : m.from;
  const head = tr('mail.replyQuoteHeader', { when, name });
  return plainToHtml(`${head}\n\n${(m.text || '').replace(/\r\n?/g, '\n').trimEnd()}`);
}

/** The addresses of a field, as the person typed them: commas or semicolons between them. */
export function parseAddresses(text: string): string[] {
  return text.split(/[,;]/).map((one) => one.trim()).filter(Boolean);
}

/**
 * Whether an address is written as the wire takes it: one `@`, a local part the send allows and a
 * domain with a dot. The server checks again; this only words it before anything leaves.
 */
export function badAddress(address: string): boolean {
  if (address.length > 320 || /[\s\u0000-\u001f\u007f-\u009f]/.test(address)) return true;
  const at = address.lastIndexOf('@');
  if (at < 1 || at === address.length - 1) return true;
  const local = address.slice(0, at);
  if (local.length > 64 || !/^[A-Za-z0-9!#$%&'*+/=?^_`{|}~.-]+$/.test(local) || local.startsWith('.') || local.endsWith('.') || local.includes('..')) return true;
  const domain = address.slice(at + 1);
  return !domain.includes('.') || domain.split('.').some((label) => !/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/i.test(label));
}
