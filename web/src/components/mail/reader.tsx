import { useEffect, useRef, useState } from 'preact/hooks';
import type { MailDraftView, MailMessageView, MailThreadView } from '../../../../src/shared/mail.ts';
import type { MailMoveLabel, MailRelocateTarget } from '../../../../src/shared/mail.ts';
import { api, ApiError } from '../../api.ts';
import { Button, DetailHeader, IconButton, SegmentedControl, Sheet, StatusBadge } from '../../design/primitives.tsx';
import { appState, now, t } from '../../store.ts';
import { showToast } from '../../toast.ts';
import { loadMailUnread, mailDraftsTick, mailDraftsView, mailFilter, mailFolder, mailTag, refreshMail, refreshMailDrafts } from '../../mail.ts';
import { MAIL_LABEL_KEY, MAIL_WHY_KEY } from '../../mail-labels.ts';
import { MAIL_MOVE_LABELS, moveThreads } from '../../mail-move.ts';
import { MailDraftCard } from '../MailDraftCard.tsx';
import { forwardQuote } from './compose.tsx';
import { composeWindows, bringCompose, openCompose, updateCompose } from './compose-store.ts';
import { openMailDraft } from './drafts.tsx';
import { quoteHtmlOf } from './composer-body.ts';
import { plainToHtml } from './rich-text.ts';
import { folderLabelOf } from './folders.tsx';
import { markThreads } from './marks.ts';
import { MailMoveMenu } from './move-menu.tsx';
import { MailNeedsModel } from './needs-model.tsx';
import { ARCHIVE, relocateThreads, TRASH } from './relocate.ts';
import { MailStar } from './star.tsx';
import { MailTagMenu, MailTagPills } from './tags.tsx';
import { draftErrorKey, MailMessage } from './message.tsx';
import { MailFilterDialog, MailFilterLine } from './filters.tsx';

/** The label's tone on the subject's badge: the classification, as on the rows. */
const labelTone = (label: string): 'amber' | 'red' | 'accent' | 'neutral' =>
  label === 'important' ? 'amber' : label === 'spam' ? 'red' : label === 'bulletin' ? 'accent' : 'neutral';

/** Where the thread sits in the list, for «N de M» and its two arrows. */
export interface MailReaderNav {
  index: number;
  total: number;
  hasMore: boolean;
  onPrev?: () => void;
  onNext?: () => void;
}

/** One thread: its messages, the safe HTML, the hidden remote images and the local actions. */
export function MailReader({ id, onBack, nav }: { id: string; onBack: () => void; nav?: MailReaderNav }): preact.JSX.Element {
  const tr = t.value;
  const lang = appState.value?.lang ?? 'es';
  const [view, setView] = useState<MailThreadView | null>(null);
  const [error, setError] = useState('');
  const [shown, setShown] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const [moving, setMoving] = useState(false);
  /** «Resumir el hilo» is asking the model now. */
  const [summaryBusy, setSummaryBusy] = useState(false);
  /** «Resumir el hilo» was asked for and no model is chosen: it is chosen there. */
  const [needsModel, setNeedsModel] = useState(false);
  const [reload, setReload] = useState(0);
  const [drafts, setDrafts] = useState<MailDraftView[]>([]);
  const [draftAction, setDraftAction] = useState<'send' | 'take' | 'ignore' | null>(null);
  /** The old reply opened from «Ver respuesta», and the message the reader highlights. */
  const [openOld, setOpenOld] = useState<string | null>(null);
  const [focusReply, setFocusReply] = useState<string | null>(null);
  /** The draft whose send the server refused for its alias: its card offers the main address. */
  const [draftAlias, setDraftAlias] = useState<{ id: string; from: string } | null>(null);
  const deciding = useRef(false);
  const articleRef = useRef<HTMLElement>(null);
  /** «Crear filtro» from the open mail, with its sender and subject already in the condition. */
  const [filterFrom, setFilterFrom] = useState<MailThreadView['thread'] | null>(null);
  const opening = useRef(false);

  useEffect(() => {
    // The way back is where the focus goes when a thread opens, before its messages arrive; the
    // article itself when the bar is not there yet. A frame later too: the thread's own read
    // re-renders the bar, and the focused button must be the one that stays.
    const focusBack = (): void => {
      (articleRef.current?.querySelector<HTMLElement>('.bt-mail-back') ?? articleRef.current)?.focus();
    };
    focusBack();
    // One frame later, only if the focus fell to the page: the thread's own read may replace the
    // bar, and the focused button must be the one that stays. It never takes a focus set elsewhere
    // (a draft's decision gives it back to the reader).
    const frame = requestAnimationFrame(() => {
      const active = document.activeElement;
      if (!active || active === document.body) focusBack();
    });
    setOpenOld(null);
    setFocusReply(null);
    setSummaryBusy(false);
    setNeedsModel(false);
    return () => cancelAnimationFrame(frame);
  }, [id]);

  /** Reads the thread again without clearing it: an open editor keeps what the person wrote. */
  const readAgain = (): void => {
    void api.mail.thread(id).then((v) => { setView(v); refreshMail(); }, () => { /* the reader keeps what it shows */ });
  };

  /**
   * The newest message of the thread by the server's own rule (`newestInThread`): the latest
   * `receivedAt` and, on a tie, the greater id. It is what the window says the person had in front
   * of them, so a message that arrives later stops the send with a question.
   */
  const newestSeen = (all: readonly MailMessageView[]): string | undefined =>
    all.reduce<MailMessageView | undefined>((best, m) => (
      !best || m.receivedAt > best.receivedAt || (m.receivedAt === best.receivedAt && m.id > best.id) ? m : best
    ), undefined)?.id;

  /**
   * «Responder» on a mail whose window is already open: that window comes back in front, with the
   * text the person had, instead of a second one for the same message (and the same draft).
   */
  const bringOpenReply = (messageId: string, kind: 'reply' | 'reply-all', prepare: boolean): boolean => {
    const open = composeWindows.value.find((w) => w.message === messageId && w.kind === kind && !w.stored);
    if (!open) return false;
    bringCompose(open.key);
    // «Preparar borrador» on it asks the model in that same window, over the signature as it is.
    if (prepare && !open.prepareOnOpen) updateCompose(open.key, { prepareOnOpen: true });
    return true;
  };

  const openReply = async (message: MailMessageView, prepare = false): Promise<void> => {
    if (!view || opening.current) return;
    if (bringOpenReply(message.id, 'reply', prepare)) return;
    opening.current = true;
    try {
      const start = await api.mail.replyStart(message.id);
      const seen = newestSeen(view.messages);
      // The same window as «Responder a todos», with one recipient: the quote below and the
      // signature of «Desde» are put there by the window itself.
      openCompose({
        kind: 'reply', account: start.account, accountAddress: start.accountAddress, from: start.from,
        to: start.to.address, subject: start.subject, message: message.id, focusText: true,
        quote: quoteHtmlOf(message, lang, tr),
        ...(seen ? { seen } : {}),
        ...(prepare ? { prepareOnOpen: true } : {}),
        ...(start.previous ? { previous: start.previous } : {}),
        ...(start.replyToDiffers && start.to.address !== message.from ? { differs: { from: message.from, to: start.to.address } } : {}),
      });
    } catch (e) {
      const code = e instanceof ApiError && e.body && typeof e.body === 'object' ? (e.body as { error?: unknown }).error : undefined;
      showToast(t.value(code === 'no-recipient' ? 'mail.replyNoRecipient' : 'mail.replyStartFailed'));
    } finally { opening.current = false; }
  };

  /** «Responder a todos»: the sender and everyone else, once, in a window of its own. */
  const openReplyAll = async (message: MailMessageView): Promise<void> => {
    if (opening.current || bringOpenReply(message.id, 'reply-all', false)) return;
    opening.current = true;
    try {
      const start = await api.mail.replyAllStart(message.id);
      const seen = view ? newestSeen(view.messages) : undefined;
      openCompose({
        kind: 'reply-all', account: start.account, accountAddress: start.accountAddress, from: start.from,
        to: start.to.address, cc: start.cc.map((a) => a.address).join(', '),
        subject: start.subject, message: message.id, focusText: true,
        // The original goes below, folded: the person unfolds it or takes it out with one click.
        quote: quoteHtmlOf(message, lang, tr),
        ...(seen ? { seen } : {}),
        ...(start.previous ? { previous: start.previous } : {}),
        ...(start.replyToDiffers && start.to.address !== message.from ? { differs: { from: message.from, to: start.to.address } } : {}),
      });
    } catch {
      showToast(t.value('mail.replyStartFailed'));
    } finally { opening.current = false; }
  };

  /** «Reenviar»: the original as stored text, its headers in the quote, shown unfolded below. */
  const openForward = async (message: MailMessageView): Promise<void> => {
    if (opening.current) return;
    opening.current = true;
    try {
      const f = await api.mail.forwardStart(message.id);
      openCompose({
        kind: 'forward', account: f.account, accountAddress: f.accountAddress, from: f.from,
        subject: f.subject, message: message.id,
        quote: plainToHtml(forwardQuote(f, lang, tr)), quoteOpen: true,
        files: f.files, skipped: f.skipped, noFiles: f.hasAttachments,
      });
    } catch {
      showToast(t.value('mail.replyStartFailed'));
    } finally { opening.current = false; }
  };

  /**
   * «Resumir el hilo»: only this click, never in the background. Without a reply model it is chosen
   * right there; the summary is saved with the thread and a new message asks for a new one.
   */
  const summarize = async (): Promise<void> => {
    if (!view || summaryBusy) return;
    if (!view.summaryModel) { setNeedsModel(true); return; }
    setSummaryBusy(true);
    try {
      const summary = await api.mail.summarizeThread(view.thread.id);
      setView({ ...view, summary });
      setNeedsModel(false);
    } catch (e) {
      const code = e instanceof ApiError && e.body && typeof e.body === 'object' ? (e.body as { error?: unknown }).error : undefined;
      // The model was taken out in another tab since the thread was read.
      if (code === 'no-model') { setNeedsModel(true); return; }
      const key = code === 'budget' ? 'mail.summaryBudget' : code === 'too-short' ? 'mail.summaryShort' : 'mail.summaryFailed';
      showToast(t.value(key), undefined, { alert: code !== 'too-short' });
    } finally { setSummaryBusy(false); }
  };

  /**
   * «Editar» on the draft of the thread: the window, on the draft's own row in the account (its id
   * is what the saves name, so it never becomes a second one). Its text and its files come along:
   * nothing of what the account has of it is dropped by writing it again.
   */
  const editDraft = (draft: MailDraftView): void => openMailDraft(draft);

  useEffect(() => {
    const stop = new AbortController();
    setView(null);
    setError('');
    setShown(new Set());
    api.mail.thread(id, stop.signal)
      .then((v) => {
        if (stop.signal.aborted) return;
        setView(v);
        // Opening an unread thread is the person's click that marks it read; the GET never does.
        if (v.thread.unread) void api.mail.markThread(id, { seen: true }).then(refreshMail, refreshMail);
        else refreshMail();
      })
      .catch((e: unknown) => { if (!stop.signal.aborted) setError(e instanceof Error ? e.message : String(e)); });
    return () => stop.abort();
  }, [id, reload]);

  // The supervised reply of this thread, if any: pending, stale or with an unknown result. The
  // event `mail-draft` bumps the signal, so a draft written or decided in another tab shows here.
  useEffect(() => {
    const stop = new AbortController();
    api.mail.drafts(stop.signal)
      .then((all) => { if (!stop.signal.aborted) setDrafts(all); })
      .catch(() => { /* keep the card that was already there; a later event or opening tries again */ });
    return () => stop.abort();
  }, [id, reload, mailDraftsTick.value]);

  // «Ver respuesta» has opened the message: bring it into view, focus it (so a screen reader says
  // which section it is) and let the live region announce it. The scroll respects reduced motion.
  useEffect(() => {
    if (!focusReply) return;
    const el = document.getElementById(`mail-message-${focusReply}`);
    if (!el) return;
    const reduce = globalThis.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches === true;
    el.scrollIntoView?.({ block: 'center', behavior: reduce ? 'auto' : 'smooth' });
    el.focus({ preventScroll: true });
  }, [focusReply]);

  const decideDraft = async (action: 'send' | 'take' | 'ignore', draft: MailDraftView, main = false): Promise<void> => {
    // Two clicks in the same tick, before the disabled state paints, are still one request.
    if (deciding.current) return;
    deciding.current = true;
    setDraftAction(action);
    try {
      if (action === 'send') await api.mail.sendDraft(draft.id, undefined, { main });
      else if (action === 'take') await api.mail.takeDraft(draft.id);
      else await api.mail.ignoreDraft(draft.id);
      setDraftAlias(null);
      showToast(t.value(action === 'send' ? 'mail.draftSent' : action === 'take' ? 'mail.draftTaken' : 'mail.draftIgnored'));
      refreshMail();
      void loadMailUnread();
    } catch (e) {
      const code = e instanceof ApiError && e.body && typeof e.body === 'object' ? (e.body as { error?: unknown }).error : undefined;
      // The server refused the alias: nothing went out, and the card offers the main address.
      if (action === 'send' && code === 'alias-refused') setDraftAlias({ id: draft.id, from: draft.replyFrom });
      else showToast(t.value(draftErrorKey(e, action)));
    } finally {
      deciding.current = false;
      setDraftAction(null);
      refreshMailDrafts();
      // The card (and its buttons) may be gone: the focus goes back to the reader, not to <body>.
      articleRef.current?.focus();
    }
  };

  /** Archivar, Papelera or «Mover a», in the account: when it moved, the next thread takes its place. */
  const relocate = async (to: MailRelocateTarget): Promise<void> => {
    if (!view || busy) return;
    setBusy(true);
    try {
      if ((await relocateThreads([view.thread.id], to))?.moved) afterThread();
    } finally { setBusy(false); }
  };

  /** «Marcar como no leído»: unread here and in the account, and back to the list, as a mail program does. */
  const markUnread = async (): Promise<void> => {
    if (!view || busy) return;
    setBusy(true);
    try {
      // Opening it marked it read: unread now is a change, and «Deshacer» reads it again.
      await markThreads([{ id: view.thread.id, unread: false }], { seen: false }, tr('mail.markedUnread'));
      onBack();
    } catch {
      showToast(tr('mail.markFailed'), undefined, { alert: true });
    } finally { setBusy(false); }
  };

  /** Moved, archived or discarded: the next thread takes its place, or the list comes back. */
  const afterThread = (): void => {
    if (nav?.onNext) nav.onNext();
    else onBack();
  };

  const moveReader = async (label: MailMoveLabel): Promise<void> => {
    if (!view || moving) return;
    // The classification it already has: nothing to move.
    if (!view.thread.review && view.thread.label === label) return;
    setMoving(true);
    try {
      await moveThreads([view.thread.id], label);
      afterThread();
    } catch {
      showToast(tr('mail.moveFailed'), undefined, { alert: true });
    } finally { setMoving(false); }
  };

  // The bar is there from the first paint: the way back is where the focus goes when a thread
  // opens, before its messages have arrived.
  const bar = (
    <div class="bt-mail-rbar">
      <Button variant="ghost" size="sm" icon="chevron-left" class="bt-mail-back ds-md-back-target" onClick={onBack}>
        {mailDraftsView.value
          ? tr('mail.folderDrafts')
          : mailFilter.value === 'folder' ? mailFolder.value?.display ?? tr('mail.folderInbox')
            : mailFilter.value === 'tag' ? mailTag.value?.name ?? tr('mail.tagGroup')
              : tr(folderLabelOf(mailFilter.value))}
      </Button>
      {view && !view.thread.sent ? (
        <>
          <span class="bt-mail-rbar-sep" aria-hidden="true" />
          <IconButton icon="archive" label={tr('mail.archive')} disabled={busy} onClick={() => void relocate(ARCHIVE)} />
          <IconButton icon="trash" label={tr('mail.trash')} disabled={busy} onClick={() => void relocate(TRASH)} />
          <MailMoveMenu account={view.thread.account} current={mailFilter.value === 'folder' ? mailFolder.value?.name ?? null : null} disabled={busy} onPick={(folder) => void relocate({ kind: 'folder', folder })} />
          <IconButton icon="mail" label={tr('mail.markUnread')} disabled={busy} onClick={() => void markUnread()} />
          <MailTagMenu iconOnly threads={[{ id: view.thread.id, tags: view.thread.tags }]} onChanged={readAgain} />
          <MailStar id={view.thread.id} flagged={!!view.thread.flagged} local={view.thread.flaggedLocal} />
        </>
      ) : null}
      {nav ? (
        <span class="bt-mail-rbar-sp">
          <span class="ds-meta bt-mail-position">
            {tr(nav.hasMore ? 'mail.positionMore' : 'mail.position', { n: nav.index + 1, total: nav.total })}
          </span>
          <IconButton icon="chevron-left" label={tr('mail.previous')} disabled={!nav.onPrev || nav.index <= 0} onClick={() => nav.onPrev?.()} />
          <IconButton icon="chevron-right" label={tr('mail.next')} disabled={!nav.onNext || nav.index >= nav.total - 1} onClick={() => nav.onNext?.()} />
        </span>
      ) : null}
    </div>
  );

  if (error) {
    return (
      <article class="bt-mail-reader" ref={articleRef} tabIndex={-1}>
        {bar}
        <p class="ds-meta bt-mail-loading" role="alert">{tr('mail.loadError')} {error}</p>
        <Button size="sm" onClick={() => setReload((n) => n + 1)}>{tr('mail.retry')}</Button>
      </article>
    );
  }
  if (!view) {
    return (
      <article class="bt-mail-reader" ref={articleRef} tabIndex={-1}>
        {bar}
        <p class="ds-meta bt-mail-loading" role="status">{tr('mail.loading')}</p>
      </article>
    );
  }

  const { thread, messages } = view;
  const latest = messages[messages.length - 1];
  const ids = new Set(messages.map((m) => m.id));
  const draft = drafts.filter((d) => ids.has(d.message)).sort((a, b) => b.createdAt - a.createdAt)[0] ?? null;
  /** «Respondiste hoy a las 21:59» / «el 30 nov a las 21:59», never a bare hour. */
  const repliedLine = (at: number): string => {
    const day = new Date(at);
    const today = new Date(now.value);
    day.setHours(0, 0, 0, 0);
    today.setHours(0, 0, 0, 0);
    const days = Math.round((day.getTime() - today.getTime()) / 864e5);
    const when = new Intl.DateTimeFormat(lang, { hour: '2-digit', minute: '2-digit' }).format(at);
    if (days === 0) return tr('mail.repliedToday', { when });
    if (days === -1) return tr('mail.repliedYesterday', { when });
    const date = new Intl.DateTimeFormat(lang, { day: 'numeric', month: 'short' }).format(at).replace(/\.$/, '');
    return tr('mail.repliedOn', { day: date, when });
  };
  /** «Ver respuesta»: opens the old message if it is folded; the effect above brings it into view. */
  const seeReply = (): void => {
    const target = view.replyId;
    if (!target || !ids.has(target)) return;
    if (messages.slice(0, -1).some((m) => m.id === target)) setOpenOld(target);
    setFocusReply(target);
  };
  /** On a phone the foot answers the latest message: its own two buttons would say it twice. */
  const inFoot = (m: MailMessageView): string | undefined => (m === latest && !thread.sent ? 'bt-mail-reply-foot' : undefined);
  const replyActions = (m: MailMessageView): preact.JSX.Element | null => (
    m.sent ? null : (
      <>
        {m.filter ? <MailFilterLine applied={m.filter} message={m.id} onUndone={readAgain} /> : null}
        <div class="bt-mail-message-actions">
          <Button size="sm" class={inFoot(m)} onClick={() => void openReply(m, false)}>{tr('mail.reply')}</Button>
          <Button size="sm" class={inFoot(m)} onClick={() => void openReplyAll(m)}>{tr('mail.composeReplyAll')}</Button>
          <Button size="sm" onClick={() => void openForward(m)}>{tr('mail.composeForward')}</Button>
          <Button size="sm" onClick={() => void openReply(m, true)}>{tr('mail.prepare')}</Button>
        </div>
      </>
    )
  );
  const classification = thread.review ? '' : thread.label;
  /** The short reason of the rule, on the selector's line, as in the sketch; none: nothing is said. */
  const reasonKey = thread.review ? MAIL_WHY_KEY[thread.review] : thread.reason ? MAIL_WHY_KEY[thread.reason] : null;
  return (
    <article ref={articleRef} tabIndex={-1} class="bt-mail-reader" aria-label={thread.subject || tr('mail.noSubject')}>
      <p class="sr-only" role="status" aria-live="polite">{focusReply ? tr('mail.replyShown') : ''}</p>
      {bar}
      <div class="bt-mail-rscroll">
        <DetailHeader
          title={thread.subject || tr('mail.noSubject')}
          meta={
            <>
              {thread.sent ? null : thread.review
                ? <StatusBadge tone="accent">{tr('mail.reviewTitle')}</StatusBadge>
                : <StatusBadge tone={labelTone(thread.label)}>{tr(MAIL_LABEL_KEY[thread.label])}</StatusBadge>}
              <MailTagPills tags={thread.tags} />
              {thread.archived ? <span class="bt-mail-mark">{tr('mail.markArchived')}</span> : null}
              {thread.discarded ? <span class="bt-mail-mark">{tr('mail.markDiscarded')}</span> : null}
              {thread.flagged && thread.flaggedLocal ? <span class="bt-mail-mark" title={tr('mail.starLocal')}>{tr('mail.starLocalShort')}</span> : null}
              <span class="ds-meta">{intlDay(lang, thread.receivedAt)}</span>
              {thread.messages > 1 ? <span class="ds-meta">· {tr(thread.messages === 1 ? 'mail.threadCount' : 'mail.threadCountPlural', { n: thread.messages })}</span> : null}
            </>
          }
        />
        {thread.sent ? null : (
          <div class="bt-mail-klass bt-mail-movestrip">
            <span class="ds-meta">{tr('mail.classifiedAs')}</span>
            <div class="bt-mail-movestrip-actions">
              <SegmentedControl
                label={tr('mail.moveLabel')}
                value={classification}
                onChange={(v) => void moveReader(v as MailMoveLabel)}
                phone="segments"
                size="sm"
                options={MAIL_MOVE_LABELS.map((label) => ({ value: label, label: tr(MAIL_LABEL_KEY[label]) }))}
              />
              <Button size="sm" variant="ghost" onClick={() => setFilterFrom(thread)}>{tr('mail.filterCreate')}</Button>
            </div>
            {reasonKey ? <span class="ds-meta bt-mail-reader-why">· {tr(reasonKey)}</span> : null}
          </div>
        )}
        {messages.length >= 5 ? (
          <Sheet
            elevated={false}
            padded={!!view.summary || needsModel}
            class="bt-mail-summary"
            title={tr('mail.summaryTitle')}
            actions={(
              <Button
                size="sm"
                ai
                variant={view.summary ? 'ghost' : 'secondary'}
                ariaBusy={summaryBusy}
                onClick={() => void summarize()}
              >
                {summaryBusy ? tr('mail.summaryBusy') : view.summary ? tr('mail.summaryAgain') : tr('mail.summaryAction')}
              </Button>
            )}
          >
            {needsModel ? <MailNeedsModel title={tr('mail.needsModelSummary')} action={tr(view.summary ? 'mail.summaryAgain' : 'mail.summaryAction')} onChosen={() => setView({ ...view, summaryModel: true, canDraft: true })} /> : null}
            {view.summary ? <p class="bt-mail-summary-text">{view.summary.text}</p> : null}
          </Sheet>
        ) : null}
        {view.repliedAt ? (
          <p class="bt-mail-reader-replied">
            {repliedLine(view.repliedAt)}
            {view.replyId ? <> <Button variant="link" type="button" onClick={seeReply}>{tr('mail.seeReply')}</Button></> : null}
          </p>
        ) : null}
        {messages.slice(0, -1).map((m) => (
          <details
            class="bt-mail-old"
            key={m.id}
            open={openOld === m.id ? true : undefined}
            onToggle={(e) => { if (!(e.currentTarget as HTMLDetailsElement).open && openOld === m.id) setOpenOld(null); }}
          >
            <summary>
              <span class="bt-mail-old-from">{m.sent ? tr('mail.sentMark') : m.fromName || m.from}</span>
              <span class="bt-mail-old-snippet">{m.snippet}</span>
              <span class="ds-meta">{intlDay(lang, m.receivedAt)}</span>
            </summary>
            <MailMessage message={m} me={thread.accountAddress} show={shown.has(m.id)} onShow={() => setShown((s) => new Set(s).add(m.id))} actions={replyActions(m)} highlight={focusReply === m.id} onLeave={() => setFocusReply(null)} />
          </details>
        ))}
        {latest ? (
          <MailMessage message={latest} me={thread.accountAddress} show={shown.has(latest.id)} onShow={() => setShown((s) => new Set(s).add(latest.id))} actions={replyActions(latest)} highlight={focusReply === latest.id} onLeave={() => setFocusReply(null)} />
        ) : null}
        {draft && !composeWindows.value.some((w) => w.draftId === draft.id) ? (
          <MailDraftCard
            draft={draft}
            action={draftAction}
            alias={draftAlias?.id === draft.id ? draftAlias.from : null}
            onDecide={(action, main) => void decideDraft(action, draft, main)}
            onEdit={() => editDraft(draft)}
          />
        ) : null}
      </div>
      {thread.sent || !latest ? null : (
        <div class="bt-mail-reader-foot">
          <Button variant="primary" onClick={() => void openReply(latest, false)}>{tr('mail.reply')}</Button>
          <Button onClick={() => void openReplyAll(latest)}>{tr('mail.composeReplyAll')}</Button>
        </div>
      )}
      {filterFrom ? (
        <MailFilterDialog
          open
          initial={{
            account: filterFrom.account,
            from: filterFrom.from,
            subject: filterFrom.subject,
            ...(filterFrom.hasAttachments ? { hasAttachment: true } : {}),
          }}
          onClose={() => setFilterFrom(null)}
          onSaved={() => { setFilterFrom(null); readAgain(); }}
        />
      ) : null}
    </article>
  );
}

/** «hoy, 10:42» / «ayer, 09:15» / «30 nov, 21:59»: the day first, never a bare hour. */
function intlDay(lang: string, at: number): string {
  const day = new Date(at);
  const today = new Date(now.value);
  day.setHours(0, 0, 0, 0);
  today.setHours(0, 0, 0, 0);
  const days = Math.round((day.getTime() - today.getTime()) / 864e5);
  const time = new Intl.DateTimeFormat(lang, { hour: '2-digit', minute: '2-digit' }).format(at);
  if (days === 0) return `${new Intl.RelativeTimeFormat(lang, { numeric: 'auto' }).format(0, 'day')}, ${time}`;
  if (days === -1) return `${new Intl.RelativeTimeFormat(lang, { numeric: 'auto' }).format(-1, 'day')}, ${time}`;
  const date = new Intl.DateTimeFormat(lang, { day: 'numeric', month: 'short' }).format(at).replace(/\.$/, '');
  return `${date}, ${time}`;
}
