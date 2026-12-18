import type { StoreRecord } from '../../data-store.ts';
import { addressesOf, storedRules } from '../reply-text.ts';
import { FROM_VERIFIED, normalizeAddress, ownAddresses } from '../rules.ts';
import type { MailAccountView } from '../settings.ts';
import { writtenAddresses } from '../service/known.ts';
import type { MailIo } from '../service/deps.ts';

/**
 * Who a routine may write to without the person's click: somebody the person already wrote to from
 * this account («gente a la que he escrito», from the copies in Sent), or the sender of the message
 * it answers. Its To and Cc never count: an incoming message must not bring in addresses of its own.
 * Its Reply-To counts only on the From's own domain, or when the From passed the check the rules
 * read (an aligned DMARC or DKIM pass); a message read before that note existed has none.
 * Anybody else, and the send waits for the person.
 */
export async function strangers(io: MailIo, account: MailAccountView, source: StoreRecord | null, recipients: string[]): Promise<string[]> {
  const known = new Set((await writtenAddresses(io, account.id)).map(normalizeAddress));
  if (source) {
    const from = normalizeAddress(typeof source.data.from === 'string' ? source.data.from : '');
    if (from) known.add(from);
    const verified = storedRules(source).includes(FROM_VERIFIED);
    for (const { address } of addressesOf(source.data.replyTo)) {
      const a = normalizeAddress(address);
      if (verified || (from && domainOf(a) === domainOf(from))) known.add(a);
    }
  }
  // The account's own addresses are never somebody new.
  for (const own of ownAddresses(account)) known.add(own);
  return recipients.filter((address) => !known.has(normalizeAddress(address)));
}

const domainOf = (address: string): string => address.slice(address.lastIndexOf('@') + 1);

/** The automatic kinds the free rules give a message (rules.ts): a bounce, a reply, a notice, a list. */
const AUTOMATIC = new Set(['bounce', 'reply', 'notice', 'service', 'list']);
const AUTOMATIC_SENDER = /^(?:mailer-daemon|postmaster|bounces?|no-?reply|do-?not-?reply|donotreply)(?:[+-].*)?$/i;

/**
 * Whether the message answered is automatic: a bounce, an automatic reply or a notice is never
 * answered by a routine without the person's click (two machines would answer each other).
 */
export function isAutomatic(source: StoreRecord): boolean {
  if (storedRules(source).some((rule) => AUTOMATIC.has(rule))) return true;
  const from = typeof source.data.from === 'string' ? source.data.from : '';
  const at = from.lastIndexOf('@');
  return at > 0 && AUTOMATIC_SENDER.test(from.slice(0, at));
}
