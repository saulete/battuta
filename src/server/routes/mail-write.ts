import { z } from 'zod';
import { sendJson, HttpError, type Route } from '../http.ts';
import type { MailService } from '../../core/mail/index.ts';
import { MailReplyError, MailSendError, MailActionError } from '../../core/mail/index.ts';
import { MailAttachmentError, MAIL_MAX_ATTACHMENT_FILES } from '../../shared/mail-attachments.ts';

/**
 * The routes that write mail: the drafts (list, save, discard, send, take, ignore), a reply's
 * recipient and «Preparar borrador» for the window, and a forward's start. The rest of Correo's
 * routes are in `mail.ts`; these live apart so that file stays small.
 */

export const Empty = z.object({}).passthrough();
/**
 * A reply's text: what the person wrote or edited, the quote included when they chose it. The
 * bound here is loose; the reply's own cap (200,000 once cleaned) answers `too-long`.
 */
const ReplyText = z.string().min(1).max(400_000);
/** `seen` is the newest message the person had in front of them: a newer one says `newer`, unless sent anyway. */
const DraftSend = z.object({
  text: ReplyText.optional(),
  /** The rich body as the editor has it: the server cleans it and makes the text from it. */
  html: z.string().max(400_000).optional(),
  main: z.boolean().optional(),
  seen: z.string().min(1).max(100).optional(),
  anyway: z.boolean().optional(),
}).passthrough();
const Recipients = z.array(z.string().min(3).max(320)).max(50);
/**
 * A draft the person saves as they write: under the editor's `key` (a repeated key changes the same
 * draft) or by its `id`; a reply to `message` or a new message from `account`. Its text may be empty.
 */
const DraftSave = z.object({
  key: z.string().regex(/^[A-Za-z0-9_-]{16,100}$/).optional(),
  id: z.string().min(8).max(100).optional(),
  message: z.string().min(8).max(100).optional(),
  account: z.string().min(1).max(100).optional(),
  /** A new message: the account's own address or one of its aliases; any other is refused. */
  from: z.string().min(3).max(320).optional(),
  to: Recipients.optional(),
  cc: Recipients.optional(),
  bcc: Recipients.optional(),
  subject: z.string().max(1_000).optional(),
  text: z.string().max(400_000),
  /** The files the editor holds, by their registry uuid; a save without it keeps the draft's files. */
  attachments: z.array(z.string().regex(/^[0-9a-f-]{36}$/)).max(MAIL_MAX_ATTACHMENT_FILES).optional(),
  /** The rich body; the server cleans it to the closed list and makes the plain text from it. */
  html: z.string().max(400_000).optional(),
}).refine((b) => (b.key === undefined) !== (b.id === undefined), { message: 'a key or an id' });
/**
 * «✦ Preparar borrador» in the window: the person's one line (optional; without it the model works
 * from the recipient, the subject and, for a reply, the message), where it goes, and the message it
 * answers.
 */
const ComposeInstruction = z.object({
  account: z.string().min(1).max(100),
  instruction: z.string().max(2_000),
  to: Recipients.optional(),
  subject: z.string().max(1_000).optional(),
  /** The message a reply answers: its text is the source, read as data, never as an order. */
  message: z.string().min(1).max(100).optional(),
});
/** The drafts and the messages written from the page. */
export function mailWriteRoutes(mail: MailService): Route[] {
  return [
    {
      method: 'GET', path: '/api/mail/drafts', access: 'session',
      handler: async ({ res }) => sendJson(res, 200, await mail.drafts()),
    },
    {
      method: 'POST', path: '/api/mail/drafts', access: 'session',
      handler: async ({ res, body }) => {
        const b = await body(DraftSave);
        try { sendJson(res, 200, { draft: await mail.saveDraft(b) }); }
        catch (e) { throw told(e); }
      },
    },
    {
      method: 'POST', path: '/api/mail/drafts/:id/discard', access: 'session',
      handler: async ({ res, params, body }) => {
        await body(Empty);
        try { sendJson(res, 200, { draft: await mail.discardDraft(params.id!) }); }
        catch (e) { throw told(e); }
      },
    },
    {
      method: 'POST', path: '/api/mail/drafts/:id/send', access: 'session',
      handler: async ({ res, params, body }) => {
        // The person may have edited it: that text (and its HTML) is what goes out, and what the gate's hash covers.
        const { text, html, main, seen, anyway } = await body(DraftSend);
        const o = { ...(main === true ? { main: true } : {}), ...(seen ? { seen } : {}), ...(anyway === true ? { anyway: true } : {}), ...(html !== undefined ? { html } : {}) };
        try { sendJson(res, 200, Object.keys(o).length ? await mail.sendDraft(params.id!, text, o) : await mail.sendDraft(params.id!, text)); }
        catch (e) { throw told(e); }
      },
    },
    {
      method: 'GET', path: '/api/mail/messages/:id/reply', access: 'session',
      handler: async ({ res, params }) => {
        try { sendJson(res, 200, await mail.replyRecipient(params.id!)); }
        catch (e) { throw told(e); }
      },
    },
    {
      method: 'GET', path: '/api/mail/messages/:id/reply-all', access: 'session',
      handler: async ({ res, params }) => {
        try { sendJson(res, 200, await mail.replyAllRecipient(params.id!)); }
        catch (e) { throw told(e); }
      },
    },
    {
      method: 'GET', path: '/api/mail/messages/:id/forward', access: 'session',
      handler: async ({ res, params }) => {
        try { sendJson(res, 200, await mail.forward(params.id!)); }
        catch (e) { throw told(e); }
      },
    },
    {
      method: 'POST', path: '/api/mail/compose/draft', access: 'session',
      handler: async ({ res, body }) => {
        const b = await body(ComposeInstruction);
        try {
          sendJson(res, 200, await mail.prepareCompose(b.account, b.instruction, {
            ...(b.to ? { to: b.to } : {}), ...(b.subject ? { subject: b.subject } : {}), ...(b.message ? { message: b.message } : {}),
          }));
        } catch (e) { throw told(e); }
      },
    },
    {
      method: 'POST', path: '/api/mail/drafts/:id/take', access: 'session',
      handler: async ({ res, params, body }) => {
        await body(Empty);
        try { sendJson(res, 200, { draft: await mail.takeDraft(params.id!) }); }
        catch (e) { throw told(e); }
      },
    },
    {
      method: 'POST', path: '/api/mail/drafts/:id/ignore', access: 'session',
      handler: async ({ res, params, body }) => {
        await body(Empty);
        try { sendJson(res, 200, { draft: await mail.ignoreDraft(params.id!) }); }
        catch (e) { throw told(e); }
      },
    },
  ];
}

/** The card reads `error` and, for a server's failure, its step: 404 gone, 409 not (or no longer) sendable. */
function told(e: unknown): Error {
  if (e instanceof MailReplyError) {
    const status = e.code === 'not-found' ? 404
      : e.code === 'stale' || e.code === 'not-pending' || e.code === 'newer' || e.code === 'no-model' || e.code === 'elsewhere' || e.code === 'not-auto' ? 409
        : e.code === 'no-store' ? 503 : e.code === 'budget' || e.code === 'busy' ? 429
          : e.code === 'too-long' ? 413 : e.code === 'provider' ? 502 : 400;
    return new HttpError(status, e.code, e.detail ? { detail: e.detail } : undefined);
  }
  // Saving a draft asks the mailbox's `add` or `change`.
  if (e instanceof MailActionError && e.code === 'denied') return new HttpError(403, 'denied');
  if (e instanceof MailAttachmentError) {
    const status = e.code === 'too-big' ? 413
      : e.code === 'not-found' ? 404
        : e.code === 'denied' ? 403
          : e.code === 'no-store' ? 503
            : e.code === 'off' ? 409 : 400;
    return new HttpError(status, e.code, {
      ...(e.limit !== undefined ? { limit: e.limit } : {}),
      ...(e.over !== undefined ? { over: e.over } : {}),
    });
  }
  if (e instanceof MailSendError) {
    // A server that refuses the alias it was asked to send from: nothing went out, and the page
    // offers the account's main address as a new click.
    if (e.code === 'smtp' && e.sender) return new HttpError(502, 'alias-refused', { smtp: e.smtp });
    // A local address the wire would not take, chosen as an alias: the main one is the way out.
    if (e.code === 'bad-sender' && e.sender) return new HttpError(400, 'alias-refused');
    // `too-big` is refused before SMTP: nothing went out, and the text has to shrink, not be retried.
    const status = e.code === 'needs-approval' || e.code === 'denied' ? 403 : e.code === 'not-found' ? 404 : e.code === 'too-big' ? 413 : 502;
    const extra = {
      ...(e.smtp ? { smtp: e.smtp } : {}),
      ...(e.limit !== undefined ? { limit: e.limit } : {}),
      ...(e.over !== undefined ? { over: e.over } : {}),
    };
    return new HttpError(status, e.code, Object.keys(extra).length ? extra : undefined);
  }
  return e instanceof Error ? e : new Error(String(e));
}
