import { randomBytes } from 'node:crypto';
import type { MailAttachmentPart } from './rules.ts';
import { rfc2231, safeAttachmentName } from '../../../shared/mail-attachments.ts';

/**
 * The MIME of a message Battuta sends: one text part, text and HTML as `multipart/alternative`, and
 * the same with the files around it as `multipart/mixed`. Every name is RFC 2231 and already safe;
 * every file is an attachment, never inline. The bytes go as base64 in 76-character lines.
 */
export interface MailMimeBody { headers: string[]; content: string }

/** The message's own body, without attachments: one part, or text and HTML as alternatives. */
export function mailBody(text: string, html: string, random: (bytes: number) => Buffer = randomBytes): MailMimeBody {
  if (text && html) {
    const boundary = `battuta-${random(12).toString('hex')}`;
    return {
      headers: [`Content-Type: multipart/alternative; boundary="${boundary}"`],
      content: [
        `--${boundary}`,
        'Content-Type: text/plain; charset=utf-8',
        'Content-Transfer-Encoding: base64',
        '',
        base64Lines(text),
        `--${boundary}`,
        'Content-Type: text/html; charset=utf-8',
        'Content-Transfer-Encoding: base64',
        '',
        base64Lines(html),
        `--${boundary}--`,
        '',
      ].join('\r\n'),
    };
  }
  return {
    headers: [
      `Content-Type: ${html && !text ? 'text/html' : 'text/plain'}; charset=utf-8`,
      'Content-Transfer-Encoding: base64',
    ],
    content: base64Lines(text || html),
  };
}

/**
 * The body with the files around it: `multipart/mixed`, the message's own part first (alternative or
 * single), then one `attachment` part per file. With no files the body is returned as it is.
 */
export function withAttachments(base: MailMimeBody, parts: MailAttachmentPart[], random: (bytes: number) => Buffer = randomBytes): MailMimeBody {
  if (!parts.length) return base;
  const boundary = `battuta-${random(12).toString('hex')}`;
  let content = `--${boundary}\r\n${base.headers.join('\r\n')}\r\n\r\n${base.content}`;
  for (const part of parts) content += `--${boundary}\r\n${partHeaders(part)}\r\n\r\n${base64Lines(part.data)}`;
  content += `--${boundary}--\r\n`;
  return { headers: [`Content-Type: multipart/mixed; boundary="${boundary}"`], content };
}

/** One file's headers: its type and safe name, and always `Content-Disposition: attachment`. */
function partHeaders(part: MailAttachmentPart): string {
  const name = safeAttachmentName(part.name);
  return [
    `Content-Type: ${part.type}; ${rfc2231('name', name)}`,
    `Content-Disposition: attachment; ${rfc2231('filename', name)}`,
    'Content-Transfer-Encoding: base64',
  ].join('\r\n');
}

/** Base64 in 76-character lines, ending with CRLF, which is what a MIME body is. */
export function base64Lines(value: string | Buffer): string {
  const encoded = (typeof value === 'string' ? Buffer.from(value, 'utf8') : value).toString('base64');
  return `${(encoded.match(/.{1,76}/g) ?? []).join('\r\n')}\r\n`;
}
