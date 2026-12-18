import { createHash } from 'node:crypto';
import type { StoreRecord } from '../../data-store.ts';
import { MAIL_SUMMARIES_SPACE } from './specs.ts';
import type { StoreIo } from './io.ts';

/**
 * One summary per account and thread, with a deterministic id: asking again rewrites the same row
 * instead of piling versions. It is derived data (`rebuild`), so a backup leaves it out and it comes
 * back when the person asks for it again.
 */
export const summaryIdOf = (account: string, threadKey: string): string =>
  createHash('sha256').update(['summary', account, threadKey].join('\0')).digest('hex');

export async function threadSummary(io: StoreIo, account: string, threadKey: string): Promise<StoreRecord | null> {
  io.ensureOpen();
  if (!account || !threadKey) return null;
  const rows = await io.store.find(io.ctx, MAIL_SUMMARIES_SPACE, {
    where: [{ field: 'id', op: 'eq', value: summaryIdOf(account, threadKey) }], limit: 1,
  });
  return rows[0] ?? null;
}

export async function saveThreadSummary(io: StoreIo, o: {
  account: string; threadKey: string; text: string; model: string;
  messages: number; signature: string; at: number;
}): Promise<void> {
  io.ensureOpen();
  const id = summaryIdOf(o.account, o.threadKey);
  const data = {
    account: o.account, threadKey: o.threadKey, text: o.text, model: o.model,
    messages: o.messages, signature: o.signature, at: o.at,
  };
  const rows = await io.store.find(io.ctx, MAIL_SUMMARIES_SPACE, {
    where: [{ field: 'id', op: 'eq', value: id }], limit: 1,
  });
  if (rows[0]) await io.store.update(io.ctx, MAIL_SUMMARIES_SPACE, id, data);
  else await io.store.insert(io.ctx, MAIL_SUMMARIES_SPACE, [{ id, scope: { kind: 'all' }, data }]);
}

/** The thread moved on or its account is gone: the stale summary goes, and the next click writes one. */
export async function deleteThreadSummary(io: StoreIo, account: string, threadKey: string): Promise<number> {
  io.ensureOpen();
  return await io.store.delete(io.ctx, MAIL_SUMMARIES_SPACE, [summaryIdOf(account, threadKey)]);
}

/** Every summary of one account, for removing an account's rows with its mail. */
export async function deleteSummariesOf(io: StoreIo, account: string): Promise<number> {
  io.ensureOpen();
  let deleted = 0;
  for (;;) {
    const rows = await io.store.find(io.ctx, MAIL_SUMMARIES_SPACE, {
      where: [{ field: 'account', op: 'eq', value: account }], limit: 1_000,
    });
    if (!rows.length) return deleted;
    deleted += await io.store.delete(io.ctx, MAIL_SUMMARIES_SPACE, rows.map((r) => r.id));
    if (rows.length < 1_000) return deleted;
  }
}
