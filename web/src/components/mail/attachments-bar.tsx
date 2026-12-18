import { useEffect, useRef, useState } from 'preact/hooks';
import type { Key } from '../../../../src/shared/i18n/t.ts';
import { MAIL_DEFAULT_MESSAGE_BYTES, type MailAttachmentRef } from '../../../../src/shared/mail-attachments.ts';
import { api, ApiError } from '../../api.ts';
import { Button, FilterChip } from '../../design/primitives.tsx';
import { appState, t } from '../../store.ts';
import { attachmentsBytes, bytesOf, formatBytes } from './composer-body.ts';

/**
 * The files of a message, in the compose window: «📎 Adjuntar», each file as a chip with its size and
 * its ×, and the cap of the account in view. The upload goes file by file, so a refusal can name the
 * one that did not fit; the page checks the encoded message before it starts and the server checks
 * again. A drop on the window lands here through `onReady`.
 */
export interface AttachmentsBarProps {
  account: string;
  files: MailAttachmentRef[];
  /** The account's message cap; null until an upload says it. */
  limit: number | null;
  text: string;
  locked: boolean;
  onChange: (files: MailAttachmentRef[], limit: number | null) => void;
  /** Gives the window one function to hand it the files of a drop or a paste. */
  onReady?: (add: (list: FileList | File[] | null) => void) => void;
  /** Files that arrive with the window (a drop on the reply editor): they are uploaded on mount. */
  pending?: File[];
  /** The window took what it came with: the store clears it, so folding and unfolding do not repeat it. */
  onTaken?: () => void;
}

export function AttachmentsBar({ account, files, limit, text, locked, onChange, onReady, pending, onTaken }: AttachmentsBarProps): preact.JSX.Element {
  const tr = t.value;
  const lang = appState.value?.lang ?? 'es';
  const input = useRef<HTMLInputElement>(null);
  const busy = useRef(false);
  const [uploading, setUploading] = useState(false);
  const [problem, setProblem] = useState<{ key: Key; values?: Record<string, string | number> } | null>(null);
  // The latest of what the window holds: an upload started before a key press measures the text now.
  const latest = useRef({ files, limit, text, locked });
  latest.current = { files, limit, text, locked };

  const add = async (list: FileList | File[] | null): Promise<void> => {
    const chosen = list ? Array.from(list) : [];
    if (!chosen.length || busy.current || latest.current.locked) return;
    busy.current = true;
    setUploading(true);
    setProblem(null);
    try {
      for (const file of chosen) {
        const cap = latest.current.limit ?? MAIL_DEFAULT_MESSAGE_BYTES;
        const size = file.size;
        if (attachmentsBytes([...latest.current.files, { size }], bytesOf(latest.current.text)) > cap) {
          setProblem({ key: 'mail.composeFileTooBig', values: { limit: formatBytes(cap, lang) } });
          break;
        }
        try {
          const saved = await api.mail.attachFile(account, file);
          const files = [...latest.current.files, saved.attachment];
          latest.current = { ...latest.current, files, limit: saved.limit };
          onChange(files, saved.limit);
        } catch (e) {
          const body = e instanceof ApiError && e.body && typeof e.body === 'object' ? e.body as { limit?: unknown } : null;
          if (e instanceof ApiError && e.status === 413 && typeof body?.limit === 'number') {
            setProblem({ key: 'mail.composeFileTooBig', values: { limit: formatBytes(body.limit, lang) } });
          } else {
            setProblem({ key: 'mail.composeAttachFailed', values: { name: file.name || 'adjunto' } });
          }
          break;
        }
      }
    } finally {
      busy.current = false;
      setUploading(false);
    }
  };

  // The window's drop and paste hand their files here; the function reads `latest`, so it is current.
  useEffect(() => { onReady?.((list) => { void add(list); }); });

  // What came with the window (a drop on the reply editor), once: then the store forgets it.
  useEffect(() => {
    if (pending?.length) { void add(pending); onTaken?.(); }
  }, []);

  return (
    <div class="bt-mail-attach">
      <div class="bt-mail-attach-head">
        <Button
          size="sm"
          variant="ghost"
          icon="paperclip"
          disabled={locked || uploading}
          ariaBusy={uploading}
          onClick={() => input.current?.click()}
        >
          {tr('mail.composeAttach')}
        </Button>
        <span class="ds-meta">{tr('mail.composeAttachHint', { limit: formatBytes(limit ?? MAIL_DEFAULT_MESSAGE_BYTES, lang) })}</span>
        {uploading ? <span class="ds-meta" role="status">{tr('mail.composeAttaching')}</span> : null}
        <input
          ref={input}
          type="file"
          multiple
          class="bt-mail-attach-input"
          aria-hidden="true"
          tabIndex={-1}
          onChange={(e) => {
            const chosen = e.currentTarget.files;
            e.currentTarget.value = '';
            void add(chosen);
          }}
        />
      </div>
      {files.length ? (
        <div class="bt-mail-attach-files">
          {files.map((file) => (
            <FilterChip
              key={file.id}
              label={`${file.name} · ${formatBytes(file.size, lang)}`}
              removeLabel={tr('mail.composeAttachRemove', { name: file.name })}
              onRemove={() => { if (!locked && !uploading) onChange(files.filter((one) => one.id !== file.id), limit); }}
            />
          ))}
        </div>
      ) : null}
      {problem ? <p class="ds-field-help ds-field-help--error" role="alert">{tr(problem.key, problem.values)}</p> : null}
    </div>
  );
}
