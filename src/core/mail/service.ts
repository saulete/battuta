import type { Actor } from '../access.ts';
import type { MailLegacyView, MailRelocateFrom, MailRelocateTarget, MailRelocateView, MailCheckNowView, MailCheckView, MailComposeDraft, MailDraftsList, MailDraftView, MailForwardStart, MailHostProvider, MailInboxFilter, MailInboxView, MailMoveLabel, MailMoveView, MailReplyStart, MailSearchPage, MailSearchView, MailServerView, MailSettingsView, MailSummaryView, MailThreadView, MailToImapView, MailAddress, MailTagMode, MailTagView } from '../../shared/mail.ts';
import { MailAccess } from './access.ts';
import { attachmentLimit, createAttachmentFiles, readReceivedAttachment, sweepAttachments, uploadAttachment, type MailReceivedAttachment } from './service/attachments.ts';
import { MailAccounts } from './accounts.ts';
import { MailActionError, MailActions } from './actions.ts';
import { MailSentStore } from './sent.ts';
import { MailDrafts } from './drafts.ts';
import { MailReplies, shortQuestionWriter, type MailDraftInput, type MailReplyOutcome, type MailReplySent } from './reply.ts';
import { MailAccountDrafts } from './account-drafts/index.ts';
import { parseMail } from './mime.ts';
import type { MailApproval, MailSendMessage, MailSent } from './send.ts';
import { MailSettingsError, type MailAccountDraft, type MailAccountView, type MailServer } from './settings.ts';
import { imapProposal, passToImap } from './pop-to-imap.ts';
import { ownAddresses } from './rules.ts';
import { MailStore } from './store.ts';
import { MailSync, type MailSyncStatus } from './sync.ts';
import type { MailBodies } from './bodies.ts';
import { MailClassifier, type MailClassifyResult } from './classify.ts';
import { MailImports, type MailImportStatus } from './import.ts';
import { MailMoves, MailMoveError } from './moves.ts';
import { MailOAuth } from './oauth.ts';
import { MailNotices, type MailNoticeItem } from './notices.ts';
import { MailSummaries } from './summary.ts';
import type { MailIo, MailServiceDeps, MailServiceState, MailSettingsPatch } from './service/deps.ts';
import { mailBody, mailInbox, mailThread, markMail, markThread, type MailFlagMarker, type MailMarkChange } from './service/inbox.ts';
import { hasWritten, knownRules, writtenAddresses } from './service/known.ts';
import { mailSettings, saveMailSettings } from './service/settings-view.ts';
import { capTrim, folderExists, openBodies } from './service/folders.ts';
import { MailClassification, backfillPreconnect } from './service/classification.ts';
import { MailWatches } from './service/watches.ts';
import { MailAccountAdmin, MailAccountDoor } from './service/account-admin.ts';
import { adminConsentUrl, finishSignIn, pendingSignIn, refusedSignIn, signIn, signOut } from './service/sign-in.ts';
import { MailSending } from './service/sending.ts';
import { mailDiscardDraft, mailForward, mailIgnoreDraft, mailPrepareCompose, mailReplyAll, mailReplyRecipient, mailSaveDraft, mailSendDraft, mailTakeDraft } from './service/compose.ts';import { MailAgentDrafts, type MailDraftAuthor, type MailDraftOrder } from './service/agent-drafts.ts';
import { moveCommitted } from './service/message-actions.ts';
import { MailRelocations } from './relocate/index.ts';
import { MailFlagWriter, markFlags } from './service/flags.ts';
import { summarizeThread } from './service/summary.ts';
import { MailSearches, localSearch, searchAccounts, olderInFolder } from './search/index.ts';
import { MailTags, MailTagError, MailTagsStore, MailTagWriter } from './tags/index.ts';
import { MailActionRefused } from './action-list/index.ts';
import { createMailFilters, filterHooks, MailFiltersService } from './service/filters.ts';
import { MailRoutineSend } from './routine-send/index.ts';

export type { MailIo, MailServiceDeps, MailServiceState, MailSettingsPatch } from './service/deps.ts';

export class MailService extends MailAccountDoor {
  readonly accounts: MailAccounts;
  private readonly oauth: MailOAuth;
  private readonly d: MailServiceDeps;
  private started = false;
  private generation = 0;
  private problem: 'version' | 'unreadable' | null = null;
  private readonly store: MailStore | null;
  private sync: MailSync | null = null;
  private classifier: MailClassifier | null = null;
  /** The bodies over the person's days, fetched when a thread is opened (bodies.ts). */
  private bodies: MailBodies | null = null;
  /** The pass in flight, its timer and its abort (service/classification.ts). */
  private readonly classification: MailClassification;
  private imports: MailImports | null = null;
  /** Each account's IMAP watch, and the checks in flight (service/watches.ts). */
  private readonly watches: MailWatches;
  /** Checking and editing accounts (service/account-admin.ts); its door is inherited. */
  protected readonly admin: MailAccountAdmin;
  /** The one piece that sends, with the sender only it holds (service/sending.ts). */
  private readonly sending: MailSending;
  /** The drafts sessions and flows leave (service/agent-drafts.ts): no sender in reach. */
  private readonly agentDrafts: MailAgentDrafts;
  private storeProblem = false;
  /** The data store and the pieces that need it were opened: only when an account exists. */
  private prepared = false;
  private opening: Promise<void> | null = null;
  private chain: Promise<unknown> = Promise.resolve();
  private readonly access: MailAccess | null;
  private readonly actions: MailActions;
  private readonly draftStore: MailDrafts | null;
  /** The files uploaded for a message, and the rows that say whose they are. */
  private readonly attachmentFiles: ReturnType<typeof createAttachmentFiles>;
  /** The daily sweep of files no open draft keeps. */
  private attachmentsTimer: NodeJS.Timeout | null = null;
  private readonly sentStore: MailSentStore | null;
  private replies: MailReplies | null = null;
  /** New-mail notices, gathered per account while the store is open (notices.ts). */
  private notices: MailNotices | null = null;
  /** «Resumir el hilo», with the reply model (summary.ts). */
  private summaries: MailSummaries | null = null;
  /** The drafts in the account's Drafts folder (account-drafts/); set when the store opens. */
  private accountDrafts: MailAccountDrafts | null = null;
  /** Manual moves waiting for their undo window; memory only, like the reply burst. */
  private moves: MailMoves | null = null;
  /** «Buscar también en la cuenta» and «Cargar más»: one at a time per account, cancellable. */
  private readonly searches = new MailSearches();
  /** Sends the person's read and star to the account (service/flags.ts); set when the store opens. */
  private flagWriter: MailFlagWriter | null = null;
  /** Archive, trash and «Mover a» in the account, with their undo (relocate/); set when the store opens. */
  private relocations: MailRelocations | null = null;
  /** The person's own tags and their store (tags/); set when the store opens. */
  private readonly tagsStore: MailTagsStore | null;
  private readonly tags: MailTags | null;
  private tagWriter: MailTagWriter | null = null;
  /** The action list and the person's filters, behind their door (service/filters.ts). */
  readonly filtersApi: MailFiltersService;
  /** A routine's send without the person's click, and its rows of «Te toca» (routine-send/). */
  readonly routineSend: MailRoutineSend;
  /**
   * The one door the pieces under service/ get to this service. Everything goes through a getter or
   * a function, read when it is used: built as a field, before the constructor assigns anything.
   */
  private readonly io: MailIo = ((m: MailService): MailIo => ({
    get d() { return m.d; },
    get accounts() { return m.accounts; },
    get oauth() { return m.oauth; },
    get actions() { return m.actions; },
    get store() { return m.store; },
    get sentStore() { return m.sentStore; },
    get draftStore() { return m.draftStore; },
    get attachments() { return m.attachmentFiles; },
    sending: () => m.sending,
    attachmentLimit: (account) => m.attachmentLimit(account),
    get access() { return m.access; },
    get summaries() { return m.summaries; },
    get bodies() { return m.bodies; },
    started: () => m.started,
    prepared: () => m.prepared,
    sync: () => m.sync,
    flags: () => m.flagWriter,
    tags: () => m.tags,
    serial: (fn) => m.serial(fn),
    ensureStore: () => m.ensureStore(),
    accountLine: (id) => m.watches.accountLine(id),
    classifyError: () => m.classifyError(),
  }))(this);

  constructor(d: MailServiceDeps) {
    super();
    this.d = d;
    this.oauth = new MailOAuth({
      secrets: d.secrets,
      redirectUrl: d.redirectUrl ?? (() => 'http://localhost/api/connectors/callback'),
      ...(d.oauthAuthority ? { authority: d.oauthAuthority, allowLocal: true } : {}),
      ...(d.oauthFetch ? { fetch: d.oauthFetch } : {}),
      ...(d.now ? { now: d.now } : {}),
    });
    this.accounts = new MailAccounts({ home: d.home, secrets: d.secrets, principalId: d.principalId, oauth: this.oauth, ...(d.presets ? { presets: d.presets } : {}), ...(d.reach ? { reach: d.reach } : {}), ...(d.now ? { now: d.now } : {}) });
    this.access = d.access ? new MailAccess(d.access, d.principalId, d.routineSteps) : null;
    this.actions = new MailActions({ accounts: this.accounts, ...(this.access ? { access: this.access } : {}) });
    this.attachmentFiles = createAttachmentFiles({ store: d.store, attachments: d.attachments, person: { id: d.principalId, name: d.principalName ?? d.principalId }, ...(d.now ? { now: d.now } : {}) });
    this.draftStore = d.store ? new MailDrafts({
      store: d.store, person: { id: d.principalId, name: d.principalName ?? d.principalId }, ...(d.now ? { now: d.now } : {}),
      // A decided draft a trim takes out leaves no files behind.
      onRemove: async (rows) => {
        for (const row of rows) {
          await this.attachmentFiles?.removeDraft(row.id).catch((e: unknown) => this.d.log?.(`mail attachment trim: ${e instanceof Error ? e.message : String(e)}`));
        }
      },
    }) : null;
    this.sentStore = d.store ? new MailSentStore({ store: d.store, person: { id: d.principalId, name: d.principalName ?? d.principalId } }) : null;
    this.tagsStore = d.store ? new MailTagsStore({ store: d.store, person: { id: d.principalId, name: d.principalName ?? d.principalId }, ...(d.now ? { now: d.now } : {}) }) : null;
    this.tags = this.tagsStore ? new MailTags({
      store: this.tagsStore,
      mail: () => this.store,
      accounts: this.accounts,
      actions: this.actions,
      personId: d.principalId,
      publish: (type, data) => d.publish?.(type, data),
      ...(d.log ? { log: d.log } : {}),
      ...(d.now ? { now: d.now } : {}),
    }) : null;
    this.store = d.store ? new MailStore({
      store: d.store,
      person: { id: d.principalId, name: d.principalName ?? d.principalId },
      // The rule of «propio» for reply stability: a message from the account itself is never the
      // newest of its thread, even when it arrived as received.
      ownAddresses: (id) => {
        const account = this.accounts.account(id);
        return account ? [...ownAddresses(account)] : [];
      },
      // A reply draft still in play answers a message: the cap never trims that row.
      draftMessages: (ids) => this.draftStore?.isOpen() ? this.draftStore.openMessages(ids) : Promise.resolve(new Set<string>()),
      // A tag still waiting for the account protects its message; a trimmed one takes its taggings.
      tagMessages: (ids) => this.tags?.isOpen() ? this.tags.pendingMessages(ids) : Promise.resolve(new Set<string>()),
      tagDroppedMessages: (ids) => this.tags?.isOpen() ? this.tags.dropped(ids) : Promise.resolve(),
      ...(d.now ? { now: d.now } : {}),
    }) : null;
    this.filtersApi = createMailFilters({
      store: () => this.store,
      accounts: this.accounts,
      tags: () => this.tags,
      relocations: () => this.relocations,
      flags: (ids, change, actor) => this.flagWriter ? markFlags(this.io, this.flagWriter, ids, change, actor) : Promise.reject(new MailActionRefused('disabled')),
      exclusive: (account, work) => this.flagWriter ? this.flagWriter.exclusive(account, work) : work(),
      ...(this.access ? { decide: (account, actor, action) => this.access!.check(account, actor, action) } : {}),
      personId: d.principalId,
      publish: (type, data) => d.publish?.(type, data),
      started: () => this.started,
      ensureStore: () => this.ensureStore(),
      ...(d.now ? { now: d.now } : {}),
      ...(d.log ? { log: d.log } : {}),
    });
    this.classification = new MailClassification(this.io, { classifier: () => this.classifier });
    this.watches = new MailWatches(this.io, { startClassification: () => this.classification.startClassification() });
    this.admin = new MailAccountAdmin(this.io, this.watches, { imports: () => this.imports, openStore: () => this.openStore() });
    this.sending = new MailSending(this.io, {
      accounts: this.accounts, principalId: d.principalId, appendSent: (id, raw, messageId) => this.actions.appendSent(id, raw, messageId),
      ...(this.access ? { gate: this.access } : {}), ...(d.audit ? { audit: d.audit } : {}), ...(d.now ? { now: d.now } : {}),
      ...(d.maxMessageBytes !== undefined ? { maxMessageBytes: d.maxMessageBytes } : {}),
    });
    this.agentDrafts = new MailAgentDrafts(this.io, {
      ...(this.access ? { decide: (account, actor) => this.access!.check(account, actor, 'change') } : {}),
      written: (id) => { void this.accountDrafts?.push(id); this.d.publishDraft?.('mail-draft', { id }); },
    });
    this.routineSend = new MailRoutineSend(this.io, {
      access: this.access, drafts: this.agentDrafts, exclusive: (account, work) => this.flagWriter ? this.flagWriter.exclusive(account, work) : work(), changed: () => d.publish?.('mail-routine-asks', {}),
    });
  }

  on(): boolean { return this.d.moduleOn(); }
  running(): boolean { return this.started; }

  /** A broken or newer file leaves this as the reason: starting Battuta never depends on it. */
  state(): MailServiceState { return this.started ? 'on' : this.problem ?? 'off'; }

  /** The data store was not available: the accounts are read but nothing is synced or kept. */
  noStore(): boolean { return this.storeProblem; }

  /** The sync state of one account for its screen: waiting, syncing, or a password to fix. */
  syncStatus(id: string): MailSyncStatus | null { return this.sync?.status(id) ?? null; }

  /** The last classification failure, for the screen. */
  classifyError(): string | null { return this.classifier?.error() ?? null; }

  // The classification and the mail of before connecting (service/classification.ts).
  classifyNow(): Promise<MailClassifyResult | null> { return this.classification.classifyNow(); }
  backfillPreconnect(): Promise<number> { return backfillPreconnect(this.io); }
  classifyPrevious(): Promise<{ queued: number }> { return this.classification.classifyPrevious(); }
  retryReview(): Promise<{ queued: number }> { return this.classification.retryReview(); }

  /** Starts the separate old-mail import; the person starts it, an assistant cannot. */
  startImport(accountId: string, folder?: string, restart = false): MailImportStatus {
    if (!this.started || !this.imports) throw new Error('mail: the import needs the module on and a store');
    return this.imports.start(accountId, folder, restart);
  }

  stopImport(accountId: string, folder?: string): void { this.imports?.stop(accountId, folder); }

  importStatus(accountId: string, folder?: string): MailImportStatus | null {
    return this.imports?.status(accountId, folder) ?? null;
  }

  // Checking an account, where an address's mail lives, and adding, editing and removing one (service/account-admin.ts).
  checkAccount(draft: MailAccountDraft, password?: string, id?: string): Promise<MailCheckView> { return this.admin.checkAccount(draft, password, id); }
  providerOf(address: string): Promise<{ provider: MailHostProvider; mx: string } | null> { return this.admin.providerOf(address); }
  addAccount(draft: MailAccountDraft, password?: string, clientSecret?: string): Promise<MailAccountView> { return this.admin.addAccount(draft, password, clientSecret); }
  editAccount(id: string, patch: Partial<MailAccountDraft>, password?: string, clientSecret?: string): Promise<MailAccountView> { return this.admin.editAccount(id, patch, password, clientSecret); }

  // «Pasar a IMAP» for an account an earlier version read by POP (pop-to-imap.ts).
  imapProposal(id: string): Promise<MailServerView> { return imapProposal(this.io, id); }
  passToImap(id: string, choice: { imap?: MailServer; password?: string } = {}): Promise<MailToImapView> {
    return passToImap(this.io, this.watches, (keys, run) => this.admin.gated(keys, run), id, choice);
  }

  // The accounts' watches, «Reintentar» and «Comprobar» (service/watches.ts).
  retryAccount(id: string): Promise<void> { return this.watches.retryAccount(id); }
  checkNowAccount(accountId: string): Promise<MailCheckNowView> { return this.watches.checkNowAccount(accountId); }
  checkAllNow(): Promise<MailCheckNowView[]> { return this.watches.checkAllNow(); }
  restartWatches(): Promise<void> { return this.watches.restartWatches(); }

  // The free rules' facts (service/known.ts).
  writtenAddresses(accountId: string): Promise<string[]> { return writtenAddresses(this.io, accountId); }
  hasWritten(accountId: string, address: string): Promise<boolean> { return hasWritten(this.io, accountId, address); }

  /** The «gente a la que he escrito» switch, on unless the person turned it off. */
  writtenOn(): boolean { return this.accounts.writtenOn(); }

  // Reading: a body, Ajustes › Correo, the inbox, a thread and its marks (service/inbox.ts, service/settings-view.ts).
  // Read and the star are the person's own click (the page), and go to the account too (service/flags.ts).
  mailBody(id: string): Promise<{ html: string | null; text: string } | null> { return mailBody(this.io, id); }
  mailSettings(): Promise<MailSettingsView> { return mailSettings(this.io, this.state()); }
  /** Saves Ajustes › Correo; a lower per-folder cap drops what is over it from Battuta, not the account. */
  async saveMailSettings(patch: MailSettingsPatch): Promise<void> {
    await saveMailSettings(this.io, patch);
    await capTrim(this.io, patch.limits?.perFolder);
  }
  mailInbox(filter: MailInboxFilter, accountId?: string, limit = 60, offset = 0, folder?: string, tag?: string): Promise<MailInboxView> { return mailInbox(this.io, filter, accountId, limit, offset, folder, tag); }
  /** «Buscar»: the first step, in what Battuta already has, in the view the person is looking at. */
  async mailSearch(query: string, filter: MailInboxFilter, accountId?: string, folder?: string): Promise<MailSearchView> {
    await this.ensureStore();
    return await localSearch(this.io, query, filter, accountId, folder);
  }
  /** «Buscar también en la cuenta»: its own connection, cancellable, one per account at a time. */
  async mailSearchAccount(query: string, filter: MailInboxFilter, accountId: string | undefined, folder?: string, signal?: AbortSignal): Promise<MailSearchPage> {
    await this.ensureStore();
    return await searchAccounts(this.io, this.searches, accountId, query, filter, folder, signal);
  }
  /** «Cargar más»: the next 50 of a folder beyond its cap, headers only, in the same line. */
  async mailFolderOlder(accountId: string, folder: string, signal?: AbortSignal): Promise<MailSearchPage> {
    await this.ensureStore();
    return await olderInFolder(this.io, this.searches, accountId, folder, signal);
  }
  mailThread(id: string): Promise<MailThreadView | null> { return mailThread(this.io, id); }
  /** «Resumir el hilo»: only the person's click, and only a thread of five or more messages. */
  summarizeThread(id: string): Promise<MailSummaryView> { return summarizeThread(this.io, id); }
  markMail(id: string, patch: MailMarkChange): Promise<boolean> { return markMail(this.io, id, patch, this.flagMarker()); }
  markThread(id: string, patch: MailMarkChange): Promise<boolean> { return markThread(this.io, id, patch, this.flagMarker()); }

  // The person's own tags, apart from the classification (tags/): what the column and Ajustes show.
  async mailTags(): Promise<MailTagView[]> {
    await this.ensureStore();
    return await this.tags?.list({ kind: 'person', id: this.d.principalId }) ?? [];
  }

  async createTag(accountId: string | null | undefined, name: unknown, color: unknown): Promise<MailTagView> {
    await this.ensureStore();
    if (!this.tags) throw new MailTagError('no-store');
    return await this.tags.create({ kind: 'person', id: this.d.principalId }, accountId, name, color);
  }

  async updateTag(id: string, patch: { name?: unknown; color?: unknown }): Promise<MailTagView> {
    await this.ensureStore();
    if (!this.tags) throw new MailTagError('no-store');
    return await this.tags.update({ kind: 'person', id: this.d.principalId }, id, patch);
  }

  /** Removes a tag from every message, never a message; what the account keeps is taken off after. */
  async removeTag(id: string): Promise<number> {
    await this.ensureStore();
    if (!this.tags) throw new MailTagError('no-store');
    return await this.tags.remove({ kind: 'person', id: this.d.principalId }, id);
  }

  /** Puts one tag on every message of these threads, or takes it off them. */
  async tagThreads(ids: string[], tagId: string, on: boolean): Promise<{ applied: number; mode?: MailTagMode; local?: string[] }> {
    await this.ensureStore();
    if (!this.tags) throw new MailTagError('no-store');
    return await this.tags.apply({ kind: 'person', id: this.d.principalId }, ids, tagId, on);
  }

  /** How one account keeps its tags today (`local` shows its one note), or null when unknown. */
  tagMode(accountId: string): Promise<MailTagMode | null> { return this.tags?.mode(accountId) ?? Promise.resolve(null); }

  /** The person's click marks: their own actor, asked like any other on the mailbox's `change`. */
  private flagMarker(): MailFlagMarker {
    return async (ids, change) => {
      await this.ensureStore();
      if (!this.flagWriter) throw new MailActionError('disabled');
      return await markFlags(this.io, this.flagWriter, ids, change, { kind: 'person', id: this.d.principalId });
    };
  }

  /** A manual move of one or more threads, with its undo window; the label is written now. */
  async moveThreads(ids: string[], label: MailMoveLabel, bulk = false): Promise<MailMoveView> {
    await this.ensureStore();
    if (!this.moves) throw new MailMoveError('no-store');
    const view = await this.moves.move(ids, label, {
      id: this.d.principalId,
      ...(this.d.principalName ? { name: this.d.principalName } : {}),
    }, { bulk });
    this.d.publish?.('mail', {});
    return view;
  }

  /** «Deshacer»: every mark of the move returns to what it was. */
  async undoMove(id: string): Promise<boolean> {
    await this.ensureStore();
    if (!this.moves) return false;
    const done = await this.moves.undo(id);
    if (done) this.d.publish?.('mail', {});
    return done;
  }

  /** The undo bar is held by the pointer or the focus. */
  async holdMove(id: string): Promise<boolean> {
    await this.ensureStore();
    return this.moves?.hold(id) ?? false;
  }

  /** The bar let go: the window goes on. */
  async resumeMove(id: string): Promise<boolean> {
    await this.ensureStore();
    return this.moves?.resume(id) ?? false;
  }

  /** Another move joined the bar: all of them expire together, from now. */
  async keepMove(id: string): Promise<boolean> {
    await this.ensureStore();
    return this.moves?.keep(id) ?? false;
  }

  // «Archivar», «Papelera» and «Mover a» in the account, and the old marks (relocate/).
  async relocate(ids: string[], from: MailRelocateFrom, target: MailRelocateTarget): Promise<MailRelocateView> { return await (await this.relocator()).move(ids, from, target, this.person()); }
  async undoRelocate(id: string): Promise<{ undone: number; failed: number } | null> { return await (await this.relocator()).undo(id, this.person()); }
  async legacyMarks(): Promise<MailLegacyView> { return await (await this.relocator()).legacyView(); }
  async answerLegacy(answer: 'move' | 'keep'): Promise<MailLegacyView> { return await (await this.relocator()).legacy.answer(answer, this.person()); }
  private async relocator(): Promise<MailRelocations> {
    await this.ensureStore();
    if (!this.relocations) throw new MailActionError('disabled');
    return this.relocations;
  }
  /** The person of this data folder: their own click, asked like any other actor. */
  private person(): Actor { return { kind: 'person', id: this.d.principalId }; }

  // Sending, with its permissions' gate, its audit and its copy in Sent (service/sending.ts).
  send(accountId: string, message: MailSendMessage, actor: Actor, approval?: MailApproval): Promise<MailSent> { return this.sending.send(accountId, message, actor, approval); }

  /**
   * The drafts the person has not decided about, and the Drafts folders Battuta had to make. Each
   * account's Drafts folder is read again in the background (at most every 30 s): a draft written in
   * another program shows up with the next list, and the screens hear `mail-draft`.
   */
  async drafts(): Promise<MailDraftsList> {
    if (this.accounts.accounts().length > 0) await this.ensureStore();
    for (const account of this.accounts.accounts()) if (account.imap) void this.accountDrafts?.read(account.id);
    return { drafts: this.replies ? await this.replies.list() : [], created: this.accountDrafts?.takeCreated() ?? [] };
  }

  /** Reads one account's Drafts folder now, and waits for it. */
  async readDrafts(accountId: string): Promise<void> {
    await this.ensureStore();
    await this.accountDrafts?.read(accountId, true);
  }

  /** Waits until what the drafts' queues hold reached the account (tests, and a stop). */
  async draftsSettled(): Promise<void> { await this.accountDrafts?.settled(); }

  /**
   * The bytes a message of this account may take: the product's cap, or the `SIZE` its SMTP
   * announced when that is smaller. The screen checks a file against it before uploading.
   */
  attachmentLimit(accountId: string): number { return attachmentLimit(this.io, accountId); }

  /** Receives one file of a message from the page, while it arrives (service/attachments.ts). */
  uploadAttachment(accountId: string, name: string, chunks: AsyncIterable<Buffer>): ReturnType<typeof uploadAttachment> {
    return uploadAttachment(this.io, accountId, name, chunks);
  }

  /** A file of a received message, read from the account when the reader opens it (service/attachments.ts). */
  receivedAttachment(messageId: string, index: number): Promise<MailReceivedAttachment> { return readReceivedAttachment(this.io, messageId, index); }

  /** At a start and once a day: a file with no open draft after its keep time goes, with its row. */
  sweepAttachments(): Promise<number> { return sweepAttachments(this.io); }

  saveDraft(input: MailDraftInput): Promise<MailDraftView> { return mailSaveDraft(this.io, this.replies, input, this.d.principalId); }

  /** A session's or a flow's draft (service/agent-drafts.ts): to the account's Drafts folder, never sent. */
  leaveDraft(order: MailDraftOrder, author: MailDraftAuthor): Promise<{ id: string; account: string }> { return this.agentDrafts.leave(order, author); }
  draftDecisionFor(actor: Actor): 'yes' | 'ask' | 'no' { return this.agentDrafts.decisionFor(actor); }

  discardDraft(id: string): Promise<MailDraftView> { return mailDiscardDraft(this.io, this.replies, id); }

  /**
   * An important message is offered to the supervised reply: it waits out the thread's burst and
   * writes one draft. Called by the classification when it marks a message important.
   */
  async offerReply(accountId: string, messageId: string): Promise<MailReplyOutcome> {
    if (!this.replies) return 'no-store';
    return await this.replies.offer(accountId, messageId);
  }

  sendDraft(id: string, text?: string, o: { main?: boolean; seen?: string; anyway?: boolean; html?: string } = {}): Promise<MailReplySent> {
    return mailSendDraft(this.io, this.replies, id, text, o);
  }

  replyRecipient(messageId: string): Promise<MailReplyStart> { return mailReplyRecipient(this.io, this.replies, messageId); }

  replyAllRecipient(messageId: string): Promise<MailReplyStart & { cc: MailAddress[] }> { return mailReplyAll(this.io, this.replies, messageId); }

  forward(messageId: string): Promise<MailForwardStart> { return mailForward(this.io, this.replies, messageId); }

  prepareCompose(accountId: string, instruction: string, o: { to?: string[]; subject?: string; message?: string } = {}): Promise<MailComposeDraft> {
    return mailPrepareCompose(this.io, this.replies, accountId, instruction, o);
  }

  takeDraft(id: string): Promise<MailDraftView> { return mailTakeDraft(this.io, this.replies, id); }

  ignoreDraft(id: string): Promise<MailDraftView> { return mailIgnoreDraft(this.io, this.replies, id); }

  // Signing an account in with the person's application, and out (service/sign-in.ts).
  signIn(id: string, sid: string): Promise<{ url: string }> { return signIn(this.io, id, sid); }
  adminConsentUrl(id: string): string { return adminConsentUrl(this.io, id); }
  signOut(id: string): Promise<void> { return signOut(this.io, (a) => this.retryAccount(a), id); }
  pendingSignIn(state: string): { account: string; sid: string } | null { return pendingSignIn(this.io, state); }
  finishSignIn(code: string, state: string): Promise<{ account: string; sid: string }> { return finishSignIn(this.io, (a) => this.retryAccount(a), code, state); }
  refusedSignIn(state: string, error: string, description: string): Promise<boolean> { return refusedSignIn(this.io, (a) => this.retryAccount(a), state, error, description); }

  /** Whether an account of this core has that folder, openable: the `folder` list refuses 404. */
  folderExists(accountId: string, name: string): Promise<boolean> { return folderExists(this.io, accountId, name); }

  /** A method that needs the store opens it on first use; an empty mailbox opens nothing by itself. */
  private async ensureStore(): Promise<void> {
    if (this.started) await this.openStore();
  }

  /** Opens the data store once; concurrent callers wait for the same opening. */
  private async openStore(): Promise<void> {
    if (!this.store || this.prepared) return;
    if (this.opening) { await this.opening; return; }
    this.opening = this.openStoreNow();
    try { await this.opening; } finally { this.opening = null; }
  }

  private async openStoreNow(): Promise<void> {
    try {
      await this.store!.open();
      await this.tagsStore?.open();
      await this.tags?.migrate().catch((e: unknown) => {
        this.d.log?.(`mail tags migration: ${e instanceof Error ? e.message : String(e)}`);
      });
      // The POP UIDLs of an account that no longer reads by POP: a stop right after «Pasar a IMAP».
      await this.store!.clearPopExcept(new Set(this.accounts.accounts().filter((a) => a.pop).map((a) => a.id))).catch((e: unknown) => {
        this.d.log?.(`mail pop cleanup: ${e instanceof Error ? e.message : String(e)}`);
      });
      await this.sentStore?.open();
      this.bodies = openBodies(this.io);
      // Mail that was already in the first window before this version gets its one-time offer.
      // It only writes marks: no model is called and nothing waits in the classification queue.
      await this.backfillPreconnect().catch((e: unknown) => {
        this.d.log?.(`mail preconnect backfill: ${e instanceof Error ? e.message : String(e)}`);
      });
      this.classification.open();
      this.imports = new MailImports({
        accounts: this.accounts, store: this.store!,
        ...(this.d.importParse ? { parse: this.d.importParse } : {}),
      });
      await this.imports.restore();
      this.notices = new MailNotices({
        level: (id) => this.accounts.account(id)?.notices ?? 'important',
        publish: (type, data) => this.d.publish?.(type, data),
        ...(this.d.native ? { notify: this.d.native } : {}),
        ...(this.d.hasTabs ? { hasTabs: this.d.hasTabs } : {}),
        ...(this.d.noticeText ? { text: this.d.noticeText } : {}),
        ...(this.d.now ? { now: this.d.now } : {}),
        ...(this.d.schedule ? { schedule: this.d.schedule } : {}),
        ...(this.d.noticeGapMs !== undefined ? { gapMs: this.d.noticeGapMs } : {}),
        ...(this.d.noticeMaxMs !== undefined ? { maxMs: this.d.noticeMaxMs } : {}),
        ...(this.d.log ? { log: this.d.log } : {}),
      });
      this.classifier = new MailClassifier({
        accounts: this.accounts, store: this.store!,
        shortQuestions: this.d.shortQuestions,
        // An important message is offered to the supervised reply when its notice goes out.
        onImportant: (account, message) => this.offerReply(account, message),
        // The filters act before a notice is decided; their failure never keeps a notice from going.
        ...filterHooks(this.filtersApi, this.accounts, () => this.classification.startClassification()),
        publish: (type, data) => {
          if (type === 'mail-notice') this.notices?.add(data as MailNoticeItem);
          else this.d.publish?.(type, data);
        },
        ...(this.d.now ? { now: this.d.now } : {}),
        ...(this.d.log ? { log: this.d.log } : {}),
      });
      await this.draftStore?.open();
      await this.attachmentFiles?.open();
      await this.draftStore?.resetSending().catch(() => {});
      this.tagWriter = this.tagsStore?.isOpen() ? new MailTagWriter({
        store: this.tagsStore,
        mail: () => this.store,
        accounts: this.accounts,
        actions: this.actions,
        personId: this.d.principalId,
        // The writer of read and star owns the account's turn; a tag waits for it, never beside it.
        exclusive: (account, work) => this.flagWriter?.exclusive(account, work) ?? work(),
        publish: (type, data) => this.d.publish?.(type, data),
        ...(this.d.log ? { log: this.d.log } : {}),
      }) : null;
      if (this.tagWriter) this.tags?.attachWriter(this.tagWriter);
      this.sync = new MailSync({
        accounts: this.accounts, store: this.store!,
        ...(this.sentStore ? { sent: this.sentStore } : {}),
        known: (id) => knownRules(this.io, id),
        ...(this.tags ? {
          tags: {
            syncKeywords: (account, rows, readAt) => this.tags!.syncKeywords(account, rows, readAt),
            syncGmail: (account, client, folder, uidValidity, rows, readAt) => this.tags!.syncGmail(account, client, folder, uidValidity, rows, readAt),
            tagFolders: (account) => this.tags!.tagFolders(account),
            forgetMode: (account) => this.tags!.forgetMode(account),
          },
        } : {}),
        ...(this.access ? { access: this.access, personId: this.d.principalId } : {}),
        // A good pass means the account answers: what waited offline goes now.
        afterPass: (id) => { this.d.publish?.('mail', {}); this.classification.startClassification(); this.flagWriter?.flush(id); this.tagWriter?.flush(id); },
        onStatus: () => this.d.publish?.('mail', {}),
        ...(this.d.now ? { now: this.d.now } : {}),
        ...(this.d.log ? { log: this.d.log } : {}),
      });
      const mailWriter = shortQuestionWriter(() => this.d.questions?.());
      if (this.draftStore) {
        this.replies = new MailReplies({
          accounts: this.accounts,
          store: this.store!,
          drafts: this.draftStore,
          writer: mailWriter,
          send: (accountId: string, message: MailSendMessage, actor: Actor) => this.send(accountId, message, actor),
          personId: this.d.principalId,
          ...(this.d.publishDraft ? { publish: this.d.publishDraft } : {}),
          // Every change of a draft reaches the account's Drafts folder, in its account's queue.
          follow: (id) => { void this.accountDrafts?.push(id); },
          authorize: (account, actor, action) => this.actions.authorize(account, actor, action),
          ...(this.attachmentFiles ? { attachments: this.attachmentFiles } : {}),
          attachmentLimit: (account) => this.attachmentLimit(account),
          ...(this.d.now ? { now: this.d.now } : {}),
          log: (line) => console.error(line),
        });
        const replies = this.replies;
        this.accountDrafts = new MailAccountDrafts({
          drafts: this.draftStore,
          actions: this.actions,
          accounts: () => this.accounts.accounts().filter((a) => a.imap).map((a) => a.id),
          compose: async (draft) => this.sending.composeDraft(draft.account, await replies.messageFor(draft)),
          parse: this.d.importParse ?? ((raw) => parseMail(raw)),
          source: async (account, messageId) => {
            const row = await this.store?.byMessageId(account, messageId);
            return row ? { id: row.id, thread: String(row.data.threadKey ?? row.id) } : null;
          },
          personId: this.d.principalId,
          changed: (id) => this.d.publishDraft?.('mail-draft', { id }),
          ...(this.attachmentFiles ? { sameFiles: (account, files, attachments) => this.attachmentFiles!.sameFiles(account, files, attachments) } : {}),
          ...(this.d.now ? { now: this.d.now } : {}),
          log: (line) => (this.d.log ?? console.error)(line),
        });
        // The drafts from before go to the account, and what a stop left halfway goes on.
        void this.accountDrafts.start().catch((e: unknown) => console.error('mail drafts start:', e));
        // A burst wait lives in memory: the important messages left without a draft are offered again.
        await this.replies.reoffer().catch((e: unknown) => console.error('mail reply reoffer:', e));
      }
      this.summaries = new MailSummaries({
        accounts: this.accounts, store: this.store!, writer: mailWriter,
        ...(this.d.now ? { now: this.d.now } : {}),
        ...(this.d.log ? { log: this.d.log } : {}),
      });
      this.moves = new MailMoves({
        store: this.store!,
        ...(this.d.now ? { now: this.d.now } : {}),
        ...(this.d.moveWindowMs !== undefined ? { windowMs: this.d.moveWindowMs } : {}),
        ...(this.d.schedule ? { schedule: this.d.schedule } : {}),
        onCommit: (move) => moveCommitted(this.io, move),
        ...(this.d.log ? { log: this.d.log } : {}),
      });
      // A restart within a move's window confirms what was pending in the background; opening the
      // mail does not wait for a server connection.
      void this.moves.recover().catch((e: unknown) => this.d.log?.(`mail move recover: ${e instanceof Error ? e.message : String(e)}`));
      this.flagWriter = new MailFlagWriter(this.io, () => ({ kind: 'person', id: this.d.principalId }));
      this.relocations = new MailRelocations(this.io, { ...(this.d.now ? { now: this.d.now } : {}), ...(this.d.schedule ? { schedule: this.d.schedule } : {}) });
      // Only after the opening finished: a concurrent caller waits on `opening`, not on a half-open store.
      this.prepared = true;
      // What an earlier run left pending (offline, or stopped halfway) goes now, in the background.
      this.flagWriter.flushAll();
      void this.relocations.legacy.resume(this.person()).catch((e: unknown) => this.d.log?.(`mail old marks: ${e instanceof Error ? e.message : String(e)}`));
      this.tagWriter?.flushAll();
      // A file no open draft keeps goes at the start and once a day; a crash's half upload too.
      void this.sweepAttachments().catch((e: unknown) => this.d.log?.(`mail attachment sweep: ${e instanceof Error ? e.message : String(e)}`));
      if (!this.attachmentsTimer) {
        this.attachmentsTimer = setInterval(() => {
          void this.sweepAttachments().catch((e: unknown) => this.d.log?.(`mail attachment sweep: ${e instanceof Error ? e.message : String(e)}`));
        }, 24 * 60 * 60_000);
        this.attachmentsTimer.unref?.();
      }
    } catch (e) {
      // The data store is a cache: accounts still work, and the screen says there is no sync.
      this.storeProblem = true;
      this.sync = null;
      this.classifier = null;
      this.notices = null;
      this.summaries = null;
      this.bodies = null;
      this.imports = null;
      this.replies = null;
      this.accountDrafts = null;
      this.moves = null;
      this.flagWriter = null;
      this.tagWriter = null;
      console.error('mail: no data store, nothing will be synced:', e instanceof Error ? e.message : e);
    }
  }

  start(): Promise<void> {
    return this.serial(async () => {
      if (this.started || !this.on()) return;
      const gen = ++this.generation;
      try { await this.accounts.load(); }
      catch (e) {
        await this.accounts.release();
        this.started = false;
        this.problem = e instanceof MailSettingsError && e.code === 'version' ? 'version' : 'unreadable';
        throw e;
      }
      // A stop while the file was read wins, and so does the module being turned off meanwhile.
      if (gen !== this.generation || !this.on()) {
        await this.accounts.release();
        this.started = false;
        return;
      }
      this.started = true;
      this.problem = null;
      this.storeProblem = false;
      // Without accounts there is nothing to sync: the data store is not opened until one arrives.
      if (this.accounts.accounts().length > 0) {
        await this.openStore();
        await this.watches.startWatches();
      }
    });
  }

  /**
   * Stops in a fixed order: the watches, the imports, the classification, the replies and the moves,
   * then the sends and their Sent copies, and only then the accounts are released.
   */
  stop(): Promise<void> {
    this.generation++;
    // A check in flight is cut before it reaches the queue: stopping never waits a whole pass.
    this.watches.cutAll();
    return this.serial(async () => {
      this.started = false;
      this.problem = null;
      this.prepared = false;
      if (this.attachmentsTimer) { clearInterval(this.attachmentsTimer); this.attachmentsTimer = null; }
      await this.watches.stopAll();
      await this.imports?.stopAll();
      this.imports = null;
      this.sync = null;
      this.bodies = null;
      const pass = this.classification.abort();
      if (pass) await pass;
      this.classification.clear();
      this.classifier = null;
      // What a burst had gathered goes out before the accounts are released: a stop repeats nothing.
      this.notices?.stop();
      this.notices = null;
      await this.summaries?.stop().catch((e: unknown) => console.error('mail summary stop:', e));
      this.summaries = null;
      await this.replies?.stop().catch((e: unknown) => console.error('mail reply stop:', e));
      this.replies = null;
      // What a queue did not save stays pending in the store, for the next start.
      await this.accountDrafts?.stop().catch((e: unknown) => console.error('mail drafts stop:', e));
      this.accountDrafts = null;
      await this.moves?.stop().catch((e: unknown) => console.error('mail move stop:', e));
      this.moves = null;
      await this.relocations?.stop().catch((e: unknown) => console.error('mail relocate stop:', e));
      this.relocations = null;
      // What it did not send stays pending in the store, for the next start.
      await this.flagWriter?.stop();
      this.flagWriter = null;
      await this.tagWriter?.stop();
      this.tagWriter = null;
      await this.sending.settle();
      // The release goes through the accounts queue: a stop during an add waits for it.
      await this.accounts.release();
    });
  }

  /** A start and a stop in order; a later one does not race the earlier one. */
  async reload(): Promise<void> {
    await this.stop();
    await this.start();
  }

  private async serial<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.chain.then(fn, fn);
    this.chain = run.catch(() => {});
    return run;
  }
}

