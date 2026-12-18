import type { Actor } from '../access.ts';
import type { MailAddress, MailForwardStart, MailReplyStart } from '../../shared/mail.ts';
import { ShortQuestionError } from '../short-question.ts';
import type { MailAccounts } from './accounts.ts';
import { cleanMailText } from './clean.ts';
import type { StoreRecord } from '../data-store.ts';
import type { MailDraftRecord } from './drafts.ts';
import {
  MailReplyError, addressesOf, cleanSubject, forwardSubject, newMessageInstructionsFor, referencesOf, replyFromOf, replyInstructionsFor, replySubject, sourceOf,
  type MailDraftWriter,
} from './reply-text.ts';
import type { MailSendMessage } from './send.ts';
import type { MailAccountView } from './settings.ts';
import { mailbox } from './smtp.ts';
import type { MailStore } from './store.ts';

/**
 * Writing a message that is not a reply: a reply to everyone, the start of a forward, the model's
 * text for a new message, and the message a draft becomes. None of them sends: the person's
 * «Enviar» is the approval.
 */
export interface MailComposeDeps {
  accounts: MailAccounts;
  store: MailStore;
  writer: MailDraftWriter;
  personId: string;
  /** The mailbox's `see` for the text a forward leaves the mailbox with. */
  authorize?: (account: MailAccountView, actor: Actor, action: 'see') => void;
  log?: (line: string) => void;
}

/** The draft's own cap, as in `reply.ts`: the model's text never goes beyond it. */
const MAX_DRAFT = 2_000;

/**
 * The address a new message goes out from: one the account has (its own or an alias), as the
 * settings wrote it. Any other is refused here, before the mailbox is touched.
 */
export function senderFrom(account: MailAccountView, requested: string | undefined): string | undefined {
  if (requested === undefined || !requested.trim()) return undefined;
  let wanted: string;
  try { wanted = mailbox(requested).toLowerCase(); } catch { throw new MailReplyError('bad-sender'); }
  const known = [account.address, ...account.aliases].find((address) => {
    try { return mailbox(address).toLowerCase() === wanted; } catch { return false; }
  });
  if (!known) throw new MailReplyError('bad-sender');
  return known;
}

/**
 * «Responder a todos»: the recipient of the reply (`primary`, with its Reply-To and its subject) and
 * everyone else of the message once, in Cc, without the account's own addresses and without the
 * sender the Reply-To already stands for.
 */
export async function replyAllStart(
  d: Pick<MailComposeDeps, 'accounts' | 'store'>,
  messageId: string,
  primary: (id: string) => Promise<MailReplyStart>,
): Promise<MailReplyStart & { cc: MailAddress[] }> {
  const start = await primary(messageId);
  const source = await d.store.message(messageId);
  if (!source) throw new MailReplyError('not-found');
  const account = d.accounts.account(String(source.data.account ?? ''));
  if (!account) throw new MailReplyError('no-account');
  // The account's own addresses never answer themselves, and nobody is named twice.
  const own = new Set([account.address, ...account.aliases].map((address) => address.toLowerCase()));
  const seen = new Set([start.to.address.toLowerCase()]);
  const cc: MailAddress[] = [];
  for (const one of [...addressesOf(source.data.to), ...addressesOf(source.data.cc)]) {
    const key = one.address.trim().toLowerCase();
    if (!key || own.has(key) || seen.has(key)) continue;
    seen.add(key);
    cc.push(one);
  }
  return { ...start, cc };
}

/**
 * «Reenviar»: what the window starts from. The original's text leaves the mailbox for a new
 * recipient, so the person's `see` is asked like any other read; the text is the stored one (plain
 * text, never its HTML), and its attachments are said, not copied yet.
 */
export async function forwardStart(d: MailComposeDeps, messageId: string): Promise<MailForwardStart> {
  const source = await d.store.message(messageId);
  if (!source) throw new MailReplyError('not-found');
  const account = d.accounts.account(String(source.data.account ?? ''));
  if (!account) throw new MailReplyError('no-account');
  d.authorize?.(account, { kind: 'person', id: d.personId }, 'see');
  return {
    account: account.id,
    accountAddress: account.address,
    from: replyFromOf(account, source),
    sender: {
      name: typeof source.data.fromName === 'string' ? source.data.fromName : null,
      address: typeof source.data.from === 'string' ? source.data.from : '',
    },
    date: typeof source.data.date === 'number' ? source.data.date : Number(source.data.receivedAt ?? 0),
    subject: forwardSubject(String(source.data.subject ?? '')),
    originalSubject: cleanSubject(String(source.data.subject ?? '')),
    to: addressesOf(source.data.to),
    cc: addressesOf(source.data.cc),
    text: cleanMailText(String(source.data.text ?? ''), { lines: true }),
    files: [],
    skipped: [],
    hasAttachments: source.data.hasAttachments === true,
  };
}

/**
 * «✦ Preparar borrador» in the window of a message: the person's one line (or none), where it goes
 * and, for a reply, the message it answers, whose text the model reads as data. It only fills the
 * editor: nothing is stored and nothing is sent, and it spends the day's token budget as any other
 * preparation. `busy` is the account lock shared with a reply's preparation: one at a time per
 * account.
 */
export async function prepareNewMessage(d: MailComposeDeps, busy: Set<string>, accountId: string, instruction: string, o: { to?: string[]; subject?: string; message?: string } = {}): Promise<{ text: string }> {
  const account = d.accounts.account(accountId);
  if (!account) throw new MailReplyError('no-account');
  const settings = d.accounts.reply();
  if (!settings.model) throw new MailReplyError('no-model');
  // A reply's window names the message it answers: it must be the account's own, and its text is
  // what the model reads, with the person's line among its instructions.
  let thread: string | null = null;
  if (o.message) {
    const source = await d.store.message(o.message);
    if (!source || String(source.data.account ?? '') !== accountId) throw new MailReplyError('not-found');
    thread = sourceOf(source, String(source.data.text ?? ''));
  }
  if (busy.has(accountId)) throw new MailReplyError('busy');
  busy.add(accountId);
  let made: { text: string };
  try {
    const head = [
      ...(o.to?.length ? [`To: ${o.to.join(', ')}`] : []),
      ...(o.subject?.trim() ? [`Subject: ${cleanSubject(o.subject)}`] : []),
      '',
      cleanMailText(instruction, { max: 2_000 }).trim(),
    ].join('\n');
    made = await d.writer.write({
      source: thread ?? head,
      instructions: thread ? replyInstructionsFor(settings.instructions, instruction) : newMessageInstructionsFor(settings.instructions),
      model: settings.model,
      maxTokens: settings.maxTokens,
      maxChars: MAX_DRAFT,
    });
  } catch (e) {
    d.log?.(`mail prepare new: ${e instanceof Error ? e.message : String(e)}`);
    if (e instanceof ShortQuestionError && e.code === 'budget') throw new MailReplyError('budget');
    if (e instanceof ShortQuestionError && e.code === 'provider' && e.providerDetail) throw new MailReplyError('provider', e.providerDetail);
    throw new MailReplyError('failed');
  } finally {
    busy.delete(accountId);
  }
  const text = made.text.trim();
  if (!text) throw new MailReplyError('failed');
  return { text };
}

/**
 * A draft as the message it would be: what «Enviar» sends and what the account's Drafts folder
 * keeps. An automatic reply goes to its one stored recipient with «Re:»; any other draft to its
 * recipients and subject as written. The threading comes from the message answered when it is
 * here, or from the draft's own headers.
 */
export function messageOfDraft(draft: MailDraftRecord, account: MailAccountView, source: StoreRecord | null, main = false): MailSendMessage {
  const auto = draft.by === 'auto';
  const messageId = typeof source?.data.messageId === 'string' && /^<[^<>\s]+>$/.test(source.data.messageId) ? source.data.messageId : null;
  const inReplyTo = messageId ?? draft.inReplyTo;
  const references = source ? referencesOf(source, messageId) : draft.references;
  const list = (a: MailAddress[]): string[] => a.map((x) => x.address);
  // A message of the person's goes out from the address its draft names; a reply, from the alias the
  // mail came to (or the account's own), never from a choice made in another editor. `main` is the
  // way out when the server refused an alias, and never changes a new message's own address.
  const from = draft.kind === 'new' && draft.from
    ? draft.from
    : (main ? account.address : replyFromOf(account, source));
  return {
    to: auto ? (draft.to ? [draft.to] : []) : list(draft.toAll),
    ...(auto ? {} : { cc: list(draft.cc), bcc: list(draft.bcc) }),
    from,
    subject: auto ? replySubject(draft.subject) : draft.subject,
    text: draft.text,
    ...(draft.html ? { html: draft.html } : {}),
    ...(inReplyTo ? { inReplyTo } : {}),
    ...(references ? { references } : {}),
  };
}

/** The message of a stored draft, for the account's Drafts folder. */
export async function messageForDraft(d: Pick<MailComposeDeps, 'accounts' | 'store'>, draft: MailDraftRecord): Promise<MailSendMessage> {
  const account = d.accounts.account(draft.account);
  if (!account) throw new MailReplyError('no-account');
  const source = draft.message ? await d.store.message(draft.message).catch(() => null) : null;
  return messageOfDraft(draft, account, source);
}
