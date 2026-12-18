/**
 * The accounts' watches: one IMAP watch per account. Here they
 * start and stop, start again after «Reintentar» or a change of permissions, and give way to
 * «Comprobar». A check in flight is cut outside the queue, before anything waits in it.
 */
import type { MailCheckNowView, MailSyncLine } from '../../../shared/mail.ts';
import { MailAccountError } from '../accounts.ts';
import { mailReason } from '../check.ts';
import { MailSettingsError } from '../settings.ts';
import type { MailIo } from './deps.ts';

/** What only the watches read of the service: the next classification pass. */
export interface MailWatchesNeeds {
  startClassification(): void;
}

export class MailWatches {
  private readonly io: MailIo;
  private readonly needs: MailWatchesNeeds;
  private readonly watches = new Map<string, AbortController>();
  private readonly watchers = new Map<string, Promise<void>>();
  /** One «Comprobar» per account, shared by every click while it runs. */
  private readonly checkingNow = new Map<string, Promise<MailCheckNowView>>();
  /** What stops a check in flight: stop, remove, edit, retry and a permission change cut it. */
  private readonly checkStops = new Map<string, AbortController>();

  constructor(io: MailIo, needs: MailWatchesNeeds) {
    this.io = io;
    this.needs = needs;
  }

  /** One account's line for the screens, from its IMAP watch, with the reason. */
  accountLine(id: string): MailSyncLine | null {
    // An account an earlier version read by POP waits for «Pasar a IMAP» (pop-to-imap.ts).
    if (this.io.started() && this.io.accounts.account(id)?.pop) return { state: 'needs-action', reason: 'pop' };
    const st = this.io.sync()?.status(id);
    if (st) return { state: st.state, ...(st.reason ? { reason: st.reason } : {}), ...(st.error ? { error: st.error } : {}), ...(st.lastSyncAt ? { at: st.lastSyncAt } : {}) };
    return null;
  }

  /** A check in flight for this account ends now, without waiting for the queue. */
  cut(id: string): void {
    this.checkStops.get(id)?.abort();
  }

  /** Every check in flight ends now, without waiting for the queue. */
  cutAll(): void {
    for (const stop of this.checkStops.values()) stop.abort();
  }

  /** «Reintentar»: the account's watch starts again now, after the person fixed what stopped it. */
  retryAccount(id: string): Promise<void> {
    // A check in flight for this account ends here: the retry does not run beside it.
    this.cut(id);
    return this.io.serial(async () => {
      if (!this.io.started()) throw new MailSettingsError('not-loaded');
      const account = this.io.accounts.account(id);
      if (!account) throw new MailAccountError('not-found');
      await this.stopWatch(id);
      this.io.sync()?.forget(id);
      this.startWatch(id);
    });
  }

  /**
   * «Comprobar»: one immediate read of the account, without waiting for IDLE or its poll.
   * One attempt per account, shared by every caller while it runs. The watcher is stopped and
   * started again around it, so a check never races a pass; it runs a pass and reads Sent. It says how many messages came, or why it could not.
   */
  async checkNowAccount(accountId: string): Promise<MailCheckNowView> {
    if (!this.io.started()) throw new MailSettingsError('not-loaded');
    const running = this.checkingNow.get(accountId);
    if (running) return await running;
    const stop = new AbortController();
    const run = this.io.serial(async () => {
      try {
        return await this.checkNowOnce(accountId, stop.signal);
      } finally {
        if (this.checkingNow.get(accountId) === run) {
          this.checkingNow.delete(accountId);
          this.checkStops.delete(accountId);
        }
      }
    });
    this.checkingNow.set(accountId, run);
    this.checkStops.set(accountId, stop);
    return await run;
  }

  /** «Comprobar» for every account, at once: one attempt per account. */
  async checkAllNow(): Promise<MailCheckNowView[]> {
    if (!this.io.started()) throw new MailSettingsError('not-loaded');
    return await Promise.all(this.io.accounts.accounts().map(async (account) => await this.checkNowAccount(account.id)));
  }

  private async checkNowOnce(accountId: string, signal: AbortSignal): Promise<MailCheckNowView> {
    const cancelled = (): MailCheckNowView => ({ account: accountId, state: 'failed', fetched: 0, error: 'cancelled' });
    if (!this.io.started()) return { account: accountId, state: 'failed', fetched: 0, error: 'closed' };
    if (signal.aborted) return cancelled();
    const account = this.io.accounts.account(accountId);
    if (!account) return { account: accountId, state: 'failed', fetched: 0, error: 'not-found' };
    if (account.pop) return { account: accountId, state: 'failed', fetched: 0, reason: 'pop' };
    await this.io.ensureStore();
    if (account.imap) {
      if (!this.io.sync()) return { account: accountId, state: 'failed', fetched: 0, error: 'no-store' };
      await this.stopWatch(accountId);
      if (signal.aborted) return cancelled();
      try {
        const r = await this.io.sync()!.pass(accountId, signal);
        if (r.denied) return { account: accountId, state: 'failed', fetched: 0, error: 'denied' };
        if (signal.aborted) return cancelled();
        this.io.d.publish?.('mail', {});
        this.needs.startClassification();
        return { account: accountId, state: 'ok', fetched: r.fetched };
      } catch (e) {
        if (!this.io.started()) return { account: accountId, state: 'failed', fetched: 0, error: 'closed' };
        if (signal.aborted) return cancelled();
        return { account: accountId, state: 'failed', fetched: 0, reason: mailReason(e, account.imap.host, !!account.oauth) };
      } finally {
        if (this.io.started() && !signal.aborted) this.startWatch(accountId);
      }
    }
    return { account: accountId, state: 'failed', fetched: 0, error: 'no-receiver' };
  }

  /** One watcher per account; reading Sent does not need `sync`. */
  async startWatches(): Promise<void> {
    for (const account of this.io.accounts.accounts()) this.startWatch(account.id);
  }

  /** Starts (or replaces) the single watch of an account. */
  startWatch(id: string): void {
    const account = this.io.accounts.account(id);
    if (!this.io.started() || !account?.imap || account.pop) return;
    const sync = this.io.sync();
    if (!sync) return;
    this.watches.get(id)?.abort();
    const stop = new AbortController();
    this.watches.set(id, stop);
    const run = sync.watch(id, stop.signal).catch((e: unknown) => {
      if (!stop.signal.aborted) console.error(`mail ${id}:`, e);
    });
    this.watchers.set(id, run);
  }

  /**
   * The person's grants changed: every watch starts again, so a `no` to reading takes effect now
   * instead of when its IDLE ends, and a mailbox whose `no` was lifted syncs again.
   */
  restartWatches(): Promise<void> {
    // A «no» also cuts a check in flight: its next message sees the permission.
    this.cutAll();
    return this.io.serial(async () => {
      if (!this.io.started()) return;
      for (const id of [...this.watches.keys()]) await this.stopWatch(id);
      await this.startWatches();
    });
  }

  /** Aborts and waits for one watcher; its last batch and state still finish. */
  async stopWatch(id: string): Promise<void> {
    this.watches.get(id)?.abort();
    const run = this.watchers.get(id);
    if (run) await run;
    this.watches.delete(id);
    this.watchers.delete(id);
  }

  /** Stopping: every IMAP watch ends and is waited for. */
  async stopAll(): Promise<void> {
    // The watches end before the accounts are released: their last state write still has a file.
    for (const c of this.watches.values()) c.abort();
    await Promise.allSettled(this.watchers.values());
    this.watches.clear();
    this.watchers.clear();
  }
}
