import { useEffect } from 'preact/hooks';
import type { SessionSummary } from '../../../../src/shared/api.ts';
import { api } from '../../api.ts';
import { overlayOpen } from '../../overlay.ts';
import { isPinKey, togglePin } from '../../pins.ts';
import { isBusy } from '../../sessions.ts';
import { t } from '../../store.ts';
import { showToast } from '../../toast.ts';

/** The session screen's keys while no overlay is open: the pin key pins it, Escape stops a busy turn. */
export function useSessionKeys(s: SessionSummary | undefined): void {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!s || !isPinKey(e) || overlayOpen()) return;
      e.preventDefault();
      togglePin(s);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [s?.id, s?.status, s?.name]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented || !s || !isBusy(s)) return;
      if (overlayOpen()) return;
      e.preventDefault();
      void api.interrupt(s.id).then(() => showToast(t.value('session.stopped')), () => {});
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [s?.id, s?.state]);
}
