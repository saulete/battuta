import type { DataStore, StoreContext, StoreRecord } from '../data-store.ts';
import { checkRecordData } from '../../shared/data-store.ts';
import type { MailReason } from '../../shared/mail-labels.ts';
import type { MailInboxFilter } from '../../shared/mail.ts';
import { MAIL_FOLDERS_SPEC, MAIL_MARKS_SPACE, MAIL_MARKS_SPEC, MAIL_MESSAGES_SPEC, MAIL_POP_SPEC, MAIL_STATE_SPEC, MAIL_SUMMARIES_SPEC, type MailClassifyItem, type MailFolderRecord, type MailFolderState, type MailListedMessage, type MailMarkPatch, type MailSaveResult, type MailStoreOptions, type MailStoredMessage } from './store/specs.ts';
import { markOf, messageIdOf, recordOf } from './store/rows.ts';
import { marksFor as marksOf, type StoreIo } from './store/io.ts';
import * as write from './store/write.ts';
import * as queue from './store/queue.ts';
import * as inbox from './store/inbox.ts';
import * as known from './store/known.ts';
import * as flags from './store/flags.ts';
import * as summaries from './store/summaries.ts';
import * as folder from './store/folders.ts';
import * as relocate from './store/relocate.ts';
import * as filters from './store/filters.ts';

// The spaces, their specs and the store's types (store/specs.ts); the rows' ids (store/rows.ts).
export * from './store/specs.ts';
export { stateIdOf, storedMessageOf, threadKeyOf } from './store/rows.ts';
export { copiesOnce, listedCopiesOnce } from './store/inbox.ts';
export { appliedFilterOf, parseFilterActions, type MailFilterRecordOnMark } from './store/filters.ts';
export type { MailRowSnapshot, MailRowTarget } from './store/relocate.ts';

/**
 * The only door the mail uses to its spaces. The id is deterministic, so a repeated pass, a
 * restart or a window read after a `UIDVALIDITY` change updates the row instead of adding another:
 * - with a `Message-ID`, the account, the folder and that id (stable across UID epochs);
 * - without one, the date, sender, subject and size, never the UID or the epoch.
 * A collision updates `uid` and `uidValidity`, which is what an attachment fetched by UID needs.
 */
export class MailStore {
  private readonly store: DataStore;
  private readonly ctx: StoreContext;
  private readonly now: () => number;
  private readonly ownOf: (account: string) => string[];
  private readonly draftsOf: (ids: string[]) => Promise<Set<string>>;
  private readonly tagPending: (ids: string[]) => Promise<Set<string>>;
  private readonly tagDropped: (ids: string[]) => Promise<void>;
  private opened = false;
  /** The one door the store's pieces get to this store (store/io.ts): getters and functions, never copies. */
  private readonly io: StoreIo = ((m) => ({
    get store() { return m.store; },
    get ctx() { return m.ctx; },
    now: () => m.now(),
    ownOf: (account) => m.ownOf(account),
    ensureOpen: () => m.ensureOpen(),
    markMany: (updates) => m.markMany(updates),
    protectedIds: (ids) => write.protectedIds(m.io, ids),
    draftMessages: (ids) => m.draftsOf(ids),
    tagMessages: (ids) => m.tagPending(ids),
    tagDropped: (ids) => m.tagDropped(ids),
  }))(this);
  /** The inbox list's reads; it owns the one-time fill of the old marks (store/inbox.ts). */
  private readonly inboxReads = new inbox.MailInboxReads(this.io);

  constructor(o: MailStoreOptions) {
    this.store = o.store;
    this.ctx = { person: { ...o.person }, actor: { kind: 'app', id: 'mail' } };
    this.now = o.now ?? Date.now;
    this.ownOf = o.ownAddresses ?? (() => []);
    this.draftsOf = o.draftMessages ?? (async () => new Set());
    this.tagPending = o.tagMessages ?? (async () => new Set());
    this.tagDropped = o.tagDroppedMessages ?? (async () => {});
  }

  async open(): Promise<void> {
    if (this.opened) return;
    await this.store.open(MAIL_MESSAGES_SPEC);
    await this.store.open(MAIL_STATE_SPEC);
    await this.store.open(MAIL_MARKS_SPEC);
    await this.store.open(MAIL_POP_SPEC);
    await this.store.open(MAIL_SUMMARIES_SPEC);
    await this.store.open(MAIL_FOLDERS_SPEC);
    this.opened = true;
  }

  // Writing, reading the folder state, trimming and removing an account (store/write.ts).
  writeBatch(account: string, folder: string, messages: MailStoredMessage[], state: MailFolderState): Promise<MailSaveResult> { return write.writeBatch(this.io, account, folder, messages, state); }
  writeImport(account: string, folder: string, messages: MailStoredMessage[], state: Parameters<typeof write.writeImport>[4]): Promise<MailSaveResult> { return write.writeImport(this.io, account, folder, messages, state); }
  minUid(account: string, folder: string): Promise<number | null> { return write.minUid(this.io, account, folder); }
  /** Rows outside the pass (a search hit, a page beyond the cap): inserted only, never over a saved one. */
  writeWindow(account: string, folder: string, uidValidity: number, messages: MailStoredMessage[]): Promise<number> { return write.writeWindow(this.io, account, folder, uidValidity, messages); }
  /** The cap of those rows, per account, oldest first; the folder's own cap does not count them. */
  trimWindow(account: string, keep: number): Promise<number> { return write.trimWindow(this.io, account, keep); }
  countImported(account: string): Promise<number> { return write.countImported(this.io, account); }
  trimImported(account: string, keep: number): Promise<number> { return write.trimImported(this.io, account, keep); }
  state(account: string, folder: string): Promise<MailFolderState | null> { return write.state(this.io, account, folder); }
  trim(account: string, keep: number): Promise<number> { return write.trim(this.io, account, keep); }
  /** The newest `keep` rows of one folder; the rest go with their mark, never one with work waiting. */
  trimFolder(account: string, folder: string, keep: number): Promise<number> { return write.trimFolder(this.io, account, folder, keep); }
  /** The body of a row kept with its headers only, after the reader asked for it. */
  saveBody(id: string, mail: Parameters<typeof write.saveBody>[2]): Promise<void> { return write.saveBody(this.io, id, mail); }
  clearState(account: string): Promise<number> { return write.clearState(this.io, account); }
  deleteAccount(account: string): Promise<{ messages: number; marks: number; state: number; pop: number }> { return write.deleteAccount(this.io, account); }
  /** The UIDLs an earlier version kept for an account it read by POP, once it reads by IMAP. */
  clearPop(account: string): Promise<number> { return write.clearPop(this.io, account); }

  // The account's own LIST, as the column and the pass read it (store/folders.ts).
  folders(account?: string): Promise<MailFolderRecord[]> { return folder.folders(this.io, account); }
  saveFolders(account: string, list: Parameters<typeof folder.saveFolders>[2]): ReturnType<typeof folder.saveFolders> { return folder.saveFolders(this.io, account, list); }
  purgeFolder(account: string, folderName: string): Promise<number> { return folder.purgeFolder(this.io, account, folderName); }
  /** The folder the pass's turn left at; without CONDSTORE the others take turns. */
  turn(account: string): Promise<number> { return folder.turn(this.io, account); }
  saveTurn(account: string, at: number): Promise<void> { return folder.saveTurn(this.io, account, at); }
  /** The POP UIDLs of every account that no longer reads by POP: a stop halfway is cleaned at start. */
  clearPopExcept(popAccounts: Set<string>): Promise<number> { return write.clearPopExcept(this.io, popAccounts); }
  /** An account's rows without a server UID (0 and epoch 0), until an IMAP window links them again. */
  unlinkAccount(account: string): Promise<number> { return write.unlinkAccount(this.io, account); }

  /** Whether `open` already ran; removing an account works even before it did. */
  isOpen(): boolean { return this.opened; }

  message(id: string): Promise<StoreRecord | null> { return inbox.message(this.io, id); }
  /** The rows of these ids, for the local search's window. */
  messagesFor(ids: string[]): Promise<StoreRecord[]> { return inbox.messagesFor(this.io, ids); }

  // What the important-thread rule reads (store/known.ts).
  importantThreadParticipants(account: string, max?: number): Promise<Array<{ threadKey: string; from: string }>> { return known.importantThreadParticipants(this.io, account, max); }
  importantThreads(account: string, max?: number): Promise<string[]> { return known.importantThreads(this.io, account, max); }

  /** One message's mark, or null; with `data`, updates it (its classification fields). */
  async mark(id: string): Promise<StoreRecord | null>;
  async mark(id: string, data: MailMarkPatch): Promise<void>;
  async mark(id: string, data?: MailMarkPatch): Promise<StoreRecord | null | void> {
    this.ensureOpen();
    if (data) { await this.store.update(this.ctx, MAIL_MARKS_SPACE, id, data); return; }
    const rows = await this.store.find(this.ctx, MAIL_MARKS_SPACE, { where: [{ field: 'id', op: 'eq', value: id }], limit: 1 });
    return rows[0] ?? null;
  }

  async markMany(updates: Array<{ id: string; data: MailMarkPatch & { reason?: MailReason | null } }>): Promise<void> {
    this.ensureOpen();
    for (let at = 0; at < updates.length; at += 100) {
      await this.store.batch(this.ctx, updates.slice(at, at + 100).map((u) => ({ op: 'update' as const, space: MAIL_MARKS_SPACE, id: u.id, data: u.data })));
    }
  }

  // Loose reads (store/inbox.ts).
  newestInThread(account: string, thread: string): Promise<StoreRecord | null> { return inbox.newestInThread(this.io, account, thread); }
  byMessageId(account: string, messageId: string): Promise<StoreRecord | null> { return inbox.byMessageId(this.io, account, messageId); }
  list(account: string, o?: Parameters<typeof inbox.list>[2]): Promise<StoreRecord[]> { return inbox.list(this.io, account, o); }
  count(account: string): Promise<number> { return inbox.count(this.io, account); }
  pendingMoves(limit?: number): Promise<StoreRecord[]> { return inbox.pendingMoves(this.io, limit); }

  // The review queue and the old mail from before connecting (store/queue.ts).
  expireReview(days: number, now?: number): Promise<number> { return queue.expireReview(this.io, days, now); }
  previousStats(limit?: number): Promise<{ count: number; total: number; textLength: number }> { return queue.previousStats(this.io, limit); }
  preparePrevious(limit?: number): Promise<number> { return queue.preparePrevious(this.io, limit); }
  firstWindow(account: string, folder: string, baselineAt: number, limit?: number): Promise<MailListedMessage[]> { return queue.firstWindow(this.io, account, folder, baselineAt, limit); }
  markFirstWindow(updates: Parameters<typeof queue.markFirstWindow>[1]): Promise<number> { return queue.markFirstWindow(this.io, updates); }
  retryReview(): Promise<number> { return queue.retryReview(this.io); }

  // The inbox list (store/inbox.ts): its marks, with the one-time fill of the old ones, and a thread.
  inboxMarks(filter: MailInboxFilter, account?: string, max?: number, folder?: string): Promise<StoreRecord[]> { return this.inboxReads.inboxMarks(filter, account, max, folder); }
  thread(account: string, threadKey: string, order?: 'oldest' | 'latest'): Promise<MailListedMessage[]> { return inbox.thread(this.io, account, threadKey, order); }

  /** The marks of these messages, without their bodies (store/io.ts). */
  marksFor(ids: string[]): Promise<StoreRecord[]> { return marksOf(this.io, ids); }

  /** The marks of these threads of one account, newest first: the tag filter's candidates. */
  async marksOfThreads(account: string, threadKeys: string[], max = 1_000): Promise<StoreRecord[]> {
    this.io.ensureOpen();
    const out: StoreRecord[] = [];
    for (let at = 0; at < threadKeys.length && out.length < max; at += 200) {
      const part = threadKeys.slice(at, at + 200);
      const rows = await this.io.store.find(this.io.ctx, MAIL_MARKS_SPACE, {
        where: [{ field: 'account', op: 'eq', value: account }, { field: 'threadKey', op: 'in', value: part }],
        order: [{ field: 'receivedAt', desc: true }, { field: 'message' }], limit: max - out.length,
      });
      out.push(...rows);
    }
    return out.sort((a, b) => Number(b.data.receivedAt) - Number(a.data.receivedAt) || String(a.data.message ?? '').localeCompare(String(b.data.message ?? '')));
  }

  marks(account: string): Promise<StoreRecord[]> { return inbox.marks(this.io, account); }

  // A filter's candidates and its brakes (store/filters.ts).
  filterCandidates(minCreatedAt: number, limit: number): Promise<MailClassifyItem[]> { return filters.filterCandidates(this.io, minCreatedAt, limit); }
  filterTrashCount(filterId: string, since: number): Promise<number> { return filters.filterTrashCount(this.io, filterId, since); }
  flowTrashCount(account: string, since: number): Promise<number> { return filters.flowTrashCount(this.io, account, since); }

  // The classifier's queue and the notified flag, which decides what `trim` may delete (store/queue.ts).
  pending(now?: number, limit?: number): Promise<MailClassifyItem[]> { return queue.pending(this.io, now, limit); }
  /** Every new message without a notice, or only the important ones. */
  unnotified(limit?: number): Promise<MailClassifyItem[]> { return queue.unnotified(this.io, limit); }
  importantUnnotified(limit?: number): Promise<MailClassifyItem[]> { return queue.importantUnnotified(this.io, limit); }
  settle(id: string, data: Parameters<typeof queue.settle>[2], treated: boolean): Promise<void> { return queue.settle(this.io, id, data, treated); }
  setNotified(ids: string[], notified?: boolean): Promise<void> { return queue.setNotified(this.io, ids, notified); }

  // «Resumir el hilo»: the text saved with one thread, and its replacement (store/summaries.ts).
  threadSummary(account: string, threadKey: string): Promise<StoreRecord | null> { return summaries.threadSummary(this.io, account, threadKey); }
  saveThreadSummary(o: Parameters<typeof summaries.saveThreadSummary>[1]): Promise<void> { return summaries.saveThreadSummary(this.io, o); }
  deleteThreadSummary(account: string, threadKey: string): Promise<number> { return summaries.deleteThreadSummary(this.io, account, threadKey); }

  // A copy that left its folder in the account, and the marks of earlier versions (store/relocate.ts).
  relocateRow(id: string, target: relocate.MailRowTarget | null, create: boolean, keepSource?: boolean): Promise<relocate.MailRowSnapshot | null> { return relocate.relocateRow(this.io, id, target, create, keepSource); }
  copiesOf(account: string, messageId: string): Promise<string[]> { return relocate.copiesOf(this.io, account, messageId); }
  restoreRow(snap: relocate.MailRowSnapshot, link: { uid: number; uidValidity: number } | null): Promise<void> { return relocate.restoreRow(this.io, snap, link); }
  legacyMarks(account: string, limit?: number): Promise<StoreRecord[]> { return relocate.legacyMarks(this.io, account, limit); }
  legacyCounts(account: string): Promise<{ archived: number; discarded: number }> { return relocate.legacyCounts(this.io, account); }
  legacyAnswer(account: string): Promise<'move' | 'keep' | null> { return relocate.legacyAnswer(this.io, account); }
  saveLegacyAnswer(account: string, answer: 'move' | 'keep'): Promise<void> { return relocate.saveLegacyAnswer(this.io, account, answer); }
  clearLegacy(ids: string[]): Promise<void> { return relocate.clearLegacy(this.io, ids); }

  // Read and the star, in the account too (store/flags.ts, with the rules of flags.ts).
  flagRows(account: string, folder: string, uidValidity: number): Promise<Array<{ id: string; uid: number }>> { return flags.flagRows(this.io, account, folder, uidValidity); }
  modSeq(account: string, folder: string): Promise<string | null> { return flags.modSeq(this.io, account, folder); }
  saveModSeq(account: string, folder: string, value: string | null): Promise<void> { return flags.saveModSeq(this.io, account, folder, value); }
  applyServerFlags(items: Array<{ id: string; seen: boolean; flagged: boolean }>): Promise<number> { return flags.applyServerFlags(this.io, items); }
  setLocalFlags(ids: string[], change: { seen?: boolean; flagged?: boolean }): Promise<StoreRecord[]> { return flags.setLocalFlags(this.io, ids, change); }
  pendingFlags(account: string, limit?: number): Promise<MailClassifyItem[]> { return flags.pendingFlags(this.io, account, limit); }
  keepLocal(ids: string[]): Promise<number> { return flags.keepLocal(this.io, ids); }
  settleFlags(done: Parameters<typeof flags.settleFlags>[1], writes: Parameters<typeof flags.settleFlags>[2]): Promise<number> { return flags.settleFlags(this.io, done, writes); }
  unreadCount(account: string): Promise<number> { return flags.unreadCount(this.io, account); }

  /** What the reply did with a message: `offered` (waiting), `drafted` or `skipped`. */
  async setReplyState(id: string, state: 'offered' | 'drafted' | 'skipped'): Promise<void> {
    this.ensureOpen();
    await this.store.update(this.ctx, MAIL_MARKS_SPACE, id, { replyState: state });
  }

  /** The deterministic id, exposed so the sync and its tests agree on it. */
  idOf(m: Pick<MailStoredMessage, 'account' | 'folder' | 'messageId' | 'date' | 'from' | 'subject' | 'size'>): string {
    return messageIdOf(m);
  }

  /**
   * Whether the store takes this message's row and mark, checked the way the store checks them,
   * before it joins a batch: a row it would refuse fails here, alone, with its reason, instead of
   * failing the write of every message with it (`DataStoreError` `bad-value`).
   */
  check(m: MailStoredMessage): void {
    const id = this.idOf(m);
    checkRecordData(MAIL_MESSAGES_SPEC, recordOf(m, false).data);
    checkRecordData(MAIL_MARKS_SPEC, markOf(m, id).data);
  }

  private ensureOpen(): void {
    if (!this.opened) throw new Error('mail store: not open');
  }
}
