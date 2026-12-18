import { t } from '../store.ts';
import { showToast } from '../toast.ts';
import { DesignIcon } from '../design/Icon.tsx';
import { IconButton } from '../design/primitives.tsx';

/**
 * Files attached to a message (spec 6), shared by the session's box and the box that starts one:
 * up to 10 files of 50 MB, added with the clip, by pasting or by dropping them on the box.
 */
const MAX_FILE = 50 * 1024 * 1024;
const MAX_FILES = 10;
function fits(f: File): boolean { return f.size <= MAX_FILE; }

/** The files so far plus the new ones, within the limits; says so when some are left out. */
export function addAttachments(current: File[], list: FileList | File[] | null): File[] {
  if (!list) return current;
  const all = [...current, ...Array.from(list)];
  const ok = all.filter(fits).slice(0, MAX_FILES);
  if (ok.length < all.length) showToast(t.value('session.attachLimit'));
  return ok;
}

/** The files pasted with the text, if any (a screenshot copied to the clipboard comes as one). */
export function pastedFiles(e: ClipboardEvent): File[] {
  const files = Array.from(e.clipboardData?.files ?? []);
  if (files.length) e.preventDefault();
  return files;
}

/** The message with the saved paths under it, for Claude to read them (Read takes images and PDFs). */
export function withAttachedPaths(text: string, paths: string[]): string {
  if (!paths.length) return text;
  return `${text}\n\n${t.value('session.attached')}\n${paths.map((p) => `- ${p}`).join('\n')}`;
}

/** The attached files as chips, each with its button to take it out, and the cap, said when it matters. */
export function AttachList({ files, onRemove }: { files: File[]; onRemove: (index: number) => void }) {
  const tr = t.value;
  if (!files.length) return null;
  return (
    <div class="attach-list">
      {files.map((f, i) => (
        <span key={`${f.name}-${i}`} class="attach-chip"><DesignIcon name="image" size={12} /><span class="ellipsis">{f.name}</span>
          <IconButton icon="close" size="sm" label={tr('session.attachRemove', { name: f.name })} onClick={() => onRemove(i)} />
        </span>
      ))}
      <span class="ds-meta attach-limit">{tr('session.attachLimit')}</span>
    </div>
  );
}
