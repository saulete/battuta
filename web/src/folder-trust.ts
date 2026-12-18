import { signal } from '@preact/signals';
import { api, ApiError } from './api.ts';
import { showToast } from './toast.ts';
import { t } from './store.ts';
import type { FolderTrustView } from '../../src/shared/api.ts';

/**
 * Folder trust: a new session in a folder whose settings run something is not opened until
 * its person answers. The server says so with a 409 `folder-trust` and what the folder brings; this
 * asks, keeps the answer and launches again.
 */

export type TrustAnswer = 'trust' | 'without' | null;
/** `launch`: before a new session; `review`: from a session's notice (it runs already). */
export const folderTrustAsk = signal<{ view: FolderTrustView; mode: 'launch' | 'review'; resolve: (a: TrustAnswer) => void } | null>(null);

/** Opens the dialog (one at a time: a second question answers the first with «Cancelar»). */
export function askFolderTrust(view: FolderTrustView, mode: 'launch' | 'review' = 'launch'): Promise<TrustAnswer> {
  folderTrustAsk.peek()?.resolve(null);
  return new Promise((resolve) => { folderTrustAsk.value = { view, mode, resolve: (a) => { folderTrustAsk.value = null; resolve(a); } }; });
}

/** What the folder brings, when a launch was refused for it. */
export const trustNeeded = (e: unknown): FolderTrustView | null => {
  const b = e instanceof ApiError && e.status === 409 ? e.body as { error?: string; trust?: FolderTrustView } | null : null;
  return b && (b.error === 'folder-trust' || b.error === 'folder-changed') && b.trust ? b.trust : null;
};

/**
 * Runs a launch; when the folder needs trust, asks and runs it again with the answer. Null when the
 * person cancels. Settings that change while the dialog is open are shown again, never trusted unseen.
 */
export async function launchWithTrust<T>(run: (choice?: 'without') => Promise<T>): Promise<T | null> {
  let view: FolderTrustView | null;
  try { return await run(); } catch (e) { view = trustNeeded(e); if (!view) throw e; }
  for (;;) {
    const answer = await askFolderTrust(view);
    if (!answer) return null;
    try {
      if (answer === 'trust') await api.folderTrust.decide(view.folder, true, view.files.map((f) => f.hash));
      return await run(answer === 'without' ? 'without' : undefined);
    } catch (e) {
      const again = trustNeeded(e);
      if (!again) throw e;
      showToast(t.value('folderTrust.changed'));
      view = again;
    }
  }
}

/** «Revisar» from a session's notice or Ajustes: the same dialog; the answer counts from its next start. */
export async function reviewFolder(cwd: string): Promise<void> {
  let view = await api.folderTrust.view(cwd).catch(() => null);
  for (let tries = 0; view && !view.trusted && tries < 3; tries++) {
    const answer = await askFolderTrust(view, 'review');
    if (!answer) return;
    try {
      await api.folderTrust.decide(view.folder, answer === 'trust', view.files.map((f) => f.hash));
      return;
    } catch (e) {
      const again = trustNeeded(e);
      if (!again) { showToast(t.value('folderTrust.failed')); return; }
      showToast(t.value('folderTrust.changed'));
      view = again;
    }
  }
}
