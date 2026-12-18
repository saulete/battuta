/** The free rules' facts: whom the person wrote to, and the threads they answered or made important. */
import { normalizeAddress, ownAddresses, type MailRuleKnown } from '../rules.ts';
import type { MailIo } from './deps.ts';

/** The addresses the person has written to in an account, from the sent copies, capped. */
export async function writtenAddresses(io: MailIo, accountId: string): Promise<string[]> {
  await io.ensureStore();
  if (!io.sentStore?.isOpen()) return [];
  const account = io.accounts.account(accountId);
  const own = account ? ownAddresses(account) : new Set<string>();
  return (await io.sentStore.written(accountId)).filter((address) => !own.has(normalizeAddress(address)));
}

/** Whether the person has written to this address in the account: the free rule's question. */
export async function hasWritten(io: MailIo, accountId: string, address: string): Promise<boolean> {
  const one = normalizeAddress(address);
  if (!one) return false;
  return (await writtenAddresses(io, accountId)).some((written) => normalizeAddress(written) === one);
}

/**
 * The free rules' facts for an account, read once for a pass: the addresses the person wrote to,
 * and the threads they answered or already made important.
 */
export async function knownRules(io: MailIo, accountId: string): Promise<MailRuleKnown> {
  if (!io.sentStore?.isOpen() || !io.store?.isOpen()) return {};
  const account = io.accounts.account(accountId);
  const own = account ? ownAddresses(account) : new Set<string>();
  const [written, participants, important] = await Promise.all([
    io.sentStore.written(accountId),
    io.sentStore.threadParticipants(accountId),
    io.store.importantThreadParticipants(accountId),
  ]);
  const threads = new Map<string, { replied?: Set<string>; important?: Set<string> }>();
  // A thread is known for the people who were in a reply the person sent there; a sent message
  // that starts a thread does not make a third party part of it. The same person can also be the
  // sender of an important message of the thread.
  for (const [key, one] of participants) {
    if (!one.replied) continue;
    const people = new Set(one.people.map(normalizeAddress).filter((address) => address && !own.has(address)));
    if (people.size) threads.set(key, { replied: people });
  }
  for (const one of important) {
    const address = normalizeAddress(one.from);
    if (!address || own.has(address)) continue;
    const entry = threads.get(one.threadKey) ?? {};
    const people = entry.important ?? new Set<string>();
    people.add(address);
    entry.important = people;
    threads.set(one.threadKey, entry);
  }
  return {
    written: new Set(written.map(normalizeAddress).filter((address) => address && !own.has(address))),
    threads,
  };
}
