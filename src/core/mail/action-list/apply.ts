import type { Actor, Verdict } from '../../access.ts';
import type { StoreRecord } from '../../data-store.ts';
import type { MailFilterActionView, MailFlowActionView } from '../../../shared/mail.ts';
import { mailboxBase, mailboxOwner } from '../access.ts';
import type { MailAccounts } from '../accounts.ts';
import type { MailAccountView } from '../settings.ts';
import type { MailStore } from '../store.ts';
import type { MailRelocations } from '../relocate/index.ts';
import type { MailTags } from '../tags/index.ts';
import {
  MailActionRefused, relocateTargetOf, type MailActionOutcome, type MailActionPlan, type MailFlowActionRequest,
} from './specs.ts';

/**
 * The one list of mailbox actions (action-list/specs.ts): it wraps the writers of tags, read and the
 * star, and the moves in the account, in the account's turn. A filter acts as the person; a flow
 * step first asks the routine's permission (its `change`, and `delete` for the trash), with the same
 * rule as leaving a draft: the default ask lets it, an ask the person set by hand needs the click on
 * the case, and a no refuses. The write itself is the person's own, so the account's `authorize`
 * sees the owner.
 */
export interface MailActionListDeps {
  store: () => MailStore | null;
  accounts: MailAccounts;
  tags: () => MailTags | null;
  relocations: () => MailRelocations | null;
  /** The person's read and star (`service/flags.ts`), with its one writer. */
  flags: (ids: string[], change: { seen?: boolean; flagged?: boolean }, actor: Actor) => Promise<boolean>;
  /** The mailbox's answer for an actor; absent, the defaults of `mailboxBase`. */
  decide?: (account: MailAccountView, actor: Actor, action: 'change' | 'delete') => Verdict;
  /**
   * The account's turn (service/flags.ts, `exclusive`): a flow's trash cap is counted and applied
   * inside it, so two calls at once cannot both pass it. Absent: the work runs as it is.
   */
  exclusive?: <T>(account: string, work: () => Promise<T>) => Promise<T>;
  personId: string;
  now?: () => number;
  log?: (line: string) => void;
}

export class MailActionList {
  private readonly d: MailActionListDeps;

  constructor(d: MailActionListDeps) { this.d = d; }

  /** The person: a filter's actor, and the mailbox owner who writes for an allowed flow. */
  person(): Actor { return { kind: 'person', id: this.d.personId }; }

  /**
   * What a plan does before a move: its tags and its read and star. The caller writes the record of
   * what it did on the mark next, and only then moves it, so a move that fails cannot leave a
   * record of something that did not happen.
   */
  applyBefore(account: string, row: StoreRecord, plan: MailActionPlan, actor: Actor): Promise<void> {
    return this.before(account, row, plan, actor);
  }

  /** The move, last: one copy, never its whole thread. `findMissing` reads it again by its Message-ID. */
  async applyMove(account: string, row: StoreRecord, plan: MailActionPlan, actor: Actor, o: { findMissing?: boolean } = {}): Promise<MailActionOutcome> {
    if (!plan.move) return { rowId: row.id, moved: false, target: null };
    const relocations = this.d.relocations();
    if (!relocations) throw new MailActionRefused('disabled');
    const result = await relocations.moveOne(account, row.id, relocateTargetOf(plan.move), actor, o.findMissing === true ? { findMissing: true } : {});
    if (result.error) {
      const code = result.error === 'no-folder' || result.error === 'no-trash' || result.error === 'unsupported' || result.error === 'denied'
        ? (result.error === 'no-trash' ? 'no-folder' : result.error)
        : result.error === 'not-found' ? 'not-found' : 'imap';
      throw new MailActionRefused(code, result.error);
    }
    if (!result.moved) {
      // Nothing to do (already there, or the copy is not in its folder): the row stays as it is.
      return { rowId: row.id, moved: false, target: result.target };
    }
    return { rowId: result.rowId ?? row.id, moved: true, target: result.target };
  }

  /**
   * One action on the messages of one of the person's accounts, as a flow's step. Every message is
   * checked before anything is written; a message of another person is one that is not there. It
   * writes the same record a filter writes, so the same «Deshacer» takes it back: who touched it,
   * what it did and the read and the star as they were.
   */
  async flow(request: MailFlowActionRequest, author: { actor: Actor; confirmed?: boolean; name?: string }): Promise<MailFlowActionView> {
    if (!['label', 'unlabel', 'move', 'archive', 'trash', 'star', 'read'].includes(request.action)) throw new MailActionRefused('bad-input', 'action');
    if (request.messages.length < 1 || request.messages.length > 50) throw new MailActionRefused('too-many');
    const store = this.d.store();
    if (!store?.isOpen()) throw new MailActionRefused('disabled');
    const own = this.d.accounts.accounts().filter((a) => a.imap && mailboxOwner(a, this.d.personId) === this.d.personId);
    if (!own.length) throw new MailActionRefused('account');
    const rows: Array<{ row: StoreRecord; seenBefore: boolean; flaggedBefore: boolean }> = [];
    const seen = new Set<string>();
    for (const ref of [...new Set(request.messages)]) {
      const row = await this.resolve(ref, own);
      if (!row) throw new MailActionRefused('not-found');
      if (seen.has(row.id)) continue;
      seen.add(row.id);
      const mark = await store.mark(row.id);
      rows.push({ row, seenBefore: mark?.data.seen === true, flaggedBefore: mark?.data.flagged === true });
    }
    const accountId = String(rows[0]!.row.data.account ?? '');
    if (rows.some(({ row }) => String(row.data.account ?? '') !== accountId)) throw new MailActionRefused('mixed-account');
    if (request.account && !this.names(own.find((a) => a.id === accountId), request.account)) throw new MailActionRefused('not-found');
    const account = own.find((a) => a.id === accountId);
    if (!account) throw new MailActionRefused('account');
    const plan = await this.planOf(request, account, store);
    const trash = await this.needsDelete(account, plan, store);
    this.allowed(account, author.actor, trash ? 'delete' : 'change', author.confirmed === true);
    const now = (this.d.now ?? Date.now)();
    if (trash) await this.reserveTrash(account, rows.map((one) => one.row), now);
    const writer = this.person();
    const actions = this.actionsView(plan);
    const filterId = author.actor.id;
    const filterName = author.name ?? author.actor.id;
    for (const { row, seenBefore, flaggedBefore } of rows) {
      try {
        // What waits in the account (read, the star) and the tags go first; a move writes them before
        // it moves the copy anyway, and the tag writer follows a moved message by its Message-ID.
        await this.before(account.id, row, plan, writer);
        await store.mark(row.id, {
          filterAt: now, filterId, filterName,
          filterActions: JSON.stringify({ actions, seenBefore, flaggedBefore, by: 'flow' }),
          filterSeen: plan.seen === true, filterTries: 0, filterUndone: false,
          actionBy: 'flow', actionAt: now, ...(trash ? { trashedAt: now } : {}),
        });
        if (plan.move) await this.applyMove(account.id, row, plan, writer);
      } catch (e) {
        // Nothing is left saying the flow touched a message that it did not; the tags and flags it
        // wrote stay, and the person can take them off.
        await store.mark(row.id, {
          filterAt: null, filterId: null, filterName: null, filterActions: null, filterSeen: false, filterTries: 0,
          actionBy: null, actionAt: 0, trashedAt: 0, trashFilterId: null,
        }).catch(() => {});
        throw e;
      }
    }
    return { action: request.action, applied: rows.length };
  }

  /**
   * The decision a flow is told about this tool for its actor: `no` when no account lets it change
   * anything, `ask` when the person asked by hand (on change or on delete), `yes` otherwise.
   */
  decision(actor: Actor): 'yes' | 'ask' | 'no' {
    const own = this.d.accounts.accounts().filter((a) => a.imap && mailboxOwner(a, this.d.personId) === this.d.personId);
    if (!own.length) return 'no';
    let ask = false;
    let any = false;
    for (const account of own) {
      const change = this.verdict(account, actor, 'change');
      const remove = this.verdict(account, actor, 'delete');
      if (change.decision !== 'no') any = true;
      if (this.asks(change) || this.asks(remove)) ask = true;
    }
    if (!any) return 'no';
    return ask ? 'ask' : 'yes';
  }

  private async before(account: string, row: StoreRecord, plan: MailActionPlan, actor: Actor): Promise<void> {
    if (plan.labels.length) {
      const tags = this.d.tags();
      if (!tags?.isOpen()) throw new MailActionRefused('disabled');
      for (const label of plan.labels) {
        try {
          await tags.apply(actor, [row.id], label.tag, label.on);
        } catch (e) {
          // A tag removed after the filter was saved is not a reason to lose the rest of the plan.
          if (label.on) this.d.log?.(`mail action tag ${account}: ${e instanceof Error ? e.message : String(e)}`);
        }
      }
      // A move takes a copy of the account's own flags: the tags reach this copy first, or the
      // next round finds the message in a folder whose row has no UID yet.
      if (plan.move) await tags.settleNow(account);
    }
    if (plan.seen !== undefined || plan.flagged !== undefined) {
      await this.d.flags([row.id], {
        ...(plan.seen !== undefined ? { seen: plan.seen } : {}),
        ...(plan.flagged !== undefined ? { flagged: plan.flagged } : {}),
      }, actor);
    }
  }

  /**
   * The flow's trash cap, counted and applied inside the account's turn: the marks that say «the
   * flow trashed this» are written before the turn ends, so a second call at once sees them.
   */
  private async reserveTrash(account: MailAccountView, rows: StoreRecord[], now: number): Promise<void> {
    const store = this.d.store()!;
    const work = async (): Promise<void> => {
      const since = now - 60 * 60_000;
      if (await store.flowTrashCount(account.id, since) + rows.length > 100) throw new MailActionRefused('capped');
      await store.markMany(rows.map((row) => ({ id: row.id, data: { actionBy: 'flow', actionAt: now, trashedAt: now } })));
    };
    await (this.d.exclusive ? this.d.exclusive(account.id, work) : work());
  }

  /** The plan as the line and the undo record keep it. */
  private actionsView(plan: MailActionPlan): MailFilterActionView[] {
    const out: MailFilterActionView[] = [];
    for (const label of plan.labels) {
      out.push({ kind: label.on ? 'label' : 'unlabel', tag: label.tag, ...(label.name ? { tagName: label.name } : {}) });
    }
    if (plan.seen !== undefined) out.push({ kind: 'read' });
    if (plan.flagged !== undefined) out.push({ kind: 'star' });
    if (plan.move?.kind === 'archive') out.push({ kind: 'archive' });
    else if (plan.move?.kind === 'trash') out.push({ kind: 'trash' });
    else if (plan.move?.kind === 'move' && plan.move.folder) out.push({ kind: 'move', folder: plan.move.folder });
    return out;
  }

  private async planOf(request: MailFlowActionRequest, account: MailAccountView, store: MailStore): Promise<MailActionPlan> {
    const plan: MailActionPlan = { labels: [] };
    if (request.action === 'label' || request.action === 'unlabel') {
      const tags = this.d.tags();
      if (!tags?.isOpen()) throw new MailActionRefused('disabled');
      const wanted = request.tag?.trim() ?? '';
      if (!wanted) throw new MailActionRefused('bad-input', 'tag');
      const tag = (await tags.resolve(wanted)) ?? (await tags.list(this.person())).find((t) => t.name.toLowerCase() === wanted.toLowerCase()) ?? null;
      if (!tag) throw new MailActionRefused('tag');
      plan.labels.push({ tag: tag.id, on: request.action === 'label', name: tag.name });
      return plan;
    }
    if (request.action === 'star') { plan.flagged = true; return plan; }
    if (request.action === 'read') { plan.seen = true; return plan; }
    if (request.action === 'archive') { plan.move = { kind: 'archive' }; return plan; }
    if (request.action === 'trash') { plan.move = { kind: 'trash' }; return plan; }
    const folder = request.folder?.trim() ?? '';
    if (!folder) throw new MailActionRefused('bad-input', 'folder');
    const found = (await store.folders(account.id)).find((f) => f.name === folder);
    if (!found) throw new MailActionRefused('no-folder');
    if (found.role === 'inbox') throw new MailActionRefused('inbox-folder');
    plan.move = { kind: 'move', folder: found.name };
    return plan;
  }

  private async resolve(ref: string, own: MailAccountView[]): Promise<StoreRecord | null> {
    const store = this.d.store()!;
    const value = ref.trim();
    if (/^<[^<>\s]+>$/.test(value)) {
      for (const account of own) {
        const row = await store.byMessageId(account.id, value);
        if (row) return row;
      }
      return null;
    }
    const row = value ? await store.message(value).catch(() => null) : null;
    if (!row) return null;
    const owner = own.find((a) => a.id === String(row.data.account ?? ''));
    return owner ? row : null;
  }

  private names(account: MailAccountView | undefined, wanted: string): boolean {
    if (!account) return false;
    const value = wanted.trim().toLowerCase();
    return account.id === wanted || account.address.toLowerCase() === value || account.name.toLowerCase() === value;
  }

  /** The trash action, and a move into the account's trash folder, ask `delete`; any other move `change`. */
  private async needsDelete(account: MailAccountView, plan: MailActionPlan, store: MailStore): Promise<boolean> {
    if (plan.move?.kind === 'trash') return true;
    if (plan.move?.kind !== 'move' || !plan.move.folder) return false;
    if (account.trashFolder === plan.move.folder) return true;
    return (await store.folders(account.id)).some((f) => f.name === plan.move!.folder && f.role === 'trash');
  }

  private allowed(account: MailAccountView, actor: Actor, action: 'change' | 'delete', confirmed: boolean): void {
    const v = this.verdict(account, actor, action);
    if (v.decision === 'no') throw new MailActionRefused('denied');
    if (v.decision === 'ask' && v.decidedBy !== 'default' && !confirmed) throw new MailActionRefused('ask');
  }

  private verdict(account: MailAccountView, actor: Actor, action: 'change' | 'delete'): Verdict {
    return this.d.decide?.(account, actor, action) ?? { decision: mailboxBase(actor, action).base, decidedBy: 'default' };
  }

  private asks(v: Verdict): boolean { return v.decision === 'ask' && v.decidedBy !== 'default'; }
}
