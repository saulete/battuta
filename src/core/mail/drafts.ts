import { randomUUID } from 'node:crypto';
import type { DataStore, StoreContext, StoreRecord, StoreSpaceSpec, StoreValue } from '../data-store.ts';
import type { MailAddress, MailDraftBy, MailDraftKind, MailDraftState, MailDraftSync } from '../../shared/mail.ts';

/**
 * Battuta's copy of the account's drafts: the person's, the automatic draft of an important message,
 * one a session or a flow left, and one written in another program and read from the account's
 * Drafts folder. Each row says what it is (a new message or a reply), who prepared it, its
 * recipients and text, where it is in the person's decision (`state`) and where it is in the account
 * (`sync`, the folder, its epoch, its UID and the Message-ID of the version saved there).
 *
 * Before a version is appended to the account, its Message-ID and the moment are written here
 * (`intentId`, `intentAt`): a restart between the APPEND and writing its UID finds it by that and
 * adopts it instead of appending it again. They are not `rebuild`: a draft is text the person has
 * not sent yet, and it survives a restore.
 */
export const MAIL_DRAFTS_SPACE = 'mail.drafts';
export const MAIL_DRAFTS_SPEC: StoreSpaceSpec = {
  name: MAIL_DRAFTS_SPACE,
  fields: {
    account: { type: 'text', index: true },
    /** The read row of the message it answers; empty for a new message. */
    message: { type: 'text', index: true },
    /** The thread: a newer message in it makes an automatic draft stale. */
    thread: { type: 'text', index: true },
    /** The sender of the message it answers (the cap per sender counts automatic drafts by it). */
    from: { type: 'text', index: true },
    fromName: { type: 'text' },
    /** The first recipient, stored when the draft is written: never recomputed at send time. */
    to: { type: 'text', index: true },
    toName: { type: 'text' },
    /** The `Reply-To` is another address or domain than `From`: the card says so. */
    replyToDiffers: { type: 'boolean' },
    subject: { type: 'text' },
    text: { type: 'text' },
    /** The rich body, already cleaned to the closed list; empty when the draft is plain text. */
    html: { type: 'text' },
    state: { type: 'text', index: true },
    /** The store keeps its own createdAt; the draft's is when it was written. */
    madeAt: { type: 'time', index: true },
    sentAt: { type: 'time' },
    sentMessageId: { type: 'text' },
    /** The person changed the text before sending: what went out is theirs, not the model's. */
    edited: { type: 'boolean' },
    kind: { type: 'text' },
    by: { type: 'text', index: true },
    /** Which session, or which routine and flow, left it: written by Battuta from who called, fixed. */
    byName: { type: 'text' },
    /** Every recipient, JSON lists of `{ name, address }`. */
    toAll: { type: 'text' },
    cc: { type: 'text' },
    bcc: { type: 'text' },
    /** The threading headers of a draft whose message is not here (one read from the account). */
    inReplyTo: { type: 'text' },
    references: { type: 'text' },
    /** One opening of the person's editor: a repeated save with it changes this draft, never makes another. */
    key: { type: 'text', index: true },
    sync: { type: 'text', index: true },
    folder: { type: 'text' },
    uidValidity: { type: 'number' },
    uid: { type: 'number' },
    /** The Message-ID of the version in the account. */
    remoteId: { type: 'text', index: true },
    intentId: { type: 'text' },
    intentAt: { type: 'time' },
    /** The `savedAt` of the version being appended: what the account has once it is there. */
    intentSaved: { type: 'time' },
    /** When the text or the recipients last changed, and which of those the account has. */
    savedAt: { type: 'time' },
    uploadedAt: { type: 'time' },
    /** Read from the account with attachments: shown, never sent from here. */
    attachments: { type: 'boolean' },
    /** The files of this draft, by their uuid in the attachments registry; empty for one written elsewhere. */
    files: { type: 'text' },
  },
};

/**
 * The replies written by hand with an older page, one per opening of its editor. Nothing writes here
 * any more: the rows stay so «Respondido» and the window's «ya respondiste» still count them. Not
 * `rebuild`, like the drafts.
 */
export const MAIL_HAND_REPLIES_SPACE = 'mail.replies';
export const MAIL_HAND_REPLIES_SPEC: StoreSpaceSpec = {
  name: MAIL_HAND_REPLIES_SPACE,
  fields: {
    key: { type: 'text', index: true },
    account: { type: 'text', index: true },
    message: { type: 'text', index: true },
    to: { type: 'text' },
    toName: { type: 'text' },
    state: { type: 'text', index: true },
    madeAt: { type: 'time', index: true },
    sentAt: { type: 'time' },
    sentMessageId: { type: 'text' },
    recipients: { type: 'number' },
    hash: { type: 'text' },
  },
};

export interface MailDraftRecord {
  id: string;
  account: string;
  message: string;
  thread: string;
  from: string;
  fromName: string | null;
  to: string;
  toName: string | null;
  replyToDiffers: boolean;
  subject: string;
  text: string;
  /** The rich body, already cleaned to the closed list; empty when the draft is plain text. */
  html: string;
  state: MailDraftState;
  createdAt: number;
  sentAt?: number;
  sentMessageId?: string;
  edited?: boolean;
  kind: MailDraftKind;
  by: MailDraftBy;
  byName: string | null;
  toAll: MailAddress[];
  cc: MailAddress[];
  bcc: MailAddress[];
  inReplyTo: string | null;
  references: string | null;
  key: string | null;
  sync: MailDraftSync | null;
  folder: string | null;
  uidValidity: number;
  uid: number;
  remoteId: string | null;
  intentId: string | null;
  intentAt: number;
  intentSaved: number;
  savedAt: number;
  uploadedAt: number;
  attachments: boolean;
  /** The files of the draft, by their registry uuid. */
  files: string[];
}

/** What a new draft needs; the account side and the rest start empty. */
export type MailDraftNew = Pick<MailDraftRecord, 'account' | 'message' | 'thread' | 'from' | 'fromName' | 'to' | 'toName' | 'replyToDiffers' | 'subject' | 'text' | 'state' | 'createdAt'>
  & Partial<Omit<MailDraftRecord, 'id'>> & { id?: string };

/** What can change in a draft after it is written. */
export type MailDraftPatch = Partial<Omit<MailDraftRecord, 'id' | 'account' | 'createdAt'>>;

export interface MailDraftsOptions {
  store: DataStore;
  person: { id: string; name: string };
  now?: () => number;
  /** A decided draft that a trim takes out: its files go with it. */
  onRemove?: (drafts: MailDraftRecord[]) => Promise<void> | void;
}

const OPEN: MailDraftState[] = ['pending', 'stale', 'unknown'];
/** The rows the account side follows: on their way, in the folder, or to be taken out of it. */
const FOLLOWED: MailDraftSync[] = ['pending', 'saved', 'local', 'cleanup'];

export class MailDrafts {
  private readonly store: DataStore;
  private readonly ctx: StoreContext;
  private readonly now: () => number;
  private readonly onRemove?: (drafts: MailDraftRecord[]) => Promise<void> | void;
  private opened = false;

  constructor(o: MailDraftsOptions) {
    this.store = o.store;
    this.ctx = { person: { ...o.person }, actor: { kind: 'app', id: 'mail' } };
    this.now = o.now ?? Date.now;
    if (o.onRemove) this.onRemove = o.onRemove;
  }

  async open(): Promise<void> {
    if (this.opened) return;
    await this.store.open(MAIL_DRAFTS_SPEC);
    await this.store.open(MAIL_HAND_REPLIES_SPEC);
    this.opened = true;
  }

  isOpen(): boolean { return this.opened; }

  /**
   * The drafts written before they lived in the account (no `by`): automatic replies. The pending
   * ones are marked to go to the account; the sent, ignored, taken or stale ones never go. Run at
   * every start: a row already migrated has its `by` and is not read again.
   */
  async migrate(): Promise<number> {
    this.ensureOpen();
    let migrated = 0;
    for (;;) {
      const rows = await this.store.find(this.ctx, MAIL_DRAFTS_SPACE, { where: [{ field: 'by', op: 'null' }], order: [{ field: 'id' }], limit: 500 });
      if (!rows.length) return migrated;
      await this.store.batch(this.ctx, rows.map((r) => {
        const old = this.recordOf(r);
        return {
          op: 'update' as const, space: MAIL_DRAFTS_SPACE, id: r.id,
          data: { by: 'auto', kind: 'reply', toAll: JSON.stringify(old.toAll), cc: '[]', bcc: '[]', savedAt: old.createdAt, sync: old.state === 'pending' ? 'pending' : null },
        };
      }));
      migrated += rows.length;
      if (rows.length < 500) return migrated;
    }
  }

  async insert(draft: MailDraftNew): Promise<MailDraftRecord> {
    this.ensureOpen();
    const { id: given, ...fields } = draft;
    const id = given ?? randomUUID();
    const full: Omit<MailDraftRecord, 'id'> = {
      kind: 'reply', by: 'auto', byName: null, cc: [], bcc: [], html: '', inReplyTo: null, references: null, key: null, sync: 'pending',
      folder: null, uidValidity: 0, uid: 0, remoteId: null, intentId: null, intentAt: 0, intentSaved: 0,
      savedAt: draft.createdAt, uploadedAt: 0, attachments: false, files: [],
      toAll: draft.to ? [{ name: draft.toName, address: draft.to }] : [],
      ...fields,
    };
    await this.store.insert(this.ctx, MAIL_DRAFTS_SPACE, [{ id, scope: { kind: 'all' }, data: { ...dataOf(full), madeAt: full.createdAt } }]);
    return { ...full, id };
  }

  async get(id: string): Promise<MailDraftRecord | null> {
    this.ensureOpen();
    const rows = await this.store.find(this.ctx, MAIL_DRAFTS_SPACE, { where: [{ field: 'id', op: 'eq', value: id }], limit: 1 });
    return rows[0] ? this.recordOf(rows[0]) : null;
  }

  /** The draft of one opening of the person's editor. */
  async byKey(key: string): Promise<MailDraftRecord | null> {
    this.ensureOpen();
    const rows = await this.store.find(this.ctx, MAIL_DRAFTS_SPACE, { where: [{ field: 'key', op: 'eq', value: key }], limit: 1 });
    return rows[0] ? this.recordOf(rows[0]) : null;
  }

  /** The open drafts of an account (or of all): pending, stale and unknown, newest first. */
  async list(account?: string): Promise<MailDraftRecord[]> {
    this.ensureOpen();
    const rows = await this.store.find(this.ctx, MAIL_DRAFTS_SPACE, {
      where: [...(account ? [{ field: 'account', op: 'eq' as const, value: account }] : []), { field: 'state', op: 'in', value: [...OPEN] }],
      order: [{ field: 'madeAt', desc: true }],
      limit: 200,
    });
    return rows.map((r) => this.recordOf(r));
  }

  /** The rows the account side still has to save: pending drafts on their way or kept only here. */
  async toSave(account?: string): Promise<MailDraftRecord[]> {
    return await this.followed(account, [{ field: 'state', op: 'eq', value: 'pending' }, { field: 'sync', op: 'in', value: ['pending', 'local'] }]);
  }

  /** Sent or dropped drafts still to be taken out of the account. */
  async toClean(account?: string): Promise<MailDraftRecord[]> {
    return await this.followed(account, [{ field: 'sync', op: 'eq', value: 'cleanup' }]);
  }

  /** Every row of an account the account side follows, in any state: what reading its Drafts folder compares. */
  async followedOf(account: string): Promise<MailDraftRecord[]> {
    return await this.followed(account, [{ field: 'sync', op: 'in', value: [...FOLLOWED] }]);
  }

  /** A pending automatic draft for the thread, the one a new message would make stale. */
  async pendingThread(account: string, thread: string): Promise<MailDraftRecord | null> {
    this.ensureOpen();
    const rows = await this.store.find(this.ctx, MAIL_DRAFTS_SPACE, {
      where: [
        { field: 'account', op: 'eq', value: account },
        { field: 'thread', op: 'eq', value: thread },
        { field: 'state', op: 'eq', value: 'pending' },
        { field: 'by', op: 'eq', value: 'auto' },
      ],
      order: [{ field: 'madeAt', desc: true }],
      limit: 1,
    });
    return rows[0] ? this.recordOf(rows[0]) : null;
  }

  /**
   * A newer message in the thread: the automatic draft pending there cannot be sent; the ids that
   * changed. A draft the person writes stays theirs: sending it says there is a newer message.
   */
  async staleThread(account: string, thread: string): Promise<string[]> {
    this.ensureOpen();
    const rows = await this.store.find(this.ctx, MAIL_DRAFTS_SPACE, {
      where: [
        { field: 'account', op: 'eq', value: account },
        { field: 'thread', op: 'eq', value: thread },
        { field: 'state', op: 'eq', value: 'pending' },
        { field: 'by', op: 'eq', value: 'auto' },
      ],
      limit: 1_000,
    });
    if (!rows.length) return [];
    await this.store.batch(this.ctx, rows.map((r) => ({ op: 'update' as const, space: MAIL_DRAFTS_SPACE, id: r.id, data: { state: 'stale' } })));
    return rows.map((r) => r.id);
  }

  /** Whether a draft already answers this message, in any state: the startup offer does not repeat it. */
  async forMessage(account: string, message: string): Promise<MailDraftRecord | null> {
    this.ensureOpen();
    const rows = await this.store.find(this.ctx, MAIL_DRAFTS_SPACE, {
      where: [{ field: 'account', op: 'eq', value: account }, { field: 'message', op: 'eq', value: message }],
      order: [{ field: 'madeAt', desc: true }],
      limit: 1,
    });
    return rows[0] ? this.recordOf(rows[0]) : null;
  }

  /**
   * Which of these messages a reply draft still in play answers: pending, being sent, or of unknown
   * result. A trim keeps those rows: the person's answer would go with them.
   */
  async openMessages(ids: string[]): Promise<Set<string>> {
    this.ensureOpen();
    const out = new Set<string>();
    for (let at = 0; at < ids.length; at += 200) {
      const part = ids.slice(at, at + 200);
      const rows = await this.store.find(this.ctx, MAIL_DRAFTS_SPACE, {
        where: [
          { field: 'message', op: 'in', value: part },
          { field: 'state', op: 'in', value: ['pending', 'sending', 'unknown'] },
        ],
        limit: part.length,
      });
      for (const row of rows) out.add(String(row.data.message ?? ''));
      // A draft the account has and Battuta is cleaning up (`sync: cleanup`) still answers the
      // message: its row is not trimmed under it.
      const cleaning = await this.store.find(this.ctx, MAIL_DRAFTS_SPACE, {
        where: [
          { field: 'message', op: 'in', value: part },
          { field: 'sync', op: 'eq', value: 'cleanup' },
        ],
        limit: part.length,
      });
      for (const row of cleaning) out.add(String(row.data.message ?? ''));
    }
    return out;
  }

  /** The latest sent reply of each message, from a sent draft or a hand reply, and when. */
  async sentRepliesFor(messageIds: string[]): Promise<Map<string, { at: number; id: string }>> {
    this.ensureOpen();
    const out = new Map<string, { at: number; id: string }>();
    const ids = [...new Set(messageIds.filter(Boolean))];
    for (let at = 0; at < ids.length; at += 200) {
      const chunk = ids.slice(at, at + 200);
      for (const space of [MAIL_DRAFTS_SPACE, MAIL_HAND_REPLIES_SPACE]) {
        const rows = await this.store.find(this.ctx, space, {
          where: [{ field: 'message', op: 'in', value: chunk }, { field: 'state', op: 'eq', value: 'sent' }],
          order: [{ field: 'sentAt', desc: true }, { field: 'madeAt', desc: true }], limit: 1_000,
        });
        for (const row of rows) {
          const key = String(row.data.message ?? '');
          const when = Number(row.data.sentAt ?? row.data.madeAt ?? 0);
          const old = out.get(key);
          if (key && (!old || when > old.at)) out.set(key, { at: when, id: row.id });
        }
      }
    }
    return out;
  }

  /** The latest reply the person sent to a message: a sent draft or a hand reply, and when. */
  async sentReplyFor(messageId: string): Promise<{ at: number; id: string } | null> {
    return (await this.sentRepliesFor([messageId])).get(messageId) ?? null;
  }

  /**
   * A `sending` row (a draft, or a reply by hand of an older page) left by a stopped process is
   * «unknown»: it may have gone out, so it is never sent again by itself, and its copy in the
   * account stays as it is.
   */
  async resetSending(): Promise<number> {
    this.ensureOpen();
    let changed = 0;
    for (const space of [MAIL_DRAFTS_SPACE, MAIL_HAND_REPLIES_SPACE]) {
      const rows = await this.store.find(this.ctx, space, {
        where: [{ field: 'state', op: 'eq', value: 'sending' }], limit: 1_000,
      });
      if (!rows.length) continue;
      await this.store.batch(this.ctx, rows.map((r) => ({ op: 'update' as const, space, id: r.id, data: { state: 'unknown' } })));
      changed += rows.length;
    }
    return changed;
  }

  /**
   * Keeps the newest `keep` decided drafts of an account. An open draft, one being sent, one still
   * to be taken out of the account and one whose copy is still in the account are never trimmed: the
   * first two are the person's, the third would be left in the folder with nothing to remove it, and
   * the fourth would come back in the next read as a draft written elsewhere.
   */
  async trim(account: string, keep: number): Promise<number> {
    this.ensureOpen();
    if (!Number.isInteger(keep) || keep < 0) return 0;
    const where = [{ field: 'account', op: 'eq' as const, value: account }];
    const total = await this.store.count(this.ctx, MAIL_DRAFTS_SPACE, { where });
    let remove = total - keep;
    let removed = 0;
    let offset = 0;
    while (remove > 0) {
      const rows = await this.store.find(this.ctx, MAIL_DRAFTS_SPACE, {
        where, order: [{ field: 'madeAt' }, { field: 'id' }], limit: 500, offset,
      });
      if (!rows.length) break;
      const gone = rows.filter((r) =>
        !OPEN.includes(r.data.state as MailDraftState) && r.data.state !== 'sending' && r.data.sync !== 'cleanup'
        && !hasAccountCopy(r),
      ).slice(0, remove);
      offset += rows.length - gone.length;
      if (gone.length) {
        await this.store.delete(this.ctx, MAIL_DRAFTS_SPACE, gone.map((r) => r.id));
        // A decided draft leaves with its files: nothing of it stays in the registry or on disk.
        try { await this.onRemove?.(gone.map((r) => this.recordOf(r))); } catch { /* said by its own log */ }
      }
      removed += gone.length;
      remove -= gone.length;
      if (rows.length < 500) break;
    }
    return removed;
  }

  async setState(id: string, state: MailDraftState, extra: { sentAt?: number; sentMessageId?: string } = {}): Promise<MailDraftRecord | null> {
    this.ensureOpen();
    await this.store.update(this.ctx, MAIL_DRAFTS_SPACE, id, {
      state,
      ...(extra.sentAt !== undefined ? { sentAt: extra.sentAt } : {}),
      ...(extra.sentMessageId !== undefined ? { sentMessageId: extra.sentMessageId } : {}),
    });
    return await this.get(id);
  }

  /** The text the person edited before sending: the draft keeps what really went out, and the account gets it. */
  async setText(id: string, text: string, html = ''): Promise<MailDraftRecord | null> {
    this.ensureOpen();
    await this.store.update(this.ctx, MAIL_DRAFTS_SPACE, id, { text, html, edited: true, savedAt: this.now() });
    return await this.get(id);
  }

  /** Any of the draft's fields but its account and creation. */
  async update(id: string, patch: MailDraftPatch): Promise<MailDraftRecord | null> {
    this.ensureOpen();
    const data = dataOf(patch);
    if (Object.keys(data).length) await this.store.update(this.ctx, MAIL_DRAFTS_SPACE, id, data);
    return await this.get(id);
  }

  /**
   * The drafts of an account made by `by` since `since` (to this sender, when `from` is given): the
   * caps per hour, read from the store so a restart does not reset them.
   */
  async countBy(account: string, by: MailDraftBy[], since: number, from?: string): Promise<number> {
    this.ensureOpen();
    return await this.store.count(this.ctx, MAIL_DRAFTS_SPACE, {
      where: [{ field: 'account', op: 'eq', value: account }, ...(from !== undefined ? [{ field: 'from', op: 'eq' as const, value: from }] : []),
        { field: 'madeAt', op: 'ge', value: since }, { field: 'by', op: 'in', value: [...by] }],
    });
  }

  /** Removing an account takes its drafts with it; nothing of it is left to answer. */
  async deleteAccount(account: string): Promise<number> {
    this.ensureOpen();
    let deleted = 0;
    for (const space of [MAIL_DRAFTS_SPACE, MAIL_HAND_REPLIES_SPACE]) {
      for (;;) {
        const rows = await this.store.find(this.ctx, space, {
          where: [{ field: 'account', op: 'eq', value: account }], order: [{ field: 'id' }], limit: 1_000,
        });
        if (!rows.length) break;
        const gone = await this.store.delete(this.ctx, space, rows.map((r) => r.id));
        if (space === MAIL_DRAFTS_SPACE) deleted += gone;
        if (rows.length < 1_000) break;
      }
    }
    return deleted;
  }

  private async followed(account: string | undefined, where: Array<{ field: string; op: 'eq'; value: StoreValue } | { field: string; op: 'in'; value: StoreValue[] }>): Promise<MailDraftRecord[]> {
    this.ensureOpen();
    const rows = await this.store.find(this.ctx, MAIL_DRAFTS_SPACE, {
      where: [...(account ? [{ field: 'account', op: 'eq' as const, value: account }] : []), ...where],
      order: [{ field: 'madeAt' }, { field: 'id' }],
      limit: 1_000,
    });
    return rows.map((r) => this.recordOf(r));
  }

  private recordOf(r: StoreRecord): MailDraftRecord {
    const d = r.data;
    const to = String(d.to ?? '');
    const toName = typeof d.toName === 'string' ? d.toName : null;
    const text = (v: unknown): string | null => (typeof v === 'string' && v ? v : null);
    const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : 0);
    const createdAt = typeof d.madeAt === 'number' ? d.madeAt : this.now();
    return {
      id: r.id,
      account: String(d.account ?? ''),
      message: String(d.message ?? ''),
      thread: String(d.thread ?? ''),
      from: String(d.from ?? ''),
      fromName: typeof d.fromName === 'string' ? d.fromName : null,
      to,
      toName,
      replyToDiffers: d.replyToDiffers === true,
      subject: String(d.subject ?? ''),
      text: String(d.text ?? ''),
      html: typeof d.html === 'string' ? d.html : '',
      state: (typeof d.state === 'string' ? d.state : 'pending') as MailDraftState,
      createdAt,
      ...(typeof d.sentAt === 'number' ? { sentAt: d.sentAt } : {}),
      ...(typeof d.sentMessageId === 'string' ? { sentMessageId: d.sentMessageId } : {}),
      ...(d.edited === true ? { edited: true } : {}),
      // A row from before the drafts lived in the account is an automatic reply.
      kind: d.kind === 'new' ? 'new' : 'reply',
      by: (['person', 'auto', 'session', 'flow', 'account'].includes(String(d.by)) ? d.by : 'auto') as MailDraftBy,
      byName: text(d.byName),
      toAll: typeof d.toAll === 'string' ? addressList(d.toAll) : (to ? [{ name: toName, address: to }] : []),
      cc: addressList(d.cc),
      bcc: addressList(d.bcc),
      inReplyTo: text(d.inReplyTo),
      references: text(d.references),
      key: text(d.key),
      sync: (['pending', 'saved', 'local', 'cleanup'].includes(String(d.sync)) ? d.sync : null) as MailDraftSync | null,
      folder: text(d.folder),
      uidValidity: num(d.uidValidity),
      uid: num(d.uid),
      remoteId: text(d.remoteId),
      intentId: text(d.intentId),
      intentAt: num(d.intentAt),
      intentSaved: num(d.intentSaved),
      savedAt: typeof d.savedAt === 'number' ? d.savedAt : createdAt,
      uploadedAt: num(d.uploadedAt),
      attachments: d.attachments === true,
      files: idList(d.files),
    };
  }

  private ensureOpen(): void {
    if (!this.opened) throw new Error('mail drafts: not open');
  }
}

/** The stored columns of a draft, or of part of one; `createdAt` is stored as `madeAt` by `insert`. */
function dataOf(d: MailDraftPatch): Record<string, StoreValue> {
  const out: Record<string, StoreValue> = {};
  for (const [name, value] of Object.entries(d)) {
    if (value === undefined || name === 'id' || name === 'account' || name === 'createdAt') continue;
    if (name === 'toAll' || name === 'cc' || name === 'bcc' || name === 'files') out[name] = JSON.stringify(value);
    else out[name] = value as StoreValue;
  }
  if (Object.hasOwn(d, 'account')) out.account = (d as { account?: string }).account ?? '';
  return out;
}

function addressList(value: unknown): MailAddress[] {
  if (typeof value !== 'string' || !value) return [];
  try {
    const parsed = JSON.parse(value) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed.flatMap((x): MailAddress[] => {
      if (!x || typeof x !== 'object') return [];
      const a = x as { address?: unknown; name?: unknown };
      if (typeof a.address !== 'string' || !a.address) return [];
      return [{ name: typeof a.name === 'string' ? a.name : null, address: a.address }];
    });
  } catch { return []; }
}

/** Whether a stored draft still has a copy in the account, or one on its way there. */
function hasAccountCopy(r: StoreRecord): boolean {
  return r.data.sync === 'saved' || Number(r.data.uid ?? 0) > 0 || !!r.data.intentId;
}

/** The uuids of a draft's files, as stored; anything that is not one is not a file. */
function idList(value: unknown): string[] {
  if (typeof value !== 'string' || !value) return [];
  try {
    const parsed = JSON.parse(value) as unknown;
    return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === 'string' && /^[0-9a-f-]{36}$/.test(x)) : [];
  } catch { return []; }
}
