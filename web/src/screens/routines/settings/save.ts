import { useCallback, useEffect, useRef } from 'preact/hooks';
import { api, ApiError } from '../../../api.ts';
import { showToast } from '../../../toast.ts';
import { loadRoutines } from '../../../routines.ts';
import { t } from '../../../store.ts';
import { refusal, moduleOf } from '../../../builder/refusal.ts';
import type { RoutineView } from '../../../../../src/shared/api.ts';

/** The fields a person may change here, as the server takes them. */
export type RoutineChange = Parameters<typeof api.updateRoutine>[1];

export interface SaveResult {
  ok: boolean;
  /** The server refused it because the routine changed meanwhile (409 `changed`). */
  changed?: boolean;
}

/** `keepalive`: the page is going away and the save has to outlive it (pagehide). */
export interface SaveOptions { keepalive?: boolean }

/**
 * Saves one field of a routine by hand and offers «Deshacer» (the shape of `automate-edit.tsx`):
 * only the keys of the change, and the version the page read, so a change made meanwhile in another
 * tab is never written over. Saves go one after another: the second takes the version the first left.
 * A refusal says why and the field is left as the server has it.
 */
export function useRoutineSave(r: RoutineView): (change: RoutineChange, before: RoutineChange, o?: SaveOptions) => Promise<SaveResult> {
  const rev = useRef(r.rev ?? 0);
  const chain = useRef<Promise<void>>(Promise.resolve());
  useEffect(() => {
    // A live event may carry an older version than one a save just left: the ref never goes back.
    rev.current = Math.max(rev.current, r.rev ?? 0);
  }, [r.rev]);

  const enqueue = <T,>(work: () => Promise<T>): Promise<T> => {
    const run = chain.current.then(work, work);
    chain.current = run.then(() => undefined, () => undefined);
    return run;
  };

  const detailOf = (e: unknown): string => (e instanceof Error ? e.message : '');
  const takeServerRev = (e: unknown): void => {
    if (!(e instanceof ApiError) || e.status !== 409 || e.message !== 'changed') return;
    const body = e.body as { routine?: RoutineView } | null;
    const next = body?.routine?.rev;
    if (typeof next === 'number') rev.current = Math.max(rev.current, next);
    // The list is read again so the fields show what the server has after a change made elsewhere.
    void loadRoutines().catch(() => {});
  };

  const undo = async (before: RoutineChange): Promise<void> => {
    const tr = t.value;
    try {
      const out = await api.updateRoutine(r.id, { ...before, rev: rev.current });
      if (out && typeof out === 'object' && 'rev' in out) rev.current = Math.max(rev.current, out.rev);
      void loadRoutines().catch(() => {});
      showToast(tr('routines.settings.undone'));
    } catch (e) {
      takeServerRev(e);
      const detail = detailOf(e);
      showToast(tr('routines.editForm.undoFailed', { detail: tr(refusal(detail, { fallback: 'routines.editForm.failed', worktree: before.where === 'worktree', module: moduleOf(e) })) }), undefined, { alert: true });
    }
  };

  return useCallback((change: RoutineChange, before: RoutineChange, o: SaveOptions = {}): Promise<SaveResult> => enqueue(async () => {
    const tr = t.value;
    try {
      const out = await api.updateRoutine(r.id, { ...change, rev: rev.current }, o.keepalive === true);
      if (out && typeof out === 'object' && 'rev' in out) rev.current = Math.max(rev.current, out.rev);
      else rev.current += 1;
      showToast(tr('routines.editForm.saved'), async () => { await undo(before); });
      return { ok: true };
    } catch (e) {
      const changed = e instanceof ApiError && e.status === 409 && e.message === 'changed';
      takeServerRev(e);
      if (changed) showToast(tr('automate.edit.changed'), undefined, { alert: true });
      else {
        const detail = detailOf(e);
        showToast(tr(refusal(detail, { fallback: 'routines.editForm.failed', worktree: change.where === 'worktree', module: moduleOf(e) }), { detail }), undefined, { alert: true });
      }
      return { ok: false, changed };
    }
  }), [r.id]);
}
