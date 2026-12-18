import type { DataStore, StoreContext, StoreRecord } from '../../data-store.ts';
import type { MailStore } from '../store.ts';
import { MAIL_MARKS_SPACE, MAIL_MESSAGES_SPACE, type MailClassifyItem, type MailListedMessage } from './specs.ts';

/**
 * The one door the store's pieces get to MailStore. Everything is read through a getter or a
 * function, never copied: `ensureOpen` reads the facade's `opened` on each call, and `markMany` goes
 * through the facade, where the writes of marks live.
 */
export interface StoreIo {
  readonly store: DataStore;
  readonly ctx: StoreContext;
  now(): number;
  /** The account's own addresses (its address and aliases). */
  ownOf(account: string): string[];
  /** Throws when `open` has not run yet. */
  ensureOpen(): void;
  markMany: MailStore['markMany'];
  /** These rows hold work that has not reached the account yet: a trim never deletes them. */
  protectedIds(ids: string[]): Promise<Set<string>>;
  /** The messages a reply draft that is still in play answers (drafts.ts): a trim keeps them. */
  draftMessages(ids: string[]): Promise<Set<string>>;
  /** The messages with a tag still waiting for the account (tags/): a trim keeps them. */
  tagMessages(ids: string[]): Promise<Set<string>>;
  /** A trimmed message: its taggings go with it. */
  tagDropped(ids: string[]): Promise<void>;
}

/** The marks of these messages, without their bodies. */
export async function marksFor(io: StoreIo, ids: string[]): Promise<StoreRecord[]> {
  io.ensureOpen();
  if (!ids.length) return [];
  const out: StoreRecord[] = [];
  for (let at = 0; at < ids.length; at += 200) {
    const chunk = ids.slice(at, at + 200);
    out.push(...await io.store.find(io.ctx, MAIL_MARKS_SPACE, {
      where: [{ field: 'message', op: 'in', value: chunk }], limit: chunk.length,
    }));
  }
  return out;
}

export async function withMarks(io: StoreIo, messages: StoreRecord[]): Promise<MailListedMessage[]> {
  if (!messages.length) return [];
  const byId = new Map<string, StoreRecord>();
  for (let at = 0; at < messages.length; at += 200) {
    const ids = messages.slice(at, at + 200).map((m) => m.id);
    const marks = await io.store.find(io.ctx, MAIL_MARKS_SPACE, {
      where: [{ field: 'message', op: 'in', value: ids }], order: [{ field: 'message' }], limit: ids.length,
    });
    for (const mark of marks) byId.set(String(mark.data.message), mark);
  }
  return messages.map((message) => ({ message, mark: byId.get(message.id) ?? null }));
}

export async function withMessages(io: StoreIo, marks: StoreRecord[]): Promise<MailClassifyItem[]> {
  if (!marks.length) return [];
  const ids = marks.map((m) => String(m.data.message));
  const byId = new Map<string, StoreRecord>();
  for (let at = 0; at < ids.length; at += 200) {
    const part = ids.slice(at, at + 200);
    const messages = await io.store.find(io.ctx, MAIL_MESSAGES_SPACE, {
      where: [{ field: 'id', op: 'in', value: part }], limit: part.length,
    });
    for (const message of messages) byId.set(message.id, message);
  }
  const out: MailClassifyItem[] = [];
  for (const mark of marks) {
    const message = byId.get(String(mark.data.message));
    if (message) out.push({ mark, message });
  }
  return out;
}

export async function existing(io: StoreIo, space: string, ids: string[]): Promise<Set<string>> {
  if (!ids.length) return new Set();
  const out = new Set<string>();
  for (let at = 0; at < ids.length; at += 200) {
    const part = ids.slice(at, at + 200);
    const rows = await io.store.find(io.ctx, space, {
      where: [{ field: 'id', op: 'in', value: part }], limit: part.length,
    });
    for (const row of rows) out.add(row.id);
  }
  return out;
}

export async function deleteSpace(io: StoreIo, space: string, account: string): Promise<number> {
  let deleted = 0;
  for (;;) {
    const rows = await io.store.find(io.ctx, space, {
      where: [{ field: 'account', op: 'eq', value: account }], order: [{ field: 'id' }], limit: 1_000,
    });
    if (!rows.length) return deleted;
    deleted += await io.store.delete(io.ctx, space, rows.map((r) => r.id));
    if (rows.length < 1_000) return deleted;
  }
}
