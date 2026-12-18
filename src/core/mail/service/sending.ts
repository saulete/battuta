/**
 * Sending, and only here: the one piece that holds the `MailSender`, with its permissions' gate and
 * its audit line per attempt, keeps the local copy of what went out, and tracks the sends and their
 * Sent copies in flight so that stopping waits for both. No other piece gets the sender.
 */
import type { Actor } from '../../access.ts';
import { smtpKeepsSent } from '../accounts.ts';
import { sentSnippet, type MailSentMessage } from '../sent.ts';
import { MailSendError, MailSender, type MailApproval, type MailSendDeps, type MailSendMessage, type MailSent } from '../send.ts';
import type { MailIo } from './deps.ts';

/** What the sender is made with, and where its copy in Sent is written (only the facade has that door). */
export type MailSendingDeps = Pick<MailSendDeps, 'accounts' | 'principalId' | 'gate' | 'audit' | 'now' | 'maxMessageBytes'> & {
  appendSent: (accountId: string, raw: string, messageId: string) => Promise<unknown>;
};

export class MailSending {
  private readonly io: MailIo;
  private readonly sender: MailSender;
  /** The `SIZE` each account's server announced, by account; absent until a connection said. */
  private readonly sizeLimits = new Map<string, number | null>();
  /** Sends in flight and their copies in Sent: stop waits for both before releasing the accounts. */
  private readonly sending = new Set<Promise<void>>();
  private readonly copying = new Set<Promise<void>>();

  /** The sender is made here and never leaves: a test checks no other piece imports it. */
  constructor(io: MailIo, d: MailSendingDeps) {
    this.io = io;
    const { appendSent, ...sender } = d;
    this.sender = new MailSender({
      ...sender,
      onSizeLimit: (accountId, bytes) => { this.sizeLimits.set(accountId, bytes); },
      sent: (account, mail) => {
        // The SMTP hosts that already keep what their clients send in Sent get no second APPEND.
        if (smtpKeepsSent(account.smtp?.host ?? '')) return;
        // The copy says the Bcc (the message that went out never does), and stop waits for it.
        return this.copy(appendSent(account.id, mail.copy, mail.messageId));
      },
    });
  }

  /** What the server announced it takes, or null when it has not said yet. */
  sizeLimit(account: string): number | null {
    return this.sizeLimits.get(account) ?? null;
  }

  /**
   * Sends through the account's SMTP with the permissions' gate: `ask` means the person has not
   * approved it yet, and nothing is written to the server. The actor is required: the person's own
   * call is their click, a session passes itself. The module must be on and its file read.
   */
  async send(accountId: string, message: MailSendMessage, actor: Actor, approval?: MailApproval, o: { byName?: string } = {}): Promise<MailSent> {
    if (!this.io.started()) throw new MailSendError('off');
    await this.io.ensureStore();
    const sent = await this.track(this.sending, this.sender.send(accountId, message, actor, approval));
    // The local copy is best effort: the message already went out, and a copy that could not be
    // kept is said in the log, never turned into a failed send.
    await this.saveSent(accountId, message, actor, sent, o.byName).catch((e: unknown) => {
      this.io.d.log?.(`mail sent copy: ${e instanceof Error ? e.message : String(e)}`);
    });
    return sent;
  }

  /**
   * A draft as the whole message the account's Drafts folder keeps (its Bcc included), with a new
   * Message-ID: the same composition as a send, never sent.
   */
  composeDraft(accountId: string, message: MailSendMessage): { raw: string; messageId: string } {
    const account = this.io.accounts.account(accountId);
    if (!account) throw new MailSendError('not-found');
    const composed = this.sender.compose(account, message, true);
    return { raw: composed.copy, messageId: composed.messageId };
  }

  /** The copy in Sent a send started: stop waits for it too. */
  copy<T>(run: Promise<T>): Promise<T> {
    return this.track(this.copying, run);
  }

  /** A send still in flight, and the copy in Sent it started, finish before the accounts go. */
  async settle(): Promise<void> {
    while (this.sending.size) await Promise.allSettled([...this.sending]);
    while (this.copying.size) await Promise.allSettled([...this.copying]);
  }

  /**
   * Keeps what Battuta sent as a sent message: its text, its thread, and only after the server took
   * it. It is not a received message: no mark, no notice, never the newest of a thread.
   */
  private async saveSent(accountId: string, message: MailSendMessage, actor: Actor, sent: MailSent, byName?: string): Promise<void> {
    if (!this.io.sentStore?.isOpen() || this.io.accounts.reply().saveSent === false) return;
    const account = this.io.accounts.account(accountId);
    if (!account) return;
    const text = typeof message.text === 'string' ? message.text : '';
    const row: MailSentMessage = {
      account: account.id,
      folder: 'local',
      uid: 0,
      uidValidity: 0,
      messageId: sent.messageId,
      inReplyTo: message.inReplyTo ?? null,
      references: message.references ?? null,
      date: (this.io.d.now ?? Date.now)(),
      receivedAt: (this.io.d.now ?? Date.now)(),
      from: { name: null, address: sent.from },
      to: message.to.map((address) => ({ name: null, address })),
      cc: (message.cc ?? []).map((address) => ({ name: null, address })),
      subject: message.subject,
      snippet: sentSnippet(text),
      text,
      size: Buffer.byteLength(text, 'utf8'),
      origin: 'local',
      sentBy: actor.kind === 'person' ? actor.id : (actor.for ?? actor.id),
      // A routine's send says which one: the person's name and the routine's.
      sentByName: byName ?? this.io.d.principalName ?? this.io.d.principalId,
    };
    await this.io.sentStore.save([row]);
    await this.io.sentStore.trim(account.id, this.io.accounts.limits().perFolder).catch(() => {});
  }

  /** Keeps a promise in a set until it settles, without changing what its caller sees. */
  private track<T>(set: Set<Promise<void>>, run: Promise<T>): Promise<T> {
    const done = run.then(() => undefined, () => undefined);
    set.add(done);
    void done.then(() => { set.delete(done); });
    return run;
  }
}
