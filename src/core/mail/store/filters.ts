import type { StoreRecord } from '../../data-store.ts';
import { MAIL_MARKS_SPACE, type MailClassifyItem } from './specs.ts';
import { withMessages, type StoreIo } from './io.ts';
import type { MailFilterAppliedView, MailFilterActionView } from '../../../shared/mail.ts';

/**
 * The marks a filter pass takes: new inbox mail whose row Battuta saved after the filter existed,
 * which no filter has considered yet and whose failures have not reached three. The notice flag
 * only lets a first attempt in: a message whose account move failed is tried again although its
 * notice already went out.
 *
 * The time is the row's own `createdAt` (when Battuta saved it), never the sender's `Date` or the
 * server's `INTERNALDATE`: mail that arrives with an old date is still new mail.
 */
export async function filterCandidates(io: StoreIo, minCreatedAt: number, limit: number): Promise<MailClassifyItem[]> {
  io.ensureOpen();
  const marks = await io.store.find(io.ctx, MAIL_MARKS_SPACE, {
    where: [
      { field: 'inbox', op: 'eq', value: true },
      { field: 'filterAt', op: 'null' },
      { field: 'createdAt', op: 'gt', value: minCreatedAt },
    ],
    order: [{ field: 'receivedAt' }, { field: 'message' }],
    limit: 400,
  });
  const ready = marks.filter((mark) => Number(mark.data.filterTries ?? 0) < 3);
  if (!ready.length) return [];
  const items = await withMessages(io, ready);
  return items
    .filter((item) => item.message.data.notified !== true || Number(item.mark.data.filterTries ?? 0) > 0)
    .slice(0, limit);
}

/**
 * How many messages this filter put in the trash in the last hour: its own brake. It counts the
 * filter that gave the trash, not the first one that matched the message.
 */
export async function filterTrashCount(io: StoreIo, filterId: string, since: number): Promise<number> {
  io.ensureOpen();
  return await io.store.count(io.ctx, MAIL_MARKS_SPACE, {
    where: [
      { field: 'trashFilterId', op: 'eq', value: filterId },
      { field: 'trashedAt', op: 'ge', value: since },
    ],
  });
}

/** How many messages the flows put in the trash in this account in the last hour: their shared brake. */
export async function flowTrashCount(io: StoreIo, account: string, since: number): Promise<number> {
  io.ensureOpen();
  return await io.store.count(io.ctx, MAIL_MARKS_SPACE, {
    where: [
      { field: 'account', op: 'eq', value: account },
      { field: 'actionBy', op: 'eq', value: 'flow' },
      { field: 'trashedAt', op: 'ge', value: since },
    ],
  });
}

/** What a mark keeps of the filter that touched it, for its line in the list and the reader; null when none. */
export function appliedFilterOf(mark: StoreRecord | null): MailFilterAppliedView | null {
  // A row a pass considered and did nothing with (or failed on) has no filter: it is no line.
  if (!mark || !Number(mark.data.filterAt ?? 0) || !mark.data.filterId) return null;
  const record = actionsRecordOf(mark);
  return {
    id: String(mark.data.filterId ?? ''),
    name: String(mark.data.filterName ?? ''),
    at: Number(mark.data.filterAt ?? 0),
    actions: record?.actions ?? [],
    undone: mark.data.filterUndone === true,
    ...(record?.by ? { by: record.by } : {}),
  };
}

/** The record a filter or a flow writes on the mark: its actions and the flags before, for «Deshacer». */
export interface MailFilterRecordOnMark {
  actions: MailFilterActionView[];
  /** The flags as they were before it acted, to put them back. */
  seenBefore: boolean;
  flaggedBefore: boolean;
  /** A filter of the person's, or a flow's step; absent: a filter (the records from before this). */
  by?: 'filter' | 'flow';
}

export function parseFilterActions(value: unknown): MailFilterRecordOnMark | null {
  if (typeof value !== 'string' || !value) return null;
  try {
    const raw = JSON.parse(value) as unknown;
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
    const one = raw as { actions?: unknown; seenBefore?: unknown; flaggedBefore?: unknown; by?: unknown };
    if (!Array.isArray(one.actions)) return null;
    const actions: MailFilterActionView[] = [];
    for (const a of one.actions) {
      if (!a || typeof a !== 'object') continue;
      const action = a as { kind?: unknown; tag?: unknown; tagName?: unknown; folder?: unknown };
      if (typeof action.kind !== 'string') continue;
      actions.push({
        kind: action.kind as MailFilterActionView['kind'],
        ...(typeof action.tag === 'string' ? { tag: action.tag } : {}),
        ...(typeof action.tagName === 'string' ? { tagName: action.tagName } : {}),
        ...(typeof action.folder === 'string' ? { folder: action.folder } : {}),
      });
    }
    return {
      actions,
      seenBefore: one.seenBefore === true,
      flaggedBefore: one.flaggedBefore === true,
      ...(one.by === 'flow' || one.by === 'filter' ? { by: one.by } : {}),
    };
  } catch { return null; }
}

const actionsRecordOf = (mark: StoreRecord): MailFilterRecordOnMark | null => parseFilterActions(mark.data.filterActions);
