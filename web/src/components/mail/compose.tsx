import { useEffect, useId, useMemo, useRef, useState } from 'preact/hooks';
import type { MailAccountBrief, MailForwardStart } from '../../../../src/shared/mail.ts';
import { api, ApiError } from '../../api.ts';
import { DesignIcon } from '../../design/Icon.tsx';
import { Button, Checkbox, Dialog, Field, IconButton, Input, Select, useMedia } from '../../design/primitives.tsx';
import { refreshMail, refreshMailDrafts } from '../../mail.ts';
import { appState, t } from '../../store.ts';
import { showToast } from '../../toast.ts';
import { closeCompose, composeWindows, foldCompose, resizeCompose, updateCompose, type ComposeView } from './compose-store.ts';
import { ComposeAsk, type ComposeNote } from './compose-ask.tsx';
import { bodyOf, hasContent, hasContentOf, outgoingOf, payloadOf, problemOf, withoutSignature, withSignature } from './compose-message.ts';
import { badAddress, failedKey, formatBytes, parseAddresses } from './composer-body.ts';
import { AttachmentsBar } from './attachments-bar.tsx';
import { useDraftKeepalive, useQuietDraftSave } from './draft-save.ts';
import { cleanMailHtml, mailText } from './rich-text.ts';
import { RichEditor } from './RichEditor.tsx';
import './compose.css';
import './rich-text.css';

/** The name of the window, from what it does and the language of the page. */
function titleOf(view: ComposeView, tr: typeof t.value): string {
  return tr(view.kind === 'reply' ? 'mail.reply' : view.kind === 'reply-all' ? 'mail.composeReplyAll' : view.kind === 'forward' ? 'mail.composeForward' : 'mail.composeNew');
}

/** The quoted original of a forward: its headers as facts and its text, in the person's language. */
export function forwardQuote(f: MailForwardStart, lang: string, tr: typeof t.value): string {
  const name = f.sender.name && f.sender.name !== f.sender.address ? `${f.sender.name} <${f.sender.address}>` : f.sender.address;
  const when = new Date(f.date).toLocaleString(lang, { dateStyle: 'medium', timeStyle: 'short' });
  const list = (all: { name: string | null; address: string }[]): string => all.map((a) => (a.name && a.name !== a.address ? `${a.name} <${a.address}>` : a.address)).join(', ');
  const lines = [
    tr('mail.composeForwardHead'),
    `${tr('mail.composeForwardFrom')}: ${name}`,
    `${tr('mail.composeForwardDate')}: ${when}`,
    `${tr('mail.composeForwardSubject')}: ${f.originalSubject}`,
    `${tr('mail.composeForwardTo')}: ${list(f.to)}`,
    ...(f.cc.length ? [`${tr('mail.composeCc')}: ${list(f.cc)}`] : []),
    '',
    f.text,
  ];
  return lines.join('\n');
}

const hourOf = (lang: string, at: number): string => new Intl.DateTimeFormat(lang, { hour: '2-digit', minute: '2-digit' }).format(at);

/** The cap a refused save or send named, as the note says it; nothing when it did not name one. */
function noteLimitOf(e: unknown, lang: string): Record<string, string> | undefined {
  const limit = e instanceof ApiError && e.body && typeof e.body === 'object' ? (e.body as { limit?: unknown }).limit : undefined;
  return typeof limit === 'number' ? { limit: formatBytes(limit, lang) } : undefined;
}

/** The windows and their folded bars, in one layer over the screen. */
export function MailCompose(): preact.JSX.Element {
  const windows = composeWindows.value;
  return (
    <>
      {windows.filter((w) => !w.minimized).map((w) => <ComposeWindow key={w.key} view={w} />)}
      <div class="bt-mail-bars">
        {windows.filter((w) => w.minimized).map((w) => <ComposeBar key={w.key} view={w} />)}
      </div>
    </>
  );
}

/** Folded: one button in the tab order that brings its window back in front. */
function ComposeBar({ view }: { view: ComposeView }): preact.JSX.Element {
  const tr = t.value;
  return (
    <button
      type="button"
      class="bt-mail-bar"
      aria-label={`${titleOf(view, tr)}${view.subject ? `: ${view.subject}` : ''}`}
      onClick={() => {
        for (const other of composeWindows.value) if (other.key !== view.key && !other.minimized) foldCompose(other.key, true);
        foldCompose(view.key, false);
      }}
    >
      <DesignIcon name="mail" size={15} />
      <span class="bt-mail-bar-text">{view.subject.trim() || titleOf(view, tr)}</span>
      <DesignIcon name="chevron-up" size={14} />
    </button>
  );
}

/**
 * One compose window: a docked dialog at the bottom right (a full-screen modal on a phone), with the
 * address it goes out from, Para, Cc and Cco folded until asked for, Asunto, the text, and what the
 * account's Drafts folder has of it. «Enviar» is the person's approval; nothing else sends.
 */
function ComposeWindow({ view }: { view: ComposeView }): preact.JSX.Element {
  const tr = t.value;
  const lang = appState.value?.lang ?? 'es';
  const wide = useMedia('(min-width: 900px)');
  const titleId = useId();
  const toRef = useRef<HTMLInputElement>(null);
  const richRef = useRef<HTMLDivElement | null>(null);
  const opener = useRef<HTMLElement | null>(document.activeElement instanceof HTMLElement ? document.activeElement : null);
  const draftRef = useRef<string | undefined>(view.draftId);
  /** The HTML the draft from another program came with: its warning leaves only when this changes. */
  const initialHtml = useRef(view.html);
  const latest = useRef(view);
  latest.current = view;
  const addFiles = useRef<((list: FileList | File[] | null) => void) | null>(null);
  const saving = useRef<Promise<string | null> | null>(null);
  /** The draft was sent or dropped elsewhere: no save of this window will be taken any more. */
  const decided = useRef(false);
  const sending = useRef(false);
  const [briefs, setBriefs] = useState<MailAccountBrief[]>([]);
  const [written, setWritten] = useState<string[]>([]);
  const [phase, setPhase] = useState<'edit' | 'sending' | 'unknown'>('edit');
  const [note, setNote] = useState<ComposeNote | null>(null);
  const [aliasFailed, setAliasFailed] = useState(false);
  /** The thread moved on since the window opened: a new send is the person's choice. */
  const [newer, setNewer] = useState(false);

  // The account's aliases for «Desde» and the people the person has written to, for the fields.
  useEffect(() => {
    let gone = false;
    api.mail.inbox('all', undefined, 1)
      .then((v) => { if (!gone) setBriefs(v.accounts); })
      .catch(() => { /* the window keeps the address it was opened with */ });
    return () => { gone = true; };
  }, [view.account]);
  useEffect(() => {
    let gone = false;
    api.mail.written(view.account)
      .then((all) => { if (!gone) setWritten(all); })
      .catch(() => { /* no suggestions, the field still works */ });
    return () => { gone = true; };
  }, [view.account]);

  // The focus: «Para», or the text when the person has already chosen who it goes to. Now, and a
  // frame later too: opening it redraws the aliases and the people written to, and the focus stays.
  // `bring` grows when «Responder» on the same mail calls the window back in front.
  useEffect(() => {
    const put = (): void => {
      if (view.focusText) richRef.current?.focus();
      else toRef.current?.focus();
    };
    put();
    const frame = requestAnimationFrame(put);
    return () => cancelAnimationFrame(frame);
  }, [view.bring]);

  /**
   * «Desde» has the last word on the signature while the person has not touched it: it is put in
   * the text when the window opens and follows a change of address. Once the person edits it, it
   * stays as they left it. A draft that came with its own already has it inside its HTML, and a
   * window shown as it is (written elsewhere, or no longer sendable) is not touched.
   */
  useEffect(() => {
    if (view.stored || view.elsewhere || view.unavailable || view.signatureTouched) return;
    const brief = briefs.find((b) => b.id === view.account);
    const signatures = brief?.signatures ?? {};
    const main = (brief?.address ?? view.accountAddress).trim().toLowerCase();
    const wanted = cleanMailHtml(signatures[view.from.trim().toLowerCase()] ?? signatures[main] ?? '');
    if (wanted === view.signature) return;
    updateCompose(view.key, { signature: wanted, html: withSignature(withoutSignature(view.html, view.signature), wanted) });
  }, [briefs, view.from, view.account, view.accountAddress, view.elsewhere, view.unavailable, view.signature, view.signatureTouched, view.html]);

  const senders = useMemo(() => {
    const brief = briefs.find((b) => b.id === view.account);
    const addresses = brief ? [brief.address, ...(brief.aliases ?? [])] : [view.accountAddress];
    // A reply from an alias the briefs do not know yet: the window keeps its own address offered.
    if (!addresses.some((a) => a.toLowerCase() === view.from.toLowerCase())) addresses.push(view.from);
    return addresses.map((address) => ({ address, label: address === view.accountAddress ? address : address }));
  }, [briefs, view.account, view.accountAddress, view.from]);

  /**
   * The draft in the account, right now: the editor's key (or id) is the same row, never a second
   * one. A save on its way is waited for, and what was written meanwhile goes in the next one.
   */
  const saveNow = async (): Promise<string | null> => {
    while (saving.current) await saving.current;
    const current = latest.current;
    // A draft written elsewhere, or one that can no longer be sent, is shown, never rewritten.
    if (current.elsewhere || current.unavailable) return draftRef.current ?? null;
    if (!hasContent(current) && !draftRef.current) return null;
    const run = saveOnce(current);
    saving.current = run;
    try { return await run; } finally { saving.current = null; }
  };
  const saveOnce = async (current: ComposeView): Promise<string | null> => {
    updateCompose(current.key, { saved: 'pending' });
    try {
      const { draft } = await api.mail.saveDraft(payloadOf(current));
      draftRef.current = draft.id;
      updateCompose(current.key, { draftId: draft.id, saved: draft.saved === 'local' ? 'local' : 'saved', savedAt: Date.now() });
      return draft.id;
    } catch (e) {
      const code = e instanceof ApiError && e.body && typeof e.body === 'object' ? (e.body as { error?: string }).error : undefined;
      // The draft is no longer pending (sent or decided elsewhere): this window cannot save it again.
      decided.current = code === 'not-pending';
      updateCompose(current.key, { saved: 'failed' });
      if (code === 'too-big') setNote({ key: 'mail.composeTooBig', values: noteLimitOf(e, lang) });
      else if (code === 'not-pending') setNote({ key: 'mail.draftDecided' });
      else setNote({ key: 'mail.composeSaveFailed' });
      return null;
    }
  };

  // Three quiet seconds after the last letter, and the draft is in the account's Drafts folder. A
  // window that folds, or whose section is left, does not wait for them; one that was sent or
  // discarded is no longer in the store, and leaves nothing behind.
  useQuietDraftSave(!view.elsewhere && !view.unavailable && hasContent(view), [view.to, view.cc, view.bcc, view.subject, view.html, view.signature, view.quote, view.quoteIncluded, view.from, view.account, view.files.map((file) => file.id).join(',')], () => {
    if (composeWindows.peek().some((w) => w.key === view.key)) void saveNow();
  });

  // The tab closing: what the last autosave did not take, within the 64 KB a keepalive request may
  // carry. Over it, the last autosave stands (the person still has it in the account).
  useDraftKeepalive(() => {
    const current = latest.current;
    return !current.elsewhere && !current.unavailable && hasContent(current) ? payloadOf(current) : null;
  });

  const send = async (o: { main?: boolean; anyway?: boolean } = {}): Promise<void> => {
    if (sending.current || latest.current.elsewhere || latest.current.unavailable) return;
    const problem = problemOf(latest.current, mailText(bodyOf(latest.current)));
    if (problem) { setNote(problem); return; }
    sending.current = true;
    setPhase('sending');
    setNote(null);
    setNewer(false);
    try {
      const id = await saveNow();
      if (!id) { setPhase('edit'); setNote({ key: 'mail.composeSaveFailed' }); return; }
      const out = outgoingOf(latest.current);
      const seen = latest.current.seen;
      await api.mail.sendDraft(id, out.text, {
        html: out.html,
        ...(o.main ? { main: true } : {}),
        ...(seen ? { seen } : {}),
        ...(o.anyway ? { anyway: true } : {}),
      });
      closeCompose(latest.current.key);
      showToast(tr('mail.composeSent'));
      refreshMail();
      refreshMailDrafts();
    } catch (e) {
      const code = e instanceof ApiError && e.body && typeof e.body === 'object' ? (e.body as { error?: string }).error : undefined;
      if (code === 'alias-refused') { setAliasFailed(true); setPhase('edit'); return; }
      // The thread has a message the person had not seen: not an error, a question. «Enviar
      // igualmente» is the click that says so, and the same draft goes without asking twice.
      if (code === 'newer') { setNewer(true); setPhase('edit'); return; }
      if (code === 'unknown' || (!(e instanceof ApiError))) {
        setPhase('unknown');
        setNote({ key: 'mail.composeSentUnknown' });
        return;
      }
      setPhase('edit');
      setNote(code === 'too-big' ? { key: 'mail.composeTooBig', values: noteLimitOf(e, lang) } : { key: failedKey(code) });
    } finally {
      sending.current = false;
    }
  };

  /** «–» and Esc: the window folds to its bar, and the focus goes back to what opened it. */
  const fold = (): void => {
    foldCompose(view.key, true);
    setTimeout(() => { opener.current?.focus(); }, 0);
  };

  /**
   * The X: with text, the draft stays in the account; empty, it is taken out again. A text that could
   * not be saved keeps its window, with the reason: «Descartar» is the way to let it go.
   */
  const close = (): void => {
    const current = latest.current;
    // A draft from another program, or one that can no longer be sent, is left as it is: nothing to
    // save, and its own X only closes.
    if (current.elsewhere || current.unavailable) { closeCompose(current.key); return; }
    if (hasContent(current)) {
      void saveNow().then((id) => { if (id || decided.current) closeCompose(current.key); });
      return;
    }
    if (draftRef.current) void api.mail.discardDraft(draftRef.current).catch(() => { /* nothing to take out */ });
    closeCompose(current.key);
  };

  const [discarding, setDiscarding] = useState(false);
  const discard = async (): Promise<void> => {
    if (discarding) return;
    setDiscarding(true);
    try {
      // A save on its way would leave its draft behind: its id first.
      await saving.current;
      if (draftRef.current ?? latest.current.draftId) await api.mail.discardDraft((draftRef.current ?? latest.current.draftId)!);
      closeCompose(view.key);
    } catch (e) {
      setNote({ key: failedKey(e instanceof ApiError && e.body && typeof e.body === 'object' ? (e.body as { error?: string }).error : undefined) });
    } finally { setDiscarding(false); }
  };

  const bad = [...parseAddresses(view.to), ...parseAddresses(view.cc), ...parseAddresses(view.bcc)].find(badAddress);
  const optionsId = `${titleId}-people`;
  const busy = phase === 'sending';
  const done = phase === 'unknown';
  // A draft written elsewhere, or one that can no longer be sent, is shown as it is: its fields, its
  // text and its sending are not ours.
  const frozen = view.unavailable !== null;
  const locked = busy || done || view.elsewhere || frozen;
  // The two readings of the body the window needs each time it paints: the text nobody sees and
  // what would go (text and quote), made once and not once per field.
  const bodyText = useMemo(() => mailText(bodyOf(view)), [view.html, view.signature]);
  const outgoingText = useMemo(
    () => outgoingOf(view).text,
    [view.html, view.quote, view.quoteIncluded],
  );
  const savedLine = !hasContentOf(view, bodyText) ? ''
    : view.saved === 'saved' && view.savedAt ? tr('mail.composeSaved', { when: hourOf(lang, view.savedAt) })
      : view.saved === 'local' ? tr('mail.composeLocal')
        : view.saved === 'pending' ? tr('mail.composeSaving')
          : view.saved === 'failed' ? tr('mail.composeSaveFailed')
            : tr('mail.composeLocal');
  const status = note ? tr(note.key, note.values)
    : aliasFailed ? tr('mail.aliasRefused', { from: view.from })
      : newer ? tr('mail.replyNewer')
        : view.unavailable ? tr(view.unavailable === 'stale' ? 'mail.draftStaleBadge' : 'mail.draftUnknownBadge')
          : view.elsewhere ? tr('mail.draftElsewhere')
            : savedLine;
  return (
    <Dialog
      title={titleOf(view, tr)}
      placement={wide ? 'dock' : 'center'}
      size="wide"
      class={`bt-mail-compose${wide ? '' : ' is-full'}${view.big && wide ? ' is-big' : ''}`}
      onClose={close}
      {...(wide ? { onEscape: fold } : {})}
      closeLabel={tr('common.close')}
      headActions={wide ? (
        <>
          <IconButton icon="minus" size="sm" label={tr('mail.composeFold')} onClick={fold} />
          <IconButton icon={view.big ? 'shrink' : 'expand'} size="sm" label={tr(view.big ? 'mail.composeShrink' : 'mail.composeExpand')} onClick={() => resizeCompose(view.key)} />
        </>
      ) : undefined}
      actions={view.elsewhere || frozen ? (
        // Written elsewhere, or no longer sendable: it leaves with «Descartar», never from here.
        <Button variant="ghost" size="sm" disabled={discarding} onClick={() => void discard()}>{tr('mail.composeDiscard')}</Button>
      ) : (
        <>
          {done ? null : (
            <Button variant="ghost" size="sm" disabled={discarding || busy} onClick={() => void discard()}>{tr('mail.composeDiscard')}</Button>
          )}
          {aliasFailed ? (
            <Button variant="primary" size="sm" disabled={busy} onClick={() => void send({ main: true })}>{tr('mail.sendWithMain', { address: view.accountAddress })}</Button>
          ) : newer ? (
            <Button variant="primary" size="sm" disabled={busy} ariaBusy={busy} onClick={() => void send({ anyway: true })}>{tr('mail.replyAnyway')}</Button>
          ) : (
            <Button variant="primary" size="sm" disabled={locked} ariaBusy={busy} onClick={() => void send()}>{tr('mail.composeSend')}</Button>
          )}
        </>
      )}
    >
      <div
        class="bt-mail-compose-fields"
        onDragOver={(e) => { if (Array.from(e.dataTransfer?.types ?? []).includes('Files')) e.preventDefault(); }}
        onDrop={(e) => { e.preventDefault(); addFiles.current?.(e.dataTransfer?.files ?? null); }}
      >
        <div class="bt-mail-compose-line">
          <span class="bt-mail-compose-key">{tr('mail.composeFrom')}</span>
          {view.kind === 'reply' || view.kind === 'reply-all' ? (
            // A reply goes out from the alias the mail came to, as any reply: the window says it,
            // it does not choose it.
            <span class="bt-mail-compose-fixed">{view.from}</span>
          ) : (
            <Select
              size="sm"
              class="bt-mail-compose-from"
              aria-label={tr('mail.composeFrom')}
              value={view.from}
              disabled={locked}
              onChange={(e) => updateCompose(view.key, { from: e.currentTarget.value })}
            >
              {senders.map((one) => <option key={one.address} value={one.address}>{one.label}</option>)}
            </Select>
          )}
        </div>
        <div class="bt-mail-compose-line">
          <Field label={tr('mail.composeTo')} hideLabel error={bad ? tr('mail.composeBadAddress', { address: bad }) : undefined} class="bt-mail-compose-grow">
            <Input
              ref={toRef}
              size="sm"
              list={optionsId}
              value={view.to}
              disabled={locked}
              placeholder={tr('mail.composeTo')}
              onInput={(e) => updateCompose(view.key, { to: e.currentTarget.value })}
            />
          </Field>
          <Button size="sm" variant="ghost" type="button" disabled={locked} ariaPressed={view.showCc} onClick={() => updateCompose(view.key, { showCc: !view.showCc })}>{tr('mail.composeCc')}</Button>
          <Button size="sm" variant="ghost" type="button" disabled={locked} ariaPressed={view.showBcc} onClick={() => updateCompose(view.key, { showBcc: !view.showBcc })}>{tr('mail.composeBcc')}</Button>
        </div>
        {view.showCc ? (
          <div class="bt-mail-compose-line">
            <Field label={tr('mail.composeCc')} hideLabel class="bt-mail-compose-grow">
              <Input size="sm" list={optionsId} value={view.cc} disabled={locked} placeholder={tr('mail.composeCc')} onInput={(e) => updateCompose(view.key, { cc: e.currentTarget.value })} />
            </Field>
          </div>
        ) : null}
        {view.showBcc ? (
          <div class="bt-mail-compose-line">
            <Field label={tr('mail.composeBcc')} hideLabel class="bt-mail-compose-grow">
              <Input size="sm" list={optionsId} value={view.bcc} disabled={locked} placeholder={tr('mail.composeBcc')} onInput={(e) => updateCompose(view.key, { bcc: e.currentTarget.value })} />
            </Field>
          </div>
        ) : null}
        <div class="bt-mail-compose-line">
          <Field label={tr('mail.composeSubject')} hideLabel class="bt-mail-compose-grow">
            <Input size="sm" value={view.subject} disabled={locked} placeholder={tr('mail.composeSubject')} onInput={(e) => updateCompose(view.key, { subject: e.currentTarget.value })} />
          </Field>
        </div>
        <datalist id={optionsId}>
          {written.map((address) => <option key={address} value={address} />)}
        </datalist>
        <Field label={tr('mail.composeText')} hideLabel>
          <RichEditor
            value={view.html}
            onChange={(html) => {
              // Once what is at the end is no longer the signature Battuta put there, the person
              // owns it: a later change of «Desde» leaves it as it is.
              const touched = view.signatureTouched || (!!view.signature && !html.endsWith(view.signature));
              updateCompose(view.key, { html, ...(touched !== view.signatureTouched ? { signatureTouched: touched } : {}) });
            }}
            label={tr('mail.composeText')}
            placeholder={tr('mail.composeText')}
            readOnly={locked}
            toolbar
            editorRef={richRef}
          />
        </Field>
        {view.quote ? (
          <div class="bt-mail-compose-quote">
            <Field inline label={tr('mail.replyQuote')} class="bt-mail-compose-quote-check">
              <Checkbox
                checked={view.quoteIncluded}
                disabled={locked}
                onChange={(e) => updateCompose(view.key, { quoteIncluded: e.currentTarget.checked })}
              />
            </Field>
            {view.quoteIncluded ? (
              <details
                class="bt-mail-compose-quote-fold"
                open={view.quoteOpen}
                onToggle={(e) => { if (latest.current.quoteOpen !== e.currentTarget.open) updateCompose(view.key, { quoteOpen: e.currentTarget.open }); }}
              >
                <summary class="ds-btn ds-btn--ghost ds-btn--sm ds-action-trigger" aria-label={tr('mail.composeQuoteTitle')} title={tr('mail.composeQuoteTitle')}>···</summary>
                <div class="bt-mail-rich-text" dangerouslySetInnerHTML={{ __html: view.quote }} />
              </details>
            ) : null}
          </div>
        ) : null}
        <AttachmentsBar
          account={view.account}
          files={view.files}
          limit={view.limit}
          text={outgoingText}
          locked={locked}
          onChange={(files, limit) => updateCompose(view.key, { files, limit })}
          onReady={(add) => { addFiles.current = add; }}
          pending={view.pendingFiles}
          onTaken={() => updateCompose(view.key, { pendingFiles: [] })}
        />
        {view.foreignRich && view.html === initialHtml.current ? (
          <p class="bt-mail-compose-warn" role="note" data-mail-draft="rich">
            <DesignIcon name="alert" size={15} />
            <span>{tr('mail.composeRichDraft')}</span>
          </p>
        ) : null}
        {view.previous ? (
          <p class="bt-mail-compose-warn" role="note" data-mail-previous={view.previous}>
            <DesignIcon name="alert" size={15} />
            <span>{tr(view.previous === 'sent' ? 'mail.replyPrevious' : 'mail.replyPreviousUnknown')}</span>
          </p>
        ) : null}
        {view.differs ? (
          <p class="bt-mail-compose-warn" role="note" data-mail-differs>
            <DesignIcon name="alert" size={15} />
            <span>{tr('mail.draftDiffers', { from: view.differs.from, to: view.differs.to })}</span>
          </p>
        ) : null}
        {view.unavailable ? (
          <p class="bt-mail-compose-warn" role="note" data-mail-draft={view.unavailable}>
            <DesignIcon name="alert" size={15} />
            <span>{tr(view.unavailable === 'stale' ? 'mail.draftStaleBody' : 'mail.draftUnknownBody')}</span>
          </p>
        ) : view.elsewhere ? (
          <p class="bt-mail-compose-warn" role="note" data-mail-draft="elsewhere">
            <DesignIcon name="alert" size={15} />
            <span>{tr('mail.draftElsewhere')}</span>
          </p>
        ) : null}
        {view.noFiles ? (
          <p class="bt-mail-compose-warn" role="note">
            <DesignIcon name="alert" size={15} />
            <span>{tr('mail.composeForwardNoFiles')}</span>
          </p>
        ) : null}
        {view.skipped.length ? (
          <p class="bt-mail-compose-warn" role="note">
            <DesignIcon name="alert" size={15} />
            <span>{tr('mail.composeForwardSkipped', { names: view.skipped.join(', ') })}</span>
          </p>
        ) : null}
        <ComposeAsk
          view={view}
          locked={locked}
          onNote={setNote}
          onNeedsModel={() => void saveNow()}
          onWritten={() => richRef.current?.focus()}
        />
        <p class={`bt-mail-compose-status${note || newer ? ' is-warn' : ''}`} role="status" data-mail-newer={newer ? '' : undefined}>{status}</p>
      </div>
    </Dialog>
  );
}
