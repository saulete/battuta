import type { StoreOp, StoreRecord } from '../../data-store.ts';
import { MAIL_CATEGORIES_OF_LABEL } from '../../../shared/mail-labels.ts';
import { STORE_BATCH_OPS_MAX } from '../../../shared/data-store.ts';
import type { MailInboxFilter } from '../../../shared/mail.ts';
import { MAIL_MARKS_SPACE, MAIL_MESSAGES_SPACE, type MailListedMessage } from './specs.ts';
import { withMarks, type StoreIo } from './io.ts';

/**
 * The inbox list's marks. It owns `summariesReady`: the marks written before the summary fields
 * existed are filled once, on the first list.
 */
export class MailInboxReads {
  private readonly io: StoreIo;
  private summariesReady = false;

  constructor(io: StoreIo) {
    this.io = io;
  }

  /**
   * The marks of the inbox list, filtered and ordered by marks themselves: no message body is read.
   * Old marks are filled from their messages once, so a restore from before this list still works.
   */
  async inboxMarks(filter: MailInboxFilter, account?: string, max = 1_000, folder?: string): Promise<StoreRecord[]> {
    this.io.ensureOpen();
    await this.summaries();
    // Archived/discarded are decided by the **latest** message, which is not necessarily one of the
    // marks the filter would keep: their query reads the account's marks (still without bodies) and
    // the service drops a thread whose latest one is not archived/discarded. The same is true of
    // «Importante» and «Spam»: a thread's face is its last message, so the query cannot keep only
    // the important marks and let an unverified one hide behind them.
    // «Destacados» keeps an archived thread with a star, as a mail program does.
    const active = filter !== 'archived' && filter !== 'discarded' && filter !== 'flagged' && filter !== 'everywhere' && filter !== 'folder';
    const where = [
      ...(account ? [{ field: 'account' as const, op: 'eq' as const, value: account }] : []),
      ...(active
        ? [{ field: 'archived' as const, op: 'eq' as const, value: false }, { field: 'discarded' as const, op: 'eq' as const, value: false }]
        : []),
      // «Recibidos» is the inbox of the account, not every folder the pass reads: a message the
      // person files under a label is mail to read, never a second new message. A mark from before
      // this split has no field and is mail of the inbox.
      ...(filter === 'all' || filter === 'important' || filter === 'normal' || filter === 'bulletin' || filter === 'spam'
        ? [{ field: 'inbox' as const, op: 'eq' as const, value: true }]
        : []),
      ...(filter === 'folder' && folder !== undefined ? [{ field: 'folder' as const, op: 'eq' as const, value: folder }] : []),
      // «Todos los correos»: every folder but spam and the trash.
      ...(filter === 'everywhere' ? [{ field: 'allHidden' as const, op: 'ne' as const, value: true }] : []),
    ];
    // «Normal», «Boletín» and «Spam» filter by the label of a whole thread. Reading the newest
    // 1.000 marks first would leave old spam or an old newsletter out of a big mailbox, so the
    // query looks for the categories of that label first and then brings the whole threads they
    // belong to, which is what decides their face and their reason.
    // «Destacados» the same way: the starred marks, then their whole threads.
    if (filter === 'normal' || filter === 'bulletin' || filter === 'spam' || filter === 'flagged') {
      const byCategory = filter === 'flagged' ? [] : await this.io.store.find(this.io.ctx, MAIL_MARKS_SPACE, {
        where: [...where, { field: 'category', op: 'in', value: [...MAIL_CATEGORIES_OF_LABEL[filter]] }],
        order: [{ field: 'receivedAt', desc: true }, { field: 'message' }], limit: max,
      });
      // A manual label keeps the rule's category (`auth`, `blocked`…), so the category query alone
      // would miss it. The marks with the manual label are the other half of the candidates.
      const byManual = await this.io.store.find(this.io.ctx, MAIL_MARKS_SPACE, {
        where: [...where, filter === 'flagged' ? { field: 'flagged', op: 'eq', value: true } : { field: 'manualLabel', op: 'eq', value: filter }],
        order: [{ field: 'receivedAt', desc: true }, { field: 'message' }], limit: max,
      });
      const candidates = [...byCategory, ...byManual];
      if (!candidates.length) return [];
      const byAccount = new Map<string, Set<string>>();
      const ownThread = new Map<string, StoreRecord>();
      for (const candidate of candidates) {
        const key = String(candidate.data.threadKey ?? '');
        if (!key) { ownThread.set(candidate.id, candidate); continue; }
        const owner = String(candidate.data.account ?? '');
        const keys = byAccount.get(owner) ?? new Set<string>();
        keys.add(key);
        byAccount.set(owner, keys);
      }
      const rows = new Map<string, StoreRecord>(ownThread);
      for (const [owner, keys] of byAccount) {
        const list = [...keys];
        for (let at = 0; at < list.length; at += 200) {
          const part = list.slice(at, at + 200);
          const found = await this.io.store.find(this.io.ctx, MAIL_MARKS_SPACE, {
            where: [
              { field: 'account', op: 'eq', value: owner },
              { field: 'threadKey', op: 'in', value: part },
              ...(active
                ? [{ field: 'archived' as const, op: 'eq' as const, value: false }, { field: 'discarded' as const, op: 'eq' as const, value: false }]
                : []),
            ],
            order: [{ field: 'receivedAt', desc: true }, { field: 'message' }], limit: Math.min(max * 2, 1_000),
          });
          for (const row of found) rows.set(row.id, row);
        }
      }
      return [...rows.values()].sort((a, b) =>
        Number(b.data.receivedAt) - Number(a.data.receivedAt) || String(a.data.message ?? '').localeCompare(String(b.data.message ?? '')),
      );
    }
    return await this.io.store.find(this.io.ctx, MAIL_MARKS_SPACE, {
      where, order: [{ field: 'receivedAt', desc: true }, { field: 'message' }], limit: max,
    });
  }

  /** One pass over the marks written before the summary fields existed, a store batch at a time. */
  private async summaries(): Promise<void> {
    if (this.summariesReady) return;
    this.summariesReady = true;
    for (;;) {
      const marks = await this.io.store.find(this.io.ctx, MAIL_MARKS_SPACE, {
        where: [{ field: 'receivedAt', op: 'null' }], order: [{ field: 'message' }], limit: STORE_BATCH_OPS_MAX,
      });
      if (!marks.length) break;
      const ids = marks.map((m) => m.id);
      const messages = await this.io.store.find(this.io.ctx, MAIL_MESSAGES_SPACE, {
        where: [{ field: 'id', op: 'in', value: ids }], limit: ids.length,
      });
      const byId = new Map(messages.map((m) => [m.id, m]));
      const ops: StoreOp[] = [];
      for (const mark of marks) {
        const m = byId.get(mark.id);
        const d = m?.data;
        ops.push({ op: 'update', space: MAIL_MARKS_SPACE, id: mark.id, data: {
          receivedAt: Number(d?.receivedAt ?? 0),
          threadKey: d?.threadKey === null || d?.threadKey === undefined ? '' : String(d.threadKey),
          subject: String(d?.subject ?? ''),
          fromName: d?.fromName === null || d?.fromName === undefined ? null : String(d.fromName),
          from: String(d?.from ?? ''),
          snippet: String(d?.snippet ?? ''),
          hasAttachments: d?.hasAttachments === true,
          folder: String(d?.folder ?? ''),
          // Before this split only the inbox was read: every mark that predates it is the inbox's.
          inbox: true,
          allMail: false,
          allHidden: false,
          messageId: String(d?.messageId ?? ''),
        } });
      }
      await this.io.store.batch(this.io.ctx, ops);
    }
    // The marks of a version before the inbox/`\All` split have no `inbox` field: all of them came
    // from the inbox, so they are filled once here, never guessed on every read.
    for (;;) {
      const marks = await this.io.store.find(this.io.ctx, MAIL_MARKS_SPACE, {
        where: [{ field: 'inbox', op: 'null' }], order: [{ field: 'message' }], limit: STORE_BATCH_OPS_MAX,
      });
      if (!marks.length) break;
      const ids = marks.map((m) => m.id);
      const messages = await this.io.store.find(this.io.ctx, MAIL_MESSAGES_SPACE, {
        where: [{ field: 'id', op: 'in', value: ids }], limit: ids.length,
      });
      const byId = new Map(messages.map((m) => [m.id, m]));
      await this.io.store.batch(this.io.ctx, marks.map((mark) => ({
        op: 'update' as const, space: MAIL_MARKS_SPACE, id: mark.id,
        data: {
          inbox: true,
          allMail: false,
          allHidden: false,
          messageId: String(byId.get(mark.id)?.data.messageId ?? ''),
        },
      })));
    }
  }}

/** One message row by its deterministic id, or null. */
export async function message(io: StoreIo, id: string): Promise<StoreRecord | null> {
  io.ensureOpen();
  const rows = await io.store.find(io.ctx, MAIL_MESSAGES_SPACE, { where: [{ field: 'id', op: 'eq', value: id }], limit: 1 });
  return rows[0] ?? null;
}

/** These messages' rows, in pages the store takes, for the local search's one read of a window. */
export async function messagesFor(io: StoreIo, ids: string[]): Promise<StoreRecord[]> {
  io.ensureOpen();
  const out: StoreRecord[] = [];
  for (let at = 0; at < ids.length; at += 200) {
    const part = ids.slice(at, at + 200);
    out.push(...await io.store.find(io.ctx, MAIL_MESSAGES_SPACE, {
      where: [{ field: 'id', op: 'in', value: part }], limit: part.length,
    }));
  }
  return out;
}

/**
 * The newest message of a thread in an account, the one a reply would answer; null if none. A
 * message from the account itself (its address or an alias) is never the newest: it can arrive as
 * received in a copy, from a list, or from a folder such as All Mail, and it is not what a reply
 * answers. The addresses come from the account, never from the message being looked at.
 */
export async function newestInThread(io: StoreIo, account: string, thread: string): Promise<StoreRecord | null> {
  io.ensureOpen();
  const own = io.ownOf(account);
  const rows = await io.store.find(io.ctx, MAIL_MESSAGES_SPACE, {
    where: [
      { field: 'account', op: 'eq', value: account },
      { field: 'threadKey', op: 'eq', value: thread },
      ...own.map((address) => ({ field: 'from', op: 'ne' as const, value: address })),
    ],
    // Two messages at the same instant: the id decides, the same way the thread's own order does.
    order: [{ field: 'receivedAt', desc: true }, { field: 'id', desc: true }],
    limit: 1,
  });
  return rows[0] ?? null;
}

/** The received message of an account with this Message-ID (the one a draft answers), newest first. */
export async function byMessageId(io: StoreIo, account: string, messageId: string): Promise<StoreRecord | null> {
  io.ensureOpen();
  const rows = await io.store.find(io.ctx, MAIL_MESSAGES_SPACE, {
    where: [{ field: 'account', op: 'eq', value: account }, { field: 'messageId', op: 'eq', value: messageId }],
    order: [{ field: 'receivedAt', desc: true }, { field: 'id', desc: true }],
    limit: 1,
  });
  return rows[0] ?? null;
}

/** A page of an account's messages, newest first. */
export async function list(io: StoreIo, account: string, o: { folder?: string; limit?: number; offset?: number } = {}): Promise<StoreRecord[]> {
  io.ensureOpen();
  const where = [{ field: 'account', op: 'eq' as const, value: account }];
  if (o.folder !== undefined) where.push({ field: 'folder', op: 'eq', value: o.folder });
  return await io.store.find(io.ctx, MAIL_MESSAGES_SPACE, {
    where,
    order: [{ field: 'receivedAt', desc: true }, { field: 'uid', desc: true }],
    limit: o.limit ?? 50,
    ...(o.offset ? { offset: o.offset } : {}),
  });
}

export async function count(io: StoreIo, account: string): Promise<number> {
  io.ensureOpen();
  return await io.store.count(io.ctx, MAIL_MESSAGES_SPACE, { where: [{ field: 'account', op: 'eq', value: account }] });
}

/** The marks of a move that had not been kept when the process stopped, for the next start. */
export async function pendingMoves(io: StoreIo, limit = 1_000): Promise<StoreRecord[]> {
  io.ensureOpen();
  return await io.store.find(io.ctx, MAIL_MARKS_SPACE, {
    where: [{ field: 'movePendingUntil', op: 'gt', value: 0 }],
    order: [{ field: 'movePendingUntil' }, { field: 'message' }], limit,
  });
}

/** The messages of one thread, oldest first, with their marks. */
export async function thread(io: StoreIo, account: string, threadKey: string, order: 'oldest' | 'latest' = 'oldest'): Promise<MailListedMessage[]> {
  io.ensureOpen();
  const messages = await io.store.find(io.ctx, MAIL_MESSAGES_SPACE, {
    where: [
      { field: 'account', op: 'eq', value: account },
      { field: 'threadKey', op: 'eq', value: threadKey },
    ],
    // The same order as `newestInThread`: the last one here is the one a reply is checked against.
    // For a move, «latest» takes the 200 newest first: the last one is the face of the thread.
    order: order === 'latest'
      ? [{ field: 'receivedAt', desc: true }, { field: 'id', desc: true }]
      : [{ field: 'receivedAt' }, { field: 'id' }],
    limit: 200,
  });
  if (order === 'latest') messages.reverse();
  return await withMarks(io, messages);
}

/** The marks of an account, for the list and for the tests. */
export async function marks(io: StoreIo, account: string): Promise<StoreRecord[]> {
  io.ensureOpen();
  return await io.store.find(io.ctx, MAIL_MARKS_SPACE, {
    where: [{ field: 'account', op: 'eq', value: account }], order: [{ field: 'message' }], limit: 1_000,
  });
}

/**
 * The copies of one message are shown once: the same account and Message-ID is one mail, with the
 * inbox copy first, then a real folder's, then an `\All` one (Gmail's labels repeat a message in
 * several folders). A mark without a Message-ID is its own and is never joined to another.
 */
export function copiesOnce(list: StoreRecord[]): StoreRecord[] {
  return onceBy(
    list,
    (row) => {
      const messageId = String(row.data.messageId ?? '');
      return messageId ? `${String(row.data.account ?? '')}\0${messageId}` : null;
    },
    (row) => row.data.inbox === true ? 0 : row.data.allMail === true ? 2 : 1,
  );
}

/** The same rule over a thread's rows, which carry the mark instead of being it. */
export function listedCopiesOnce(list: MailListedMessage[]): MailListedMessage[] {
  return onceBy(
    list,
    (item) => {
      const messageId = String(item.mark?.data.messageId ?? '');
      return messageId ? `${String(item.mark?.data.account ?? '')}\0${messageId}` : null;
    },
    (item) => item.mark?.data.inbox === true ? 0 : item.mark?.data.allMail === true ? 2 : 1,
  );
}

function onceBy<T>(list: T[], keyOf: (item: T) => string | null, rank: (item: T) => number): T[] {
  const best = new Map<string, { rank: number; item: T }>();
  for (const item of list) {
    const key = keyOf(item);
    if (!key) continue;
    const known = best.get(key);
    if (!known || rank(item) < known.rank) best.set(key, { rank: rank(item), item });
  }
  const out: T[] = [];
  const emitted = new Set<string>();
  for (const item of list) {
    const key = keyOf(item);
    if (!key) { out.push(item); continue; }
    if (emitted.has(key)) continue;
    emitted.add(key);
    out.push(best.get(key)!.item);
  }
  return out;
}
