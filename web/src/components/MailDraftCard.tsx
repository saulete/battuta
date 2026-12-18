import { useId } from 'preact/hooks';
import type { JSX } from 'preact';
import type { MailDraftView } from '../../../src/shared/mail.ts';
import { DesignIcon } from '../design/Icon.tsx';
import { Button } from '../design/primitives.tsx';
import { t } from '../store.ts';

/**
 * The draft of the thread: the person sends it, or edits it. An automatic one can also be answered
 * by the person themselves or ignored; one written elsewhere with attachments or a Bcc is sent from there.
 */
export function MailDraftCard({ draft, action, alias, onDecide, onEdit }: {
  draft: MailDraftView;
  action: 'send' | 'take' | 'ignore' | null;
  /** The alias the server refused to send from, when it did: the card offers the main address. */
  alias: string | null;
  onDecide: (action: 'send' | 'take' | 'ignore', main?: boolean) => void;
  onEdit: () => void;
}): JSX.Element {
  const tr = t.value;
  const title = useId();
  const stale = draft.state === 'stale';
  const unknown = draft.state === 'unknown';
  const auto = draft.by === 'auto';
  // A draft written elsewhere with attachments or a Bcc is not sent from here: it would go without them.
  const to = draft.elsewhere ? null : draft.to;
  const from = draft.from?.address ?? '';
  const toText = to ? (to.name && to.name !== to.address ? `${to.name} <${to.address}>` : to.address) : '';
  return (
    <section class={`bt-mail-draft${stale ? ' is-stale' : ''}${unknown ? ' is-unknown' : ''}`} aria-labelledby={title}>
      <div class="bt-mail-draft-head">
        <h3 id={title}>{tr(stale ? 'mail.draftStaleTitle' : unknown ? 'mail.draftUnknownTitle' : 'mail.draftTitle')}</h3>
        <span class={`bt-mail-draft-badge${stale ? ' is-stale' : ''}${unknown ? ' is-unknown' : ''}`}>
          {tr(stale ? 'mail.draftStaleBadge' : unknown ? 'mail.draftUnknownBadge' : 'mail.draftWaiting')}
        </span>
      </div>
      {draft.byName && (draft.by === 'session' || draft.by === 'flow')
        ? <p class="bt-mail-draft-from" data-mail-draft-by={draft.by}>{tr(draft.by === 'flow' ? 'mail.draftByFlow' : 'mail.draftBySession', { name: draft.byName })}</p>
        : null}
      <p class="bt-mail-draft-from">{tr('mail.draftFrom')} <strong>{draft.replyFrom}</strong></p>
      {to ? <p class="bt-mail-draft-to">{tr('mail.draftTo')} <strong>{toText}</strong></p> : null}
      {draft.replyToDiffers && to ? (
        <div class="bt-mail-draft-warn" role="note">
          <DesignIcon name="alert" size={15} />
          <span>{tr('mail.draftDiffers', { from, to: to.address })}</span>
        </div>
      ) : null}
      {alias ? (
        <div class="bt-mail-draft-warn" role="note" data-mail-alias="refused">
          <DesignIcon name="alert" size={15} />
          <span>{tr('mail.aliasRefused', { from: alias })}</span>
        </div>
      ) : null}
      {draft.elsewhere ? (
        <div class="bt-mail-draft-warn" role="note" data-mail-draft="elsewhere">
          <DesignIcon name="alert" size={15} />
          <span>{tr('mail.draftElsewhere')}</span>
        </div>
      ) : null}
      <p class="bt-mail-draft-text">{draft.text}</p>
      {stale ? <p class="bt-mail-draft-body">{tr('mail.draftStaleBody')}</p> : null}
      {unknown ? <p class="bt-mail-draft-body">{tr('mail.draftUnknownBody')}</p> : null}
      <p class={`bt-mail-draft-status${alias && action !== 'send' ? ' visually-hidden' : ''}`} role="status">{action === 'send' ? tr('mail.draftSending') : alias ? tr('mail.aliasRefused', { from: alias }) : ''}</p>
      {unknown ? null : (
        <div class="bt-mail-draft-actions">
          {alias ? (
            <>
              <Button variant="primary" disabled={action !== null || !to} onClick={() => onDecide('send', true)}>{tr('mail.sendWithMain', { address: draft.accountAddress })}</Button>
              <Button disabled={action !== null || !to} onClick={onEdit}>{tr('mail.draftEdit')}</Button>
              {auto ? <Button disabled={action !== null} onClick={() => onDecide('take')}>{tr('mail.draftTake')}</Button> : null}
              {auto ? <Button disabled={action !== null} onClick={() => onDecide('ignore')}>{tr('mail.draftIgnore')}</Button> : null}
            </>
          ) : (
            <>
              {stale || draft.elsewhere ? null : <Button variant="primary" disabled={action !== null || !to} onClick={() => onDecide('send')}>{tr('mail.draftSend')}</Button>}
              {stale || draft.elsewhere ? null : <Button disabled={action !== null || !to} onClick={onEdit}>{tr('mail.draftEdit')}</Button>}
              {auto ? <Button disabled={action !== null} onClick={() => onDecide('take')}>{tr('mail.draftTake')}</Button> : null}
              {auto ? <Button disabled={action !== null} onClick={() => onDecide('ignore')}>{tr('mail.draftIgnore')}</Button> : null}
            </>
          )}
        </div>
      )}
      {stale || unknown ? null : <p class="bt-mail-draft-hint">{tr(auto ? 'mail.draftHint' : 'mail.draftHintOwn')}</p>}
    </section>
  );
}
