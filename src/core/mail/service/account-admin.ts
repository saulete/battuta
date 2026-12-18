/**
 * The accounts as the person manages them: checking one before saving it, where an address's mail
 * lives, and adding, editing and removing an account with its password, its application's secret,
 * its mail, its drafts, its sent copies and its grants.
 */
import type { MailAccountReason, MailCheckView, MailHostProvider } from '../../../shared/mail.ts';
import { MailAccountError, type MailAccounts, signInChanged } from '../accounts.ts';
import { checkMailServers, mailReason } from '../check.ts';
import type { MailImports } from '../import.ts';
import { mailProviderOf } from '../mx.ts';
import { MailOAuthError } from '../oauth.ts';
import { MailSettingsError, type MailAccountDraft, type MailAccountView } from '../settings.ts';
import type { MailIo } from './deps.ts';
import type { MailWatches } from './watches.ts';

/**
 * The service's own door for what an account keeps of itself (what it announces and the signature of
 * each of its addresses) and for taking it out. It lives here, with the piece that does the work, and
 * the service inherits it: the door stays one and the service does not grow a line per save.
 */
export abstract class MailAccountDoor {
  protected abstract readonly admin: MailAccountAdmin;

  /** What an account announces: a light save that leaves its connection and import alone. */
  setAccountNotices(id: string, notices: 'important' | 'all' | 'none'): Promise<MailAccountView> {
    return this.admin.setNotices(id, notices);
  }

  /** The signature of each address of the account: its own light save, as the notices are. */
  setAccountSignatures(id: string, signatures: Record<string, string>): Promise<MailAccountView> {
    return this.admin.setSignatures(id, signatures);
  }

  /** Takes the account out: its watcher, its rows, its files, its secret and its grants. */
  removeAccount(id: string): Promise<void> {
    return this.admin.removeAccount(id);
  }
}

/** What only the accounts read of the service: the import set when the store opens, and its opening. */
export interface MailAccountAdminNeeds {
  imports(): MailImports | null;
  /** Opens the data store once; concurrent callers wait for the same opening. */
  openStore(): Promise<void>;
}

export class MailAccountAdmin {
  private readonly io: MailIo;
  private readonly watches: MailWatches;
  private readonly needs: MailAccountAdminNeeds;
  /** The accounts and servers being checked now, when each was last checked, and how many run. */
  private readonly checking = new Set<string>();
  private readonly lastCheck = new Map<string, number>();
  private checksRunning = 0;

  constructor(io: MailIo, watches: MailWatches, needs: MailAccountAdminNeeds) {
    this.io = io;
    this.watches = watches;
    this.needs = needs;
  }

  /**
   * Signs in to an account's servers without saving anything: a new one with its password, or a
   * saved one with the password typed now or, if none, the one in the store. Nothing is read or sent.
   */
  async checkAccount(draft: MailAccountDraft, password?: string, id?: string): Promise<MailCheckView> {
    if (!this.io.started()) throw new MailSettingsError('not-loaded');
    let filled: ReturnType<MailAccounts['preview']>;
    try { filled = this.io.accounts.preview(draft); }
    catch (e) {
      if (e instanceof MailAccountError && e.code === 'oauth') return { receive: { ok: false, reason: 'needs-sign-in' }, send: null };
      throw e;
    }
    const keys = [id ? `account:${id}` : '', ...[filled.imap, filled.smtp].filter(Boolean).map((s) => `server:${s!.host}`)].filter(Boolean);
    return await this.gated(keys, () => this.checkNow(filled, password, id));
  }

  /**
   * Runs a sign-in attempt (checking an account, «Pasar a IMAP») outside the service's queue, one at
   * a time per account and per server, with a short gap between two of the same and a few at once in
   * all: servers lock accounts that try too often. Too soon throws `busy`.
   */
  async gated<T>(keyList: string[], run: () => Promise<T>): Promise<T> {
    const keys = [...new Set(keyList)];
    const now = (this.io.d.now ?? Date.now)();
    const gap = this.io.d.checkGapMs ?? 2_000;
    if (this.checksRunning >= 3 || keys.some((k) => this.checking.has(k) || now - (this.lastCheck.get(k) ?? -Infinity) < gap)) {
      throw new MailAccountError('busy', 'check');
    }
    for (const k of keys) this.checking.add(k);
    this.checksRunning++;
    try {
      return await run();
    } finally {
      this.checksRunning--;
      // The gap counts from when it ended: a slow server does not let the next attempt in sooner.
      const ended = (this.io.d.now ?? Date.now)();
      for (const k of keys) { this.checking.delete(k); this.lastCheck.set(k, ended); }
      if (this.lastCheck.size > 500) for (const [k, at] of this.lastCheck) if (ended - at >= gap) this.lastCheck.delete(k);
    }
  }

  private async checkNow(filled: ReturnType<MailAccounts['preview']>, password?: string, id?: string): Promise<MailCheckView> {
    const saved = id ? this.io.accounts.account(id) : null;
    if (saved?.oauth) {
      // With the account: a token from the person's application, once signed in; nothing to type.
      try { return await checkMailServers(filled, await this.io.accounts.credential(saved.id), { ...(this.io.d.checkTimeoutMs ? { timeoutMs: this.io.d.checkTimeoutMs } : {}), ...(this.io.accounts.reach ? { reach: this.io.accounts.reach } : {}) }); }
      catch (e) { return { receive: { ok: false, reason: mailReason(e) === 'other' ? 'needs-sign-in' : mailReason(e) as MailAccountReason }, send: null }; }
    }
    let secret = password;
    if (!secret) {
      if (!saved) throw new MailAccountError('bad-input', 'password');
      // The stored password only goes to the servers it was saved for: a check never sends it to a
      // new server or user without the person typing it again.
      if (signInChanged(saved, filled)) throw new MailAccountError('bad-input', 'password-needed');
      try { secret = await this.io.accounts.password(id!); }
      catch (e) { return { receive: { ok: false, reason: mailReason(e) }, send: null }; }
    }
    return await checkMailServers(filled, secret, { ...(this.io.d.checkTimeoutMs ? { timeoutMs: this.io.d.checkTimeoutMs } : {}), ...(this.io.accounts.reach ? { reach: this.io.accounts.reach } : {}) });
  }

  /** Where an address's mail lives, from its domain's MX with the system's resolver; null if unknown. */
  async providerOf(address: string): Promise<{ provider: MailHostProvider; mx: string } | null> {
    if (!this.io.started()) throw new MailSettingsError('not-loaded');
    return await mailProviderOf(address, this.io.d.resolveMx ? { resolveMx: this.io.d.resolveMx } : {});
  }

  /** Only a server's application has a secret: on a desktop it is a public client, and one sent is refused. */
  private checkSecretPlace(clientSecret?: string): void {
    if (clientSecret && !this.io.d.isServer?.()) throw new MailAccountError('bad-input', 'client-secret-desktop');
  }

  /** Adds an account and starts its watcher; the caller already checked the password. */
  addAccount(draft: MailAccountDraft, password?: string, clientSecret?: string): Promise<MailAccountView> {
    return this.io.serial(async () => {
      this.checkSecretPlace(clientSecret);
      const account = await this.io.accounts.add(draft, password);
      if (account.oauth && clientSecret) {
        // The application's secret (a server's) goes to the store; if it cannot, the account does not stay half made.
        try { await this.io.oauth.setClientSecret(account.id, clientSecret); }
        catch (e) { await this.io.accounts.remove(account.id).catch(() => {}); throw e instanceof MailOAuthError ? new MailAccountError('bad-input', 'client-secret') : e; }
      }
      if (this.io.started()) {
        if (!this.io.prepared()) await this.needs.openStore();
        this.watches.startWatch(account.id);
      }
      return account;
    });
  }

  /** Edits an account, stopping its watcher, and starts it again even if the edit fails. */
  editAccount(id: string, patch: Partial<MailAccountDraft>, password?: string, clientSecret?: string): Promise<MailAccountView> {
    this.watches.cut(id);
    return this.io.serial(async () => {
      this.checkSecretPlace(clientSecret);
      await this.watches.stopWatch(id);
      await this.needs.imports()?.stopAccount(id);
      const before = this.io.accounts.account(id);
      try {
        const account = await this.io.accounts.edit(id, patch, password);
        if (account.oauth && clientSecret) {
          try { await this.io.oauth.setClientSecret(id, clientSecret); }
          catch (e) { throw e instanceof MailOAuthError ? new MailAccountError('bad-input', 'client-secret') : e; }
        }
        // Another application or provider: the tokens of the old one are not used again.
        if (before?.oauth && (!account.oauth || before.oauth.clientId !== account.oauth.clientId || before.oauth.tenant !== account.oauth.tenant)) await this.io.oauth.signOut(id);
        // The account changed: how it keeps tags is found out again, and what lived only here waits.
        await this.io.tags()?.forgetMode(id).catch((e: unknown) => {
          this.io.d.log?.(`mail tags ${id}: mode not cleared after edit: ${e instanceof Error ? e.message : String(e)}`);
        });
        if (before && this.connectionChanged(before, account) && this.io.store?.isOpen()) await this.io.store.clearState(id);
        // Another user or receiving server is another mailbox: its sent copies are not this one's.
        if (before && this.mailboxChanged(before, account) && this.io.sentStore?.isOpen()) await this.io.sentStore.deleteAccount(id);
        this.io.sync()?.forget(id);
        this.watches.startWatch(id);
        return account;
      } catch (e) {
        this.watches.startWatch(id);
        throw e;
      }
    });
  }

  /** What an account announces: its own light save, which never stops its watcher or its import. */
  setNotices(id: string, notices: 'important' | 'all' | 'none'): Promise<MailAccountView> {
    if (!this.io.started()) throw new MailSettingsError('not-loaded');
    return this.io.accounts.setNotices(id, notices);
  }

  /** The signature of each of its addresses: its own light save, as the notices are. */
  setSignatures(id: string, signatures: Record<string, string>): Promise<MailAccountView> {
    if (!this.io.started()) throw new MailSettingsError('not-loaded');
    return this.io.accounts.setSignatures(id, signatures);
  }

  /** Removes an account: stop its watcher, delete its rows and marks, then the account and secret. */
  removeAccount(id: string): Promise<void> {
    // A check in flight for this account ends before its rows are deleted, never after.
    this.watches.cut(id);
    return this.io.serial(async () => {
      await this.watches.stopWatch(id);
      await this.needs.imports()?.stopAccount(id);
      // Its writer stops: what waited for the account goes with its marks, never sent.
      await this.io.flags()?.stopAccount(id);
      await this.io.tags()?.stopAccount(id);
      try {
        // The rows are only reachable when the store was opened; the account still goes if not.
        if (this.io.store?.isOpen()) await this.io.store.deleteAccount(id);
        if (this.io.draftStore?.isOpen()) await this.io.draftStore.deleteAccount(id);
        if (this.io.attachments?.isOpen()) await this.io.attachments.removeAccount(id);
        if (this.io.sentStore?.isOpen()) await this.io.sentStore.deleteAccount(id);
        if (this.io.tags()?.isOpen()) await this.io.tags()!.deleteAccount(id);
        await this.io.accounts.remove(id);
        // Its grants go with it, as a connector's do; the person's other mailboxes are not touched.
        await this.io.d.access?.clear((g) => g.subject.kind === 'mailbox' && g.subject.id === id);
        this.io.sync()?.forget(id);
        this.needs.imports()?.forget(id);
      } catch (e) {
        if (this.io.started() && this.io.sync()) this.watches.startWatch(id);
        throw e;
      }
    });
  }

  /** A different user or receiving server is another mailbox, with its own read state and sent mail. */
  private mailboxChanged(before: MailAccountView, after: MailAccountView): boolean {
    const receiver = (a: MailAccountView): string => a.imap ? `imap:${a.imap.host}:${a.imap.port}:${a.imap.tls}` : '';
    return before.user !== after.user || receiver(before) !== receiver(after);
  }

  /** Another mailbox starts the UID state from the first window; the folders keep their own state. */
  private connectionChanged(before: MailAccountView, after: MailAccountView): boolean {
    return this.mailboxChanged(before, after);
  }
}
