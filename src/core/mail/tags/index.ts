import type { MailTagColor, MailTagMode, MailTagRef, MailTagView } from '../../../shared/mail.ts';
import type { Actor } from '../../access.ts';
import { mailboxOwner } from '../access.ts';
import type { MailAccounts } from '../accounts.ts';
import type { MailActions } from '../actions.ts';
import type { MailStore } from '../store.ts';
import type { MailFolderRecord } from '../store.ts';
import type { MailAccountView } from '../settings.ts';
import type { MailFilterRecord } from '../filters/specs.ts';
import { isGmail, gmailLabels } from './remote.ts';
import { colorOf, keywordOf, tagNameOf } from './names.ts';
import type { MailTagMessage, MailTagsStore } from './store.ts';
import { commonTags, findCommon, rowOf, type CommonTag, type MailTagRecord } from './common.ts';
import type { ImapClient } from '../imap.ts';
import type { MailTagWriter } from './writer.ts';

/** Why a tag cannot be made or changed: the routes and the screen word the code. */
export type MailTagErrorCode = 'disabled' | 'denied' | 'not-found' | 'exists' | 'name' | 'color' | 'no-store';
export class MailTagError extends Error {
  readonly code: MailTagErrorCode;
  constructor(code: MailTagErrorCode, detail?: string) {
    super(detail ? `${code}: ${detail}` : code);
    this.code = code;
  }
}

/** One thread's messages as the tag action reads them: one row per message, with what it needs. */
export interface MailTagged { applied: number; mode?: MailTagMode; local?: string[] }

export interface MailTagsDeps {
  store: MailTagsStore;
  /** The mail store, when it is open: it resolves a thread's messages. */
  mail: () => MailStore | null;
  accounts: MailAccounts;
  actions: Pick<MailActions, 'authorize'>;
  personId: string;
  publish?: (type: 'mail', data: unknown) => void;
  log?: (line: string) => void;
  now?: () => number;
}

/**
 * The person's own tags, apart from the classification: make, rename, colour and remove them, and
 * put them on a thread's messages. A common tag is its exact name: the person's definition row
 * (`account: ''`) exists without touching any account, and each account's row (its keyword or
 * Gmail label) is born the first time the tag is put on a message of that account. Reading asks
 * `see`, changing anything asks `change`; `delete` is never needed, because removing a tag never
 * deletes a message.
 */
export class MailTags {
  private readonly d: MailTagsDeps;
  private writer: MailTagWriter | null = null;

  constructor(d: MailTagsDeps) { this.d = d; }

  /** The writer, once the service built it (it needs this list to make the keyword names). */
  attachWriter(writer: MailTagWriter): void { this.writer = writer; }

  isOpen(): boolean { return this.d.store.isOpen(); }

  /**
   * Old rows of one common tag may carry different colours; at opening, before any read, the
   * person's rows take the oldest row's colour once. Reading never writes.
   */
  async migrate(): Promise<void> {
    for (const common of commonTags(await this.rows())) {
      const changed = common.rows.filter((row) => row.color !== common.color);
      if (changed.length) await this.d.store.updateRows(changed.map((row) => row.id), { color: common.color });
    }
  }

  /** The common tags the actor can see, one per exact name, with what each account keeps. */
  async list(actor: Actor): Promise<MailTagView[]> {
    const visible = this.visibleAccounts(actor);
    const ids = new Set(visible.map((a) => a.id));
    const rows = (await this.rows()).filter((row) => row.account === '' || ids.has(row.account));
    const commons = commonTags(rows);
    const states = new Map<string, MailTagMode>();
    for (const account of visible) {
      const mode = (await this.d.store.state(account.id))?.mode;
      if (mode) states.set(account.id, mode);
    }
    return commons.map((common) => this.viewOfCommon(common, states));
  }

  async create(actor: Actor, accountId: string | null | undefined, rawName: unknown, rawColor: unknown): Promise<MailTagView> {
    if (accountId) {
      const account = this.account(accountId);
      this.authorizeChange(account, actor);
    } else {
      this.authorizeAny(actor);
    }
    const name = this.name(rawName);
    const color = colorOf(rawColor);
    if (!color) throw new MailTagError('color');
    const all = commonTags(await this.rows());
    if (all.some((common) => common.name === name)) throw new MailTagError('exists');
    const tag = await this.d.store.create({ account: '', name, color, keyword: '', remote: '' });
    this.d.publish?.('mail', {});
    return this.viewOfCommon(commonTags([...all.flatMap((common) => common.rows), tag]).find((common) => common.name === name)!);
  }

  async update(actor: Actor, ref: string, patch: { name?: unknown; color?: unknown }): Promise<MailTagView> {
    const all = commonTags(await this.rows());
    const common = findCommon(all, ref);
    if (!common) throw new MailTagError('not-found');
    this.authorizeCommon(common, actor);
    const data: { name?: string; color?: MailTagColor } = {};
    if (patch.name !== undefined) {
      const name = this.name(patch.name);
      if (name !== common.name && all.some((other) => other.name === name)) throw new MailTagError('exists');
      data.name = name;
    }
    if (patch.color !== undefined) {
      const color = colorOf(patch.color);
      if (!color) throw new MailTagError('color');
      data.color = color;
    }
    await this.d.store.updateRows(common.rows.map((row) => row.id), data);
    const updated = commonTags(await this.rows());
    const after = (data.name ? updated.find((one) => one.name === data.name) : updated.find((one) => one.id === common.id || one.rows.some((row) => common.rows.some((old) => old.id === row.id))));
    if (!after) throw new MailTagError('not-found');
    this.d.publish?.('mail', {});
    return this.viewOfCommon(after);
  }

  /**
   * Waits until what the writer had for this account reached it (or was settled): a filter that
   * labels and then moves a message needs the tag in the copy the move takes, not in a queue that
   * would find the message in its new folder without a UID yet.
   */
  async settleNow(accountId: string): Promise<void> {
    await this.writer?.settleNow(accountId);
  }

  /** Removes a tag from every message of every account; never the messages. */
  async remove(actor: Actor, ref: string): Promise<number> {
    const common = await this.commonOf(ref);
    this.authorizeCommon(common, actor);
    let removed = 0;
    const accounts = new Set<string>();
    for (const row of common.rows) {
      removed += await this.d.store.removeTag(row.id);
      if (row.account) accounts.add(row.account);
    }
    for (const account of accounts) this.writer?.flush(account);
    this.d.publish?.('mail', {});
    return removed;
  }

  /** Puts a common tag on every message of these threads (of any of the person's accounts), or takes it off. */
  async apply(actor: Actor, ids: string[], tagRef: string, on: boolean): Promise<MailTagged> {
    const common = await this.commonOf(tagRef);
    const mail = this.d.mail();
    if (!mail?.isOpen()) throw new MailTagError('no-store');
    const byAccount = new Map<string, MailTagMessage[]>();
    for (const id of [...new Set(ids)]) {
      const root = await mail.message(id);
      if (!root) continue;
      const accountId = String(root.data.account ?? '');
      const account = this.account(accountId);
      this.authorizeChange(account, actor);
      const threadKey = String(root.data.threadKey ?? '');
      const items = threadKey ? await mail.thread(accountId, threadKey, 'latest') : [{ message: root, mark: null }];
      const list = byAccount.get(accountId) ?? [];
      byAccount.set(accountId, list);
      for (const item of items.length ? items : [{ message: root, mark: null }]) {
        const data = item.message.data;
        list.push({
          id: item.message.id,
          account: accountId,
          threadKey: String(data.threadKey ?? threadKey ?? item.message.id),
          messageId: String(data.messageId ?? ''),
          linked: Number(data.uid ?? 0) > 0 && Number(data.uidValidity ?? 0) > 0,
        });
      }
    }
    let applied = 0;
    const modes = new Set<MailTagMode>();
    const local: string[] = [];
    for (const [accountId, messages] of byAccount) {
      const row = on ? await this.d.store.ensureAccountRow(common, accountId) : rowOf(common, accountId);
      if (!row) continue;
      const mode = (await this.d.store.state(accountId))?.mode ?? null;
      const changed = on ? await this.d.store.add(row, messages, mode) : await this.d.store.remove(row, messages, mode);
      if (!changed) continue;
      applied += changed;
      if (mode) {
        modes.add(mode);
        if (mode === 'local') local.push(accountId);
      }
      if (mode !== 'local') this.writer?.flush(accountId);
    }
    if (applied) this.d.publish?.('mail', {});
    const mode = local.length ? 'local' : modes.size === 1 ? [...modes][0] : undefined;
    return { applied, ...(mode ? { mode } : {}), ...(local.length ? { local } : {}) };
  }

  /** The mode of an account's tags, for the menu's one note. */
  async mode(accountId: string): Promise<MailTagMode | null> {
    return (await this.d.store.state(accountId))?.mode ?? null;
  }

  /** The account says something new (another epoch, another server): find the mode out again. */
  forgetMode(accountId: string): Promise<number> { return this.d.store.forgetMode(accountId); }

  /** The tags of these threads, for the row pills. */
  async forThreads(account: string, threadKeys: string[]): Promise<MailTagRef[]> {
    const map = await this.refsByThread(account, threadKeys);
    return [...map.values()].flat();
  }

  /** The common tags of each thread, so one read paints every row of the page. */
  async refsByThread(account: string, threadKeys: string[]): Promise<Map<string, MailTagRef[]>> {
    const out = new Map<string, MailTagRef[]>();
    if (!threadKeys.length) return out;
    const commons = commonTags(await this.rows());
    const byRow = new Map<string, CommonTag>();
    for (const common of commons) for (const row of common.rows) byRow.set(row.id, common);
    const seen = new Set<string>();
    for (const row of await this.d.store.byThreads(account, threadKeys)) {
      const common = byRow.get(row.tag);
      if (!common || seen.has(`${common.id}:${row.threadKey}`) || row.removed) continue;
      seen.add(`${common.id}:${row.threadKey}`);
      const refs = out.get(row.threadKey) ?? [];
      refs.push({ id: common.id, name: common.name, color: common.color });
      out.set(row.threadKey, refs);
    }
    return out;
  }

  /** The message row ids with a tag still waiting: the trim keeps them. */
  pendingMessages(ids: string[]): Promise<Set<string>> { return this.d.store.pendingMessages(ids); }

  /** The threads a common tag is on, in the accounts the caller allows, for its filter in the column. */
  async threadsWithTag(ref: string, allowed?: (account: string) => boolean): Promise<Array<{ account: string; threadKey: string }>> {
    const common = await this.commonOf(ref).catch(() => null);
    if (!common) return [];
    const seen = new Set<string>();
    const out: Array<{ account: string; threadKey: string }> = [];
    for (const row of common.rows) {
      if (!row.account || (allowed && !allowed(row.account))) continue;
      for (const pair of await this.d.store.threadsWithTag(row.id)) {
        const key = `${pair.account}\0${pair.threadKey}`;
        if (seen.has(key)) continue;
        seen.add(key);
        out.push(pair);
      }
    }
    return out;
  }

  /** The common tag a reference names, by id, any row id or exact name; null when it is gone. */
  async resolve(ref: string): Promise<{ id: string; name: string; color: MailTagColor } | null> {
    const common = findCommon(commonTags(await this.rows()), ref);
    return common ? { id: common.id, name: common.name, color: common.color } : null;
  }

  /** Whether a reference (id, any row id or exact name) is one of the person's common tags. */
  async has(ref: string): Promise<boolean> {
    return (await this.resolve(ref)) !== null;
  }

  /** Every reference a filter may hold (row ids, common ids and names) to its common tag's name. */
  async refNames(): Promise<Map<string, string>> {
    const out = new Map<string, string>();
    for (const common of commonTags(await this.rows())) {
      out.set(common.id, common.name);
      out.set(common.name, common.name);
      for (const row of common.rows) out.set(row.id, common.name);
    }
    return out;
  }

  /** Every reference a filter may hold to the common tag's canonical id. */
  async refIds(): Promise<Map<string, string>> {
    const out = new Map<string, string>();
    for (const common of commonTags(await this.rows())) {
      out.set(common.id, common.id);
      out.set(common.name, common.id);
      for (const row of common.rows) out.set(row.id, common.id);
    }
    return out;
  }

  /** A trimmed row: its taggings go with it, never an orphan. */
  dropped(ids: string[]): Promise<void> { return this.d.store.dropped(ids); }

  /** An account is gone: its tags, taggings and mode go with it; the common tag stays on its other rows. */
  async deleteAccount(account: string): Promise<void> {
    const current = await this.rows();
    const after = commonTags(current.filter((row) => row.account !== account));
    const remap = new Map<string, string>();
    for (const common of commonTags(current)) {
      if (!common.rows.some((row) => row.account === account)) continue;
      const next = after.find((one) => one.name === common.name);
      if (!next) continue;
      for (const row of common.rows) remap.set(row.id, next.id);
      remap.set(common.id, next.id);
    }
    if (remap.size && rewriteFilterTags(this.d.accounts.filters(), remap) !== undefined) {
      await this.d.accounts.updateFilters((filters) => rewriteFilterTags(filters, remap) ?? filters);
    }
    await this.d.store.deleteAccount(account);
  }

  /** The account is being removed: its writer stops, and what waited goes with its rows. */
  stopAccount(account: string): Promise<void> { return this.writer?.stopAccount(account) ?? Promise.resolve(); }

  // What the pass reads (the rules): a non-Gmail folder's keywords and a Gmail folder's labels.

  /** The `$Battuta_` keywords of these messages, from the FLAGS the flags pass already read. `readAt` is when that read began. */
  async syncKeywords(account: string, rows: Array<{ id: string; threadKey: string; messageId: string; keywords: string[] }>, readAt: number): Promise<number> {
    const known = await this.d.store.known(account);
    let changed = 0;
    for (const row of rows) {
      const wanted = [...new Set(row.keywords.map((flag) => known.byKeyword.get(flag.toLowerCase())).filter((tag): tag is MailTagRecord => !!tag))]
        .map((tag) => ({ tag }));
      const message: MailTagMessage = { id: row.id, account, threadKey: row.threadKey, messageId: row.messageId, linked: true };
      changed += await this.d.store.reconcile(message, wanted, readAt);
    }
    return changed;
  }

  /**
   * What a Gmail folder says its messages carry, read with `X-GM-LABELS` on the window just opened.
   * Only labels that are a tag Battuta knows count: a label the person had before is a folder and
   * stays one, never a tag.
   */
  async syncGmail(account: string, client: ImapClient, folder: string, uidValidity: number, rows: Array<{ id: string; uid: number; threadKey: string; messageId: string }>, readAt: number): Promise<number> {
    if (!isGmail(client) || !rows.length) return 0;
    const known = await this.d.store.known(account);
    const byUid = new Map(rows.map((row) => [row.uid, row]));
    let changed = 0;
    for (const found of await gmailLabels(client, [...byUid.keys()])) {
      const row = byUid.get(found.uid);
      if (!row) continue;
      const wanted = [...new Set(found.labels.map((label) => known.byRemote.get(label)).filter((tag): tag is MailTagRecord => !!tag))]
        .map((tag) => ({ tag }));
      const message: MailTagMessage = { id: row.id, account, threadKey: row.threadKey, messageId: row.messageId, linked: true };
      changed += await this.d.store.reconcile(message, wanted, readAt);
    }
    const state = await this.d.store.state(account);
    if (!state || state.mode !== 'gmail') await this.d.store.saveState(account, { mode: 'gmail', folder, uidValidity });
    return changed;
  }

  /**
   * The Gmail labels that are a tag of Battuta, as folder names: the pass leaves them out of the
   * tree and does not read them, so the same thing never shows twice.
   */
  async tagFolders(account: string): Promise<string[]> { return await this.d.store.remoteNames(account); }

  /** The folders of an account, for the join with a label that already existed. */
  folders(account: string): Promise<MailFolderRecord[]> { return this.d.mail()?.folders(account) ?? Promise.resolve([]); }

  /** Every tag row of the person: the definition rows and their own mailboxes, never another person's. */
  private async rows(): Promise<MailTagRecord[]> {
    const own = new Set(this.ownAccounts().map((account) => account.id));
    return (await this.d.store.listAll()).filter((row) => row.account === '' || own.has(row.account));
  }

  private async commonOf(ref: string): Promise<CommonTag> {
    if (!this.d.store.isOpen()) throw new MailTagError('no-store');
    const common = findCommon(commonTags(await this.rows()), ref);
    if (!common) throw new MailTagError('not-found');
    return common;
  }

  private visibleAccounts(actor: Actor): MailAccountView[] {
    return this.d.accounts.accounts().filter((account) =>
      !!account.imap && mailboxOwner(account, this.d.personId) === this.d.personId && this.can(account, actor, 'see'));
  }

  private ownAccounts(): MailAccountView[] {
    return this.d.accounts.accounts().filter((account) =>
      !!account.imap && mailboxOwner(account, this.d.personId) === this.d.personId);
  }

  private can(account: MailAccountView, actor: Actor, action: 'see' | 'change'): boolean {
    try { this.d.actions.authorize(account, actor, action); return true; } catch { return false; }
  }

  private authorizeChange(account: MailAccountView, actor: Actor): void {
    try { this.d.actions.authorize(account, actor, 'change'); }
    catch { throw new MailTagError('denied'); }
  }

  private authorizeAny(actor: Actor): void {
    const own = this.ownAccounts();
    if (own.length) {
      if (!own.some((account) => this.can(account, actor, 'change'))) throw new MailTagError('denied');
      return;
    }
    if (!(actor.kind === 'person' && actor.id === this.d.personId)) throw new MailTagError('denied');
  }

  private authorizeCommon(common: CommonTag, actor: Actor): void {
    const accounts = common.rows.map((row) => row.account).filter((account) => account !== '');
    if (!accounts.length) {
      this.authorizeAny(actor);
      return;
    }
    for (const id of accounts) {
      const account = this.d.accounts.account(id);
      if (!account?.imap) continue;
      this.authorizeChange(account, actor);
    }
  }

  private viewOfCommon(common: CommonTag, states?: Map<string, MailTagMode>): MailTagView {
    const accountRows = common.rows.filter((row) => row.account !== '');
    const accounts = accountRows.map((row) => row.account);
    const modes = new Map<string, MailTagMode>();
    for (const row of accountRows) {
      if (states) {
        const mode = states.get(row.account);
        if (mode) modes.set(row.account, mode);
      }
    }
    const local = [...modes].filter(([, mode]) => mode === 'local').map(([account]) => account);
    const single = modes.size === 1 ? [...modes.values()][0] : undefined;
    return {
      id: common.id,
      account: (common.definition ?? common.rows[0])!.account,
      name: common.name,
      color: common.color,
      createdAt: common.createdAt,
      ...(accounts.length ? { accounts } : {}),
      ...(local.length ? { local, mode: 'local' as const } : single ? { mode: single } : {}),
    };
  }

  private account(id: string): MailAccountView {
    const account = this.d.accounts.account(id);
    if (!account) throw new MailTagError('not-found');
    if (!account.imap) throw new MailTagError('not-found');
    return account;
  }

  private name(raw: unknown): string {
    const name = tagNameOf(raw);
    if (typeof name !== 'string') throw new MailTagError('name', name);
    return name;
  }
}

/** Filters whose label or unlabel names a row of the removed account now point at the remaining common id. */
function rewriteFilterTags(filters: MailFilterRecord[], remap: Map<string, string>): MailFilterRecord[] | undefined {
  let changed = false;
  const next = filters.map((filter) => {
    let actionChanged = false;
    const actions = filter.actions.map((action) => {
      if (!action.tag) return action;
      const mapped = remap.get(action.tag);
      if (!mapped || mapped === action.tag) return action;
      actionChanged = true;
      return { ...action, tag: mapped };
    });
    if (!actionChanged) return filter;
    changed = true;
    return { ...filter, actions };
  });
  return changed ? next : undefined;
}

export type { MailTagRecord } from './common.ts';
export { MailTagsStore } from './store.ts';
export { MailTagWriter } from './writer.ts';
export { isGmail, writeGmailLabel, writeKeyword } from './remote.ts';
export type { MailTagWrite, MailTagWriteDone, MailTagWritten } from './remote.ts';
