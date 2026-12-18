import { computed, signal } from '@preact/signals';
import { api, ApiError } from './api.ts';
import { t } from './store.ts';
import { askConfirm } from './confirm.ts';
import { showToast } from './toast.ts';
import { lossLine, withLoss } from './restart-loss.ts';
import type { ReleaseAvailable, ReleaseUpdateView, ReleaseView } from '../../src/shared/api.ts';

/** Published versions: what the last look found, kept fresh by the server's events. */
export const release = signal<ReleaseView | null>(null);
export const loadRelease = () => api.releaseView().then((v) => { release.value = v; }, () => {});

/** Te toca's card for a newer version: what it offers, and how far an update under way is. */
export type ReleaseCard = ReleaseAvailable & { phase: ReleaseUpdateView['phase']; canUpdate: boolean };

/**
 * The card in Te toca › Para ver, or none: only where Battuta looks for versions (the app, a
 * container), with the look on, for a version newer than the one running that did not fail here and
 * that this person did not hide. Hidden wins over an update under way (Ajustes says that one).
 */
export function releaseCard(v: ReleaseView | null): ReleaseCard | null {
  const a = v?.available;
  if (!v?.mode || !v.enabled || !a) return null;
  if (v.dismissed === a.version || v.failedHere === a.version) return null;
  const phase = v.update?.phase ?? 'idle';
  return { ...a, phase, canUpdate: a.action === 'update' && !!v.update?.enabled && phase === 'idle' };
}

export const releaseCardNow = computed(() => releaseCard(release.value));

/** «Actualizar a la X», from Ajustes or Te toca: the same question, then the same request. */
export async function confirmUpdate(a: ReleaseAvailable): Promise<void> {
  const tr = t.value;
  // The update restarts Battuta; what waits for an answer is lost.
  const loss = await lossLine();
  askConfirm({
    title: tr('release.confirmTitle', { version: a.version }),
    body: withLoss(tr('release.confirmBody', { version: a.version }), loss),
    action: tr('release.update'),
    onYes: async () => {
      try { release.value = await api.applyRelease(a.version); } catch (e) {
        showToast(tr('release.applyFailed', { detail: e instanceof ApiError ? e.message : '' }));
      }
    },
  });
}

/** «Ocultar»: this version leaves Te toca for this person; a newer one comes back. */
export async function dismissRelease(version: string): Promise<void> {
  try { release.value = await api.dismissRelease(version); } catch (e) {
    showToast(t.value('files.failed', { detail: e instanceof ApiError ? e.message : '' }));
  }
}

/** The notes in the page's language, or the other one when that is empty. */
export const notesIn = (notes: ReleaseAvailable['notes'], lang: string): string =>
  (lang === 'en' ? notes.en || notes.es : notes.es || notes.en).trim();
