import { randomUUID } from 'node:crypto';
import type { MailFilterActionView, MailFilterDraftView, MailFilterTestView, MailFilterUndoView, MailFilterView, MailFilterWarning } from '../../../shared/mail.ts';
import type { MailAccounts } from '../accounts.ts';
import type { MailStore } from '../store.ts';
import { parseFilterActions } from '../store.ts';
import { mailboxOwner } from '../access.ts';
import type { MailAccountView } from '../settings.ts';
import type { MailTags } from '../tags/index.ts';
import { MailActionList, MailActionRefused, planIsEmpty, type MailActionPlan } from '../action-list/index.ts';
import {
  MAIL_FILTERS_MAX, MailFilterDraftSchema, checkFilterDraft, filterMatches, filterMessageOf,
  normalizedActions, type MailFilterDraft, type MailFilterRecord,
} from './specs.ts';

/**
 * The person's filters, applied to the mail as it arrives: after the classification and before the
 * notices, on the new mail of the account's inbox whose row Battuta saved after the filter existed.
 * A filter acts as the person, only in their accounts, and never sends. Every action can be undone
 * from its line in the list or the reader, without a window in memory.
 *
 * A pass is bounded (50 messages): a burst does not hold the sync, and the rest go in the next one.
 * Two filters on one message: their tags, read and star add up; the first one that moves wins. A
 * filter whose folder is gone does nothing and warns once; a filter that put 50 messages in the
 * trash in an hour pauses and warns once. A move that fails is tried three times and then warned.
 */
export const MAIL_FILTERS_PER_PASS = 50;
export const MAIL_FILTER_TRASH_PER_HOUR = 50;

const HOUR = 60 * 60_000;

export interface MailFiltersDeps {
  accounts: MailAccounts;
  store: () => MailStore | null;
  actions: MailActionList;
  tags: () => MailTags | null;
  publish: (type: 'mail' | 'mail-filter-warning', data: unknown) => void;
  personId: string;
  now?: () => number;
}

export interface MailFilterRunView {
  considered: number;
  acted: number;
  moved: number;
  failed: number;
  warnings: number;
  /** There is more new mail for another pass: the service asks for one, without waiting for mail. */
  more: boolean;
}

interface PassChanges {
  touched: number;
  warning: MailFilterWarning | null;
  warn: boolean;
  /** The trash brake paused it: it stays off until the person turns it on again. */
  disable: boolean;
}

export class MailFilters {
  private readonly d: MailFiltersDeps;
  private chain: Promise<unknown> = Promise.resolve();

  constructor(d: MailFiltersDeps) { this.d = d; }

  /** The filters as the screen shows them, with their tags' names and their last pass. */
  async list(): Promise<MailFilterView[]> {
    const tags = await this.tagNames();
    const ids = await this.tagIds();
    return this.d.accounts.filters().map((filter) => this.viewOf(filter, tags, ids));
  }

  /**
   * A new filter, or the one with this `id`; a trash action waits for the person's confirmation
   * («afectaría a N de los últimos 50») when it would act on something.
   */
  async save(draft: MailFilterDraftView, confirmed: boolean, id?: string): Promise<MailFilterView> {
    this.store();
    const parcel = MailFilterDraftSchema.safeParse(cleanDraft(draft));
    if (!parcel.success) throw new MailActionRefused('bad-input', parcel.error.message);
    const clean: MailFilterDraft = parcel.data;
    const own = this.own();
    if (clean.condition.account && !own.some((a) => a.id === clean.condition.account)) throw new MailActionRefused('account');
    const tags = await this.tagNames();
    const tagApi = this.d.tags();
    for (const action of clean.actions) {
      if ((action.kind === 'label' || action.kind === 'unlabel') && action.tag && !(tagApi && await tagApi.has(action.tag))) {
        throw new MailActionRefused('tag');
      }
    }
    const problem = await checkFilterDraft(clean, {
      accountKnown: (one) => own.some((a) => a.id === one),
      folderOf: (account, folder) => this.folderOf(account, folder),
      tagExists: () => true,
    });
    if (problem) throw new MailActionRefused(problem);
    const now = this.now();
    const existing = this.d.accounts.filters();
    const before = id ? existing.find((f) => f.id === id) : undefined;
    if (!before && existing.length >= MAIL_FILTERS_MAX) throw new MailActionRefused('too-many');
    // The trash's yes is for what this save leaves sending mail to the trash and was not doing it
    // before: a new one, a trash added, or one turned back on. Turning it off never asks.
    const trashesNow = clean.enabled && await this.trashes(clean.actions, clean.condition.account);
    const trashesBefore = !!before && before.enabled && await this.trashes(before.actions, before.condition.account);
    if (trashesNow && !trashesBefore) {
      const result = await this.test(clean);
      if (result.affected > 0 && !confirmed) throw new MailActionRefused('confirm');
    }
    const record: MailFilterRecord = {
      id: before?.id ?? id ?? randomUUID(),
      name: clean.name,
      enabled: clean.enabled,
      condition: clean.condition,
      actions: clean.actions,
      createdAt: before?.createdAt ?? now,
      lastRunAt: before?.lastRunAt ?? 0,
      lastRunCount: before?.lastRunCount ?? 0,
      warnedAt: 0,
      warnedFor: null,
    };
    await this.d.accounts.updateFilters((list) => (list.some((f) => f.id === record.id)
      ? list.map((f) => (f.id === record.id ? record : f))
      : [...list, record]));
    this.d.publish('mail', {});
    return this.viewOf(record, tags, await this.tagIds());
  }

  async remove(id: string): Promise<boolean> {
    if (!this.d.accounts.filters().some((f) => f.id === id)) return false;
    await this.d.accounts.updateFilters((list) => list.filter((f) => f.id !== id));
    this.d.publish('mail', {});
    return true;
  }

  /** «Probar»: how many of the newest 50 messages it would act on; nothing is written. */
  async test(draft: MailFilterDraftView): Promise<MailFilterTestView> {
    const parcel = MailFilterDraftSchema.safeParse(cleanDraft(draft));
    if (!parcel.success) throw new MailActionRefused('bad-input', parcel.error.message);
    const condition = parcel.data.condition;
    if (condition.account && !this.own().some((a) => a.id === condition.account)) throw new MailActionRefused('account');
    const store = this.store();
    const rows: Array<{ id: string; data: Record<string, unknown> }> = [];
    const seen = new Set<string>();
    for (const account of this.own().filter((a) => !condition.account || a.id === condition.account)) {
      for (const row of await store.list(account.id, { limit: 50 })) {
        const data = row.data;
        // What the person received: a Sent copy is not mail to filter; old imported or pre-connect
        // mail is, if it is among the newest 50 (the screen shows it as the person's mail).
        if (data.sentFolder === true || data.origin === 'sent') continue;
        const key = String(data.messageId ?? '') || row.id;
        if (seen.has(key)) continue;
        seen.add(key);
        rows.push(row);
      }
    }
    rows.sort((a, b) => Number(b.data.receivedAt ?? 0) - Number(a.data.receivedAt ?? 0));
    const newest = rows.slice(0, 50);
    let affected = 0;
    for (const row of newest) if (filterMatches(filterMessageOf(row.data), condition)) affected++;
    return { affected, of: 50 };
  }

  /** One pass over the new mail, bounded: the service calls it before the notices. */
  run(): Promise<MailFilterRunView> {
    const run = this.chain.then(() => this.pass());
    this.chain = run.catch(() => {});
    return run;
  }

  /**
   * Takes back what a filter did to one message: the move from wherever it is, found again by its
   * Message-ID, and the tags and flags it changed. If the message is not as the filter left it, the
   * answer is `changed` and nothing is written.
   */
  async undo(messageId: string): Promise<MailFilterUndoView> {
    const store = this.store();
    const row = await store.message(messageId).catch(() => null);
    if (!row) throw new MailActionRefused('changed');
    const mark = await store.mark(messageId);
    if (!mark || !Number(mark.data.filterAt ?? 0) || mark.data.filterUndone === true) throw new MailActionRefused('changed');
    const record = parseFilterActions(mark.data.filterActions);
    if (!record) throw new MailActionRefused('changed');
    const accountId = String(row.data.account ?? '');
    const account = this.own().find((a) => a.id === accountId);
    if (!account) throw new MailActionRefused('changed');
    const move = record.actions.find((a) => a.kind === 'move' || a.kind === 'archive' || a.kind === 'trash');
    if (move && !(await this.leftAs(move, String(mark.data.folder ?? ''), account))) throw new MailActionRefused('changed');
    if (record.actions.some((a) => a.kind === 'read') && mark.data.seen !== true) throw new MailActionRefused('changed');
    if (record.actions.some((a) => a.kind === 'star') && mark.data.flagged !== true) throw new MailActionRefused('changed');

    const person = this.d.actions.person();
    let current = row;
    if (move) {
      const back = await this.d.actions.applyMove(account.id, current, { labels: [], move: { kind: 'move', folder: 'INBOX' } }, person, { findMissing: true });
      if (!back.moved) throw new MailActionRefused('changed');
      const found = back.rowId ? await store.message(back.rowId) : null;
      const again = found ?? await store.byMessageId(account.id, String(row.data.messageId ?? ''));
      if (!again) throw new MailActionRefused('changed');
      current = again;
    }
    const plan: MailActionPlan = { labels: [] };
    for (const action of record.actions) {
      if ((action.kind === 'label' || action.kind === 'unlabel') && action.tag) {
        plan.labels.push({ tag: action.tag, on: action.kind === 'unlabel' });
      }
      if (action.kind === 'read') plan.seen = record.seenBefore;
      if (action.kind === 'star') plan.flagged = record.flaggedBefore;
    }
    if (!planIsEmpty(plan)) await this.d.actions.applyBefore(account.id, current, plan, person);
    await store.mark(current.id, {
      filterAt: null, filterId: null, filterName: null, filterActions: null, filterUndone: true,
      filterSeen: false, filterTries: 0, actionBy: null, actionAt: 0, trashedAt: 0, trashFilterId: null,
    });
    this.d.publish('mail', {});
    return { undone: 1 };
  }

  private async pass(): Promise<MailFilterRunView> {
    const out: MailFilterRunView = { considered: 0, acted: 0, moved: 0, failed: 0, warnings: 0, more: false };
    const store = this.store();
    const enabled = this.d.accounts.filters().filter((f) => f.enabled);
    if (!enabled.length) return out;
    const now = this.now();
    const minCreatedAt = Math.min(...enabled.map((f) => f.createdAt));
    const candidates = await store.filterCandidates(minCreatedAt, 200);
    const changes = new Map<string, PassChanges>();
    const tags = await this.tagNames();
    const tagIds = await this.tagIds();
    const trashCounts = new Map<string, number>();
    const person = this.d.actions.person();
    for (const item of candidates) {
      if (out.considered >= MAIL_FILTERS_PER_PASS) break;
      const accountId = String(item.message.data.account ?? '');
      const account = this.own().find((a) => a.id === accountId);
      if (!account) {
        // Its account left while the row waited: considered here, so the queue drains.
        await store.mark(item.mark.id, { filterAt: now });
        out.considered++;
        continue;
      }
      if (Number(item.mark.data.filterTries ?? 0) >= 3) {
        await store.mark(item.mark.id, { filterAt: now });
        out.considered++;
        continue;
      }
      const message = filterMessageOf(item.message.data);
      const seenBefore = item.mark.data.seen === true;
      const flaggedBefore = item.mark.data.flagged === true;
      const plan: MailActionPlan = { labels: [] };
      const labels = new Map<string, boolean>();
      const contributors = new Set<string>();
      let first: MailFilterRecord | null = null;
      let moveFilter: MailFilterRecord | null = null;
      for (const filter of enabled) {
        if (filter.createdAt >= item.message.createdAt) continue;
        if (!filterMatches(message, filter.condition)) continue;
        if (await this.trashPaused(filter, account, now, trashCounts)) {
          this.warn(changes, filter, 'trash');
          this.disable(changes, filter);
          continue;
        }
        if (!(await this.folderOfActions(changes, filter, this.accountsOf(filter)))) continue;
        first ??= filter;
        contributors.add(filter.id);
        for (const action of normalizedActions(filter.actions)) {
          if (action.kind === 'label' && action.tag) labels.set(action.tag, true);
          else if (action.kind === 'unlabel' && action.tag) labels.set(action.tag, false);
          else if (action.kind === 'read') plan.seen = true;
          else if (action.kind === 'star') plan.flagged = true;
          else if ((action.kind === 'move' || action.kind === 'archive' || action.kind === 'trash') && !plan.move) {
            // The first move wins; the filter that gave it is the one the trash cap counts.
            plan.move = action.kind === 'move'
              ? { kind: 'move', folder: action.folder }
              : { kind: action.kind };
            moveFilter = filter;
          }
        }
      }
      plan.labels = [...labels].map(([tag, on]) => ({ tag, on }));
      out.considered++;
      if (!first || planIsEmpty(plan)) {
        await store.mark(item.mark.id, { filterAt: now, filterTries: 0 });
        continue;
      }
      const trash = !!plan.move && (plan.move.kind === 'trash' || (plan.move.kind === 'move' && !!plan.move.folder && await this.isTrashFolder(account, plan.move.folder)));
      const actions = this.actionsView(plan, tags, tagIds);
      const record = JSON.stringify({ actions, seenBefore, flaggedBefore, by: 'filter' });
      await store.mark(item.mark.id, {
        filterAt: now, filterId: first.id, filterName: first.name, filterActions: record,
        filterSeen: plan.seen === true, filterTries: 0, filterUndone: false,
        ...(trash ? { actionBy: 'filter', actionAt: now, trashedAt: now, ...(moveFilter ? { trashFilterId: moveFilter.id } : {}) } : {}),
      });
      try {
        await this.d.actions.applyBefore(account.id, item.message, plan, person);
        const moved = await this.d.actions.applyMove(account.id, item.message, plan, person);
        out.acted++;
        if (moved.moved) out.moved++;
        if (trash && moveFilter) {
          const count = await this.trashCount(moveFilter, now, trashCounts);
          trashCounts.set(moveFilter.id, count + 1);
          // The fiftieth this hour is the last: the filter stays off until the person turns it on.
          if (count + 1 >= MAIL_FILTER_TRASH_PER_HOUR) {
            this.warn(changes, moveFilter, 'trash');
            this.disable(changes, moveFilter);
          }
        }
        for (const id of contributors) {
          const change = changes.get(id) ?? { touched: 0, warning: null, warn: false, disable: false };
          change.touched++;
          changes.set(id, change);
        }
      } catch (e) {
        out.failed++;
        const code = e instanceof MailActionRefused ? e.code : 'imap';
        const tries = Number(item.mark.data.filterTries ?? 0) + 1;
        const folder = plan.move?.kind === 'move' ? plan.move.folder : undefined;
        const goneForGood = code === 'unsupported'
          || (code === 'no-folder' && !!folder && (!moveFilter || await this.folderMissingEverywhere(moveFilter, folder)));
        if (goneForGood) {
          // The folder left, or is one a move cannot use: nothing else is tried, and it says so once.
          await store.mark(item.mark.id, { filterAt: now, filterId: null, filterName: null, filterActions: null, filterTries: 0, actionBy: null, actionAt: 0, trashedAt: 0, trashFilterId: null });
          this.warn(changes, first, code === 'unsupported' ? 'failed' : 'folder');
        } else if (tries >= 3) {
          await store.mark(item.mark.id, { filterAt: now, filterId: null, filterName: null, filterActions: null, filterTries: tries, actionBy: null, actionAt: 0, trashedAt: 0, trashFilterId: null });
          this.warn(changes, first, 'failed');
        } else {
          await store.mark(item.mark.id, { filterAt: null, filterId: null, filterName: null, filterActions: null, filterTries: tries, actionBy: null, actionAt: 0, trashedAt: 0, trashFilterId: null });
        }
      }
    }
    if (changes.size) {
      await this.d.accounts.updateFilters((list) => list.map((filter) => {
        const change = changes.get(filter.id);
        if (!change) return filter;
        return {
          ...filter,
          ...(change.disable ? { enabled: false } : {}),
          ...(change.touched ? {
            lastRunAt: now,
            lastRunCount: change.touched,
            ...(change.warning ? {} : { warnedAt: 0, warnedFor: null }),
          } : {}),
          ...(change.warning ? { warnedAt: now, warnedFor: change.warning } : {}),
        };
      }));
    }
    for (const [id, change] of changes) {
      if (change.warn && change.warning) {
        this.d.publish('mail-filter-warning', { filter: id, reason: change.warning });
        out.warnings++;
      }
    }
    out.more = candidates.length > out.considered;
    if (out.acted || out.failed) this.d.publish('mail', {});
    return out;
  }

  /** The filter put 50 messages in the trash in the last hour: it pauses, and says it once. */
  private async trashPaused(filter: MailFilterRecord, account: MailAccountView, now: number, cache: Map<string, number>): Promise<boolean> {
    if (!(await this.filterTrashes(filter, account))) return false;
    return await this.trashCount(filter, now, cache) >= MAIL_FILTER_TRASH_PER_HOUR;
  }

  /** How many this filter sent to the trash in the hour: its own marks, by the filter that gave the move. */
  private async trashCount(filter: MailFilterRecord, now: number, cache: Map<string, number>): Promise<number> {
    let count = cache.get(filter.id);
    if (count === undefined) {
      count = await this.store().filterTrashCount(filter.id, now - HOUR);
      cache.set(filter.id, count);
    }
    return count;
  }

  /**
   * A move whose folder is not in any of the accounts the filter acts on does nothing, with the one
   * warning. A filter without an account may find its folder in another account: it is tried, and
   * only a real failure says something.
   */
  private async folderOfActions(changes: Map<string, PassChanges>, filter: MailFilterRecord, accounts: MailAccountView[]): Promise<boolean> {
    for (const action of filter.actions) {
      if (action.kind !== 'move' || !action.folder) continue;
      let found = false;
      for (const account of accounts) {
        if ((await this.store().folders(account.id)).some((f) => f.name === action.folder)) { found = true; break; }
      }
      if (found) continue;
      this.warn(changes, filter, 'folder');
      return false;
    }
    return true;
  }

  /** The accounts a filter acts on: its own, when it names one; else all of the person's. */
  private accountsOf(filter: MailFilterRecord): MailAccountView[] {
    const own = this.own();
    return filter.condition.account ? own.filter((a) => a.id === filter.condition.account) : own;
  }

  /** Whether this folder is in none of the accounts the filter acts on. */
  private async folderMissingEverywhere(filter: MailFilterRecord, folder: string): Promise<boolean> {
    for (const account of this.accountsOf(filter)) {
      if ((await this.store().folders(account.id)).some((f) => f.name === folder)) return false;
    }
    return true;
  }

  /** The trash brake paused it: it stays off until the person turns it on again. */
  private disable(changes: Map<string, PassChanges>, filter: MailFilterRecord): void {
    const change = changes.get(filter.id) ?? { touched: 0, warning: null, warn: false, disable: false };
    change.disable = true;
    changes.set(filter.id, change);
  }

  private warn(changes: Map<string, PassChanges>, filter: MailFilterRecord, warning: MailFilterWarning): boolean {
    if (filter.warnedFor === warning) return false;
    const change = changes.get(filter.id) ?? { touched: 0, warning: null, warn: false, disable: false };
    change.warning = warning;
    change.warn = true;
    changes.set(filter.id, change);
    return true;
  }

  private async filterTrashes(filter: MailFilterRecord, account: MailAccountView): Promise<boolean> {
    return await this.trashes(filter.actions, account.id, account);
  }

  /** Whether these actions send mail to the trash, in the named account or in any of the person's. */
  private async trashes(
    actions: Array<{ kind: string; folder?: string }>,
    accountId: string | undefined,
    account?: MailAccountView,
  ): Promise<boolean> {
    for (const action of actions) {
      if (action.kind === 'trash') return true;
      if (action.kind !== 'move' || !action.folder) continue;
      if (account && await this.isTrashFolder(account, action.folder)) return true;
      if (await this.folderOf(accountId, action.folder) === 'trash') return true;
    }
    return false;
  }

  private async isTrashFolder(account: MailAccountView, folder: string): Promise<boolean> {
    if (account.trashFolder === folder) return true;
    return (await this.store().folders(account.id)).some((f) => f.name === folder && f.role === 'trash');
  }

  /** The target folder as the filter's condition asks: the named account, or any of the person's. */
  private async folderOf(accountId: string | undefined, folder: string): Promise<'ok' | 'missing' | 'inbox' | 'trash' | 'unsupported'> {
    const accounts = this.own().filter((a) => !accountId || a.id === accountId);
    let found = false;
    for (const account of accounts) {
      const f = (await this.store().folders(account.id)).find((x) => x.name === folder);
      if (!f) continue;
      found = true;
      if (f.role === 'inbox') return 'inbox';
      if (f.role === 'trash' || account.trashFolder === folder) return 'trash';
      // The move engine cannot take a message into these: a filter says so now, not on every mail.
      if (f.role === 'sent' || f.role === 'drafts' || f.role === 'junk' || f.role === 'flagged') return 'unsupported';
    }
    if (found) return 'ok';
    return folder.trim().toLowerCase() === 'inbox' ? 'inbox' : 'missing';
  }

  private async tagNames(): Promise<Map<string, string>> {
    return await this.d.tags()?.refNames() ?? new Map<string, string>();
  }

  private async tagIds(): Promise<Map<string, string>> {
    return await this.d.tags()?.refIds() ?? new Map<string, string>();
  }

  private actionsView(plan: MailActionPlan, tags: Map<string, string>, ids: Map<string, string>): MailFilterActionView[] {
    const out: MailFilterActionView[] = [];
    for (const label of plan.labels) {
      const name = tags.get(label.tag) ?? label.name;
      const id = ids.get(label.tag) ?? label.tag;
      out.push({ kind: label.on ? 'label' : 'unlabel', tag: id, ...(name ? { tagName: name } : {}) });
    }
    if (plan.seen !== undefined) out.push({ kind: 'read' });
    if (plan.flagged !== undefined) out.push({ kind: 'star' });
    if (plan.move?.kind === 'archive') out.push({ kind: 'archive' });
    else if (plan.move?.kind === 'trash') out.push({ kind: 'trash' });
    else if (plan.move?.kind === 'move' && plan.move.folder) out.push({ kind: 'move', folder: plan.move.folder });
    return out;
  }

  private async leftAs(action: MailFilterActionView, folder: string, account: MailAccountView): Promise<boolean> {
    if (action.kind === 'move') return action.folder === folder;
    const found = (await this.store().folders(account.id)).find((f) => f.name === folder);
    if (action.kind === 'trash') return found?.role === 'trash' || account.trashFolder === folder;
    if (action.kind === 'archive') return found?.role === 'archive' || found?.role === 'all' || account.archiveFolder === folder;
    return true;
  }

  private viewOf(filter: MailFilterRecord, tags: Map<string, string>, ids: Map<string, string>): MailFilterView {
    return {
      id: filter.id,
      name: filter.name,
      enabled: filter.enabled,
      condition: { ...filter.condition },
      actions: filter.actions.map((a) => ({
        ...a,
        ...(a.tag ? { ...(ids.get(a.tag) ? { tag: ids.get(a.tag) } : {}), ...(tags.get(a.tag) ? { tagName: tags.get(a.tag) } : {}) } : {}),
      })),
      createdAt: filter.createdAt,
      lastRunAt: filter.lastRunAt,
      lastRunCount: filter.lastRunCount,
      warning: filter.warnedFor ?? null,
    };
  }

  private own(): MailAccountView[] {
    return this.d.accounts.accounts().filter((a) => a.imap && mailboxOwner(a, this.d.personId) === this.d.personId);
  }

  private store(): MailStore {
    const store = this.d.store();
    if (!store?.isOpen()) throw new MailActionRefused('disabled');
    return store;
  }

  private now(): number { return (this.d.now ?? Date.now)(); }
}

/** A draft without the copies the screen adds (`tagName`), so a file never keeps them. */
function cleanDraft(draft: MailFilterDraftView): Record<string, unknown> {
  const actions = (Array.isArray(draft?.actions) ? draft.actions : []).map((a) => ({
    kind: a?.kind,
    ...(a?.tag ? { tag: a.tag } : {}),
    ...(a?.folder ? { folder: a.folder } : {}),
  }));
  return {
    name: draft?.name,
    enabled: draft?.enabled !== false,
    condition: draft?.condition ?? {},
    actions,
  };
}
