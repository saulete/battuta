/**
 * A draft left by a session, a routine or a flow step (spec 6, «Correo · Dejar un borrador»): a new
 * message or a reply, written to Battuta's copy of the drafts and then to the account's Drafts
 * folder by the same queue as the person's own (account-drafts/). It never sends: the person opens
 * it, sends it or discards it. This piece gets no sender, no `Io` of the tools and no way to one.
 *
 * Who may: only an actor working for the mailbox's person (`for`), and only when the mailbox's
 * `change` is not `no` for it. `ask` leaves the draft too: a draft never goes out and «Descartar»
 * takes it back, so leaving one is not asked about; the person's «Enviar» is what is guarded. Battuta
 * decides this itself, the same for every assistant and permission mode. The one exception is a
 * flow step when the person themselves set `ask` in Permisos: it needs their click on the case.
 *
 * Everything is checked before anything is written: an account to choose, a bad address, an
 * attachment, a message that is not this person's, the cap per hour. A refusal leaves no row.
 * The text is data: it is stored and shown, never read by a model or run as an instruction.
 */
import type { Actor, Verdict } from '../../access.ts';
import type { StoreRecord } from '../../data-store.ts';
import type { MailAddress } from '../../../shared/mail.ts';
import { mailboxOwner } from '../access.ts';
import { MailReplyError, cleanReply, cleanSubject, recipientOf, replySubject, replyToDiffers } from '../reply-text.ts';
import type { MailAccountView } from '../settings.ts';
import { mailbox } from '../smtp.ts';
import type { MailIo } from './deps.ts';

/** Drafts left by sessions and flows in one account per hour: a routine in a loop stops here. */
export const AGENT_DRAFTS_PER_HOUR = 20;
/** Recipients of one draft, To, Cc and Bcc together. */
export const AGENT_DRAFT_MAX_RECIPIENTS = 50;
const HOUR = 60 * 60_000;

/** What a session or a flow asks for. Every field is data from outside, checked here. */
export interface MailDraftOrder {
  /** The account: its id, its address or its name; none for the only one, or the thread's. */
  account?: string;
  to?: string[];
  cc?: string[];
  bcc?: string[];
  subject?: string;
  text: string;
  /** The message it answers: Battuta's id of it, or its Message-ID (`<…>`). */
  replyTo?: string;
  /** Files of the project: not taken yet (the drafts with attachments come later). */
  attachments?: string[];
}

/**
 * Who leaves it, as Battuta knows it: the actor and the name the card shows. Never from the caller.
 * A flow step says whether the person's click on the case's card came before it (`confirmed`): when
 * the person set the mailbox to `ask` in Permisos, a step needs that click (`ask` refuses without it).
 */
export interface MailDraftAuthor { by: 'session' | 'flow'; actor: Actor; name: string; confirmed?: boolean }

/**
 * Who left a session's draft: a run of a routine is the routine's (`flow`, so the card says «la
 * rutina»), never a chat session's. The name is the routine's when it exists, else the session's.
 */
export function mailDraftAuthorFor(o: {
  sessionId: string;
  personId: string;
  routineId?: string | null;
  routineName?: string | null;
  sessionName?: string | null;
}): MailDraftAuthor {
  const routine = o.routineId ? o.routineName ?? undefined : undefined;
  return {
    by: o.routineId ? 'flow' : 'session',
    actor: { kind: 'session', id: o.sessionId, for: o.personId },
    name: routine ?? o.sessionName ?? o.sessionId,
  };
}

/** An order checked whole: the account, the message it answers and its sender, and what it says. */
export interface MailDraftPrepared {
  account: MailAccountView;
  source: StoreRecord | null;
  /** Who a reply goes to (the sender, or its Reply-To): the default `to`. */
  answer: MailAddress | null;
  to: MailAddress[];
  cc: MailAddress[];
  bcc: MailAddress[];
  subject: string;
  text: string;
}

export type MailAgentDraftCode =
  | 'off' | 'ask' | 'no-store' | 'no-accounts' | 'choose-account' | 'unknown-account' | 'thread-account' | 'denied'
  | 'bad-recipient' | 'no-recipient' | 'too-many' | 'empty' | 'too-long' | 'not-found' | 'attachments' | 'capped';

export class MailAgentDraftError extends Error {
  readonly code: MailAgentDraftCode;
  /** With `choose-account`: the addresses to choose from (this person's only). */
  readonly accounts: string[];
  constructor(code: MailAgentDraftCode, accounts: string[] = []) {
    super(code);
    this.name = 'MailAgentDraftError';
    this.code = code;
    this.accounts = accounts;
  }
}

export interface MailAgentDraftsDeps {
  /** The mailbox's `change` for this actor (`MailAccess.check`); none: no grants, the owner rule only. */
  decide?: (account: MailAccountView, actor: Actor) => Verdict;
  /** The draft was written: the account's queue takes it up, and the screens hear it. */
  written: (id: string) => void;
}

export class MailAgentDrafts {
  private readonly io: MailIo;
  private readonly d: MailAgentDraftsDeps;
  /** One at a time: the cap is counted and the row written without another call in between. */
  private chain: Promise<unknown> = Promise.resolve();

  constructor(io: MailIo, d: MailAgentDraftsDeps) {
    this.io = io;
    this.d = d;
  }

  leave(order: MailDraftOrder, author: MailDraftAuthor): Promise<{ id: string; account: string }> {
    const run = this.chain.then(() => this.write(order, author));
    this.chain = run.catch(() => {});
    return run;
  }

  /**
   * What a flow's card and its steps are told about the tool for this actor, before any call: `no`
   * when it can leave none (Correo off, no account of its person, or `no` on every one), `ask` when
   * the person asks on one of them, `yes` otherwise.
   */
  decisionFor(actor: Actor): 'yes' | 'ask' | 'no' {
    if (!this.io.d.moduleOn() || !this.io.started()) return 'no';
    const each = this.own({ actor }).map((a) => this.decision(a, actor));
    if (!each.length || each.every((d) => d === 'no')) return 'no';
    return each.includes('ask') ? 'ask' : 'yes';
  }

  private own(author: Pick<MailDraftAuthor, 'actor'>): MailAccountView[] {
    const person = author.actor.for ?? '';
    return this.io.accounts.accounts().filter((a) => mailboxOwner(a, this.io.d.principalId) === person);
  }

  /** The mailbox's `change`: `ask` by default leaves it (`yes` here); an `ask` the person chose is `ask`. */
  private decision(account: MailAccountView, actor: Actor): 'yes' | 'ask' | 'no' {
    const verdict = this.d.decide?.(account, actor) ?? { decision: 'yes', decidedBy: 'default' };
    if (verdict.decision === 'no') return 'no';
    return verdict.decision === 'ask' && verdict.decidedBy !== 'default' ? 'ask' : 'yes';
  }

  /**
   * The message an order makes, checked whole and written nowhere: its account, the message it
   * answers, its recipients, subject and text. A refusal is the same one a draft gets; `allowed`
   * runs as soon as the account is known, before the recipients are read.
   */
  async prepare(order: MailDraftOrder, author: Pick<MailDraftAuthor, 'actor'>, allowed?: (account: MailAccountView) => void): Promise<MailDraftPrepared> {
    if (!this.io.d.moduleOn() || !this.io.started()) throw new MailAgentDraftError('off');
    const own = this.own(author);
    if (!own.length) throw new MailAgentDraftError('no-accounts');
    if (order.attachments?.length) throw new MailAgentDraftError('attachments');
    const text = clean(() => cleanReply(order.text));
    await this.io.ensureStore();
    if (!this.io.store || !this.io.draftStore) throw new MailAgentDraftError('no-store');
    const source = order.replyTo ? await this.source(order.replyTo, own) : null;
    const account = this.account(order.account, source, own);
    allowed?.(account);
    const answer = source ? recipientOf(source) : null;
    const to = order.to?.length ? addresses(order.to) : answer ? [answer] : [];
    const cc = addresses(order.cc ?? []);
    const bcc = addresses(order.bcc ?? []);
    // «Enviar» needs a To or a Cc: a draft with only a Bcc could not be sent.
    if (!to.length && !cc.length) throw new MailAgentDraftError('no-recipient');
    if (to.length + cc.length + bcc.length > AGENT_DRAFT_MAX_RECIPIENTS) throw new MailAgentDraftError('too-many');
    const subject = order.subject !== undefined && cleanSubject(order.subject)
      ? cleanSubject(order.subject)
      : source ? replySubject(String(source.data.subject ?? '')) : '';
    return { account, source, answer, to, cc, bcc, subject, text };
  }

  private async write(order: MailDraftOrder, author: MailDraftAuthor): Promise<{ id: string; account: string }> {
    const { account, source, answer, to, cc, bcc, subject, text } = await this.prepare(order, author, (one) => {
      const decision = this.decision(one, author.actor);
      if (decision === 'no') throw new MailAgentDraftError('denied');
      if (decision === 'ask' && author.confirmed === false) throw new MailAgentDraftError('ask');
    });
    const drafts = this.io.draftStore!;
    const now = (this.io.d.now ?? Date.now)();
    if (await drafts.countBy(account.id, ['session', 'flow'], now - HOUR) >= AGENT_DRAFTS_PER_HOUR) throw new MailAgentDraftError('capped');
    const first = to[0] ?? null;
    const draft = await drafts.insert({
      account: account.id,
      message: source?.id ?? '',
      thread: source ? String(source.data.threadKey ?? source.id) : '',
      from: typeof source?.data.from === 'string' ? source.data.from : '',
      fromName: typeof source?.data.fromName === 'string' ? source.data.fromName : null,
      to: first?.address ?? '', toName: first?.name ?? null,
      replyToDiffers: !!source && !!answer && first?.address === answer.address && replyToDiffers(source, answer),
      subject, text, state: 'pending', createdAt: now, savedAt: now, sync: 'pending',
      kind: source ? 'reply' : 'new', by: author.by, byName: author.name.slice(0, 200),
      toAll: to, cc, bcc,
    });
    await this.audit(author, account.id, to.length + cc.length + bcc.length, draft.id);
    this.d.written(draft.id);
    return { id: draft.id, account: account.id };
  }

  /** One line per draft left: the account, how many recipients and its id; never an address or the text. */
  private async audit(author: MailDraftAuthor, account: string, recipients: number, draft: string): Promise<void> {
    try {
      const actor = author.actor;
      const principal = actor.kind === 'person' ? actor.id : (actor.for ?? actor.id);
      await this.io.d.audit?.({
        at: (this.io.d.now ?? Date.now)(), principal, action: 'mail.draft', detail: `${account} ${recipients} ${draft}`,
      });
    } catch { /* the sink says it in its own log */ }
  }

  /**
   * The message answered, among this person's accounts only. One of another person's is answered as
   * one that is not there (`not-found`): the answer never tells whether it is in their mailbox.
   */
  private async source(ref: string, own: MailAccountView[]): Promise<StoreRecord> {
    const store = this.io.store!;
    const value = ref.trim();
    if (/^<[^<>\s]+>$/.test(value)) {
      for (const a of own) {
        const row = await store.byMessageId(a.id, value);
        if (row) return row;
      }
      throw new MailAgentDraftError('not-found');
    }
    const row = value ? await store.message(value).catch(() => null) : null;
    if (!row || !own.some((a) => a.id === String(row.data.account ?? ''))) throw new MailAgentDraftError('not-found');
    return row;
  }

  /**
   * The account named (id, address or name), the thread's, or the only one; several: choose. Another
   * person's account is answered as one that does not exist (`unknown-account`).
   */
  private account(named: string | undefined, source: StoreRecord | null, own: MailAccountView[]): MailAccountView {
    const thread = source ? own.find((a) => a.id === String(source.data.account ?? '')) ?? null : null;
    const wanted = named?.trim();
    if (wanted) {
      const match = (a: MailAccountView) => a.id === wanted || a.address.toLowerCase() === wanted.toLowerCase() || a.name === wanted;
      const found = own.find(match);
      if (!found) throw new MailAgentDraftError('unknown-account');
      if (thread && found.id !== thread.id) throw new MailAgentDraftError('thread-account');
      return found;
    }
    if (thread) return thread;
    if (own.length === 1) return own[0]!;
    throw new MailAgentDraftError('choose-account', own.map((a) => a.address));
  }
}

/** Each address as the envelope takes it, once; the name is never taken from outside. */
function addresses(list: string[]): MailAddress[] {
  const out = new Map<string, MailAddress>();
  for (const value of list) {
    let address: string;
    try { address = mailbox(typeof value === 'string' ? value.trim() : ''); } catch { throw new MailAgentDraftError('bad-recipient'); }
    out.set(address, { name: null, address });
  }
  return [...out.values()];
}

function clean(fn: () => string): string {
  try { return fn(); } catch (e) {
    if (e instanceof MailReplyError && (e.code === 'empty' || e.code === 'too-long')) throw new MailAgentDraftError(e.code);
    throw e;
  }
}
