import type { ConnectionOptions } from 'node:tls';
import type { ParsedMail } from '../../shared/mail.ts';
import { MailMimeError } from '../../shared/mail.ts';
import { ImapClient, ImapError } from './imap.ts';
import { MAX_MAIL_BYTES, parseMail } from './mime.ts';
import { MailAccounts } from './accounts.ts';
import { connectImap } from './connect.ts';
import { DataStoreError } from '../../shared/data-store.ts';
import type { MailAccountView } from './settings.ts';
import { applyMailRules } from './rules.ts';
import { MailStore, storedMessageOf, type MailStoredMessage } from './store.ts';

/**
 * Old mail as a separate action: a read-only IMAP pass over the UIDs below the recent window, from
 * the top down and in small batches, saved with `origin: 'import'`. It never marks anything on the
 * server, never notifies and never classifies; the deterministic id and the saved next UID make it
 * resumable and keep it from importing the same message twice. It opens a second connection, apart
 * from the account's sync watcher.
 */
export interface MailImportOptions {
  accounts: MailAccounts;
  store: MailStore;
  parse?: (raw: Buffer) => Promise<ParsedMail>;
  tls?: ConnectionOptions;
  commandTimeoutMs?: number;
  /** Messages fetched in one store batch and one IMAP round (two store ops each). */
  batchSize?: number;
  maxMessageBytes?: number;
  now?: () => number;
  log?: (line: string) => void;
}

export type MailImportState = 'idle' | 'running' | 'done' | 'stopped' | 'error' | 'not-synced' | 'uidvalidity';
export interface MailImportStatus {
  account: string;
  folder: string;
  state: MailImportState;
  nextUid: number;
  toUid: number;
  stored: number;
  skipped: number;
  error?: string;
}

interface Job { controller: AbortController; promise: Promise<MailImportStatus>; status: MailImportStatus }

/** UIDs asked in one `UID SEARCH`; a big range is split into these instead of one round per batch. */
const SEARCH_UIDS = 1_000;
/** Transient failures of one UID before it is skipped, as in the sync. */
const MAX_ATTEMPTS = 3;

export class MailImports {
  private readonly o: MailImportOptions;
  private readonly jobs = new Map<string, Job>();

  constructor(o: MailImportOptions) { this.o = o; }

  /**
   * Starts one import for the account in the background; one account imports at a time, whatever
   * folder is asked for. The status object is the same one `status()` returns and it is updated
   * while the work goes on.
   */
  start(accountId: string, folder?: string, restart = false): MailImportStatus {
    const account = this.o.accounts.account(accountId);
    if (!account) throw new Error(`mail import: no account ${accountId}`);
    const running = this.running(accountId);
    if (running) return running;
    const name = folder ?? 'INBOX';
    const key = `${accountId}\0${name}`;
    const controller = new AbortController();
    const status: MailImportStatus = { account: accountId, folder: name, state: 'running', nextUid: 0, toUid: 0, stored: 0, skipped: 0 };
    const job: Job = { controller, promise: Promise.resolve(status), status };
    this.jobs.set(key, job);
    job.promise = this.run(accountId, name, controller.signal, restart).then(
      (r) => { Object.assign(job.status, r); return job.status; },
      (e: unknown) => {
        Object.assign(job.status, { state: 'error' as const, error: e instanceof Error ? e.message : String(e) });
        return job.status;
      },
    );
    return job.status;
  }

  /** Runs one import and waits; the public action and the tests use this. */
  async run(accountId: string, folder?: string, signal?: AbortSignal, restart = false): Promise<MailImportStatus> {
    const account = this.o.accounts.account(accountId);
    if (!account) throw new Error(`mail import: no account ${accountId}`);
    const name = folder ?? 'INBOX';
    const key = `${accountId}\0${name}`;
    const other = [...this.jobs.entries()].find(([k, j]) => k !== key && k.startsWith(`${accountId}\0`) && j.status.state === 'running');
    if (other) throw new Error('mail import: another folder of this account is already importing');
    let job = this.jobs.get(key);
    if (!job) {
      const status: MailImportStatus = { account: accountId, folder: name, state: 'running', nextUid: 0, toUid: 0, stored: 0, skipped: 0 };
      job = { controller: new AbortController(), promise: Promise.resolve(status), status };
      this.jobs.set(key, job);
    }
    const status = job.status;
    Object.assign(status, { account: accountId, folder: name, state: 'running' as const, nextUid: 0, toUid: 0, stored: 0, skipped: 0 });
    delete status.error;
    if (!account.imap) return this.end(job, 'not-synced');
    let client: ImapClient | null = null;
    try {
      client = await this.connect(account);
      const box = await client.examine(name);
      const state = await this.o.store.state(accountId, name);
      if (!state || (state.backfillBelow ?? 0) > 0) return this.end(job, 'not-synced');
      // The recent window still belongs to another epoch: a restart cannot fix the import range
      // until the sync has read the new epoch.
      if (state.uidValidity !== box.uidValidity) return this.end(job, restart ? 'not-synced' : 'uidvalidity');
      if (!restart && (state.importUidValidity ?? state.uidValidity) !== box.uidValidity) return this.end(job, 'uidvalidity');
      if (!restart && state.importDone === true) {
        return this.end(job, 'done', {
          nextUid: state.importNextUid ?? 0, toUid: state.importToUid ?? 0,
          stored: state.importStored ?? 0, skipped: state.importSkipped ?? 0,
        });
      }
      const epochChanged = state.importUidValidity !== undefined && state.importUidValidity !== box.uidValidity;
      const fresh = state.importToUid === undefined || epochChanged;
      let to: number;
      let next: number;
      let uidValidity: number;
      let failures: Record<string, number>;
      let stored = state.importStored ?? 0;
      let skipped = state.importSkipped ?? 0;
      if (fresh) {
        const min = await this.o.store.minUid(accountId, name);
        // The recent window is the ceiling: without stored recent mail there is no old range.
        to = (min ?? 1) - 1;
        next = to;
        uidValidity = box.uidValidity;
        failures = {};
      } else {
        to = state.importToUid!;
        next = state.importNextUid ?? to;
        uidValidity = state.importUidValidity ?? box.uidValidity;
        failures = state.importFailures ?? {};
      }
      const startedAt = state.importStartedAt ?? (this.o.now ?? Date.now)();
      const keep = account.keepImported;
      let imported = await this.o.store.countImported(accountId);
      const batchSize = this.o.batchSize ?? 40;
      const cap = this.o.maxMessageBytes ?? MAX_MAIL_BYTES;
      const parsed = this.o.parse ?? ((raw: Buffer) => parseMail(raw));
      const rules = this.o.accounts.rules();
      const corrections = this.o.accounts.corrections();
      let messages: MailStoredMessage[] = [];

      const flush = async (nextUid: number, done: boolean): Promise<void> => {
        const result = await this.o.store.writeImport(accountId, name, messages, {
          nextUid, toUid: to, uidValidity, done, failures, stored, skipped,
          startedAt, updatedAt: (this.o.now ?? Date.now)(),
        });
        messages = [];
        stored += result.saved;
        imported += result.saved;
        status.stored = stored;
        status.skipped = skipped;
        status.nextUid = nextUid;
        status.toUid = to;
      };
      const finish = async (): Promise<MailImportStatus> => {
        await flush(next < 1 ? 0 : next, true);
        await this.o.store.trimImported(accountId, keep);
        return this.end(job, 'done', { nextUid: next < 1 ? 0 : next, toUid: to, stored, skipped });
      };

      if (fresh) await flush(next, false);
      Object.assign(status, { nextUid: next, toUid: to, stored, skipped });
      if (to < 1 || next < 1 || imported >= keep) return await finish();

      while (next >= 1) {
        if (signal?.aborted) {
          await flush(next, false);
          return this.end(job, 'stopped', { nextUid: next, toUid: to, stored, skipped });
        }
        if (imported >= keep) return await finish();
        const from = Math.max(1, next - SEARCH_UIDS + 1);
        let uids: number[];
        try {
          // One search for a large range, newest last, then walk it downwards.
          uids = (await client.uidsInRange(from, next)).reverse();
        } catch (e) {
          await flush(next, false);
          return this.end(job, 'error', { nextUid: next, toUid: to, stored, skipped, error: this.messageOf(e) });
        }
        for (const uid of uids) {
          if (signal?.aborted) {
            await flush(uid, false);
            return this.end(job, 'stopped', { nextUid: uid, toUid: to, stored, skipped });
          }
          if (imported >= keep) return await finish();
          const canQueue = Math.min(batchSize, keep - imported) - messages.length;
          if (canQueue <= 0) {
            // Save before this UID: it is not processed yet, so a restart starts here.
            await flush(uid, false);
            if (imported >= keep) return await finish();
          }
          try {
            const meta = await client.fetchMeta(uid);
            if (meta.size > cap) {
              skipped++;
              delete failures[String(uid)];
              next = uid - 1;
              status.nextUid = next;
              status.skipped = skipped;
              continue;
            }
            const raw = await client.fetchRaw(uid);
            const mail = await parsed(raw.raw);
            const storedMessage = storedMessageOf(accountId, name, uid, box.uidValidity, mail, raw.internalDate ?? mail.date ?? (this.o.now ?? Date.now)());
            storedMessage.flags = raw.flags;
            const verdict = applyMailRules({
              from: mail.from, headers: mail.headers, subject: mail.subject, folder: name, flags: raw.flags,
              fromGroup: mail.fromGroup, fromCount: mail.fromCount,
              account: { address: account.address, aliases: account.aliases, ...(account.authservId ? { authservId: account.authservId } : {}) },
              settings: rules, corrections,
            });
            storedMessage.category = verdict.category === 'important' ? 'normal' : verdict.category;
            storedMessage.important = false;
            storedMessage.classify = 'skipped';
            storedMessage.origin = 'import';
            storedMessage.notified = true;
            storedMessage.rules = verdict.rules.length ? JSON.stringify(verdict.rules) : null;
            // A row the store would refuse is refused here, alone, and skipped below.
            this.o.store.check(storedMessage);
            messages.push(storedMessage);
            delete failures[String(uid)];
            next = uid - 1;
            status.nextUid = next;
          } catch (e) {
            if (this.permanent(e)) {
              skipped++;
              delete failures[String(uid)];
              next = uid - 1;
              status.skipped = skipped;
              status.nextUid = next;
              continue;
            }
            const count = (failures[String(uid)] ?? 0) + 1;
            if (count >= MAX_ATTEMPTS) {
              skipped++;
              delete failures[String(uid)];
              next = uid - 1;
              status.skipped = skipped;
              status.nextUid = next;
              continue;
            }
            failures[String(uid)] = count;
            // Save the messages before it and leave this UID for the next try.
            await flush(uid, false);
            return this.end(job, 'error', { nextUid: uid, toUid: to, stored, skipped, error: this.messageOf(e) });
          }
        }
        if (next === from) next = from - 1;
        else if (next > from - 1) next = from - 1;
        await flush(next, next < 1 || imported >= keep);
        if (imported >= keep) return await finish();
      }
      return await finish();
    } catch (e) {
      return this.end(job, 'error', { error: this.messageOf(e) });
    } finally {
      await client?.logout().catch(() => {});
    }
  }

  /** Reads the saved import state after a restart, so the screen sees stopped/done without waiting. */
  async restore(): Promise<void> {
    for (const account of this.o.accounts.accounts()) {
      // The import states are per folder, and the account's folders come from the last LIST.
      const listed = await this.o.store.folders(account.id).then((list) => list.map((f) => f.name), () => []);
      for (const folder of listed.length ? listed : ['INBOX']) {
        const key = `${account.id}\0${folder}`;
        if (this.jobs.has(key)) continue;
        const state = await this.o.store.state(account.id, folder);
        if (!state || state.importToUid === undefined) continue;
        const status: MailImportStatus = {
          account: account.id, folder, state: state.importDone === true ? 'done' : 'stopped',
          nextUid: state.importNextUid ?? 0, toUid: state.importToUid,
          stored: state.importStored ?? 0, skipped: state.importSkipped ?? 0,
        };
        this.jobs.set(key, { controller: new AbortController(), promise: Promise.resolve(status), status });
      }
    }
  }

  /** Stops the current import of an account/folder, if any. */
  stop(accountId: string, folder?: string): void {
    const account = this.o.accounts.account(accountId);
    const name = folder ?? 'INBOX';
    this.jobs.get(`${accountId}\0${name}`)?.controller.abort();
  }

  status(accountId: string, folder?: string): MailImportStatus | null {
    const name = folder ?? 'INBOX';
    return this.jobs.get(`${accountId}\0${name}`)?.status ?? null;
  }

  /** Aborts every import of an account and waits; the next UID stays saved. */
  async stopAccount(accountId: string): Promise<void> {
    const keys = [...this.jobs.keys()].filter((k) => k.startsWith(`${accountId}\0`));
    for (const key of keys) this.jobs.get(key)?.controller.abort();
    await Promise.allSettled(keys.map((key) => this.jobs.get(key)?.promise).filter(Boolean) as Promise<unknown>[]);
    for (const key of keys) this.jobs.delete(key);
  }

  /** Aborts every import and waits; a stop leaves the saved next UID for the next action. */
  async stopAll(): Promise<void> {
    for (const job of this.jobs.values()) job.controller.abort();
    await Promise.allSettled([...this.jobs.values()].map((j) => j.promise));
  }

  /** Removes the jobs of an account, after its rows and state are gone. */
  forget(accountId: string): void {
    for (const key of [...this.jobs.keys()]) if (key.startsWith(`${accountId}\0`)) this.jobs.delete(key);
  }

  private running(accountId: string): MailImportStatus | null {
    for (const [key, job] of this.jobs) {
      if (key.startsWith(`${accountId}\0`) && job.status.state === 'running') return job.status;
    }
    return null;
  }

  private end(job: Job, state: MailImportState, patch: Partial<MailImportStatus> = {}): MailImportStatus {
    Object.assign(job.status, patch, { state });
    if (state !== 'error') delete job.status.error;
    return job.status;
  }

  private messageOf(e: unknown): string { return e instanceof Error ? e.message : String(e); }

  private permanent(e: unknown): boolean {
    if (e instanceof MailMimeError) return e.code === 'too-big' || e.code === 'too-complex' || e.code === 'bad-mime';
    if (e instanceof ImapError) return e.code === 'literal-too-big';
    // The message's own content the store does not take: retrying would fail the same way.
    if (e instanceof DataStoreError) return e.code === 'bad-value';
    return false;
  }

  private async connect(account: MailAccountView): Promise<ImapClient> {
    return await connectImap(account, this.o.accounts, {
      ...(this.o.tls ? { tls: this.o.tls } : {}),
      ...(this.o.commandTimeoutMs ? { commandTimeoutMs: this.o.commandTimeoutMs } : {}),
    });
  }
}
