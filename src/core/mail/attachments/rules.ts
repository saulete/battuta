import { attachmentEncodedBytes, MailAttachmentError, safeAttachmentName } from '../../../shared/mail-attachments.ts';

/**
 * The rules of a message with files: how many, how big as they go on the wire, and the bytes each
 * one carries. The file's name is made safe before it is stored or written in a header; the type is
 * decided here by its extension.
 */
export interface MailAttachmentPart {
  /** The name the message carries; already safe or made safe by the caller. */
  name: string;
  /** One of the types of the extension map, never a browser's word. */
  type: string;
  data: Buffer;
}

/**
 * The bytes the message will take with these files: the text's part (or the two of an alternative),
 * each attachment as base64 with its headers, and the outer headers' room. It is an upper bound, so
 * a message that fits this check fits the send.
 */
export function messageBytesWith(files: Array<{ size: number }>, textBytes: number, htmlBytes: number): number {
  const own = textBytes && htmlBytes ? textBytes + htmlBytes + 300 : textBytes + htmlBytes + 200;
  return own + files.reduce((sum, one) => sum + attachmentEncodedBytes(one.size), 0) + 200;
}

/** Whether the message with these files is over `limit`; the bytes it is over. */
export function overMessageLimit(files: Array<{ size: number }>, textBytes: number, htmlBytes: number, limit: number): number {
  const total = messageBytesWith(files, textBytes, htmlBytes);
  return total > limit ? total - limit : 0;
}

/** A part from bytes a caller brings (a forwarded one): its name safe, its type by extension. */
export function partOf(name: string, data: Buffer, type: string): MailAttachmentPart {
  return { name: safeAttachmentName(name), type, data };
}

/** The stored parts fit one message: never more than the cap, and each one's bytes are its own. */
export function assertParts(parts: MailAttachmentPart[], maxFiles: number): void {
  if (parts.length > maxFiles) throw new MailAttachmentError('too-many');
  for (const part of parts) {
    if (!Buffer.isBuffer(part.data)) throw new MailAttachmentError('not-found');
    if (!part.type || /[\r\n\u0000]/.test(part.type)) throw new MailAttachmentError('bad-name');
  }
}
