import { join } from 'node:path';
import { domainToASCII } from 'node:url';
import { isIP } from 'node:net';
import { isAlwaysBlocked } from '../../shared/address.ts';
import type { Secrets } from '../../system/secrets.ts';
import { SecretError } from '../../system/secrets.ts';
import { MailSettings, newAccountId, type MailAccount, type MailAccountDraft, type MailAccountView, type MailClassifySettings, type MailOAuthSettings, type MailReplySettings, type MailServer } from './settings.ts';
import type { MailCorrection, MailRuleSettings } from './rules.ts';
import type { MailFilterRecord } from './filters/specs.ts';
import type { MailOAuth, MailOAuthAccount } from './oauth.ts';
import type { MailReach } from './lookup.ts';
import type { MailAccountReason } from '../../shared/mail.ts';
import { SIGNATURE_HTML_MAX, sanitizeSignatureHtml } from './outgoing-html/index.ts';

/**
 * The accounts of the mail module: they are read and written in `mail.json`; the password is
 * base64url in the secret store as `mail.<id>`, never in the file. The core puts `usedBy` and the
 * id; a caller cannot choose them.
 */
export type MailAccountErrorCode = 'bad-input' | 'exists' | 'not-found' | 'secrets' | 'limit' | 'oauth' | 'busy';
export class MailAccountError extends Error {
  readonly code: MailAccountErrorCode;
  constructor(code: MailAccountErrorCode, detail?: string) {
    super(detail ? `${code}: ${detail}` : code);
    this.name = 'MailAccountError';
    this.code = code;
  }
}

interface Preset {
  imap: MailServer; smtp: MailServer;
  /** Microsoft no longer takes a password: only with the account (the person's application). */
  oauthOnly?: true;
  /** The organisation a new application is asked for by default. */
  tenant?: string;
}
const implicit = (host: string, port = 993): MailServer => ({ host, port, tls: 'implicit' });
const starttls = (host: string, port = 587): MailServer => ({ host, port, tls: 'starttls' });
export const MAIL_PRESETS: Record<string, Preset> = {
  gmail: { imap: implicit('imap.gmail.com'), smtp: implicit('smtp.gmail.com', 465) },
  // Outlook.com sends through its own SMTP (support.microsoft.com, «POP, IMAP and SMTP settings for Outlook.com»).
  outlook: { imap: implicit('outlook.office365.com'), smtp: starttls('smtp-mail.outlook.com'), oauthOnly: true, tenant: 'consumers' },
  microsoft365: { imap: implicit('outlook.office365.com'), smtp: starttls('smtp.office365.com'), oauthOnly: true, tenant: 'organizations' },
  yahoo: { imap: implicit('imap.mail.yahoo.com'), smtp: implicit('smtp.mail.yahoo.com', 465) },
  icloud: { imap: implicit('imap.mail.me.com'), smtp: starttls('smtp.mail.me.com') },
  fastmail: { imap: implicit('imap.fastmail.com'), smtp: implicit('smtp.fastmail.com', 465) },
  gmx: { imap: implicit('imap.gmx.com'), smtp: starttls('smtp.gmx.com') },
  zoho: { imap: implicit('imap.zoho.com'), smtp: implicit('smtp.zoho.com', 465) },
  'zoho-eu': { imap: implicit('imap.zoho.eu'), smtp: implicit('smtp.zoho.eu', 465) },
};

/**
 * The SMTP hosts whose servers already keep a copy of what an SMTP client sends in Sent, so Battuta
 * must not append a second one. It is the host, not the provider's name: a `gmail` account pointed
 * at another SMTP does need the APPEND, and a `custom` one at Gmail's does not.
 *
 * Gmail is documented (support.google.com/mail/answer/78892). Microsoft 365 is documented
 * (learn.microsoft.com, «How to set up a multifunction device or application to send email»,
 * «Saves to Sent Items folder: Yes»). Outlook.com is the same kind of server, but no official page
 * states it: it is kept here as the likely behaviour, to be confirmed with a real account.
 */
export function smtpKeepsSent(host: string): boolean {
  const one = host.trim().toLowerCase();
  return one === 'smtp.gmail.com' || one === 'smtp.office365.com' || one === 'smtp-mail.outlook.com';
}

export interface MailAccountsDeps {
  home: string;
  secrets: Secrets;
  /** The person of this core: the owner put in `usedBy`. */
  principalId: string;
  now?: () => number;
  /** Signing in with the account (Microsoft): tokens for the accounts that have an application. */
  oauth?: MailOAuth;
  /** Tests only, in code: a provider's servers pointed at the local test servers. */
  presets?: Record<string, Partial<Pick<Preset, 'imap' | 'smtp'>>>;
  /** On a server: its mail servers on this computer or the private network only with «redes privadas» on. */
  reach?: MailReach;
}
interface FilledAccount {
  name: string; address: string; user: string; provider: string;
  imap: MailServer; smtp?: MailServer; oauth?: MailOAuthSettings; audience: 'person' | 'team';
  hiddenFolders: string[]; keepImported: number; sentFolder?: string; trashFolder?: string; archiveFolder?: string; spamFolder?: string; notices: 'important' | 'all' | 'none'; aliases: string[]; signatures: Record<string, string>; authservId?: string;
}

export class MailAccounts {
  private readonly d: MailAccountsDeps;
  private readonly settings: MailSettings;
  private chain: Promise<unknown> = Promise.resolve();
  private loaded = false;

  constructor(d: MailAccountsDeps) {
    this.d = d;
    this.settings = new MailSettings(join(d.home, 'mail.json'));
  }

  /** What every connection of these accounts may reach (connect.ts, the account check): absent on a person's own computer. */
  get reach(): MailReach | undefined { return this.d.reach; }

  /** Reads the file in the same queue as the writes: a load and a stop never cross. */
  load(): Promise<void> {
    return this.serial(async () => {
      this.loaded = false;
      await this.settings.load();
      this.loaded = true;
    });
  }

  /**
   * Drops what was read after every write already in flight: a stop that arrives during an add
   * waits for it, so the add cannot write an empty file. A later add sees it is not loaded.
   */
  release(): Promise<void> {
    return this.serial(async () => {
      this.loaded = false;
      this.settings.release();
    });
  }

  private ensureLoaded(): void { if (!this.loaded) throw new MailAccountError('bad-input', 'not loaded'); }

  accounts(): MailAccountView[] {
    this.ensureLoaded();
    return this.settings.accounts().map((a) => viewOf(a));
  }

  account(id: string): MailAccountView | null {
    this.ensureLoaded();
    const a = this.settings.find(id);
    return a ? viewOf(a) : null;
  }

  /** An account that signs in with the account: its password is never asked for nor stored. */
  add(draft: MailAccountDraft, password?: string): Promise<MailAccountView> {
    return this.serial(async () => {
    this.ensureLoaded();
    if (!draft || typeof draft !== 'object' || Array.isArray(draft)) throw new MailAccountError('bad-input', 'draft');
    if ('usedBy' in draft || 'audience' in draft) throw new MailAccountError('bad-input', 'owner');
    const limits = this.settings.limits();
    if (this.settings.accounts().length >= limits.accounts) throw new MailAccountError('limit');
    const filled = this.filled(draft);
    const existing = this.settings.accounts();
    this.checkAliases(filled, existing);
    if (existing.some((a) => a.address.toLowerCase() === filled.address.toLowerCase())) throw new MailAccountError('exists', 'address');
    const id = newAccountId();
    const account: MailAccount = {
      ...filled,
      id,
      usedBy: { kind: 'person', id: this.d.principalId },
      createdAt: (this.d.now ?? Date.now)(),
    };
    const secret = secretName(id);
    if (!account.oauth) {
      try {
        await this.d.secrets.set(secret, passwordValue(password ?? ''));
      } catch (e) {
        throw secretError(e);
      }
    }
    // A stop that emptied the settings while the secret was being written: do not write a file
    // that only has this account, and do not leave its secret behind.
    if (!this.loaded || !this.settings.isLoaded()) {
      await this.d.secrets.delete(secret).catch(() => {});
      throw new MailAccountError('bad-input', 'not loaded');
    }
    try {
      await this.settings.add(account);
    } catch (e) {
      await this.d.secrets.delete(secret).catch(() => {});
      throw e;
    }
    return viewOf(account);
    });
  }

  /**
   * What one account announces. A light save of its own, as `setClassify` is for the model: the
   * connection, its watcher and an import in flight are not stopped, and come back untouched.
   */
  setNotices(id: string, notices: 'important' | 'all' | 'none'): Promise<MailAccountView> {
    return this.serial(async () => {
      this.ensureLoaded();
      if (notices !== 'important' && notices !== 'all' && notices !== 'none') throw new MailAccountError('bad-input', 'notices');
      const current = this.settings.find(id);
      if (!current) throw new MailAccountError('not-found');
      const account: MailAccount = { ...current, notices };
      await this.settings.replace(account);
      return viewOf(account);
    });
  }

  /**
   * A signature per address of the account (its own and each alias), as cleaned HTML: an address
   * that is not the account's is refused, and an alias without one uses the main address's.
   */
  setSignatures(id: string, signatures: Record<string, string>): Promise<MailAccountView> {
    return this.serial(async () => {
      this.ensureLoaded();
      const current = this.settings.find(id);
      if (!current) throw new MailAccountError('not-found');
      if (!signatures || typeof signatures !== 'object' || Array.isArray(signatures)) throw new MailAccountError('bad-input', 'signatures');
      const allowed = new Set([current.address, ...current.aliases].map((a) => a.trim().toLowerCase()));
      const clean: Record<string, string> = {};
      for (const [address, value] of Object.entries(signatures)) {
        const key = address.trim().toLowerCase();
        if (!allowed.has(key)) throw new MailAccountError('bad-input', 'signature-address');
        if (typeof value !== 'string' || value.length > SIGNATURE_HTML_MAX) throw new MailAccountError('bad-input', 'signature');
        const html = sanitizeSignatureHtml(value);
        if (html) clean[key] = html;
      }
      const account: MailAccount = { ...current, signatures: clean };
      await this.settings.replace(account);
      return viewOf(account);
    });
  }

  edit(id: string, patch: Partial<MailAccountDraft>, password?: string): Promise<MailAccountView> {
    return this.serial(async () => {
    this.ensureLoaded();
    const current = this.settings.find(id);
    if (!current) throw new MailAccountError('not-found');
    if (!patch || typeof patch !== 'object' || Array.isArray(patch)) throw new MailAccountError('bad-input', 'patch');
    if ('usedBy' in patch) throw new MailAccountError('bad-input', 'owner');
    if ('audience' in patch) throw new MailAccountError('bad-input', 'owner');
    // An account an earlier version read by POP is only passed to IMAP or removed (pop-to-imap.ts).
    if (current.pop) throw new MailAccountError('bad-input', 'pop-unsupported');
    const providerChanged = patch.provider !== undefined && patch.provider !== current.provider;
    // A new provider brings its own servers: none of the old ones is inherited, not even the one
    // the caller did not mention, so no Gmail server can stay on a custom account.
    const base = {
      ...current,
      ...patch,
      ...(providerChanged ? { imap: patch.imap, smtp: patch.smtp } : {}),
    } as MailAccountDraft;
    const merged = this.filled(base);
    // A custom provider has no preset: after a change its outgoing server must be given, never
    // left as the old provider's.
    if (providerChanged && merged.provider === 'custom' && !patch.smtp) {
      throw new MailAccountError('bad-input', 'smtp');
    }
    this.checkAliases(merged, this.settings.accounts(), id);
    if (merged.address.toLowerCase() !== current.address.toLowerCase()
      && this.settings.accounts().some((a) => a.id !== id && a.address.toLowerCase() === merged.address.toLowerCase())) {
      throw new MailAccountError('exists', 'address');
    }
    const account: MailAccount = {
      ...current, ...merged, id, usedBy: current.usedBy, createdAt: current.createdAt,
      // Explicit: an emptied authserv-id is cleared, not inherited from `current`.
      authservId: merged.authservId,
      imap: { ...(providerChanged ? {} : current.imap), ...merged.imap },
      // Explicitly cleared, not left from `...current`: a provider change drops the old servers.
      smtp: merged.smtp ? { ...(providerChanged ? {} : current.smtp), ...merged.smtp } : undefined,
    };
    if (!merged.oauth) delete account.oauth;
    // The stored password only goes to the servers and the user it was saved for: a change of any of
    // them needs the password typed again, or the next connection would send it to the new server.
    // An account with the account has no password, and its servers are always the provider's.
    if (!account.oauth && password === undefined && signInChanged(current, account)) throw new MailAccountError('bad-input', 'password-needed');
    // The file first: a failed write leaves the old password in place, never a new secret for an
    // account that was not saved.
    const encoded = password === undefined || account.oauth ? null : passwordValue(password);
    await this.settings.replace(account);
    if (encoded !== null) {
      try { await this.d.secrets.set(secretName(id), encoded); } catch (e) { throw secretError(e); }
    }
    return viewOf(account);
    });
  }

  /**
   * An account an earlier version read by POP, now read by IMAP: `pop` goes and `imap` comes in one
   * write of mail.json, so a restart finds one or the other, never both. Its id, owner, aliases,
   * folders and application stay. A typed password replaces the stored one after the file, as in an
   * edit; without one the stored
   * password stays. If the typed one cannot be saved, the account is written back as it was (POP):
   * the old password must never go to a server chosen for the new one. The caller already signed in
   * to `imap`.
   */
  toImap(id: string, imap: MailServer, password?: string): Promise<MailAccountView> {
    return this.serial(async () => {
      this.ensureLoaded();
      const current = this.settings.find(id);
      if (!current) throw new MailAccountError('not-found');
      if (!current.pop) return viewOf(current);
      const account: MailAccount = { ...current, imap: server(imap) };
      delete account.pop;
      const encoded = password === undefined || account.oauth ? null : passwordValue(password);
      await this.settings.replace(account);
      if (encoded !== null) {
        try { await this.d.secrets.set(secretName(id), encoded); }
        catch (e) {
          await this.settings.replace(current);
          throw secretError(e);
        }
      }
      return viewOf(account);
    });
  }

  /** A provider's IMAP server (the tests' local one included), or null for «Otro». */
  presetImap(provider: string): MailServer | null {
    const imap = this.d.presets?.[provider]?.imap ?? MAIL_PRESETS[provider]?.imap;
    return imap ? { ...imap } : null;
  }

  remove(id: string): Promise<void> {
    return this.serial(async () => {
    this.ensureLoaded();
    const current = this.settings.find(id);
    if (!current) throw new MailAccountError('not-found');
    await this.settings.remove(id);
    // Its tokens and its application's secret go with it.
    if (current.oauth) await this.d.oauth?.forget(id).catch(() => {});
    try { await this.d.secrets.delete(secretName(id)); }
    catch (e) {
      // An environment store has no entries to delete: the account is gone, so the job is done.
      if (this.d.secrets.kind === 'env' || (e instanceof SecretError && e.code === 'read-only')) return;
      throw secretError(e);
    }
    });
  }

  /** The saved account and folder limits (20 and 10 by default). */
  limits(): { accounts: number; folders: number; perFolder: number; bodyDays: number } {
    this.ensureLoaded();
    return this.settings.limits();
  }

  /** The saved account and folder limits; a screen changes them from delivery 3 on. */
  setLimits(limits: { accounts?: number; folders?: number; perFolder?: number; bodyDays?: number }): Promise<void> {
    return this.serial(async () => {
      this.ensureLoaded();
      await this.settings.setLimits(limits);
    });
  }

  /** The hard-rule switches and list. */
  rules(): MailRuleSettings {
    this.ensureLoaded();
    return this.settings.rules();
  }

  /** Saves a rule change; the screen for it comes later. */
  setRules(patch: Partial<MailRuleSettings>): Promise<void> {
    return this.serial(async () => {
      this.ensureLoaded();
      await this.settings.setRules(patch);
    });
  }

  /** «Gente a la que he escrito»: on unless the person turned it off. */
  writtenOn(): boolean {
    this.ensureLoaded();
    return this.settings.writtenOn();
  }

  /** Saves the «gente a la que he escrito» switch. */
  setWritten(on: boolean): Promise<void> {
    return this.serial(async () => {
      this.ensureLoaded();
      await this.settings.setWritten(on);
    });
  }

  /** The person's criteria for the model; empty means only the rules. */
  criteria(): string {
    this.ensureLoaded();
    return this.settings.criteria();
  }

  setCriteria(criteria: string): Promise<void> {
    return this.serial(async () => {
      this.ensureLoaded();
      await this.settings.setCriteria(criteria);
    });
  }

  /** The model and daily budget, model null by default (rules only). */
  classify(): MailClassifySettings {
    this.ensureLoaded();
    return this.settings.classify();
  }

  setClassify(patch: { model?: string | null; budget?: { maxTokens?: number; maxUsd?: number | null }; ask?: 'little' | 'normal' | 'much'; reviewDays?: number; previousUntil?: number; preconnectMigrated?: boolean }): Promise<void> {
    return this.serial(async () => {
      this.ensureLoaded();
      await this.settings.setClassify(patch);
    });
  }

  /** The person's sender corrections. */
  corrections(): MailCorrection[] {
    this.ensureLoaded();
    return this.settings.corrections();
  }

  /** Saves the sender corrections. */
  setCorrections(corrections: MailCorrection[]): Promise<void> {
    return this.serial(async () => {
      this.ensureLoaded();
      await this.settings.setCorrections(corrections);
    });
  }

  /** The person's filters, in their order, as a copy. */
  filters(): MailFilterRecord[] {
    this.ensureLoaded();
    return this.settings.filters();
  }

  /**
   * One change of the filters, read and written without another write or a pass in between: the
   * screen's save, a warning and the last pass's counts never lose each other.
   */
  updateFilters(change: (filters: MailFilterRecord[]) => MailFilterRecord[]): Promise<MailFilterRecord[]> {
    return this.serial(async () => {
      this.ensureLoaded();
      const next = change(this.settings.filters());
      await this.settings.setFilters(next);
      return next;
    });
  }

  /** The supervised reply's settings; `model: null` means no draft is written. */
  reply(): MailReplySettings {
    this.ensureLoaded();
    return this.settings.reply();
  }

  /** Saves a reply setting. */
  setReply(patch: Partial<MailReplySettings>): Promise<void> {
    return this.serial(async () => {
      this.ensureLoaded();
      await this.settings.setReply(patch);
    });
  }

  /** The user and servers a draft would use, checked and filled from its provider, saving nothing. */
  preview(draft: MailAccountDraft): { user: string; imap: MailServer; smtp?: MailServer } {
    this.ensureLoaded();
    if (!draft || typeof draft !== 'object' || Array.isArray(draft)) throw new MailAccountError('bad-input', 'draft');
    const f = this.filled(draft);
    return { user: f.user, imap: f.imap, ...(f.smtp ? { smtp: f.smtp } : {}) };
  }

  /** The password for a connection, decoded from its base64url secret; never put it in a view. */
  async password(id: string): Promise<string> {
    this.ensureLoaded();
    let value: string | null;
    try { value = await this.d.secrets.get(secretName(id)); }
    catch (e) { throw secretError(e); }
    if (value === null || value === '') throw new MailAccountError('secrets', 'missing');
    return Buffer.from(value, 'base64url').toString('utf8');
  }

  /** Whether a password is there, without returning it. */
  async hasPassword(id: string): Promise<boolean> {
    return await this.passwordState(id) === 'present';
  }

  /**
   * `missing` is a mailbox without a usable secret (after a move); `locked` is a key store to unlock.
   * For an account with the account, the secret is its refresh token.
   */
  async passwordState(id: string): Promise<'present' | 'missing' | 'locked'> {
    this.ensureLoaded();
    const a = this.account(id);
    if (a?.oauth) return this.d.oauth ? await this.d.oauth.state(oauthAccountOf(a)) : 'missing';
    try { return (await this.d.secrets.get(secretName(id))) !== null ? 'present' : 'missing'; }
    catch (e) { return e instanceof SecretError && e.code === 'locked' ? 'locked' : 'missing'; }
  }

  /** Why a missing secret stops the account: no password, or a sign-in to do (and why). */
  missingReason(id: string): MailAccountReason {
    const a = this.account(id);
    if (!a?.oauth) return 'missing';
    const p = this.d.oauth?.problem(id) ?? 'sign-in';
    return p === 'admin' ? 'needs-admin' : p === 'app' ? 'bad-app' : 'needs-sign-in';
  }

  /**
   * What a connection signs in with: the password, or a token from the person's application.
   * `fresh` asks for a new token (the server refused the one it had).
   */
  async credential(id: string, fresh = false): Promise<MailCredential> {
    this.ensureLoaded();
    const a = this.account(id);
    if (a?.oauth) {
      if (!this.d.oauth) throw new MailAccountError('oauth', 'unavailable');
      return { password: '', accessToken: await this.d.oauth.accessToken(oauthAccountOf(a), fresh) };
    }
    return { password: await this.password(id) };
  }

  private checkAliases(filled: FilledAccount, existing: MailAccount[], id?: string): void {
    const own = filled.address.toLowerCase();
    const aliases = new Set(filled.aliases.map((a) => a.toLowerCase()));
    if (aliases.has(own)) throw new MailAccountError('bad-input', 'aliases');
    for (const a of existing) {
      if (a.id === id) continue;
      // An address is taken by an alias too, in both directions.
      if (a.aliases.some((x) => x.toLowerCase() === own)) throw new MailAccountError('exists', 'address');
      const taken = new Set([a.address.toLowerCase(), ...a.aliases.map((x) => x.toLowerCase())]);
      for (const alias of aliases) if (taken.has(alias)) throw new MailAccountError('exists', 'aliases');
    }
  }

  private async serial<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.chain.then(fn, fn);
    this.chain = run.catch(() => {});
    return run;
  }

  private filled(draft: MailAccountDraft): FilledAccount {
    const name = clean(draft.name, 100);
    if (!name) throw new MailAccountError('bad-input', 'name');
    const address = addressOf(draft.address);
    const user = clean(draft.user, 320);
    if (!user) throw new MailAccountError('bad-input', 'user');
    const provider = clean(draft.provider, 40).toLowerCase() || 'custom';
    const preset = this.d.presets?.[provider] ? { ...MAIL_PRESETS[provider], ...this.d.presets[provider] } as Preset : MAIL_PRESETS[provider];
    let oauth: MailOAuthSettings | undefined;
    if (preset?.oauthOnly) {
      // Microsoft: only with the person's application. Without its id there is nothing to sign in with.
      if (!draft.oauth || typeof draft.oauth !== 'object') throw new MailAccountError('oauth', provider);
      const clientId = clean(draft.oauth.clientId, 200);
      if (!/^[A-Za-z0-9-]{8,100}$/.test(clientId)) throw new MailAccountError('bad-input', 'client-id');
      const tenant = clean(draft.oauth.tenant ?? '', 200) || preset.tenant || 'common';
      if (!/^[A-Za-z0-9][A-Za-z0-9.-]{0,199}$/.test(tenant)) throw new MailAccountError('bad-input', 'tenant');
      const expires = draft.oauth.secretExpiresAt;
      if (expires !== undefined && expires !== null && (!Number.isFinite(expires) || expires < 0)) throw new MailAccountError('bad-input', 'secret-expires');
      oauth = { provider: 'microsoft', clientId, tenant, ...(typeof expires === 'number' ? { secretExpiresAt: expires } : {}) };
    }
    // The token of a sign-in only goes to the provider's own servers: they are never the caller's.
    const servers = oauth ? { imap: undefined, smtp: undefined } : draft;
    // Mail is read by IMAP only: a draft that still asks for POP is refused, never half saved.
    const old = draft as { receiver?: unknown; pop?: unknown };
    if (old.receiver === 'pop' || old.pop) throw new MailAccountError('bad-input', 'pop-unsupported');
    // A known provider fills the IMAP server.
    const imap = servers.imap ? server(servers.imap) : preset ? server(preset.imap) : undefined;
    const smtp = servers.smtp ? server(servers.smtp) : preset ? server(preset.smtp) : undefined;
    if (!imap) throw new MailAccountError('bad-input', 'imap');
    const audience = draft.audience === 'team' ? 'team' : 'person';
    if (draft.hiddenFolders !== undefined && (!Array.isArray(draft.hiddenFolders) || draft.hiddenFolders.some((f) => typeof f !== 'string'))) {
      throw new MailAccountError('bad-input', 'hiddenFolders');
    }
    const hiddenFolders = (draft.hiddenFolders ?? []).map((f) => clean(f, 255));
    if (hiddenFolders.some((f) => !f) || hiddenFolders.length > 1_000 || new Set(hiddenFolders).size !== hiddenFolders.length) {
      throw new MailAccountError('bad-input', 'hiddenFolders');
    }
    const keepImported = draft.keepImported ?? 5_000;
    if (!Number.isInteger(keepImported) || keepImported < 1 || keepImported > 100_000) throw new MailAccountError('bad-input', 'keepImported');
    if (draft.aliases !== undefined && !Array.isArray(draft.aliases)) throw new MailAccountError('bad-input', 'aliases');
    const aliases = (draft.aliases ?? []).map((a) => addressOf(a));
    const authservId = draft.authservId ? hostName(draft.authservId) : undefined;
    if (aliases.length > 20 || new Set([address, ...aliases].map((a) => a.toLowerCase())).size !== aliases.length + 1) throw new MailAccountError('bad-input', 'aliases');
    const folderName = (value: string | undefined, what: string): string | undefined => {
      if (value === undefined) return undefined;
      const name = clean(value, 255);
      if (!name) throw new MailAccountError('bad-input', what);
      return name;
    };
    const sentFolder = folderName(draft.sentFolder, 'sentFolder');
    const trashFolder = folderName(draft.trashFolder, 'trashFolder');
    const archiveFolder = folderName(draft.archiveFolder, 'archiveFolder');
    const spamFolder = folderName(draft.spamFolder, 'spamFolder');
    return {
      name, address, user, provider, imap, ...(smtp ? { smtp } : {}), ...(oauth ? { oauth } : {}), audience, hiddenFolders, keepImported,
      ...(sentFolder ? { sentFolder } : {}), ...(trashFolder ? { trashFolder } : {}), ...(archiveFolder ? { archiveFolder } : {}), ...(spamFolder ? { spamFolder } : {}),
      notices: draft.notices === 'all' || draft.notices === 'none' ? draft.notices : 'important',
      aliases,
      signatures: {},
      ...(authservId ? { authservId } : {}),
    };
  }
}

/** What the IMAP and SMTP clients take: a password, or a token for XOAUTH2. */
export interface MailCredential { password: string; accessToken?: string }

/** The account as the sign-in needs it. */
export function oauthAccountOf(a: MailAccountView): MailOAuthAccount {
  return { id: a.id, address: a.address, oauth: a.oauth! };
}

const serverKey = (s?: MailServer): string => (s ? `${s.host}:${s.port}:${s.tls}` : '');

/** Whether the user or any server the password is sent to changed between two versions of an account. */
export function signInChanged(a: { user: string; imap?: MailServer; smtp?: MailServer }, b: { user: string; imap?: MailServer; smtp?: MailServer }): boolean {
  return a.user !== b.user || serverKey(a.imap) !== serverKey(b.imap) || serverKey(a.smtp) !== serverKey(b.smtp);
}

function viewOf(a: MailAccount): MailAccountView {
  return {
    id: a.id, name: a.name, address: a.address, user: a.user, provider: a.provider, ...(a.imap ? { imap: { ...a.imap } } : {}),
    ...(a.smtp ? { smtp: { ...a.smtp } } : {}), ...(a.pop ? { pop: { ...a.pop } } : {}),
    ...(a.oauth ? { oauth: { ...a.oauth } } : {}),
    audience: a.audience, hiddenFolders: [...a.hiddenFolders], keepImported: a.keepImported, notices: a.notices ?? 'important',
    ...(a.sentFolder ? { sentFolder: a.sentFolder } : {}), ...(a.trashFolder ? { trashFolder: a.trashFolder } : {}), ...(a.archiveFolder ? { archiveFolder: a.archiveFolder } : {}), ...(a.spamFolder ? { spamFolder: a.spamFolder } : {}),
    aliases: [...a.aliases], signatures: { ...a.signatures }, ...(a.authservId ? { authservId: a.authservId } : {}), usedBy: a.usedBy ? { ...a.usedBy } : null, createdAt: a.createdAt ?? 0,
  };
}

/** A server as an account may save it: a real host, a port, a TLS mode; plain only on this machine. */
export function checkedServer(s: MailServer): MailServer { return server(s); }

function server(s: MailServer): MailServer {
  if (!s || typeof s !== 'object') throw new MailAccountError('bad-input', 'server');
  const host = hostName(s.host);
  // The machine's link and the cloud's credential endpoint are never a mail server.
  if (isAlwaysBlocked(host)) throw new MailAccountError('bad-input', 'host');
  if (!Number.isInteger(s.port) || s.port < 1 || s.port > 65_535) throw new MailAccountError('bad-input', 'port');
  if (s.tls !== 'implicit' && s.tls !== 'starttls' && s.tls !== 'plain') throw new MailAccountError('bad-input', 'tls');
  if (s.tls === 'plain' && !/^(localhost|127\.0\.0\.1|::1)$/i.test(host)) throw new MailAccountError('bad-input', 'plain');
  return { host, port: s.port, tls: s.tls };
}

function hostName(v: unknown): string {
  if (typeof v !== 'string') throw new MailAccountError('bad-input', 'host');
  const raw = v.trim();
  if (!raw || /[\u0000-\u001f\u007f\s/]/.test(raw)) throw new MailAccountError('bad-input', 'host');
  const bracketed = /^\[([^\]]+)\]$/.exec(raw);
  if (bracketed && isIP(bracketed[1]!)) return bracketed[1]!;
  if (isIP(raw)) return raw;
  if (/[#?@:/]/.test(raw)) throw new MailAccountError('bad-input', 'host');
  const ascii = domainToASCII(raw);
  if (!ascii || ascii.length > 253) throw new MailAccountError('bad-input', 'host');
  const labels = ascii.split('.');
  if (labels.some((l) => !l || l.length > 63 || !/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/i.test(l))) throw new MailAccountError('bad-input', 'host');
  return ascii.toLowerCase();
}

function addressOf(v: unknown): string {
  if (typeof v !== 'string') throw new MailAccountError('bad-input', 'address');
  const text = clean(v, 320);
  const m = /^([^@\s]+)@([^@\s]+)$/.exec(text);
  if (!m) throw new MailAccountError('bad-input', 'address');
  const local = m[1]!;
  // The same local part the wire takes: printable ASCII, no leading, trailing or double dot.
  if (local.length > 64 || !/^[A-Za-z0-9!#$%&'*+/=?^_`{|}~.-]+$/.test(local)
    || local.startsWith('.') || local.endsWith('.') || local.includes('..')) throw new MailAccountError('bad-input', 'address');
  return `${local}@${hostName(m[2]!)}`;
}

function passwordValue(password: string): string {
  if (typeof password !== 'string' || !password || password.length > 1024) throw new MailAccountError('bad-input', 'password');
  return Buffer.from(password, 'utf8').toString('base64url');
}

function secretError(e: unknown): Error {
  if (e instanceof MailAccountError) return e;
  if (e instanceof SecretError) return new MailAccountError('secrets', e.code);
  return new MailAccountError('secrets');
}

function secretName(id: string): string { return `mail.${id}`; }

function clean(v: string, max: number): string {
  if (typeof v !== 'string') return '';
  if (/[\u0000-\u001f\u007f]/.test(v)) throw new MailAccountError('bad-input', 'control');
  return v.trim().slice(0, max);
}
