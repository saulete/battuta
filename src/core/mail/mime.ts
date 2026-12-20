import { Worker } from 'node:worker_threads';
import PostalMime from 'postal-mime';
import { MailMimeError, type MailAddress, type MailAttachment, type MailMimeErrorCode, type ParsedMail } from '../../shared/mail.ts';
import { cutCodePoints } from './clean.ts';
import { htmlToText } from '../../shared/mail-html.ts';

/**
 * One raw message through `postal-mime`: MIME decoding, the plain text (or one made from the HTML),
 * the HTML as sent with a cap, attachment metadata and every header. It executes nothing and
 * sanitizes nothing: the body route sanitizes the HTML for its frame, the page never gets it, and an
 * assistant only gets the text.
 *
 * The parse runs in a worker of its own with a time limit: a hostile message never holds the server,
 * and the sync layer gets `MailMimeError('timeout')` when it takes too long. The maximum size is a
 * setting of the sync layer (10 MB by default here).
 */
export interface ParseMailOptions {
  /** A message bigger than this is refused before parsing (10 MB by default). */
  maxBytes?: number;
  /** The plain text kept (256 KB by default). */
  maxTextBytes?: number;
  /** The HTML kept, as sent (512 KB by default). */
  maxHtmlBytes?: number;
  /** How long the worker may take (10 s by default). */
  timeoutMs?: number;
  /** The files' own bytes for a forward or a received attachment; the worker returns them transferred. */
  contents?: boolean;
}
export const MAX_MAIL_BYTES = 10 * 1024 * 1024;
export const MAIL_PARSE_TIMEOUT_MS = 10_000;
/** The worker's heap: a 10 MB message may need ~520 MB; this keeps it from growing with the server. */
export const MIME_WORKER_MAX_MB = 768;
const MAX_BYTES = MAX_MAIL_BYTES;
const MAX_TEXT = 256 * 1024;
const MAX_HTML = 512 * 1024;
const MAX_HEADERS = 500;
const MAX_HEADER_VALUE = 8 * 1024;
const MAX_ADDRESSES = 100;
const MAX_SUBJECT = 2_000;
const MAX_SNIPPET = 240;
const MAX_NAME = 255;
const MAX_MIME_TYPE = 100;
const MAX_CONTENT_ID = 200;

/** One attachment's metadata and, only when a forward asks for it, its bytes. */
export interface MailAttachmentContent {
  filename: string | null;
  safeName: string | null;
  mimeType: string;
  /** Referenced from the HTML by its Content-ID: an inline image, not a file of the message. */
  related: boolean;
  content: Buffer;
}

/** The parse itself, for the worker (and for a caller that already has its own isolation). */
export async function parseMailHere(raw: string | Uint8Array, o: ParseMailOptions = {}): Promise<ParsedMail & { contents?: MailAttachmentContent[] }> {
  if (typeof raw !== 'string' && !(raw instanceof Uint8Array)) throw new MailMimeError('bad-mime', 'not text or bytes');
  const bytes = typeof raw === 'string' ? Buffer.byteLength(raw) : raw.byteLength;
  if (bytes > (o.maxBytes ?? MAX_BYTES)) throw new MailMimeError('too-big', `${bytes}`);
  let email: Awaited<ReturnType<typeof PostalMime.parse>>;
  try {
    email = await PostalMime.parse(raw, {
      maxNestingDepth: 50,
      maxHeadersSize: 2 * 1024 * 1024,
      maxPartCount: 5_000,
      maxRfc822NestingDepth: 5,
      maxForwardedAddresses: 2_000,
    });
  } catch (e) {
    const code = (e as { code?: unknown } | null)?.code;
    if (typeof code === 'string' && /^(EMAX|EBAD)/.test(code)) throw new MailMimeError('too-complex', code);
    throw new MailMimeError('bad-mime', e instanceof Error ? e.message : undefined);
  }

  // The HTML is cut before it becomes text: a hostile 1 MB of `<` never reaches the converter whole.
  const [html, htmlTruncated] = email.html === undefined ? [null, false] as const : truncate(email.html, o.maxHtmlBytes ?? MAX_HTML);
  const source = email.text?.length ? email.text : (html ? htmlToText(html) : '');
  const [text, textTruncated] = truncate(wellFormed(source), o.maxTextBytes ?? MAX_TEXT);

  // A header called `__proto__` or `constructor` is data, not a property of this object.
  const headers: Record<string, string[]> = Object.create(null);
  for (const h of email.headers.slice(0, MAX_HEADERS)) {
    (headers[h.key] ??= []).push(wellFormed(h.value).slice(0, MAX_HEADER_VALUE));
  }

  const attachments = email.attachments.map(attachmentOf);
  const contents = o.contents ? email.attachments.map(contentOf) : undefined;
  const parsedFrom = email.from as { group?: { address?: string }[] } | undefined;
  const fromGroup = !!parsedFrom?.group?.length;
  const fromCount = fromGroup ? parsedFrom!.group!.length : fromCountOf(email.headers);
  return {
    messageId: cleanId(email.messageId),
    inReplyTo: cleanId(email.inReplyTo),
    references: cleanId(email.references),
    date: dateOf(email.date),
    from: addressOf(email.from),
    fromGroup,
    fromCount,
    replyTo: addressesOf(email.replyTo),
    to: addressesOf(email.to),
    cc: addressesOf(email.cc),
    bcc: addressesOf(email.bcc),
    returnPath: cleanId(email.returnPath),
    deliveredTo: cleanId(email.deliveredTo),
    subject: cleanText(email.subject ?? '', MAX_SUBJECT),
    text,
    html: html === null ? null : wellFormed(html),
    textTruncated,
    htmlTruncated,
    snippet: snippetOf(text),
    headers,
    attachments: attachments.slice(0, 100),
    attachmentsTruncated: attachments.length > 100,
    hasAttachments: attachments.length > 0,
    ...(contents ? { contents } : {}),
    size: bytes,
  };
}

/**
 * The files of one message, bytes included, for a forward or a received attachment: the same
 * parser, caps and worker deadline as `parseMail`, with each file's bytes transferred back to this
 * thread. The raw was already limited by the caller; the worker still keeps a hostile message from
 * holding the server.
 */
export async function parseMailContents(raw: string | Uint8Array, o: ParseMailOptions = {}): Promise<MailAttachmentContent[]> {
  const mail = await parseInWorker(raw, { ...o, contents: true });
  return mail.contents ?? [];
}

/**
 * The parse the sync layer calls: the same function in a worker with a time limit. A message over
 * the size, or one that takes too long, is a `MailMimeError` and never holds the server.
 */
export async function parseMail(raw: string | Uint8Array, o: ParseMailOptions = {}): Promise<ParsedMail> {
  return await parseInWorker(raw, { ...o, contents: false });
}

type WorkerMail = ParsedMail & { contents?: MailAttachmentContent[] };

async function parseInWorker(raw: string | Uint8Array, o: ParseMailOptions): Promise<WorkerMail> {
  if (typeof raw !== 'string' && !(raw instanceof Uint8Array)) throw new MailMimeError('bad-mime', 'not text or bytes');
  const bytes = typeof raw === 'string' ? Buffer.byteLength(raw) : raw.byteLength;
  if (bytes > (o.maxBytes ?? MAX_BYTES)) throw new MailMimeError('too-big', `${bytes}`);
  const body = typeof raw === 'string' ? Buffer.from(raw) : Buffer.from(raw);
  return await new Promise<WorkerMail>((resolve, reject) => {
    let done = false;
    let worker: Worker | null = null;
    const finish = (fn: () => void): void => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      void worker?.terminate().catch(() => undefined);
      fn();
    };
    const timer = setTimeout(() => finish(() => reject(new MailMimeError('timeout'))), o.timeoutMs ?? MAIL_PARSE_TIMEOUT_MS);
    timer.unref?.();
    try {
      worker = new Worker(new URL('./mime-worker.ts', import.meta.url), {
        workerData: {
          raw: body,
          options: {
            maxBytes: o.maxBytes, maxTextBytes: o.maxTextBytes, maxHtmlBytes: o.maxHtmlBytes,
            ...(o.contents ? { contents: true } : {}),
          },
        },
        resourceLimits: { maxOldGenerationSizeMb: MIME_WORKER_MAX_MB },
      });
    } catch (e) {
      finish(() => reject(new MailMimeError('worker', e instanceof Error ? e.message : undefined)));
      return;
    }
    worker.once('message', (m: unknown) => {
      const r = m as { ok?: boolean; mail?: WorkerMail; code?: string; detail?: string } | null;
      if (r?.ok && r.mail) finish(() => resolve(withContentsBuffers(r.mail!)));
      else finish(() => reject(new MailMimeError(codeOf(r?.code), r?.detail)));
    });
    worker.once('error', (e: Error) => finish(() => reject(new MailMimeError('worker', e.message))));
    worker.once('exit', (code) => { if (!done) finish(() => reject(new MailMimeError('worker', `worker exit ${code}`))); });
  });
}

/** The transferred bytes arrive as views; wrap them as Buffers without copying them again. */
function withContentsBuffers(mail: WorkerMail): WorkerMail {
  if (!mail.contents) return mail;
  return {
    ...mail,
    contents: mail.contents.map((part) => {
      const content = part.content as unknown;
      if (Buffer.isBuffer(content)) return part;
      const view = content as Uint8Array;
      return { ...part, content: Buffer.from(view.buffer, view.byteOffset, view.byteLength) };
    }),
  };
}

function codeOf(v: unknown): MailMimeErrorCode {
  return v === 'too-big' || v === 'too-complex' || v === 'timeout' || v === 'bad-mime' || v === 'worker' ? v : 'bad-mime';
}

function cleanId(v: string | undefined): string | null {
  const s = v ? cleanText(v, 998) : '';
  return s ? s : null;
}

/** Text shown to a person or used as a name: no controls and no direction overrides. */
function cleanText(v: string, max: number): string {
  return wellFormed(v)
    .replace(/[\u0000-\u001f\u007f\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, '')
    .slice(0, max)
    .trim();
}

/** A lone surrogate is not valid text for the data store: U+FFFD says the character was lost. */
function wellFormed(v: string): string {
  return v.replace(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g, '\uFFFD');
}

function dateOf(v: string | undefined): number | null {
  if (!v) return null;
  const n = Date.parse(v);
  return Number.isFinite(n) ? n : null;
}

function addressOf(a: { name?: string; address?: string; group?: unknown } | undefined): MailAddress | null {
  if (!a?.address) return null;
  const address = cleanText(a.address, 320);
  if (!address) return null;
  return { name: cleanText(a.name ?? '', MAX_NAME) || null, address };
}

/** The mailboxes in the raw From header, outside quotes, angle brackets and comments. */
function fromCountOf(headers: { key: string; value: string }[]): number {
  const value = headers.find((h) => h.key.toLowerCase() === 'from')?.value ?? '';
  if (!value.trim()) return 0;
  let count = 1;
  let quote = false;
  let angle = 0;
  let depth = 0;
  let escaped = false;
  for (const ch of value) {
    if (escaped) { escaped = false; continue; }
    if (ch === '\\') { escaped = true; continue; }
    if (quote) { if (ch === '"') quote = false; continue; }
    if (depth > 0) {
      if (ch === '(') depth++;
      else if (ch === ')') depth--;
      continue;
    }
    if (ch === '"') { quote = true; continue; }
    if (ch === '(') { depth = 1; continue; }
    if (ch === '<') { angle++; continue; }
    if (ch === '>' && angle > 0) { angle--; continue; }
    if (ch === ',' && angle === 0) count++;
  }
  return count;
}

function addressesOf(list: { name?: string; address?: string; group?: { name?: string; address: string }[] }[] | undefined): MailAddress[] {
  const out: MailAddress[] = [];
  for (const a of list ?? []) {
    if (a.address) {
      const one = addressOf(a);
      if (one) out.push(one);
    } else for (const member of a.group ?? []) {
      const one = addressOf(member);
      if (one) out.push(one);
    }
    if (out.length >= MAX_ADDRESSES) break;
  }
  return out.slice(0, MAX_ADDRESSES);
}

function attachmentOf(a: {
  filename: string | null; mimeType: string; disposition: string | null; related?: boolean;
  contentId?: string; method?: string; content: ArrayBuffer | Uint8Array | string; encoding?: 'base64' | 'utf8';
}): MailAttachment {
  const size = typeof a.content === 'string'
    ? (a.encoding === 'base64' ? Buffer.from(a.content, 'base64').byteLength : Buffer.byteLength(a.content, 'utf8'))
    : a.content.byteLength;
  const filename = a.filename ? cleanText(a.filename, MAX_NAME) || null : null;
  return {
    filename,
    safeName: safeFilename(filename),
    mimeType: cleanText(a.mimeType, MAX_MIME_TYPE).toLowerCase() || 'application/octet-stream',
    disposition: a.disposition ? cleanText(a.disposition, 30) || null : null,
    related: a.related === true,
    contentId: a.contentId ? cleanText(a.contentId, MAX_CONTENT_ID) || null : null,
    size,
    ...(a.method ? { method: cleanText(a.method, 30) } : {}),
  };
}

/** The same file with its bytes, for the one forward that copies them. */
function contentOf(a: {
  filename: string | null; mimeType: string; related?: boolean; content: ArrayBuffer | Uint8Array | string; encoding?: 'base64' | 'utf8';
}): MailAttachmentContent {
  const filename = a.filename ? cleanText(a.filename, MAX_NAME) || null : null;
  const source = typeof a.content === 'string'
    ? (a.encoding === 'base64' ? Buffer.from(a.content, 'base64') : Buffer.from(a.content, 'utf8'))
    : a.content instanceof ArrayBuffer ? new Uint8Array(a.content) : a.content;
  // A Buffer of its own, not from the shared pool: the worker transfers its ArrayBuffer to the parent.
  const content = Buffer.allocUnsafeSlow(source.byteLength);
  content.set(source);
  return {
    filename,
    safeName: safeFilename(filename),
    mimeType: cleanText(a.mimeType, MAX_MIME_TYPE).toLowerCase() || 'application/octet-stream',
    related: a.related === true,
    content,
  };
}

/** The last part of the path, with no control or direction characters, for a file name. */
function safeFilename(v: string | null): string | null {
  if (!v) return null;
  const base = v.replace(/\\/g, '/').split('/').at(-1) ?? '';
  const cleaned = cleanText(base, 1000).replace(/^\.+/, '').replace(/[. ]+$/g, '').trim();
  return cleaned ? cleaned.slice(0, MAX_NAME) : null;
}

/** A cap by UTF-8 bytes, never splitting a surrogate pair by accident. */
function truncate(s: string, max: number): [string, boolean] {
  if (Buffer.byteLength(s, 'utf8') <= max) return [s, false];
  let out = '';
  let used = 0;
  for (const ch of s) {
    const n = Buffer.byteLength(ch, 'utf8');
    if (used + n > max) break;
    out += ch;
    used += n;
  }
  return [out, true];
}

/** A short line: spaces folded, cut by code points (a `slice` could split an emoji in two). */
function snippetOf(text: string): string {
  return cutCodePoints(text.toWellFormed().replace(/\s+/g, ' ').trim(), MAX_SNIPPET);
}
