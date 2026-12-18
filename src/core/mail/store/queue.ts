import type { StoreFilter, StoreOp } from '../../data-store.ts';
import type { MailReason } from '../../../shared/mail-labels.ts';
import { MAIL_MARKS_SPACE, MAIL_MESSAGES_SPACE, type MailClassifyItem, type MailListedMessage } from './specs.ts';
import { marksFor, withMessages, type StoreIo } from './io.ts';

/** A review row older than the person's window becomes Normal, marked «sin revisar». */
export async function expireReview(io: StoreIo, days: number, now = io.now()): Promise<number> {
  io.ensureOpen();
  const cutoff = now - Math.max(1, days) * 86_400_000;
  const marks = await io.store.find(io.ctx, MAIL_MARKS_SPACE, {
    where: [
      { field: 'category', op: 'eq', value: 'review' },
      { field: 'manual', op: 'eq', value: false },
    ],
    order: [{ field: 'receivedAt' }], limit: 1_000,
  });
  // It counts from when it entered the block; old marks without that clock fall back to the date.
  const old = marks.filter((mark) => Number(mark.data.reviewAt ?? 0) > 0
    ? Number(mark.data.reviewAt) <= cutoff
    : Number(mark.data.receivedAt ?? 0) <= cutoff);
  if (!old.length) return 0;
  await io.markMany(old.map((mark) => ({
    id: mark.id,
    data: { category: 'normal', important: false, reason: 'unreviewed', classify: 'done', reviewAt: 0 },
  })));
  return old.length;
}

/** The marks of the old Normal mail, in the order the offer takes them. */
function previousWhere(): StoreFilter[] {
  return [
    { field: 'preconnect', op: 'eq', value: true },
    { field: 'sentFolder', op: 'ne', value: true },
    { field: 'classify', op: 'eq', value: 'skipped' },
    { field: 'category', op: 'eq', value: 'normal' },
    { field: 'manual', op: 'eq', value: false },
  ];
}

/** The old mail waiting for «Clasificarlos ahora»: the batch, what is left and its text. */
export async function previousStats(io: StoreIo, limit = 1_000): Promise<{ count: number; total: number; textLength: number }> {
  io.ensureOpen();
  const where = previousWhere();
  const [marks, total] = await Promise.all([
    io.store.find(io.ctx, MAIL_MARKS_SPACE, {
      where, order: [{ field: 'receivedAt', desc: true }], limit,
    }),
    io.store.count(io.ctx, MAIL_MARKS_SPACE, { where }),
  ]);
  return {
    count: marks.length,
    total,
    textLength: marks.reduce((n, mark) => n + Number(mark.data.textLength ?? 0), 0),
  };
}

/** Puts the old Normal mail in the classifier's queue: pending no longer counts in the notice. */
export async function preparePrevious(io: StoreIo, limit = 1_000): Promise<number> {
  io.ensureOpen();
  const marks = await io.store.find(io.ctx, MAIL_MARKS_SPACE, {
    where: previousWhere(), order: [{ field: 'receivedAt', desc: true }], limit,
  });
  if (!marks.length) return 0;
  await io.markMany(marks.map((mark) => ({
    id: String(mark.data.message ?? mark.id),
    data: { classify: 'pending', attempts: 0, retryAt: 0, lastError: null },
  })));
  return marks.length;
}

/** The messages of a folder that already existed at its first window, with their marks. */
export async function firstWindow(io: StoreIo, account: string, folder: string, baselineAt: number, limit = 10_000): Promise<MailListedMessage[]> {
  io.ensureOpen();
  if (!baselineAt) return [];
  const out: MailListedMessage[] = [];
  for (let offset = 0; out.length < limit; offset += 1_000) {
    const messages = await io.store.find(io.ctx, MAIL_MESSAGES_SPACE, {
      where: [
        { field: 'account', op: 'eq', value: account },
        { field: 'folder', op: 'eq', value: folder },
        { field: 'receivedAt', op: 'le', value: baselineAt },
      ],
      order: [{ field: 'receivedAt', desc: true }, { field: 'uid', desc: true }],
      limit: Math.min(1_000, limit - out.length), offset,
    });
    if (!messages.length) break;
    const marks = await marksFor(io, messages.map((message) => message.id));
    const byId = new Map(marks.map((mark) => [String(mark.data.message), mark]));
    out.push(...messages.map((message) => ({ message, mark: byId.get(message.id) ?? null })));
    if (messages.length < 1_000) break;
  }
  return out;
}

/**
 * The one-time backfill of rows that already existed: it only writes `preconnect`, `sentFolder`
 * and the text length the cost needs, never a category, classification or notice.
 */
export async function markFirstWindow(io: StoreIo, updates: Array<{
  message: string;
  mark: string | null;
  data: { preconnect?: boolean; sentFolder?: boolean; textLength?: number };
}>): Promise<number> {
  io.ensureOpen();
  const marks = updates.filter((u): u is typeof u & { mark: string } => !!u.mark)
    .map((u) => ({ id: u.mark, data: u.data }));
  if (marks.length) await io.markMany(marks);
  for (let at = 0; at < updates.length; at += 100) {
    const data = updates.slice(at, at + 100).map((u) => ({
      op: 'update' as const,
      space: MAIL_MESSAGES_SPACE,
      id: u.message,
      data: {
        ...(u.data.preconnect !== undefined ? { preconnect: u.data.preconnect } : {}),
        ...(u.data.sentFolder !== undefined ? { sentFolder: u.data.sentFolder } : {}),
      },
    }));
    await io.store.batch(io.ctx, data);
  }
  return updates.length;
}

/** Review rows the person can send to the model again after fixing the key, model or price. */
export async function retryReview(io: StoreIo): Promise<number> {
  io.ensureOpen();
  const marks = await io.store.find(io.ctx, MAIL_MARKS_SPACE, {
    where: [
      { field: 'category', op: 'eq', value: 'review' },
      { field: 'manual', op: 'eq', value: false },
      { field: 'classify', op: 'ne', value: 'pending' },
    ],
    order: [{ field: 'receivedAt', desc: true }], limit: 1_000,
  });
  const retry = marks.filter((mark) => {
    const reason = String(mark.data.reason ?? '');
    return reason === 'failed' || reason === 'key' || reason === 'unpriced';
  });
  if (!retry.length) return 0;
  await io.markMany(retry.map((mark) => ({
    id: mark.id,
    data: { classify: 'pending', attempts: 0, retryAt: 0, lastError: null },
  })));
  return retry.length;
}

/** The pending marks whose retry time has come, oldest first, for the classifier. */
export async function pending(io: StoreIo, now = io.now(), limit = 200): Promise<MailClassifyItem[]> {
  io.ensureOpen();
  const marks = await io.store.find(io.ctx, MAIL_MARKS_SPACE, {
    where: [
      { field: 'classify', op: 'eq', value: 'pending' },
      { field: 'retryAt', op: 'le', value: now },
      { field: 'manual', op: 'eq', value: false },
      { field: 'sentFolder', op: 'ne', value: true },
    ],
    order: [{ field: 'retryAt' }, { field: 'message' }], limit,
  });
  return await withMessages(io, marks);
}

/**
 * The new messages that still have no notice, newest first, with their marks. The filter is in the
 * query and the pages go on past the first hundred, so a hundred already-notified marks or a run of
 * pending normals never hides the new ones.
 */
export async function unnotified(io: StoreIo, limit = 100): Promise<MailClassifyItem[]> {
  return await unnotifiedOf(io, limit, false);
}

/** The important messages that still have no notice: the same pages, narrowed to `important`. */
export async function importantUnnotified(io: StoreIo, limit = 100): Promise<MailClassifyItem[]> {
  return await unnotifiedOf(io, limit, true);
}

async function unnotifiedOf(io: StoreIo, limit: number, onlyImportant: boolean): Promise<MailClassifyItem[]> {
  io.ensureOpen();
  const out: MailClassifyItem[] = [];
  const page = 200;
  for (let offset = 0; out.length < limit; offset += page) {
    const messages = await io.store.find(io.ctx, MAIL_MESSAGES_SPACE, {
      where: [{ field: 'notified', op: 'eq', value: false }],
      order: [{ field: 'receivedAt', desc: true }, { field: 'uid', desc: true }],
      limit: page, offset,
    });
    if (!messages.length) break;
    const byId = new Map(messages.map((m) => [m.id, m]));
    const marks = await io.store.find(io.ctx, MAIL_MARKS_SPACE, {
      where: [
        ...(onlyImportant ? [{ field: 'important', op: 'eq' as const, value: true }] : []),
        { field: 'message', op: 'in', value: messages.map((m) => m.id) },
      ],
      order: [{ field: 'message' }], limit: messages.length,
    });
    for (const mark of marks) {
      const message = byId.get(String(mark.data.message));
      if (message) out.push({ mark, message });
    }
    if (messages.length < page) break;
  }
  return out.slice(0, limit);
}

/**
 * A classification that ends now and, when `treated`, its row's notified flag in the same
 * transaction: a crash cannot leave a normal `done` row that `trim` protects forever.
 */
export async function settle(io: StoreIo, id: string, data: {
  category?: string; important?: boolean; classify?: string; model?: string | null; reason?: MailReason | null;
  attempts?: number; retryAt?: number; lastError?: string | null;
}, treated: boolean): Promise<void> {
  io.ensureOpen();
  // «Por revisar» counts its own days: a message that arrives with a three-week-old date must
  // still get its full window. Leaving the block clears the clock.
  const mark = data.category === 'review'
    ? { ...data, reviewAt: io.now() }
    : data.category ? { ...data, reviewAt: 0 } : data;
  const ops: StoreOp[] = [{ op: 'update', space: MAIL_MARKS_SPACE, id, data: mark }];
  if (treated) ops.push({ op: 'update', space: MAIL_MESSAGES_SPACE, id, data: { notified: true } });
  await io.store.batch(io.ctx, ops);
}

/** Marks a batch as notified (the notice piece calls this); never touches a mark. */
export async function setNotified(io: StoreIo, ids: string[], notified = true): Promise<void> {
  io.ensureOpen();
  for (let at = 0; at < ids.length; at += 100) {
    await io.store.batch(io.ctx, ids.slice(at, at + 100).map((id) => ({
      op: 'update' as const, space: MAIL_MESSAGES_SPACE, id, data: { notified },
    })));
  }
}
