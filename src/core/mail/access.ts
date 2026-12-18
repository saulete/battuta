import { sameActor, type Access, type Action, type Actor, type Decision, type Grant, type Verdict } from '../access.ts';
import type { MailAccountView } from './settings.ts';
import type { MailApproval, MailSendGate } from './send.ts';

/**
 * A mailbox in Battuta's permissions (spec 6, «Correo, permisos»): the person may do everything with
 * it; a session, an agent or an app that works for the person asks, and the person's answer is the
 * ceiling. Sending is special: the person's own «Enviar» is their approval, so their default is
 * `yes` while a session's is `ask` (`baseForPerson`). That is why one grant for the session, «puede
 * enviar sin mi visto bueno», is enough: it is not capped by a person who never had to ask.
 *
 * An actor of another person never gets a `yes` here: it is `no` before the grants are looked at, so
 * a session working for somebody else cannot use this person's mailbox whatever it was granted.
 *
 * With no grant at all: see is `yes` for the person and for the mail app (its own sync), `ask` for
 * others; send, change and delete are `yes` for the person (their click is the approval) and `ask`
 * for others; add (import old mail) is `yes` for the person and `no` for the rest.
 */
export interface MailboxActorBase { base: Decision; baseForPerson?: Decision }

export function mailboxBase(actor: Actor, action: Action): MailboxActorBase {
  const person = actor.kind === 'person';
  const mailApp = actor.kind === 'app' && actor.id === 'mail';
  switch (action) {
    case 'see': return { base: person || mailApp ? 'yes' : 'ask', ...(person ? {} : { baseForPerson: 'yes' }) };
    case 'send':
    case 'change':
    case 'delete': return { base: person ? 'yes' : 'ask', ...(person ? {} : { baseForPerson: 'yes' }) };
    case 'add': return { base: person ? 'yes' : 'no' };
  }
  throw new Error(`mailboxBase: unknown action ${String(action)}`);
}

export type MailAccessErrorCode = 'not-here';
export class MailAccessError extends Error {
  readonly code: MailAccessErrorCode;
  constructor(code: MailAccessErrorCode) {
    super(code);
    this.name = 'MailAccessError';
    this.code = code;
  }
}

export class MailAccess implements MailSendGate {
  private readonly access: Access;
  /** The person of this core: a mailbox of theirs, and the one a grant can be given to. */
  private readonly personId: string;
  /** The fingerprint of the steps a routine runs now; null when it is not a routine with steps. */
  private readonly stepsOf: (routine: string) => string | null;

  constructor(access: Access, personId: string, stepsOf?: (routine: string) => string | null) {
    this.access = access;
    this.personId = personId;
    this.stepsOf = stepsOf ?? (() => null);
  }

  /**
   * One question about a mailbox, with the person's own default as the ceiling. A routine's send
   * carries the fingerprint of the steps it runs now: a grant given for other steps does not answer.
   */
  check(account: MailAccountView, actor: Actor, action: Action, ceiling?: Decision): Verdict {
    // The actor's person: their own id, or whom they work for. Another person's actor is never yes.
    const acting = actor.kind === 'person' ? actor.id : (actor.for ?? actor.id);
    if (acting !== this.owner(account)) return { decision: 'no', decidedBy: 'default' };
    const { base, baseForPerson } = mailboxBase(actor, action);
    const steps = actor.kind === 'flow' && action === 'send' ? this.stepsOf(actor.id) : null;
    return this.access.decide({
      actor,
      subject: { kind: 'mailbox', id: account.id },
      action,
      base,
      ...(baseForPerson ? { baseForPerson } : {}),
      // A mailbox has no tool: the grant's fingerprint is the subject's own (`connector` in Access).
      ...(steps ? { fingerprints: { connector: steps } } : {}),
    }, ceiling);
  }

  /** The send gate of `MailSender`: `yes` sends now, `ask` waits for the person, `no` refuses. */
  decide(account: MailAccountView, actor: Actor, _approval?: MailApproval): Decision {
    return this.check(account, actor, 'send').decision;
  }

  /**
   * «Puede enviar sin mi visto bueno»: one grant for the actor that drafts. Only the settings page
   * (the person's own session) calls this, never the tools gateway: a person cannot grant it to
   * themselves, and an actor of another person or of another person's mailbox is refused. A routine's
   * grant is bound to the fingerprint of its steps (`steps`): changed steps, and it no longer answers.
   */
  grantSend(account: MailAccountView, actor: Actor, decision: Decision, steps?: string): Promise<Grant> {
    if (actor.kind === 'person') throw new MailAccessError('not-here');
    if ((actor.for ?? '') !== this.personId || this.owner(account) !== this.personId) throw new MailAccessError('not-here');
    return this.access.grant({ actor, subject: { kind: 'mailbox', id: account.id }, actions: ['send'], decision, ...(steps ? { fingerprint: steps } : {}) });
  }

  /** The fingerprint of the steps a routine runs now; null for a routine without steps or gone. */
  steps(routine: string): string | null { return this.stepsOf(routine); }

  /** The actor's own «puede enviar» grants, on any mailbox, with the steps each was given for. */
  sendGrants(actor: Actor): Array<{ id: string; mailbox: string; steps: string | null }> {
    return this.access.list()
      .filter((g) => sameActor(g.actor, actor) && g.subject.kind === 'mailbox' && g.decision === 'yes' && g.actions.includes('send'))
      .map((g) => ({ id: g.id, mailbox: g.subject.id, steps: g.fingerprint ?? null }));
  }

  /** Takes every «puede enviar» grant of the actor away; the next send asks again. */
  revokeSend(actor: Actor): Promise<number> {
    return this.access.clear((g) => sameActor(g.actor, actor) && g.subject.kind === 'mailbox' && g.actions.includes('send'));
  }

  private owner(account: MailAccountView): string {
    return mailboxOwner(account, this.personId);
  }
}

/** A `person` mailbox belongs to its `usedBy`; a `team` one, in the core, to the core's person. */
export function mailboxOwner(account: Pick<MailAccountView, 'usedBy'>, corePerson: string): string {
  return account.usedBy?.kind === 'person' ? account.usedBy.id : corePerson;
}
