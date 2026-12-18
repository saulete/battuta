/**
 * Read and the star as the person marks them (flags.ts has the rules): the mark is Battuta's at once
 * and pending for the account; one writer per account sends what waits, in one connection per
 * folder, after the click, after a restart and after each good pass. Offline, it stays pending.
 * Only the person's own click marks: reading a thread, a session, a routine or a flow never does.
 */
import type { Actor } from '../../access.ts';
import type { MailFlagWrite, MailFlagWant } from '../flags.ts';
import { MailActionError } from '../actions.ts';
import type { MailIo } from './deps.ts';

/** How many pending marks one round of the writer takes. */
const ROUND = 200;

/**
 * The person's read or star on these messages: every one must be theirs (`change` on its mailbox),
 * then Battuta's mark changes and the writer of each account is woken. False: one is not there.
 */
export async function markFlags(io: MailIo, writer: MailFlagWriter, ids: string[], change: { seen?: boolean; flagged?: boolean }, actor: Actor): Promise<boolean> {
  if (!io.started()) throw new MailActionError('disabled');
  await io.ensureStore();
  const store = io.store;
  if (!store?.isOpen()) throw new Error('mail: no store');
  const accounts = new Set<string>();
  for (const id of ids) {
    const row = await store.message(id);
    if (!row) return false;
    const account = io.accounts.account(String(row.data.account ?? ''));
    if (!account) return false;
    io.actions.authorize(account, actor, 'change');
    accounts.add(account.id);
  }
  const changed = await store.setLocalFlags(ids, change);
  if (changed.length) io.d.publish?.('mail', {});
  for (const account of accounts) writer.flush(account);
  return true;
}

export class MailFlagWriter {
  private readonly io: MailIo;
  private readonly actor: () => Actor;
  private readonly running = new Map<string, Promise<void>>();
  private readonly again = new Set<string>();
  private readonly stops = new Map<string, AbortController>();
  private readonly removed = new Set<string>();
  /** The accounts another piece holds the turn of (`exclusive`), each with the end of its last turn. */
  private readonly held = new Map<string, Promise<void>>();

  /** `actor`: the person whose marks these are; the writer asks their mailbox's `change` like the click did. */
  constructor(io: MailIo, actor: () => Actor) {
    this.io = io;
    this.actor = actor;
  }

  /**
   * The account's turn for a piece that writes there itself (a move writes what waits on its
   * messages first, relocate/): the writer's round in flight ends, no other starts while `work`
   * runs, and a flush asked meanwhile goes after it. Turns of one account go one after the other.
   */
  async exclusive<T>(accountId: string, work: () => Promise<T>): Promise<T> {
    const before = this.held.get(accountId) ?? Promise.resolve();
    const run = (async () => {
      await before.catch(() => {});
      await this.running.get(accountId)?.catch(() => {});
      return await work();
    })();
    const settled = run.then(() => {}, () => {});
    this.held.set(accountId, settled);
    try {
      return await run;
    } finally {
      if (this.held.get(accountId) === settled) {
        this.held.delete(accountId);
        if (this.again.delete(accountId)) this.flush(accountId);
      }
    }
  }

  /** Sends what waits for this account; a call while it runs makes it go round once more. */
  flush(accountId: string): void {
    if (this.removed.has(accountId)) return;
    if (this.running.has(accountId) || this.held.has(accountId)) { this.again.add(accountId); return; }
    const stop = new AbortController();
    this.stops.set(accountId, stop);
    const run = this.rounds(accountId, stop.signal)
      .catch((e: unknown) => this.io.d.log?.(`mail flags ${accountId}: ${e instanceof Error ? e.message : String(e)}`))
      .finally(() => {
        this.running.delete(accountId);
        this.stops.delete(accountId);
        if (this.again.delete(accountId) && !stop.signal.aborted) this.flush(accountId);
      });
    this.running.set(accountId, run);
  }

  /** After a restart: what an earlier run left pending goes now. */
  flushAll(): void {
    for (const account of this.io.accounts.accounts()) this.flush(account.id);
  }

  /** The account is being removed: its writer stops, and what waits is deleted with its marks, never sent. */
  async stopAccount(accountId: string): Promise<void> {
    // Account ids are never reused: a pass that ends while it is being removed does not wake it again.
    this.removed.add(accountId);
    this.again.delete(accountId);
    this.stops.get(accountId)?.abort();
    await this.running.get(accountId)?.catch(() => {});
  }

  async stop(): Promise<void> {
    this.again.clear();
    for (const stop of this.stops.values()) stop.abort();
    await Promise.all([...this.running.values()].map((p) => p.catch(() => {})));
  }

  private async rounds(accountId: string, signal: AbortSignal): Promise<void> {
    for (;;) {
      if (signal.aborted || !this.io.started()) return;
      const store = this.io.store;
      if (!store?.isOpen() || !this.io.accounts.account(accountId)) return;
      const items = await store.pendingFlags(accountId, ROUND);
      if (!items.length) return;
      // By folder and epoch: one SELECT each. A row not linked to the server (UID 0, an old POP row)
      // has nothing to send: its mark stays in Battuta and stops waiting, so it never fills a round.
      const groups = new Map<string, { folder: string; uidValidity: number; writes: MailFlagWrite[] }>();
      const unlinked: string[] = [];
      for (const { mark, message } of items) {
        const uid = Number(message.data.uid);
        const uidValidity = Number(message.data.uidValidity);
        if (!(uid > 0) || !(uidValidity > 0)) { unlinked.push(mark.id); continue; }
        const folder = String(message.data.folder ?? 'INBOX');
        const key = `${folder}\0${uidValidity}`;
        const group = groups.get(key) ?? { folder, uidValidity, writes: [] };
        group.writes.push(writeOf(mark.id, uid, mark.data));
        groups.set(key, group);
      }
      let settled = await store.keepLocal(unlinked);
      for (const group of groups.values()) {
        if (signal.aborted || !store.isOpen()) return;
        const done = await this.io.actions.writeFlags(accountId, group.folder, group.uidValidity, group.writes, this.actor());
        if (signal.aborted || !store.isOpen()) return;
        // Settled on the mark as it is now: a click while the account was written is newer than what was sent.
        settled += await store.settleFlags(done, group.writes);
      }
      if (settled) this.io.d.publish?.('mail', {});
      // Nothing settled (only unlinked rows, or a stale folder): the next pass brings them back.
      if (!settled || items.length < ROUND) return;
    }
  }
}

/** One mark's pending flags as the writer takes them: the person's value and the server's last known one. */
export function writeOf(id: string, uid: number, mark: Record<string, unknown>): MailFlagWrite {
  const want = (local: 'seen' | 'flagged', base: 'serverSeen' | 'serverFlagged'): MailFlagWant => ({
    local: mark[local] === true,
    base: typeof mark[base] === 'boolean' ? mark[base] as boolean : null,
  });
  return {
    id, uid,
    ...(mark.seenPending === true ? { seen: want('seen', 'serverSeen') } : {}),
    ...(mark.flaggedPending === true ? { flagged: want('flagged', 'serverFlagged') } : {}),
  };
}
