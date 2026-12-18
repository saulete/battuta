import { createHash } from 'node:crypto';
import type { StoreNewRecord } from '../../data-store.ts';
import type { MailAddress, ParsedMail } from '../../../shared/mail.ts';
import { cleanMailText, cleanOptional } from '../clean.ts';
import type { MailStoredMessage } from './specs.ts';

/** The deterministic id of a message row (MailStore's class comment says how it is made). */
export function messageIdOf(m: Pick<MailStoredMessage, 'account' | 'folder' | 'messageId' | 'date' | 'from' | 'subject' | 'size'>): string {
  const stable = m.messageId
    ? ['message', m.messageId]
    : ['fingerprint', m.date ?? 0, m.from?.address ?? '', m.subject, m.size];
  return createHash('sha256').update([m.account, m.folder, ...stable].join('\0')).digest('hex');
}

export function recordOf(m: MailStoredMessage, markExists: boolean): StoreNewRecord {
  const id = messageIdOf(m);
  return {
    id,
    scope: { kind: 'all' },
    data: {
      account: m.account,
      folder: m.folder,
      uid: m.uid,
      uidValidity: String(m.uidValidity),
      messageId: m.messageId,
      threadKey: threadKeyOf(m),
      inReplyTo: m.inReplyTo,
      references: m.references,
      replyTo: JSON.stringify(m.replyTo ?? []),
      date: m.date ?? m.receivedAt,
      receivedAt: m.receivedAt,
      from: m.from?.address ?? '',
      fromName: m.from?.name ?? null,
      to: JSON.stringify(m.to),
      cc: JSON.stringify(m.cc),
      deliveredTo: m.deliveredTo ?? null,
      subject: m.subject,
      snippet: m.snippet,
      text: m.text,
      html: m.html,
      attachments: JSON.stringify(m.attachments),
      hasAttachments: m.hasAttachments,
      remoteImages: m.remoteImages ?? 0,
      rules: m.rules ?? null,
      origin: m.origin ?? 'sync',
      preconnect: m.preconnect ?? false,
      sentFolder: m.sentFolder ?? false,
      size: m.size,
      // A message that already had a mark comes from a restore: it is not new, so no notice.
      notified: markExists ? true : m.notified ?? false,
      bodyMissing: m.bodyMissing === true,
    },
  };
}

export function markOf(m: MailStoredMessage, id: string): StoreNewRecord {
  // Read or starred as the account has it; a message read without its flags starts unread and unknown.
  const has = (flag: string): boolean => (m.flags ?? []).some((f) => f.toLowerCase() === flag);
  const known = m.flags !== undefined;
  return {
    id,
    scope: { kind: 'all' },
    data: {
      account: m.account,
      message: id,
      seen: has('\\seen'),
      flagged: has('\\flagged'),
      serverSeen: known ? has('\\seen') : null,
      serverFlagged: known ? has('\\flagged') : null,
      seenPending: false,
      flaggedPending: false,
      flagsPending: false,
      flaggedLocal: false,
      archived: false,
      discarded: false,
      receivedAt: m.receivedAt,
      threadKey: threadKeyOf(m) ?? '',
      subject: m.subject,
      fromName: m.from?.name ?? null,
      from: m.from?.address ?? '',
      snippet: m.snippet,
      hasAttachments: m.hasAttachments,
      folder: m.folder,
      category: m.category ?? 'normal',
      important: m.category === 'important' || m.important === true,
      reason: m.reason ?? null,
      manual: false,
      manualLabel: null,
      movedAt: 0,
      movedBy: null,
      movedByName: null,
      moveId: null,
      movePendingUntil: 0,
      classify: m.classify ?? 'pending',
      model: m.model ?? null,
      attempts: 0,
      /** 0: ready now; a later time protects a transient failure after a restart. */
      retryAt: 0,
      lastError: null,
      reviewAt: 0,
      preconnect: m.preconnect ?? false,
      sentFolder: m.sentFolder ?? false,
      textLength: Math.min(String(m.text ?? '').length, 4_000),
      bulk: false,
      // The pass says which copy this is; an import or another writer leaves it out, and their mail
      // is the inbox's.
      inbox: m.inbox ?? true,
      allMail: m.allMail ?? false,
      allHidden: m.allHidden ?? false,
      messageId: m.messageId ?? '',
    },
  };
}

/**
 * `ParsedMail` plus what only the account and the server know, ready for `writeBatch`. The one place
 * a parsed message becomes a row: every text it carries is cleaned for the store (no NUL or control,
 * no lone surrogate, cut by code points), so a message's odd bytes never fail the write of its whole
 * batch.
 */
/** The attachments as the store keeps them: their metadata, cleaned, never their content. */
export function attachmentsOf(mail: ParsedMail): MailStoredMessage['attachments'] {
  const one = (s: string): string => cleanMailText(s);
  return mail.attachments.map((x) => ({
    ...x,
    filename: cleanOptional(x.filename),
    safeName: cleanOptional(x.safeName),
    mimeType: one(x.mimeType),
    disposition: cleanOptional(x.disposition),
    contentId: cleanOptional(x.contentId),
    ...(x.method !== undefined ? { method: one(x.method) } : {}),
  }));
}

export function storedMessageOf(account: string, folder: string, uid: number, uidValidity: number, mail: ParsedMail, receivedAt: number): MailStoredMessage {
  const one = (s: string): string => cleanMailText(s);
  const address = (a: MailAddress): MailAddress => ({ name: cleanOptional(a.name), address: one(a.address) });
  return {
    account, folder, uid, uidValidity,
    messageId: cleanOptional(mail.messageId),
    inReplyTo: cleanOptional(mail.inReplyTo),
    references: cleanOptional(mail.references),
    date: mail.date,
    receivedAt,
    from: mail.from ? address(mail.from) : null,
    to: mail.to.map(address),
    replyTo: mail.replyTo.map(address),
    cc: mail.cc.map(address),
    deliveredTo: mail.deliveredTo,
    subject: one(mail.subject),
    snippet: cleanMailText(mail.snippet, { max: MAIL_SNIPPET_MAX }),
    text: cleanMailText(mail.text, { lines: true }),
    html: cleanOptional(mail.html, { lines: true }),
    attachments: attachmentsOf(mail),
    hasAttachments: mail.hasAttachments,
    size: mail.size,
  };
}

/** A snippet's length in code points (the parser's cap). */
const MAIL_SNIPPET_MAX = 240;

export function stateIdOf(account: string, folder: string): string {
  return createHash('sha256').update([account, folder, 'state'].join('\0')).digest('hex');
}

/** The per-UID failure counts saved as JSON; anything else in that field is ignored. */
export function importFailuresOf(value: unknown): Record<string, number> | undefined {
  if (typeof value !== 'string' || !value) return undefined;
  let raw: unknown;
  try { raw = JSON.parse(value); } catch { return undefined; }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const out: Record<string, number> = {};
  for (const [uid, count] of Object.entries(raw as Record<string, unknown>)) {
    if (/^\d+$/.test(uid) && Number.isInteger(count) && (count as number) > 0) out[uid] = count as number;
  }
  return Object.keys(out).length ? out : undefined;
}

/** The thread's root: the first reference, the message it answers, or its own id. */
export function threadKeyOf(m: Pick<MailStoredMessage, 'references' | 'inReplyTo' | 'messageId'>): string | null {
  const first = m.references?.trim().split(/\s+/)[0];
  return first || m.inReplyTo || m.messageId || null;
}
