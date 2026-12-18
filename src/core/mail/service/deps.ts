/**
 * The mail service's contract and the one door its pieces get to it: `MailServiceDeps`, what it is
 * built with, and `MailIo`, what it lends the pieces under `service/`.
 */
import type { Secrets } from '../../../system/secrets.ts';
import type { MailCorrectionView, MailReplySettingsView, MailRuleSettingsView, MailSyncLine, ParsedMail } from '../../../shared/mail.ts';
import type { Access } from '../../access.ts';
import type { DataStore } from '../../data-store.ts';
import type { ShortQuestions } from '../../short-question.ts';
import type { OAuthFetch } from '../../oauth/index.ts';
import type { MailAccounts } from '../accounts.ts';
import type { MailReach } from '../lookup.ts';
import type { MailActions } from '../actions.ts';
import type { MailAccess } from '../access.ts';
import type { MailDrafts } from '../drafts.ts';
import type { MailAttachmentFiles, MailAttachmentIo } from '../attachments/index.ts';
import type { MailMoveCommitted } from '../moves.ts';
import type { ResolveMx } from '../mx.ts';
import type { MailOAuth } from '../oauth.ts';
import type { MailSendAudit } from '../send.ts';
import type { MailSentStore } from '../sent.ts';
import type { MailBodies } from '../bodies.ts';
import type { MailStore } from '../store.ts';
import type { MailSummaries } from '../summary.ts';
import type { MailSync } from '../sync.ts';
import type { MailFlagWriter } from './flags.ts';
import type { MailSending } from './sending.ts';
import type { MailTags } from '../tags/index.ts';

/**
 * The mail module's life: on by default, and while off it opens nothing. When it is on, it loads
 * `mail.json` and its accounts, and starts their connections. A stop during a load wins: the
 * generation changes, no account is kept, and a later start reads the file again.
 */
export interface MailServiceDeps {
  home: string;
  secrets: Secrets;
  principalId: string;
  /** For the store's rows; the id is the owner, never chosen by a caller. */
  principalName?: string;
  /** The shared data store; without it the accounts work and nothing is synced. */
  store?: DataStore | null;
  /** Where the files of a message live (the system's folder); without it, no attachment is taken. */
  attachments?: MailAttachmentIo;
  /** The message's cap for this installation; 25 MB unless a test says less. */
  maxMessageBytes?: number;
  /**
   * The short-question model, or a getter for a wiring that builds it later; absent means the
   * classifier can only skip (rules only).
   */
  shortQuestions?: ShortQuestions | (() => ShortQuestions | undefined);
  /** The event the bell or the screen shows; never a session notification. */
  publish?: (type: 'mail-notice' | 'mail-notices' | 'mail' | 'mail-move-failed' | 'mail-filter-warning' | 'mail-routine-asks', data: unknown) => void;
  /** The system's own notification, used when no tab listens (the same one sessions and routines use). */
  native?: (title: string, body: string) => void;
  /** Whether a tab listens now: then the page words and shows its own notice. */
  hasTabs?: () => boolean;
  /** A text in the person's language, for a notice with no page to word it. */
  noticeText?: (key: 'mail.noticeManyImportant' | 'mail.noticeManyNew', vars: { n: string }) => string;
  /** Tests: the quiet time of a burst of notices and its longest wait. */
  noticeGapMs?: number;
  noticeMaxMs?: number;
  /** Whether the module is on now (from the module registry). */
  moduleOn: () => boolean;
  /** Battuta's permissions: the send gate asks this model about the mailbox. */
  access?: Access;
  /**
   * The fingerprint of the steps a routine runs now (its flow's version), or null: a routine's
   * «puede enviar» was given for those steps and is suspended when they change.
   */
  routineSteps?: (routine: string) => string | null;
  /** The audit sink: one line per send attempt, never the body nor an address. */
  audit?: (event: MailSendAudit) => Promise<void> | void;
  /** The short questions, built after the mail service starts: a getter, resolved on every draft. */
  questions?: () => ShortQuestions | undefined;
  /** A draft is ready: only its id, never its body (the card reads the list). */
  publishDraft?: (type: 'mail-draft', data: { id: string }) => void;
  now?: () => number;
  log?: (line: string) => void;
  /** Tests: the undo window of a manual move (15 s in the product). */
  moveWindowMs?: number;
  /** Tests: the timer of that window. */
  schedule?: (fn: () => void, ms: number) => () => void;
  /**
   * The undo window of a manual move closed. The service moves a thread labelled Spam to the
   * account's spam folder and returns it to the inbox when the new label is not Spam; this hook
   * lets an extension see the same moment, with the author and the guarded sender.
   */
  onMoveCommitted?: (move: MailMoveCommitted) => void | Promise<void>;
  /** Tests: parse old imported mail with this instead of the MIME worker. */
  importParse?: (raw: Buffer) => Promise<ParsedMail>;
  /** Tests: the MX lookup that says where a domain's mail lives (the system's resolver by default). */
  resolveMx?: ResolveMx;
  /** Tests: how long checking an account waits for each server (10 s). */
  checkTimeoutMs?: number;
  /** Tests: the shortest gap between two checks of the same account or server (2 s). */
  checkGapMs?: number;
  /**
   * The one account callback of this Battuta as a provider must see it: on a desktop
   * `http://localhost:<port>/api/connectors/callback`, on a server its public address.
   */
  redirectUrl?: () => string;
  /** Whether this Battuta is reached at a public address (a server): an application needs its secret there. */
  isServer?: () => boolean;
  /** A container or several people: its mail servers on this computer or the private network only with «redes privadas» on. */
  reach?: MailReach;
  /** Tests only: a local authority that imitates Microsoft, and its fetch. */
  oauthAuthority?: string;
  oauthFetch?: OAuthFetch;
  /** Tests only: a provider's servers pointed at the local test servers. */
  presets?: ConstructorParameters<typeof MailAccounts>[0]['presets'];
}

/** `off`, `on`, or why `mail.json` could not be read: a screen shows that reason. */
export type MailServiceState = 'off' | 'on' | 'version' | 'unreadable';

/** What Ajustes › Correo changed, saved in one order by `saveMailSettings`. */
export interface MailSettingsPatch {
  rules?: Partial<MailRuleSettingsView>;
  corrections?: MailCorrectionView[];
  criteria?: string;
  classify?: { model?: string | null; budget?: { maxTokens?: number; maxUsd?: number | null }; ask?: 'little' | 'normal' | 'much'; reviewDays?: number; previousUntil?: number; preconnectMigrated?: boolean };
  limits?: { accounts?: number; folders?: number; perFolder?: number; bodyDays?: number };
  reply?: Partial<MailReplySettingsView>;
}

/**
 * What the mail service lends its pieces, one for all of them. Everything is read through it at the
 * moment of use, never kept: the store opens late, and the module starts and stops. Fixed fields are
 * getters too, so the door can be built before the constructor assigns them.
 */
export interface MailIo {
  readonly d: MailServiceDeps;
  readonly accounts: MailAccounts;
  readonly oauth: MailOAuth;
  /**
   * Read, archive, trash and Spam in the account, behind the mailbox's permission; never a send. Without
   * `appendSent`, which writes to Sent with no permission check: only the facade copies a sent message.
   */
  readonly actions: Omit<MailActions, 'appendSent'>;
  readonly store: MailStore | null;
  readonly sentStore: MailSentStore | null;
  readonly draftStore: MailDrafts | null;
  /** The files the person attached to a message: the registry and their bytes. */
  readonly attachments: MailAttachmentFiles | null;
  /** The sender, for a cap an account's SMTP `SIZE` may lower. */
  sending(): MailSending;
  /** The message's cap for an account: the product's, or the SMTP `SIZE` when smaller. */
  attachmentLimit(account: string): number;
  /** The mailbox's permissions, for the reader's bodies: a `no` stops them like the pass. */
  readonly access: MailAccess | null;
  /** «Resumir el hilo», set when the store opens and gone when it stops. */
  readonly summaries: MailSummaries | null;
  /** The bodies the reader asks for when a message is over the person's days; set with the store. */
  readonly bodies: MailBodies | null;
  /** The module is started: its file was read. */
  started(): boolean;
  /** The data store and the pieces that need it were opened. */
  prepared(): boolean;
  /** The IMAP sync, set when the store opens and gone when it stops. */
  sync(): MailSync | null;
  /** The writer of the person's read and star, set when the store opens and gone when it stops. */
  flags(): MailFlagWriter | null;
  /** The person's own tags, set when the store opens and gone when it stops. */
  tags(): MailTags | null;
  /** The service's one queue: starts, stops, edits and watches never run beside each other. */
  serial<T>(fn: () => Promise<T>): Promise<T>;
  /** Opens the data store on first use (the service's `ensureStore`). */
  ensureStore(): Promise<void>;
  /** One account's line for the screens, from its IMAP watch. */
  accountLine(id: string): MailSyncLine | null;
  /** The last classification failure, for the screens. */
  classifyError(): string | null;
}
