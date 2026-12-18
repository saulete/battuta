import { appState, t } from '../store.ts';
import { api } from '../api.ts';
import { showToast } from '../toast.ts';

/** True when running on macOS where Command shortcuts use ⌘. */
export const isMac = (): boolean =>
  typeof navigator !== 'undefined' && navigator.platform.startsWith('Mac');

/** Interrupts a running session turn and surfaces any failure toast. */
export async function interruptTurn(sessionId: string): Promise<void> {
  try {
    await api.interrupt(sessionId);
  } catch {
    showToast(t.value('files.failed', { detail: '' }));
  }
}

/** Stops one background task inside a session and surfaces any failure toast. */
export async function stopSessionTask(sessionId: string, taskId: string): Promise<void> {
  try {
    await api.stopTask(sessionId, taskId);
  } catch {
    showToast(t.value('files.failed', { detail: '' }));
  }
}

/** Computes a rounded integer percentage from a usage limit utilization ratio/percent. */
export const limitPercent = (utilization: number | null | undefined): number | null =>
  utilization == null ? null : Math.round(utilization * (utilization <= 1 ? 100 : 1));

/** Repository guide documentation URL. */
export const guideUrl = (): string =>
  `${(appState.value?.source ?? 'https://github.com/saulete/battuta').replace(/\/+$/, '')}/blob/main/docs/guide.md`;
