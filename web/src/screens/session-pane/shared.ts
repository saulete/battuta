import type { Key } from '../../../../src/shared/i18n/t.ts';
import type { SessionSummary } from '../../../../src/shared/api.ts';
import { api, ApiError } from '../../api.ts';
import { t } from '../../store.ts';
import { showToast } from '../../toast.ts';
import { PARENT_WHY } from './head.tsx';

export type MenuView = 'main' | 'reply-to' | 'coordinate' | 'git';

export const noRemote = new Set<string>();
export const watchedEnd = new Map<string, number>();
export const openedStopped = new Map<string, boolean>();
export const termOpen = new Set<string>();
export async function remote(s: SessionSummary, on: boolean): Promise<void> {
  const tr = t.value;
  try {
    const r = await api.remote(s.id, on);
    if (on && !r.url) {
      noRemote.add(s.id);
      showToast(tr('remote.unavailable'));
    }
  } catch {
    showToast(tr('remote.failed'));
  }
}

export async function setParent(
  answering: SessionSummary,
  coordinator: SessionSummary | null,
  fromCoordinator = false,
): Promise<void> {
  const tr = t.value;
  try {
    await api.setParent(answering.id, coordinator?.id ?? null);
    showToast(
      !coordinator
        ? tr('life.stopReplyingDone')
        : fromCoordinator
          ? tr('life.coordinateDone', { name: answering.name })
          : tr('life.replyToDone', { name: coordinator.name }),
    );
  } catch (e) {
    const code = e instanceof ApiError ? e.message : '';
    const detail =
      code === 'cycle'
        ? tr('life.parentCycle')
        : PARENT_WHY.has(code)
          ? tr(`life.parentWhy.${code}` as Key)
          : e instanceof Error
            ? e.message
            : '';
    showToast(tr('life.parentFailed', { detail }));
  }
}
