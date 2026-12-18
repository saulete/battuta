import { useEffect, useRef, useState } from 'preact/hooks';
import type { MailInboxFilter, MailInboxView, MailMoveLabel, MailRelocateTarget, MailThreadRow } from '../../../../src/shared/mail.ts';
import { api } from '../../api.ts';
import { DesignIcon } from '../../design/Icon.tsx';
import { Button, ColumnHead, IconButton, PageTabs } from '../../design/primitives.tsx';
import { go, now, t } from '../../store.ts';
import { showToast } from '../../toast.ts';
import { mailAccount, mailFilter, mailFolder, mailLive, mailRefresh, mailTag } from '../../mail.ts';
import { MAIL_REASONS, troubled } from '../../mail-reasons.ts';
import { MAIL_MOVE_LABELS, moveThreads, undoLastMove } from '../../mail-move.ts';
import { lettersOn } from '../../ui-prefs.ts';
import { hasBlockingOverlay, isTypingEvent } from '../../list-keys.ts';
import { folderLabelOf, isInboxTab, MAIL_EMPTY_KEY, MAIL_TABS } from './folders.tsx';
import { markedText, markThreads, type MailThreadPatch } from './marks.ts';
import { MailNotices } from './notices.tsx';
import { MailMore } from './more.tsx';
import { ARCHIVE, relocateThreads, TRASH } from './relocate.ts';
import { MailReview } from './review.tsx';
import { MailRow } from './row.tsx';
import { MailSelectionBar } from './selection.tsx';
import { MailListTagMenu } from './tags.tsx';
import { MailToolbar } from './toolbar.tsx';

/** No rows yet: one array, so the effects that watch the block do not run again on every paint. */
const NO_ROWS: MailThreadRow[] = [];

export interface MailListProps {
  selected: string | null;
  onOpen: (id: string) => void;
  keysActive?: boolean;
  /** The unread count of each tab and of the inbox, when the screen knows it. */
  counts?: Partial<Record<MailInboxFilter, number>>;
  /** The view that just arrived: the screen keeps its accounts and its count. */
  onView?: (view: MailInboxView) => void;
  /** The rows on screen, in order, and whether more follow: the reader says «N de M». */
  onRows?: (rows: MailThreadRow[], hasMore: boolean) => void;
  /** The phone's menu button: the screen opens its folders in the drawer. */
  onOpenFolders?: () => void;
}

/** The list of the Correo tab: the four tabs, the review block, one row per thread, all accounts together. */
export function MailList({ selected, onOpen, keysActive = true, counts = {}, onView, onRows, onOpenFolders }: MailListProps): preact.JSX.Element {
  const tr = t.value;
  const [view, setView] = useState<MailInboxView | null>(null);
  const [items, setItems] = useState<MailThreadRow[]>([]);
  const [more, setMore] = useState(false);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  /** The last Microsoft page opened from a notice, shown as a link in case the browser blocked the tab. */
  const [signInLink, setSignInLink] = useState<{ id: string; url: string } | null>(null);
  const rowsRef = useRef<HTMLDivElement>(null);
  const previous = useRef<string | null>(selected);
  /** The one row the keys and the quick buttons act on: chosen with J/K, a click or the focus. */
  const [cursor, setCursor] = useState<string | null>(selected);
  /** Read by the key effect without waiting for its next paint. */
  const cursorRef = useRef<string | null>(selected);
  /** A row that will exist after the list refreshes: the focus goes there when it appears. */
  const pendingFocus = useRef<string | null>(null);
  const itemsRef = useRef<MailThreadRow[]>([]);
  /** The block «Por revisar» and the list share one chosen row; J/K walk the block first. */
  const reviewRows = view?.review.rows ?? NO_ROWS;
  const reviewTotal = view?.review.total ?? 0;
  /** Folded at first: one line with its count and «Ver los N», as in the screen's sketch. */
  const [reviewOpen, setReviewOpen] = useState(false);
  const [reviewAll, setReviewAll] = useState(false);
  /** The block shows three rows; «Ver los N» shows the rest, and then there are no «others». */
  const visibleReview = reviewAll ? reviewRows : reviewRows.slice(0, 3);
  const hiddenReview = reviewAll ? [] : reviewRows.slice(3);
  const blockRows = mailFilter.value === 'important' && reviewOpen ? visibleReview : [];
  itemsRef.current = [...blockRows, ...items];
  /** «Clasificarlos ahora», the old mail in «Todo»: its answer, or that it was put off. */
  const [previousBusy, setPreviousBusy] = useState(false);
  const [previousClosed, setPreviousClosed] = useState(false);
  /** «Reintentar» in the block after a model, key or price failure. */
  const [reviewBusy, setReviewBusy] = useState(false);
  const [reviewAnnounce, setReviewAnnounce] = useState('');
  const reviewToggle = useRef<HTMLButtonElement>(null);
  const chooseCursor = (id: string | null): void => { cursorRef.current = id; setCursor(id); };
  /** The block emptying says it once: the last row left, or «Los otros» took them all. */
  const lastReviewTotal = useRef(reviewTotal);
  useEffect(() => {
    if (lastReviewTotal.current > 0 && reviewTotal === 0) setReviewAnnounce(tr('mail.reviewAllDone'));
    else if (reviewTotal > 0) setReviewAnnounce('');
    lastReviewTotal.current = reviewTotal;
  }, [reviewTotal, tr]);
  /** Several threads chosen for one action; the bar is fixed under the list. */
  const [selecting, setSelecting] = useState(false);
  const [checked, setChecked] = useState<Set<string>>(new Set());
  const [moving, setMoving] = useState(false);
  /** The list's place, kept while the thread takes its spot and given back when it returns. */
  const listScroll = useRef(0);

  useEffect(() => {
    const stop = new AbortController();
    setLoading(true);
    setError('');
    api.mail.inbox(mailFilter.value, mailAccount.value || undefined, 60, 0, mailFilter.value === 'folder' ? mailFolder.value?.name : undefined, mailFilter.value === 'tag' ? mailTag.value?.id : undefined)
      .then((v) => {
        if (stop.signal.aborted) return;
        setView(v);
        setItems(v.threads);
        setMore(v.hasMore);
      })
      .catch((e: unknown) => { if (!stop.signal.aborted) setError(e instanceof Error ? e.message : String(e)); })
      .finally(() => { if (!stop.signal.aborted) setLoading(false); });
    return () => stop.abort();
    // The signals are read in the render too: a changed filter or refresh reloads this list.
  }, [mailFilter.value, mailAccount.value, mailFolder.value?.name, mailTag.value?.id, mailRefresh.value]);

  // Mail came in or an account's state changed: a burst of notices becomes one read, about 300 ms
  // after the last. The account lines always follow; the rows are replaced only while the list shows
  // its first page, so a list grown with «Ver más» does not jump. An answer that comes back after the
  // filter or the account changed is dropped.
  const live = useRef(mailLive.value);
  useEffect(() => {
    if (live.current === mailLive.value) return;
    live.current = mailLive.value;
    let dropped = false;
    const timer = setTimeout(() => {
      if (loading) return;
      const filter = mailFilter.value;
      const account = mailAccount.value;
      const folder = mailFolder.value?.name;
      const tag = mailTag.value?.id;
      api.mail.inbox(filter, account || undefined, 60, 0, filter === 'folder' ? folder : undefined, filter === 'tag' ? tag : undefined)
        .then((v) => {
          if (dropped || filter !== mailFilter.value || account !== mailAccount.value || folder !== mailFolder.value?.name || tag !== mailTag.value?.id) return;
          setView(v);
          if (items.length <= 60) {
            setItems(v.threads);
            setMore(v.hasMore);
          }
        })
        .catch(() => { /* the next notice or a refresh reads it again */ });
    }, 300);
    return () => { dropped = true; clearTimeout(timer); };
  }, [mailLive.value]);

  // The screen keeps what has just arrived: the accounts of the column and the tab's count.
  useEffect(() => { if (view) onView?.(view); }, [view]);
  // The reader's «N de M» and its arrows: the rows on screen, in their order.
  useEffect(() => { onRows?.(itemsRef.current, more); }, [items, reviewRows, reviewOpen, reviewAll, more]);

  const loadMore = async (): Promise<void> => {
    if (!view || loading) return;
    setLoading(true);
    try {
      const v = await api.mail.inbox(mailFilter.value, mailAccount.value || undefined, 60, items.length, mailFilter.value === 'folder' ? mailFolder.value?.name : undefined, mailFilter.value === 'tag' ? mailTag.value?.id : undefined);
      setItems((prev) => {
        const seen = new Set(prev.map((t) => t.id));
        return [...prev, ...v.threads.filter((t) => !seen.has(t.id))];
      });
      setMore(v.hasMore);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally { setLoading(false); }
  };

  useEffect(() => {
    if (selected === null && previous.current) {
      const rows = [...(rowsRef.current?.querySelectorAll<HTMLElement>('.bt-mail-row .ds-row') ?? [])];
      const target = rows.find((el) => el.closest('.bt-mail-row')?.getAttribute('data-mail-id') === previous.current) ?? rows[0];
      target?.focus();
    }
    previous.current = selected;
  }, [selected, items.length]);

  // Back from a thread: the list is where it was, not at its top.
  useEffect(() => {
    if (selected === null && rowsRef.current) rowsRef.current.scrollTop = listScroll.current;
  }, [selected]);

  const onRowsKey = (e: KeyboardEvent): void => {
    if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(e.key)) return;
    const rows = [...(rowsRef.current?.querySelectorAll<HTMLElement>('.bt-mail-row .ds-row') ?? [])];
    if (!rows.length) return;
    const at = rows.indexOf(document.activeElement as HTMLElement);
    const next = e.key === 'Home' ? 0 : e.key === 'End' ? rows.length - 1 : e.key === 'ArrowDown' ? Math.min(rows.length - 1, at + 1) : Math.max(0, at - 1);
    rows[next]?.focus();
    e.preventDefault();
  };

  const rowButton = (id: string): HTMLElement | null =>
    rowsRef.current?.querySelector<HTMLElement>(`.bt-mail-row[data-mail-id="${id}"] .ds-row`) ?? null;
  useEffect(() => {
    const id = pendingFocus.current;
    if (!id) return;
    const row = rowButton(id);
    if (!row) return;
    pendingFocus.current = null;
    row.focus();
  }, [items, reviewRows, reviewAll]);
  const focusRow = (id: string): void => { chooseCursor(id); rowButton(id)?.focus(); };
  const focusList = (): void => {
    requestAnimationFrame(() => {
      const first = rowsRef.current?.querySelector<HTMLElement>('.bt-mail-row .ds-row');
      (first ?? rowsRef.current ?? document.querySelector<HTMLElement>('.bt-mail-select-start'))?.focus();
    });
  };
  const closeSelection = (): void => {
    const target = cursorRef.current;
    setSelecting(false);
    setChecked(new Set());
    requestAnimationFrame(() => {
      const row = target ? rowButton(target) : null;
      (row ?? rowsRef.current ?? document.querySelector<HTMLElement>('.bt-mail-select-start'))?.focus();
    });
  };
  const toggleChecked = (id: string): void => {
    setChecked((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id); else next.add(id);
      return next;
    });
  };
  /** A tick on a row opens the selection if it was not open: the bar follows, as with «Seleccionar». */
  const toggleRow = (id: string): void => {
    if (!selecting) setSelecting(true);
    toggleChecked(id);
  };

  useEffect(() => {
    if (selected) chooseCursor(selected);
  }, [selected]);
  useEffect(() => {
    if (cursor && ![...reviewRows, ...items].some((thread) => thread.id === cursor)) chooseCursor(null);
  }, [items, reviewRows]);
  // A filter, a tab or an account changed: what was selected is not on screen any more.
  useEffect(() => {
    setSelecting(false);
    setChecked(new Set());
  }, [mailFilter.value, mailAccount.value]);
  // The list refreshed: keep only the selected rows that are still there.
  useEffect(() => {
    setChecked((prev) => {
      const ids = new Set(items.map((thread) => thread.id));
      const next = new Set([...prev].filter((id) => ids.has(id)));
      return next.size === prev.size ? prev : next;
    });
  }, [items]);

  const moveOne = async (id: string, label: MailMoveLabel): Promise<void> => {
    if (moving) return;
    const rows = itemsRef.current;
    const at = rows.findIndex((thread) => thread.id === id);
    const current = at >= 0 ? rows[at] : undefined;
    // Deciding a review row brings the next one in, even if it was one of the hidden rows.
    const reviewAt = current?.review ? reviewRows.findIndex((thread) => thread.id === id) : -1;
    const nextReview = reviewAt >= 0 ? reviewRows[reviewAt + 1] ?? null : null;
    const next = nextReview ?? rows[at + 1] ?? rows[at - 1] ?? null;
    setMoving(true);
    try {
      await moveThreads([id], label);
      chooseCursor(next?.id ?? null);
      if (next) {
        const row = rowButton(next.id);
        if (row) row.focus();
        else pendingFocus.current = next.id;
      } else {
        focusList();
      }
    } catch {
      showToast(tr('mail.moveFailed'), undefined, { alert: true });
    } finally { setMoving(false); }
  };

  /** Archivar, Papelera or «Mover a» in the account (relocate.ts says what moved, or why not). */
  const relocate = async (ids: string[], to: MailRelocateTarget): Promise<void> => {
    if (!ids.length || moving) return;
    setMoving(true);
    try { if ((await relocateThreads(ids, to))?.moved && selecting) closeSelection(); } finally { setMoving(false); }
  };

  const moveSelected = async (label: MailMoveLabel): Promise<void> => {
    const ids = [...checked];
    if (!ids.length || moving) return;
    setMoving(true);
    try {
      await moveThreads(ids, label);
      closeSelection();
    } catch {
      showToast(tr('mail.moveFailed'), undefined, { alert: true });
    } finally { setMoving(false); }
  };

  const markSelected = async (patch: MailThreadPatch): Promise<void> => {
    // The rows as they are before the click: «Deshacer» takes back only the ones it changed.
    const chosen = items.filter((thread) => checked.has(thread.id));
    if (!chosen.length || moving) return;
    setMoving(true);
    try {
      await markThreads(chosen, patch, markedText(tr, patch, chosen.length));
      closeSelection();
    } catch {
      showToast(tr('mail.markFailed'), undefined, { alert: true });
    } finally { setMoving(false); }
  };

  /**
   * «Los otros N son normales»: one undo bar for every batch, a `bulk` mark the later learning leaves
   * out, and the focus on the block or on the first row when the block is gone.
   */
  const normalizeOthers = async (ids: string[]): Promise<void> => {
    if (!ids.length || moving) return;
    setMoving(true);
    try {
      const remaining = reviewRows.length - ids.length;
      await moveThreads(ids, 'normal', { bulk: true });
      if (remaining > 0) requestAnimationFrame(() => reviewToggle.current?.focus());
      else if (items[0]) pendingFocus.current = items[0].id;
      else focusList();
    } catch {
      showToast(tr('mail.moveFailed'), undefined, { alert: true });
    } finally { setMoving(false); }
  };

  /** «Ver los N»: the fourth row is the first one that was hidden, so the focus follows it. */
  const seeAllReview = (): void => {
    pendingFocus.current = reviewRows[3]?.id ?? null;
    setReviewAll(true);
  };

  /** «Reintentar» after the key, the model or its price failed. */
  const retryReview = async (): Promise<void> => {
    if (reviewBusy) return;
    setReviewBusy(true);
    try {
      const { queued } = await api.mail.retryReview();
      showToast(queued === 1 ? tr('mail.reviewRetryQueuedOne') : queued > 1 ? tr('mail.reviewRetryQueued', { n: queued }) : tr('mail.reviewRetryNone'));
      mailRefresh.value++;
    } catch {
      showToast(tr('mail.reviewRetryFailed'), undefined, { alert: true });
    } finally { setReviewBusy(false); }
  };

  /** «Clasificarlos ahora»: the old mail in Normal goes to the model, with its cost already said. */
  const classifyPrevious = async (): Promise<void> => {
    if (previousBusy) return;
    setPreviousBusy(true);
    try {
      const { queued } = await api.mail.classifyPrevious();
      showToast(queued === 1 ? tr('mail.previousQueuedOne') : queued > 1 ? tr('mail.previousQueued', { n: queued }) : tr('mail.previousNone'));
      mailRefresh.value++;
    } catch {
      showToast(tr('mail.previousFailed'), undefined, { alert: true });
    } finally { setPreviousBusy(false); }
  };

  /** «Ahora no» is remembered for a week, not only for this visit. */
  const dismissPrevious = async (): Promise<void> => {
    if (previousBusy) return;
    setPreviousBusy(true);
    try {
      await api.mail.saveSettings({ classify: { previousUntil: Date.now() + 7 * 86_400_000 } });
      setPreviousClosed(true);
    } catch {
      showToast(tr('mail.previousFailed'), undefined, { alert: true });
    } finally { setPreviousBusy(false); }
  };

  // The same one-letter keys as Te toca, with the list in front even when the mail card is open on
  // a desk. The switch of Ajustes › Atajos turns them (and ⌘Z/Ctrl+Z) off; Esc only closes the
  // selection and does not depend on that switch.
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (!keysActive || e.defaultPrevented || e.repeat || hasBlockingOverlay() || isTypingEvent(e)) return;
      const k = e.key.toLowerCase();
      if (k === 'escape' && selecting) {
    e.preventDefault();
    closeSelection();
    return;
  }
  if (e.metaKey || e.ctrlKey) {
        if (lettersOn() && !e.shiftKey && !e.altKey && k === 'z') {
          e.preventDefault();
          void undoLastMove();
        }
        return;
      }
      if (e.altKey || !lettersOn()) return;
      // A thread is open and the list is hidden, at every width (the nav variant): the keys follow
      // the reader, never a row nobody sees. J and K are its «‹ ›»; X does nothing; A, D and 1–4
      // act on the thread in front, with the focus left where it is.
      if (selected !== null) {
        const openRows = itemsRef.current;
        const openAt = openRows.findIndex((thread) => thread.id === selected);
        if (k === 'j' || k === 'k') {
          const next = openAt < 0 ? undefined : openRows[openAt + (k === 'j' ? 1 : -1)];
          if (next) { e.preventDefault(); onOpen(next.id); }
          return;
        }
        if (k === 'x') return;
        const open = openAt >= 0 ? openRows[openAt] : undefined;
        if (!open || open.sent) return;
        if (k === 'a' || k === 'd') { e.preventDefault(); void relocate([open.id], k === 'a' ? ARCHIVE : TRASH); return; }
        if (/^[1-4]$/.test(k)) {
          const label = MAIL_MOVE_LABELS[Number(k) - 1];
          if (label) { e.preventDefault(); void moveOne(open.id, label); }
        }
        return;
      }
      if (k === 'escape' && selecting) {
        e.preventDefault();
        closeSelection();
        return;
      }
      const list = itemsRef.current;
      const at = list.findIndex((thread) => thread.id === cursorRef.current);
      const cur = at >= 0 ? list[at] : undefined;
      if (k === 'j' || k === 'k') {
        if (!list.length) return;
        const next = at < 0 ? list[0] : list[Math.max(0, Math.min(list.length - 1, at + (k === 'j' ? 1 : -1)))];
        if (next) { e.preventDefault(); focusRow(next.id); }
        return;
      }
      if (k === 'x') {
        if (!selecting) setSelecting(true);
        if (cur && !cur.sent && !cur.review) { e.preventDefault(); toggleChecked(cur.id); }
        return;
      }
      if (selecting) {
        if (!cur || !checked.size) return;
        if (k === 'a' || k === 'd') { e.preventDefault(); void relocate([...checked], k === 'a' ? ARCHIVE : TRASH); return; }
        if (/^[1-4]$/.test(k)) {
          const label = MAIL_MOVE_LABELS[Number(k) - 1];
          if (label) { e.preventDefault(); void moveSelected(label); }
        }
        return;
      }
      if (!cur) return;
      if (cur.sent) return;
      if (k === 'a' || k === 'd') { e.preventDefault(); void relocate([cur.id], k === 'a' ? ARCHIVE : TRASH); return; }
      if (/^[1-4]$/.test(k)) {
        const label = MAIL_MOVE_LABELS[Number(k) - 1];
        if (label) { e.preventDefault(); void moveOne(cur.id, label); }
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [items, cursor, selected, selecting, moving, checked, keysActive, onOpen]);

  const accounts = view?.accounts ?? [];
  const letters = lettersOn();
  /** Sent copies are read and opened, but a local label and a local move are for received mail. */
  const selectable = items.filter((thread) => !thread.sent);
  const selectableIds = new Set(selectable.map((thread) => thread.id));
  // One line per account that needs the person, with its real reason and its way out.
  const troubles = view ? Object.entries(view.sync).filter(([, s]) => troubled(s)) : [];
  const nameOf = (id: string): string => accounts.find((a) => a.id === id)?.name ?? id;
  const retry = (id: string): void => {
    void api.mail.retryAccount(id).then(() => { mailRefresh.value++; }, () => showToast(tr('mail.retryFailed')));
  };
  /** «Comprobar»: the picked account, or every account; one attempt per account on the server. */
  const [checking, setChecking] = useState(false);
  const checkingRef = useRef(false);
  const checkNow = async (): Promise<void> => {
    if (checkingRef.current || accounts.length === 0) return;
    checkingRef.current = true;
    setChecking(true);
    try {
      const checks = mailAccount.value
        ? [await api.mail.checkNow(mailAccount.value)]
        : (await api.mail.checkAllNow()).checks;
      const failed = checks.filter((c) => c.state === 'failed');
      const fetched = checks.reduce((n, c) => n + c.fetched, 0);
      if (failed.length) {
        const only = failed.length === 1 ? failed[0]! : null;
        const why = only?.reason && only.reason !== 'other' ? MAIL_REASONS[only.reason] : null;
        if (fetched > 0) {
          showToast(tr(failed.length === 1 ? 'mail.checkPartly' : 'mail.checkPartlyPlural', { n: fetched, failed: failed.length }));
        } else if (why && only) {
          showToast(tr(why.title, { name: nameOf(only.account) }));
        } else {
          showToast(tr('mail.checkFailed'));
        }
      } else {
        showToast(fetched === 1 ? tr('mail.checkAddedOne') : fetched > 1 ? tr('mail.checkAdded', { n: fetched }) : tr('mail.checkNothing'));
      }
      mailRefresh.value++;
    } catch {
      showToast(tr('mail.checkFailed'));
    } finally {
      checkingRef.current = false;
      setChecking(false);
    }
  };
  /**
   * «Entrar con la cuenta» from the inbox: Microsoft's page in another tab, and its link on the notice
   * in case the browser kept the tab from opening (with `noopener` it cannot be known). Ajustes if
   * the sign-in cannot start.
   */
  const signIn = (id: string): void => {
    void api.mail.signIn(id).then(
      ({ url }) => { setSignInLink({ id, url }); globalThis.open?.(url, '_blank', 'noopener,noreferrer'); },
      () => go('settings', 'mail'),
    );
  };
  const act = (action: string, id: string): void => {
    if (action === 'retry') retry(id);
    else if (action === 'sign-in') signIn(id);
    else go('settings', 'mail');
  };
  // An application's secret about to expire (a server's): said a couple of weeks before.
  const expiring = accounts.filter((a) => a.secretExpiresAt && a.secretExpiresAt - now.value < 14 * 24 * 3600_000);

  const filter = mailFilter.value;
  const inboxTab = isInboxTab(filter);
  const pickedFolder = filter === 'folder' ? mailFolder.value : null;
  const folderNotRead = !!view && !!pickedFolder
    && view.folders.some((one) => one.account === pickedFolder.account && one.name === pickedFolder.name && !one.synced);
  /** The heading of a folder that is not one of the inbox tabs: «Todos los correos», a real folder… */
  const heading = filter === 'folder' ? mailFolder.value?.display ?? tr('mail.folderInbox')
    : filter === 'tag' ? mailTag.value?.name ?? tr('mail.tagGroup')
      : tr(folderLabelOf(filter));
  const activeCount = view && view.filter === filter && view.unread > 0 ? view.unread : 0;
  const tabOptions = MAIL_TABS.map((tab) => {
    const count = tab.value === filter ? activeCount : counts[tab.value] ?? 0;
    return {
      value: tab.value,
      label: tr(tab.label),
      count: count || undefined,
      title: count ? tr('mail.unread', { n: count }) : undefined,
      ariaLabel: count ? `${tr(tab.label)}, ${tr('mail.unread', { n: count })}` : undefined,
    };
  });
  const allChosen = selecting && selectable.length > 0 && checked.size >= selectable.length;
  const someChosen = selecting && checked.size > 0 && !allChosen;
  /** The pill of the classification is only needed when the tab is not it («Todos»). */
  const showLabel = filter === 'all';
  /** The account of a row, only with every account together and more than one to tell apart. */
  const showAccount = !mailAccount.value && accounts.length > 1;

  const onRow = (id: string): void => {
    chooseCursor(id);
    if (selecting && selectableIds.has(id)) toggleChecked(id);
    else onOpen(id);
  };

  // «Etiquetar»: one row (the cursor) from its bar, or the chosen ones when they share an account.
  const tagMenu = <MailListTagMenu rows={itemsRef.current} cursor={cursor} checked={checked} selecting={selecting} moving={moving} />;

  return (
    <div class="bt-mail-list">
      {onOpenFolders ? (
        <div class="bt-mail-mobile-head">
          <IconButton icon="menu" label={tr('mail.folders')} onClick={onOpenFolders} />
          <h1 class="bt-mail-mobile-title">{heading}</h1>
        </div>
      ) : null}
      {inboxTab ? (
        <PageTabs
          class="bt-mail-tabs"
          label={tr('mail.filtersLabel')}
          value={filter}
          options={tabOptions}
          onChange={(value) => { mailFilter.value = value; }}
        />
      ) : (
        <ColumnHead class="bt-mail-pagehead" title={heading} />
      )}
      <MailToolbar
        allChosen={allChosen}
        someChosen={someChosen}
        selectableCount={selectable.length}
        selecting={selecting}
        checking={checking}
        canCheck={accounts.length > 0}
        hasRows={items.length > 0}
        updatedAt={view?.updatedAt}
        tagMenu={selecting ? undefined : tagMenu ?? undefined}
        onToggleAll={() => {
          if (allChosen) closeSelection();
          else { setSelecting(true); setChecked(new Set(selectable.map((thread) => thread.id))); }
        }}
        onCheckNow={() => void checkNow()}
        onSelect={() => setSelecting(true)}
      />
      <div class="bt-mail-listbody" ref={rowsRef} tabIndex={-1} onKeyDown={onRowsKey} onScroll={(e) => { listScroll.current = e.currentTarget.scrollTop; }}>
        <p class="sr-only" role="status" aria-live="polite">{reviewAnnounce}</p>
        {accounts.length === 0 && !loading ? (
          <div class="bt-mail-state">
            <span class="bt-mail-state-icon" aria-hidden="true"><DesignIcon name="inbox" size={22} /></span>
            <h2 class="bt-mail-state-title">{tr('mail.noAccounts')}</h2>
            <p class="ds-meta">{tr('mail.noAccountsBody')}</p>
            <Button size="sm" onClick={() => go('settings', 'mail')}>{tr('mail.noAccountsAction')}</Button>
          </div>
        ) : (
          <>
            <MailNotices
              view={view}
              accounts={accounts}
              troubles={troubles}
              expiring={expiring}
              signInLink={signInLink}
              previousBusy={previousBusy}
              previousClosed={previousClosed}
              allAccounts={!mailAccount.value}
              loading={loading}
              error={error}
              emptyKey={MAIL_EMPTY_KEY[filter]}
              folderNotRead={folderNotRead}
              hasItems={items.length > 0 || reviewRows.length > 0}
              nameOf={nameOf}
              onAct={act}
              onReload={() => { mailRefresh.value++; }}
              onClassifyPrevious={() => void classifyPrevious()}
              onDismissPrevious={() => void dismissPrevious()}
            />
            {filter === 'important' && reviewRows.length > 0 ? (
              <MailReview
                visible={visibleReview}
                hidden={hiddenReview}
                total={reviewTotal}
                open={reviewOpen}
                all={reviewAll}
                failure={view?.review.failure ?? null}
                moving={moving}
                busy={reviewBusy}
                letters={letters}
                cursor={cursor}
                selecting={selecting}
                selected={selected}
                showLabel={showLabel}
                showAccount={showAccount}
                toggleRef={reviewToggle}
                onToggle={setReviewOpen}
                onSeeAll={seeAllReview}
                onNormalizeOthers={(ids) => void normalizeOthers(ids)}
                onRetry={() => void retryReview()}
                onMove={(id, label) => void moveOne(id, label)}
                onRow={onOpen}
                onFocus={chooseCursor}
              />
            ) : null}
            <div class="bt-mail-rows">
              {items.map((thread) => (
                <MailRow
                  key={thread.id}
                  thread={thread}
                  selected={selected === thread.id}
                  cursor={cursor === thread.id}
                  checked={checked.has(thread.id)}
                  selecting={selecting}
                  selectable={selectableIds.has(thread.id) && !thread.review}
                  showLabel={showLabel}
                  showAccount={showAccount}
                  letters={letters}
                  moving={moving}
                  onCheck={toggleRow}
                  onRow={onRow}
                  onFocus={chooseCursor}
                  onMove={(id, label) => void moveOne(id, label)}
                />
              ))}
            </div>
            <MailMore
              hasMore={more}
              onMore={() => void loadMore()}
              hasOlder={view?.hasOlder}
              folder={filter === 'folder' ? mailFolder.value : null}
              showAccount={showAccount}
              letters={letters}
              onOpen={onOpen}
            />
          </>
        )}
      </div>
      {selecting ? (
        <MailSelectionBar
          count={checked.size}
          selectableCount={selectable.length}
          moving={moving}
          onClose={closeSelection}
          onSelectAll={() => setChecked(new Set(selectable.map((thread) => thread.id)))}
          account={new Set(items.filter((x) => checked.has(x.id)).map((x) => x.account)).size === 1 ? items.find((x) => checked.has(x.id))!.account : null}
          folder={filter === 'folder' ? mailFolder.value?.name ?? null : null}
          onMove={(label) => void moveSelected(label)}
          onMark={(patch) => void markSelected(patch)}
          onRelocate={(to) => void relocate([...checked], to)}
          tagMenu={tagMenu ?? undefined}
        />
      ) : null}
    </div>
  );
}
