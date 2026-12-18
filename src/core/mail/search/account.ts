import type { MailInboxFilter, MailSearchPage, MailThreadRow } from '../../../shared/mail.ts';
import { mailboxOwner } from '../access.ts';
import { connectImap } from '../connect.ts';
import { ImapError, type ImapClient, type ImapExamine } from '../imap.ts';
import { checkedUid } from '../flags.ts';
import { MAX_MAIL_BYTES, parseMail } from '../mime.ts';
import { storedMessageOf, MAIL_WINDOW_KEEP, type MailStoredMessage } from '../store.ts';
import { threadRows } from '../service/rows.ts';
import type { MailIo } from '../service/deps.ts';
import type { MailAccountView } from '../settings.ts';
import { MailSearchError } from './errors.ts';
import { cleanSearchText, newestUids, searchUids, uidsOf } from './text.ts';
import type { MailSearches } from './queue.ts';
import { ownedAccounts } from './local.ts';

/** How many hits one step asks its headers for, and shows. */
const PAGE = 50;

/**
 * «Buscar también en la cuenta»: the same text, asked to the server in the folder the person is
 * looking at, on a connection of its own. It reads headers only; the row keeps them with
 * `bodyMissing`, so the body is downloaded when the message is opened. Nothing here is new mail:
 * every row is notified and skipped for the rules and the model.
 */
/** «Buscar también en la cuenta» in one account, or in every one of the person's, newest first. */
export async function searchAccounts(io: MailIo, searches: MailSearches, accountId: string | undefined, text: string, filter: MailInboxFilter, folderName: string | undefined, signal?: AbortSignal): Promise<MailSearchPage> {
  if (accountId) return await searchAccount(io, searches, accountId, text, filter, folderName, signal);
  const threads: MailThreadRow[] = [];
  let hasMore = false;
  for (const id of ownedAccounts(io)) {
    if (signal?.aborted) throw new MailSearchError('cancelled');
    const page = await searchAccount(io, searches, id, text, filter, folderName, signal);
    threads.push(...page.threads);
    hasMore = hasMore || page.hasMore;
  }
  threads.sort((a, b) => b.receivedAt - a.receivedAt);
  return { threads, hasMore };
}

export async function searchAccount(io: MailIo, searches: MailSearches, accountId: string, text: string, filter: MailInboxFilter, folderName: string | undefined, signal?: AbortSignal): Promise<MailSearchPage> {
  const account = visibleAccount(io, accountId);
  const folder = await folderFor(io, account, filter, folderName);
  const query = cleanSearchText(text);
  if (!query || !folder || !io.store?.isOpen()) return { threads: [], hasMore: false };
  return await searches.run(account.id, signal, async (own, register) => {
    const client = await connect(io, account);
    register(client);
    try {
      const box = await client.examine(folder);
      const uids = await searchUids(client, query);
      const chosen = newestUids(uids, PAGE);
      const threads = await readWindow(io, account, folder, box, client, chosen, own);
      return { threads, hasMore: uids.length > chosen.length };
    } catch (e) {
      throw cancelledIf(own, e);
    } finally {
      client.close();
    }
  });
}

/**
 * «Cargar más»: the page below a folder's cap. The store's oldest UID is the line: the account's
 * next 50 below it keep their headers, nothing else is stored and the folder's cap does not move.
 * With the oldest UID at 1 there is nothing below, and no order is sent.
 */
export async function olderInFolder(io: MailIo, searches: MailSearches, accountId: string, folder: string, signal?: AbortSignal): Promise<MailSearchPage> {
  const account = visibleAccount(io, accountId);
  const known = (await io.store?.folders(account.id) ?? []).find((one) => one.name === folder && one.selectable);
  if (!known) throw new MailSearchError('not-found');
  const min = await io.store?.minUid(account.id, folder) ?? null;
  if (min === null || min <= 1) return { threads: [], hasMore: false };
  return await searches.run(account.id, signal, async (own, register) => {
    const client = await connect(io, account);
    register(client);
    try {
      const box = await client.examine(folder);
      const state = await io.store?.state(account.id, folder);
      // The folder was read again in another epoch: the stored rows point at another mailbox.
      if (state && state.uidValidity !== box.uidValidity) return { threads: [], hasMore: false };
      const after = uidsOf(await client.command(`UID SEARCH UID 1:${checkedUid(min - 1)}`));
      const chosen = newestUids(after, PAGE);
      if (!chosen.length) return { threads: [], hasMore: false };
      const threads = await readWindow(io, account, folder, box, client, chosen, own);
      return { threads, hasMore: after.length > chosen.length };
    } catch (e) {
      throw cancelledIf(own, e);
    } finally {
      client.close();
    }
  });
}

/** The account, if it is the person's and its mailbox lets them see it; anything else is 404. */
export function visibleAccount(io: MailIo, accountId: string): MailAccountView {
  const account = io.accounts.account(accountId);
  if (!account || mailboxOwner(account, io.d.principalId) !== io.d.principalId) throw new MailSearchError('not-found');
  if (io.access && io.access.check(account, { kind: 'person', id: io.d.principalId }, 'see').decision === 'no') throw new MailSearchError('not-found');
  return account;
}

/** The folder the view shows: its own, Sent's, the account's `\All`, or INBOX for a tab. */
async function folderFor(io: MailIo, account: MailAccountView, filter: MailInboxFilter, folderName: string | undefined): Promise<string | null> {
  const folders = await io.store?.folders(account.id) ?? [];
  if (filter === 'folder') return folderName && folders.some((one) => one.name === folderName && one.selectable) ? folderName : null;
  const role = filter === 'sent' ? 'sent' : filter === 'everywhere' ? 'all' : 'inbox';
  return folders.find((one) => one.role === role && one.selectable)?.name ?? (role === 'inbox' ? 'INBOX' : null);
}

function connect(io: MailIo, account: MailAccountView): Promise<ImapClient> {
  return connectImap(account, io.accounts);
}

/**
 * The chosen UIDs, headers only, into the store's window and back as rows. The rows are inserted
 * once (a saved row is never overwritten) and the window's own cap is applied at once.
 */
async function readWindow(io: MailIo, account: MailAccountView, folder: string, box: ImapExamine, client: ImapClient, uids: number[], signal: AbortSignal): Promise<MailThreadRow[]> {
  if (!io.store) return [];
  const inbox = (await io.store.folders(account.id)).find((one) => one.name === folder)?.role === 'inbox';
  const now = io.d.now?.() ?? Date.now();
  const stored: MailStoredMessage[] = [];
  for (const uid of uids) {
    if (signal.aborted) throw new MailSearchError('cancelled');
    try {
      const meta = await client.fetchMeta(uid);
      if (meta.size > MAX_MAIL_BYTES) continue;
      const header = await client.fetchHeader(uid);
      const parsed = await parseMail(Buffer.from(header));
      stored.push({
        ...storedMessageOf(account.id, folder, uid, box.uidValidity, { ...parsed, size: meta.size }, meta.internalDate ?? parsed.date ?? now),
        flags: meta.flags,
        inbox,
        bodyMissing: true,
      });
    } catch (e) {
      if (signal.aborted) throw new MailSearchError('cancelled');
      if (!(e instanceof ImapError)) throw e;
      // One message the server will not give: the others are still the answer.
    }
  }
  if (!stored.length) return [];
  await io.store.writeWindow(account.id, folder, box.uidValidity, stored);
  await io.store.trimWindow(account.id, MAIL_WINDOW_KEEP);
  const ids = stored.map((one) => io.store!.idOf(one));
  const [messages, marks] = await Promise.all([io.store.messagesFor(ids), io.store.marksFor(ids)]);
  const byId = new Map(messages.map((row) => [row.id, row]));
  const markOf = new Map(marks.map((row) => [row.id, row]));
  const groups = new Map<string, Array<{ message: { id: string; data: Record<string, unknown> }; mark: (typeof marks)[number] | null }>>();
  for (const row of messages) {
    const key = `${String(row.data.account ?? '')}\0${String(row.data.threadKey ?? '') || row.id}`;
    const list = groups.get(key) ?? [];
    list.push({ message: { id: row.id, data: row.data }, mark: markOf.get(row.id) ?? null });
    groups.set(key, list);
  }
  const out: MailThreadRow[] = [];
  for (const items of groups.values()) {
    const { thread } = threadRows(items, (id) => io.accounts.account(id) ?? null, new Set());
    out.push({ ...thread, source: 'account' });
  }
  return out.sort((a, b) => b.receivedAt - a.receivedAt);
}

function cancelledIf(signal: AbortSignal, e: unknown): unknown {
  if (signal.aborted) return new MailSearchError('cancelled');
  return e;
}
