import type { DataStore, StoreRecord, StoreSpaceSpec } from '../../data-store.ts';
import type { MailAddress, MailAttachment } from '../../../shared/mail.ts';
import type { MailReason } from '../../../shared/mail-labels.ts';

/**
 * Recent mail, its UID state and the person's marks, in the data store (spec 6). `mail.messages`
 * and `mail.state` are `rebuild`: they are downloaded again and a backup leaves them out.
 * `mail.marks` is not `rebuild`: seen, archived, category, important and classification survive a
 * restore while the message comes back. Attachment contents are never here.
 */
export const MAIL_MESSAGES_SPACE = 'mail.messages';
export const MAIL_STATE_SPACE = 'mail.state';
export const MAIL_MARKS_SPACE = 'mail.marks';
export const MAIL_POP_SPACE = 'mail.pop';
export const MAIL_SUMMARIES_SPACE = 'mail.summaries';
export const MAIL_FOLDERS_SPACE = 'mail.folders';

/**
 * How many rows outside the pass one account keeps — the hits of a search in the account and the
 * pages beyond a folder's cap. They have their own cap so they never count against the folder's.
 */
export const MAIL_WINDOW_KEEP = 500;

export const MAIL_MESSAGES_SPEC: StoreSpaceSpec = {
  name: MAIL_MESSAGES_SPACE,
  rebuild: true,
  fields: {
    account: { type: 'text', index: true },
    folder: { type: 'text', index: true },
    uid: { type: 'number', index: true },
    uidValidity: { type: 'text' },
    messageId: { type: 'text', index: true },
    threadKey: { type: 'text', index: true },
    /** The message's own reply headers, kept for answering it without a second fetch. */
    inReplyTo: { type: 'text' },
    references: { type: 'text' },
    /** Who a reply goes to, when the sender asked for another address. */
    replyTo: { type: 'text' },
    date: { type: 'time', index: true },
    /** The server's INTERNALDATE, the order the account received it; the Date header is the sender's. */
    receivedAt: { type: 'time', index: true },
    from: { type: 'text', index: true },
    fromName: { type: 'text' },
    to: { type: 'text' },
    cc: { type: 'text' },
    /** The envelope recipient, when the server wrote it: the alias a reply should go out from. */
    deliveredTo: { type: 'text' },
    subject: { type: 'text' },
    snippet: { type: 'text' },
    text: { type: 'text' },
    html: { type: 'text' },
    attachments: { type: 'text' },
    hasAttachments: { type: 'boolean', index: true },
    remoteImages: { type: 'number' },
    rules: { type: 'text' },
    /** `sync` or `import`: the two trims are separate. */
    origin: { type: 'text', index: true },
    /** Mail from the first window, before the account was connected. */
    preconnect: { type: 'boolean', index: true },
    /** A copy read from the account's Sent folder: never classified and never in the old-mail offer. */
    sentFolder: { type: 'boolean', index: true },
    size: { type: 'number' },
    /** A message already accounted for (notified or part of the first window) can be trimmed. */
    notified: { type: 'boolean', index: true },
    /**
     * The row keeps its headers only: its body is over the person's days and the reader asks for
     * it when the message is opened (bodies.ts). A row with its body has false or nothing.
     */
    bodyMissing: { type: 'boolean' },
  },
};

export const MAIL_STATE_SPEC: StoreSpaceSpec = {
  name: MAIL_STATE_SPACE,
  rebuild: true,
  fields: {
    account: { type: 'text', index: true },
    folder: { type: 'text', index: true },
    uidValidity: { type: 'number' },
    lastUid: { type: 'number' },
    /** While the first window is unfinished, the next lower UID it still has to read. */
    backfillBelow: { type: 'number' },
    /** Descending old-mail import: the next UID at or below which it continues. */
    importNextUid: { type: 'number' },
    importToUid: { type: 'number' },
    /** The folder epoch the import range was fixed in, apart from the sync's own. */
    importUidValidity: { type: 'number' },
    importDone: { type: 'boolean' },
    /** Per-UID transient failures, as a JSON object, so a restart retries no more than three. */
    importFailures: { type: 'text' },
    importStored: { type: 'number' },
    importSkipped: { type: 'number' },
    importStartedAt: { type: 'time' },
    importUpdatedAt: { type: 'time' },
    baselineAt: { type: 'time' },
    lastSyncAt: { type: 'time' },
    /** CONDSTORE: `<uidValidity>:<HIGHESTMODSEQ>` of the last flags read; a change of either reads them all. */
    modSeq: { type: 'text' },
  },
};

/** Old POP UIDLs: nothing writes here; kept only so their rows can be deleted (a store cannot drop a space). */
export const MAIL_POP_SPEC: StoreSpaceSpec = {
  name: MAIL_POP_SPACE,
  rebuild: true,
  fields: {
    account: { type: 'text', index: true },
    uidl: { type: 'text', index: true },
    /** One row per account with the last message number the silent baseline covered. */
    baseline: { type: 'boolean' },
    /** The first listing's UIDLs, as JSON, so the baseline is one row and one parse. */
    uids: { type: 'text' },
    maxNumber: { type: 'number' },
    at: { type: 'time' },
  },
};

export const MAIL_SUMMARIES_SPEC: StoreSpaceSpec = {
  name: MAIL_SUMMARIES_SPACE,
  rebuild: true,
  fields: {
    account: { type: 'text', index: true },
    /** The thread's key inside the account (`threadKey`), so a newer message can replace it. */
    threadKey: { type: 'text', index: true },
    /** Plain text the model wrote; never HTML. */
    text: { type: 'text' },
    model: { type: 'text' },
    /** How many messages it covers, and the newest one: one more invalidates it. */
    messages: { type: 'number' },
    signature: { type: 'text' },
    at: { type: 'time' },
  },
};

export const MAIL_MARKS_SPEC: StoreSpaceSpec = {
  name: MAIL_MARKS_SPACE,
  fields: {
    account: { type: 'text', index: true },
    /** The deterministic id of the message row. */
    message: { type: 'text', index: true },
    seen: { type: 'boolean', index: true },
    /** The star: `\Flagged` in the account. */
    flagged: { type: 'boolean', index: true },
    /**
     * What the account said last about `\Seen` and `\Flagged`: the base of the three-way merge
     * between the person's mark and a change made in another program. Null (a row from before
     * this field): unknown, and the next pass takes the server's.
     */
    serverSeen: { type: 'boolean' },
    serverFlagged: { type: 'boolean' },
    /** The person changed it in Battuta and the account has not taken it yet; it survives a restart. */
    seenPending: { type: 'boolean' },
    flaggedPending: { type: 'boolean' },
    /** One of the two: what the writer looks for. */
    flagsPending: { type: 'boolean', index: true },
    /** The server does not keep `\Flagged`: the star stays only in Battuta, and the row says so. */
    flaggedLocal: { type: 'boolean' },
    archived: { type: 'boolean', index: true },
    discarded: { type: 'boolean', index: true },
    category: { type: 'text', index: true },
    important: { type: 'boolean', index: true },
    /** The free rule behind an important message: who wrote or which thread. */
    reason: { type: 'text' },
    /** The person moved this label by hand: its reason is «lo moviste tú», not a rule's. */
    manual: { type: 'boolean' },
    /** The label the person chose by hand; `category` keeps the rule's own (auth, blocked…). */
    manualLabel: { type: 'text' },
    /** When and by whom the manual label was put, and the move that is waiting to be kept. */
    movedAt: { type: 'time', index: true },
    movedBy: { type: 'text' },
    movedByName: { type: 'text' },
    moveId: { type: 'text', index: true },
    movePendingUntil: { type: 'time', index: true },
    classify: { type: 'text', index: true },
    model: { type: 'text' },
    /** What the inbox list needs, copied here so it never reads a body. */
    receivedAt: { type: 'time', index: true },
    threadKey: { type: 'text', index: true },
    subject: { type: 'text' },
    fromName: { type: 'text' },
    from: { type: 'text' },
    snippet: { type: 'text' },
    hasAttachments: { type: 'boolean' },
    folder: { type: 'text' },
    /** Classification attempts and the next time it may run; 0 means now. */
    attempts: { type: 'number' },
    retryAt: { type: 'time', index: true },
    lastError: { type: 'text' },
    /** When it entered «Por revisar»: its own clock, not the message date. */
    reviewAt: { type: 'time', index: true },
    /** It is the old mail of the first window: offered apart, never pushed to the model unasked. */
    preconnect: { type: 'boolean', index: true },
    /** A copy from a Sent folder: never classified nor offered. */
    sentFolder: { type: 'boolean', index: true },
    /** The characters of its text the classifier may see, so a cost never reads a body. */
    textLength: { type: 'number' },
    /** It was moved by «Los otros N son normales»: the later learning leaves it out. */
    bulk: { type: 'boolean', index: true },
    /** The message came in the account's inbox: only these are classified, notified and in «Recibidos». */
    inbox: { type: 'boolean', index: true },
    /** The row lives in a folder the account uses for all its mail (`\All`): a copy, not the mail. */
    allMail: { type: 'boolean', index: true },
    /** Spam and the trash: «Todos los correos» leaves them out. */
    allHidden: { type: 'boolean', index: true },
    /** The message's own Message-ID: «Todos los correos» and «Destacados» show its copies once. */
    messageId: { type: 'text' },
    /** What the supervised reply did with this message: offered, drafted or skipped. */
    replyState: { type: 'text', index: true },
    /** The label before a manual move, for a pending window. */
    moveFrom: { type: 'text' },
    /** Where Battuta put this message in the account's spam folder, and how to find it again. */
    moveFolder: { type: 'text' },
    moveUid: { type: 'number' },
    moveUidValidity: { type: 'number' },
    moveMessageId: { type: 'text' },
    moveSize: { type: 'number' },
    moveReceivedAt: { type: 'time' },
    /** When a filter acted on it (only once it did), and which one: the candidate query reads this. */
    filterAt: { type: 'time', index: true },
    filterId: { type: 'text', index: true },
    filterName: { type: 'text' },
    /** What it did, as JSON: the inverse of each action and the values before the flags, for «Deshacer». */
    filterActions: { type: 'text' },
    filterUndone: { type: 'boolean' },
    /** A read its filter put on it: a new message it marks read is never announced. */
    filterSeen: { type: 'boolean' },
    /** Passes in which its filter could not write in the account; three and it stops trying. */
    filterTries: { type: 'number' },
    /** Who touched it last with a filter or a flow, and what: the flow's trash cap counts them. */
    actionBy: { type: 'text', index: true },
    actionAt: { type: 'time' },
    trashedAt: { type: 'time', index: true },
    /** The filter that put it in the trash: its own brake counts these, not the one that matched first. */
    trashFilterId: { type: 'text', index: true },
  },
};

/** One mailbox of the account, as its last `LIST` gave it: the column reads it and the pass uses it. */
export const MAIL_FOLDERS_SPEC: StoreSpaceSpec = {
  name: MAIL_FOLDERS_SPACE,
  rebuild: true,
  fields: {
    account: { type: 'text', index: true },
    /** The name `LIST` gave, as it is: the key of the folder and what `EXAMINE` gets back. */
    name: { type: 'text' },
    /** Its SPECIAL-USE flags and the rest, as JSON. */
    flags: { type: 'text' },
    delimiter: { type: 'text' },
    /** `inbox`, `sent`, `trash`… or null, as folders.ts reads it. */
    role: { type: 'text' },
    /** The listed folder that holds it, when the server nests them. */
    parent: { type: 'text' },
    /** How many parents it has: the column indents it this many times. */
    depth: { type: 'number' },
    /** The last part of the name, decoded: what the column writes. */
    display: { type: 'text' },
    selectable: { type: 'boolean' },
    uidNext: { type: 'number' },
    uidValidity: { type: 'number' },
    /** The server's UNSEEN: the column's number, even before Battuta reads the folder. */
    unseen: { type: 'number' },
    /** CONDSTORE: the folder's HIGHESTMODSEQ at the last pass. */
    highestModSeq: { type: 'text' },
    /** The person's hidden list left it out of the pass, or the cap did. */
    synced: { type: 'boolean', index: true },
    /** When its STATUS was read (for the screens and an old catalogue). */
    seenAt: { type: 'time' },
  },
};

/** One folder as the store and the column read it. */
export interface MailFolderRecord {
  account: string;
  name: string;
  flags: string[];
  delimiter: string | null;
  role: string | null;
  parent: string | null;
  depth: number;
  display: string;
  selectable: boolean;
  uidNext: number;
  uidValidity: number;
  unseen: number;
  highestModSeq?: string;
  synced: boolean;
  seenAt: number;
}

/** One message as the sync gives it, before it takes its deterministic id. */
export interface MailStoredMessage {
  account: string;
  folder: string;
  uid: number;
  uidValidity: number;
  messageId: string | null;
  inReplyTo: string | null;
  references: string | null;
  date: number | null;
  receivedAt: number;
  from: MailAddress | null;
  to: MailAddress[];
  /** The addresses a reply must go to, when the sender gave others. */
  replyTo?: MailAddress[];
  cc: MailAddress[];
  /** The envelope recipient the server reported, when it did. */
  deliveredTo?: string | null;
  subject: string;
  snippet: string;
  text: string;
  html: string | null;
  attachments: MailAttachment[];
  hasAttachments: boolean;
  remoteImages?: number;
  rules?: string | null;
  /** `sync`, `import` or `window`: a row outside the pass (a search hit, a page beyond the cap). */
  origin?: 'sync' | 'import' | 'window';
  /** Mail from before the account was connected: Normal, not classified, with «Clasificarlos ahora». */
  preconnect?: boolean;
  /** A copy from the account's Sent folder: never classified nor offered as old mail. */
  sentFolder?: boolean;
  size: number;
  /** The first window is already accounted for; a new message waits for its notice. */
  notified?: boolean;
  /** Only a message of the account's inbox is classified, notified and part of «Recibidos». */
  inbox?: boolean;
  /** A copy in the account's `\All` folder: the mail itself is the other copy. */
  allMail?: boolean;
  /** In the spam folder or the trash: «Todos los correos» leaves it out. */
  allHidden?: boolean;
  /** Its body was not kept (over the person's days): the reader fetches it when it is opened. */
  bodyMissing?: boolean;
  /** For the mark row, when it is a new message. */
  category?: string;
  important?: boolean;
  classify?: string;
  model?: string | null;
  /** Why it is important, when a free rule decided it: the row says which. */
  reason?: MailReason | null;
  /** The server's flags when it was read: a new mark starts read or starred as the account has it. */
  flags?: string[];
}

export interface MailFolderState {
  uidValidity: number;
  lastUid: number;
  /** The next lower UID the unfinished first window has to read; absent or 0 when it is closed. */
  backfillBelow?: number;
  baselineAt?: number;
  lastSyncAt?: number;
  /** An old-mail import for this folder: from `importToUid` down, resumable. */
  importNextUid?: number;
  importToUid?: number;
  importUidValidity?: number;
  importDone?: boolean;
  importFailures?: Record<string, number>;
  importStored?: number;
  importSkipped?: number;
  importStartedAt?: number;
  importUpdatedAt?: number;
}

/** What a mark update may change: its classification, a manual move and the person's own marks. */
export type MailMarkPatch = {
  category?: string; important?: boolean; manual?: boolean; manualLabel?: string | null;
  movedAt?: number; movedBy?: string | null; movedByName?: string | null;
  moveId?: string | null; movePendingUntil?: number; moveFrom?: string | null;
  moveFolder?: string | null; moveUid?: number; moveUidValidity?: number;
  moveMessageId?: string | null; moveSize?: number; moveReceivedAt?: number;
  classify?: string; model?: string | null;
  attempts?: number; retryAt?: number; lastError?: string | null;
  bulk?: boolean; reviewAt?: number; preconnect?: boolean; sentFolder?: boolean; textLength?: number;
  seen?: boolean; archived?: boolean; discarded?: boolean;
  flagged?: boolean; serverSeen?: boolean | null; serverFlagged?: boolean | null;
  seenPending?: boolean; flaggedPending?: boolean; flagsPending?: boolean; flaggedLocal?: boolean;
  filterAt?: number | null; filterId?: string | null; filterName?: string | null; filterActions?: string | null;
  filterUndone?: boolean; filterSeen?: boolean; filterTries?: number;
  actionBy?: string | null; actionAt?: number; trashedAt?: number; trashFilterId?: string | null;
};

export interface MailSaveResult { saved: number; updated: number; marks: number }
export interface MailClassifyItem { mark: StoreRecord; message: StoreRecord }
export interface MailListedMessage { message: StoreRecord; mark: StoreRecord | null }
export interface MailStoreOptions {
  store: DataStore;
  person: { id: string; name: string };
  now?: () => number;
  /** The account's own addresses (its address and aliases), for the rule of «propio». */
  ownAddresses?: (account: string) => string[];
  /** The messages a reply draft still in play answers; the trim must not delete them. */
  draftMessages?: (ids: string[]) => Promise<Set<string>>;
  /** The messages with a tag still waiting for the account: the trim must not delete them. */
  tagMessages?: (ids: string[]) => Promise<Set<string>>;
  /** A trimmed message: its taggings go with it, never an orphan. */
  tagDroppedMessages?: (ids: string[]) => Promise<void>;
}
