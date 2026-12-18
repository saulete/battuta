import { useEffect, useState } from 'preact/hooks';
import type { MailAddress, MailDraftView } from '../../../../src/shared/mail.ts';
import { api } from '../../api.ts';
import { ColumnHead, IconButton, ListRow, StatusBadge } from '../../design/primitives.tsx';
import { rowTime } from '../../routines.ts';
import { appState, now, t } from '../../store.ts';
import { mailAccount, mailDraftsTick, mailRefresh, openMail } from '../../mail.ts';
import { openCompose } from './compose-store.ts';

/** The people of a draft, as the row says them: names when there are, addresses otherwise. */
const peopleOf = (all: readonly MailAddress[]): string =>
  all.map((one) => one.name && one.name !== one.address ? one.name : one.address).join(', ');

/** The addresses of a draft's people, as the window's fields take them: one address each, never a name. */
const addressesOf = (all: readonly MailAddress[]): string => all.map((one) => one.address).join(', ');

/**
 * Opens a draft to go on with it, in the window of redactar: every draft, a reply or a new message,
 * is written and sent there. «Borradores» and a routine's row in «Te toca» («Editar») open it the
 * same way, on the draft's own row of the account.
 */
export function openMailDraft(draft: MailDraftView): void {
  // A reply whose message is not here any more goes out as a new message with its text: without the
  // message there is no thread to answer.
  const kind = draft.kind === 'reply' && draft.message
    ? (draft.cc.length || draft.bcc.length ? 'reply-all' as const : 'reply' as const)
    : 'new' as const;
  openCompose({
    kind,
    account: draft.account,
    accountAddress: draft.accountAddress,
    from: draft.replyFrom,
    ...(kind !== 'new' ? { message: draft.message } : {}),
    // The fields take addresses: a name there would be refused as a wrong address before sending.
    to: addressesOf(draft.toAll),
    cc: addressesOf(draft.cc),
    bcc: addressesOf(draft.bcc),
    subject: draft.subject,
    ...(draft.html.trim() ? { html: draft.html } : { text: draft.text }),
    foreignRich: draft.by === 'account' && !!draft.html.trim(),
    files: draft.files,
    draftId: draft.id,
    saved: draft.saved === 'cleanup' ? 'saved' : draft.saved,
    savedAt: draft.savedAt,
    elsewhere: draft.elsewhere,
    ...(draft.state === 'stale' || draft.state === 'unknown' ? { unavailable: draft.state } : {}),
    focusText: draft.kind === 'reply',
  });
}

/**
 * «Borradores»: the drafts waiting in the account, one row each. A draft written in another program
 * with attachments or a Cco is opened as it is: its warning shows and it is sent from there, never
 * from Battuta.
 */
export function MailDraftsList({ onOpenFolders }: { onOpenFolders?: () => void }): preact.JSX.Element {
  const tr = t.value;
  const lang = appState.value?.lang ?? 'es';
  const [drafts, setDrafts] = useState<MailDraftView[] | null>(null);
  const [error, setError] = useState('');

  useEffect(() => {
    const stop = new AbortController();
    setError('');
    api.mail.drafts(stop.signal)
      .then((all) => {
        if (stop.signal.aborted) return;
        const account = mailAccount.value;
        setDrafts(all.filter((draft) => !account || draft.account === account).sort((a, b) => b.savedAt - a.savedAt));
      })
      .catch((e: unknown) => { if (!stop.signal.aborted) setError(e instanceof Error ? e.message : String(e)); });
    return () => stop.abort();
  }, [mailAccount.value, mailRefresh.value, mailDraftsTick.value]);

  const open = openMailDraft;

  const rows = (drafts ?? []).map((draft) => {
    const badge = draft.state === 'stale'
      ? <StatusBadge tone="amber">{tr('mail.draftStaleBadge')}</StatusBadge>
      : draft.state === 'unknown' ? <StatusBadge tone="amber">{tr('mail.draftUnknownBadge')}</StatusBadge> : null;
    const to = peopleOf(draft.toAll);
    const who = draft.byName && (draft.by === 'session' || draft.by === 'flow')
      ? tr(draft.by === 'flow' ? 'mail.draftByFlow' : 'mail.draftBySession', { name: draft.byName })
      : '';
    return (
      <ListRow
        key={draft.id}
        layout="line"
        title={draft.subject || tr('mail.noSubject')}
        badge={badge}
        subtitle={(
          <>
            {to ? `${tr('mail.draftTo')} ${to}` : tr('mail.composeNoRecipient')}
            {who ? ` · ${who}` : ''}
            {draft.saved === 'local' ? ` · ${tr('mail.composeLocal')}` : ''}
            {draft.elsewhere ? ` · ${tr('mail.draftElsewhere')}` : ''}
          </>
        )}
        meta={rowTime(lang, draft.savedAt, now.value)}
        onClick={() => open(draft)}
      />
    );
  });

  return (
    <div class="bt-mail-list bt-mail-drafts">
      {onOpenFolders ? (
        <div class="bt-mail-mobile-head">
          <IconButton icon="menu" label={tr('mail.folders')} onClick={onOpenFolders} />
          <h1 class="bt-mail-mobile-title">{tr('mail.folderDrafts')}</h1>
        </div>
      ) : null}
      <ColumnHead class="bt-mail-pagehead" title={tr('mail.folderDrafts')} count={drafts?.length ?? 0} />
      <div class="bt-mail-listbody">
        {error ? (
          <p class="ds-meta bt-mail-loading" role="alert">{tr('mail.loadError')} {error}</p>
        ) : drafts === null ? (
          <p class="ds-meta bt-mail-loading" role="status">{tr('mail.loading')}</p>
        ) : rows.length === 0 ? (
          <div class="bt-mail-state">
            <h2 class="bt-mail-state-title">{tr('mail.emptyDrafts')}</h2>
          </div>
        ) : (
          <div class="bt-mail-rows">{rows}</div>
        )}
      </div>
    </div>
  );
}
