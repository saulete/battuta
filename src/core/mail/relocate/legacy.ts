import type { Actor } from '../../access.ts';
import type { MailLegacyView, MailRelocateTarget } from '../../../shared/mail.ts';
import type { MailIo } from '../service/deps.ts';
import { relocateAccount, type RelocateDeps } from './engine.ts';
import { itemOf } from './items.ts';
import { applyLocal, type LocalDeps } from './local.ts';

/**
 * The marks earlier versions kept only in Battuta («Archivado», «Descartado»). Nothing moves by
 * itself: Correo asks once, and the answer is kept per account (`mail.state`). «Moverlos» moves
 * them in the account in rounds, archived to the Archive and discarded to the Trash, and ends each
 * mark only when its message moved; the marks that are left are the queue, so a restart goes on
 * where it stopped, never moving one twice. A message no longer in its folder (not even by its
 * Message-ID: a new epoch keeps it) is only taken out of that folder in Battuta; a folder the
 * server would not open keeps its marks for the next round («Mover ahora», or the next start). «Dejarlos así»
 * keeps them hidden as they were, in the column's «Archivados en Battuta» while any is left.
 */

/** Marks per round; a round that moves nothing ends the work until the next start or answer. */
const ROUND = 200;

export class MailLegacyMarks {
  private readonly io: MailIo;
  private readonly deps: () => RelocateDeps & LocalDeps;
  private readonly running = new Map<string, Promise<void>>();
  private stopped = false;

  constructor(io: MailIo, deps: () => RelocateDeps & LocalDeps) {
    this.io = io;
    this.deps = deps;
  }

  /** The counts and the answer across the person's accounts: unanswered wins, then moving. */
  async view(): Promise<MailLegacyView> {
    const out: MailLegacyView = { archived: 0, discarded: 0, answer: 'keep', moving: this.running.size > 0 };
    const store = this.io.store;
    if (!this.io.started() || !store?.isOpen()) return out;
    let unanswered = false;
    let moving = false;
    for (const account of this.io.accounts.accounts()) {
      const counts = await store.legacyCounts(account.id);
      if (!counts.archived && !counts.discarded) continue;
      out.archived += counts.archived;
      out.discarded += counts.discarded;
      const answer = await store.legacyAnswer(account.id);
      if (answer === null) unanswered = true;
      if (answer === 'move') moving = true;
    }
    out.answer = unanswered ? null : moving ? 'move' : 'keep';
    return out;
  }

  /**
   * The person's answer, for every account that has old marks: «Moverlos» (also from the column's
   * «Mover ahora») starts the work; «Dejarlos así» only answers the accounts not answered yet.
   */
  async answer(answer: 'move' | 'keep', actor: Actor): Promise<MailLegacyView> {
    const store = this.io.store;
    if (store?.isOpen()) {
      for (const account of this.io.accounts.accounts()) {
        const counts = await store.legacyCounts(account.id);
        if (!counts.archived && !counts.discarded) continue;
        if (answer === 'keep' && (await store.legacyAnswer(account.id)) !== null) continue;
        await store.saveLegacyAnswer(account.id, answer);
        if (answer === 'move') this.start(account.id, actor);
      }
    }
    this.io.d.publish?.('mail', {});
    return await this.view();
  }

  /** After a start: what «Moverlos» left halfway goes on. */
  async resume(actor: Actor): Promise<void> {
    const store = this.io.store;
    if (!store?.isOpen()) return;
    for (const account of this.io.accounts.accounts()) {
      if ((await store.legacyAnswer(account.id)) !== 'move') continue;
      const counts = await store.legacyCounts(account.id);
      if (counts.archived || counts.discarded) this.start(account.id, actor);
    }
  }

  async stop(): Promise<void> {
    this.stopped = true;
    await Promise.allSettled([...this.running.values()]);
  }

  private start(account: string, actor: Actor): void {
    if (this.running.has(account) || this.stopped) return;
    const run = this.work(account, actor)
      .catch((e: unknown) => this.io.d.log?.(`mail old marks ${account}: ${e instanceof Error ? e.message : String(e)}`))
      .finally(() => { this.running.delete(account); this.io.d.publish?.('mail', {}); });
    this.running.set(account, run);
  }

  private async work(account: string, actor: Actor): Promise<void> {
    for (;;) {
      const store = this.io.store;
      if (this.stopped || !store?.isOpen() || !this.io.accounts.account(account)?.imap) return;
      const marks = await store.legacyMarks(account, ROUND);
      if (!marks.length) return;
      let progress = 0;
      for (const kind of ['trash', 'archive'] as const) {
        const ids = marks.filter((m) => (kind === 'trash') === (m.data.discarded === true)).map((m) => m.id);
        if (ids.length && !this.stopped) progress += await this.round(account, ids, { kind }, actor);
      }
      this.io.d.publish?.('mail', {});
      if (!progress) return;
    }
  }

  /** One round of one kind; how many marks it ended. */
  private async round(account: string, ids: string[], target: MailRelocateTarget, actor: Actor): Promise<number> {
    const d = this.deps();
    const store = d.store;
    const items = [];
    for (const id of ids) {
      const message = await store.message(id);
      if (!message) { await store.clearLegacy([id]); continue; }
      const item = itemOf({ message, mark: (await store.marksFor([id]))[0] ?? null }, true);
      if (item) items.push(item);
    }
    if (!items.length) return ids.length;
    const outcome = await relocateAccount(d, account, items, target, actor, [target.kind === 'trash' ? 'delete' : 'change'], { findMissing: true });
    await applyLocal(d, account, outcome);
    // Already where it would go (or nothing to archive in Gmail): the mark ends, nothing moves.
    await store.clearLegacy(outcome.skippedIds);
    const held = d.drafts?.isOpen() ? await d.drafts.openMessages(outcome.gone.map((g) => g.id)) : new Set<string>();
    for (const gone of outcome.gone) {
      if (held.has(gone.id)) await store.clearLegacy([gone.id]);
      else await store.relocateRow(gone.id, null, false);
    }
    return outcome.done.length + outcome.skippedIds.length + outcome.gone.length;
  }
}
