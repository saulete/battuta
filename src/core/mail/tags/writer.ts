import type { Actor } from '../../access.ts';
import type { MailAccounts } from '../accounts.ts';
import type { MailActions } from '../actions.ts';
import type { MailStore } from '../store.ts';
import type { MailTagSettled, MailTaggingRecord, MailTagsStore } from './store.ts';
import type { MailTagWrite } from './remote.ts';

const ROUND = 200;

export interface MailTagWriterDeps {
  store: MailTagsStore;
  /** The mail store: a tagging waits by row id, and a move finds it again by Message-ID. */
  mail: () => MailStore | null;
  accounts: MailAccounts;
  actions: Pick<MailActions, 'writeTags'>;
  personId: string;
  /**
   * The account's turn (service/flags.ts, `exclusive`), the same one read, the star and a move
   * take: a tag is never written beside them, and they never run beside a tag.
   */
  exclusive: <T>(account: string, work: () => Promise<T>) => Promise<T>;
  publish?: (type: 'mail', data: unknown) => void;
  log?: (line: string) => void;
}

/**
 * One writer per account, one round at a time, like the read and the star: the tag is Battuta's at
 * once and waits for the account; the writer sends what waits after the click, after a restart and
 * after each good pass. A row that moved is found again by its Message-ID, so a tag follows the
 * message. A folder that keeps no keyword settles its tags only here, and the account remembers it.
 */
export class MailTagWriter {
  private readonly d: MailTagWriterDeps;
  private readonly running = new Map<string, Promise<void>>();
  private readonly again = new Set<string>();
  private readonly removed = new Set<string>();

  constructor(d: MailTagWriterDeps) { this.d = d; }

  flush(accountId: string): void {
    if (this.removed.has(accountId)) return;
    if (this.running.has(accountId)) { this.again.add(accountId); return; }
    const run = this.rounds(accountId)
      .catch((e: unknown) => this.d.log?.(`mail tags ${accountId}: ${e instanceof Error ? e.message : String(e)}`))
      .finally(() => {
        this.running.delete(accountId);
        if (this.again.delete(accountId)) this.flush(accountId);
      });
    this.running.set(accountId, run);
  }

  flushAll(): void {
    for (const account of this.d.accounts.accounts()) this.flush(account.id);
  }

  /** Waits until what this account had pending is settled (or a failed round ended). */
  async settleNow(accountId: string): Promise<void> {
    for (let round = 0; round < 50; round++) {
      this.flush(accountId);
      const run = this.running.get(accountId);
      if (!run) return;
      await run.catch(() => {});
      if (!this.running.has(accountId) && !this.again.has(accountId)) return;
    }
  }

  /** The account is being removed: what waits is deleted with its rows, never sent. */
  async stopAccount(accountId: string): Promise<void> {
    this.removed.add(accountId);
    this.again.delete(accountId);
    await this.running.get(accountId)?.catch(() => {});
  }

  async stop(): Promise<void> {
    this.again.clear();
    await Promise.all([...this.running.values()].map((p) => p.catch(() => {})));
  }

  private async rounds(accountId: string): Promise<void> {
    for (;;) {
      if (!this.d.store.isOpen() || !this.d.accounts.account(accountId)) return;
      const items = await this.d.store.pending(accountId, ROUND);
      if (!items.length) return;
      // In the account's turn, like a move: the writer of read and star waits, and a flush asked
      // meanwhile goes after this round.
      const settled = await this.d.exclusive(accountId, () => this.round(accountId, items));
      if (settled) this.d.publish?.('mail', {});
      if (!settled || items.length < ROUND) return;
    }
  }

  /** One round: resolve each tagging's message, group by folder, and let the account answer. */
  private async round(accountId: string, items: MailTaggingRecord[]): Promise<number> {
    const mail = this.d.mail();
    if (!mail?.isOpen()) return 0;
    const groups = new Map<string, { folder: string; uidValidity: number; writes: MailTagWrite[]; taggings: MailTaggingRecord[] }>();
    const settled: MailTagSettled[] = [];
    for (const tagging of items) {
      const message = await this.messageOf(mail, tagging);
      if (!message) { settled.push({ id: tagging.id, ok: false }); continue; }
      const uid = Number(message.data.uid ?? 0);
      const uidValidity = Number(message.data.uidValidity ?? 0);
      const folder = String(message.data.folder ?? '');
      // A row the pass has not linked yet (it just moved and the server gave no UID): the tag waits,
      // still pending, for the next round. Settling it here would make the next read of the account
      // take it for a tag that is no longer there and drop it.
      if (!(uid > 0) || !(uidValidity > 0) || !folder) continue;
      const key = `${folder}\0${uidValidity}`;
      const group = groups.get(key) ?? { folder, uidValidity, writes: [], taggings: [] };
      group.writes.push({
        id: tagging.id, uid, name: tagging.remote, keyword: tagging.keyword,
        remote: tagging.remote, removed: tagging.removed,
      });
      group.taggings.push(tagging);
      groups.set(key, group);
    }
    const actor: Actor = { kind: 'person', id: this.d.personId };
    for (const group of groups.values()) {
      const mode = (await this.d.store.state(accountId))?.mode ?? null;
      if (mode === 'local') {
        for (const tagging of group.taggings) settled.push({ id: tagging.id, ok: false, local: true });
        continue;
      }
      try {
        const done = await this.d.actions.writeTags(accountId, group.folder, group.uidValidity, group.writes, actor);
        const byId = new Map(group.taggings.map((tagging) => [tagging.id, tagging]));
        const settledHere = new Map(done.items.map((item) => [item.id, item]));
        // A message that moved is found again by its Message-ID, once: the tag follows it.
        for (const item of done.items.filter((one) => one.gone)) {
          const tagging = byId.get(item.id);
          const found = tagging?.messageId ? await this.d.mail()?.byMessageId(accountId, tagging.messageId) : null;
          const folder = String(found?.data.folder ?? '');
          const uid = Number(found?.data.uid ?? 0);
          const uidValidity = Number(found?.data.uidValidity ?? 0);
          if (!found) {
            settledHere.set(item.id, tagging?.removed ? item : { id: item.id, ok: false });
            continue;
          }
          // The new row is not linked yet: it keeps waiting instead of settling as a local tag.
          if (!folder || !(uid > 0) || !(uidValidity > 0)) continue;
          const again = await this.d.actions.writeTags(accountId, folder, uidValidity, [
            { ...group.writes.find((one) => one.id === item.id)!, uid },
          ], actor);
          settledHere.set(item.id, again.items[0] ?? { id: item.id, ok: false });
        }
        settled.push(...settledHere.values());
        await this.d.store.saveState(accountId, { mode: done.mode, folder: group.folder, uidValidity: group.uidValidity });
      } catch (e) {
        // A broken connection settles nothing: what waits goes in the next round.
        this.d.log?.(`mail tags ${accountId}: ${e instanceof Error ? e.message : String(e)}`);
      }
    }
    if (!settled.length) return 0;
    const removedOf = new Map(items.map((tagging) => [tagging.id, tagging.removed]));
    return await this.d.store.settle(settled.map((one) => ({ ...one, removed: removedOf.get(one.id) === true })));
  }

  /** The message row a tagging names, or the one its Message-ID found after a move; null when gone. */
  private async messageOf(mail: MailStore, tagging: MailTaggingRecord) {
    const byId = await mail.message(tagging.message);
    if (byId) return byId;
    return tagging.messageId ? await mail.byMessageId(tagging.account, tagging.messageId) : null;
  }
}
