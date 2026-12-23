import { useRef } from 'preact/hooks';
import type { VNode } from 'preact';
import { api, ApiError } from '../../api.ts';
import { confirmed } from '../../confirm.ts';
import { fileFailed } from '../../fail-text.ts';
import { t } from '../../store.ts';
import { showToast } from '../../toast.ts';

const isTaken = (e: unknown) => e instanceof ApiError && e.status === 409 && e.message === 'exists';

/** The path as the disk spells it: a difference of case alone is still the same file. */
const samePath = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

/**
 * «Subir aquí»: `files` go into `dir` (the root when empty), one by one. A file that is already
 * there is never written over without asking; then it goes through «Reemplazar», with the version
 * it has on disk as the check, so a change made meanwhile is a conflict and never a loss.
 *
 * What is there is read before the question, never after: a link whose target has another path is
 * refused (replacing through it would write somewhere the dialog did not name), and the tag that
 * the question was asked about is the one «Reemplazar» checks. `onChanged` gets how many were left there.
 */
export async function uploadInto(kind: string, id: string, dir: string, files: FileList | null, onChanged: (saved: number) => void): Promise<void> {
  if (!files?.length) return;
  let saved = 0;
  for (const file of Array.from(files)) {
    const path = dir ? `${dir}/${file.name}` : file.name;
    try {
      await api.panel.upload(kind, id, path, file);
      saved++;
      continue;
    } catch (e) {
      if (!isTaken(e)) { showToast(fileFailed(e)); continue; }
    }
    let there: Awaited<ReturnType<typeof api.panel.read>>;
    try {
      there = await api.panel.read(kind, id, path);
    } catch (e) { showToast(fileFailed(e)); continue; }
    if (!samePath(there.path, path)) {
      showToast(t.value('files.uploadLink', { name: path, path: there.path }));
      continue;
    }
    const replace = await confirmed({
      title: t.value('files.uploadExistsTitle', { name: file.name }),
      body: t.value('files.uploadExistsBody'),
      action: t.value('files.replace'),
    });
    if (!replace) continue;
    try {
      const r = await api.panel.replace(kind, id, there.path, file, there.etag);
      showToast('conflict' in r ? t.value('files.uploadChanged', { name: file.name }) : t.value('files.replaced', { path }));
      if (!('conflict' in r)) saved++;
    } catch (e) { showToast(fileFailed(e)); }
  }
  onChanged(saved);
}

/**
 * The one file picker of «Subir aquí»: it remembers which folder asked for it, so the phone's
 * selector and the keyboard's Enter on the button open it for that folder and no other.
 */
export function useUpload(kind: string, id: string, onChanged: (saved: number) => void): {
  /** Opens the picker for `dir` (the root when empty). */
  pick(dir: string): void;
  /** A drop on `dir`: the same upload, with no picker (a shortcut, never the only way). */
  drop(dir: string, files: FileList | null): void;
  input: VNode;
} {
  const dir = useRef('');
  const input = useRef<HTMLInputElement>(null);
  const pick = (where: string) => { dir.current = where; input.current?.click(); };
  const drop = (where: string, files: FileList | null) => { void uploadInto(kind, id, where, files, onChanged); };
  const inputEl = (
    <input ref={input} type="file" multiple hidden onChange={(e) => {
      const el = e.target as HTMLInputElement;
      void uploadInto(kind, id, dir.current, el.files, onChanged);
      el.value = '';
    }} />
  );
  return { pick, drop, input: inputEl };
}
