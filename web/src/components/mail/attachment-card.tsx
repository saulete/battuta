import { useState } from 'preact/hooks';
import type { MailAttachment } from '../../../../src/shared/mail.ts';
import { api } from '../../api.ts';
import { DeliverableCard, IconButton, TypeLabel } from '../../design/primitives.tsx';
import { MediaView, mediaKindOf, saveAs } from '../../panels/FileViews.tsx';
import { t } from '../../store.ts';
import { showToast } from '../../toast.ts';

/** The short kind of a file, for its card: PDF, XLSX, or the MIME's subtype. */
function fileKind(a: MailAttachment): string {
  const name = a.safeName ?? a.filename ?? '';
  const ext = /\.([a-z0-9]{1,5})$/i.exec(name)?.[1];
  return (ext ?? a.mimeType.split('/')[1] ?? '?').toUpperCase();
}

/**
 * What Battuta can show of a file inside the reader: a picture, or a PDF where the browser has its
 * own viewer (a phone without one downloads it instead of drawing an empty frame).
 */
export function viewableKind(a: MailAttachment, pdfViewer: boolean): 'pdf' | 'image' | null {
  const byName = mediaKindOf(a.safeName ?? a.filename ?? '');
  const kind = a.mimeType === 'application/pdf' ? 'pdf' : a.mimeType.startsWith('image/') ? 'image' : byName;
  if (kind === 'pdf') return pdfViewer ? 'pdf' : null;
  return kind === 'image' ? 'image' : null;
}

/**
 * One file of a message that arrived. Pressing it shows a picture or a PDF under the card, and
 * downloads any other kind; the arrow downloads it always. The bytes come with the page's session
 * and are shown from a blob: as the kind the page decided: a PDF only as a PDF, a picture only in an
 * <img>, so a sender's type never makes it a page.
 */
export function MailAttachmentCard({ messageId, index, attachment: a }: { messageId: string; index: number; attachment: MailAttachment }): preact.JSX.Element {
  const tr = t.value;
  const name = a.safeName ?? a.filename ?? a.mimeType;
  // The same fallback as the server's: a MIME type is no file name.
  const saveName = a.safeName ?? a.filename ?? 'adjunto';
  const kind = viewableKind(a, typeof navigator !== 'undefined' && navigator.pdfViewerEnabled === true);
  const [shown, setShown] = useState(false);
  const [busy, setBusy] = useState(false);
  const download = async (): Promise<void> => {
    if (busy) return;
    setBusy(true);
    try { saveAs(await api.mail.receivedAttachment(messageId, index), saveName); }
    catch { showToast(tr('mail.attachmentFailed', { name }), undefined, { alert: true }); }
    finally { setBusy(false); }
  };
  const load = async (signal: AbortSignal): Promise<Blob> => {
    const blob = await api.mail.receivedAttachment(messageId, index, signal);
    return new Blob([blob], { type: kind === 'pdf' ? 'application/pdf' : a.mimeType.startsWith('image/') ? a.mimeType : /\.svg$/i.test(name) ? 'image/svg+xml' : 'application/octet-stream' });
  };
  return (
    <li class={shown ? 'is-open' : undefined}>
      <DeliverableCard
        icon="file"
        title={name}
        subtitle={`${Math.max(1, Math.round(a.size / 1024))} KB`}
        badge={<TypeLabel tone="muted">{fileKind(a)}</TypeLabel>}
        onOpen={() => { if (kind) setShown((v) => !v); else void download(); }}
        actions={<IconButton icon="download" size="sm" label={tr('mail.attachmentDownload', { name })} disabled={busy} onClick={() => void download()} />}
      >
        {shown && kind ? <div class="bt-mail-attachment-view"><MediaView kind={kind} name={name} version={`${messageId}:${index}`} load={load} /></div> : null}
      </DeliverableCard>
    </li>
  );
}
