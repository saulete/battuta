import { useEffect, useState } from 'preact/hooks';
import type { Key } from '../../../../src/shared/i18n/t.ts';
import type { MailMessageView } from '../../../../src/shared/mail.ts';
import { api, ApiError } from '../../api.ts';
import { BannerBar, Button, ProjectAvatar, TypeLabel } from '../../design/primitives.tsx';
import { rowTime } from '../../routines.ts';
import { appState, now, t } from '../../store.ts';
import { MailAttachmentCard } from './attachment-card.tsx';
import { MailBodyFrame } from './body-frame.tsx';

/** Who a sent message went to, or who wrote it, in one line. */
const addressesOf = (list: MailMessageView['to']): string =>
  list.map((a) => (a.name && a.name !== a.address ? `${a.name} <${a.address}>` : a.address)).join(', ');

/** One message of a thread: its safe body, the hidden remote images, its attachments and its reply. */
export function MailMessage({ message, show, onShow, actions, highlight, onLeave, me }: {
  message: MailMessageView;
  show: boolean;
  onShow: () => void;
  actions?: preact.JSX.Element | null;
  highlight?: boolean;
  onLeave?: () => void;
  /** The account's own address: what was sent to it is said as «para mí». */
  me?: string;
}): preact.JSX.Element {
  const tr = t.value;
  const lang = appState.value?.lang ?? 'es';
  const remote = message.hasRemote;
  const to = addressesOf(message.to);
  const mine = me ? me.toLowerCase() : '';
  const others = message.to.filter((a) => !mine || a.address.toLowerCase() !== mine);
  const othersText = addressesOf(others);
  const sender = message.sent ? message.sentByName || message.fromName || message.from : message.fromName || message.from;
  const toLine = message.sent
    ? (to ? tr('mail.toSent', { to }) : tr('mail.toMe'))
    : othersText
      ? tr(me ? 'mail.toMeWith' : 'mail.toLine', { to: othersText })
      : tr('mail.toMe');
  const [src, setSrc] = useState('');
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (!message.hasHtml) { setSrc(''); setFailed(false); return; }
    const stop = new AbortController();
    setSrc('');
    setFailed(false);
    api.mail.bodyToken(message.id, show, stop.signal)
      .then(({ url }) => { if (!stop.signal.aborted) setSrc(url); })
      .catch(() => { if (!stop.signal.aborted) setFailed(true); });
    return () => stop.abort();
  }, [message.id, message.hasHtml, show, attempt]);
  return (
    <section
      id={`mail-message-${message.id}`}
      class={`bt-mail-message${highlight ? ' is-reply' : ''}`}
      aria-label={message.subject || tr('mail.noSubject')}
      tabIndex={-1}
      onBlur={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) onLeave?.(); }}
    >
      <div class="bt-mail-message-head">
        <ProjectAvatar name={sender} size="md" />
        <span class="bt-mail-message-who">
          <span class="bt-mail-message-name">
            {sender}
            {message.sent ? <TypeLabel tone="muted">{tr('mail.sentMark')}</TypeLabel> : <span class="ds-meta">{message.from}</span>}
          </span>
          <span class="bt-mail-message-to ds-meta">{toLine}</span>
        </span>
        <span class="bt-mail-message-time ds-meta">{rowTime(lang, message.receivedAt, now.value)}</span>
      </div>
      {remote && !show ? (
        <BannerBar tone="neutral" icon="info" action={<Button size="sm" onClick={onShow}>{tr('mail.showImages')}</Button>}>
          <strong>{tr('mail.remoteImages')}</strong> <span>{tr('mail.remoteImagesBody')}</span>
        </BannerBar>
      ) : null}
      {message.hasHtml ? (
        failed ? (
          <p class="ds-meta bt-mail-body-failed" role="status">
            {tr('mail.bodyFailed')} <Button size="sm" onClick={() => setAttempt((n) => n + 1)}>{tr('mail.retry')}</Button>
          </p>
        ) : src ? (
          <MailBodyFrame src={src} title={message.subject || tr('mail.noSubject')} show={show} />
        ) : (
          <p class="ds-meta bt-mail-body-loading" role="status">{tr('mail.bodyLoading')}</p>
        )
      ) : (
        <pre class="bt-mail-text ds-prose">{message.text || tr('mail.noBody')}</pre>
      )}
      {message.attachments.length ? (
        <ul class="bt-mail-attachments" aria-label={tr(message.attachments.length === 1 ? 'mail.attachments' : 'mail.attachmentsPlural', { n: message.attachments.length })}>
          {message.attachments.map((a, i) => <MailAttachmentCard key={i} messageId={message.id} index={i} attachment={a} />)}
        </ul>
      ) : null}
      {actions}
    </section>
  );
}

/** What to say for a failed decision: the server's own code, never the HTTP status alone. */
export function draftErrorKey(e: unknown, action: 'send' | 'take' | 'ignore'): Key {
  if (action !== 'send') return 'mail.draftActionFailed';
  const code = e instanceof ApiError && e.body && typeof e.body === 'object' ? (e.body as { error?: unknown }).error : undefined;
  switch (code) {
    case 'stale': return 'mail.draftStaleFailed';
    case 'not-pending': return 'mail.draftDecided';
    case 'needs-approval':
    case 'denied': return 'mail.draftDenied';
    case 'smtp': return 'mail.draftSmtpFailed';
    case 'unknown': return 'mail.draftUnknownFailed';
    case 'not-found': return 'mail.draftGone';
    case 'no-store': return 'mail.draftNoStore';
    default: return 'mail.draftSendFailed';
  }
}
