import type { Actor } from '../../access.ts';
import {
  MAIL_ROUTINE_MAX_RECIPIENTS, MAIL_ROUTINE_SEND_CAP,
  type MailRoutineAskReason, type MailRoutineAskView, type MailRoutineSendView,
} from '../../../shared/mail-routine-send.ts';
import { mailboxOwner, type MailAccess } from '../access.ts';
import { referencesOf, replyFromOf } from '../reply-text.ts';
import { MailSendError, newMessageId, type MailSendMessage } from '../send.ts';
import type { MailAccountView } from '../settings.ts';
import type { MailIo } from '../service/deps.ts';
import type { MailAgentDrafts, MailDraftOrder, MailDraftPrepared } from '../service/agent-drafts.ts';
import { isAutomatic, strangers } from './known.ts';
import { MailRoutineSendStore } from './store.ts';

/**
 * A routine's send (spec 6, «Correo · Enviar desde una rutina»). De serie nothing goes out without the
 * person's click: the send is left as a draft in the account, with a row in «Te toca» (Enviar, Editar,
 * Descartar). It goes out by itself only when every one of these holds, checked in this order:
 *
 * 1. the person gave this routine «Puede enviar correo sin preguntarme», for the steps it runs now
 *    (the grant in Access carries their fingerprint; other steps, and it is suspended);
 * 2. at most ten recipients, every one somebody the person already wrote to or in the thread it
 *    answers, and the message it answers is not automatic (a bounce, an automatic reply, a notice);
 * 3. its cap of the last 24 hours is not reached: counted and written down in one step, in the
 *    account's turn, with the Message-ID fixed before the SMTP server hears of it.
 *
 * The text is data: nothing in it changes who it goes to or whether it goes. A `no` the person set
 * for the routine refuses it, draft and all. A chat session never comes here: this is a step's tool.
 */
const DAY = 24 * 60 * 60_000;

/** Who sends: the routine, by Battuta's own account of it, never by the step. */
export interface MailRoutineAuthor {
  routine: string;
  name: string;
  project: string;
  /** The person's click on the case came before the step (a draft in an `ask` mailbox needs it). */
  confirmed: boolean;
}

export type MailRoutineSendOutcome =
  | { sent: true; messageId: string; account: string }
  | { sent: false; reason: MailRoutineAskReason; draft: string; account: string };

export type MailRoutineSendErrorCode = 'denied' | 'unknown' | 'failed' | 'bad-cap' | 'not-flow' | 'not-found' | 'no-store';

export class MailRoutineSendError extends Error {
  readonly code: MailRoutineSendErrorCode;
  constructor(code: MailRoutineSendErrorCode, detail?: string) {
    super(detail ? `${code}: ${detail}` : code);
    this.name = 'MailRoutineSendError';
    this.code = code;
  }
}

export interface MailRoutineSendDeps {
  access: MailAccess | null;
  drafts: Pick<MailAgentDrafts, 'prepare' | 'leave'>;
  /** The account's turn (service/flags.ts): the cap is counted and the send written down inside it. */
  exclusive: <T>(account: string, work: () => Promise<T>) => Promise<T>;
  /** The rows of «Te toca» changed. */
  changed?: () => void;
}

export class MailRoutineSend {
  private readonly io: MailIo;
  private readonly d: MailRoutineSendDeps;
  private readonly store: MailRoutineSendStore | null;
  /** One count and reservation at a time in this process, whatever the account. */
  private chain: Promise<unknown> = Promise.resolve();

  constructor(io: MailIo, d: MailRoutineSendDeps) {
    this.io = io;
    this.d = d;
    this.store = io.d.store ? new MailRoutineSendStore({ store: io.d.store, person: { id: io.d.principalId, name: io.d.principalName ?? io.d.principalId } }) : null;
  }

  /** The routine as an actor of this person: the one its grant is for. */
  actor(routine: string): Actor { return { kind: 'flow', id: routine, for: this.io.d.principalId }; }

  async send(order: MailDraftOrder, author: MailRoutineAuthor): Promise<MailRoutineSendOutcome> {
    const store = await this.ready();
    const actor = this.actor(author.routine);
    const prepared = await this.d.drafts.prepare(order, { actor });
    const recipients = [...prepared.to, ...prepared.cc, ...prepared.bcc].map((a) => a.address);
    let reason = await this.reasonOf(prepared, actor, recipients);
    let reserved: { id: string; messageId: string } | null = null;
    if (!reason) {
      const r = await this.reserve(store, prepared, author, recipients);
      if ('reason' in r) reason = r.reason; else reserved = r;
    }
    if (reserved) {
      try {
        const sent = await this.io.sending().send(prepared.account.id, this.messageOf(prepared, reserved.messageId), actor, undefined, {
          byName: `${this.io.d.principalName ?? this.io.d.principalId} · ${author.name}`.slice(0, 200),
        });
        await store.end(reserved.id, 'sent');
        return { sent: true, messageId: sent.messageId, account: prepared.account.id };
      } catch (e) {
        const code = e instanceof MailSendError ? e.code : null;
        if (code === 'unknown') { await store.end(reserved.id, 'unknown'); throw new MailRoutineSendError('unknown'); }
        await store.end(reserved.id, 'failed');
        // The permission went between the check and the send: it is a draft, as it would be now.
        if (code === 'needs-approval' || code === 'denied') reason = 'no-permission';
        else throw new MailRoutineSendError('failed', code ?? (e instanceof Error ? e.message : String(e)));
      }
    }
    const draft = await this.d.drafts.leave(order, { by: 'flow', actor, name: author.name, confirmed: author.confirmed });
    await store.ask({
      routine: author.routine, at: this.now(), account: draft.account, routineName: author.name, project: author.project,
      recipients, subject: prepared.subject, draft: draft.id, reason: reason!,
    });
    this.d.changed?.();
    return { sent: false, reason: reason!, draft: draft.id, account: draft.account };
  }

  /** The routine's section on its card: whether it sends by itself, its cap, and what it sent. */
  async view(routine: string): Promise<MailRoutineSendView> {
    const store = await this.ready();
    const actor = this.actor(routine);
    const steps = this.d.access?.steps(routine) ?? null;
    const grants = this.d.access?.sendGrants(actor) ?? [];
    const own = this.own();
    const covered = own.filter((a) => grants.some((g) => g.mailbox === a.id && !!steps && g.steps === steps)).length;
    return {
      allowed: covered > 0,
      stale: covered === 0 && grants.length > 0,
      cap: (await store.cap(routine)) ?? MAIL_ROUTINE_SEND_CAP.default,
      used: await store.counted(routine, this.now() - DAY),
      accounts: { total: own.length, covered },
      recent: (await store.recent(routine)).map((r) => ({ at: r.at, recipients: r.recipients, subject: r.subject, state: r.state as 'sending' | 'sent' | 'unknown' })),
    };
  }

  /**
   * «Puede enviar correo sin preguntarme», or «Volver a permitir»: one grant per account of the person
   * that sends, for the steps the routine runs now. The person's own page calls this, never a tool.
   */
  async allow(routine: string, cap?: number): Promise<MailRoutineSendView> {
    const store = await this.ready();
    if (!this.d.access) throw new MailRoutineSendError('denied');
    const steps = this.d.access.steps(routine);
    if (!steps) throw new MailRoutineSendError('not-flow');
    if (cap !== undefined) await store.setCap(routine, checkedCap(cap));
    const actor = this.actor(routine);
    await this.d.access.revokeSend(actor);
    for (const account of this.own()) await this.d.access.grantSend(account, actor, 'yes', steps);
    return this.view(routine);
  }

  async setCap(routine: string, cap: number): Promise<MailRoutineSendView> {
    const store = await this.ready();
    await store.setCap(routine, checkedCap(cap));
    return this.view(routine);
  }

  /** Takes the permission away: the next send is a draft again. */
  async revoke(routine: string): Promise<MailRoutineSendView> {
    await this.d.access?.revokeSend(this.actor(routine));
    return this.view(routine);
  }

  /** A removed routine: its grants and its cap go; what it sent and the drafts it left stay. */
  async forget(routine: string): Promise<void> {
    await this.d.access?.revokeSend(this.actor(routine));
    if (this.store && this.io.started()) await (await this.ready()).forget(routine);
  }

  /**
   * The rows of «Te toca»: the sends left as drafts that still wait. A draft the person sent,
   * discarded or changed elsewhere (here, in Gmail, on the phone) closes its row.
   */
  async asks(): Promise<MailRoutineAskView[]> {
    if (!this.store || !this.io.started() || !this.io.d.moduleOn()) return [];
    const store = await this.ready();
    const out: MailRoutineAskView[] = [];
    const closed: string[] = [];
    for (const row of await store.waiting()) {
      const draft = row.draft ? await this.io.draftStore?.get(row.draft) : null;
      if (!draft || (draft.state !== 'pending' && draft.state !== 'stale')) { closed.push(row.id); continue; }
      out.push({
        id: row.id, routine: row.routine, routineName: row.routineName, project: row.project, account: row.account,
        draft: draft.id, recipients: row.recipients, subject: draft.subject, reason: row.reason ?? 'no-permission', at: row.at,
      });
    }
    await store.done(closed);
    return out;
  }

  /** The draft an ask left, if the row is still this person's and waiting. */
  async askDraft(id: string): Promise<string> {
    const row = await (await this.ready()).row(id);
    if (!row || row.kind !== 'ask' || !row.draft) throw new MailRoutineSendError('not-found');
    return row.draft;
  }

  async closeAsk(id: string): Promise<void> {
    await (await this.ready()).done([id]);
    this.d.changed?.();
  }

  private async ready(): Promise<MailRoutineSendStore> {
    if (!this.store) throw new MailRoutineSendError('no-store');
    await this.io.ensureStore();
    await this.store.open();
    return this.store;
  }

  private own(): MailAccountView[] {
    return this.io.accounts.accounts().filter((a) => a.smtp && mailboxOwner(a, this.io.d.principalId) === this.io.d.principalId);
  }

  /** Why the send must wait for the person, before the cap: the permission, the recipients, the thread. */
  private async reasonOf(p: MailDraftPrepared, actor: Actor, recipients: string[]): Promise<MailRoutineAskReason | null> {
    const verdict = this.d.access?.check(p.account, actor, 'send') ?? { decision: 'ask', decidedBy: 'default' };
    if (verdict.decision === 'no') throw new MailRoutineSendError('denied');
    // Only a grant the person gave sends: the default `ask` and an `ask` set by hand leave a draft.
    if (verdict.decision !== 'yes' || verdict.decidedBy !== 'person') {
      const grants = this.d.access?.sendGrants(actor) ?? [];
      return grants.some((g) => g.mailbox === p.account.id) ? 'steps-changed' : 'no-permission';
    }
    if (new Set(recipients.map((a) => a.toLowerCase())).size > MAIL_ROUTINE_MAX_RECIPIENTS) return 'too-many';
    if (p.source && isAutomatic(p.source)) return 'automatic';
    if ((await strangers(this.io, p.account, p.source, recipients)).length) return 'new-address';
    return null;
  }

  /** Counts the last 24 hours and writes the send down, in one step and in the account's turn. */
  private reserve(store: MailRoutineSendStore, p: MailDraftPrepared, author: MailRoutineAuthor, recipients: string[]): Promise<{ id: string; messageId: string } | { reason: 'capped' }> {
    const work = async (): Promise<{ id: string; messageId: string } | { reason: 'capped' }> => {
      const now = this.now();
      const cap = (await store.cap(author.routine)) ?? MAIL_ROUTINE_SEND_CAP.default;
      if (await store.counted(author.routine, now - DAY) >= cap) return { reason: 'capped' };
      const messageId = newMessageId(p.source ? replyFromOf(p.account, p.source) : p.account.address);
      const id = await store.reserve({
        routine: author.routine, at: now, account: p.account.id, routineName: author.name, project: author.project,
        recipients, subject: p.subject, messageId,
      });
      return { id, messageId };
    };
    const run = this.chain.then(() => this.d.exclusive(p.account.id, work));
    this.chain = run.catch(() => {});
    return run;
  }

  private messageOf(p: MailDraftPrepared, messageId: string): MailSendMessage {
    const answered = p.source && typeof p.source.data.messageId === 'string' ? p.source.data.messageId : null;
    return {
      to: p.to.map((a) => a.address), cc: p.cc.map((a) => a.address), bcc: p.bcc.map((a) => a.address),
      subject: p.subject, text: p.text, messageId, autoSubmitted: true,
      ...(p.source ? { from: replyFromOf(p.account, p.source) } : {}),
      ...(answered ? { inReplyTo: answered, references: referencesOf(p.source, answered) } : {}),
    };
  }

  private now(): number { return (this.io.d.now ?? Date.now)(); }
}

function checkedCap(cap: number): number {
  if (!Number.isInteger(cap) || cap < MAIL_ROUTINE_SEND_CAP.min || cap > MAIL_ROUTINE_SEND_CAP.max) throw new MailRoutineSendError('bad-cap');
  return cap;
}
