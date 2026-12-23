import { signal } from '@preact/signals';
import type { MailAccountBrief, MailDraftView, MailFolderView, MailInboxFilter, MailTagView } from '../../src/shared/mail.ts';
import { api } from './api.ts';
import { go, route } from './store.ts';

/** The filter the list shows, the account picked, and the number the menu says beside Correo. */
export const mailFilter = signal<MailInboxFilter>('important');
export const mailAccount = signal<string>('');
/**
 * The real folder the list shows when the filter is `folder`: its account, the name the server
 * gave (the key) and the decoded name for the heading.
 */
export const mailFolder = signal<{ account: string; name: string; display: string } | null>(null);
/**
 * «Borradores» chosen in the column: the list is the drafts, not a filter of the inbox. One door,
 * so every other folder clears it and the way back from a thread knows where it came from.
 */
export const mailDraftsView = signal<boolean>(false);
/** The common tag the list shows when the filter is `tag`, with its name for the heading. */
export const mailTag = signal<{ id: string; name: string } | null>(null);
/** The person's own tags, as the column and the menu show them (the inbox view brings them). */
export const mailTags = signal<MailTagView[]>([]);
export const mailUnread = signal<number>(0);
/** The accounts' real folders as the last view gave them: the column and «Mover a» read them. */
export const mailFolders = signal<MailFolderView[]>([]);
/** Bumped after a mark or a new poll so the open list loads again. */
export const mailRefresh = signal<number>(0);
/** Bumped when a supervised reply is offered, written or decided: the reader reads it again. */
export const mailDraftsTick = signal<number>(0);

/** Bumped when the server says mail came in or an account's state changed: the open list reads it quietly. */
export const mailLive = signal<number>(0);

/** The text in the search field: the field keeps it while the results replace the list. */
export const mailSearchText = signal<string>('');
/** The view a search was asked from, and the text: null while the list is shown. */
export interface MailSearchState {
  query: string;
  filter: MailInboxFilter;
  account: string;
  folder: { account: string; name: string; display: string } | null;
}
export const mailSearch = signal<MailSearchState | null>(null);

/** «Buscar»: the view as it is now is the one the two steps search, so results match the list. */
export function startMailSearch(text: string): void {
  const query = text.trim();
  if (!query) { mailSearch.value = null; return; }
  mailSearchText.value = query;
  mailSearch.value = {
    query,
    filter: mailFilter.value,
    account: mailAccount.value,
    folder: mailFilter.value === 'folder' ? mailFolder.value : null,
  };
}

export function closeMailSearch(): void {
  mailSearch.value = null;
  mailSearchText.value = '';
}

export function refreshMail(): void { mailRefresh.value++; }
export function refreshMailDrafts(): void { mailDraftsTick.value++; }

/** The person's tags, for the column and the menus; a failed read leaves the ones already known. */
export async function loadMailTags(): Promise<void> {
  try { mailTags.value = await api.mail.tags(); } catch { /* the module is off or the page is leaving */ }
}

/** The one door to Correo: its list (`#/mail`) or one thread (`#/mail/:id`). */
export function openMail(id?: string | null): void {
  // Inside Correo, the list and a thread share one step, as Entregables does: opening, archiving or
  // moving replaces it, so «atrás» leaves Correo instead of coming back to the thread just archived.
  // Entering from another section adds the step.
  go('mail', id ?? undefined, undefined, undefined, { replace: route.value === 'mail' });
}

/** What the last read left: the tab Correo opens in, and the accounts there are. Null before it. */
export interface MailHome { tab: 'important' | 'all'; accounts: MailAccountBrief[] }
export const mailHome = signal<MailHome | null>(null);
/**
 * Who put the tab: Battuta (the next visit may open in another one), a link that names it (kept for
 * the visit it opens), or the person (kept while the page lives).
 */
export const mailTabBy = signal<'battuta' | 'link' | 'person'>('battuta');

/** A tab chosen by the person, or named by the link they followed: Correo does not change it. */
export function pickMailTab(filter: MailInboxFilter, by: 'link' | 'person' = 'person'): void {
  mailTabBy.value = by;
  mailFilter.value = filter;
}

/** On coming into Correo, never while it is in use: the tab that has something to show. */
export function openMailHome(): void {
  if (mailTabBy.value === 'link') mailTabBy.value = 'battuta';
  else if (mailTabBy.value === 'battuta' && mailHome.value && (mailFilter.value === 'important' || mailFilter.value === 'all')) {
    mailFilter.value = mailHome.value.tab;
  }
}

/**
 * The menu's number and the tab Correo opens in, read together so that they agree: «Importantes»
 * with what waits in «Por revisar», or «Todos» when nothing classifies the mail or there is nothing
 * important and there is other mail.
 */
export async function loadMailUnread(): Promise<void> {
  try {
    const important = await api.mail.inbox('important');
    const accounts = important.accounts ?? [];
    const classifies = important.model && important.criteria;
    const empty = (): boolean => !important.threads.length && !important.review.total;
    const all = accounts.length && (!classifies || empty()) ? await api.mail.inbox('all', undefined, 1) : null;
    const opens = all && (!classifies || all.threads.length) ? all : important;
    mailUnread.value = opens.unread;
    mailHome.value = { tab: opens === all ? 'all' : 'important', accounts };
  } catch { /* the module is off or the page is leaving */ }
}
