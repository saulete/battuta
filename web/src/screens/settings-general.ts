import { useEffect, useState } from 'preact/hooks';
import { api } from '../api.ts';
import { t } from '../store.ts';
import { showToast } from '../toast.ts';
import type { General } from './Status.tsx';

export type GeneralChange = Partial<Pick<General, 'language' | 'theme' | 'cloneDir' | 'coordinatorCap' | 'allowPrivateNetworks' | 'flowsPrivateNetworks'>>;
/** `onError`: true when the caller shows it in its own field; otherwise the usual notice comes up. */
export type SaveGeneral = (change: GeneralChange, onError?: (e: unknown) => boolean) => (Promise<void>);

export const failed = (): void => { showToast(t.value('files.failed', { detail: '' })); };

export function useGeneral(): [General | null, SaveGeneral] {
  const tr = t.value;
  const [g, setG] = useState<General | null>(null);
  useEffect(() => { void api.general().then(setG, () => {}); }, []);
  const save = async (change: GeneralChange, onError?: (e: unknown) => boolean) => {
    if (!g) return;
    try { await api.saveGeneral(change); setG({ ...g, ...change }); showToast(tr('status.saved')); } catch (e) { if (!onError?.(e)) failed(); }
  };
  return [g, save];
}
