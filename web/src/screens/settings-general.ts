import { useEffect, useState } from 'preact/hooks';
import { api } from '../api.ts';
import { leaveGuard, t } from '../store.ts';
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

/** The forms with something not saved, on one page: the guard is there while there is any. */
const unsaved = new Set<object>();

/** A form with something not saved: leaving its page, or the browser's tab, asks first. */
export function useUnsaved(dirty: boolean): void {
  const tr = t.value;
  useEffect(() => {
    if (!dirty) return;
    const me = {};
    unsaved.add(me);
    leaveGuard.current = () => window.confirm(tr('settings.leaveUnsaved'));
    const unload = (e: BeforeUnloadEvent) => { e.preventDefault(); };
    window.addEventListener('beforeunload', unload);
    return () => { window.removeEventListener('beforeunload', unload); unsaved.delete(me); if (!unsaved.size) leaveGuard.current = null; };
  }, [dirty]);
}
