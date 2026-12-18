import type { MailAddress, MailComposeDraft, MailDraftView, MailForwardStart, MailReplyStart } from '../../../shared/mail.ts';
import { MAIL_MAX_ATTACHMENT_FILES, safeAttachmentName } from '../../../shared/mail-attachments.ts';
import { messageBytesWith } from '../attachments/index.ts';
import { MAX_MAIL_BYTES, parseMailContents } from '../mime.ts';
import { MailReplyError, type MailDraftInput, type MailReplies, type MailReplySent } from '../reply.ts';
import type { MailIo } from './deps.ts';

/**
 * The facade of writing mail: the drafts the person saves and decides, a reply by hand or by the
 * model, a reply to all, a forward and a new message. Each opens the store first and leaves the
 * reply engine to do the rest, so the service only names them.
 */
async function engine(io: MailIo, replies: MailReplies | null): Promise<MailReplies> {
  await io.ensureStore();
  if (!replies) throw new MailReplyError('no-store');
  return replies;
}

/** The person saves a draft as they write it (their own actor); it goes to the account's Drafts folder right after. */
export async function mailSaveDraft(io: MailIo, replies: MailReplies | null, input: MailDraftInput, personId: string): Promise<MailDraftView> {
  return await (await engine(io, replies)).save(input, { kind: 'person', id: personId });
}

/** «Descartar»: the draft is dropped, here and in the account. */
export async function mailDiscardDraft(io: MailIo, replies: MailReplies | null, id: string): Promise<MailDraftView> {
  return await (await engine(io, replies)).discard(id);
}

/** The person's «Enviar» of a draft: their click is the approval. */
export async function mailSendDraft(io: MailIo, replies: MailReplies | null, id: string, text?: string, o: { main?: boolean; seen?: string; anyway?: boolean; html?: string } = {}): Promise<MailReplySent> {
  return await (await engine(io, replies)).send(id, text, o);
}

/** Who a reply goes to and from, and its subject, for the editor. */
export async function mailReplyRecipient(io: MailIo, replies: MailReplies | null, messageId: string): Promise<MailReplyStart> {
  return await (await engine(io, replies)).recipient(messageId);
}

/** Who a reply to all goes to (the rest in Cc), and from whom, for the editor. */
export async function mailReplyAll(io: MailIo, replies: MailReplies | null, id: string): Promise<MailReplyStart & { cc: MailAddress[] }> {
  return await (await engine(io, replies)).replyAll(id);
}

/**
 * «Reenviar»: who wrote the original, its subject and its text (plain, as stored), for the window.
 * Its files come along: the raw message is read once (read-only, inside the mail cap), each file is
 * registered, and the ones that do not fit are named so the window can say which stay out.
 */
export async function mailForward(io: MailIo, replies: MailReplies | null, id: string): Promise<MailForwardStart> {
  const start = await (await engine(io, replies)).forward(id);
  if (!start.hasAttachments || !io.attachments || !io.bodies) return start;
  let raw: Buffer | null = null;
  try { raw = await io.bodies.raw(start.account, id); }
  catch { return start; }
  if (!raw) return start;
  let parts;
  try { parts = await parseMailContents(raw, { maxBytes: MAX_MAIL_BYTES }); }
  catch { return start; }
  const limit = io.attachmentLimit(start.account);
  const files: MailForwardStart['files'] = [];
  const skipped: string[] = [];
  for (const part of parts) {
    // An inline image of the HTML is not one of the message's files.
    if (part.related) continue;
    const name = safeAttachmentName(part.safeName ?? part.filename ?? 'adjunto');
    if (files.length >= MAIL_MAX_ATTACHMENT_FILES) { skipped.push(name); continue; }
    const total = messageBytesWith([...files, { size: part.content.byteLength }], 0, 0);
    if (total > limit) { skipped.push(name); continue; }
    try {
      const ref = await io.attachments.save(start.account, name, oneChunk(part.content), limit);
      files.push(ref);
    } catch { skipped.push(name); }
  }
  return { ...start, files, skipped, hasAttachments: start.hasAttachments && files.length === 0 };
}

/** The bytes of one forwarded file, as the sink that writes it expects them. */
async function* oneChunk(data: Buffer): AsyncIterable<Buffer> { yield data; }

/** «✦ Preparar borrador» in the window: the model's text for the editor, never stored nor sent. */
export async function mailPrepareCompose(io: MailIo, replies: MailReplies | null, accountId: string, instruction: string, o: { to?: string[]; subject?: string; message?: string } = {}): Promise<MailComposeDraft> {
  return await (await engine(io, replies)).prepareNew(accountId, instruction, o);
}

/** The person answered it elsewhere. */
export async function mailTakeDraft(io: MailIo, replies: MailReplies | null, id: string): Promise<MailDraftView> {
  return await (await engine(io, replies)).take(id);
}

/** The person ignores it: no answer goes out. */
export async function mailIgnoreDraft(io: MailIo, replies: MailReplies | null, id: string): Promise<MailDraftView> {
  return await (await engine(io, replies)).ignore(id);
}
