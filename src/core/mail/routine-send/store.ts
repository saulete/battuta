import { randomUUID } from 'node:crypto';
import type { DataStore, StoreContext, StoreRecord, StoreSpaceSpec } from '../../data-store.ts';
import type { MailRoutineAskReason } from '../../../shared/mail-routine-send.ts';

/**
 * What a routine's sends leave in the data store. `mail.routine-send` keeps each routine's cap;
 * `mail.routine-sends` keeps every send it made without the person's click (to whom, the subject,
 * its Message-ID and where it is) and every one it left as a draft for «Te toca» (with the reason).
 *
 * A send is written as `sending`, with its Message-ID, before the SMTP server hears of it: the cap
 * counts it from then on, and a restart that finds it `sending` turns it `unknown` (it may have gone
 * out), never sends it again. Neither space is `rebuild`: what went out in the person's name, and the
 * count of the last 24 hours, survive a restore.
 */
export const MAIL_ROUTINE_SEND_SPACE = 'mail.routine-send';
export const MAIL_ROUTINE_SENDS_SPACE = 'mail.routine-sends';

const SETTINGS_SPEC: StoreSpaceSpec = {
  name: MAIL_ROUTINE_SEND_SPACE,
  fields: {
    routine: { type: 'text', index: true },
    /** How many it may send in any 24 hours. */
    cap: { type: 'number' },
  },
};

const SENDS_SPEC: StoreSpaceSpec = {
  name: MAIL_ROUTINE_SENDS_SPACE,
  fields: {
    routine: { type: 'text', index: true },
    /** `send`: it went (or may have); `ask`: a draft waiting for the person. */
    kind: { type: 'text', index: true },
    /** A send: `sending`, `sent` or `unknown`. An ask: `waiting` or `done`. */
    state: { type: 'text', index: true },
    at: { type: 'time', index: true },
    account: { type: 'text', index: true },
    /** The routine's name when it ran: the row says it after the routine is renamed or removed. */
    routineName: { type: 'text' },
    /** The routine's project, for «Te toca» of one project. */
    project: { type: 'text' },
    /** Every recipient, a JSON list of addresses. */
    recipients: { type: 'text' },
    subject: { type: 'text' },
    messageId: { type: 'text' },
    /** An ask: the draft it left, and why it did not go. */
    draft: { type: 'text', index: true },
    reason: { type: 'text' },
  },
};

/** The rows one routine keeps, sends and asks together: the newest. */
const KEEP_PER_ROUTINE = 1_000;

export type MailRoutineSendState = 'sending' | 'sent' | 'unknown';

export interface MailRoutineSendRow {
  id: string;
  routine: string;
  kind: 'send' | 'ask';
  state: MailRoutineSendState | 'waiting' | 'done';
  at: number;
  account: string;
  routineName: string;
  project: string;
  recipients: string[];
  subject: string;
  messageId: string | null;
  draft: string | null;
  reason: MailRoutineAskReason | null;
}

const REASONS: readonly MailRoutineAskReason[] = ['no-permission', 'steps-changed', 'capped', 'new-address', 'too-many', 'automatic'];

export class MailRoutineSendStore {
  private readonly store: DataStore;
  private readonly ctx: StoreContext;
  private opened = false;

  constructor(o: { store: DataStore; person: { id: string; name: string } }) {
    this.store = o.store;
    this.ctx = { person: { ...o.person }, actor: { kind: 'app', id: 'mail' } };
  }

  /** Opens both spaces; a send a stopped process left `sending` becomes `unknown`, once. */
  async open(): Promise<void> {
    if (this.opened) return;
    await this.store.open(SETTINGS_SPEC);
    await this.store.open(SENDS_SPEC);
    const left = await this.store.find(this.ctx, MAIL_ROUTINE_SENDS_SPACE, { where: [{ field: 'state', op: 'eq', value: 'sending' }], limit: 1_000 });
    if (left.length) await this.store.batch(this.ctx, left.map((r) => ({ op: 'update' as const, space: MAIL_ROUTINE_SENDS_SPACE, id: r.id, data: { state: 'unknown' } })));
    this.opened = true;
  }

  isOpen(): boolean { return this.opened; }

  async cap(routine: string): Promise<number | null> {
    const row = await this.setting(routine);
    return typeof row?.data.cap === 'number' ? row.data.cap : null;
  }

  async setCap(routine: string, cap: number): Promise<void> {
    const row = await this.setting(routine);
    if (row) await this.store.update(this.ctx, MAIL_ROUTINE_SEND_SPACE, row.id, { cap });
    else await this.store.insert(this.ctx, MAIL_ROUTINE_SEND_SPACE, [{ scope: { kind: 'all' }, data: { routine, cap } }]);
  }

  /** A removed routine: its cap goes; what it sent and the drafts it left stay, for the person. */
  async forget(routine: string): Promise<void> {
    const row = await this.setting(routine);
    if (row) await this.store.delete(this.ctx, MAIL_ROUTINE_SEND_SPACE, [row.id]);
  }

  /** The sends of a routine since then that went or may have: what its cap counts. */
  counted(routine: string, since: number): Promise<number> {
    return this.store.count(this.ctx, MAIL_ROUTINE_SENDS_SPACE, {
      where: [
        { field: 'routine', op: 'eq', value: routine }, { field: 'kind', op: 'eq', value: 'send' },
        { field: 'state', op: 'in', value: ['sending', 'sent', 'unknown'] }, { field: 'at', op: 'ge', value: since },
      ],
    });
  }

  /** Writes a send down before the SMTP server hears of it. */
  async reserve(r: Omit<MailRoutineSendRow, 'id' | 'kind' | 'state' | 'draft' | 'reason'>): Promise<string> {
    return this.add({ ...r, kind: 'send', state: 'sending', draft: null, reason: null });
  }

  /** How a send ended: it went, it may have, or it failed for sure (the row goes and the cap with it). */
  async end(id: string, state: 'sent' | 'unknown' | 'failed'): Promise<void> {
    if (state === 'failed') { await this.store.delete(this.ctx, MAIL_ROUTINE_SENDS_SPACE, [id]); return; }
    await this.store.update(this.ctx, MAIL_ROUTINE_SENDS_SPACE, id, { state });
  }

  /** A send left as a draft, waiting for the person's click in «Te toca». */
  async ask(r: Omit<MailRoutineSendRow, 'id' | 'kind' | 'state' | 'messageId'>): Promise<string> {
    return this.add({ ...r, kind: 'ask', state: 'waiting', messageId: null });
  }

  async waiting(): Promise<MailRoutineSendRow[]> {
    const rows = await this.store.find(this.ctx, MAIL_ROUTINE_SENDS_SPACE, {
      where: [{ field: 'kind', op: 'eq', value: 'ask' }, { field: 'state', op: 'eq', value: 'waiting' }],
      order: [{ field: 'at', desc: true }], limit: 200,
    });
    return rows.map(rowOf);
  }

  async row(id: string): Promise<MailRoutineSendRow | null> {
    const rows = await this.store.find(this.ctx, MAIL_ROUTINE_SENDS_SPACE, { where: [{ field: 'id', op: 'eq', value: id }], limit: 1 });
    return rows[0] ? rowOf(rows[0]) : null;
  }

  async done(ids: string[]): Promise<void> {
    if (!ids.length) return;
    await this.store.batch(this.ctx, ids.map((id) => ({ op: 'update' as const, space: MAIL_ROUTINE_SENDS_SPACE, id, data: { state: 'done' } })));
  }

  /** The newest sends of a routine without the person's click: its record on its card. */
  async recent(routine: string, limit = 10): Promise<MailRoutineSendRow[]> {
    const rows = await this.store.find(this.ctx, MAIL_ROUTINE_SENDS_SPACE, {
      where: [{ field: 'routine', op: 'eq', value: routine }, { field: 'kind', op: 'eq', value: 'send' }],
      order: [{ field: 'at', desc: true }], limit,
    });
    return rows.map(rowOf);
  }

  private async add(r: Omit<MailRoutineSendRow, 'id'>): Promise<string> {
    const id = randomUUID();
    await this.store.batch(this.ctx, [
      {
        op: 'insert', space: MAIL_ROUTINE_SENDS_SPACE, records: [{
          id, scope: { kind: 'all' },
          data: {
            routine: r.routine, kind: r.kind, state: r.state, at: r.at, account: r.account, routineName: r.routineName.slice(0, 200),
            project: r.project, recipients: JSON.stringify(r.recipients), subject: r.subject.slice(0, 400),
            messageId: r.messageId, draft: r.draft, reason: r.reason,
          },
        }],
      },
      { op: 'trim', space: MAIL_ROUTINE_SENDS_SPACE, trim: { where: [{ field: 'routine', op: 'eq', value: r.routine }], keep: KEEP_PER_ROUTINE, order: [{ field: 'at', desc: true }] } },
    ]);
    return id;
  }

  private async setting(routine: string): Promise<StoreRecord | null> {
    const rows = await this.store.find(this.ctx, MAIL_ROUTINE_SEND_SPACE, { where: [{ field: 'routine', op: 'eq', value: routine }], limit: 1 });
    return rows[0] ?? null;
  }
}

function rowOf(r: StoreRecord): MailRoutineSendRow {
  const d = r.data;
  let recipients: string[] = [];
  try { const list: unknown = JSON.parse(String(d.recipients ?? '[]')); if (Array.isArray(list)) recipients = list.filter((x): x is string => typeof x === 'string'); } catch { /* an unreadable list shows none */ }
  const state = String(d.state ?? '');
  return {
    id: r.id,
    routine: String(d.routine ?? ''),
    kind: d.kind === 'ask' ? 'ask' : 'send',
    state: (['sending', 'sent', 'unknown', 'waiting', 'done'].includes(state) ? state : 'unknown') as MailRoutineSendRow['state'],
    at: typeof d.at === 'number' ? d.at : 0,
    account: String(d.account ?? ''),
    routineName: String(d.routineName ?? ''),
    project: String(d.project ?? ''),
    recipients,
    subject: String(d.subject ?? ''),
    messageId: typeof d.messageId === 'string' ? d.messageId : null,
    draft: typeof d.draft === 'string' ? d.draft : null,
    reason: REASONS.includes(d.reason as MailRoutineAskReason) ? d.reason as MailRoutineAskReason : null,
  };
}
