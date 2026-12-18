import type { MailLabel, MailReason } from './mail-labels.ts';
import type { MailAttachmentRef } from './mail-attachments.ts';

/** An address as the mail parser gives it: the display name, when there is one, and the address. */
export interface MailAddress { name: string | null; address: string }

/** An attachment as Battuta keeps it: its metadata, never its content (that is fetched when opened). */
export interface MailAttachment {
  filename: string | null;
  /** A name that is safe to use as a file name: the last path part, no control or direction characters. */
  safeName: string | null;
  mimeType: string;
  disposition: string | null;
  /** Referenced from the HTML by its Content-ID (an inline image, usually). */
  related: boolean;
  contentId: string | null;
  /** Decoded size in bytes. */
  size: number;
  /** A calendar part's method (REQUEST, REPLY…), when it says one. */
  method?: string;
}

/** What one raw message gives, after MIME decoding: the fields the rules, the model and the inbox use. */
export interface ParsedMail {
  messageId: string | null;
  inReplyTo: string | null;
  references: string | null;
  /** The sender's date in milliseconds, when it parses; otherwise null. */
  date: number | null;
  from: MailAddress | null;
  /** The From header is a group instead of one mailbox. */
  fromGroup: boolean;
  /** How many mailboxes the From header names (0 when it has none). */
  fromCount: number;
  replyTo: MailAddress[];
  to: MailAddress[];
  cc: MailAddress[];
  bcc: MailAddress[];
  returnPath: string | null;
  deliveredTo: string | null;
  subject: string;
  /** The plain text, or one made from the HTML when there is no text part. */
  text: string;
  /** The HTML as sent, never executed and never sanitized here; the body route sanitizes it for its frame. */
  html: string | null;
  textTruncated: boolean;
  htmlTruncated: boolean;
  /** A short line for the inbox and a notice, made from the text. */
  snippet: string;
  /** Every header, lower-case name and in document order, duplicates included. */
  headers: Record<string, string[]>;
  attachments: MailAttachment[];
  attachmentsTruncated: boolean;
  hasAttachments: boolean;
  /** The raw message size in bytes. */
  size: number;
}

export type MailMimeErrorCode = 'too-big' | 'too-complex' | 'timeout' | 'bad-mime' | 'worker';

export class MailMimeError extends Error {
  readonly code: MailMimeErrorCode;
  constructor(code: MailMimeErrorCode, detail?: string) {
    super(detail ? `${code}: ${detail}` : code);
    this.name = 'MailMimeError';
    this.code = code;
  }
}

/** The codes a write in the account may answer; the inbox shows them. */
export type MailActionCode = 'disabled' | 'not-found' | 'stale' | 'denied' | 'secrets' | 'no-folder' | 'unsupported' | 'imap' | 'no-imap' | 'ambiguous';

/** Where «Archivar», «Papelera» and «Mover a» send the chosen threads, in the account itself. */
export type MailRelocateTarget = { kind: 'archive' } | { kind: 'trash' } | { kind: 'folder'; folder: string };

/**
 * Which copies of the chosen threads move: those of the folder on screen, those of the inbox (the
 * four tabs), or the shown copy of each message (Destacados, «Todos los correos», Spam).
 */
export type MailRelocateFrom = { kind: 'folder'; folder: string } | { kind: 'inbox' } | { kind: 'copies' };

/**
 * Why a move did not (all) happen: an action code, or `no-trash` (the account has no Trash),
 * `unconfirmed` (a server without MOVE did not confirm the copy, so nothing was taken out).
 */
export type MailRelocateCode = MailActionCode | 'no-trash' | 'unconfirmed';

/** What a move did: how many messages moved, failed or had nothing to do, and the handle to undo it. */
export interface MailRelocateView {
  /** «Deshacer» while `expiresAt`; null when nothing moved. */
  id: string | null;
  moved: number;
  failed: number;
  skipped: number;
  /** The target folder's name for the screen (decoded), when there is one. */
  target: string | null;
  /** The account had no Archive and Battuta made «Archive». */
  created: boolean;
  error?: MailRelocateCode;
  expiresAt: number;
}

/**
 * The actions of a filter or a flow: the one list both use. None of them sends; the draft is left
 * by its own piece (`agent-drafts.ts`) and is not a filter action.
 */
export type MailFilterActionKind = 'label' | 'unlabel' | 'move' | 'archive' | 'trash' | 'star' | 'read';

/** What a message has to be for a filter: a case-insensitive piece of text, never a regular expression. */
export interface MailFilterConditionView {
  /** One of the person's accounts; absent: every account of theirs. */
  account?: string;
  /** A piece of the sender's address or name. */
  from?: string;
  /** A piece of a To or Cc address or name. */
  to?: string;
  /** A piece of the subject. */
  subject?: string;
  /** Whether it carries an attachment; absent: either. */
  hasAttachment?: boolean;
}

/** One action a filter does: a tag by its id, or a folder by its account name. */
export interface MailFilterActionView {
  kind: MailFilterActionKind;
  tag?: string;
  /** The tag's name, as the screen shows it; a copy, never what the filter matches. */
  tagName?: string;
  folder?: string;
}

export interface MailFilterDraftView {
  name: string;
  enabled?: boolean;
  condition: MailFilterConditionView;
  actions: MailFilterActionView[];
}

/** Why a filter says something in the list: a folder gone, its trash cap, or a move that kept failing. */
export type MailFilterWarning = 'folder' | 'trash' | 'failed';

/** One filter as Ajustes › Correo › Filtros shows it, with what it did last. */
export interface MailFilterView extends MailFilterDraftView {
  id: string;
  enabled: boolean;
  createdAt: number;
  lastRunAt: number;
  /** How many messages its actions touched in its last pass. */
  lastRunCount: number;
  warning: MailFilterWarning | null;
}

/** «Probar»: how many of the newest 50 messages the filter would act on. */
export interface MailFilterTestView { affected: number; of: number }
export interface MailFilterUndoView { undone: number }

/** What a filter or a flow step did to one message, for its line in the list and the reader. */
export interface MailFilterAppliedView {
  id: string;
  name: string;
  at: number;
  actions: MailFilterActionView[];
  undone: boolean;
  /** Who touched it: a filter of the person's, or a flow's step. */
  by?: 'filter' | 'flow';
}

/** The mailbox actions a flow step may do; `draft` is its own tool (`battuta__dejar_borrador`). */
export type MailFlowActionKind = 'label' | 'unlabel' | 'move' | 'archive' | 'trash' | 'star' | 'read';

/** What a flow's action step did: the action and how many messages took it. */
export interface MailFlowActionView { action: MailFlowActionKind; applied: number }

/** The marks an earlier version kept only in Battuta, and what the person answered about them. */
export interface MailLegacyView {
  archived: number;
  discarded: number;
  /** Not answered yet (the notice shows), moving them now, or kept as they were (the column's entry). */
  answer: 'move' | 'keep' | null;
  moving: boolean;
}

/**
 * Where a draft is in the person's decision: `pending` until sent or dropped; `stale` when the thread
 * moved on (an automatic one); `discarded` by the person; `gone` when it left the account's Drafts
 * elsewhere (sent or deleted in another program).
 */
export type MailDraftState = 'pending' | 'sending' | 'stale' | 'unknown' | 'sent' | 'taken' | 'ignored' | 'discarded' | 'gone';
/** A new message, or a reply to one. */
export type MailDraftKind = 'new' | 'reply';
/** Who prepared it: the person, the automatic draft of an important message, a session, a flow, or another program (read from the account). */
export type MailDraftBy = 'person' | 'auto' | 'session' | 'flow' | 'account';
/**
 * The draft and the account's Drafts folder: `pending` on its way, `saved` there, `local` only in
 * Battuta (the account has no Drafts folder and one could not be made), `cleanup` sent or dropped
 * and still to be taken out of the folder.
 */
export type MailDraftSync = 'pending' | 'saved' | 'local' | 'cleanup';

/**
 * One draft, as the screens read it: what it answers, the text to send and whether it can still be
 * sent. The person sends it (their click is the approval), keeps it for themselves or drops it; it
 * never sends itself.
 */
export interface MailDraftView {
  id: string;
  account: string;
  accountName: string;
  kind: MailDraftKind;
  by: MailDraftBy;
  /** Which session, or which routine and flow, left it (`by` session or flow); Battuta wrote it, never the caller. */
  byName: string | null;
  /** The read row of the message it answers; empty for a new message or one whose message is not here. */
  message: string;
  /** Who wrote it. */
  from: MailAddress | null;
  /** Who the reply goes to: the sender, or the `Reply-To` the message asked for. */
  to: MailAddress | null;
  /** The `Reply-To` is another address or another domain than `From`: the card says so. */
  replyToDiffers: boolean;
  /** The address the reply goes out from: the alias the mail came to, or the account's own. */
  replyFrom: string;
  /** The account's main address: the way out when the server refuses the alias. */
  accountAddress: string;
  /** Every recipient: `to` above is the first of `toAll`, for the card of a reply. */
  toAll: MailAddress[];
  cc: MailAddress[];
  bcc: MailAddress[];
  subject: string;
  text: string;
  /** The rich body, cleaned in the server to the closed list; empty when the draft is plain text. */
  html: string;
  state: MailDraftState;
  createdAt: number;
  /** When its text or recipients last changed. */
  savedAt: number;
  /** Where it is with the account's Drafts folder. */
  saved: MailDraftSync;
  /** The files it carries; empty for a draft written elsewhere with attachments Battuta has no copy of. */
  files: MailAttachmentRef[];
  /**
   * Written in another program with attachments or a Bcc: Battuta shows it and does not send it (it
   * would go without them); it is sent from that program.
   */
  elsewhere: boolean;
}

/**
 * The drafts list: the drafts, and the accounts where Battuta had to make the Drafts folder (the
 * server had none it could name) since the list was last read, said once.
 */
export interface MailDraftsList { drafts: MailDraftView[]; created: Array<{ account: string; folder: string }> }

/** The inbox filters: the two tabs, the label filters of «Todo», and its archived/discarded ones. */
export type MailInboxFilter =
  | 'important'
  | 'all'
  | 'normal'
  | 'bulletin'
  | 'spam'
  | 'archived'
  | 'discarded'
  /** The threads with a sent copy: what Battuta sent, and what was read from the account's Sent. */
  | 'sent'
  /** «Destacados»: the threads with a star, archived ones included. */
  | 'flagged'
  /** «Todos los correos»: every folder but the spam and the trash, each message once. */
  | 'everywhere'
  /** One real folder of one account, by its name as the server gave it. */
  | 'folder'
  /** The threads with one of the person's own tags, chosen in the column. */
  | 'tag';

/** Where a person moves a thread by hand; «spam» only labels it, never touches the server folder. */
export type MailMoveLabel = 'important' | 'normal' | 'bulletin' | 'spam';

/**
 * A tag of the person's own, apart from the classification: a name, one of the scheme's tones and,
 * in the account, an IMAP keyword or a Gmail label. `mode` says how the account keeps it, when it
 * was found out.
 */
export type MailTagColor = 'neutral' | 'accent' | 'green';
export type MailTagMode = 'gmail' | 'keywords' | 'local';
export interface MailTagView {
  /** The common tag's id: its definition row when there is one, else its oldest account row. */
  id: string;
  /** The account of the canonical row ('' for a person-level definition), kept for older pages. */
  account: string;
  name: string;
  color: MailTagColor;
  /** How the tag is kept, when known for a single account or when any account keeps it only here. */
  mode?: MailTagMode;
  /** Accounts where the tag already has a row (made lazily on first use). */
  accounts?: string[];
  /** Accounts that keep no keywords: the tag stays only in Battuta there. */
  local?: string[];
  createdAt: number;
}

/** One tag on a row, enough to paint its pill without the whole list. */
export interface MailTagRef { id: string; name: string; color: MailTagColor }

/** A manual move in progress: its undo window, and what it moved. */
export interface MailMoveView {
  id: string;
  label: MailMoveLabel;
  threads: number;
  at: number;
  /** When the move is kept and its hook runs, unless it is undone or held. */
  expiresAt: number;
}

/** One folder of an account in the column: its name as the server gave it, and how it nests. */
export interface MailFolderView {
  account: string;
  /** The name `LIST` gave: the selection and the store use it as it is. */
  name: string;
  /** The last part of the name, decoded (modified UTF-7 read, never encoded). */
  display: string;
  /** `inbox`, `sent`, `trash`… or null for an ordinary folder. */
  role: string | null;
  /** The listed folder that holds it, with its delimiter, when the server nests them. */
  parent: string | null;
  depth: number;
  /** The server lets it be opened. */
  selectable: boolean;
  /** The pass reads it: selectable, not hidden, and inside the person's cap. */
  synced: boolean;
  /** The person unchecked it in Ajustes › Correo: it stays out of the column. */
  hidden?: boolean;
  /** The server's UNSEEN: the column's number, not a count of Battuta's rows. */
  unread: number;
}

export interface MailAccountBrief {
  id: string;
  name: string;
  address: string;
  /** The other addresses mail to this account goes out from (its «Desde» offers them). */
  aliases?: string[];
  /** The signature of each of its addresses, as HTML: the main one and each alias, by address. */
  signatures?: Record<string, string>;
  /** It signs in with the account: the inbox offers «Entrar con la cuenta». */
  oauth?: boolean;
  /** When its application's secret expires, for the notice a couple of weeks before. */
  secretExpiresAt?: number;
}

/** One thread row of the unified list: the latest message and the marks of the whole thread. */
export interface MailThreadRow {
  id: string;
  account: string;
  accountName: string;
  accountAddress: string;
  subject: string;
  fromName: string;
  from: string;
  snippet: string;
  receivedAt: number;
  messages: number;
  unread: boolean;
  important: boolean;
  /** The label the row shows, translated from the saved category by the one function. */
  label: MailLabel;
  /** The rule that set the category, when one did; the screen words it. */
  reason: MailReason | null;
  /** This row waits in «Por revisar»: the model was not sure or could not classify it. */
  review?: 'doubtful' | 'budget' | 'unpriced' | 'failed' | 'key';
  archived: boolean;
  discarded: boolean;
  hasAttachments: boolean;
  /** A message of the thread has the star (`\Flagged` in the account). */
  flagged?: boolean;
  /** That star stays only in Battuta: the account's server does not keep it. */
  flaggedLocal?: boolean;
  /** The person answered this thread: when, for its «Respondido» mark. */
  repliedAt?: number;
  /** The row comes from the Sent filter: its face is a sent message, and `to` is who it went to. */
  sent?: boolean;
  to?: MailAddress[];
  /**
   * Found in the account by «Buscar también en la cuenta», not in Battuta's store: the row says
   * «de tu cuenta» and its body is fetched when it is opened. Never saved as new mail.
   */
  source?: 'account';
  /** The person's own tags on any message of the thread, by name. */
  tags?: MailTagRef[];
  /** The newest message of the thread was touched by a filter: what it did, for its line. */
  filter?: MailFilterAppliedView;
}

export interface MailMessageView {
  id: string;
  fromName: string;
  from: string;
  to: MailAddress[];
  subject: string;
  receivedAt: number;
  text: string;
  /** The raw HTML stays on the server; the reader asks its own route for it. */
  hasHtml: boolean;
  /** Whether that HTML carries an https image the reader may offer to show. */
  hasRemote: boolean;
  snippet: string;
  attachments: MailAttachment[];
  important: boolean;
  unread: boolean;
  /** The star of this message, and whether it stays only in Battuta (the server does not keep it). */
  flagged?: boolean;
  flaggedLocal?: boolean;
  /** Sent by the person (the copy of a Battuta send, or a row read from the account's Sent). */
  sent?: boolean;
  /** For a local send: who clicked send, and the person's name in this copy of Battuta. */
  sentBy?: string;
  sentByName?: string;
  /** The body is over the person's days and could not be fetched now: the reader says so. */
  bodyMissing?: boolean;
  /** A filter touched this message: what it did, with its «Deshacer» while it still applies. */
  filter?: MailFilterAppliedView;
}

export interface MailThreadView {
  thread: MailThreadRow;
  messages: MailMessageView[];
  /** A model for reply drafts is chosen: «Preparar borrador» writes one. */
  canDraft?: boolean;
  /** When the person last replied in this thread, and the sent message that is the reply. */
  repliedAt?: number;
  replyId?: string;
  /** The model of the reply drafts is chosen: «Resumir el hilo» asks it. */
  summaryModel?: boolean;
  /** What the model wrote for this very thread, while no new message has arrived. */
  summary?: MailSummaryView;
}

/** One thread's summary, saved with it and remade when the thread moves on. */
export interface MailSummaryView {
  /** Plain text, in the thread's language; never HTML. */
  text: string;
  at: number;
  /** How many messages it covers: one more invalidates it. */
  messages: number;
}

/** How much new mail an account announces: important only (the default), every new message, or none. */
export type MailNoticeLevel = 'important' | 'all' | 'none';

/** An account's notice, or a burst of them, as the page and the system notification show it. */
export interface MailNoticeBatch {
  account: string;
  /** Important: every one of them matched the criteria. New: they are all new mail. */
  kind: 'important' | 'new';
  count: number;
  /** The newest message's sender and subject; never its body. */
  from: string;
  subject: string;
  /** The message whose thread the click opens. */
  message: string;
  at: number;
}

/** Who a reply goes to and from, and its subject, for the editor; with a prepared draft, its text too. */
export interface MailReplyStart {
  to: MailAddress;
  /** The account it goes from, for the draft the window keeps. */
  account: string;
  /** The address the reply goes out from: the alias the mail came to, or the account's own. */
  from: string;
  /** The account's main address: the way out when the server refuses the alias. */
  accountAddress: string;
  replyToDiffers: boolean;
  subject: string;
  text?: string;
  /** A reply by hand to this message already went out, or may have: the editor says so. */
  previous?: 'sent' | 'unknown';
}

/**
 * What a forward starts with: who wrote the message being forwarded, when and to whom, its subject
 * with «Fwd:» once, and its text as it was stored (cleaned plain text; never the original's HTML).
 * The window puts the quote's headers in the person's language.
 */
export interface MailForwardStart {
  account: string;
  accountAddress: string;
  /** The address it goes out from: the alias the mail came to, or the account's own. */
  from: string;
  /** Who wrote the original: the quote's «De» line. */
  sender: MailAddress;
  date: number;
  subject: string;
  /** The original's subject, without the «Fwd:»: the quote's own line says it. */
  originalSubject: string;
  to: MailAddress[];
  cc: MailAddress[];
  text: string;
  /** The original's files, already copied into Battuta and removable in the window. */
  files: MailAttachmentRef[];
  /** The original's attachments that could not be copied (over the cap or unreadable), by name. */
  skipped: string[];
  /** The original has attachments and none of them could come along: the window says so. */
  hasAttachments: boolean;
}

/** «✦ Preparar borrador» on a new message: a text for the editor, written by the chosen model. */
export interface MailComposeDraft { text: string }

/**
 * Why an account does not get in, in one code the screens put into plain words: no password in the
 * store, the store locked, the server refusing the sign-in, the server not answering (or its name not
 * existing), a certificate that cannot be verified, or a provider that only lets in with the account.
 * `pop`: an account an earlier version read by POP, not synced until it is passed to IMAP.
 */
export type MailAccountReason = 'missing' | 'locked' | 'rejected' | 'unreachable' | 'tls' | 'needs-sign-in' | 'needs-admin' | 'bad-app' | 'pop';

/** «Pasar a IMAP»: it got in and the account reads by IMAP now, or why not (nothing changed). */
export interface MailToImapView { ok: boolean; reason?: MailAccountReason | 'other'; imap: MailServerView }

/** One side of a check: it got in, or why not (`other` for an answer Battuta does not recognise). */
export interface MailCheckPart { ok: boolean; reason?: MailAccountReason | 'other' }

/** What checking an account found: receiving (IMAP) and sending (SMTP, when there is one). */
export interface MailCheckView { receive: MailCheckPart; send: MailCheckPart | null }

/** Where a domain's mail lives, from its MX: a known provider, a Zoho region without a preset, or none. */
export type MailHostProvider = 'microsoft365' | 'outlook' | 'gmail' | 'zoho' | 'zoho-eu' | 'zoho-other' | 'fastmail' | 'icloud' | 'yahoo' | 'gmx';

export interface MailSyncLine {
  state: string;
  /** Why it stopped or waits, when there is a reason the screen can name. */
  reason?: MailAccountReason;
  error?: string;
  at?: number;
}

export interface MailInboxView {
  accounts: MailAccountBrief[];
  threads: MailThreadRow[];
  /** The rows of «Por revisar», only in the Important tab; they are not part of `threads`. */
  review: {
    rows: MailThreadRow[];
    total: number;
    /** What the block has to say above the rows, when one reason beats the others. */
    failure: 'budget' | 'unpriced' | 'key' | 'failed' | null;
  };
  /** The last classification failure, in its code, for the screen that words it. */
  classifyError: string | null;
  /**
   * Mail from before the account was connected, still in Normal and waiting to be classified:
   * the batch this click takes, all that is left, its estimated cost and the tokens left today.
   */
  previous?: { count: number; total: number; tokens: number; maxTokens: number; left: number };
  filter: MailInboxFilter;
  /** The folder a `folder` filter shows, as its server named it. */
  folder?: string;
  /** The tag a `tag` filter shows, by its id. */
  tag?: string;
  /** The person's own tags of the accounts in the view, for the column and the menu. */
  tags?: MailTagView[];
  /** The accounts' folders as their last LIST gave them, for the column. */
  folders: MailFolderView[];
  /** What the tab counts: unread important mail plus what waits in «Por revisar». */
  unread: number;
  /** Each account's unread received messages still in the list (not archived or discarded). */
  unreadByAccount: Record<string, number>;
  /** There are more threads after this page. */
  hasMore: boolean;
  /** A real folder the account has mail below the ones Battuta keeps: «Cargar más» asks for it. */
  hasOlder?: boolean;
  /** The last successful sync of any account, or 0. */
  updatedAt: number;
  /** The classification model is named; false means rules only. */
  model: boolean;
  /** The person wrote what is important to them; without it a named model does not run. */
  criteria: boolean;
  sync: Record<string, MailSyncLine>;
}

/**
 * «Buscar»: what Battuta has, in the view the person was looking at (a tab, «Todos los correos»
 * or a folder), so the search finds the same mail they see.
 */
export interface MailSearchView {
  /** The text as it was searched (cleaned, never the raw one). */
  query: string;
  filter: MailInboxFilter;
  account?: string;
  folder?: string;
  threads: MailThreadRow[];
  /** More local rows match than the page shows. */
  hasMore: boolean;
}

/** One step of «Buscar también en la cuenta»: its rows, or the reason it could not ask. */
export interface MailSearchPage {
  threads: MailThreadRow[];
  /** The account has more hits than the page shows. */
  hasMore: boolean;
}

/** A «Comprobar» on one account: what it fetched, or why it could not. */
export interface MailCheckNowView {
  account: string;
  state: 'ok' | 'failed';
  /** Messages fetched or downloaded by this check. */
  fetched: number;
  /** Why it failed, in the account's own reasons (or `other`). */
  reason?: MailAccountReason | 'other';
  /** A code the screen can name when it is not a server reason (`denied`, `no-store`…). */
  error?: string;
}

/** What one account has written to: addresses only, for «gente a la que he escrito». */
export interface MailWrittenView {
  account: string;
  addresses: string[];
}

/** A server as the mail settings show it: what to connect to, never a password. */
export interface MailServerView { host: string; port: number; tls: 'implicit' | 'starttls' | 'plain' }

/** One account in Ajustes › Correo: the saved fields and whether its password is there. */
export interface MailAccountSettings {
  id: string;
  name: string;
  address: string;
  user: string;
  provider: string;
  imap?: MailServerView;
  smtp?: MailServerView;
  /** An account an earlier version read by POP: not synced until it is passed to IMAP. */
  pop?: MailServerView;
  /** The folders the person took out of the pass. */
  hiddenFolders: string[];
  /** The account's folders as its last LIST left them, for choosing which ones the pass reads. */
  folderCatalog?: MailFolderView[];
  /** The folder the account's manual Spam move uses; absent: the server's own choice. */
  spamFolder?: string;
  keepImported: number;
  /** What its new mail announces: important only, all of it, or nothing. */
  notices?: MailNoticeLevel;
  aliases: string[];
  /** The signature of each of its addresses, as HTML: the main one and each alias, by address. */
  signatures: Record<string, string>;
  authservId?: string;
  password: 'present' | 'missing' | 'locked';
  /** How its sync is going, with the reason when it stopped or waits. */
  status?: MailSyncLine;
  /** Signs in with the account: its application (never a token, never the secret itself). */
  oauth?: { clientId: string; tenant: string; hasSecret: boolean; secretExpiresAt?: number };
}

/** What Ajustes › Correo sends for a new account (or an edit, with only what changed). */
export interface MailAccountDraftView {
  name: string;
  address: string;
  user: string;
  provider: string;
  imap?: MailServerView;
  smtp?: MailServerView;
  /** The folders the person took out of the pass. */
  hiddenFolders?: string[];
  /** The folder a manual Spam move uses; the server's own when absent. */
  spamFolder?: string;
  /** What its new mail announces: important only, all of it, or nothing. */
  notices?: MailNoticeLevel;
  keepImported?: number;
  aliases?: string[];
  authservId?: string;
  /** Sign in with the account: the application's id and organisation (its secret travels apart). */
  oauth?: { clientId: string; tenant?: string; secretExpiresAt?: number | null };
}

export type MailRuleSettingsView = {
  auto: boolean;
  spam: boolean;
  auth: boolean;
  blocked: boolean;
  self: boolean;
  /** A `no-reply` that is not a list goes to the model as a service notice; off, it is a bulletin. */
  serviceToModel: boolean;
  /** «Gente a la que he escrito» and the threads the person answered or made important. */
  written: boolean;
  blockedSenders: { value: string; kind: 'address' | 'domain' }[];
};
export interface MailCorrectionView { value: string; important: boolean }
/** How often the model is asked to say «doubtful» instead of normal; the sentence changes, not a number. */
export type MailAsk = 'little' | 'normal' | 'much';
export interface MailClassifyView {
  model: string | null;
  budget: { maxTokens: number; maxUsd: number | null };
  ask: MailAsk;
  /** Days a «Por revisar» row waits before it becomes Normal with «sin revisar». */
  reviewDays: number;
}

/** Ajustes › Correo › Respuestas: the model for drafts (null: none), the person's voice and the caps. */
export interface MailReplySettingsView {
  model: string | null;
  instructions: string;
  burstSeconds: number;
  perSenderPerHour: number;
  maxTokens: number;
  /** Drafts written on their own for the important messages. */
  auto: boolean;
  /** Keep a local copy of what Battuta sends. */
  saveSent: boolean;
}

/** Everything Ajustes › Correo draws, with the server's state so the screen can say why it is empty. */
export interface MailSettingsView {
  state: 'on' | 'off' | 'version' | 'unreadable';
  /** `BATTUTA_SECRETS=env`: no password can be saved or changed here. */
  secretsReadOnly: boolean;
  accounts: MailAccountSettings[];
  limits: { accounts: number; folders: number; perFolder: number; bodyDays: number };
  rules: MailRuleSettingsView;
  corrections: MailCorrectionView[];
  criteria: string;
  classify: MailClassifyView;
  classifyError: string | null;
  /** The guide to sign in with the account: the callback to register, and whether a secret is needed here. */
  signIn: { redirectUrl: string; server: boolean };
  reply: MailReplySettingsView;
}
