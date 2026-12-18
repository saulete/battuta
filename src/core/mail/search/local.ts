import type { MailInboxFilter, MailSearchView, MailThreadRow } from '../../../shared/mail.ts';
import type { StoreRecord } from '../../data-store.ts';
import { mailboxOwner } from '../access.ts';
import { threadRows } from '../service/rows.ts';
import type { MailIo } from '../service/deps.ts';
import { copiesOnce } from '../store.ts';
import { cleanSearchText } from './text.ts';

/** How many marks a local search reads, newest first: what Battuta has, never the whole store. */
const SCAN = 1_000;
/** The rows one step shows. */
const PAGE = 50;

/**
 * The first step: what Battuta already has — sender, recipients, subject, snippet and the stored
 * body — in the view the person is looking at. It reads marks, never the account, and only the
 * mailboxes of the person asking.
 */
export async function localSearch(io: MailIo, text: string, filter: MailInboxFilter, accountId?: string, folder?: string): Promise<MailSearchView> {
  const query = cleanSearchText(text);
  const out: MailSearchView = { query, filter, threads: [], hasMore: false, ...(accountId ? { account: accountId } : {}), ...(folder && filter === 'folder' ? { folder } : {}) };
  if (!query || !io.store?.isOpen()) return out;
  const tokens = fold(query).split(' ').filter(Boolean);
  if (!tokens.length) return out;
  const owned = new Set(ownedAccounts(io));
  if (accountId && !owned.has(accountId)) return out;
  if (filter === 'sent') {
    const rows = await sentRows(io, tokens, accountId, owned);
    out.threads = rows.slice(0, PAGE);
    out.hasMore = rows.length > PAGE;
    return out;
  }
  const marks = await io.store.inboxMarks(filter, accountId, SCAN, filter === 'folder' ? folder : undefined);
  const kept = (filter === 'everywhere' || filter === 'flagged' ? copiesOnce(marks) : marks).filter((mark) => owned.has(String(mark.data.account ?? '')));
  const messages = new Map<string, StoreRecord>();
  for (let at = 0; at < kept.length; at += 200) {
    const part = kept.slice(at, at + 200).map((mark) => mark.id);
    const found = await io.store.messagesFor(part);
    for (const row of found) messages.set(row.id, row);
  }
  const groups = new Map<string, Array<{ mark: StoreRecord; message: StoreRecord }>>();
  for (const mark of kept) {
    const message = messages.get(mark.id);
    if (!message) continue;
    if (!matches({ ...mark.data, ...message.data }, tokens)) continue;
    const key = `${String(mark.data.account ?? '')}\0${String(mark.data.threadKey ?? '') || mark.id}`;
    const list = groups.get(key) ?? [];
    list.push({ mark, message });
    groups.set(key, list);
  }
  const rows = [...groups.values()].map((items) => threadRows(
    items.map((item) => ({ message: { id: item.message.id, data: item.message.data }, mark: item.mark })),
    (id) => io.accounts.account(id) ?? null,
    new Set(),
  ).thread);
  rows.sort((a, b) => b.receivedAt - a.receivedAt);
  out.threads = rows.slice(0, PAGE);
  out.hasMore = rows.length > PAGE;
  return out;
}

/** The mailboxes of the person asking: a mailbox of another person is never searched. */
export function ownedAccounts(io: MailIo): string[] {
  return io.accounts.accounts()
    .filter((account) => mailboxOwner(account, io.d.principalId) === io.d.principalId)
    .map((account) => account.id);
}

/** A fold for matching: lower case, no accents, one space between words. */
function fold(value: string): string {
  return value.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/\s+/g, ' ').trim();
}

function matches(data: Record<string, unknown>, tokens: string[]): boolean {
  const haystack = fold([
    data.from, data.fromName, data.to, data.cc, data.subject, data.snippet, data.text,
  ].map((value) => typeof value === 'string' ? value : '').join(' '));
  return tokens.every((token) => haystack.includes(token));
}

/** The Sent store's rows, matched the same way; a sent copy has no mark and is its own row. */
async function sentRows(io: MailIo, tokens: string[], accountId: string | undefined, owned: Set<string>): Promise<MailThreadRow[]> {
  const out: MailThreadRow[] = [];
  const accounts = (accountId ? [accountId] : [...owned]).filter((id) => owned.has(id));
  for (const id of accounts) {
    const account = io.accounts.account(id);
    if (!account) continue;
    const list = await io.sentStore?.list(id, { limit: SCAN }) ?? [];
    for (const one of list) {
      const d = one.data;
      if (!matches({ from: d.from.address, fromName: d.from.name, to: d.to.map((a) => `${a.name ?? ''} ${a.address}`).join(' '), cc: d.cc.map((a) => `${a.name ?? ''} ${a.address}`).join(' '), subject: d.subject, snippet: d.snippet, text: d.text }, tokens)) continue;
      out.push({
        id: one.id,
        account: id,
        accountName: account.name,
        accountAddress: account.address,
        subject: d.subject,
        fromName: d.from.name ?? d.from.address,
        from: d.from.address,
        snippet: d.snippet,
        receivedAt: d.receivedAt,
        messages: 1,
        unread: false,
        important: false,
        label: 'normal',
        reason: null,
        archived: false,
        discarded: false,
        hasAttachments: false,
        sent: true,
        to: d.to,
      });
    }
  }
  return out.sort((a, b) => b.receivedAt - a.receivedAt);
}
