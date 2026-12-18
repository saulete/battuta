import type { Actor, Verdict } from '../../access.ts';
import type { MailFilterDraftView, MailFilterTestView, MailFilterUndoView, MailFilterView, MailFlowActionView } from '../../../shared/mail.ts';
import { MailActionList, MailActionRefused, type MailFlowActionRequest } from '../action-list/index.ts';
import { MailFilters, type MailFilterRunView } from '../filters/index.ts';
import type { MailAccounts } from '../accounts.ts';
import type { MailAccountView } from '../settings.ts';
import type { MailRelocations } from '../relocate/index.ts';
import type { MailStore } from '../store.ts';
import type { MailTags } from '../tags/index.ts';

/**
 * The service's door to the person's filters and to the mailbox actions of a flow (filters/ and
 * action-list/). It is one piece so the service itself stays a facade: it only opens the store and
 * says whether the module is on.
 */
export interface MailFiltersNeeds {
  started(): boolean;
  ensureStore(): Promise<void>;
  filters(): MailFilters | null;
  actions(): MailActionList | null;
}

/** What the service lends the filters and the action list, read when used. */
export interface MailFiltersParts {
  store: () => MailStore | null;
  accounts: MailAccounts;
  tags: () => MailTags | null;
  relocations: () => MailRelocations | null;
  flags: (ids: string[], change: { seen?: boolean; flagged?: boolean }, actor: Actor) => Promise<boolean>;
  decide?: (account: MailAccountView, actor: Actor, action: 'change' | 'delete') => Verdict;
  /** The account's turn, for the flow's trash cap (service/flags.ts, `exclusive`). */
  exclusive?: <T>(account: string, work: () => Promise<T>) => Promise<T>;
  personId: string;
  publish: (type: 'mail' | 'mail-filter-warning', data: unknown) => void;
  now?: () => number;
  log?: (line: string) => void;
  started: () => boolean;
  ensureStore: () => Promise<void>;
}

/** The action list and the filters, built together: the filters use the list and the service its door. */
export function createMailFilters(d: MailFiltersParts): MailFiltersService {
  const actions = new MailActionList({
    store: d.store, accounts: d.accounts, tags: d.tags, relocations: d.relocations, flags: d.flags,
    ...(d.decide ? { decide: d.decide } : {}),
    ...(d.exclusive ? { exclusive: d.exclusive } : {}),
    personId: d.personId, ...(d.now ? { now: d.now } : {}), ...(d.log ? { log: d.log } : {}),
  });
  const filters = new MailFilters({
    accounts: d.accounts, store: d.store, actions, tags: d.tags, publish: d.publish,
    personId: d.personId, ...(d.now ? { now: d.now } : {}),
  });
  return new MailFiltersService({ started: d.started, ensureStore: d.ensureStore, filters: () => filters, actions: () => actions });
}

/** The hooks the classifier needs: the pass before a notice, when filters exist, and another pass. */
export function filterHooks(api: MailFiltersService, accounts: MailAccounts, again: () => void): {
  beforeNotices: () => Promise<void>;
  filterSince: () => number | null;
  filtersPending: () => void;
} {
  return {
    beforeNotices: async () => { const run = await api.run(); if (run.more) again(); },
    filterSince: () => {
      const on = accounts.filters().filter((f) => f.enabled);
      return on.length ? Math.min(...on.map((f) => f.createdAt)) : null;
    },
    filtersPending: again,
  };
}

const NONE: MailFilterRunView = { considered: 0, acted: 0, moved: 0, failed: 0, warnings: 0, more: false };

export class MailFiltersService {
  private readonly n: MailFiltersNeeds;

  constructor(n: MailFiltersNeeds) { this.n = n; }

  async list(): Promise<MailFilterView[]> {
    if (!this.n.started()) return [];
    await this.n.ensureStore();
    const filters = this.n.filters();
    return filters ? await filters.list() : [];
  }

  async save(draft: MailFilterDraftView, confirmed: boolean, id?: string): Promise<MailFilterView> {
    await this.n.ensureStore();
    const filters = this.n.filters();
    if (!this.n.started() || !filters) throw new MailActionRefused('disabled');
    return await filters.save(draft, confirmed, id);
  }

  async remove(id: string): Promise<boolean> {
    if (!this.n.started()) throw new MailActionRefused('disabled');
    const filters = this.n.filters();
    return filters ? await filters.remove(id) : false;
  }

  async test(draft: MailFilterDraftView): Promise<MailFilterTestView> {
    await this.n.ensureStore();
    const filters = this.n.filters();
    if (!this.n.started() || !filters) throw new MailActionRefused('disabled');
    return await filters.test(draft);
  }

  async undo(messageId: string): Promise<MailFilterUndoView> {
    await this.n.ensureStore();
    const filters = this.n.filters();
    if (!this.n.started() || !filters) throw new MailActionRefused('disabled');
    return await filters.undo(messageId);
  }

  async run(): Promise<MailFilterRunView> {
    if (!this.n.started()) return NONE;
    await this.n.ensureStore();
    const filters = this.n.filters();
    return filters ? await filters.run() : NONE;
  }

  async flow(request: MailFlowActionRequest, author: { actor: Actor; confirmed?: boolean; name?: string }): Promise<MailFlowActionView> {
    await this.n.ensureStore();
    const actions = this.n.actions();
    if (!actions) throw new MailActionRefused('disabled');
    const done = await actions.flow(request, author);
    return { action: done.action, applied: done.applied };
  }

  decision(actor: Actor): 'yes' | 'ask' | 'no' {
    if (!this.n.started()) return 'no';
    return this.n.actions()?.decision(actor) ?? 'no';
  }
}
