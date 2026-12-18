import { createHash } from 'node:crypto';
import type { DataStore, StoreContext, StoreNewRecord, StoreRecord, StoreSpaceSpec } from '../data-store.ts';
import type { MailAddress } from '../../shared/mail.ts';
import { MAIL_STATE_SPEC, stateIdOf } from './store.ts';
import { cleanMailText } from './clean.ts';

/**
 * What the person sent: the copy Battuta keeps of its own sends and what it reads from the account's
 * Sent folder. It is not `rebuild`: a copy of Battuta's send cannot be downloaded again. It stays
 * apart from `mail.messages` so it never counts as a received message (no unread, no notice, no
 * «newest» of a thread); a sent row has no mark.
 */
export const MAIL_SENT_SPACE = 'mail.sent';
export const MAIL_SENT_SPEC: StoreSpaceSpec = {
  name: MAIL_SENT_SPACE,
  fields: {
    account: { type: 'text', index: true },
    /** The account's Sent folder for a read row; `local` for the copy of a Battuta send. */
    folder: { type: 'text' },
    uid: { type: 'number' },
    uidValidity: { type: 'text' },
    messageId: { type: 'text', index: true },
    threadKey: { type: 'text', index: true },
    inReplyTo: { type: 'text' },
    references: { type: 'text' },
    date: { type: 'time', index: true },
    /** When it was sent, or the server's INTERNALDATE for a read row. */
    receivedAt: { type: 'time', index: true },
    from: { type: 'text', index: true },
    fromName: { type: 'text' },
    to: { type: 'text' },
    cc: { type: 'text' },
    subject: { type: 'text' },
    snippet: { type: 'text' },
    text: { type: 'text' },
    size: { type: 'number' },
    origin: { type: 'text', index: true },
    /** Who clicked send: the person, or the session working for them. */
    sentBy: { type: 'text' },
    sentByName: { type: 'text' },
  },
};

export type MailSentOrigin = 'local' | 'account';
export interface MailSentMessage {
  account: string;
  folder: string;
  uid: number;
  uidValidity: number;
  messageId: string | null;
  inReplyTo: string | null;
  references: string | null;
  date: number | null;
  receivedAt: number;
  from: MailAddress;
  to: MailAddress[];
  cc: MailAddress[];
  subject: string;
  snippet: string;
  text: string;
  size: number;
  origin: MailSentOrigin;
  sentBy?: string;
  sentByName?: string;
}
export interface MailSentListed { id: string; data: MailSentMessage }

const SNIPPET_MAX = 240;
const MAX_LINES = 200;

/** The same first reference/root rule as a received message, so the thread matches. */
export function sentThreadKeyOf(m: Pick<MailSentMessage, 'references' | 'inReplyTo' | 'messageId'>): string | null {
  const first = m.references?.trim().split(/\s+/)[0];
  return first || m.inReplyTo || m.messageId || null;
}

const clean = (value: string): string => cleanMailText(value);
const cleanOpt = (value: string | null | undefined): string | null => (value === undefined || value === null ? null : cleanMailText(value));
const addresses = (list: MailAddress[]): MailAddress[] => list.map((a) => ({ name: cleanOpt(a.name), address: clean(a.address) }));

/**
 * The state key of a Sent folder, its own even when the account also reads a folder with that name
 * as received mail: the two UID counters must never overwrite each other.
 */
const sentStateKey = (folder: string): string => `\u0000sent\u0000${folder}`;

export class MailSentStore {
  private readonly store: DataStore;
  private readonly ctx: StoreContext;
  private opened = false;

  constructor(o: { store: DataStore; person: { id: string; name: string } }) {
    this.store = o.store;
    this.ctx = { person: { ...o.person }, actor: { kind: 'app', id: 'mail' } };
  }

  async open(): Promise<void> {
    if (this.opened) return;
    await this.store.open(MAIL_SENT_SPEC);
    await this.store.open(MAIL_STATE_SPEC);
    this.opened = true;
  }

  /** The UID state of the Sent folder, apart from the inbox folder of the same name. */
  async state(account: string, folder: string): Promise<{ uidValidity: number; lastUid: number } | null> {
    this.ensureOpen();
    const rows = await this.store.find(this.ctx, MAIL_STATE_SPEC.name, { where: [{ field: 'id', op: 'eq', value: stateIdOf(account, sentStateKey(folder)) }], limit: 1 });
    const row = rows[0];
    return row ? { uidValidity: Number(row.data.uidValidity), lastUid: Number(row.data.lastUid) } : null;
  }

  async saveState(account: string, folder: string, state: { uidValidity: number; lastUid: number }, at: number): Promise<void> {
    this.ensureOpen();
    const id = stateIdOf(account, sentStateKey(folder));
    const data = { account, folder, uidValidity: state.uidValidity, lastUid: state.lastUid, lastSyncAt: at };
    const found = await this.store.find(this.ctx, MAIL_STATE_SPEC.name, { where: [{ field: 'id', op: 'eq', value: id }], limit: 1 });
    if (found.length) await this.store.update(this.ctx, MAIL_STATE_SPEC.name, id, data);
    else await this.store.insert(this.ctx, MAIL_STATE_SPEC.name, [{ id, scope: { kind: 'all' }, data }]);
  }

  isOpen(): boolean { return this.opened; }

  /** The deterministic id: the account and the Message-ID, or a fingerprint when there is none. */
  idOf(m: Pick<MailSentMessage, 'account' | 'messageId' | 'date' | 'from' | 'subject' | 'size'>): string {
    const stable = m.messageId
      ? ['message', m.messageId]
      : ['fingerprint', m.date ?? 0, m.from.address, m.subject, m.size];
    return createHash('sha256').update([m.account, ...stable].join('\0')).digest('hex');
  }

  /**
   * Saves rows as sent. A row with the same id is left as it is: the local copy of a send wins over
   * the account's copy of it, whatever order they arrive in.
   */
  async save(rows: MailSentMessage[]): Promise<number> {
    this.ensureOpen();
    if (!rows.length) return 0;
    const records: StoreNewRecord[] = rows.map((m) => ({ id: this.idOf(m), scope: { kind: 'all' }, data: this.dataOf(m) }));
    let saved = 0;
    for (let at = 0; at < records.length; at += 500) {
      const ids = await this.store.insert(this.ctx, MAIL_SENT_SPACE, records.slice(at, at + 500), { ifExists: 'ignore' });
      saved += ids.length;
    }
    return saved;
  }

  /** One sent row by its deterministic id, for a reader opened from the Sent filter. */
  async message(id: string): Promise<MailSentListed | null> {
    this.ensureOpen();
    const rows = await this.store.find(this.ctx, MAIL_SENT_SPACE, {
      where: [{ field: 'id', op: 'eq', value: id }], limit: 1,
    });
    return rows[0] ? this.listed(rows[0]) : null;
  }

  /**
   * The threads of an account where the person replied: a sent row with an `In-Reply-To`. A sent
   * message that starts a thread is not a reply and does not make the thread known.
   */
  async repliedThreads(account: string, max = 2_000): Promise<string[]> {
    const people = await this.threadParticipants(account, max);
    return [...people].filter(([, one]) => one.replied).map(([key]) => key);
  }

  /**
   * The people each thread already contains: the recipients of every sent copy in it, and whether
   * the person replied there. A third party who only cites the thread's Message-ID is not one.
   */
  async threadParticipants(account: string, max = 2_000): Promise<Map<string, { people: string[]; replied: boolean }>> {
    this.ensureOpen();
    const out = new Map<string, { people: Set<string>; replied: boolean }>();
    for (let offset = 0; offset < max; offset += 1_000) {
      const rows = await this.store.find(this.ctx, MAIL_SENT_SPACE, {
        where: [{ field: 'account', op: 'eq', value: account }],
        order: [{ field: 'receivedAt', desc: true }, { field: 'id', desc: true }],
        limit: Math.min(1_000, max - offset), offset,
      });
      for (const row of rows) {
        const key = String(row.data.threadKey ?? '');
        if (!key) continue;
        const one = out.get(key) ?? { people: new Set<string>(), replied: false };
        for (const address of [...parseAddresses(row.data.to), ...parseAddresses(row.data.cc)]) {
          const value = address.address.trim();
          if (value) one.people.add(value);
        }
        if (row.data.inReplyTo) one.replied = true;
        out.set(key, one);
      }
      if (rows.length < Math.min(1_000, max - offset)) break;
    }
    return new Map([...out].map(([key, one]) => [key, { people: [...one.people], replied: one.replied }]));
  }

  /** The newest reply in each of these threads, for the «Respondido» mark of the inbox rows. */
  async repliesFor(account: string, threads: string[]): Promise<Map<string, { at: number; id: string }>> {
    this.ensureOpen();
    const out = new Map<string, { at: number; id: string }>();
    const keys = [...new Set(threads.filter(Boolean))];
    for (let at = 0; at < keys.length; at += 200) {
      const rows = await this.store.find(this.ctx, MAIL_SENT_SPACE, {
        where: [
          { field: 'account', op: 'eq', value: account },
          { field: 'threadKey', op: 'in', value: keys.slice(at, at + 200) },
        ],
        order: [{ field: 'receivedAt', desc: true }, { field: 'id', desc: true }], limit: 1_000,
      });
      for (const row of rows) {
        if (!row.data.inReplyTo) continue;
        const key = String(row.data.threadKey ?? '');
        if (key && !out.has(key)) out.set(key, { at: Number(row.data.receivedAt ?? 0), id: row.id });
      }
    }
    return out;
  }

  async thread(account: string, thread: string): Promise<MailSentListed[]> {
    this.ensureOpen();
    // The newest 200 of a long thread, put back in the order the reader shows them.
    const rows = await this.store.find(this.ctx, MAIL_SENT_SPACE, {
      where: [{ field: 'account', op: 'eq', value: account }, { field: 'threadKey', op: 'eq', value: thread }],
      order: [{ field: 'receivedAt', desc: true }, { field: 'id', desc: true }], limit: 200,
    });
    return rows.reverse().map((r) => this.listed(r));
  }

  async list(account: string, o: { limit?: number; offset?: number } = {}): Promise<MailSentListed[]> {
    this.ensureOpen();
    const rows = await this.store.find(this.ctx, MAIL_SENT_SPACE, {
      where: [{ field: 'account', op: 'eq', value: account }],
      order: [{ field: 'receivedAt', desc: true }, { field: 'id', desc: true }],
      limit: o.limit ?? 60, ...(o.offset ? { offset: o.offset } : {}),
    });
    return rows.map((r) => this.listed(r));
  }

  /**
   * When the person last replied in this thread: the newest sent row with a non-empty
   * `In-Reply-To`. A sent message that starts a thread is not a reply. It is the same rule as the
   * row's «Respondido» (`repliesFor`), so the list and the reader never disagree.
   */
  async repliedAt(account: string, thread: string): Promise<{ at: number; id: string } | null> {
    this.ensureOpen();
    const rows = await this.store.find(this.ctx, MAIL_SENT_SPACE, {
      where: [
        { field: 'account', op: 'eq', value: account },
        { field: 'threadKey', op: 'eq', value: thread },
        { field: 'inReplyTo', op: 'ne', value: '' },
      ],
      order: [{ field: 'receivedAt', desc: true }, { field: 'id', desc: true }], limit: 1,
    });
    const row = rows[0];
    return row ? { at: Number(row.data.receivedAt ?? 0), id: row.id } : null;
  }

  /** The addresses the person has written to in this account, newest rows first, capped. */
  async written(account: string, max = 2_000): Promise<string[]> {
    this.ensureOpen();
    const seen = new Set<string>();
    const out: string[] = [];
    for (let offset = 0; out.length < max; offset += 1_000) {
      const rows = await this.store.find(this.ctx, MAIL_SENT_SPACE, {
        where: [{ field: 'account', op: 'eq', value: account }],
        order: [{ field: 'receivedAt', desc: true }, { field: 'id', desc: true }],
        limit: 1_000, offset,
      });
      for (const row of rows) {
        for (const address of [...parseAddresses(row.data.to), ...parseAddresses(row.data.cc)]) {
          const one = address.address.trim().toLowerCase();
          if (!one || seen.has(one)) continue;
          seen.add(one);
          out.push(one);
          if (out.length >= max) return out;
        }
      }
      if (rows.length < 1_000) break;
    }
    return out;
  }

  /** Keeps the newest `keep` rows of an account; a copy older than that is not shown. */
  async trim(account: string, keep: number): Promise<number> {
    this.ensureOpen();
    if (!Number.isInteger(keep) || keep < 0) return 0;
    const where = [{ field: 'account', op: 'eq' as const, value: account }];
    const total = await this.store.count(this.ctx, MAIL_SENT_SPACE, { where });
    let remove = total - keep;
    let removed = 0;
    while (remove > 0) {
      const rows = await this.store.find(this.ctx, MAIL_SENT_SPACE, {
        where, order: [{ field: 'receivedAt' }, { field: 'id' }], limit: Math.min(remove, 500),
      });
      if (!rows.length) break;
      removed += await this.store.delete(this.ctx, MAIL_SENT_SPACE, rows.map((r) => r.id));
      remove -= rows.length;
    }
    return removed;
  }

  async deleteAccount(account: string): Promise<number> {
    this.ensureOpen();
    let deleted = 0;
    for (;;) {
      const rows = await this.store.find(this.ctx, MAIL_SENT_SPACE, {
        where: [{ field: 'account', op: 'eq', value: account }], order: [{ field: 'id' }], limit: 1_000,
      });
      if (!rows.length) return deleted;
      deleted += await this.store.delete(this.ctx, MAIL_SENT_SPACE, rows.map((r) => r.id));
      if (rows.length < 1_000) return deleted;
    }
  }

  private dataOf(m: MailSentMessage): Record<string, string | number | null> {
    return {
      account: m.account,
      folder: clean(m.folder),
      uid: m.uid,
      uidValidity: String(m.uidValidity),
      messageId: cleanOpt(m.messageId),
      threadKey: cleanOpt(sentThreadKeyOf(m)) ?? '',
      inReplyTo: cleanOpt(m.inReplyTo),
      references: cleanOpt(m.references),
      date: m.date ?? m.receivedAt,
      receivedAt: m.receivedAt,
      from: clean(m.from.address),
      fromName: cleanOpt(m.from.name),
      to: JSON.stringify(addresses(m.to)),
      cc: JSON.stringify(addresses(m.cc)),
      subject: clean(m.subject),
      snippet: cleanMailText(m.snippet, { max: SNIPPET_MAX }),
      text: cleanMailText(m.text, { lines: true }),
      size: m.size,
      origin: m.origin,
      sentBy: cleanOpt(m.sentBy),
      sentByName: cleanOpt(m.sentByName),
    };
  }

  private listed(r: StoreRecord): MailSentListed {
    const d = r.data;
    return {
      id: r.id,
      data: {
        account: String(d.account ?? ''),
        folder: String(d.folder ?? ''),
        uid: Number(d.uid ?? 0),
        uidValidity: Number(d.uidValidity ?? 0),
        messageId: typeof d.messageId === 'string' ? d.messageId : null,
        inReplyTo: typeof d.inReplyTo === 'string' ? d.inReplyTo : null,
        references: typeof d.references === 'string' ? d.references : null,
        date: typeof d.date === 'number' ? d.date : null,
        receivedAt: Number(d.receivedAt ?? 0),
        from: { name: typeof d.fromName === 'string' ? d.fromName : null, address: String(d.from ?? '') },
        to: parseAddresses(d.to),
        cc: parseAddresses(d.cc),
        subject: String(d.subject ?? ''),
        snippet: String(d.snippet ?? ''),
        text: String(d.text ?? ''),
        size: Number(d.size ?? 0),
        origin: d.origin === 'account' ? 'account' : 'local',
        ...(typeof d.sentBy === 'string' ? { sentBy: d.sentBy } : {}),
        ...(typeof d.sentByName === 'string' ? { sentByName: d.sentByName } : {}),
      },
    };
  }

  private ensureOpen(): void {
    if (!this.opened) throw new Error('mail sent: not open');
  }
}

function parseAddresses(value: unknown): MailAddress[] {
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

/** A short line for a sent row: its text, flattened; never the whole body. */
export function sentSnippet(text: string): string {
  const clean = cleanMailText(text, { lines: true });
  const lines = clean.split('\n').slice(0, MAX_LINES).join(' ').replace(/\s+/g, ' ').trim();
  return [...lines].slice(0, SNIPPET_MAX).join('');
}
