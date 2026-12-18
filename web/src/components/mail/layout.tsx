import { useEffect, useState } from 'preact/hooks';
import type { MailAccountBrief, MailInboxFilter, MailThreadRow } from '../../../../src/shared/mail.ts';
import { api } from '../../api.ts';
import { Button, ColumnHead, MasterDetail, OverlayDrawer } from '../../design/primitives.tsx';
import { closeMailSearch, mailAccount, mailDraftsTick, mailDraftsView, mailFilter, mailFolder, mailFolders, mailLive, mailRefresh, mailSearch, mailTag, mailTags, loadMailTags, openMail } from '../../mail.ts';
import { go, routeId, t } from '../../store.ts';
import { MailCompose } from './compose.tsx';
import { composeWindows, openCompose } from './compose-store.ts';
import { MailDraftsList } from './drafts.tsx';
import { MailAccountSelect, MailFolders, MAIL_TABS } from './folders.tsx';
import { loadMailLegacy } from './legacy.tsx';
import { MailList } from './list.tsx';
import { MailReader } from './reader.tsx';
import { MailSearchBar, MailSearchResults } from './search.tsx';
import './mail.css';

/**
 * Correo as a list with detail, variant «nav» (issue 320): the folders in the narrow column, the
 * list in the wide work area and a thread in its place, one pane at a time on a phone with the
 * folders in a drawer. `openMail` is the only door; both panes stay mounted, so the list keeps its
 * place, its selection and what it had loaded.
 */
export function MailLayout(): preact.JSX.Element {
  const tr = t.value;
  const id = routeId.value;
  const [drawer, setDrawer] = useState(false);
  const [accounts, setAccounts] = useState<MailAccountBrief[]>([]);
  /** The account's real folders, as the last LIST left them: the column's tree and «Mover a». */
  const folders = mailFolders.value;
  /** What waits unread in each account, from the last view that arrived: the picker says it. */
  const [unreadBy, setUnreadBy] = useState<Record<string, number>>({});
  /** The unread count of the tabs and of the inbox: the view that arrived and three short reads. */
  const [counts, setCounts] = useState<Partial<Record<MailInboxFilter, number>>>({});
  const [current, setCurrent] = useState<{ filter: MailInboxFilter; unread: number } | null>(null);
  const [rows, setRows] = useState<MailThreadRow[]>([]);
  const [hasMore, setHasMore] = useState(false);
  /** The drafts waiting, for «Borradores» in the column: the chosen account's, or all of them. */
  const [draftsCount, setDraftsCount] = useState<number | undefined>(undefined);
  useEffect(() => {
    let dropped = false;
    const account = mailAccount.value;
    api.mail.drafts()
      .then((all) => { if (!dropped) setDraftsCount(all.filter((draft) => !account || draft.account === account).length); })
      .catch(() => { /* the column shows without a number */ });
    return () => { dropped = true; };
  }, [mailAccount.value, mailRefresh.value, mailDraftsTick.value]);

  // The tags are the person's, not one filter's: a deep link to a thread finds them before the list.
  useEffect(() => { if (!mailTags.value.length) void loadMailTags(); }, []);

  // The number of each tab the list is not showing: three reads of one row. The chosen tab's count
  // is the one its own view brings, and so is the inbox's when «Todos» is the chosen one.
  useEffect(() => {
    let dropped = false;
    const others = MAIL_TABS.map((tab) => tab.value).filter((value) => value !== mailFilter.value).slice(0, 3);
    for (const filter of others) {
      void api.mail.inbox(filter, mailAccount.value || undefined, 1)
        .then((view) => {
          if (dropped) return;
          setCounts((known) => (known[filter] === view.unread ? known : { ...known, [filter]: view.unread }));
          setAccounts((known) => (known.length === view.accounts.length && known.every((a, i) => a.id === view.accounts[i]?.id) ? known : view.accounts));
        })
        .catch(() => { /* the tab shows without a number */ });
    }
    return () => { dropped = true; };
  }, [mailFilter.value, mailAccount.value, mailRefresh.value, mailLive.value]);

  // The marks earlier versions kept only in Battuta: the notice, and the column's entry while any is left.
  useEffect(() => { void loadMailLegacy(); }, [mailRefresh.value, mailLive.value]);

  // A real folder belongs to one account: another account (or all of them) goes back to Recibidos,
  // instead of asking for a folder that is not there.
  useEffect(() => {
    if (mailFilter.value === 'folder' && (!mailAccount.value || mailAccount.value !== mailFolder.value?.account)) {
      mailFilter.value = 'all';
      mailFolder.value = null;
    }
  }, [mailAccount.value]);

  // Another tab, folder or account: the search was for the view it was asked from, so it closes.
  useEffect(() => {
    const asked = mailSearch.value;
    if (!asked) return;
    const folder = mailFilter.value === 'folder' ? mailFolder.value?.name : undefined;
    if (asked.filter !== mailFilter.value || asked.account !== mailAccount.value || asked.folder?.name !== folder || mailDraftsView.value) closeMailSearch();
  }, [mailFilter.value, mailAccount.value, mailFolder.value?.name, mailDraftsView.value]);

  const known: Partial<Record<MailInboxFilter, number>> = {
    ...counts,
    ...(current && current.filter === mailFilter.value ? { [current.filter]: current.unread } : {}),
  };
  const index = id ? rows.findIndex((row) => row.id === id) : -1;
  const nav = index >= 0 ? {
    index,
    total: rows.length,
    hasMore,
    onPrev: index > 0 ? () => openMail(rows[index - 1]?.id) : undefined,
    onNext: index < rows.length - 1 ? () => openMail(rows[index + 1]?.id) : undefined,
  } : undefined;

  /**
   * Any entry of the column — an entry, a folder, a tag or an account — takes the work area: what
   * was open goes back to its list, and on a phone the drawers closes. Before, with a thread open, a
   * folder did nothing until the person found the way back at the top.
   */
  function navigate(): void {
    setDrawer(false);
    if (routeId.value) openMail();
  }

  /** «Etiquetas»: the list shows the threads with that common tag, in every account the selector shows. */
  function openTag(tag: { id: string; name: string }): void {
    mailDraftsView.value = false;
    mailFolder.value = null;
    mailTag.value = { id: tag.id, name: tag.name };
    mailFilter.value = 'tag';
    navigate();
  }

  const column = (
    <>
      <ColumnHead title={tr('mail.tab')} tools={<MailAccountSelect accounts={accounts} unread={unreadBy} onNavigate={navigate} />} />
      <MailFolders accounts={accounts} folders={folders} counts={known} draftsCount={draftsCount} tags={mailTags.value} tagged={mailTag.value?.id} onNavigate={navigate} onTag={openTag} onCompose={startCompose} />
    </>
  );

  /** «Redactar»: a window for a new message, from the account chosen (or the first one). */
  function startCompose(): void {
    const account = accounts.find((a) => a.id === mailAccount.value) ?? accounts[0];
    if (!account) { go('settings', 'mail'); return; }
    openCompose({ kind: 'new', account: account.id, accountAddress: account.address });
  }

  return (
    <>
      <MasterDetail
        class="bt-mail-screen"
        variant="nav"
        listLabel={tr('mail.tab')}
        nav={{ label: tr('mail.folders'), children: column }}
        pane={id ? 'detail' : 'list'}
        list={mailDraftsView.value ? (
          <MailDraftsList onOpenFolders={() => setDrawer(true)} />
        ) : mailSearch.value ? (
          <MailSearchResults key={`${mailSearch.value.query}\u0000${mailSearch.value.filter}\u0000${mailSearch.value.account}\u0000${mailSearch.value.folder?.name ?? ''}`} state={mailSearch.value} onOpen={(next) => openMail(next)} />
        ) : (
          <>
            <MailSearchBar />
            <MailList
              selected={id}
              onOpen={(next) => openMail(next)}
              counts={known}
              onView={(view) => { setCurrent({ filter: view.filter, unread: view.unread }); setAccounts(view.accounts); setUnreadBy(view.unreadByAccount); mailFolders.value = view.folders; mailTags.value = view.tags ?? []; }}
              onRows={(next, more) => { setRows(next); setHasMore(more); }}
              onOpenFolders={() => setDrawer(true)}
            />
          </>
        )}
        detail={id ? <MailReader id={id} nav={nav} onBack={() => openMail()} /> : null}
      />
      <OverlayDrawer open={drawer} onClose={() => setDrawer(false)} title={tr('mail.tab')} closeLabel={tr('common.close')}>
        <div class="bt-mail-drawer">
          <MailAccountSelect accounts={accounts} unread={unreadBy} onNavigate={navigate} />
          <nav aria-label={tr('mail.folders')}>
            <MailFolders accounts={accounts} folders={folders} counts={known} draftsCount={draftsCount} tags={mailTags.value} tagged={mailTag.value?.id} onNavigate={navigate} onTag={openTag} onCompose={() => { setDrawer(false); startCompose(); }} />
          </nav>
        </div>
      </OverlayDrawer>
      <MailCompose />
      {/* The phone's «Redactar» steps aside while a window (or its bar) is open. */}
      {composeWindows.value.length ? null : (
        <Button variant="primary" icon="pencil" class="bt-mail-compose-fab" onClick={startCompose}>{tr('mail.compose')}</Button>
      )}
    </>
  );
}
