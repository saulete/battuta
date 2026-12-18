import type { ConnectionOptions } from 'node:tls';
import type { MailAccountReason, ParsedMail } from '../../shared/mail.ts';
import type { MailAccess } from './access.ts';
import { ImapClient, ImapError } from './imap.ts';
import { parseMail, MAX_MAIL_BYTES } from './mime.ts';
import { MailAccounts } from './accounts.ts';
import { mailReason } from './check.ts';
import { connectImap } from './connect.ts';
import { sentFolderOf } from './actions.ts';
import { sentSnippet, type MailSentMessage, type MailSentStore } from './sent.ts';
import type { MailAccountView } from './settings.ts';
import { MailStore, type MailStoredMessage } from './store.ts';
import { MAIL_WINDOW_KEEP } from './store/specs.ts';
import type { MailRuleKnown } from './rules.ts';
import { condstore } from './flags.ts';
import { isGmail } from './tags/index.ts';
import { syncFolder } from './sync-folder.ts';
import { decodeModifiedUtf7, folderTree, foldersToSync, inboxFolder } from './folders.ts';
import { folderStatus, type MailFolderStatus } from './status.ts';

/**
 * One account's recent mail: a first window from the newest UID, then only what is new. Rows, marks
 * and the UID state go in the same batch, a few messages at a time and newest first, so a stop or a
 * crash keeps what was already stored. IDLE waits on the same connection that reads; without IDLE a
 * light pass runs every minute. A `UIDVALIDITY` change reads the window again and the deterministic
 * id updates the UID instead of adding a row. After a folder's new mail, its window's read and star
 * are read back (flags.ts): only what changed with CONDSTORE, the whole window without it.
 *
 * It reads only: `EXAMINE`, `BODY.PEEK` and `FETCH … FLAGS`, never `STORE`, `MOVE` or `EXPUNGE`.
 */
export interface MailSyncOptions {
  accounts: MailAccounts;
  store: MailStore;
  /** What the person sent: its Sent folder is read in the same pass, read-only. */
  sent?: MailSentStore;
  /** The free rules' facts for an account: addresses written to and threads answered or made important. */
  known?: (account: string) => Promise<MailRuleKnown>;
  /** Battuta's permissions: a person's `no` to seeing a mailbox stops its sync. */
  access?: MailAccess;
  /** The person of this core: whom the mail app works for when it reads. */
  personId?: string;
  /** Tests bring their own parser; production uses the worker. */
  parse?: (raw: Buffer) => Promise<ParsedMail>;
  /** TLS options for the local test server; production never sets `rejectUnauthorized: false`. */
  tls?: ConnectionOptions;
  commandTimeoutMs?: number;
  /** The IDLE wait before renewing; 25 minutes, under the 29 of the servers. */
  idleMs?: number;
  /** The fallback when IDLE is not offered. */
  pollMs?: number;
  /** A message over this size is skipped before its body is fetched (10 MB by default). */
  maxMessageBytes?: number;
  /** A transient error is retried this many times for one UID before it is skipped. */
  maxMessageRetries?: number;
  /** How often a locked secret store is asked again while the watcher waits. */
  lockRetryMs?: number;
  /** Growing waits after a network error; the last one repeats, with jitter, up to 15 minutes. */
  backoffMs?: number[];
  now?: () => number;
  sleep?: (ms: number, signal: AbortSignal) => Promise<void>;
  log?: (line: string) => void;
  random?: () => number;
  /** Runs after a completed pass, with the messages already in the store (the classifier). */
  afterPass?: (accountId: string) => Promise<void> | void;
  /** The account's state or reason changed: the screens read it again. */
  onStatus?: (accountId: string) => void;
  /**
   * The person's own tags in the account: the keywords a flags read brings, the labels of a Gmail
   * folder, the folders that are a tag (never shown as two things) and a mode to find out again.
   */
  tags?: {
    syncKeywords: (account: string, rows: Array<{ id: string; threadKey: string; messageId: string; keywords: string[] }>, readAt: number) => Promise<number>;
    syncGmail: (account: string, client: ImapClient, folder: string, uidValidity: number, rows: Array<{ id: string; uid: number; threadKey: string; messageId: string }>, readAt: number) => Promise<number>;
    tagFolders: (account: string) => Promise<string[]>;
    forgetMode: (account: string) => Promise<number>;
  };
}

/** `needs-action`: stopped until the person does something; `reason` says what. */
export type MailSyncState = 'idle' | 'syncing' | 'waiting' | 'needs-action' | 'no-access';
export interface MailSyncStatus {
  state: MailSyncState;
  /** Why it stopped or waits: the screen puts it in plain words and offers the way out. */
  reason?: MailAccountReason;
  error?: string;
  retryAt?: number;
  lastSyncAt?: number;
}

export interface MailSyncPass {
  account: string;
  folders: number;
  fetched: number;
  stored: number;
  updated: number;
  skipped: number;
  /** The person said no to reading it: nothing was opened. */
  denied?: boolean;
}

export class MailSync {
  private readonly o: MailSyncOptions;
  private readonly parse: (raw: Buffer) => Promise<ParsedMail>;
  private readonly now: () => number;
  private readonly sleep: (ms: number, signal: AbortSignal) => Promise<void>;
  private readonly random: () => number;
  private readonly statuses = new Map<string, MailSyncStatus>();
  private readonly failures = new Map<string, number>();

  constructor(o: MailSyncOptions) {
    this.o = o;
    this.parse = o.parse ?? ((raw) => parseMail(raw));
    this.now = o.now ?? Date.now;
    this.sleep = o.sleep ?? abortableSleep;
    this.random = o.random ?? Math.random;
  }

  /** The state the screen shows: idle, syncing, waiting after an error, or a password to fix. */
  status(accountId: string): MailSyncStatus | null {
    return this.statuses.get(accountId) ?? null;
  }

  forget(accountId: string): void { this.statuses.delete(accountId); }

  /** One pass over the account's folders, in small batches; a stop is heard between messages. */
  async pass(accountId: string, signal?: AbortSignal): Promise<MailSyncPass> {
    const account = this.o.accounts.account(accountId);
    if (!account) throw new Error(`mail sync: no account ${accountId}`);
    if (!account.imap) throw new Error('mail sync: the account has no IMAP');
    if (this.denied(account)) return { account: account.id, folders: 0, fetched: 0, stored: 0, updated: 0, skipped: 0, denied: true };
    const client = await this.connect(account);
    try {
      return await this.passWithClient(client, account, signal);
    } finally {
      await client.logout().catch(() => {});
    }
  }

  /** The person said no to reading this mailbox (its `see`): nothing is opened. */
  private denied(account: MailAccountView): boolean {
    if (!this.o.access || !this.o.personId) return false;
    return this.o.access.check(account, { kind: 'app', id: 'mail', for: this.o.personId }, 'see').decision === 'no';
  }

  /**
   * A pass, then wait on the same connection: after the EXAMINE, a `uidNext` past `lastUid + 1`
   * means a message arrived between the pass and IDLE, so another pass runs before waiting. A
   * missing account ends the loop; a bad password or no secret stops it for the screen.
   */
  async watch(accountId: string, signal: AbortSignal): Promise<void> {
    let attempt = 0;
    while (!signal.aborted) {
      const account = this.o.accounts.account(accountId);
      if (!account) { this.statuses.delete(accountId); return; }
      if (this.denied(account)) { this.setStatus(accountId, 'no-access', 'denied'); return; }
      // A new attempt after an error keeps «waiting» and its reason until it gets in: the screens do
      // not blink between two tries.
      if (this.statuses.get(accountId)?.state !== 'waiting') this.setStatus(accountId, 'syncing');
      let client: ImapClient | null = null;
      try {
        let secret = await this.o.accounts.passwordState(accountId);
        if (secret === 'locked') {
          // The key store may be unlocked later; keep the state and ask again instead of stopping.
          this.setStatus(accountId, 'needs-action', undefined, undefined, undefined, 'locked');
          for (;;) {
            await this.sleep(this.o.lockRetryMs ?? 30_000, signal);
            secret = await this.o.accounts.passwordState(accountId);
            if (secret === 'present') break;
            if (secret === 'missing') { this.setStatus(accountId, 'needs-action', undefined, undefined, undefined, this.o.accounts.missingReason(accountId)); return; }
          }
        } else if (secret !== 'present') {
          this.setStatus(accountId, 'needs-action', undefined, undefined, undefined, this.o.accounts.missingReason(accountId));
          return;
        }
        client = await this.connect(account);
        const good = (): void => { attempt = 0; this.setStatus(accountId, 'idle', undefined, undefined, this.now()); };
        await this.watchOnce(client, account, signal, good);
      } catch (e) {
        if (signal.aborted) return;
        if (e instanceof ImapError && e.code === 'idle-timeout') { attempt = 0; continue; }
        const reason = mailReason(e, account.imap?.host, !!account.oauth);
        // A refusal, a missing secret or a provider that wants its own sign-in is not retried alone:
        // the same password would be refused again, and some servers lock an account for that. A
        // store that was locked when the password was read waits and asks again.
        if (reason === 'rejected' || reason === 'needs-sign-in' || reason === 'needs-admin' || reason === 'bad-app' || reason === 'missing') {
          this.setStatus(accountId, 'needs-action', undefined, undefined, undefined, reason);
          return;
        }
        const wait = this.waitFor(attempt++);
        this.setStatus(accountId, 'waiting', e instanceof Error ? e.message : String(e), this.now() + wait, undefined, reason === 'other' ? undefined : reason);
        this.o.log?.(`mail ${accountId}: ${e instanceof Error ? e.message : String(e)}; retrying in ${wait} ms`);
        await this.sleep(wait, signal).catch(() => {});
      } finally {
        client?.close();
      }
    }
  }

  private async watchOnce(client: ImapClient, account: MailAccountView, signal: AbortSignal, good: () => void): Promise<void> {
    // One connection: the first pass, then the gap check, then IDLE on the inbox. A `no` to
    // reading that arrives while it runs stops it here, not at the next start.
    if (this.stopped(await this.passWithClient(client, account, signal), account)) return;
    good();
    if (await this.caughtUp(client, account, signal)) return;
    const first = await this.inboxOf(account.id) ?? 'INBOX';
    if (!client.capabilities().includes('IDLE')) {
      for (;;) {
        await this.sleep(this.o.pollMs ?? 60_000, signal);
        if (this.denied(account)) { this.setStatus(account.id, 'no-access', 'denied'); return; }
        if (this.stopped(await this.passWithClient(client, account, signal), account)) return;
        good();
        if (await this.caughtUp(client, account, signal)) return;
      }
    }
    const idleMs = this.o.idleMs ?? 25 * 60_000;
    for (;;) {
      if (signal.aborted) return;
      await client.examine(first);
      const before = this.now();
      await client.idle(signal, idleMs);
      // A suspension can make the wall clock jump past the IDLE deadline: reconnect and catch up.
      if (this.now() - before > idleMs + 60_000) return;
      if (this.denied(account)) { this.setStatus(account.id, 'no-access', 'denied'); return; }
      if (this.stopped(await this.passWithClient(client, account, signal), account)) return;
      good();
      if (await this.caughtUp(client, account, signal)) return;
    }
  }

  /** After a pass, another one if the inbox's unfinished window or `uidNext` says so; at most three. */
  private async caughtUp(client: ImapClient, account: MailAccountView, signal: AbortSignal): Promise<boolean> {
    const first = await this.inboxOf(account.id) ?? 'INBOX';
    for (let n = 0; n < 3; n++) {
      const box = await client.examine(first);
      const state = await this.o.store.state(account.id, first);
      if (!state || (state.backfillBelow ?? 0) > 0 || box.uidNext > state.lastUid + 1) {
        if (this.stopped(await this.passWithClient(client, account, signal), account)) return true;
        continue;
      }
      return false;
    }
    return false;
  }

  /** The account's inbox as its last LIST left it; `INBOX` until the catalogue exists. */
  private async inboxOf(accountId: string): Promise<string | null> {
    const list = await this.o.store.folders(accountId).catch(() => []);
    return inboxFolder(list);
  }

  /** A pass that met the person's `no`: the watch ends with its state, not with another try. */
  private stopped(pass: MailSyncPass, account: MailAccountView): boolean {
    if (!pass.denied) return false;
    this.setStatus(account.id, 'no-access', 'denied');
    return true;
  }

  private async passWithClient(client: ImapClient, account: MailAccountView, signal?: AbortSignal): Promise<MailSyncPass> {
    const out: MailSyncPass = { account: account.id, folders: 0, fetched: 0, stored: 0, updated: 0, skipped: 0 };
    // The free rules' facts are read once per pass, and only when a new message needs them.
    let known: Promise<MailRuleKnown> | null = null;
    const knownNow = (): Promise<MailRuleKnown> => known ??= this.o.known?.(account.id) ?? Promise.resolve({});
    // Before the first EXAMINE (ENABLE is for the authenticated state): every folder then says its HIGHESTMODSEQ.
    const modern = await condstore(client).catch((e: unknown) => {
      this.o.log?.(`mail ${account.id}: CONDSTORE not enabled: ${e instanceof Error ? e.message : String(e)}`);
      return false;
    });
    const listed = await client.list();
    let tree = folderTree(listed);
    // A Gmail label of a tag of Battuta is the same thing twice: the folder stays out of the tree
    // and out of the pass. Only an ordinary folder can be one; the inbox or the trash never is.
    if (this.o.tags && isGmail(client)) {
      const hidden = new Set((await this.o.tags.tagFolders(account.id)).map((name) => name.toLowerCase()));
      if (hidden.size) {
        // The label's own folder carries the label's full name, after its UTF-7: a nested one
        // («Proyectos/Clientes») is another label and stays.
        tree = tree.filter((f) => f.role !== null || !hidden.has(decodeModifiedUtf7(f.name).toLowerCase()));
      }
    }
    const limits = this.o.accounts.limits();
    // One STATUS per folder that can be opened: its UNSEEN is the column's number, and its UIDNEXT
    // and HIGHESTMODSEQ say whether the pass has to open it at all.
    const statuses = new Map<string, MailFolderStatus>();
    for (const node of tree) {
      if (!node.selectable) continue;
      try { statuses.set(node.name, await folderStatus(client, node.name, { condstore: modern })); }
      catch (e) {
        if (this.denied(account)) { out.denied = true; return out; }
        this.o.log?.(`mail ${account.id}: STATUS of ${node.name} failed: ${e instanceof Error ? e.message : String(e)}`);
      }
    }
    // A LIST with nothing, or without an INBOX, is a server answering badly: the catalogue and the
    // rows stay as they were (archived and discarded are the person's, not the listing's), and the
    // pass still reads an INBOX by name so the mail does not stop.
    const listedInbox = tree.some((f) => f.role === 'inbox' && f.selectable);
    const trustList = tree.length > 0 && listedInbox;
    if (!trustList) {
      this.o.log?.(`mail ${account.id}: the LIST came with ${tree.length} folders and ${listedInbox ? 'an' : 'no'} inbox; the catalogue is left as it was`);
      tree = [{ name: 'INBOX', flags: [], delimiter: null, role: 'inbox', display: 'INBOX', parent: null, depth: 0, selectable: true }, ...tree.filter((f) => f.name.toUpperCase() !== 'INBOX')];
    }
    const chosen = foldersToSync(tree, { hidden: account.hiddenFolders, max: limits.folders });
    const synced = new Set(chosen.folders.map((f) => f.name));
    if (trustList) {
      const listing = tree.map((node) => {
        const status = statuses.get(node.name);
        return {
          node,
          synced: synced.has(node.name),
          ...(status ? { uidNext: status.uidNext, uidValidity: status.uidValidity, unseen: status.unseen } : {}),
          ...(status?.highestModSeq ? { highestModSeq: status.highestModSeq } : {}),
        };
      });
      // A folder the server no longer has leaves the catalogue and its rows go, unless they hold work
      // the account has not taken yet: a rename is read as a new folder, and this is the old one.
      const { removed } = await this.o.store.saveFolders(account.id, listing);
      for (const name of removed) await this.o.store.purgeFolder(account.id, name).catch((e: unknown) => {
        this.o.log?.(`mail ${account.id}: dropping the rows of ${name} failed: ${e instanceof Error ? e.message : String(e)}`);
      });
    }
    // Without CONDSTORE a flag change cannot be seen from a STATUS: the inbox is opened every pass
    // and the rest take turns, starting where the last pass left, so all of them are read in time.
    const others = chosen.folders.filter((f) => f.role !== 'inbox').map((f) => f.name);
    const start = others.length ? await this.o.store.turn(account.id).catch(() => 0) : 0;
    const taking = new Set(others.length ? Array.from({ length: Math.min(3, others.length) }, (_, i) => others[(start + i) % others.length]!) : []);
    for (const node of chosen.folders) {
      if (this.denied(account)) { out.denied = true; return out; }
      const inbox = node.role === 'inbox';
      const status = statuses.get(node.name);
      const state = await this.o.store.state(account.id, node.name);
      // A new epoch of the folder is another server saying another thing: the tags' mode is read again.
      if (state && status && status.uidValidity !== state.uidValidity && this.o.tags) {
        await this.o.tags.forgetMode(account.id).catch((e: unknown) => {
          this.o.log?.(`mail ${account.id}: tags mode not cleared: ${e instanceof Error ? e.message : String(e)}`);
        });
      }
      const savedModSeq = modern && status?.highestModSeq ? await this.o.store.modSeq(account.id, node.name) : null;
      const changed = !state
        || !status
        || status.uidValidity !== state.uidValidity
        || (state.backfillBelow ?? 0) > 0
        || (status.uidNext > state.lastUid + 1)
        // The flags moved in another program: with CONDSTORE the folder says so without opening it
        // for new mail. A server without a mod-sequence cannot say it: the folder is opened.
        || (modern && !!status && (!status.highestModSeq || savedModSeq !== `${status.uidValidity}:${status.highestModSeq}`));
      // Without CONDSTORE the other folders take their turn, three each pass from where it was.
      const due = changed || (modern ? false : inbox || taking.has(node.name));
      if (!due) continue;
      const seen = await syncFolder({
        account, client, folder: node.name, store: this.o.store, out,
        inbox,
        allMail: node.role === 'all',
        allHidden: node.role === 'junk' || node.role === 'trash',
        keep: limits.perFolder,
        bodyDays: limits.bodyDays,
        ...(signal ? { signal } : {}),
        knownNow, modern,
        rulesOf: () => this.o.accounts.rules(),
        correctionsOf: () => this.o.accounts.corrections(),
        denied: () => this.denied(account),
        parse: this.parse, now: this.now,
        ...(this.o.maxMessageBytes ? { maxMessageBytes: this.o.maxMessageBytes } : {}),
        ...(this.o.maxMessageRetries ? { maxMessageRetries: this.o.maxMessageRetries } : {}),
        failures: this.failures,
        ...(this.o.tags ? {
          syncKeywords: async (flagsRows: Array<{ id: string; flags: string[] }>, readAt: number) => {
            const marks = new Map((await this.o.store.marksFor(flagsRows.map((r) => r.id))).map((m) => [m.id, m.data]));
            return await this.o.tags!.syncKeywords(account.id, flagsRows.map((r) => ({
              id: r.id,
              threadKey: String(marks.get(r.id)?.threadKey ?? ''),
              messageId: String(marks.get(r.id)?.messageId ?? ''),
              keywords: r.flags,
            })), readAt);
          },
          syncGmail: async (client: ImapClient, folder: string, uidValidity: number, readAt: number) => {
            const rows = await this.o.store.flagRows(account.id, folder, uidValidity);
            if (!rows.length) return 0;
            const marks = new Map((await this.o.store.marksFor(rows.map((r) => r.id))).map((m) => [m.id, m.data]));
            return await this.o.tags!.syncGmail(account.id, client, folder, uidValidity, rows.map((r) => ({
              id: r.id, uid: r.uid,
              threadKey: String(marks.get(r.id)?.threadKey ?? ''),
              messageId: String(marks.get(r.id)?.messageId ?? ''),
            })), readAt);
          },
        } : {}),
        ...(this.o.log ? { log: this.o.log } : {}),
      });
      if (out.denied) return out;
      if (seen) out.folders++;
      // The per-folder cap: what this folder has over it goes from Battuta, never from the account.
      await this.o.store.trimFolder(account.id, node.name, limits.perFolder).catch((e: unknown) => {
        this.o.log?.(`mail ${account.id}: trimming ${node.name} failed: ${e instanceof Error ? e.message : String(e)}`);
      });
    }
    // The rows outside the pass (a search hit, a page beyond a cap) have a cap of their own per
    // account, so they never eat the folder's: trimmed on every pass, oldest first.
    await this.o.store.trimWindow(account.id, MAIL_WINDOW_KEEP).catch((e: unknown) => {
      this.o.log?.(`mail ${account.id}: trimming the window failed: ${e instanceof Error ? e.message : String(e)}`);
    });
    // The next pass's turn starts after the last folder this one took, and a restart goes on there.
    if (!modern && others.length) {
      await this.o.store.saveTurn(account.id, (start + taking.size) % others.length).catch((e: unknown) => {
        this.o.log?.(`mail ${account.id}: saving the turn failed: ${e instanceof Error ? e.message : String(e)}`);
      });
    }
    if (this.o.sent && !this.denied(account)) {
      await this.sent(client, account, signal).catch((e: unknown) => {
        this.o.log?.(`mail ${account.id}: reading Sent failed: ${e instanceof Error ? e.message : String(e)}`);
      });
    }
    // The classification goes on its own: a slow model never holds the pass or the account's IDLE,
    // and a failure there is said in the log instead of failing the sync.
    try {
      const after = this.o.afterPass?.(account.id);
      if (after) void Promise.resolve(after).catch((e: unknown) => this.afterPassFailed(e));
    } catch (e) {
      this.afterPassFailed(e);
    }
    return out;
  }

  /**
   * One read-only pass over the account's Sent folder, in the same connection and with the same
   * permission and byte caps as the inbox. State is per folder and epoch: the first read takes
   * `keep`, later ones only the new UIDs. A local copy with the same Message-ID is left alone.
   */
  private async sent(client: ImapClient, account: MailAccountView, signal?: AbortSignal): Promise<void> {
    const sent = this.o.sent;
    if (!sent) return;
    const folder = sentFolderOf(await client.list(), account.sentFolder);
    if (!folder) return;
    const box = await client.examine(folder);
    const perFolder = this.o.accounts.limits().perFolder;
    const old = await sent.state(account.id, folder);
    const reset = !old || old.uidValidity !== box.uidValidity;
    const uids = reset ? await client.uids(undefined, perFolder) : await client.uids(old.lastUid + 1, perFolder);
    const ordered = reset ? [...new Set(uids)].sort((a, b) => b - a) : [...new Set(uids)].sort((a, b) => a - b);
    let lastUid = reset ? 0 : old.lastUid;
    const cap = this.o.maxMessageBytes ?? MAX_MAIL_BYTES;
    let rows: MailSentMessage[] = [];
    const flush = async (): Promise<void> => {
      if (!rows.length) return;
      await sent.save(rows);
      rows = [];
      if (signal?.aborted || this.denied(account)) return;
      await sent.saveState(account.id, folder, { uidValidity: box.uidValidity, lastUid }, this.now());
    };
    for (const uid of ordered) {
      if (signal?.aborted) return;
      if (this.denied(account)) return;
      try {
        const meta = await client.fetchMeta(uid);
        if (meta.size > cap) { lastUid = Math.max(lastUid, uid); continue; }
        const raw = await client.fetchRaw(uid);
        const mail = await this.parse(raw.raw);
        lastUid = Math.max(lastUid, uid);
        if (!mail.from) continue;
        const text = mail.text || '';
        rows.push({
          account: account.id, folder, uid, uidValidity: box.uidValidity,
          messageId: mail.messageId, inReplyTo: mail.inReplyTo, references: mail.references,
          date: mail.date, receivedAt: raw.internalDate ?? mail.date ?? this.now(),
          from: mail.from, to: mail.to, cc: mail.cc, subject: mail.subject,
          snippet: sentSnippet(text), text, size: mail.size, origin: 'account',
        });
        if (rows.length >= 20) await flush();
      } catch {
        // One unreadable sent message does not stop the folder; it is skipped like a bad import.
        lastUid = Math.max(lastUid, uid);
      }
    }
    await flush();
    // No new messages: the next read starts after this folder's UIDNEXT anyway.
    const end = Math.max(lastUid, box.uidNext - 1);
    await sent.saveState(account.id, folder, { uidValidity: box.uidValidity, lastUid: end }, this.now());
    await sent.trim(account.id, perFolder).catch(() => {});
  }

  private afterPassFailed(e: unknown): void {
    this.o.log?.(`mail after pass: ${e instanceof Error ? e.message : String(e)}`);
  }

  private waitFor(attempt: number): number {
    const steps = this.o.backoffMs ?? [1_000, 2_000, 5_000, 15_000, 60_000, 300_000, 900_000];
    const base = Math.min(steps[Math.min(attempt, steps.length - 1)] ?? 900_000, 900_000);
    return Math.round(Math.min(900_000, base * (0.8 + this.random() * 0.4)));
  }

  private setStatus(accountId: string, state: MailSyncState, error?: string, retryAt?: number, lastSyncAt?: number, reason?: MailAccountReason): void {
    const before = this.statuses.get(accountId);
    this.statuses.set(accountId, {
      state,
      ...(reason ? { reason } : {}),
      ...(error ? { error } : {}),
      ...(retryAt ? { retryAt } : {}),
      ...(lastSyncAt ? { lastSyncAt } : {}),
    });
    if (before?.state !== state || before?.reason !== reason) {
      try { this.o.onStatus?.(accountId); } catch { /* a screen's refresh never stops the sync */ }
    }
  }

  private async connect(account: MailAccountView): Promise<ImapClient> {
    return await connectImap(account, this.o.accounts, {
      ...(this.o.tls ? { tls: this.o.tls } : {}),
      ...(this.o.commandTimeoutMs ? { commandTimeoutMs: this.o.commandTimeoutMs } : {}),
    });
  }
}

/** A sleep a stop interrupts; the signal's rejection is `cancelled`, not a timeout. */
export function abortableSleep(ms: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) return Promise.reject(new ImapError('cancelled'));
  return new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => { signal.removeEventListener('abort', abort); resolve(); }, ms);
    timer.unref?.();
    const abort = () => { clearTimeout(timer); reject(new ImapError('cancelled')); };
    signal.addEventListener('abort', abort, { once: true });
  });
}
