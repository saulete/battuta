import type { MailAddress } from '../../shared/mail.ts';
import { cleanMailText } from './clean.ts';
import { MAIL_MAX_TEXT_BYTES } from './send.ts';

/**
 * The text side of a reply, apart from the drafts' lifecycle in `reply.ts`: who it goes to and from,
 * its subject, its references, what the model reads, and the text as it goes out.
 */
export class MailReplyError extends Error {
  readonly code: MailReplyErrorCode;
  /** What the provider said, for `provider`: made safe, never a key. */
  readonly detail?: string;
  constructor(code: MailReplyErrorCode, detail?: string) {
    super(detail ? `${code}: ${detail}` : code);
    this.name = 'MailReplyError';
    this.code = code;
    if (detail) this.detail = detail;
  }
}
export type MailReplyErrorCode = 'not-found' | 'not-pending' | 'stale' | 'no-recipient' | 'no-model' | 'no-account' | 'no-store' | 'failed' | 'provider' | 'newer' | 'empty' | 'budget' | 'busy' | 'too-long' | 'elsewhere' | 'not-auto' | 'bad-recipient' | 'bad-sender';

const MAX_SOURCE = 4_000;

/** What the sealed model gets: the message (or the instruction), the person's voice and the caps. */
export interface MailDraftWriterInput {
  /** The message to answer or the instruction to write from, as text; never HTML or an attachment. */
  source: string;
  instructions: string;
  model: string;
  maxTokens: number;
  maxChars: number;
}

export interface MailDraftWriter {
  write(input: MailDraftWriterInput): Promise<{ text: string }>;
}

/** The rules the message was stored with, as a list of codes; never throws on old or odd data. */
export function storedRules(message: { data: Record<string, unknown> }): string[] {
  const raw = message.data.rules;
  if (typeof raw !== 'string' || !raw.trim()) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

const THANKS = new Set([
  'ok', 'okay', 'vale', 'gracias', 'muchas gracias', 'mil gracias', 'gracias mil', 'perfecto', 'perfecto gracias',
  'genial', 'genial gracias', 'de acuerdo', 'conforme', 'recibido', 'thanks', 'thank you', 'thanks a lot',
  'many thanks', 'great', 'great thanks', 'got it', 'noted', 'will do', 'sounds good', 'all good', 'ok thanks',
  'ok thank you', 'ok gracias', 'vale gracias', 'de acuerdo gracias',
]);

/**
 * Whether the whole new part of a message is a bare thanks or OK: no draft for it. Only the part
 * before the quoted thread counts, so a «Gracias» over a long quote still matches.
 */
export function isBareThanks(text: string): boolean {
  const fresh = freshPart(text)
    .toLowerCase()
    .normalize('NFD').replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9 ]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return fresh.length > 0 && fresh.length <= 40 && THANKS.has(fresh);
}

function freshPart(text: string): string {
  const out: string[] = [];
  for (const line of text.replace(/\r\n/g, '\n').split('\n')) {
    const t = line.trim();
    if (!t) { if (out.length) break; continue; }
    if (t.startsWith('>')) break;
    if (/^(-{2,}\s*(original|mensaje original|forwarded)|el .{1,80} escribi[oó]:|on .{1,80} wrote:|de: |from: |_{5,})/i.test(t)) break;
    out.push(t);
    if (out.join(' ').length > 60) break;
  }
  return out.join(' ');
}

/** What the model reads: text only, with the sender and subject for context. */
export function sourceOf(message: { data: Record<string, unknown> }, text: string): string {
  const fromName = typeof message.data.fromName === 'string' && message.data.fromName ? `${message.data.fromName} ` : '';
  const from = typeof message.data.from === 'string' ? message.data.from : '';
  const date = typeof message.data.date === 'number' ? new Date(message.data.date).toISOString() : '';
  return [
    `From: ${fromName}<${from}>`,
    ...(date ? [`Date: ${date}`] : []),
    `Subject: ${String(message.data.subject ?? '')}`,
    '',
    [...text].slice(0, MAX_SOURCE).join(''),
  ].join('\n');
}

export function instructionsFor(person: string): string {
  return [
    'You write the reply the person would send to this email. Answer with the reply only: plain text, in the language of the email, brief and concrete.',
    'Do not invent facts, prices, dates, promises or names. If something is needed and missing, leave it in brackets or ask for it in one line.',
    'Do not add a signature unless the person\'s instructions give one.',
    `The person's instructions for their replies:\n${person.trim().slice(0, 3_000) || '(none)'}`,
  ].join('\n\n').slice(0, 3_900);
}

/**
 * The same instructions with the person's line for this very answer in front. That line is a
 * direction of theirs, so it never travels inside the message: the mail stays data in `source`.
 */
export function replyInstructionsFor(person: string, one: string): string {
  const asked = cleanMailText(one, { max: 2_000 }).trim();
  return (asked ? `For this reply, the person asks for this:\n${asked}\n\n` : '') + instructionsFor(person);
}

/**
 * The same voice for a new message: the person gives one line about what to say, and the model
 * writes the text. The subject is the person's and never part of the answer.
 */
export function newMessageInstructionsFor(person: string): string {
  return [
    'You write a new email the person asked for, from one line about what to say. Answer with the message only: plain text, in the language of the request, brief and concrete.',
    'Do not write the subject line and do not invent facts, prices, dates, promises or names. If something is needed and missing, leave it in brackets or ask for it in one line.',
    'Do not add a signature unless the person\'s instructions give one.',
    `The person's instructions for their emails:\n${person.trim().slice(0, 3_000) || '(none)'}`,
  ].join('\n\n').slice(0, 3_900);
}

/**
 * The address a reply goes out from: the alias the mail was delivered to (the envelope's recipient,
 * when the server wrote it), or the first alias the mail names in To or Cc. Only the addresses the
 * person set as aliases of the account count; any other address in the mail is never used.
 */
export function replyFromOf(account: { address: string; aliases: string[] }, source: { data: Record<string, unknown> } | null): string {
  const main = account.address;
  const aliases = new Map(account.aliases.map((alias) => [alias.trim().toLowerCase(), alias]));
  const delivered = typeof source?.data.deliveredTo === 'string' ? source.data.deliveredTo.trim().toLowerCase() : '';
  // The envelope's recipient wins only when it is a configured alias: Gmail, Postfix and Dovecot
  // write the final mailbox there (the main address) even when the mail was written to an alias.
  if (delivered) {
    const alias = aliases.get(delivered);
    if (alias) return alias;
  }
  for (const value of [source?.data.to, source?.data.cc]) {
    for (const address of addressesOf(value)) {
      const alias = aliases.get(address.address.trim().toLowerCase());
      if (alias) return alias;
    }
  }
  return main;
}

export function recipientOf(source: { data: Record<string, unknown> } | null): MailAddress | null {
  const replyTo = addressesOf(source?.data.replyTo)[0];
  if (replyTo) return replyTo;
  const from = typeof source?.data.from === 'string' && source.data.from ? source.data.from : '';
  if (!from) return null;
  return { name: typeof source!.data.fromName === 'string' ? source!.data.fromName : null, address: from };
}

/** The reply goes elsewhere than the visible sender: another address, or another domain. */
export function replyToDiffers(source: { data: Record<string, unknown> } | null, to: MailAddress): boolean {
  const from = typeof source?.data.from === 'string' ? source.data.from : '';
  if (!from) return false;
  const domain = (a: string): string => { const at = a.lastIndexOf('@'); return at < 0 ? '' : a.slice(at + 1).toLowerCase(); };
  return to.address.toLowerCase() !== from.toLowerCase() || domain(to.address) !== domain(from);
}

export function addressesOf(value: unknown): MailAddress[] {
  if (typeof value !== 'string' || !value) return [];
  try {
    const parsed = JSON.parse(value) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed.flatMap((x): MailAddress[] => {
      if (!x || typeof x !== 'object') return [];
      const a = x as { address?: unknown; name?: unknown };
      if (typeof a.address !== 'string' || !a.address) return [];
      return [{ name: typeof a.name === 'string' ? a.name : null, address: a.address }];
    });
  } catch { return []; }
}

export function referencesOf(source: { data: Record<string, unknown> } | null, messageId: string | null): string | null {
  const value = typeof source?.data.references === 'string' ? source.data.references.trim() : '';
  const ids = value ? value.split(/\s+/).filter((x) => /^<[^<>\s]+@[^<>\s]+>$/.test(x)) : [];
  if (messageId && !ids.includes(messageId)) ids.push(messageId);
  return ids.slice(-20).join(' ') || null;
}

/** The largest reply the person can send: the sender's own cap on a text part. */
const MAX_REPLY = 200_000;

/**
 * A reply's text as it goes out: line ends as typed, no control character but tab, never empty. A
 * draft being written (`empty`) may be empty still.
 */
export function cleanReply(text: string, o: { empty?: boolean } = {}): string {
  if (typeof text !== 'string') throw new MailReplyError('empty');
  // `trimEnd`, never a `\s+$` regular expression: that one backtracks over a long run of spaces
  // followed by a letter and holds the process for seconds.
  const clean = text.toWellFormed().replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '').trimEnd();
  if (!clean.trim() && !o.empty) throw new MailReplyError('empty');
  // Characters for the page, bytes for the send: Cyrillic, Greek or CJK pass the first and not the
  // second, and a send that would fail as `too-big` says so here, before anything is written.
  if (clean.length > MAX_REPLY || Buffer.byteLength(clean, 'utf8') > MAIL_MAX_TEXT_BYTES) throw new MailReplyError('too-long');
  return clean;
}

/** «Re:» once, and the subject never grows past a header. */
export function replySubject(subject: string): string {
  const base = subject.replace(/^\s*(?:re|aw|sv)\s*:\s*/i, '').trim();
  return base ? `Re: ${base}`.slice(0, 400) : 'Re:';
}

/** «Fwd:» once: a forward or a reply already in the subject gives way to it. */
export function forwardSubject(subject: string): string {
  const base = subject.replace(/^\s*(?:fwd?|rv|tr|enc)\s*:\s*/i, '').trim();
  return base ? `Fwd: ${base}`.slice(0, 400) : 'Fwd:';
}

/** A subject the person typed, as a header takes it: one line, no control character, 400 characters at most. */
export function cleanSubject(subject: string): string {
  return subject.toWellFormed().replace(/[\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, 400);
}
