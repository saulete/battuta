import type { MailAccountDraftView, MailAddress, MailCheckNowView, MailCheckView, MailDraftView, MailFilterDraftView, MailFilterTestView, MailFilterUndoView, MailFilterView, MailForwardStart, MailHostProvider, MailInboxFilter, MailInboxView, MailLegacyView, MailMoveLabel, MailMoveView, MailNoticeLevel, MailRelocateFrom, MailRelocateTarget, MailRelocateView, MailReplySettingsView, MailReplyStart, MailSearchPage, MailSearchView, MailServerView, MailSettingsView, MailSummaryView, MailTagColor, MailTagView, MailThreadView, MailToImapView } from '../../../src/shared/mail.ts';
import type { MailAttachmentRef } from '../../../src/shared/mail-attachments.ts';
import type { MailRoutineAskView, MailRoutineSendView } from '../../../src/shared/mail-routine-send.ts';
import { post, request } from './http.ts';

export const mailApi = {
  /** Correo: the unified inbox and its local marks. */
  mail: {
    async inbox(filter: MailInboxFilter, account?: string, limit = 60, offset = 0, folder?: string, tag?: string): Promise<MailInboxView> {
      const q = new URLSearchParams({ filter, limit: String(limit), offset: String(offset) });
      if (account) q.set('account', account);
      if (folder) q.set('folder', folder);
      if (tag) q.set('tag', tag);
      return (await request(`/api/mail/inbox?${q.toString()}`)).json();
    },
    async thread(id: string, signal?: AbortSignal): Promise<MailThreadView> {
      return (await request(`/api/mail/thread/${encodeURIComponent(id)}`, { signal })).json();
    },
    /** «Buscar»: what Battuta has, in the view the person is looking at. */
    async search(q: string, filter: MailInboxFilter, account?: string, folder?: string, signal?: AbortSignal): Promise<MailSearchView> {
      const params = new URLSearchParams({ q, filter });
      if (account) params.set('account', account);
      if (folder) params.set('folder', folder);
      return (await request(`/api/mail/search?${params.toString()}`, { signal })).json();
    },
    /** «Buscar también en la cuenta»: a cancellable order to the server, one account or all of them. */
    async searchAccount(q: string, filter: MailInboxFilter, account?: string, folder?: string, signal?: AbortSignal): Promise<MailSearchPage> {
      const params = new URLSearchParams({ q, filter });
      if (account) params.set('account', account);
      if (folder) params.set('folder', folder);
      return (await request(`/api/mail/search-account?${params.toString()}`, { signal })).json();
    },
    /** «Cargar más»: the next 50 of a folder beyond its cap, headers only. */
    async folderMore(account: string, folder: string, signal?: AbortSignal): Promise<MailSearchPage> {
      const params = new URLSearchParams({ account, folder });
      return (await request(`/api/mail/folder/more?${params.toString()}`, { signal })).json();
    },
    /** «Resumir el hilo»: only the person's click; the saved text comes back for the reader. */
    async summarizeThread(id: string): Promise<MailSummaryView> {
      return ((await (await request(`/api/mail/thread/${encodeURIComponent(id)}/summary`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })).json()) as { summary: MailSummaryView }).summary;
    },
    /** The supervised replies waiting on the person: pending, stale or with an unknown result. */
    async drafts(signal?: AbortSignal): Promise<MailDraftView[]> {
      return ((await (await request('/api/mail/drafts', { signal })).json()) as { drafts: MailDraftView[] }).drafts;
    },
    /** Saving as the person writes: the same `key` is the same draft, never a second one. */
    saveDraft: (input: {
      key?: string; id?: string; message?: string; account?: string; from?: string;
      to?: string[]; cc?: string[]; bcc?: string[]; subject?: string; text: string; html?: string;
      attachments?: string[];
    }) => post<{ draft: MailDraftView }>('/api/mail/drafts', input),
    /** A file of the message, sent as it is: the server saves it and answers its reference and the cap. */
    async attachFile(account: string, file: File): Promise<{ attachment: MailAttachmentRef; limit: number }> {
      const q = new URLSearchParams({ account, name: file.name || 'adjunto' });
      return (await request(`/api/mail/attachments?${q.toString()}`, {
        method: 'POST', headers: { 'content-type': 'application/octet-stream' }, body: file,
      })).json();
    },
    /** A file of a received message, read from the account with the page's session. */
    async receivedAttachment(id: string, index: number, signal?: AbortSignal): Promise<Blob> {
      return (await request(`/api/mail/messages/${encodeURIComponent(id)}/attachments/${index}`, { signal })).blob();
    },
    /** «Descartar»: the draft leaves Battuta and the account's Drafts folder. */
    discardDraft: (id: string) => post<{ draft: MailDraftView }>(`/api/mail/drafts/${encodeURIComponent(id)}/discard`, {}),
    /** «Enviar»: the person's click is the approval; the draft must still be the thread's latest. */
    sendDraft: (id: string, text?: string, o: { main?: boolean; seen?: string; anyway?: boolean; html?: string } = {}) => post<{ draft: MailDraftView }>(`/api/mail/drafts/${encodeURIComponent(id)}/send`, {
      ...(text === undefined ? {} : { text }), ...(o.html === undefined ? {} : { html: o.html }),
      ...(o.main ? { main: true } : {}), ...(o.seen ? { seen: o.seen } : {}), ...(o.anyway ? { anyway: true } : {}),
    }),
    takeDraft: (id: string) => post<{ draft: MailDraftView }>(`/api/mail/drafts/${encodeURIComponent(id)}/take`, {}),
    ignoreDraft: (id: string) => post<{ draft: MailDraftView }>(`/api/mail/drafts/${encodeURIComponent(id)}/ignore`, {}),
    /** «Clasificarlos ahora»: the old Normal mail goes to the model. */
    classifyPrevious: () => post<{ queued: number }>('/api/mail/classify-previous', {}),
    retryReview: () => post<{ queued: number }>('/api/mail/review/retry', {}),
    /** Read and the star, in the account too. */
    markThread: (id: string, patch: { seen?: boolean; flagged?: boolean }) => post<{ ok: true }>(`/api/mail/thread/${encodeURIComponent(id)}/mark`, patch),
    /** «Archivar», «Papelera» and «Mover a», in the account; «Deshacer» while `expiresAt`. */
    relocate: (ids: string[], from: MailRelocateFrom, to: MailRelocateTarget) => post<MailRelocateView>('/api/mail/relocate', { ids, from, to }),
    relocateUndo: (id: string) => post<{ undone: number; failed: number }>(`/api/mail/relocate/${encodeURIComponent(id)}/undo`, {}),
    /** The marks earlier versions kept only in Battuta, and the person's answer about them. */
    async legacy(): Promise<MailLegacyView> { return (await request('/api/mail/legacy')).json(); },
    answerLegacy: (answer: 'move' | 'keep') => post<MailLegacyView>('/api/mail/legacy', { answer }),
    /** The person's own tags: the column, the menu and Ajustes. */
    async tags(): Promise<MailTagView[]> {
      return ((await (await request('/api/mail/tags')).json()) as { tags: MailTagView[] }).tags;
    },
    createTag: (name: string, color: MailTagColor, account?: string) => post<{ tag: MailTagView }>('/api/mail/tags', { name, color, ...(account ? { account } : {}) }),
    updateTag: (id: string, patch: { name?: string; color?: MailTagColor }) => post<{ tag: MailTagView }>(`/api/mail/tags/${encodeURIComponent(id)}`, patch),
    removeTag: (id: string) => post<{ removed: number }>(`/api/mail/tags/${encodeURIComponent(id)}/remove`, {}),
    /** Puts a common tag on every message of these threads, of any account, or takes it off them. */
    tagThreads: (ids: string[], tag: string, on: boolean) => post<{ applied: number; mode?: MailTagView['mode']; local?: string[] }>('/api/mail/tags/apply', { ids, tag, on }),
    /** The person's filters: list, save (with the trash's yes), try, remove and undo one message. */
    async filters(): Promise<MailFilterView[]> {
      return ((await (await request('/api/mail/filters')).json()) as { filters: MailFilterView[] }).filters;
    },
    saveFilter: (draft: MailFilterDraftView, o: { id?: string; confirmed?: boolean } = {}) => post<{ filter: MailFilterView }>('/api/mail/filters', {
      ...draft, ...(o.id ? { id: o.id } : {}), ...(o.confirmed ? { confirmed: true } : {}),
    }),
    testFilter: (draft: MailFilterDraftView) => post<MailFilterTestView>('/api/mail/filters/test', draft),
    removeFilter: (id: string) => post<{ removed: boolean }>(`/api/mail/filters/${encodeURIComponent(id)}/remove`, {}),
    /** «Deshacer»: the copy is found again by its Message-ID; a 409 means it is not as the filter left it. */
    undoFilter: (message: string) => post<MailFilterUndoView>(`/api/mail/filters/undo/${encodeURIComponent(message)}`, {}),
    /** A manual move of one or more threads; its undo window runs on the server. */
    move: (ids: string[], label: MailMoveLabel, bulk = false) => post<MailMoveView>('/api/mail/move', { ids, label, ...(bulk ? { bulk: true } : {}) }),    moveUndo: (id: string) => post<{ ok: true }>(`/api/mail/move/${encodeURIComponent(id)}/undo`),
    moveHold: (id: string) => post<{ ok: true }>(`/api/mail/move/${encodeURIComponent(id)}/hold`),
    moveResume: (id: string) => post<{ ok: true }>(`/api/mail/move/${encodeURIComponent(id)}/resume`),
    moveKeep: (id: string) => post<{ ok: true }>(`/api/mail/move/${encodeURIComponent(id)}/keep`),
    /** A 60 s ticket for the body's own route: an iframe cannot send the page's session header. */
    async bodyToken(id: string, images: boolean, signal?: AbortSignal): Promise<{ url: string }> {
      return (await request('/api/mail/body-token', {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ id, images }), signal,
      })).json();
    },
    /** Ajustes › Correo: accounts, rules, criteria, model and limits. */
    async settings(): Promise<MailSettingsView> { return (await request('/api/mail/settings')).json(); },
    /** A new account; one with the account has no password, and on a server brings its application's secret. */
    addAccount: (account: MailAccountDraftView, password?: string, clientSecret?: string) => post<MailSettingsView>('/api/mail/accounts', { account, ...(password ? { password } : {}), ...(clientSecret ? { clientSecret } : {}) }),
    editAccount: (id: string, account: Partial<MailAccountDraftView>, password?: string, clientSecret?: string) => post<MailSettingsView>(`/api/mail/accounts/${encodeURIComponent(id)}/edit`, { account, ...(password ? { password } : {}), ...(clientSecret ? { clientSecret } : {}) }),
    /** Ajustes › Correo › Avisos: one account's level, saved without touching its connection. */
    setNotices: (id: string, notices: MailNoticeLevel) => post<MailSettingsView>(`/api/mail/accounts/${encodeURIComponent(id)}/notices`, { notices }),
    /** Ajustes › Correo › Firma: the signature of each address, as cleaned HTML. */
    setSignatures: (id: string, signatures: Record<string, string>) => post<MailSettingsView>(`/api/mail/accounts/${encodeURIComponent(id)}/signatures`, { signatures }),
    /** «Entrar con la cuenta»: the address of Microsoft's page for this page session. */
    signIn: (id: string) => post<{ url: string }>(`/api/mail/accounts/${encodeURIComponent(id)}/sign-in`, {}),
    signOut: (id: string) => post<MailSettingsView>(`/api/mail/accounts/${encodeURIComponent(id)}/sign-out`, {}),
    async adminConsent(id: string): Promise<{ url: string }> {
      return (await request(`/api/mail/accounts/${encodeURIComponent(id)}/admin-consent`)).json();
    },
    removeAccount: (id: string) => post<MailSettingsView>(`/api/mail/accounts/${encodeURIComponent(id)}/remove`),
    /** «Pasar a IMAP» for an account an earlier version read by POP: the proposed server, then the switch. */
    async imapProposal(id: string): Promise<{ imap: MailServerView }> {
      return (await request(`/api/mail/accounts/${encodeURIComponent(id)}/imap`)).json();
    },
    toImap: (id: string, imap: MailServerView, password?: string) => post<{ result: MailToImapView; settings: MailSettingsView }>(`/api/mail/accounts/${encodeURIComponent(id)}/imap`, { imap, ...(password ? { password } : {}) }),
    /** Signs in to the servers without saving: a new account, or a saved one with its stored password. */
    checkAccount: (account: MailAccountDraftView, password?: string, id?: string) => post<MailCheckView>('/api/mail/accounts/check', { account, ...(password ? { password } : {}), ...(id ? { id } : {}) }),
    /** «Reintentar»: the account's sync starts again now. */
    retryAccount: (id: string) => post<{ ok: true }>(`/api/mail/accounts/${encodeURIComponent(id)}/retry`, {}),
    /** «Comprobar»: one immediate read, without waiting for IDLE or the poll. */
    checkNow: (id: string) => post<MailCheckNowView>(`/api/mail/accounts/${encodeURIComponent(id)}/check-now`, {}),
    checkAllNow: () => post<{ checks: MailCheckNowView[] }>('/api/mail/check-now', {}),
    /** «Gente a la que he escrito»: addresses only, for the screen and the free rule. */
    async written(id: string): Promise<string[]> {
      return ((await (await request(`/api/mail/accounts/${encodeURIComponent(id)}/written`)).json()) as { addresses: string[] }).addresses;
    },
    /** Where the address's mail lives, from its domain's MX; null when it is not known. */
    async provider(address: string): Promise<{ provider: MailHostProvider; mx: string } | null> {
      return ((await (await request(`/api/mail/provider?address=${encodeURIComponent(address)}`)).json()) as { found: { provider: MailHostProvider; mx: string } | null }).found;
    },
    saveSettings: (patch: {
      criteria?: string;
      classify?: { model?: string | null; budget?: { maxTokens?: number; maxUsd?: number | null }; ask?: 'little' | 'normal' | 'much'; reviewDays?: number; previousUntil?: number };
      rules?: Partial<{ auto: boolean; spam: boolean; auth: boolean; blocked: boolean; self: boolean; serviceToModel: boolean; written: boolean; blockedSenders: { value: string; kind: 'address' | 'domain' }[] }>;
      corrections?: { value: string; important: boolean }[];
      limits?: { accounts?: number; folders?: number; perFolder?: number; bodyDays?: number };
      reply?: Partial<MailReplySettingsView>;
    }) => post<MailSettingsView>('/api/mail/settings', patch),
    /** Who a reply goes to and its subject, before anything is written. */
    async replyStart(messageId: string, signal?: AbortSignal): Promise<MailReplyStart> {
      return (await request(`/api/mail/messages/${encodeURIComponent(messageId)}/reply`, { signal })).json();
    },
    /** «Responder a todos»: the same, with everyone else in Cc, never the account's own addresses. */
    async replyAllStart(messageId: string, signal?: AbortSignal): Promise<MailReplyStart & { cc: MailAddress[] }> {
      return (await request(`/api/mail/messages/${encodeURIComponent(messageId)}/reply-all`, { signal })).json();
    },
    /** «Reenviar»: the original's facts and its stored text, never its HTML. */
    async forwardStart(messageId: string, signal?: AbortSignal): Promise<MailForwardStart> {
      return (await request(`/api/mail/messages/${encodeURIComponent(messageId)}/forward`, { signal })).json();
    },
    /**
     * «✦ Preparar borrador» in the window: the person's one line (optional) and, for a reply, the
     * message it answers, whose text the model reads as data. Nothing is sent or stored.
     */
    prepareCompose: (account: string, instruction: string, o: { to?: string[]; subject?: string; message?: string } = {}) =>
      post<{ text: string }>('/api/mail/compose/draft', { account, instruction, ...(o.to?.length ? { to: o.to } : {}), ...(o.subject ? { subject: o.subject } : {}), ...(o.message ? { message: o.message } : {}) }),
    /** «Puede enviar correo sin preguntarme» of a routine with steps: read, give, take away, its cap. */
    async routineSend(routine: string): Promise<MailRoutineSendView> {
      return (await request(`/api/routines/${encodeURIComponent(routine)}/mail-send`)).json();
    },
    setRoutineSend: (routine: string, change: { allowed?: boolean; cap?: number }) => post<MailRoutineSendView>(`/api/routines/${encodeURIComponent(routine)}/mail-send`, change),
    /** The sends routines left as drafts, waiting in «Te toca». */
    async routineAsks(): Promise<MailRoutineAskView[]> {
      return ((await (await request('/api/mail/routine-asks')).json()) as { asks: MailRoutineAskView[] }).asks;
    },
  },
};
