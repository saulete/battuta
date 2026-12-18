import { useEffect, useState } from 'preact/hooks';
import type { VNode } from 'preact';
import type { RoutineCodeView, RoutineView } from '../../../src/shared/api.ts';
import { ApiError, api } from '../api.ts';
import { t } from '../store.ts';
import { showToast } from '../toast.ts';
import { errorText } from '../routines.ts';
import { Button } from '../design/primitives.tsx';
import { TechDetail } from './TechDetail.tsx';

/**
 * A script routine whose code changed since the person approved it (spec 6, «Rutinas»), on its run's
 * card in Te toca: what runs, in the words of a page program's card (the same limit: what it loads
 * from outside its folder is not watched), its program folded, and «Permitir», which binds the
 * routine to the code this card read. Changed again meanwhile, the card reads it again.
 */
export function RoutineCodeApproval({ routine, isNew, onAllowed }: { routine: RoutineView; isNew: boolean; onAllowed: () => Promise<void> | void }): VNode | null {
  const tr = t.value;
  const [view, setView] = useState<RoutineCodeView | null>(null);
  const [busy, setBusy] = useState(false);
  const read = () => api.routineCode(routine.id).then(setView, () => setView({ error: 'unreadable' }));
  useEffect(() => { void read(); }, [routine.id]);
  if (!view) return <p class="ds-meta">{tr('routines.code.reading')}</p>;
  if ('error' in view) return <p class="ds-ui">{errorText(view.error)}</p>;
  const allow = async () => {
    setBusy(true);
    try {
      await api.approveRoutineCode(routine.id, view.print);
      await onAllowed();
      showToast(tr('routines.code.allowed', { name: routine.name }));
    } catch (e) {
      showToast(tr(e instanceof ApiError && e.status === 409 ? 'routines.code.changedAgain' : 'routines.code.failed'));
      await read();
    } finally {
      setBusy(false);
    }
  };
  const code = view.code ? `${view.code.file}\n${view.code.text}` : view.files.join('\n');
  return (
    <>
      <p class="ds-ui">{tr(isNew ? 'routines.code.leadNew' : 'routines.code.lead')}</p>
      <p class="ds-meta">{tr('ask.sources.scriptExactPlain', { program: (routine.command ?? []).join(' ') })}</p>
      {view.changed?.length ? <p class="ds-meta">{tr('routines.code.changedFiles', { files: view.changed.join(', ') })}</p> : null}
      {code ? <TechDetail text={code} /> : null}
      <div class="bt-turn-actions">
        <Button variant="primary" size="sm" disabled={busy} onClick={() => void allow()}>{tr('ask.sources.allow')}</Button>
      </div>
    </>
  );
}
