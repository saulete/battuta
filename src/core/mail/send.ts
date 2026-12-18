import { createHash, randomBytes } from 'node:crypto';
import type { ConnectionOptions } from 'node:tls';
import type { Actor, Decision } from '../access.ts';
import { MAIL_DEFAULT_MESSAGE_BYTES, MAIL_MAX_ATTACHMENT_FILES, safeAttachmentName } from '../../shared/mail-attachments.ts';
import { assertParts, mailBody, withAttachments, type MailAttachmentPart } from './attachments/index.ts';
import { MailAccountError, MailAccounts } from './accounts.ts';
import { connectSmtp } from './connect.ts';
import { MailOAuthError } from './oauth.ts';
import type { MailAccountView } from './settings.ts';
import { SmtpClient, SmtpError, mailbox, wireBytes } from './smtp.ts';
import { outgoingBody, type OutgoingBody } from './outgoing-html/index.ts';

/**
 * Sending mail through an account's SMTP server. Nothing goes out without a `yes` from the gate: the
 * default one always answers `ask`, so a caller needs the person's «Enviar» (the access model answers
 * it with the mailbox's permission). A failure is told with its code and is never retried; a send
 * leaves one line in the audit sink (the account, how many recipients and the Message-ID), never in
 * a local row and never with the body or a full address.
 *
 * The Message-ID is signed with this person's own key, so a copy that comes back from the account is
 * recognized as ours by the rules, and a mark copied from outside is not.
 */
export type MailSendErrorCode =
  | 'not-found' | 'no-smtp' | 'off' | 'needs-approval' | 'denied' | 'secrets' | 'bad-recipient' | 'bad-sender'
  | 'too-many-recipients' | 'bad-subject' | 'bad-body' | 'bad-references' | 'too-big' | 'changed' | 'unknown' | 'smtp';

export class MailSendError extends Error {
  readonly code: MailSendErrorCode;
  /** The SMTP step that failed, when the failure is the server's. */
  readonly smtp?: SmtpError['code'];
  /** The recipient the server refused, when it refused one. */
  readonly recipient?: string;
  /** The alias the server refused to send from, when that is what happened. */
  readonly sender?: string;
  /** The hash of the message an approval is for, with `needs-approval`. */
  readonly hash?: string;
  /** The message's cap in bytes, when it did not fit. */
  readonly limit?: number;
  /** How many bytes over that cap, when it did not fit. */
  readonly over?: number;
  constructor(code: MailSendErrorCode, smtp?: SmtpError['code'], recipient?: string, hash?: string, sender?: string, limit?: number, over?: number) {
    super(smtp ? `${code}: ${smtp}` : code);
    this.name = 'MailSendError';
    this.code = code;
    if (smtp) this.smtp = smtp;
    if (recipient) this.recipient = recipient;
    if (hash) this.hash = hash;
    if (sender) this.sender = sender;
    if (limit !== undefined) this.limit = limit;
    if (over !== undefined) this.over = over;
  }
}

/** What a caller asks to send: the envelope always comes from the account or one of its aliases. */
export interface MailSendMessage {
  to: string[];
  cc?: string[];
  bcc?: string[];
  subject: string;
  /**
   * The account's own address or one of its aliases; absent: the main one. Anything else is refused:
   * a reply never goes out from an address that only appeared in the mail it answers.
   */
  from?: string;
  /** One of the two, or both (the message goes as `multipart/alternative`). */
  text?: string;
  html?: string;
  /** The files, already read: the message goes as `multipart/mixed` around the text. */
  attachments?: MailAttachmentPart[];
  inReplyTo?: string | null;
  references?: string | null;
  /**
   * The Message-ID, when the caller fixed it before sending (a routine's send writes it down first,
   * so a restart can say which message may have gone); absent, a new one.
   */
  messageId?: string;
  /** Sent by a routine, not typed by the person: `Auto-Submitted: auto-generated` (RFC 3834). */
  autoSubmitted?: boolean;
}

/** A new Message-ID for a message from this address: random, under its domain. */
export function newMessageId(from: string, random: (bytes: number) => Buffer = randomBytes): string {
  return `<battuta-${random(16).toString('hex')}@${from.slice(from.lastIndexOf('@') + 1)}>`;
}

/** What the gate sees of the composed message: the approval only fits this exact one. */
export interface MailApproval { hash: string }

/** Who decides whether this actor may send this (composed) message from this mailbox. */
export interface MailSendGate {
  decide(account: MailAccountView, actor: Actor, message: MailApproval): Decision | Promise<Decision>;
}

/** The gate of this delivery: nothing is sent until the person says so. */
export const ASK_EVERY_TIME: MailSendGate = { decide: () => 'ask' };

export interface MailSendAudit {
  at: number;
  principal: string;
  action: string;
  detail?: string;
}

export interface MailSendDeps {
  accounts: MailAccounts;
  /** The person of this data folder: the audit's line. */
  principalId: string;
  gate?: MailSendGate;
  audit?: (event: MailSendAudit) => Promise<void> | void;
  /** Whether the mail module is on now: a send while off is refused, never queued. */
  enabled?: () => boolean;
  /** TLS options for the local test server; the app never sets `rejectUnauthorized: false`. */
  tls?: ConnectionOptions;
  /** The name the certificate is checked against, when it is not the host (a local test server). */
  servername?: string;
  now?: () => number;
  /** The random part of the Message-ID; tests fix it. */
  random?: (bytes: number) => Buffer;
  /**
   * After the server took the message: its copy in Sent of a mailbox that syncs. Best effort, never
   * part of the send's result, and silent when the mailbox does not sync.
   */
  sent?: (account: MailAccountView, mail: { messageId: string; data: string; copy: string }) => Promise<unknown> | void;
  maxRecipients?: number;
  maxMessageBytes?: number;
  /** The SIZE the account's SMTP announced, for the screens' cap; null when it did not say one. */
  onSizeLimit?: (accountId: string, bytes: number | null) => void;
  maxTextBytes?: number;
  maxHtmlBytes?: number;
  connectTimeoutMs?: number;
  commandTimeoutMs?: number;
  /** The whole send, from the connection to the final dot: a slow server cannot hold it forever. */
  totalTimeoutMs?: number;
}

export interface MailSent {
  account: string;
  messageId: string;
  /** The address it went out from: the account's own or one of its aliases. */
  from: string;
  recipients: number;
  /** The hash of the message as it went; an approval for another one does not fit. */
  hash: string;
}

const MAX_SUBJECT = 400;
const MAX_TEXT = 256 * 1024;
/** The bytes a text body may carry: a reply measures itself against it before sending. */
export const MAIL_MAX_TEXT_BYTES = MAX_TEXT;
const MAX_HTML = 512 * 1024;
const MAX_REFERENCES = 20;
const MAX_RECIPIENTS = 50;
const TOTAL_MS = 120_000;

export class MailSender {
  private readonly d: MailSendDeps;

  constructor(d: MailSendDeps) { this.d = d; }

  /**
   * One message, one attempt. The actor is who sends (the person, or a session that works for them:
   * there is no implicit person). The approval, when given, is the hash of a composed message and
   * only fits that one. The gate answers next: `ask` throws `needs-approval`, `no` throws `denied`.
   * A failure throws with its step and leaves its audit line; nothing is sent twice.
   */
  async send(accountId: string, message: MailSendMessage, actor: Actor, approval?: MailApproval): Promise<MailSent> {
    if (this.d.enabled && !this.d.enabled()) throw new MailSendError('off');
    const account = this.d.accounts.account(accountId);
    if (!account) throw new MailSendError('not-found');
    if (!account.smtp) throw new MailSendError('no-smtp');
    const principal = actor.kind === 'person' ? actor.id : (actor.for ?? actor.id);
    const composed = this.compose(account, message);
    const main = senderAddress(account.address);
    if (approval && approval.hash !== composed.hash) throw new MailSendError('changed');
    const verdict = await (this.d.gate ?? ASK_EVERY_TIME).decide(account, actor, { hash: composed.hash });
    if (verdict !== 'yes') {
      await this.record(principal, verdict === 'ask' ? 'mail.send.waiting' : 'mail.send.refused', accountId);
      throw new MailSendError(verdict === 'ask' ? 'needs-approval' : 'denied', undefined, undefined, verdict === 'ask' ? composed.hash : undefined);
    }
    let client: SmtpClient;
    try {
      client = await connectSmtp(account, this.d.accounts, {
        ...(this.d.tls ? { tls: this.d.tls } : {}),
        ...(this.d.servername ? { servername: this.d.servername } : {}),
        ...(this.d.connectTimeoutMs ? { connectTimeoutMs: this.d.connectTimeoutMs } : {}),
        ...(this.d.commandTimeoutMs ? { commandTimeoutMs: this.d.commandTimeoutMs } : {}),
        maxMessageBytes: this.d.maxMessageBytes ?? MAIL_DEFAULT_MESSAGE_BYTES,
        ...(this.d.maxRecipients ? { maxRecipients: this.d.maxRecipients } : {}),
      });
    } catch (e) {
      // No password, or no sign-in: nothing was sent, and the inbox says what to fix.
      if (e instanceof MailAccountError || e instanceof MailOAuthError) throw new MailSendError('secrets');
      const code = e instanceof SmtpError ? e.code : 'connect';
      await this.record(principal, 'mail.send.failed', `${account.id} ${code}`);
      throw new MailSendError('smtp', code);
    }
    // The message as it goes must fit what the server announced, or the product allows.
    const announced = client.maxSize();
    this.d.onSizeLimit?.(account.id, announced);
    const cap = this.d.maxMessageBytes ?? MAIL_DEFAULT_MESSAGE_BYTES;
    const limit = announced === null ? cap : Math.min(cap, announced);
    const wire = wireBytes(composed.data);
    if (wire > limit) {
      client.close();
      await this.record(principal, 'mail.send.failed', `${account.id} too-big`);
      throw new MailSendError('too-big', undefined, undefined, undefined, undefined, limit, wire - limit);
    }
    let sent: MailSent | null = null;
    try {
      const work = client.send({ from: composed.from, to: composed.envelope, data: composed.data });
      work.catch(() => {}); // the deadline may end the race first; its rejection is still handled
      let timer: NodeJS.Timeout | undefined;
      const deadline = new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          const unknown = client.hasSentData();
          client.close();
          reject(unknown ? new MailSendError('unknown') : new MailSendError('smtp', 'timeout'));
        }, this.d.totalTimeoutMs ?? TOTAL_MS);
        timer.unref?.();
      });
      try {
        await Promise.race([work, deadline]);
      } finally {
        if (timer) clearTimeout(timer);
      }
      sent = { account: account.id, messageId: composed.messageId, from: composed.from, recipients: composed.envelope.length, hash: composed.hash };
    } catch (e) {
      if (e instanceof MailSendError) {
        await this.record(principal, 'mail.send.failed', `${account.id} ${e.smtp ?? e.code}`);
        throw e;
      }
      const code = e instanceof SmtpError ? e.code : 'closed';
      const recipient = e instanceof SmtpError ? e.recipient : undefined;
      const said = e instanceof SmtpError ? e.message : '';
      await this.record(principal, 'mail.send.failed', `${account.id} ${code}`);
      // A refusal of the sender while sending as an alias: the server's own 5xx and text say so,
      // never the step alone (a 4xx is temporary and a 5xx after DATA may be about the message).
      const refusedAlias = composed.from !== main && senderRefused(code, said) ? composed.from : undefined;
      if (code === 'too-big') throw new MailSendError('too-big', undefined, undefined, undefined, undefined, limit);
      throw code === 'unknown'
        ? new MailSendError('unknown', undefined, recipient)
        : new MailSendError('smtp', code, recipient, undefined, refusedAlias);
    } finally {
      // After an error there is no QUIT: the connection is not trusted, and the result is unknown.
      if (sent) await client.quit().catch(() => {});
      else client.close();
    }
    if (!sent) throw new MailSendError('smtp', 'closed');
    await this.record(principal, 'mail.send', `${account.id} ${sent.recipients} ${sent.messageId}`);
    // The copy in Sent comes after the send is settled, and says it if it could not be made.
    const copy = this.d.sent?.(account, { messageId: sent.messageId, data: composed.data, copy: composed.copy });
    if (copy) {
      void Promise.resolve(copy).catch((e: unknown) => {
        const code = typeof (e as { code?: unknown } | null)?.code === 'string' ? (e as { code: string }).code : 'failed';
        return this.record(principal, 'mail.sent-copy.failed', `${account.id} ${code}`);
      });
    }
    return sent;
  }

  /**
   * The whole message: headers, body, Message-ID, envelope and the hash the person approves. A draft
   * (`draft`, for the account's Drafts folder, never sent) may have no recipient and no text yet.
   */
  compose(account: MailAccountView, m: MailSendMessage, draft = false): { messageId: string; from: string; data: string; envelope: string[]; copy: string; hash: string } {
    const now = this.d.now ?? Date.now;
    const from = this.fromOf(account, m.from);
    const to = this.recipients(m.to);
    const cc = this.recipients(m.cc ?? []);
    const bcc = this.recipients(m.bcc ?? []);
    const envelope = dedupe([...to, ...cc, ...bcc]);
    if (!envelope.length && !draft) throw new MailSendError('bad-recipient');
    if (envelope.length > (this.d.maxRecipients ?? MAX_RECIPIENTS)) throw new MailSendError('too-many-recipients');
    const subject = this.subject(m.subject);
    // The session's or the editor's HTML is cleaned once more here, the last door before the wire,
    // and the plain text is made from it so the two halves never disagree.
    const outgoing = outgoingBody({ html: m.html, text: m.text });
    const body = this.body({ ...outgoing, attachments: m.attachments }, draft);
    const date = rfc2822Date(now());
    const messageId = m.messageId ? messageIdOf(m.messageId) : newMessageId(from, this.d.random ?? randomBytes);
    const inReplyTo = m.inReplyTo ? messageIdOf(m.inReplyTo) : null;
    const references = referencesOf(m.references);
    // What the person approves: the account and the message as read, without the date or the
    // Message-ID (they change on every composition) and with the Bcc, which is not in the wire.
    const hash = createHash('sha256').update(JSON.stringify({
      account: account.id, from, to, cc, bcc, subject: typeof m.subject === 'string' ? m.subject : '',
      text: outgoing.text, html: outgoing.html, inReplyTo, references,
      // The person approves these files too: another name or other bytes is another message.
      attachments: (m.attachments ?? []).map((part) => ({
        name: safeAttachmentName(part.name), size: part.data.byteLength, sha256: createHash('sha256').update(part.data).digest('hex'),
      })),
    })).digest('hex');
    const headers = [
      `Date: ${date}`,
      `From: ${from}`,
      ...(to.length || !draft ? [addressHeader('To', to)] : []),
      ...(cc.length ? [addressHeader('Cc', cc)] : []),
      `Subject: ${subject}`,
      `Message-ID: ${messageId}`,
      ...(inReplyTo ? [`In-Reply-To: ${inReplyTo}`] : []),
      ...(references.length ? [`References: ${references[0]}${references.slice(1).map((id) => `\r\n ${id}`).join('')}`] : []),
      ...(m.autoSubmitted ? ['Auto-Submitted: auto-generated'] : []),
      `MIME-Version: 1.0`,
      ...body.headers,
    ];
    const data = `${headers.join('\r\n')}\r\n\r\n${body.content}`;
    // The copy kept in Sent also says the Bcc; the message that goes to the server never does.
    const copyHeaders = bcc.length
      ? [`Bcc: ${bcc.join(', ')}`, ...headers]
      : headers;
    const copy = `${copyHeaders.join('\r\n')}\r\n\r\n${body.content}`;
    return { messageId, from, envelope, data, copy, hash };
  }

  /** The account's address or one of its aliases: never a caller's arbitrary address. */
  private fromOf(account: MailAccountView, requested?: string): string {
    const main = senderAddress(account.address);
    if (requested === undefined) return main;
    let wanted: string;
    try { wanted = mailbox(String(requested)); } catch { throw new MailSendError('bad-sender', undefined, undefined, undefined, String(requested)); }
    if (wanted.toLowerCase() === main.toLowerCase()) return main;
    for (const alias of account.aliases) {
      try { if (mailbox(alias).toLowerCase() === wanted.toLowerCase()) return wanted; } catch { /* an alias the wire would not take */ }
    }
    throw new MailSendError('bad-sender', undefined, undefined, undefined, String(requested));
  }

  private recipients(values: string[]): string[] {
    if (!Array.isArray(values)) throw new MailSendError('bad-recipient');
    if (values.length > (this.d.maxRecipients ?? MAX_RECIPIENTS)) throw new MailSendError('too-many-recipients');
    return values.map((value) => {
      try { return mailbox(String(value)); }
      catch { throw new MailSendError('bad-recipient'); }
    });
  }

  private subject(value: string): string {
    if (typeof value !== 'string' || /[\r\n\u0000]/.test(value) || value.length > MAX_SUBJECT) throw new MailSendError('bad-subject');
    return encodeHeader(value);
  }

  private body(m: OutgoingBody & { attachments?: MailAttachmentPart[] }, draft = false): { headers: string[]; content: string } {
    const text = m.text;
    const html = m.html;
    if (!text && !html && !draft) throw new MailSendError('bad-body');
    if (Buffer.byteLength(text, 'utf8') > (this.d.maxTextBytes ?? MAX_TEXT)) throw new MailSendError('too-big');
    if (Buffer.byteLength(html, 'utf8') > (this.d.maxHtmlBytes ?? MAX_HTML)) throw new MailSendError('too-big');
    const base = mailBody(text, html, this.d.random ?? randomBytes);
    const parts = m.attachments ?? [];
    if (!parts.length) return base;
    try { assertParts(parts, MAIL_MAX_ATTACHMENT_FILES); }
    catch { throw new MailSendError('too-big'); }
    return withAttachments(base, parts, this.d.random ?? randomBytes);
  }

  /** An audit failure never changes what happened to the mail; the sink tells it in its own log. */
  private async record(principal: string, action: string, detail: string): Promise<void> {
    try { await this.d.audit?.({ at: (this.d.now ?? Date.now)(), principal, action, detail }); }
    catch { /* said by the sink */ }
  }
}

/**
 * Whether the server's answer refused the sender: a 5xx that says so. A 4xx is temporary and never
 * means the alias is not allowed; after DATA a 5xx can be about the content or the size, so only
 * Microsoft's SendAs denied and sender-specific answers count there.
 */
function senderRefused(code: SmtpError['code'], message: string): boolean {
  const status = Number((/\b(\d{3})\b/.exec(message) ?? [])[1]);
  if (!(status >= 500 && status < 600)) return false;
  if (code === 'mail') return true;
  const said = message.toLowerCase();
  if (code === 'rcpt') return /sender (address )?rejected|5\.1\.7|5\.1\.8|5\.7\.1/.test(said);
  if (code === 'end') return /sendasdenied|5\.7\.60|5\.2\.252|sender (address )?rejected|5\.1\.7|5\.1\.8|5\.7\.1/.test(said);
  return false;
}

/** The headers of RFC 5322/2047: two message ids, one encoded subject, and a base64 body. */
function messageIdOf(value: string): string {
  const text = value.trim();
  if (text.length > 252) throw new MailSendError('bad-references');
  const m = /^<([^<>]{1,250})@([^<>]{1,250})>$/.exec(text);
  // Printable ASCII only: a line break, a control or an 8-bit byte in a header is never ours.
  if (!m || !/^[\x21-\x7e]+$/.test(m[1]!) || !/^[\x21-\x7e]+$/.test(m[2]!)) throw new MailSendError('bad-references');
  return text;
}

/** The references that fit: the newest `MAX_REFERENCES`, each a valid id; older ones are dropped. */
function referencesOf(value: string | null | undefined): string[] {
  if (!value) return [];
  const text = value.trim();
  if (!text) return [];
  if (text.length > 20_000) throw new MailSendError('bad-references');
  const ids = text.split(/\s+/).filter(Boolean);
  if (!ids.length) return [];
  return ids.slice(-MAX_REFERENCES).map(messageIdOf);
}

/** The account's own address, as it may go on the wire and in the header. */
function senderAddress(address: string): string {
  try { return mailbox(address); }
  catch { throw new MailSendError('bad-sender'); }
}

/** An ASCII header value as it is; anything else in RFC 2047 words that fit a line. */
function encodeHeader(value: string): string {
  if (/^[\x20-\x7e]*$/.test(value)) return value;
  const words: string[] = [];
  let bytes = Buffer.from(value, 'utf8');
  while (bytes.length) {
    // 45 bytes fit 60 base64 characters and the `=?UTF-8?B?…?=` wrapper stays under 75.
    let n = Math.min(45, bytes.length);
    while (n < bytes.length && (bytes[n]! & 0xc0) === 0x80) n--;
    words.push(`=?UTF-8?B?${bytes.subarray(0, n).toString('base64')}?=`);
    bytes = bytes.subarray(n);
  }
  return words.join('\r\n ');
}

/** `To:` or `Cc:` folded at 78 columns, so a long list keeps every header line short. */
function addressHeader(name: string, list: string[]): string {
  const lines: string[] = [];
  let line = `${name}: `;
  for (const [i, address] of list.entries()) {
    if (i > 0 && line.length + 2 + address.length > 78) { lines.push(line); line = ` ${address}`; }
    else line += `${i > 0 ? ', ' : ''}${address}`;
  }
  lines.push(line);
  return lines.join('\r\n');
}

/** One recipient gets one copy: the same address in To and Cc is one RCPT. */
function dedupe(addresses: string[]): string[] {
  const seen = new Set<string>();
  return addresses.filter((address) => {
    const key = address.toLowerCase();
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
/** RFC 5322's date in UTC, the one every mail server reads without guessing a zone. */
function rfc2822Date(at: number): string {
  const d = new Date(at);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${DAYS[d.getUTCDay()]}, ${p(d.getUTCDate())} ${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()} ${p(d.getUTCHours())}:${p(d.getUTCMinutes())}:${p(d.getUTCSeconds())} +0000`;
}
