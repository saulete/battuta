/** Reading the mail: the inbox, the Sent filter, one thread and the local marks of Battuta. */
import type { MailAccountBrief, MailInboxFilter, MailInboxView, MailThreadRow, MailThreadView } from '../../../shared/mail.ts';
import type { ShortQuestions } from '../../short-question.ts';
import { classifyInstructions } from '../classify.ts';
import { sentThreadKeyOf } from '../sent.ts';
import { mailboxOwner } from '../access.ts';
import type { MailAccountView } from '../settings.ts';
import type { MailListedMessage } from '../store.ts';
import type { StoreRecord } from '../../data-store.ts';
import { copiesOnce, listedCopiesOnce } from '../store.ts';
import type { MailIo } from './deps.ts';
import { manualOf, reviewReasonOf, shownOf } from './labels.ts';
import { flagsOf, reviewRow, sentItems, threadRows } from './rows.ts';
import { appliedFilterOf } from '../store.ts';

/** One message's body for its iframe route; the body never travels through the page. */
export async function mailBody(io: MailIo, id: string): Promise<{ html: string | null; text: string } | null> {
  await io.ensureStore();
  if (!io.store?.isOpen()) return null;
  const row = await io.store.message(id);
  if (!row) return null;
  return { html: typeof row.data.html === 'string' ? row.data.html : null, text: String(row.data.text ?? '') };
}

/** The unified inbox: one row per thread, newest first, with the accounts and sync lines. */
export async function mailInbox(io: MailIo, filter: MailInboxFilter, accountId?: string, limit = 60, offset = 0, folder?: string, tag?: string): Promise<MailInboxView> {
  const accounts = io.started() ? io.accounts.accounts() : [];
  const briefs: MailAccountBrief[] = accounts.map((a) => ({
    id: a.id, name: a.name, address: a.address, aliases: [...a.aliases], signatures: { ...a.signatures },
    ...(a.oauth ? { oauth: true } : {}), ...(a.oauth?.secretExpiresAt ? { secretExpiresAt: a.oauth.secretExpiresAt } : {}),
  }));
  const sync = Object.fromEntries(accounts.flatMap((a) => {
    const line = io.accountLine(a.id);
    return line ? [[a.id, line]] : [];
  }));
  const out: MailInboxView = {
    accounts: briefs, threads: [], filter, folders: [], tags: [],
    ...(filter === 'folder' && folder !== undefined ? { folder } : {}),
    ...(filter === 'tag' && tag !== undefined ? { tag } : {}),
    unread: 0, unreadByAccount: {}, hasMore: false,
    review: { rows: [], total: 0, failure: null },
    classifyError: io.classifyError(),
    updatedAt: Math.max(0, ...Object.values(sync).map((s) => s.at ?? 0)),
    // Two facts, not one: a chosen model without criteria asks for the criteria, not for a model.
    model: io.started() && !!io.accounts.classify().model,
    criteria: io.started() && !!io.accounts.criteria().trim(),
    sync,
  };
  if (!io.store?.isOpen() && accounts.length > 0) await io.ensureStore();
  if (!io.store?.isOpen()) return out;
  // The column: the folders of the accounts it shows, as their last LIST left them, with the number
  // of unread ones the server gives (never a count of Battuta's own rows).
  const shown = accountId ? accounts.filter((a) => a.id === accountId) : accounts;
  for (const account of shown) {
    const hidden = new Set(account.hiddenFolders);
    for (const one of await io.store.folders(account.id)) {
      out.folders.push({
        account: account.id, name: one.name, display: one.display,
        role: one.role, parent: one.parent, depth: one.depth,
        selectable: one.selectable, synced: one.synced,
        ...(hidden.has(one.name) ? { hidden: true } : {}),
        unread: one.unseen,
      });
    }
  }
  // The person's own tags, for the column and the menu: only the accounts they may see.
  out.tags = await io.tags()?.list({ kind: 'person', id: io.d.principalId }) ?? [];
  // One count per account, by the marks' index: the column says how many wait unread in each.
  for (const account of accounts) out.unreadByAccount[account.id] = await io.store.unreadCount(account.id);
  if (filter === 'sent') return await sentInbox(io, out, accounts, accountId, limit, offset);
  if (filter === 'folder' && folder !== undefined) {
    out.unread = out.folders.find((f) => f.account === accountId && f.name === folder)?.unread ?? 0;
  }
  const classify = io.accounts.classify();
  const now = io.d.now?.() ?? Date.now();
  await io.store.expireReview(classify.reviewDays, now).catch((e: unknown) => {
    io.d.log?.(`mail review expiry: ${e instanceof Error ? e.message : String(e)}`);
    return 0;
  });
  if (filter === 'all' && classify.previousUntil <= now) {
    const stats = await io.store.previousStats().catch(() => ({ count: 0, total: 0, textLength: 0 }));
    // The batch pays the instructions once, a header per message and one short answer each.
    const instructions = classifyInstructions(io.accounts.criteria(), classify.ask).length;
    const batches = Math.ceil(stats.count / 20);
    const tokens = Math.ceil((stats.textLength + batches * instructions + stats.count * 220) / 4) + stats.count * 10;
    let spent = 0;
    try { spent = questions(io)?.spentToday?.('mail').tokens ?? 0; } catch { /* not wired yet */ }
    out.previous = {
      count: stats.count,
      total: stats.total,
      tokens,
      maxTokens: classify.budget.maxTokens,
      left: Math.max(0, classify.budget.maxTokens - spent),
    };
  }
  // «Destacados» and «Todos los correos» show a message once, though the account has a copy of it in
  // every label: the inbox's copy, else a real folder's, else the `\All` one.
  let raw: StoreRecord[];
  if (filter === 'tag') {
    // Only the accounts this person owns and still has: a removed or unread account is not in the view.
    const seenAccounts = new Set(accounts.filter((a) => a.imap && mailboxOwner(a, io.d.principalId) === io.d.principalId).map((a) => a.id));
    const pairs = tag ? await io.tags()?.threadsWithTag(tag, (owner) => seenAccounts.has(owner)) ?? [] : [];
    const groups = new Map<string, string[]>();
    for (const pair of pairs) {
      if (accountId && pair.account !== accountId) continue;
      (groups.get(pair.account) ?? groups.set(pair.account, []).get(pair.account)!).push(pair.threadKey);
    }
    raw = (await Promise.all([...groups].map(([owner, keys]) => io.store!.marksOfThreads(owner, keys)))).flat();
  } else if (filter === 'discarded') {
    // «Papelera»: the accounts' real Trash folders, all of them at once (or the chosen account's).
    raw = (await Promise.all(out.folders.filter((f) => f.role === 'trash').map((f) => io.store!.inboxMarks('folder', f.account, 1_000, f.name)))).flat()
      .sort((a, b) => Number(b.data.receivedAt) - Number(a.data.receivedAt));
  } else {
    raw = await io.store.inboxMarks(filter, accountId, 1_000, folder);
  }
  const marks = filter === 'everywhere' || filter === 'flagged' ? copiesOnce(raw) : raw;
  const groups = new Map<string, typeof marks>();
  for (const mark of marks) {
    const d = mark.data;
    const key = `${String(d.account ?? '')}\0${String(d.threadKey ?? '') || mark.id}`;
    (groups.get(key) ?? groups.set(key, []).get(key)!).push(mark);
  }
  const rows: MailThreadRow[] = [];
  const reviewRows: MailThreadRow[] = [];
  const built: Array<{ row: MailThreadRow; key: string; ids: string[] }> = [];
  const corrections = importantCorrections(io);
  for (const items of groups.values()) {
    const latest = items[0]!;
    const d = latest.data;
    // «Archivados en Battuta»: what earlier versions archived or discarded only here.
    if (filter === 'archived' && d.archived !== true && d.discarded !== true) continue;
    const account = accounts.find((a) => a.id === String(d.account ?? ''));
    // A manual label anywhere in the thread wins over a later doubt: the thread leaves the block.
    const reviewReason = d.category === 'review' && !manualOf(items)
      ? reviewReasonOf(d.reason)
      : null;
    if (reviewReason && filter === 'important') {
      reviewRows.push(reviewRow(latest, items, account, reviewReason));
      continue;
    }
    const shown = shownOf(latest, items, corrections);
    const important = shown.important;
    const applied = appliedFilterOf(latest);
    const row: MailThreadRow = {
      id: String(d.message ?? latest.id),
      account: String(d.account ?? ''),
      accountName: account?.name ?? String(d.account ?? ''),
      accountAddress: account?.address ?? '',
      subject: String(d.subject ?? ''),
      fromName: String(d.fromName ?? '') || String(d.from ?? ''),
      from: String(d.from ?? ''),
      snippet: String(d.snippet ?? ''),
      receivedAt: Number(d.receivedAt ?? 0),
      messages: items.length,
      unread: items.some((m) => m.data.seen !== true),
      important,
      label: shown.label,
      reason: shown.reason,
      archived: d.archived === true,
      discarded: d.discarded === true,
      hasAttachments: d.hasAttachments === true,
      ...flagsOf(items),
      ...(reviewReason ? { review: reviewReason } : {}),
      ...(applied ? { filter: applied } : {}),
    };
    rows.push(row);
    built.push({ row, key: String(d.threadKey ?? ''), ids: items.map((m) => String(m.data.message ?? m.id)) });
  }
  const reviewFailure = (['key', 'unpriced', 'failed', 'budget'] as const)
    .find((reason) => reviewRows.some((row) => row.review === reason)) ?? null;
  out.review = { rows: reviewRows, total: reviewRows.length, failure: reviewFailure };
  // «Respondido»: one read of the sent copies and the sent drafts for this page, never one per row.
  // Both the row and the reader use the same predicates: a sent copy with In-Reply-To, or a sent
  // hand reply/draft for a received message of the thread.
  if (io.sentStore?.isOpen()) {
    const keysOf = new Map<string, string[]>();
    for (const { row, key } of built) {
      if (!key) continue;
      (keysOf.get(row.account) ?? keysOf.set(row.account, []).get(row.account)!).push(key);
    }
    for (const [accountId, keys] of keysOf) {
      const replies = await io.sentStore.repliesFor(accountId, keys);
      for (const { row, key } of built) {
        const reply = row.account === accountId ? replies.get(key) : undefined;
        if (reply) row.repliedAt = reply.at;
      }
    }
  }
  if (io.draftStore?.isOpen()) {
    const drafts = await io.draftStore.sentRepliesFor(built.flatMap((one) => one.ids));
    for (const { row, ids } of built) {
      for (const id of ids) {
        const one = drafts.get(id);
        if (one && (row.repliedAt === undefined || one.at > row.repliedAt)) row.repliedAt = one.at;
      }
    }
  }
  rows.sort((a, b) => b.receivedAt - a.receivedAt);
  // «Todo» filters by the label of the thread, after grouping, so a thread with an important
  // message is not also listed as a normal one, and a last spam message is not rescued by an
  // important one.
  const label = filter === 'important' || filter === 'normal' || filter === 'bulletin' || filter === 'spam' ? filter : null;
  const kept = label ? rows.filter((r) => r.label === label) : filter === 'flagged' ? rows.filter((r) => r.flagged) : rows;
  // «Importantes» counts what is unread in the block too; the label says «sin leer», not «pendiente».
  out.unread = kept.filter((r) => r.unread).length
    + (filter === 'important' ? reviewRows.filter((row) => row.unread).length : 0);
  out.hasMore = kept.length > offset + Math.max(0, Math.min(limit, 200));
  out.threads = kept.slice(offset, offset + Math.max(0, Math.min(limit, 200)));
  // A real folder with messages below the ones Battuta keeps: «Cargar más» asks the account.
  if (filter === 'folder' && folder !== undefined && accountId) {
    out.hasOlder = ((await io.store?.minUid(accountId, folder)) ?? 0) > 1;
  }
  // The person's tags of each row, one read per account: the pills, without a query per row.
  if (out.threads.length && io.tags()?.isOpen()) {
    const keys = new Map(built.map((one) => [one.row, one.key]));
    const byAccount = new Map<string, string[]>();
    for (const row of out.threads) {
      const key = keys.get(row);
      if (!key) continue;
      (byAccount.get(row.account) ?? byAccount.set(row.account, []).get(row.account)!).push(key);
    }
    for (const [owner, threadKeys] of byAccount) {
      const refs = await io.tags()!.refsByThread(owner, threadKeys);
      for (const row of out.threads) {
        const key = keys.get(row);
        const found = key ? refs.get(key) : undefined;
        if (row.account === owner && found?.length) row.tags = found;
      }
    }
  }
  return out;
}

/**
 * The Sent filter: one row per thread with a sent copy, its face the newest sent message. The
 * received messages of the same thread are still in the reader; the list shows what was written.
 */
async function sentInbox(io: MailIo, out: MailInboxView, accounts: MailAccountView[], accountId: string | undefined, limit: number, offset: number): Promise<MailInboxView> {
  if (!io.sentStore?.isOpen()) return out;
  const chosen = accountId ? accounts.filter((a) => a.id === accountId) : accounts;
  const rows: MailThreadRow[] = [];
  for (const account of chosen) {
    const sent = await io.sentStore.list(account.id, { limit: 1_000 });
    const groups = new Map<string, typeof sent>();
    for (const row of sent) {
      const key = sentThreadKeyOf(row.data) || row.id;
      (groups.get(key) ?? groups.set(key, []).get(key)!).push(row);
    }
    for (const items of groups.values()) {
      const latest = items[0]!;
      const d = latest.data;
      rows.push({
        id: latest.id,
        account: account.id,
        accountName: account.name,
        accountAddress: account.address,
        subject: d.subject,
        fromName: d.from.name ?? '',
        from: d.from.address,
        to: d.to,
        snippet: d.snippet,
        receivedAt: d.receivedAt,
        messages: items.length,
        unread: false,
        important: false,
        label: 'normal',
        reason: null,
        archived: false,
        discarded: false,
        hasAttachments: false,
        sent: true,
      });
    }
  }
  rows.sort((a, b) => b.receivedAt - a.receivedAt);
  out.hasMore = rows.length > offset + Math.max(0, Math.min(limit, 200));
  out.threads = rows.slice(offset, offset + Math.max(0, Math.min(limit, 200)));
  return out;
}

/**
 * One thread, oldest first. Reading never marks: the page marks it read with its own click
 * (`markThread`), so a session, a routine or a flow that reads a thread leaves it as it was.
 */
export async function mailThread(io: MailIo, id: string): Promise<MailThreadView | null> {
  const data = await threadData(io, id);
  if (!data) return null;
  const view = threadRows(data.items, (id) => io.accounts.account(id), importantCorrections(io));
  const { account, key, received } = data;
  const reply = key && io.sentStore?.isOpen() && received.length
    ? await io.sentStore.repliedAt(account, key)
    : null;
  // The same rule as the row: a sent copy with In-Reply-To, or a sent hand reply/draft for a
  // received message. The newest of both is «Respondido»; only a sent copy can be opened.
  let answeredAt = reply?.at ?? null;
  let replyId = reply?.id;
  if (key && io.draftStore?.isOpen()) {
    const ids = received.map((item) => item.message.id).filter(Boolean);
    const drafts = await io.draftStore.sentRepliesFor(ids);
    for (const one of drafts.values()) {
      if (answeredAt === null || one.at > answeredAt) {
        answeredAt = one.at;
        replyId = undefined;
      }
    }
  }
  const summary = key ? await io.summaries?.current(account, key, data.items) ?? null : null;
  // The tags of the whole thread: the reader's «Etiquetar» shows which ones are on.
  const tags = key && io.tags()?.isOpen() ? await io.tags()!.forThreads(account, [key]) : [];
  return {
    thread: tags.length ? { ...view.thread, tags } : view.thread, messages: view.messages, canDraft: io.started() && !!io.accounts.reply().model,
    summaryModel: io.started() && !!io.accounts.reply().model,
    ...(answeredAt !== null ? { repliedAt: answeredAt } : {}),
    ...(replyId ? { replyId } : {}),
    ...(summary ? { summary } : {}),
  };
}

/** What one thread is made of, inside: its received rows, its sent copies and both in reading order. */
export interface MailThreadData {
  account: string;
  key: string;
  received: MailListedMessage[];
  items: Array<{ message: { id: string; data: Record<string, unknown> }; mark: StoreRecord | null }>;
}

/**
 * The thread behind an id, root or sent copy, without its marks: the reader, «Resumir el hilo» and
 * their tests read it the same way. One message in several folders (Gmail's labels, `\All`) is one
 * message here: the inbox copy is the one read and the one whose body is fetched.
 */
export async function threadData(io: MailIo, id: string): Promise<MailThreadData | null> {
  await io.ensureStore();
  if (!io.store?.isOpen()) return null;
  const root = await io.store.message(id);
  // A row opened from the Sent filter has no received root: its sent copy is the way in.
  const sentRoot = root || !io.sentStore?.isOpen() ? null : await io.sentStore.message(id);
  if (!root && !sentRoot) return null;
  const account = String(root?.data.account ?? sentRoot?.data.account ?? '');
  const key = String(root?.data.threadKey ?? (sentRoot ? sentThreadKeyOf(sentRoot.data) ?? '' : ''));
  const received = listedCopiesOnce(key
    ? await io.store.thread(account, key)
    : root ? [{ message: root, mark: await markOf(io, root.id) }] : []);
  // A message whose body was over the person's days has its headers only: reading the thread asks
  // for it now, read-only, and only for the copies this thread shows.
  const missing = received.filter((item) => item.message.data.bodyMissing === true).map((item) => item.message.id);
  if (missing.length && io.bodies) {
    await io.bodies.fill(account, missing).catch((e: unknown) => {
      io.d.log?.(`mail body: ${e instanceof Error ? e.message : String(e)}`);
    });
    await Promise.all(received.map(async (item) => {
      if (!missing.includes(item.message.id)) return;
      const fresh = await io.store?.message(item.message.id);
      if (fresh) item.message = fresh;
    }));
  }
  const sent = key && io.sentStore?.isOpen() ? await io.sentStore.thread(account, key) : sentRoot ? [sentRoot] : [];
  return { account, key, received, items: [...received, ...sentItems(sent)] };
}

/** What the page marks: read and the star, in the account too (archiving and the trash are relocate/). */
export interface MailMarkChange { seen?: boolean; flagged?: boolean }
/** The person's read or star on some messages (service/flags.ts); false when one is not there. */
export type MailFlagMarker = (ids: string[], change: { seen?: boolean; flagged?: boolean }) => Promise<boolean>;

/** One message's read or star, in Battuta and pending for the account. */
export async function markMail(io: MailIo, id: string, patch: MailMarkChange, flags: MailFlagMarker): Promise<boolean> {
  await io.ensureStore();
  if (!io.store?.isOpen()) throw new Error('mail: no store');
  if (!(await io.store.message(id))) return false;
  const { seen, flagged } = patch;
  return await flags([id], { ...(seen !== undefined ? { seen } : {}), ...(flagged !== undefined ? { flagged } : {}) });
}

/**
 * The same mark for every message of one thread; the star goes on its newest received message
 * (as a mail program stars one message) and comes off all of them.
 */
export async function markThread(io: MailIo, id: string, patch: MailMarkChange, flags: MailFlagMarker): Promise<boolean> {
  await io.ensureStore();
  if (!io.store?.isOpen()) throw new Error('mail: no store');
  const root = await io.store.message(id);
  if (!root) return false;
  const account = String(root.data.account ?? '');
  const key = String(root.data.threadKey ?? '');
  // The copies of one message in several folders are one message: its star goes to the inbox copy.
  const items = listedCopiesOnce(key ? await io.store.thread(account, key) : [{ message: root, mark: await markOf(io, root.id) }]);
  const ids = items.map((item) => item.message.id);
  const { seen, flagged } = patch;
  if (seen !== undefined && !(await flags(ids, { seen }))) return false;
  if (flagged !== undefined) {
    const newest = [...items].sort((a, b) => Number(b.message.data.receivedAt) - Number(a.message.data.receivedAt))[0];
    const which = flagged ? (newest ? [newest.message.id] : []) : ids;
    if (which.length && !(await flags(which, { flagged }))) return false;
  }
  return true;
}

/** The short questions, built by wiring after the service starts; absent means no estimate. */
function questions(io: MailIo): ShortQuestions | undefined {
  const q = io.d.shortQuestions;
  return typeof q === 'function' ? q() : q;
}

async function markOf(io: MailIo, id: string): Promise<MailListedMessage['mark']> {
  return (await io.store?.marksFor([id]))?.[0] ?? null;
}

/** The addresses the person corrected to important; their rows say «lo moviste tú». */
function importantCorrections(io: MailIo): Set<string> {
  if (!io.started()) return new Set();
  return new Set(io.accounts.corrections().filter((c) => c.important).map((c) => c.value.trim().toLowerCase()));
}
