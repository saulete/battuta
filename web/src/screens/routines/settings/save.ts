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
  /** The server refused it because a change with AI is open (409 `editing`). */
  editing?: boolean;
}

/** The fields the server can check by the value they were written over instead of the version. */
const TEXTS = new Set(['name', 'prompt']);

/** `keepalive`: the page is going away and the save has to outlive it (pagehide). */
export interface SaveOptions { keepalive?: boolean }

/**
 * Saves one field of a routine by hand and offers «Deshacer» (the shape of `automate-edit.tsx`):
 * only the keys of the change, and the version the page read, so a change made meanwhile in another
 * tab is never written over. Saves go one after another: the second takes the version the first left.
 * A refusal says why and the field is left as the server has it. The saves of a page going away
 * (`keepalive`) go together in one request: after pagehide, a second one that waited for the first's
 * answer would never leave. So they do not wait for the queue either, and a text names the value it
 * was written over (`over`): the server checks that field instead of the version, which a save still
 * on its way (a selector) may have moved meanwhile.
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

  /** A change of texts only goes with the values they were written over (`before`). */
  const overOf = (change: RoutineChange, before: RoutineChange): { over?: RoutineChange } => (Object.keys(change).every((k) => TEXTS.has(k)) ? { over: before } : {});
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

  const send = async (change: RoutineChange, before: RoutineChange, keepalive: boolean): Promise<SaveResult> => {
    const tr = t.value;
    try {
      const out = await api.updateRoutine(r.id, { ...change, rev: rev.current, ...overOf(change, before) }, keepalive);
      if (out && typeof out === 'object' && 'rev' in out) rev.current = Math.max(rev.current, out.rev);
      else rev.current += 1;
      showToast(tr('routines.editForm.saved'), async () => { await undo(before); });
      return { ok: true };
    } catch (e) {
      const changed = e instanceof ApiError && e.status === 409 && e.message === 'changed';
      const editing = e instanceof ApiError && e.status === 409 && e.message === 'editing';
      takeServerRev(e);
      if (changed) showToast(tr('automate.edit.changed'), undefined, { alert: true });
      else {
        const detail = detailOf(e);
        showToast(tr(refusal(detail, { fallback: 'routines.editForm.failed', worktree: change.where === 'worktree', module: moduleOf(e) }), { detail }), undefined, { alert: true });
      }
      return { ok: false, changed, editing };
    }
  };

  /** The saves asked while the page goes away, gathered until the fields have all asked (a few microtasks). */
  const leaving = useRef<{ change: RoutineChange; before: RoutineChange; done: (x: SaveResult) => void }[] | null>(null);
  const sendLeaving = (): void => {
    const all = leaving.current ?? [];
    leaving.current = null;
    const out = send(Object.assign({}, ...all.map((x) => x.change)) as RoutineChange, Object.assign({}, ...all.map((x) => x.before)) as RoutineChange, true);
    for (const x of all) void out.then(x.done);
  };

  return useCallback((change: RoutineChange, before: RoutineChange, o: SaveOptions = {}): Promise<SaveResult> => {
    if (!o.keepalive) return enqueue(() => send(change, before, false));
    return new Promise<SaveResult>((done) => {
      if (!leaving.current) { leaving.current = []; queueMicrotask(() => queueMicrotask(sendLeaving)); }
      leaving.current.push({ change, before, done });
    });
  }, [r.id]);
}
