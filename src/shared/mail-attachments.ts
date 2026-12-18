/**
 * What a mail attachment is, before it is sent: its reference in Battuta's registry, the name and
 * type a message carries, and the rules both the server and the page measure it with. The reference
 * is an opaque id: a name never becomes a path, and no client value opens a file.
 */
export interface MailAttachmentRef {
  /** The registry's uuid: the only thing a read, a send or a removal names. */
  id: string;
  /** The name the message and the screen show; never a path. */
  name: string;
  /** Its bytes, as stored. */
  size: number;
  /** Decided by the extension of `name`, never by what a browser said. */
  type: string;
}

/** The message as the server will take it: 25 MB unless the account's SMTP announces less. */
export const MAIL_DEFAULT_MESSAGE_BYTES = 25 * 1024 * 1024;
/** One message carries at most this many attachments. */
export const MAIL_MAX_ATTACHMENT_FILES = 20;
/** What a name may be, before and after the safe form; a longer one is cut, not refused. */
export const MAIL_MAX_ATTACHMENT_NAME = 120;
/** The registry keeps a file this long without an open draft before it is swept. */
export const MAIL_ATTACHMENT_KEEP_MS = 24 * 60 * 60_000;

export type MailAttachmentErrorCode = 'too-big' | 'too-many' | 'not-found' | 'denied' | 'no-store' | 'off' | 'bad-name';

/** A refused attachment, with what the screen needs to word it: the cap and how much is over. */
export class MailAttachmentError extends Error {
  readonly code: MailAttachmentErrorCode;
  /** The message's cap in bytes, when it is a size refusal. */
  readonly limit?: number;
  /** How many bytes over that cap, when it is a size refusal. */
  readonly over?: number;
  constructor(code: MailAttachmentErrorCode, limit?: number, over?: number) {
    super(code);
    this.name = 'MailAttachmentError';
    this.code = code;
    if (limit !== undefined) this.limit = limit;
    if (over !== undefined) this.over = over;
  }
}

/**
 * The name as a message and a screen take it: the last path part, no controls or direction marks,
 * no leading or trailing dots, cut at `MAIL_MAX_ATTACHMENT_NAME`, and never empty. The stored file's
 * own name is a uuid, so this is metadata only; sanitizing it here keeps a `../` out of every header.
 */
export function safeAttachmentName(name: string): string {
  const last = String(name ?? '').replace(/\\/g, '/').split('/').at(-1) ?? '';
  const cleaned = last
    .normalize('NFC')
    .replace(/[\u0000-\u001f\u007f\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, '')
    .replace(/^\.+/, '')
    .replace(/[. ]+$/g, '')
    .trim()
    .slice(0, MAIL_MAX_ATTACHMENT_NAME)
    .trim();
  return cleaned || 'adjunto';
}

/** The type a name means by its extension; anything unknown is an opaque octet stream. */
export function mimeTypeOf(name: string): string {
  const at = name.lastIndexOf('.');
  const ext = at > 0 ? name.slice(at + 1).toLowerCase() : '';
  return TYPES[ext] ?? 'application/octet-stream';
}

const TYPES: Record<string, string> = {
  pdf: 'application/pdf',
  txt: 'text/plain',
  log: 'text/plain',
  md: 'text/markdown',
  csv: 'text/csv',
  tsv: 'text/tab-separated-values',
  html: 'text/html',
  htm: 'text/html',
  xml: 'application/xml',
  json: 'application/json',
  ics: 'text/calendar',
  eml: 'message/rfc822',
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  svg: 'image/svg+xml',
  bmp: 'image/bmp',
  tif: 'image/tiff',
  tiff: 'image/tiff',
  heic: 'image/heic',
  doc: 'application/msword',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  odt: 'application/vnd.oasis.opendocument.text',
  rtf: 'application/rtf',
  xls: 'application/vnd.ms-excel',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  ods: 'application/vnd.oasis.opendocument.spreadsheet',
  ppt: 'application/vnd.ms-powerpoint',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  odp: 'application/vnd.oasis.opendocument.presentation',
  zip: 'application/zip',
  gz: 'application/gzip',
  tar: 'application/x-tar',
  '7z': 'application/x-7z-compressed',
  rar: 'application/vnd.rar',
  mp3: 'audio/mpeg',
  m4a: 'audio/mp4',
  wav: 'audio/wav',
  ogg: 'audio/ogg',
  mp4: 'video/mp4',
  mov: 'video/quicktime',
  webm: 'video/webm',
};

/**
 * The bytes an attachment of `size` takes in the message as it goes: base64 in 76-character lines,
 * plus the part's headers. The cap counts this, not the file's own bytes, because that is what the
 * server's `SIZE` measures.
 */
export function attachmentEncodedBytes(size: number): number {
  const encoded = 4 * Math.ceil(Math.max(0, size) / 3);
  const lines = Math.ceil(encoded / 76);
  return encoded + lines * 2 + 220;
}

/**
 * One RFC 2231 parameter, folded for a header line: the encoded value in 60-character pieces, the
 * first as `name*=UTF-8''…` and the rest as `name*1*=…`. A value that needs no folding is one line.
 */
export function rfc2231(name: string, value: string): string {
  const encoded = encodeURIComponent(value).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
  const chunks = encoded.match(/.{1,60}/g) ?? [''];
  if (chunks.length === 1) return `${name}*=UTF-8''${chunks[0]}`;
  return chunks.map((chunk, i) => (i === 0 ? `${name}*0*=UTF-8''${chunk}` : `${name}*${i}*=${chunk}`)).join(';\r\n ');
}
