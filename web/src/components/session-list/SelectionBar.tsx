import type { VNode } from 'preact';
import type { SessionSummary } from '../../../../src/shared/api.ts';
import { Button } from '../../design/primitives.tsx';
import type { LifeAction } from '../../session-life.ts';
import { t } from '../../store.ts';
import { admits, countOf } from './rules.ts';

/** A batch going on: which one of how many it is on. */
export interface BatchStep { action: LifeAction; n: number; of: number }

/**
 * The chosen sessions: how many and what can be done to them. An action that only some of them admit
 * says how many; «Retomar» is there when none is open, in the place of «Cerrar».
 */
export function SelectionBar({ chosen, shown, whole, step, onAct, onAll, onClear }: {
  chosen: readonly SessionSummary[];
  /** How many «Marcar todas» would choose: only what is drawn. */
  shown: number;
  /** Nothing is left undrawn: «todas» is all of them. */
  whole: boolean;
  step: BatchStep | null;
  onAct: (action: LifeAction) => void;
  onAll: () => void;
  onClear: () => void;
}): VNode {
  const tr = t.value;
  const actions: LifeAction[] = [chosen.some((s) => s.status === 'open') ? 'close' : 'reopen', 'archive', 'delete'];
  return (
    <div class="bt-sl-bar" role="group" aria-label={tr('sessions.list.chosen')}>
      <span class="bt-sl-bar-count ds-tnum" role="status">
        {step ? tr(`sessions.list.progress.${step.action}`, { n: countOf(step.n), of: countOf(step.of) })
          : chosen.length === 1 ? tr('sessions.list.chosenOne') : tr('sessions.list.chosenN', { n: countOf(chosen.length) })}
      </span>
      {step ? null : (
        <>
          {actions.map((a) => {
            const n = chosen.filter((s) => admits(s, a)).length;
            return n ? (
              <Button key={a} size="sm" variant={a === 'delete' ? 'danger' : 'secondary'} onClick={() => onAct(a)}>
                {n === chosen.length ? tr(`sessions.list.do.${a}`) : tr(`sessions.list.doN.${a}`, { n: countOf(n) })}
              </Button>
            ) : null;
          })}
          {chosen.length < shown ? <Button size="sm" variant="ghost" onClick={onAll}>{whole ? tr('sessions.list.chooseAll') : tr('sessions.list.chooseShown', { n: countOf(shown) })}</Button> : null}
          <Button size="sm" variant="ghost" class="bt-sl-bar-clear" onClick={onClear}>{tr('sessions.list.clear')}</Button>
        </>
      )}
    </div>
  );
}
