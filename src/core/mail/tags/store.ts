import { createHash } from 'node:crypto';
import type { DataStore, StoreContext, StoreRecord, StoreValue } from '../../data-store.ts';
import type { MailTagColor, MailTagMode } from '../../../shared/mail.ts';
import {
  MAIL_TAGGINGS_SPACE, MAIL_TAGS_SPACE, MAIL_TAG_STATE_SPACE, MAIL_TAGGINGS_SPEC, MAIL_TAGS_SPEC, MAIL_TAG_STATE_SPEC,
} from './specs.ts';
import { inTurn } from '../store/flags.ts';
import { keywordOf } from './names.ts';
import type { CommonTag, MailTagRecord } from './common.ts';

export type { MailTagRecord } from './common.ts';

/** One tag on one message: waiting for its account, only here, or already written. */
export interface MailTaggingRecord {
  id: string;
  account: string;
  message: string;
  threadKey: string;
  messageId: string;
  tag: string;
  keyword: string;
  remote: string;
  pending: boolean;
  removed: boolean;
  local: boolean;
  addedAt: number;
  /** When the account's write settled; zero until then. */
  settledAt: number;
}

/** A message a tag is put on or taken from: what the store needs to find it again after a move. */
export interface MailTagMessage {
  id: string;
  account: string;
  threadKey: string;
  messageId: string;
  /** The account can be written for: it has a UID and an epoch. */
  linked: boolean;
}

export interface MailTagState { mode: MailTagMode; folder: string; uidValidity: number; checkedAt: number }

const text = (v: unknown): string => (typeof v === 'string' ? v : '');
const bool = (v: unknown): boolean => v === true;

function tagOf(row: StoreRecord): MailTagRecord {
  const d = row.data;
  return {
    id: row.id, account: text(d.account), name: text(d.name), color: text(d.color) as MailTagColor,
    keyword: text(d.keyword), remote: text(d.remote), createdAt: Number(d.madeAt ?? 0),
  };
}

function taggingOf(row: StoreRecord): MailTaggingRecord {
  const d = row.data;
  return {
    id: row.id, account: text(d.account), message: text(d.message), threadKey: text(d.threadKey),
    messageId: text(d.messageId), tag: text(d.tag), keyword: text(d.keyword), remote: text(d.remote),
    pending: bool(d.pending), removed: bool(d.removed), local: bool(d.local), addedAt: Number(d.addedAt ?? 0),
    settledAt: Number(d.settledAt ?? 0),
  };
}

const taggingId = (account: string, message: string, tag: string): string =>
  createHash('sha256').update([account, message, tag].join('\0')).digest('hex');

const stateIdOf = (account: string): string =>
  createHash('sha256').update(`tag-state\0${account}`).digest('hex');

/** What the writer settled for one tagging: take it off after a removal, or mark it written. */
export type MailTagSettled = { id: string; ok: boolean; removed?: boolean; local?: boolean; gone?: boolean };

/**
 * The tags and their taggings, in their own spaces (spec 6). It is the only door they have, and it
 * keeps their writes in the same turn as the marks: the click, the writer's settle and the list can
 * cross, and two of them at once would leave a tag waiting without its `pending`.
 */
export class MailTagsStore {
  private readonly store: DataStore;
  private readonly ctx: StoreContext;
  private readonly now: () => number;
  private opened = false;

  constructor(o: { store: DataStore; person: { id: string; name: string }; now?: () => number }) {
    this.store = o.store;
    this.ctx = { person: { ...o.person }, actor: { kind: 'app', id: 'mail' } };
    this.now = o.now ?? Date.now;
  }

  async open(): Promise<void> {
    if (this.opened) return;
    await this.store.open(MAIL_TAGS_SPEC);
    await this.store.open(MAIL_TAGGINGS_SPEC);
    await this.store.open(MAIL_TAG_STATE_SPEC);
    this.opened = true;
  }

  isOpen(): boolean { return this.opened; }

  private turn<T>(fn: () => Promise<T>): Promise<T> {
    if (!this.opened) throw new Error('mail tags store: not open');
    return inTurn(this.store, fn);
  }

  async list(account?: string): Promise<MailTagRecord[]> {
    const rows = await this.store.find(this.ctx, MAIL_TAGS_SPACE, {
      where: [...(account ? [{ field: 'account' as const, op: 'eq' as const, value: account }] : [])],
      order: [{ field: 'name' }], limit: 1_000,
    });
    return rows.map(tagOf);
  }

  /** Every row of the person's tags, definition rows included, in pages. */
  async listAll(): Promise<MailTagRecord[]> {
    const out: MailTagRecord[] = [];
    for (let offset = 0; ; offset += 1_000) {
      const rows = await this.store.find(this.ctx, MAIL_TAGS_SPACE, { order: [{ field: 'name' }, { field: 'madeAt' }, { field: 'id' }], limit: 1_000, offset });
      out.push(...rows.map(tagOf));
      if (rows.length < 1_000) return out;
    }
  }

  async get(id: string): Promise<MailTagRecord | null> {
    const rows = await this.store.find(this.ctx, MAIL_TAGS_SPACE, { where: [{ field: 'id', op: 'eq', value: id }], limit: 1 });
    return rows[0] ? tagOf(rows[0]) : null;
  }

  async byName(account: string, name: string): Promise<MailTagRecord | null> {
    const rows = await this.store.find(this.ctx, MAIL_TAGS_SPACE, {
      where: [{ field: 'account', op: 'eq', value: account }, { field: 'name', op: 'eq', value: name }], limit: 1,
    });
    return rows[0] ? tagOf(rows[0]) : null;
  }

  /**
   * The account's row of a common tag, made here the first time the tag is used in this account:
   * its keyword and Gmail label come from the name it has now, and are kept as they are afterwards.
   */
  async ensureAccountRow(common: CommonTag, account: string): Promise<MailTagRecord> {
    return await this.turn(async () => {
      const rows = await this.store.find(this.ctx, MAIL_TAGS_SPACE, {
        where: [{ field: 'account', op: 'eq', value: account }, { field: 'name', op: 'eq', value: common.name }], limit: 1,
      });
      if (rows[0]) {
        const found = tagOf(rows[0]);
        if (found.color !== common.color) {
          await this.store.update(this.ctx, MAIL_TAGS_SPACE, found.id, { color: common.color });
          return { ...found, color: common.color };
        }
        return found;
      }
      const tag = {
        account, name: common.name, color: common.color,
        keyword: keywordOf(common.name), remote: common.name,
      };
      const id = (await this.store.insert(this.ctx, MAIL_TAGS_SPACE, [{
        scope: { kind: 'all' }, data: { ...tag, madeAt: this.now() },
      }]))[0]!;
      return { ...tag, id, createdAt: this.now() };
    });
  }

  /** Updates the name and/or colour of several rows in the same turn (a common tag's rows). */
  async updateRows(ids: string[], patch: { name?: string; color?: MailTagColor }): Promise<void> {
    if (!ids.length) return;
    await this.turn(async () => {
      const data: Record<string, StoreValue> = {};
      if (patch.name !== undefined) data.name = patch.name;
      if (patch.color !== undefined) data.color = patch.color;
      if (!Object.keys(data).length) return;
      for (const id of ids) await this.store.update(this.ctx, MAIL_TAGS_SPACE, id, data);
    });
  }

  async create(tag: Omit<MailTagRecord, 'id' | 'createdAt'>): Promise<MailTagRecord> {
    return await this.turn(async () => {
      const id = (await this.store.insert(this.ctx, MAIL_TAGS_SPACE, [{
        scope: { kind: 'all' },
        data: { ...tag, madeAt: this.now() },
      }]))[0]!;
      return { ...tag, id, createdAt: this.now() };
    });
  }

  async update(id: string, patch: { name?: string; color?: MailTagColor }): Promise<MailTagRecord | null> {
    return await this.turn(async () => {
      const tag = await this.get(id);
      if (!tag) return null;
      const data: Record<string, StoreValue> = {};
      if (patch.name !== undefined) data.name = patch.name;
      if (patch.color !== undefined) data.color = patch.color;
      if (Object.keys(data).length) await this.store.update(this.ctx, MAIL_TAGS_SPACE, id, data);
      return { ...tag, ...patch };
    });
  }

  /**
   * Takes a tag away from every message, never a message. What the account already keeps waits as
   * a removal; what only exists here goes at once.
   */
  async removeTag(id: string): Promise<number> {
    return await this.turn(async () => {
      const rows = await this.taggingsOfTag(id);
      const gone: string[] = [];
      for (let at = 0; at < rows.length; at += 100) {
        const part = rows.slice(at, at + 100);
        const local = part.filter((t) => t.local && !t.pending).map((t) => t.id);
        const remote = part.filter((t) => !local.includes(t.id));
        if (local.length) gone.push(...local);
        const updates = remote.map((t) => ({ op: 'update' as const, space: MAIL_TAGGINGS_SPACE, id: t.id, data: { pending: true, removed: true } }));
        if (updates.length) await this.store.batch(this.ctx, updates);
      }
      if (gone.length) {
        for (let at = 0; at < gone.length; at += 1_000) await this.store.delete(this.ctx, MAIL_TAGGINGS_SPACE, gone.slice(at, at + 1_000));
      }
      await this.store.delete(this.ctx, MAIL_TAGS_SPACE, [id]);
      return rows.length;
    });
  }

  async deleteAccount(account: string): Promise<void> {
    for (const space of [MAIL_TAGS_SPACE, MAIL_TAGGINGS_SPACE, MAIL_TAG_STATE_SPACE]) {
      for (;;) {
        const rows = await this.store.find(this.ctx, space, { where: [{ field: 'account', op: 'eq', value: account }], limit: 1_000 });
        if (!rows.length) break;
        for (let at = 0; at < rows.length; at += 1_000) await this.store.delete(this.ctx, space, rows.slice(at, at + 1_000).map((r) => r.id));
        if (rows.length < 1_000) break;
      }
    }
  }

  /** Puts a tag on these messages: a pending write for the account, or local when it has none. */
  async add(tag: MailTagRecord, messages: MailTagMessage[], mode: MailTagMode | null): Promise<number> {
    return await this.turn(async () => {
      const existing = new Set<string>();
      const reAdd = new Map<string, string>();
      for (let at = 0; at < messages.length; at += 100) {
        const ids = messages.slice(at, at + 100).map((m) => m.id);
        const rows = await this.store.find(this.ctx, MAIL_TAGGINGS_SPACE, {
          where: [{ field: 'tag', op: 'eq', value: tag.id }, { field: 'message', op: 'in', value: ids }], limit: ids.length,
        });
        for (const row of rows) {
          const tagging = taggingOf(row);
          if (tagging.removed) reAdd.set(tagging.message, tagging.id);
          else existing.add(tagging.message);
        }
      }
      let changed = reAdd.size;
      if (reAdd.size) {
        const values = [...reAdd.values()];
        for (let at = 0; at < values.length; at += 100) {
          await this.store.batch(this.ctx, values.slice(at, at + 100).map((id) => ({
            op: 'update' as const, space: MAIL_TAGGINGS_SPACE, id,
            data: { pending: mode !== 'local', removed: false, local: mode === 'local', settledAt: 0 },
          })));
        }
      }
      const records = messages.filter((m) => !existing.has(m.id) && !reAdd.has(m.id)).map((m) => {
        const local = !m.linked || mode === 'local';
        return {
          id: taggingId(tag.account, m.id, tag.id),
          scope: { kind: 'all' as const },
          data: {
            account: tag.account, message: m.id, threadKey: m.threadKey, messageId: m.messageId,
            tag: tag.id, keyword: tag.keyword, remote: tag.remote,
            pending: !local, removed: false, local, addedAt: this.now(),
          },
        };
      });
      if (records.length) {
        for (let at = 0; at < records.length; at += 500) await this.store.insert(this.ctx, MAIL_TAGGINGS_SPACE, records.slice(at, at + 500), { ifExists: 'ignore' });
        changed += records.length;
      }
      return changed;
    });
  }

  /** Takes it off these messages: a pending removal for the account, or gone when it was never there. */
  async remove(tag: MailTagRecord, messages: MailTagMessage[], mode: MailTagMode | null): Promise<number> {
    return await this.turn(async () => {
      let changed = 0;
      for (let at = 0; at < messages.length; at += 100) {
        const ids = messages.slice(at, at + 100).map((m) => m.id);
        const rows = (await this.store.find(this.ctx, MAIL_TAGGINGS_SPACE, {
          where: [{ field: 'tag', op: 'eq', value: tag.id }, { field: 'message', op: 'in', value: ids }], limit: ids.length,
        })).map(taggingOf);
        // Nothing to take off in the account: only what lives here. A pending addition may already
        // be on its way to the account, so taking it off waits as a pending removal instead.
        const gone = rows.filter((t) => t.local || mode === 'local').map((t) => t.id);
        const waiting = rows.filter((t) => !gone.includes(t.id));
        if (gone.length) await this.store.delete(this.ctx, MAIL_TAGGINGS_SPACE, gone);
        const updates = waiting.filter((t) => !t.removed).map((t) => ({
          op: 'update' as const, space: MAIL_TAGGINGS_SPACE, id: t.id,
          data: { pending: true, removed: true },
        }));
        if (updates.length) await this.store.batch(this.ctx, updates);
        changed += gone.length + updates.length;
      }
      return changed;
    });
  }

  async taggingsOfTag(tag: string): Promise<MailTaggingRecord[]> {
    const out: MailTaggingRecord[] = [];
    for (let offset = 0; ; offset += 1_000) {
      const rows = await this.store.find(this.ctx, MAIL_TAGGINGS_SPACE, { where: [{ field: 'tag', op: 'eq', value: tag }], limit: 1_000, offset });
      out.push(...rows.map(taggingOf));
      if (rows.length < 1_000) return out;
    }
  }

  /** The threads one tag is on, as `account␀thread`, for the tag filter. */
  async threadsWithTag(tag: string): Promise<Array<{ account: string; threadKey: string }>> {
    const seen = new Set<string>();
    const out: Array<{ account: string; threadKey: string }> = [];
    for (let offset = 0; ; offset += 1_000) {
      const rows = await this.store.find(this.ctx, MAIL_TAGGINGS_SPACE, {
        where: [{ field: 'tag', op: 'eq', value: tag }, { field: 'removed', op: 'eq', value: false }], limit: 1_000, offset,
      });
      for (const row of rows.map(taggingOf)) {
        const key = `${row.account}\0${row.threadKey}`;
        if (seen.has(key)) continue;
        seen.add(key);
        out.push({ account: row.account, threadKey: row.threadKey });
      }
      if (rows.length < 1_000) return out;
    }
  }

  /** The tags of these threads, for the pills of the rows on screen. */
  async byThreads(account: string, threadKeys: string[]): Promise<MailTaggingRecord[]> {
    const out: MailTaggingRecord[] = [];
    for (let at = 0; at < threadKeys.length; at += 50) {
      const part = threadKeys.slice(at, at + 50);
      const rows = await this.store.find(this.ctx, MAIL_TAGGINGS_SPACE, {
        where: [
          { field: 'account', op: 'eq', value: account },
          { field: 'threadKey', op: 'in', value: part },
          { field: 'removed', op: 'eq', value: false },
        ],
        limit: 1_000,
      });
      out.push(...rows.map(taggingOf));
    }
    return out;
  }

  async pending(account: string, limit = 200): Promise<MailTaggingRecord[]> {
    const rows = await this.store.find(this.ctx, MAIL_TAGGINGS_SPACE, {
      where: [{ field: 'account', op: 'eq', value: account }, { field: 'pending', op: 'eq', value: true }],
      order: [{ field: 'addedAt' }, { field: 'id' }], limit,
    });
    return rows.map(taggingOf);
  }

  /** The taggings of one message, for the account's own read of its tags. */
  async forMessage(message: string): Promise<MailTaggingRecord[]> {
    const rows = await this.store.find(this.ctx, MAIL_TAGGINGS_SPACE, { where: [{ field: 'message', op: 'eq', value: message }], limit: 200 });
    return rows.map(taggingOf);
  }

  /**
   * The account's own tags of one message, made to say what the account says: a known one that is
   * there is added, one of ours that is no longer there goes. A change of the person that still
   * waits is never overwritten. `readAt` is when the folder read began; zero means no guard (every
   * settled row may go), while a folder read passes its own clock.
   */
  async reconcile(message: MailTagMessage, wanted: Array<{ tag: MailTagRecord }>, readAt: number): Promise<number> {
    return await this.turn(async () => {
      const rows = await this.forMessage(message.id);
      const present = new Set(rows.filter((r) => !r.removed).map((r) => r.tag));
      const wantedIds = new Set(wanted.map((w) => w.tag.id));
      let changed = 0;
      const fresh = (r: MailTaggingRecord): boolean => readAt <= 0 || r.settledAt < readAt;
      const knownIds = new Set(rows.map((r) => r.id));
      const adds = wanted.filter((w) => !present.has(w.tag.id) && !knownIds.has(taggingId(message.account, message.id, w.tag.id))).map((w) => ({
        id: taggingId(message.account, message.id, w.tag.id),
        scope: { kind: 'all' as const },
        data: {
          account: message.account, message: message.id, threadKey: message.threadKey, messageId: message.messageId,
          tag: w.tag.id, keyword: w.tag.keyword, remote: w.tag.remote,
          pending: false, removed: false, local: false, addedAt: this.now(), settledAt: 0,
        },
      }));
      if (adds.length) { await this.store.insert(this.ctx, MAIL_TAGGINGS_SPACE, adds, { ifExists: 'ignore' }); changed += adds.length; }
      // A settled removal waits as a tombstone against stale reads; a newer read that carries the
      // tag again means another client put it back in the account, so the tagging revives.
      const revived = rows.filter((r) => r.removed && !r.pending && !r.local && wantedIds.has(r.tag) && fresh(r))
        .map((r) => ({ op: 'update' as const, space: MAIL_TAGGINGS_SPACE, id: r.id, data: { removed: false, settledAt: 0 } }));
      if (revived.length) {
        for (let at = 0; at < revived.length; at += 100) await this.store.batch(this.ctx, revived.slice(at, at + 100));
        changed += revived.length;
      }
      // A write that settled after this folder read started may not be in the flags it brought:
      // keep the tagging for the next pass instead of taking it off. A removed row is a tombstone
      // until a read newer than its settle clears it, so a stale read cannot add the tag back.
      const gone = rows.filter((r) => !wantedIds.has(r.tag) && !r.pending && !r.local && fresh(r)).map((r) => r.id);
      if (gone.length) { await this.store.delete(this.ctx, MAIL_TAGGINGS_SPACE, gone); changed += gone.length; }
      // The row moved (a new folder, a new UID): the tag goes with it to the row the list now reads.
      const stale = rows.filter((r) => r.threadKey !== message.threadKey || r.messageId !== message.messageId)
        .map((r) => ({ op: 'update' as const, space: MAIL_TAGGINGS_SPACE, id: r.id, data: { threadKey: message.threadKey, messageId: message.messageId } }));
      if (stale.length) {
        for (let at = 0; at < stale.length; at += 100) await this.store.batch(this.ctx, stale.slice(at, at + 100));
      }
      return changed;
    });
  }

  /** The row the writer found for a tagging (after a move) takes its place. */
  async relink(id: string, message: MailTagMessage): Promise<void> {
    await this.turn(async () => {
      await this.store.update(this.ctx, MAIL_TAGGINGS_SPACE, id, {
        message: message.id, threadKey: message.threadKey, messageId: message.messageId,
      });
    });
  }

  /** The messages with a tag still waiting for the account: the trim never drops them. */
  async pendingMessages(ids: string[]): Promise<Set<string>> {
    const out = new Set<string>();
    for (let at = 0; at < ids.length; at += 200) {
      const part = ids.slice(at, at + 200);
      const rows = await this.store.find(this.ctx, MAIL_TAGGINGS_SPACE, {
        where: [{ field: 'pending', op: 'eq', value: true }, { field: 'message', op: 'in', value: part }], limit: part.length,
      });
      for (const row of rows) out.add(taggingOf(row).message);
    }
    return out;
  }

  /** Rows the trim dropped: their taggings go with them, never an orphan. */
  async dropped(ids: string[]): Promise<void> {
    for (let at = 0; at < ids.length; at += 100) {
      const part = ids.slice(at, at + 100);
      const rows = await this.store.find(this.ctx, MAIL_TAGGINGS_SPACE, {
        where: [{ field: 'message', op: 'in', value: part }], limit: 1_000,
      });
      if (rows.length) await this.store.delete(this.ctx, MAIL_TAGGINGS_SPACE, rows.map((r) => r.id));
    }
  }

  /** What the writer did: a written one stops waiting, a removed one goes, a refused one stays local. */
  async settle(items: MailTagSettled[]): Promise<number> {
    if (!items.length) return 0;
    return await this.turn(async () => {
      const deleted: string[] = [];
      for (const one of items) {
        const rows = await this.store.find(this.ctx, MAIL_TAGGINGS_SPACE, { where: [{ field: 'id', op: 'eq', value: one.id }], limit: 1 });
        const row = rows[0];
        if (!row) continue;
        const tagging = taggingOf(row);
        // The person changed the same tag while the account was being written: what the writer
        // settled is for the other direction, so the newer wait stays pending for the next round.
        if (tagging.removed !== (one.removed === true)) continue;
        if (!one.ok) {
          // A removal only here has nothing left to do; an addition that was refused stays here.
          if (tagging.removed) deleted.push(one.id);
          else await this.store.update(this.ctx, MAIL_TAGGINGS_SPACE, one.id, { pending: false, local: true, settledAt: this.now() });
          continue;
        }
        if (tagging.removed) {
          // Keep the settled removal as a tombstone until a folder read newer than it clears it:
          // deleting it here lets a stale read in flight put the tag back for one more pass.
          await this.store.update(this.ctx, MAIL_TAGGINGS_SPACE, one.id, { pending: false, removed: true, local: false, settledAt: this.now() });
        } else if (one.gone) deleted.push(one.id);
        else await this.store.update(this.ctx, MAIL_TAGGINGS_SPACE, one.id, { pending: false, local: one.local === true, settledAt: this.now() });
      }
      if (deleted.length) await this.store.delete(this.ctx, MAIL_TAGGINGS_SPACE, deleted);
      return items.length;
    });
  }

  /** The tags of an account whose name in the account is a Gmail label: its folder is the same thing. */
  async remoteNames(account: string): Promise<string[]> {
    const tags = await this.list(account);
    return [...new Set(tags.map((t) => t.remote || t.name).filter(Boolean))];
  }

  /** What a keyword or Gmail label stands for in this account: a tag Battuta knows, or nothing. */
  async known(account: string): Promise<{ byKeyword: Map<string, MailTagRecord>; byRemote: Map<string, MailTagRecord> }> {
    const tags = await this.list(account);
    return {
      byKeyword: new Map(tags.filter((t) => t.keyword).map((t) => [t.keyword.toLowerCase(), t])),
      byRemote: new Map(tags.map((t) => [t.remote || t.name, t])),
    };
  }

  async state(account: string): Promise<MailTagState | null> {
    const rows = await this.store.find(this.ctx, MAIL_TAG_STATE_SPACE, { where: [{ field: 'id', op: 'eq', value: stateIdOf(account) }], limit: 1 });
    const d = rows[0]?.data;
    if (!d || typeof d.mode !== 'string') return null;
    return { mode: d.mode as MailTagMode, folder: text(d.folder), uidValidity: Number(d.uidValidity ?? 0), checkedAt: Number(d.checkedAt ?? 0) };
  }

  async saveState(account: string, state: Omit<MailTagState, 'checkedAt'>): Promise<void> {
    await this.turn(async () => {
      const data = { account, mode: state.mode, folder: state.folder, uidValidity: state.uidValidity, checkedAt: this.now() };
      const id = stateIdOf(account);
      const rows = await this.store.find(this.ctx, MAIL_TAG_STATE_SPACE, { where: [{ field: 'id', op: 'eq', value: id }], limit: 1 });
      if (rows[0]) await this.store.update(this.ctx, MAIL_TAG_STATE_SPACE, id, data);
      else await this.store.insert(this.ctx, MAIL_TAG_STATE_SPACE, [{ id, scope: { kind: 'all' }, data }]);
    });
  }

  /**
   * The account says something new about its folders or its server: the mode is found out again
   * and what only lived in Battuta waits again, once, for the next write or the next pass.
   */
  async forgetMode(account: string): Promise<number> {
    return await this.turn(async () => {
      await this.store.delete(this.ctx, MAIL_TAG_STATE_SPACE, [stateIdOf(account)]);
      const rows = await this.store.find(this.ctx, MAIL_TAGGINGS_SPACE, {
        where: [{ field: 'account', op: 'eq', value: account }, { field: 'local', op: 'eq', value: true }, { field: 'pending', op: 'eq', value: false }],
        limit: 1_000,
      });
      if (rows.length) {
        const updates = rows.map((row) => ({
          op: 'update' as const, space: MAIL_TAGGINGS_SPACE, id: row.id, data: { pending: true, local: false, removed: false },
        }));
        for (let at = 0; at < updates.length; at += 100) await this.store.batch(this.ctx, updates.slice(at, at + 100));
      }
      return rows.length;
    });
  }
}


