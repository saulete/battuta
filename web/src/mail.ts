import { signal } from '@preact/signals';
import type { MailDraftView, MailFolderView, MailInboxFilter, MailTagView } from '../../src/shared/mail.ts';
import { api } from './api.ts';
import { go, route } from './store.ts';

/** The filter the Correo tab opens on, the account picked, and how many unread threads it has. */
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

/** The tab's count: unread important mail plus what waits in «Por revisar». */
export async function loadMailUnread(): Promise<void> {
  try { mailUnread.value = (await api.mail.inbox('important')).unread; } catch { /* the module is off or the page is leaving */ }
}
