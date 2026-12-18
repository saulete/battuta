import type { Actor } from '../access.ts';
import type { MailAddress, MailDraftState, MailDraftView, MailForwardStart, MailReplyStart } from '../../shared/mail.ts';
import type { MailAttachmentRef } from '../../shared/mail-attachments.ts';
import { MAIL_DEFAULT_MESSAGE_BYTES, MailAttachmentError, safeAttachmentName } from '../../shared/mail-attachments.ts';
import { randomUUID } from 'node:crypto';
import type { ShortQuestions } from '../short-question.ts';
import type { MailAttachmentFiles } from './attachments/index.ts';
import { messageBytesWith, partOf } from './attachments/index.ts';
import type { MailAccounts } from './accounts.ts';
import type { StoreRecord } from '../data-store.ts';
import type { MailDraftRecord, MailDrafts } from './drafts.ts';
import type { MailSendMessage, MailSent } from './send.ts';
import type { MailAccountView } from './settings.ts';
import { mailbox } from './smtp.ts';
import type { MailStore } from './store.ts';
import {
  MailReplyError, addressesOf, cleanReply, cleanSubject, instructionsFor, isBareThanks, recipientOf, referencesOf, replyFromOf, replySubject,
  replyToDiffers, sourceOf, storedRules, type MailDraftWriter,
} from './reply-text.ts';
import { forwardStart, messageForDraft, messageOfDraft, prepareNewMessage, replyAllStart, senderFrom, type MailComposeDeps } from './compose.ts';
import { htmlToPlainText, outgoingBody, plainTextToHtml, sanitizeOutgoingHtml, signatureOf } from './outgoing-html/index.ts';

export { MailReplyError, isBareThanks, replyFromOf, replySubject, type MailReplyErrorCode } from './reply-text.ts';

/**
 * The supervised reply, inside: an important message is offered, the module waits out its burst
 * (`burstSeconds` of quiet in the thread), writes one draft with a model the person chose (never the
 * default one, never a free model they did not name) and keeps it until they decide. Nothing is sent
 * by itself: the person's «Enviar» is the approval and goes through the mailbox's permission gate.
 *
 * Limits: one draft per thread (a newer message makes the previous one unstale), a bare «gracias» or
 * «ok» is not answered, and no more than `perSenderPerHour` drafts to one sender in an hour. A draft
 * whose thread moved on cannot be sent: it says so instead of answering the wrong message.
 */
export type MailReplyOutcome = 'scheduled' | 'written' | 'no-message' | 'no-store' | 'not-important' | 'notice' | 'guarded' | 'manual' | 'thanks' | 'no-model' | 'no-account' | 'capped' | 'superseded' | 'failed' | 'off';

/** What the sealed model gets: the message, the person's voice and the caps. */
export type { MailDraftWriter, MailDraftWriterInput } from './reply-text.ts';

/** The short question, in its text shape: a sealed turn (no tools), or a direct provider. */
export function shortQuestionWriter(questions: () => ShortQuestions | undefined): MailDraftWriter {
  return {
    async write(input) {
      const q = questions();
      if (!q) throw new Error('no-engine');
      const result = await q.ask(input.source, {
        model: input.model,
        instructions: input.instructions,
        shape: { kind: 'text', maxChars: input.maxChars },
        budget: { caller: 'mail', maxTokens: input.maxTokens },
        projectPath: '',
      });
      return { text: result.answers[0]?.value ?? '' };
    },
  };
}

export interface MailRepliesDeps {
  accounts: MailAccounts;
  store: MailStore;
  drafts: MailDrafts;
  writer: MailDraftWriter;
  /** The mailbox's send, with its permission gate (the person's click is the `yes`). */
  send: (accountId: string, message: MailSendMessage, actor: Actor) => Promise<MailSent>;
  personId: string;
  /** A draft changed (offered, sending, sent, taken, ignored or stale): only its id. */
  publish?: (type: 'mail-draft', data: { id: string }) => void;
  /** The account's Drafts folder follows every change of a draft (account-drafts/). */
  follow?: (id: string) => void;
  /** The mailbox's permission to save a draft (`add` for a new one, `change` for one already there) and to quote a message (`see`). */
  authorize?: (account: MailAccountView, actor: Actor, action: 'add' | 'change' | 'see') => void;
  /** The files the person attached; absent, the server takes no attachments (a draft of a session). */
  attachments?: MailAttachmentFiles;
  /** The message's cap in bytes for this account (the server's SIZE, or the product's 25 MB). */
  attachmentLimit?: (account: string) => number;
  now?: () => number;
  /** A timer that can be cancelled; tests bring their own. */
  schedule?: (fn: () => void, ms: number) => () => void;
  log?: (line: string) => void;
}

export interface MailReplySent { draft: MailDraftView; sent: MailSent }
/**
 * A draft the person saves: under the editor's `key` or by its `id`, a reply to `message` or a new one
 * from `account`. A new one names the address it goes out from (`from`, the account's own or one of
 * its aliases) and may carry a Bcc, which goes to the account's Drafts folder but never in what is
 * sent; a draft written elsewhere keeps the Bcc it came with.
 */
export interface MailDraftInput {
  key?: string;
  id?: string;
  message?: string;
  account?: string;
  /** A new message: the account's address or one of its aliases. Ignored for a reply. */
  from?: string;
  to?: string[];
  cc?: string[];
  bcc?: string[];
  subject?: string;
  text: string;
  /** The uuids of the files the editor holds, in order; none clears the draft's files. */
  attachments?: string[];
  /** The rich body, as the editor has it; the server cleans it and makes the plain text from it. */
  html?: string;
}

const HOUR = 60 * 60_000;
const DAY = 24 * HOUR;
const MAX_DRAFT = 2_000;
const MAX_DRAFTS = 500;

export class MailReplies {
  private readonly d: MailRepliesDeps;
  /** What writing a message that is not a reply needs: a forward's start and the model's text. */
  private readonly composeDeps: MailComposeDeps;
  private readonly timers = new Map<string, () => void>();
  private readonly inflight = new Set<Promise<unknown>>();
  /** Offers waiting or being written, by account, sender and thread: the cap counts them too. */
  private readonly attempts = new Map<string, number>();
  /** One chain per sender and per draft: an offer, a send or a decision never cross another. */
  private readonly senderChains = new Map<string, Promise<unknown>>();
  private readonly draftChains = new Map<string, Promise<unknown>>();
  /** Accounts with a «Preparar borrador» being written. */
  private readonly preparing = new Set<string>();
  private readonly now: () => number;
  private readonly schedule: (fn: () => void, ms: number) => () => void;

  constructor(d: MailRepliesDeps) {
    this.d = d;
    this.now = d.now ?? Date.now;
    this.schedule = d.schedule ?? timer;
    this.composeDeps = {
      accounts: d.accounts, store: d.store, writer: d.writer, personId: d.personId,
      ...(d.authorize ? { authorize: d.authorize } : {}),
      ...(d.log ? { log: d.log } : {}),
    };
  }

  /**
   * An important message is offered: wait out the thread's burst and write one draft. A new offer in
   * the same thread resets the wait and answers the newest message; a bare thanks, no chosen model or
   * the sender's cap (drafts written plus offers waiting or being written) means no draft.
   */
  async offer(accountId: string, messageId: string): Promise<MailReplyOutcome> {
    const message = await this.d.store.message(messageId);
    if (!message) return 'no-message';
    const mark = await this.d.store.mark(messageId);
    if (mark?.data.important !== true) return 'not-important';
    // A service notice (an invoice from a no-reply) is important but nobody answers it: no
    // automatic draft, and the person can still prepare one by hand. The rules are still on the
    // message even after its category became `important`.
    const rules = storedRules(message);
    if (mark.data.category === 'auth' || mark.data.category === 'blocked' || rules.some((rule) => rule === 'auth' || rule === 'blocked')) {
      await this.settled(messageId, 'skipped');
      return 'guarded';
    }
    if (rules.some((rule) => rule === 'notice' || rule === 'service') || mark.data.manual === true) {
      await this.settled(messageId, 'skipped');
      return mark.data.manual === true ? 'manual' : 'notice';
    }
    const text = String(message.data.text ?? '');
    if (isBareThanks(text)) { await this.settled(messageId, 'skipped'); return 'thanks'; }
    const settings = this.d.accounts.reply();
    if (!settings.model) { await this.settled(messageId, 'skipped'); return 'no-model'; }
    // Automatic drafts turned off: the person prepares one by hand when they want it.
    if (settings.auto === false) { await this.settled(messageId, 'skipped'); return 'off'; }
    const from = typeof message.data.from === 'string' ? message.data.from : '';
    const thread = String(message.data.threadKey ?? messageId);
    return await this.withSender(accountId, from, async (): Promise<MailReplyOutcome> => {
      // A draft already answers this message: nothing to wait for and nothing to repeat.
      if (await this.d.drafts.forMessage(accountId, messageId)) return 'written';
      if (!(await this.reserve(accountId, from, thread, settings.perSenderPerHour))) return 'capped';
      await this.settled(messageId, 'offered');
      const key = `${accountId}\0${thread}`;
      this.timers.get(key)?.();
      this.timers.set(key, this.schedule(() => {
        this.timers.delete(key);
        const run = this.derive(accountId, messageId).catch((e: unknown) => {
          this.d.log?.(`mail reply ${accountId}: ${e instanceof Error ? e.message : String(e)}`);
          return 'failed' as const;
        });
        this.inflight.add(run);
        void run.finally(() => this.inflight.delete(run));
      }, settings.burstSeconds * 1_000));
      return 'scheduled';
    });
  }

  /**
   * What a restart redoes: the important messages of the last day with no draft and not skipped,
   * because a burst wait lives in memory and a stop loses it. The mark `replyState` keeps a message
   * from being offered twice; nothing is written for one that already has a draft.
   */
  async reoffer(): Promise<number> {
    let offered = 0;
    for (const account of this.d.accounts.accounts()) {
      const messages = await this.d.store.list(account.id, { limit: 50 });
      for (const message of messages) {
        const received = typeof message.data.receivedAt === 'number' ? message.data.receivedAt : 0;
        if (received < this.now() - DAY) continue;
        const mark = await this.d.store.mark(message.id);
        if (mark?.data.important !== true) continue;
        if (mark.data.replyState === 'drafted' || mark.data.replyState === 'skipped') continue;
        if (await this.d.drafts.forMessage(account.id, message.id)) continue;
        if (await this.offer(account.id, message.id) === 'scheduled') offered++;
      }
    }
    return offered;
  }

  /** The card's list: the pending drafts of an account (or of all), with the stale ones marked. */
  async list(account?: string): Promise<MailDraftView[]> {
    const rows = await this.d.drafts.list(account);
    const out: MailDraftView[] = [];
    for (const draft of rows) out.push(await this.view(await this.fresh(draft)));
    return out;
  }

  /**
   * The person's «Enviar»: it goes through the mailbox's gate (their own click is the `yes`). An
   * automatic draft can only be sent while its thread has not moved on; the person's own draft, or
   * one written elsewhere, says `newer` when the thread has a message newer than the one they had in
   * front of them (`seen`), unless they send it anyway. A draft written elsewhere with attachments or
   * a Bcc is not sent from here (`elsewhere`): it would go without them. Two clicks, or a crash and a click, never send twice: the draft passes
   * through `sending`, written before SMTP, and the calls of one draft are serialized.
   */
  async send(id: string, edited?: string, o: { main?: boolean; seen?: string; anyway?: boolean; html?: string } = {}): Promise<MailReplySent> {
    // The person may have edited it: what goes out is that text (and its HTML), and the draft keeps it.
    const outgoing = edited === undefined ? null : outgoingBody({ html: o.html ?? '', text: edited });
    const body = outgoing ? cleanReply(outgoing.text) : undefined;
    return await this.withDraft(id, async () => {
      let draft = await this.d.drafts.get(id);
      if (!draft) throw new MailReplyError('not-found');
      if (draft.state !== 'pending') throw new MailReplyError(draft.state === 'stale' ? 'stale' : 'not-pending');
      draft = await this.fresh(draft);
      if (draft.state !== 'pending') throw new MailReplyError(draft.state === 'stale' ? 'stale' : 'not-pending');
      const account = this.d.accounts.account(draft.account);
      if (!account) throw new MailReplyError('no-account');
      const source = draft.message ? await this.d.store.message(draft.message) : null;
      if (draft.by === 'auto') {
        // The recipient is the one stored with the draft, never one computed now; and its source row
        // has to be there (no row, no reply: the thread may be another one).
        const newest = source && draft.to ? await this.d.store.newestInThread(draft.account, draft.thread) : null;
        if (!source || !draft.to || (newest && newest.id !== draft.message)) { await this.d.drafts.setState(id, 'stale'); this.changed(id); throw new MailReplyError('stale'); }
      } else {
        if (sentElsewhere(draft)) throw new MailReplyError('elsewhere');
        if (!draft.toAll.length && !draft.cc.length && !draft.bcc.length) throw new MailReplyError('no-recipient');
        if (source && o.seen && !o.anyway) {
          const newest = await this.d.store.newestInThread(draft.account, String(source.data.threadKey ?? draft.message));
          if (newest && newest.id !== o.seen) throw new MailReplyError('newer');
        }
      }
      const editedHtml = outgoing?.html ?? '';
      if (body !== undefined && (body !== draft.text || editedHtml !== draft.html)) draft = (await this.d.drafts.setText(id, body, editedHtml)) ?? draft;
      if (!draft.text.trim()) throw new MailReplyError('empty');
      const message = await this.messageOf(draft, account, source, o.main === true);
      const sending = await this.d.drafts.setState(id, 'sending');
      if (!sending || sending.state !== 'sending') throw new MailReplyError('not-found');
      this.changed(id);
      let sent: MailSent;
      try {
        sent = await this.d.send(draft.account, message, { kind: 'person', id: this.d.personId });
      } catch (e) {
        const code = (e as { code?: unknown } | null)?.code;
        // If the server may have taken it, it is not offered again; a known failure can be retried.
        await this.d.drafts.setState(id, code === 'unknown' ? 'unknown' : 'pending').catch(() => {});
        this.changed(id);
        throw e;
      }
      const updated = await this.d.drafts.setState(id, 'sent', { sentAt: this.now(), sentMessageId: sent.messageId })
        .catch(async () => { await this.d.drafts.setState(id, 'unknown').catch(() => {}); return null; });
      this.changed(id);
      if (!updated) throw new MailReplyError('failed');
      const view = await this.view(updated);
      // It went out: its files are no longer a draft's, and their bytes go.
      if (this.d.attachments) void this.d.attachments.removeDraft(id).catch((e: unknown) => this.d.log?.(`mail attachment sent: ${e instanceof Error ? e.message : String(e)}`));
      return { draft: view, sent };
    });
  }

  /** The message of a stored draft, for the account's Drafts folder. */
  async messageFor(draft: MailDraftRecord): Promise<MailSendMessage> {
    const message = await messageForDraft(this.composeDeps, draft);
    return await this.withFiles(draft, message);
  }

  /** The message of a stored draft, with its files read from the registry when it has any. */
  private async messageOf(draft: MailDraftRecord, account: MailAccountView, source: StoreRecord | null, main = false): Promise<MailSendMessage> {
    return await this.withFiles(draft, messageOfDraft(draft, account, source, main));
  }

  private async withFiles(draft: MailDraftRecord, message: MailSendMessage): Promise<MailSendMessage> {
    if (!draft.files.length) return message;
    if (!this.d.attachments) throw new MailAttachmentError('no-store');
    return { ...message, attachments: await this.d.attachments.parts(draft.account, draft.files) };
  }

  /**
   * The person's draft as they write it: a new one under the editor's `key` (a repeated key changes
   * the same draft), a reply to `message` or a new message from `account`; or the draft `id` they
   * reopened. Saving is the mailbox's `add` (a new one) or `change`; right after, it goes to the
   * account's Drafts folder. Nothing is sent.
   */
  async save(input: MailDraftInput, actor: Actor): Promise<MailDraftView> {
    const outgoing = outgoingBody({ html: input.html, text: input.text });
    const text = cleanReply(outgoing.text, { empty: true });
    const recipients = (list: string[] | undefined): MailAddress[] | undefined => list?.map((value) => {
      try { return { name: null, address: mailbox(value) }; } catch { throw new MailReplyError('bad-recipient'); }
    });
    const to = recipients(input.to);
    const fields = {
      text, html: outgoing.html, savedAt: this.now(), sync: 'pending' as const,
      ...(to ? { toAll: to, to: to[0]?.address ?? '', toName: null } : {}),
      ...(input.cc ? { cc: recipients(input.cc)! } : {}),
      ...(input.bcc ? { bcc: recipients(input.bcc)! } : {}),
      ...(input.subject !== undefined ? { subject: cleanSubject(input.subject) } : {}),
    };
    return await this.withDraft(input.id ?? `key:${input.key ?? ''}`, async () => {
      const found = input.id ? await this.d.drafts.get(input.id) : input.key ? await this.d.drafts.byKey(input.key) : null;
      if (input.id && !found) throw new MailReplyError('not-found');
      if (found) {
        if (found.state !== 'pending') throw new MailReplyError('not-pending');
        // Written elsewhere with attachments: Battuta has no copy of them, so a version saved from
        // here would replace the person's draft with one without them.
        if (found.attachments) throw new MailReplyError('elsewhere');
        const account = this.d.accounts.account(found.account);
        if (!account) throw new MailReplyError('no-account');
        this.d.authorize?.(account, actor, 'change');
        const ids = input.attachments === undefined ? found.files : input.attachments;
        await this.checkFiles(account.id, ids, text);
        if (this.d.attachments && ids.length) await this.d.attachments.claim(found.id, account.id, ids);
        // The address it goes out from is the person's, among the account's own: a new message
        // changes it; a reply's follows the message it answers, never the editor.
        const chosen = found.kind === 'new' ? senderFrom(account, input.from) : undefined;
        const updated = await this.d.drafts.update(found.id, {
          ...fields, ...(chosen ? { from: chosen, fromName: null } : {}), edited: true, ...(input.attachments !== undefined ? { files: ids } : {}),
        });
        if (!updated) throw new MailReplyError('not-found');
        // A file the editor no longer holds goes, with its bytes: it was dropped, not kept aside.
        const dropped = found.files.filter((id) => !ids.includes(id));
        if (dropped.length && this.d.attachments) await this.d.attachments.removeFromDraft(found.id, account.id, dropped).catch(() => {});
        this.changed(found.id);
        return await this.view(updated);
      }
      const source = input.message ? await this.d.store.message(input.message) : null;
      if (input.message && !source) throw new MailReplyError('not-found');
      const account = this.d.accounts.account(source ? String(source.data.account ?? '') : input.account ?? '');
      if (!account) throw new MailReplyError('no-account');
      this.d.authorize?.(account, actor, 'add');
      // A new message needs an address to go out from; a reply takes the one the mail came to.
      const chosen = source ? '' : senderFrom(account, input.from) ?? account.address;
      const answer = source ? recipientOf(source) : null;
      const id = randomUUID();
      const ids = input.attachments ?? [];
      await this.checkFiles(account.id, ids, text);
      if (this.d.attachments && ids.length) await this.d.attachments.claim(id, account.id, ids);
      const draft = await this.d.drafts.insert({
        id,
        account: account.id,
        message: source?.id ?? '',
        thread: source ? String(source.data.threadKey ?? source.id) : '',
        from: source ? (typeof source.data.from === 'string' ? source.data.from : '') : chosen,
        fromName: typeof source?.data.fromName === 'string' ? source.data.fromName : null,
        to: answer?.address ?? '', toName: answer?.name ?? null,
        replyToDiffers: !!source && !!answer && replyToDiffers(source, answer),
        subject: source ? replySubject(String(source.data.subject ?? '')) : '',
        state: 'pending', createdAt: this.now(), kind: source ? 'reply' : 'new', by: 'person',
        ...(input.key ? { key: input.key } : {}),
        ...(answer ? { toAll: [answer] } : { toAll: [] }),
        files: ids,
        ...fields,
      });
      this.changed(draft.id);
      return await this.view(draft);
    });
  }

  /**
   * The files a save names must be this account's, free for this draft, and fit the message with the
   * text as it is now; a message over the cap is refused before anything is written.
   */
  private async checkFiles(account: string, ids: string[], text: string): Promise<MailAttachmentRef[]> {
    if (!ids.length) return [];
    if (!this.d.attachments) throw new MailAttachmentError('no-store');
    const refs = await this.d.attachments.refs(account, ids);
    const limit = this.d.attachmentLimit?.(account) ?? MAIL_DEFAULT_MESSAGE_BYTES;
    const total = messageBytesWith(refs, Buffer.byteLength(text, 'utf8'), 0);
    if (total > limit) throw new MailAttachmentError('too-big', limit, total - limit);
    return refs;
  }

  /** «Descartar»: the person drops a draft; it leaves the account's Drafts folder too. Nothing is sent. */
  async discard(id: string): Promise<MailDraftView> {
    return await this.withDraft(id, async () => {
      const draft = await this.d.drafts.get(id);
      if (!draft) throw new MailReplyError('not-found');
      if (draft.state !== 'pending' && draft.state !== 'stale' && draft.state !== 'unknown') throw new MailReplyError('not-pending');
      const updated = await this.d.drafts.setState(id, 'discarded');
      if (!updated) throw new MailReplyError('not-found');
      this.changed(id);
      const view = await this.view(updated);
      // Dropped by the person: its files go with it.
      if (this.d.attachments) void this.d.attachments.removeDraft(id).catch((e: unknown) => this.d.log?.(`mail attachment discard: ${e instanceof Error ? e.message : String(e)}`));
      return view;
    });
  }

  /**
   * Who a reply to this message goes to and from, for the editor before anything is written;
   * `previous` when a reply to it already went out —a draft or one of the older replies by hand—,
   * so a second one is a choice, not a slip.
   */
  async recipient(messageId: string): Promise<MailReplyStart> {
    const source = await this.d.store.message(messageId);
    if (!source) throw new MailReplyError('not-found');
    const account = this.d.accounts.account(String(source.data.account ?? ''));
    if (!account) throw new MailReplyError('no-account');
    const to = recipientOf(source);
    if (!to) throw new MailReplyError('no-recipient');
    // Any reply the person already sent to this message counts: a draft that went out, or one from
    // before the drafts were replies too.
    const last = await this.d.drafts.sentReplyFor(messageId);
    return {
      to, replyToDiffers: replyToDiffers(source, to), subject: replySubject(String(source.data.subject ?? '')),
      account: account.id, from: replyFromOf(account, source), accountAddress: account.address,
      ...(last ? { previous: 'sent' as const } : {}),
    };
  }

  /** Who a reply to all goes to, and from whom, for the editor before anything is written. */
  replyAll(messageId: string): Promise<MailReplyStart & { cc: MailAddress[] }> {
    return replyAllStart(this.composeDeps, messageId, (id) => this.recipient(id));
  }

  /** «Reenviar»: what the window starts from (compose.ts); the person's `see` is asked there. */
  forward(messageId: string): Promise<MailForwardStart> {
    return forwardStart(this.composeDeps, messageId);
  }

  /** «✦ Preparar borrador» on a new message: the model's text for the editor only. */
  prepareNew(accountId: string, instruction: string, o: { to?: string[]; subject?: string; message?: string } = {}): Promise<{ text: string }> {
    return prepareNewMessage(this.composeDeps, this.preparing, accountId, instruction, o);
  }

  /** «Lo contesto yo»: the person answered it elsewhere; the draft is kept as a record, not sent. */
  async take(id: string): Promise<MailDraftView> {
    return await this.decide(id, 'taken');
  }

  /** «Ignorar»: no answer; nothing goes out. */
  async ignore(id: string): Promise<MailDraftView> {
    return await this.decide(id, 'ignored');
  }

  /** Stops the timers and waits for the drafts being written: a shutdown leaves nothing half done. */
  async stop(): Promise<void> {
    for (const cancel of this.timers.values()) cancel();
    this.timers.clear();
    await Promise.allSettled([...this.inflight]);
  }

  private async decide(id: string, state: 'taken' | 'ignored'): Promise<MailDraftView> {
    return await this.withDraft(id, async () => {
      const draft = await this.d.drafts.get(id);
      if (!draft) throw new MailReplyError('not-found');
      if (draft.by !== 'auto') throw new MailReplyError('not-auto');
      if (draft.state !== 'pending' && draft.state !== 'stale') throw new MailReplyError('not-pending');
      const updated = await this.d.drafts.setState(id, state);
      if (!updated) throw new MailReplyError('not-found');
      this.changed(id);
      const view = await this.view(updated);
      // Taken or ignored: the draft is decided, and its files go.
      if (this.d.attachments) void this.d.attachments.removeDraft(id).catch((e: unknown) => this.d.log?.(`mail attachment ${state}: ${e instanceof Error ? e.message : String(e)}`));
      return view;
    });
  }

  /** Writes the draft, once the burst is over and the message is still the newest of its thread. */
  private async derive(accountId: string, messageId: string): Promise<MailReplyOutcome> {
    const message = await this.d.store.message(messageId);
    if (!message) return 'no-message';
    const settings = this.d.accounts.reply();
    if (!settings.model) { await this.settled(messageId, 'skipped'); return 'no-model'; }
    const text = String(message.data.text ?? '');
    if (isBareThanks(text)) { await this.settled(messageId, 'skipped'); return 'thanks'; }
    const thread = String(message.data.threadKey ?? messageId);
    const newest = await this.d.store.newestInThread(accountId, thread);
    if (newest && newest.id !== messageId) return 'superseded';
    const from = typeof message.data.from === 'string' ? message.data.from : '';
    const account = this.d.accounts.account(accountId);
    if (!account) return 'no-account';
    const to = recipientOf(message);
    if (!to) { await this.settled(messageId, 'skipped'); return 'failed'; }
    const made = await this.d.writer.write({
      source: sourceOf(message, text),
      instructions: instructionsFor(settings.instructions),
      model: settings.model,
      maxTokens: settings.maxTokens,
      maxChars: MAX_DRAFT,
    });
    const draftText = made.text.trim();
    if (!draftText) { await this.settled(messageId, 'skipped'); return 'failed'; }
    // The model wrote no signature (it is told not to); Battuta puts the person's own below it.
    const signature = signatureOf(account, replyFromOf(account, message));
    const signatureText = signature ? htmlToPlainText(signature) : '';
    const stale = await this.d.drafts.staleThread(accountId, thread);
    for (const id of stale) this.changed(id);
    const draft = await this.d.drafts.insert({
      account: accountId,
      message: messageId,
      thread,
      from,
      fromName: typeof message.data.fromName === 'string' ? message.data.fromName : null,
      to: to.address,
      toName: to.name,
      replyToDiffers: replyToDiffers(message, to),
      subject: String(message.data.subject ?? ''),
      text: signatureText ? `${draftText}\n\n${signatureText}` : draftText,
      html: signature ? `${plainTextToHtml(draftText)}${signature}` : '',
      state: 'pending',
      createdAt: this.now(),
    });
    await this.settled(messageId, 'drafted');
    this.attempts.delete(`${accountId}\0${from}\0${thread}`);
    this.changed(draft.id);
    await this.d.drafts.trim(accountId, MAX_DRAFTS).catch(() => {});
    return 'written';
  }

  /** A pending draft whose thread has a newer message is stale; the card and the send both see it. */
  private async fresh(draft: MailDraftRecord): Promise<MailDraftRecord> {
    if (draft.state !== 'pending' || draft.by !== 'auto') return draft;
    const newest = await this.d.store.newestInThread(draft.account, draft.thread);
    if (!newest || newest.id === draft.message) return draft;
    const stale = await this.d.drafts.setState(draft.id, 'stale');
    if (stale) this.changed(draft.id);
    return stale ?? draft;
  }

  /** A draft changed (offered, sending, sent, taken, ignored or stale): the card reads it again. */
  private changed(id: string): void {
    this.d.publish?.('mail-draft', { id });
    this.d.follow?.(id);
  }

  /** An offer is one attempt per thread and hour: the cap counts the ones still waiting. */
  private async reserve(account: string, from: string, thread: string, cap: number): Promise<boolean> {
    const now = this.now();
    const key = `${account}\0${from}\0${thread}`;
    const prior = this.attempts.get(key);
    if (prior !== undefined && prior > now - HOUR) return true;
    let waiting = 0;
    for (const [k, at] of this.attempts) if (k.startsWith(`${account}\0${from}\0`) && at > now - HOUR) waiting++;
    const drafts = await this.d.drafts.countBy(account, ['auto'], now - HOUR, from);
    if (drafts + waiting >= cap) return false;
    this.attempts.set(key, now);
    return true;
  }

  private withSender<T>(account: string, from: string, fn: () => Promise<T>): Promise<T> {
    const key = `${account}\0${from}`;
    const prev = this.senderChains.get(key) ?? Promise.resolve();
    const run = prev.then(fn, fn);
    const tail = run.catch(() => {});
    this.senderChains.set(key, tail);
    void tail.finally(() => { if (this.senderChains.get(key) === tail) this.senderChains.delete(key); });
    return run;
  }

  private withDraft<T>(id: string, fn: () => Promise<T>): Promise<T> {
    const prev = this.draftChains.get(id) ?? Promise.resolve();
    const run = prev.then(fn, fn);
    const tail = run.catch(() => {});
    this.draftChains.set(id, tail);
    void tail.finally(() => { if (this.draftChains.get(id) === tail) this.draftChains.delete(id); });
    return run;
  }

  private async settled(messageId: string, state: 'offered' | 'drafted' | 'skipped'): Promise<void> {
    try { await this.d.store.setReplyState(messageId, state); } catch { /* the mark is best effort */ }
  }

  /** A draft as the screens read it. */
  async view(draft: MailDraftRecord): Promise<MailDraftView> {
    let accountName = draft.account;
    let accountAddress = '';
    let from = '';
    try {
      const account = this.d.accounts.account(draft.account);
      if (account) {
        accountName = account.name;
        accountAddress = account.address;
        const source = draft.message ? await this.d.store.message(draft.message).catch(() => null) : null;
        from = draft.kind === 'new' && draft.from ? draft.from : replyFromOf(account, source);
      }
    } catch { /* not loaded: the id, and no address to name */ }
    return {
      id: draft.id,
      account: draft.account,
      accountName,
      kind: draft.kind,
      by: draft.by, byName: draft.byName,
      message: draft.message,
      from: draft.from ? { name: draft.fromName, address: draft.from } : null,
      to: draft.to ? { name: draft.toName, address: draft.to } : null,
      replyToDiffers: draft.replyToDiffers,
      replyFrom: from || accountAddress,
      accountAddress,
      toAll: draft.toAll,
      cc: draft.cc,
      bcc: draft.bcc,
      subject: draft.subject,
      text: draft.text,
      html: draft.html ? sanitizeOutgoingHtml(draft.html) : '',
      state: draft.state as MailDraftState,
      createdAt: draft.createdAt,
      savedAt: draft.savedAt,
      saved: draft.sync ?? 'saved',
      files: this.d.attachments ? await this.d.attachments.viewRefs(draft.account, draft.files).catch(() => []) : [],
      elsewhere: sentElsewhere(draft),
    };
  }
}

/**
 * A draft with attachments, or written in another program with a Bcc: shown and finished in that
 * program (its Bcc stays in the account's copy). A Bcc set in Battuta is sent from here.
 */
function sentElsewhere(draft: MailDraftRecord): boolean {
  return draft.attachments || (draft.by === 'account' && draft.bcc.length > 0);
}

/** The quiet wait of a thread: fifteen seconds unless the settings say otherwise. */
function timer(fn: () => void, ms: number): () => void {
  const t = setTimeout(fn, ms);
  t.unref?.();
  return () => clearTimeout(t);
}

