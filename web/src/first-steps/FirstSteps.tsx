import type { VNode } from 'preact';
import { AskExamples } from '../components/AskExamples.tsx';
import { Button } from '../design/primitives.tsx';
import { t } from '../store.ts';
import { showToast } from '../toast.ts';
import { askInGuide, openFirstStepsGuide, setFirstSteps, shownFirstSteps, stepDef, useFirstSteps } from './steps.ts';
import './first-steps.css';

/**
 * «Primeros pasos», to place in any screen: how many are done, the next one with the way to its
 * screen, the whole guide and «Quitar». Nothing once they are done or taken away. `lead`: a line
 * above, only with the block.
 */
export function FirstSteps({ lead }: { lead?: string } = {}): VNode | null {
  useFirstSteps();
  const tr = t.value;
  const now = shownFirstSteps();
  if (!now) return null;
  const count = { done: now.done, total: now.steps.length };
  const step = stepDef(now.next);
  const remove = () => {
    setFirstSteps('closed');
    showToast(tr('firstSteps.removed'), () => setFirstSteps('open'));
    // The button pressed goes away: the focus stays on the screen, as after closing a panel.
    document.querySelector<HTMLElement>('main.bt-sheet-frame, main.main')?.focus();
  };
  return (
    <>
      {lead ? <p class="bt-first-steps-lead">{lead}</p> : null}
      <section class="bt-first-steps" aria-labelledby="bt-first-steps-title">
        <div class="bt-first-steps-head">
          <h3 class="bt-first-steps-label" id="bt-first-steps-title">{tr('firstSteps.title', count)}</h3>
          <Button variant="link" size="sm" onClick={openFirstStepsGuide}>{tr('firstSteps.see')}</Button>
          <Button variant="link" size="sm" ariaLabel={tr('firstSteps.removeLabel')} onClick={remove}>{tr('firstSteps.remove')}</Button>
        </div>
        <progress class="bt-first-steps-bar" max={count.total} value={count.done} aria-label={tr('firstSteps.progress', count)} />
        <div class="bt-first-step">
          <div class="bt-first-step-text">
            <p class="bt-first-step-title"><strong>{tr(step.title)}</strong></p>
            <p class="bt-first-step-line">{tr(step.line)}</p>
          </div>
          <Button variant="secondary" size="sm" ariaLabel={tr('firstSteps.startNamed', { name: tr(step.title) })} onClick={step.open}>
            {tr('firstSteps.start')}
          </Button>
        </div>
        {now.next === 'ask' && step.ideas ? <AskExamples ids={step.ideas} onPick={askInGuide} /> : null}
      </section>
    </>
  );
}
