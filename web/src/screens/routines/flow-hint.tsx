import { useEffect, useState } from 'preact/hooks';
import type { VNode } from 'preact';
import type { RoutineView } from '../../../../src/shared/api.ts';
import { api } from '../../api.ts';
import { t } from '../../store.ts';
import { BannerBar, Button } from '../../design/primitives.tsx';
import { FlowAskDialog } from '../../components/FlowAskDialog.tsx';

interface Hint { step: string; label: string; error: string; runs: number; run: string }

/**
 * A fix the runs already show (plan of Flujos, second part, C6): the same step failing the same way
 * in two or more of the latest runs, with «Arreglarla» for the newest of them. Read when the runs are
 * read again (`stamp`), never on a timer of its own; with nothing repeated it draws nothing.
 */
export function FlowHint({ routine, stamp }: { routine: Pick<RoutineView, 'id' | 'name'>; stamp: string }): VNode | null {
  const tr = t.value;
  const [hint, setHint] = useState<Hint | null>(null);
  const [asking, setAsking] = useState(false);
  useEffect(() => {
    let on = true;
    void api.flowHint(routine.id).then((v) => { if (on) setHint(v.hint); }, () => { if (on) setHint(null); });
    return () => { on = false; };
  }, [routine.id, stamp]);
  if (!hint) return null;
  return (
    <div class="fr-hint">
      <BannerBar tone="amber" action={<Button size="sm" variant="secondary" type="button" onClick={() => setAsking(true)}>{tr('flows.ask.fix.action')}</Button>}>
        {tr('flows.hint.text', { step: hint.label, n: hint.runs, error: hint.error })}
      </BannerBar>
      {asking && <FlowAskDialog routine={routine} purpose="fix" run={hint.run} failed onClose={() => setAsking(false)} />}
    </div>
  );
}
