import { MAIL_ATTACHMENT_KEEP_MS, MAIL_DEFAULT_MESSAGE_BYTES, MailAttachmentError, safeAttachmentName, type MailAttachmentRef } from '../../../shared/mail-attachments.ts';
import type { DataStore } from '../../data-store.ts';
import { MailAttachmentFiles, type MailAttachmentIo } from '../attachments/index.ts';
import { mailboxOwner } from '../access.ts';
import { MailBodyError } from '../bodies.ts';
import { ImapError } from '../imap.ts';
import { MAX_MAIL_BYTES, parseMailContents } from '../mime.ts';
import type { MailIo } from './deps.ts';
import { parseMailAttachments } from './rows.ts';

/**
 * The files of a message before it is sent: the registry, the ceiling the page checks, the upload
 * the person's own account takes, and the daily sweep of a file no open draft names. The disk piece
 * is `attachments/`; this is the mail service's door to it, so `service.ts` stays a facade.
 */
export function createAttachmentFiles(o: {
  store: DataStore | null | undefined;
  attachments: MailAttachmentIo | undefined;
  person: { id: string; name: string };
  now?: () => number;
}): MailAttachmentFiles | null {
  return o.store && o.attachments
    ? new MailAttachmentFiles({ store: o.store, person: o.person, io: o.attachments, ...(o.now ? { now: o.now } : {}) })
    : null;
}

/** The message's cap for an account: the product's, or the SMTP `SIZE` when smaller. */
export function attachmentLimit(io: MailIo, accountId: string): number {
  return Math.min(io.d.maxMessageBytes ?? MAIL_DEFAULT_MESSAGE_BYTES, io.sending().sizeLimit(accountId) ?? Infinity);
}
export async function uploadAttachment(
  io: MailIo, accountId: string, name: string, chunks: AsyncIterable<Buffer>,
): Promise<{ attachment: MailAttachmentRef; limit: number }> {
  if (!io.started() || !io.d.moduleOn()) throw new MailAttachmentError('off');
  await io.ensureStore();
  if (!io.attachments) throw new MailAttachmentError('no-store');
  const account = io.accounts.account(accountId);
  if (!account || mailboxOwner(account, io.d.principalId) !== io.d.principalId) throw new MailAttachmentError('not-found');
  if (io.access && io.access.check(account, { kind: 'person', id: io.d.principalId }, 'add').decision !== 'yes') throw new MailAttachmentError('denied');
  const limit = io.attachmentLimit(accountId);
  const attachment = await io.attachments.save(accountId, name, chunks, limit);
  return { attachment, limit };
}

/** At a start and once a day: a file with no open draft after its keep time goes, with its row. */
export async function sweepAttachments(io: MailIo): Promise<number> {
  if (!io.attachments?.isOpen()) return 0;
  const before = (io.d.now ?? Date.now)() - MAIL_ATTACHMENT_KEEP_MS;
  return await io.attachments.sweep(before, async (id) => {
    const row = await io.draftStore?.get(id).catch(() => null);
    return !!row && (row.state === 'pending' || row.state === 'stale' || row.state === 'unknown' || row.state === 'sending');
  });
}

/** One file of a message that arrived, as the reader opens it. */
export interface MailReceivedAttachment { name: string; type: string; content: Buffer }

/**
 * A file of a received message, by its place in the message's list: Battuta keeps only its
 * metadata, so the bytes come from the account (read-only, inside the mail cap, the same epoch and
 * Message-ID). The part found must be the one the card names (same type and size); otherwise, or
 * when the message is no longer on the server, it is `not-found`, never another file.
 */
export async function readReceivedAttachment(io: MailIo, messageId: string, index: number): Promise<MailReceivedAttachment> {
  await io.ensureStore();
  if (!io.store?.isOpen()) throw new MailAttachmentError('no-store');
  const row = await io.store.message(messageId);
  const account = row ? io.accounts.account(String(row.data.account ?? '')) : null;
  if (!row || !account || mailboxOwner(account, io.d.principalId) !== io.d.principalId) throw new MailAttachmentError('not-found');
  if (io.access && io.access.check(account, { kind: 'person', id: io.d.principalId }, 'see').decision !== 'yes') throw new MailAttachmentError('denied');
  const listed = parseMailAttachments(row.data.attachments)[index];
  if (!listed) throw new MailAttachmentError('not-found');
  if (!io.bodies) throw new MailAttachmentError('no-store');
  let raw: Buffer | null;
  try { raw = await io.bodies.raw(account.id, messageId); }
  catch (e) {
    if (e instanceof MailBodyError) throw new MailAttachmentError('denied');
    // The UID answers nothing: the message left the folder (another program moved or deleted it).
    if (e instanceof ImapError && (e.code === 'bad-response' || e.code === 'no')) throw new MailAttachmentError('not-found');
    throw e;
  }
  if (!raw) throw new MailAttachmentError('not-found');
  const part = (await parseMailContents(raw, { maxBytes: MAX_MAIL_BYTES }))[index];
  if (!part || part.mimeType !== listed.mimeType || part.content.byteLength !== listed.size) throw new MailAttachmentError('not-found');
  return { name: safeAttachmentName(listed.safeName ?? listed.filename ?? 'adjunto'), type: listed.mimeType, content: part.content };
}
