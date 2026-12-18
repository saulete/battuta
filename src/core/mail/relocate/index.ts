import type { Actor } from '../../access.ts';
import type { MailLegacyView, MailRelocateFrom, MailRelocateTarget, MailRelocateView } from '../../../shared/mail.ts';
import { MailActionError } from '../actions.ts';
import type { MailIo } from '../service/deps.ts';
import { codeOf, needsOf, relocateAccount, type RelocateDeps, type RelocateItem } from './engine.ts';
import { chosen, itemOf } from './items.ts';
import { applyLocal, type LocalDeps } from './local.ts';
import { MailRelocateWindows, undoAccount } from './undo.ts';
import { MailLegacyMarks } from './legacy.ts';

export { MADE_ARCHIVE } from './engine.ts';
export { chosen, itemOf } from './items.ts';

/** What moving one copy did: the row in its new folder (when Battuta keeps one) and where it went. */
export interface MailSingleMove {
  moved: number;
  failed: number;
  skipped: number;
  target: string | null;
  error: import('../../../shared/mail.ts').MailRelocateCode | null;
  rowId: string | null;
}

/**
 * «Archivar», «Papelera» and «Mover a», done in the account itself (Gmail, Outlook and any other
 * program see it), with a 15-second «Deshacer» that takes back only what this move took; and the
 * marks earlier versions kept only in Battuta (legacy.ts). Nothing is ever deleted for good.
 *
 * Only the copies of the folder on screen move: a thread with messages in other folders keeps those
 * where they are. Moving is the mailbox's `change`, the trash its `delete`; a session asks like
 * always (the routes are the person's own click).
 */
export class MailRelocations {
  private readonly io: MailIo;
  private readonly windows: MailRelocateWindows;
  readonly legacy: MailLegacyMarks;

  constructor(io: MailIo, o: { now?: () => number; schedule?: (fn: () => void, ms: number) => () => void } = {}) {
    this.io = io;
    this.windows = new MailRelocateWindows(o);
    this.legacy = new MailLegacyMarks(io, () => this.deps());
  }

  /**
   * Moves one copy, not its whole thread: a filter acts on the message that matched. With
   * `findMissing`, the server finds it again by its Message-ID (the filter's «Deshacer» reads no
   * window in memory). `rowId` is the row in the target folder, when Battuta keeps one.
   */
  async moveOne(accountId: string, id: string, target: MailRelocateTarget, actor: Actor, o: { findMissing?: boolean } = {}): Promise<MailSingleMove> {
    const store = await this.ready();
    const row = await store.message(id);
    if (!row) throw new MailActionError('not-found');
    const item = itemOf({ message: row, mark: (await store.marksFor([id]))[0] ?? null }, o.findMissing === true);
    if (!item) throw new MailActionError('not-found');
    const trash = (await store.folders(accountId)).find((f) => f.role === 'trash')?.name ?? null;
    const outcome = await relocateAccount(this.deps(), accountId, [item], target, actor, needsOf(target, trash), { findMissing: o.findMissing === true });
    const entries = await applyLocal(this.deps(), accountId, outcome);
    this.io.d.publish?.('mail', {});
    return {
      moved: outcome.done.length,
      failed: outcome.failed,
      skipped: outcome.skipped,
      target: outcome.target,
      error: outcome.error,
      rowId: entries[0]?.snaps[0]?.targetId ?? null,
    };
  }

  /** Moves the chosen threads' copies; how many moved, and the handle to undo it. */
  async move(ids: string[], from: MailRelocateFrom, target: MailRelocateTarget, actor: Actor): Promise<MailRelocateView> {
    const store = await this.ready();
    const byAccount = new Map<string, RelocateItem[]>();
    const seen = new Set<string>();
    let failed = 0;
    for (const root of [...new Set(ids)]) {
      const row = await store.message(root);
      if (!row) continue;
      const account = String(row.data.account ?? '');
      if (!this.io.accounts.account(account)) throw new MailActionError('not-found');
      const key = String(row.data.threadKey ?? '');
      const items = key ? await store.thread(account, key) : [{ message: row, mark: (await store.marksFor([root]))[0] ?? null }];
      for (const one of chosen(items, from)) {
        if (seen.has(one.message.id)) continue;
        seen.add(one.message.id);
        const item = itemOf(one);
        if (!item) { failed++; continue; }
        byAccount.set(account, [...(byAccount.get(account) ?? []), item]);
      }
    }
    if (!byAccount.size && !failed) throw new MailActionError('not-found');
    const view: MailRelocateView = { id: null, moved: 0, failed, skipped: 0, target: null, created: false, expiresAt: 0 };
    if (failed) view.error = 'not-found';
    const entries = [];
    for (const [account, items] of byAccount) {
      const trash = (await store.folders(account)).find((f) => f.role === 'trash')?.name ?? null;
      const outcome = await relocateAccount(this.deps(), account, items, target, actor, needsOf(target, trash));
      if (outcome.error === 'denied' && byAccount.size === 1) throw new MailActionError('denied');
      entries.push(...await applyLocal(this.deps(), account, outcome));
      view.moved += outcome.done.length;
      view.failed += outcome.failed;
      view.skipped += outcome.skipped;
      view.target ??= outcome.target;
      view.created ||= outcome.created;
      if (outcome.error) view.error ??= outcome.error;
      await this.audit(actor, account, target, outcome.done.length, outcome.failed);
    }
    if (entries.length) Object.assign(view, this.windows.open(entries));
    this.io.d.publish?.('mail', {});
    return view;
  }

  /** «Deshacer»: what this move took goes back where it was; null when its window is gone. */
  async undo(id: string, actor: Actor): Promise<{ undone: number; failed: number } | null> {
    await this.ready();
    const entries = this.windows.take(id);
    if (!entries) return null;
    const byAccount = new Map<string, typeof entries>();
    for (const entry of entries) byAccount.set(entry.account, [...(byAccount.get(entry.account) ?? []), entry]);
    let undone = 0;
    let failed = 0;
    for (const [account, group] of byAccount) {
      const one = await undoAccount(this.deps(), account, group, actor);
      undone += one.undone;
      failed += one.failed;
    }
    this.io.d.publish?.('mail', {});
    return { undone, failed };
  }

  /** The old marks across the person's accounts, for the notice and the column. */
  legacyView(): Promise<MailLegacyView> { return this.legacy.view(); }

  stop(): Promise<void> {
    this.windows.stop();
    return this.legacy.stop();
  }

  private deps(): RelocateDeps & LocalDeps {
    const store = this.io.store!;
    return {
      actions: this.io.actions,
      store,
      drafts: this.io.draftStore,
      exclusive: (account, work) => this.io.flags()?.exclusive(account, work) ?? work(),
    };
  }

  private async ready() {
    if (!this.io.started()) throw new MailActionError('disabled');
    await this.io.ensureStore();
    const store = this.io.store;
    if (!store?.isOpen()) throw new MailActionError('disabled');
    return store;
  }

  private async audit(actor: Actor, account: string, target: MailRelocateTarget, moved: number, failed: number): Promise<void> {
    try {
      await this.io.d.audit?.({
        at: (this.io.d.now ?? Date.now)(),
        principal: actor.kind === 'person' ? actor.id : `${actor.kind}:${actor.id}`,
        action: `mail.${target.kind === 'folder' ? 'move' : target.kind}`,
        detail: `${account}: ${moved} moved, ${failed} failed`,
      });
    } catch (e) {
      this.io.d.log?.(`mail relocate audit: ${codeOf(e)}`);
    }
  }
}

