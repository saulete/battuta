import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { readTextFile, writeJsonAtomic } from '../../system/store.ts';
import { DEFAULT_MAIL_RULES, type MailCorrection, type MailRuleSettings } from './rules.ts';
import { MailFiltersSchema, type MailFilterRecord } from './filters/specs.ts';

/**
 * The mail accounts and the person's choices, in `mail.json` at the top of the person's data folder:
 * a top-level JSON is the one the backup copies, so accounts and rules survive a move. Passwords are
 * never here; they are in the secret store under `mail.<id>`.
 *
 * The state of a mailbox and what was marked travel with the data store instead (later spaces); this
 * file only keeps what is the person's.
 */
export const DEFAULT_ACCOUNT_LIMIT = 20;
/** How many folders one account's pass reads (the column shows the rest, without content). */
export const DEFAULT_FOLDER_LIMIT = 200;
/** Messages kept per folder: the newest ones; the rest are read again if the person raises it. */
export const DEFAULT_PER_FOLDER = 1_000;
export const MAX_PER_FOLDER = 5_000;
/** Days of arrival whose body is kept; an older message is fetched when it is opened. */
export const DEFAULT_BODY_DAYS = 30;
export const MAX_BODY_DAYS = 365;

const TlsSchema = z.enum(['implicit', 'starttls', 'plain']);
const ServerSchema = z.object({
  host: z.string().min(1).max(255),
  port: z.number().int().min(1).max(65_535),
  tls: TlsSchema,
}).passthrough();
const UsedBySchema = z.object({ kind: z.enum(['person', 'team']), id: z.string().min(1).max(200) });
/**
 * Signing in with the account (OAuth): the person's own application at the provider. Its id and
 * organisation travel with the backup; tokens and the application's secret live in the secret store
 * and are asked for again after a move.
 */
const OAuthSchema = z.object({
  provider: z.enum(['microsoft']),
  clientId: z.string().min(1).max(200),
  /** `organizations`, `consumers`, `common`, or the organisation's id or domain. */
  tenant: z.string().min(1).max(200),
  /** When the application's secret (server only) expires, as the person said; for the notice. */
  secretExpiresAt: z.number().optional(),
}).passthrough();
const AccountShape = z.object({
  id: z.string().min(1).max(100),
  name: z.string().min(1).max(100),
  address: z.string().min(3).max(320),
  user: z.string().min(1).max(320),
  provider: z.string().min(1).max(40),
  imap: ServerSchema.optional(),
  smtp: ServerSchema.optional(),
  /**
   * An account an earlier version read by POP: kept so its file still reads, never synced; it is
   * only passed to IMAP or removed (pop-to-imap.ts). No new account has one.
   */
  pop: ServerSchema.optional(),
  /** Present: the account signs in with the account (OAuth), never with a password. */
  oauth: OAuthSchema.optional(),
  /** `person` now; `team` is kept for the shared mailbox of the multi-person layer. */
  audience: z.enum(['person', 'team']).default('person'),
  /** The folders the person took out of the pass: the rest of the account's are read. */
  hiddenFolders: z.array(z.string().min(1).max(255)).default([]),
  /** Old imported mail kept for this account, apart from the recent window. */
  keepImported: z.number().int().min(1).max(100_000).default(5_000),
  /** The folder to copy a sent message to; absent: the server's \Sent, or its name. */
  sentFolder: z.string().min(1).max(255).optional(),
  /** The folder a delete moves to; absent: the server's \Trash, or its name. */
  trashFolder: z.string().min(1).max(255).optional(),
  /** The folder an archive moves to; absent: the server's \Archive or \All, or its name. */
  archiveFolder: z.string().min(1).max(255).optional(),
  /** The folder a manual Spam move uses; absent: the server's \Junk/\Spam, or its name. */
  spamFolder: z.string().min(1).max(255).optional(),
  /** What its new mail announces: important only (the default), all of it, or none. */
  notices: z.enum(['important', 'all', 'none']).default('important'),
  aliases: z.array(z.string().min(3).max(320)).default([]),
  /** The signature of each of its addresses, as cleaned HTML, by lower-cased address. */
  signatures: z.record(z.string().min(3).max(320), z.string().max(4_000)).default({}),
  /** The host or token the receiving server puts before `Authentication-Results`. */
  authservId: z.string().min(1).max(255).optional(),
  /** Put by the core: who may use this mailbox. */
  usedBy: UsedBySchema.optional(),
  createdAt: z.number().optional(),
}).passthrough();
/**
 * Every account is a client of its mailbox: an earlier version's switch (`sync`, or the three
 * `syncRead`/`syncArchive`/`syncDelete` before it) is read without an error and not written again.
 */
const AccountSchema = z.preprocess((raw) => {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return raw;
  const { sync: _sync, syncRead: _read, syncArchive: _archive, syncDelete: _delete, ...rest } = raw as Record<string, unknown>;
  return rest;
}, AccountShape);
const LimitsSchema = z.object({
  accounts: z.number().int().min(1).max(10_000).default(DEFAULT_ACCOUNT_LIMIT),
  folders: z.number().int().min(1).max(1_000).default(DEFAULT_FOLDER_LIMIT),
  /** Messages kept per folder, the newest. */
  perFolder: z.number().int().min(1).max(MAX_PER_FOLDER).default(DEFAULT_PER_FOLDER),
  /** Days of arrival whose body is kept. */
  bodyDays: z.number().int().min(1).max(MAX_BODY_DAYS).default(DEFAULT_BODY_DAYS),
}).passthrough();
const BlockedSenderSchema = z.object({
  value: z.string().min(1).max(320),
  kind: z.enum(['address', 'domain']),
});
/** The supervised reply: a chosen model (never the default), the person's voice and its limits. */
const ReplySchema = z.object({
  /** A model reference the person chose; null: no draft is written, never the default one. */
  model: z.string().min(1).max(300).nullable().default(null),
  /** How the person writes: tone, signature, what to say. */
  instructions: z.string().max(3_000).default(''),
  /** Quiet seconds before a draft: a burst of mail gets one answer. */
  burstSeconds: z.number().int().min(1).max(600).default(15),
  /** Drafts to one sender in an hour. */
  perSenderPerHour: z.number().int().min(1).max(100).default(10),
  /** The daily cap of the short questions that write the drafts. */
  maxTokens: z.number().int().min(1_000).max(2_000_000).default(200_000),
  /** Drafts written on their own for the important messages (with a model chosen); off, only by hand. */
  auto: z.boolean().default(true),
  /** Keep a local copy of what Battuta sends; on by default. */
  saveSent: z.boolean().default(true),
}).passthrough();
export const DEFAULT_MAIL_REPLY: MailReplySettings = { model: null, instructions: '', burstSeconds: 15, perSenderPerHour: 10, maxTokens: 200_000, auto: true, saveSent: true };
const RulesSchema = z.object({
  auto: z.boolean().default(true),
  spam: z.boolean().default(true),
  auth: z.boolean().default(true),
  blocked: z.boolean().default(true),
  self: z.boolean().default(true),
  /** A service notice (`no-reply`, not a list) goes to the model; off, it is a bulletin. */
  serviceToModel: z.boolean().default(true),
  /** «Gente a la que he escrito» and the threads the person answered or made important. */
  written: z.boolean().default(true),
  blockedSenders: z.array(BlockedSenderSchema).max(1_000).default([]),
}).passthrough();
const ClassifySchema = z.object({
  /** null: only the rules; never the person's default model, and never a free model unasked. */
  model: z.string().min(1).max(200).nullable().default(null),
  budget: z.object({
    maxTokens: z.number().int().min(1).max(2_000_000).default(200_000),
    maxUsd: z.number().positive().nullable().default(null),
  }).passthrough().default({ maxTokens: 200_000, maxUsd: null }),
  /** The sentence asked of the model: little, normal or much doubt. */
  ask: z.enum(['little', 'normal', 'much']).default('normal'),
  /** Days a doubtful message stays in «Por revisar». */
  reviewDays: z.number().int().min(1).max(90).default(14),
  /** «Ahora no» in the old-mail offer: the offer waits until this time (0: it is shown). */
  previousUntil: z.number().int().min(0).default(0),
  /** The first window that existed before the offer was added was already marked, once. */
  preconnectMigrated: z.boolean().default(false),
}).passthrough();
const FileSchema = z.looseObject({
  version: z.literal(1),
  accounts: z.array(AccountSchema).default([]),
  limits: LimitsSchema.default({ accounts: DEFAULT_ACCOUNT_LIMIT, folders: DEFAULT_FOLDER_LIMIT, perFolder: DEFAULT_PER_FOLDER, bodyDays: DEFAULT_BODY_DAYS }),
  rules: RulesSchema.default(() => ({ ...DEFAULT_MAIL_RULES, blockedSenders: [] })),
  corrections: z.array(z.object({ value: z.string().min(3).max(320), important: z.boolean() })).max(1_000).default([]),
  criteria: z.string().max(4_000).default(''),
  /** Read from a file written before the switch lived in `rules`; it moves there on the next write. */
  written: z.boolean().optional(),
  classify: ClassifySchema.default({ model: null, budget: { maxTokens: 200_000, maxUsd: null }, ask: 'normal', reviewDays: 14, previousUntil: 0, preconnectMigrated: false }),
  reply: ReplySchema.default(() => ({ ...DEFAULT_MAIL_REPLY })),
  /** The person's filters, in the order they act; at most 100. */
  filters: MailFiltersSchema,
});
export type MailServer = z.infer<typeof ServerSchema>;
export type MailOAuthSettings = z.infer<typeof OAuthSchema>;
export type MailAccount = z.infer<typeof AccountSchema>;
export type MailSettingsFile = z.infer<typeof FileSchema>;
export type MailClassifySettings = z.infer<typeof ClassifySchema>;
export type MailReplySettings = z.infer<typeof ReplySchema>;

/** The account as the code creates it, before the core adds its id and owner. */
export interface MailAccountDraft {
  name: string;
  address: string;
  user: string;
  provider: string;
  /** A known provider fills its servers when they are not given. */
  imap?: MailServer;
  smtp?: MailServer;
  /** Sign in with the account: the person's application (its secret goes apart, to the store). */
  oauth?: { clientId: string; tenant?: string; secretExpiresAt?: number | null };
  audience?: 'person' | 'team';
  /** The folders the person took out of the pass. */
  hiddenFolders?: string[];
  keepImported?: number;
  sentFolder?: string;
  trashFolder?: string;
  archiveFolder?: string;
  spamFolder?: string;
  /** What its new mail announces: important only, all of it, or none. */
  notices?: 'important' | 'all' | 'none';
  aliases?: string[];
  authservId?: string;
}

/** One account as the page and the rest of the code see it: never a password. */
export interface MailAccountView {
  id: string;
  name: string;
  address: string;
  user: string;
  provider: string;
  imap?: MailServer;
  smtp?: MailServer;
  /** An account an earlier version read by POP: not synced until it is passed to IMAP. */
  pop?: MailServer;
  oauth?: MailOAuthSettings;
  audience: 'person' | 'team';
  /** The folders the person took out of the pass. */
  hiddenFolders: string[];
  keepImported: number;
  sentFolder?: string;
  trashFolder?: string;
  archiveFolder?: string;
  spamFolder?: string;
  /** What its new mail announces: important only, all of it, or none. */
  notices: 'important' | 'all' | 'none';
  aliases: string[];
  /** The signature of each of its addresses, as cleaned HTML, by lower-cased address. */
  signatures: Record<string, string>;
  authservId?: string;
  usedBy: { kind: 'person' | 'team'; id: string } | null;
  createdAt: number;
}

export type MailSettingsErrorCode = 'unreadable' | 'version' | 'invalid' | 'not-loaded';
export class MailSettingsError extends Error {
  readonly code: MailSettingsErrorCode;
  constructor(code: MailSettingsErrorCode, detail?: string) {
    super(detail ? `${code}: ${detail}` : code);
    this.name = 'MailSettingsError';
    this.code = code;
  }
}

function emptyFile(): MailSettingsFile {
  return {
    version: 1, accounts: [], limits: { accounts: DEFAULT_ACCOUNT_LIMIT, folders: DEFAULT_FOLDER_LIMIT, perFolder: DEFAULT_PER_FOLDER, bodyDays: DEFAULT_BODY_DAYS },
    rules: { ...DEFAULT_MAIL_RULES, blockedSenders: [] }, corrections: [], criteria: '',
    classify: { model: null, budget: { maxTokens: 200_000, maxUsd: null }, ask: 'normal', reviewDays: 14, previousUntil: 0, preconnectMigrated: false },
    reply: { ...DEFAULT_MAIL_REPLY },
    filters: [],
  };
}

export class MailSettings {
  private readonly file: string;
  private data: MailSettingsFile = emptyFile();
  private loaded = false;

  constructor(file: string) { this.file = file; }

  /** Whether a file was read and not released since: a write without it never starts empty. */
  isLoaded(): boolean { return this.loaded; }

  private ensureLoaded(): void {
    if (!this.loaded) throw new MailSettingsError('not-loaded');
  }

  /**
   * A file from a newer version, or one that does not validate, is left alone: it is not renamed,
   * not rewritten and not started as empty. The person can go back to a version that reads it.
   */
  async load(): Promise<void> {
    this.loaded = false;
    let text: string | null;
    try { text = await readTextFile(this.file); }
    catch { throw new MailSettingsError('unreadable'); }
    if (text === null) { this.data = emptyFile(); this.loaded = true; return; }
    let raw: unknown;
    try { raw = JSON.parse(text); } catch { throw new MailSettingsError('unreadable', 'not json'); }
    const version = raw && typeof raw === 'object' ? (raw as { version?: unknown }).version : undefined;
    // Only a higher version is «from a newer Battuta» (updating reads it); none, or a lower one, is a file this one cannot read.
    if (version !== 1) throw typeof version === 'number' && version > 1 ? new MailSettingsError('version') : new MailSettingsError('unreadable', 'no known version');
    const parsed = FileSchema.safeParse(raw);
    if (!parsed.success) throw new MailSettingsError('unreadable', parsed.error.message);
    // Before the switch moved into `rules`, it lived at the top; a file from that version keeps
    // what the person chose, and the next write saves it in its new place.
    const legacy = (raw as { written?: unknown }).written;
    const ruleWritten = (raw as { rules?: { written?: unknown } }).rules?.written;
    if (typeof legacy === 'boolean' && ruleWritten === undefined) parsed.data.rules.written = legacy;
    delete (parsed.data as { written?: unknown }).written;
    this.data = parsed.data;
    this.loaded = true;
  }

  release(): void {
    this.loaded = false;
    this.data = emptyFile();
  }

  limits(): { accounts: number; folders: number; perFolder: number; bodyDays: number } {
    return {
      accounts: this.data.limits.accounts, folders: this.data.limits.folders,
      perFolder: this.data.limits.perFolder, bodyDays: this.data.limits.bodyDays,
    };
  }

  /** The hard-rule switches and list. */
  rules(): MailRuleSettings {
    const r = this.data.rules;
    return {
      auto: r.auto, spam: r.spam, auth: r.auth, blocked: r.blocked, self: r.self, serviceToModel: r.serviceToModel,
      written: r.written,
      blockedSenders: r.blockedSenders.map((x) => ({ ...x })),
    };
  }

  /** Saves a rule change from Ajustes › Correo. */
  async setRules(patch: Partial<MailRuleSettings>): Promise<void> {
    this.ensureLoaded();
    if (!patch || typeof patch !== 'object' || Array.isArray(patch)) throw new MailSettingsError('invalid', 'rules');
    const next = {
      ...this.data,
      rules: {
        ...this.data.rules,
        ...patch,
        ...(patch.blockedSenders ? { blockedSenders: patch.blockedSenders.map((x) => ({ ...x })) } : {}),
      },
    };
    const checked = FileSchema.safeParse(next);
    if (!checked.success) throw new MailSettingsError('invalid', checked.error.message);
    await writeJsonAtomic(this.file, checked.data);
    this.data = checked.data;
  }

  /** The person's words for the model; empty: only the rules. */
  criteria(): string { return this.data.criteria; }

  async setCriteria(criteria: string): Promise<void> {
    this.ensureLoaded();
    if (typeof criteria !== 'string' || criteria.length > 4_000) throw new MailSettingsError('invalid', 'criteria');
    const next = { ...this.data, criteria };
    const checked = FileSchema.safeParse(next);
    if (!checked.success) throw new MailSettingsError('invalid', checked.error.message);
    await writeJsonAtomic(this.file, checked.data);
    this.data = checked.data;
  }

  /** The model, daily budget, how much to ask and the review expiry. */
  classify(): MailClassifySettings {
    const c = this.data.classify;
    return {
      model: c.model ?? null,
      budget: { maxTokens: c.budget.maxTokens, maxUsd: c.budget.maxUsd ?? null },
      ask: c.ask ?? 'normal',
      reviewDays: c.reviewDays ?? 14,
      previousUntil: c.previousUntil ?? 0,
      preconnectMigrated: c.preconnectMigrated === true,
    };
  }

  async setClassify(patch: { model?: string | null; budget?: { maxTokens?: number; maxUsd?: number | null }; ask?: 'little' | 'normal' | 'much'; reviewDays?: number; previousUntil?: number; preconnectMigrated?: boolean }): Promise<void> {
    this.ensureLoaded();
    if (!patch || typeof patch !== 'object' || Array.isArray(patch)) throw new MailSettingsError('invalid', 'classify');
    const next = {
      ...this.data,
      classify: {
        ...this.data.classify,
        ...(patch.model !== undefined ? { model: patch.model } : {}),
        ...(patch.ask !== undefined ? { ask: patch.ask } : {}),
        ...(patch.reviewDays !== undefined ? { reviewDays: patch.reviewDays } : {}),
        ...(patch.previousUntil !== undefined ? { previousUntil: patch.previousUntil } : {}),
        ...(patch.preconnectMigrated !== undefined ? { preconnectMigrated: patch.preconnectMigrated } : {}),
        ...(patch.budget ? { budget: { ...this.data.classify.budget, ...patch.budget } } : {}),
      },
    };
    const checked = FileSchema.safeParse(next);
    if (!checked.success) throw new MailSettingsError('invalid', checked.error.message);
    await writeJsonAtomic(this.file, checked.data);
    this.data = checked.data;
  }

  /** The person's sender corrections, a copy the caller may change. */
  corrections(): MailCorrection[] {
    return this.data.corrections.map((c) => ({ ...c }));
  }
  /** Saves the sender corrections; a screen may change them later. */
  async setCorrections(corrections: MailCorrection[]): Promise<void> {
    this.ensureLoaded();
    if (!Array.isArray(corrections) || corrections.length > 1_000) throw new MailSettingsError('invalid', 'corrections');
    const next = { ...this.data, corrections: corrections.map((c) => ({ ...c })) };
    const checked = FileSchema.safeParse(next);
    if (!checked.success) throw new MailSettingsError('invalid', checked.error.message);
    await writeJsonAtomic(this.file, checked.data);
    this.data = checked.data;
  }

  /** «Gente a la que he escrito»: on unless the person turns it off. */
  writtenOn(): boolean { return this.data.rules.written !== false; }

  /** Saves «gente a la que he escrito» from the switch in Ajustes › Correo. */
  async setWritten(on: boolean): Promise<void> {
    this.ensureLoaded();
    const next = { ...this.data, rules: { ...this.data.rules, written: on !== false } };
    const checked = FileSchema.safeParse(next);
    if (!checked.success) throw new MailSettingsError('invalid', checked.error.message);
    await writeJsonAtomic(this.file, checked.data);
    this.data = checked.data;
  }

  /** The person's filters, in their order, as a copy no caller changes in place. */
  filters(): MailFilterRecord[] {
    return this.data.filters.map((f) => ({
      ...f,
      condition: { ...f.condition },
      actions: f.actions.map((a) => ({ ...a })),
    }));
  }

  /** Saves the filters whole; the caller has checked each one and their number. */
  async setFilters(filters: MailFilterRecord[]): Promise<void> {
    this.ensureLoaded();
    const checked = FileSchema.safeParse({ ...this.data, filters });
    if (!checked.success) throw new MailSettingsError('invalid', checked.error.message);
    await writeJsonAtomic(this.file, checked.data);
    this.data = checked.data;
  }

  /** The supervised reply's settings, a copy; `model: null` means no draft is written. */
  reply(): MailReplySettings {
    return { ...this.data.reply };
  }

  /** Saves a reply setting; the screen for it comes with the inbox. */
  async setReply(patch: Partial<MailReplySettings>): Promise<void> {
    this.ensureLoaded();
    if (!patch || typeof patch !== 'object' || Array.isArray(patch)) throw new MailSettingsError('invalid', 'reply');
    const next = { ...this.data, reply: { ...this.data.reply, ...patch } };
    const checked = FileSchema.safeParse(next);
    if (!checked.success) throw new MailSettingsError('invalid', checked.error.message);
    await writeJsonAtomic(this.file, checked.data);
    this.data = checked.data;
  }

  /** Saves the limits the file keeps; a screen changes them from delivery 3 on. */
  async setLimits(limits: { accounts?: number; folders?: number; perFolder?: number; bodyDays?: number }): Promise<void> {
    this.ensureLoaded();
    if (!limits || typeof limits !== 'object' || Array.isArray(limits)) throw new MailSettingsError('invalid', 'limits');
    const next = {
      ...this.data,
      limits: {
        ...this.data.limits,
        ...(limits.accounts !== undefined ? { accounts: limits.accounts } : {}),
        ...(limits.folders !== undefined ? { folders: limits.folders } : {}),
        ...(limits.perFolder !== undefined ? { perFolder: limits.perFolder } : {}),
        ...(limits.bodyDays !== undefined ? { bodyDays: limits.bodyDays } : {}),
      },
    };
    const checked = FileSchema.safeParse(next);
    if (!checked.success) throw new MailSettingsError('invalid', checked.error.message);
    await writeJsonAtomic(this.file, checked.data);
    this.data = checked.data;
  }

  accounts(): MailAccount[] {
    return this.data.accounts.map((a) => ({ ...a, ...(a.imap ? { imap: { ...a.imap } } : {}), ...(a.smtp ? { smtp: { ...a.smtp } } : {}), ...(a.pop ? { pop: { ...a.pop } } : {}), aliases: [...a.aliases], signatures: { ...a.signatures }, ...(a.usedBy ? { usedBy: { ...a.usedBy } } : {}) }));
  }

  find(id: string): MailAccount | null {
    const a = this.data.accounts.find((x) => x.id === id);
    return a ? { ...a, ...(a.imap ? { imap: { ...a.imap } } : {}), ...(a.smtp ? { smtp: { ...a.smtp } } : {}), ...(a.pop ? { pop: { ...a.pop } } : {}), aliases: [...a.aliases], signatures: { ...a.signatures }, ...(a.usedBy ? { usedBy: { ...a.usedBy } } : {}) } : null;
  }

  /** Saves one new account; the caller has already checked it. */
  async add(account: MailAccount): Promise<void> {
    this.ensureLoaded();
    const next = { ...this.data, accounts: [...this.data.accounts, account] };
    const checked = FileSchema.safeParse(next);
    if (!checked.success) throw new MailSettingsError('invalid', checked.error.message);
    await writeJsonAtomic(this.file, checked.data);
    this.data = checked.data;
  }

  async replace(account: MailAccount): Promise<void> {
    this.ensureLoaded();
    const next = { ...this.data, accounts: this.data.accounts.map((a) => a.id === account.id ? account : a) };
    const checked = FileSchema.safeParse(next);
    if (!checked.success) throw new MailSettingsError('invalid', checked.error.message);
    await writeJsonAtomic(this.file, checked.data);
    this.data = checked.data;
  }

  async remove(id: string): Promise<void> {
    this.ensureLoaded();
    const next = { ...this.data, accounts: this.data.accounts.filter((a) => a.id !== id) };
    await writeJsonAtomic(this.file, next);
    this.data = next;
  }
}

export const newAccountId = (): string => randomUUID();
