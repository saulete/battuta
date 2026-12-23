import type { VNode } from 'preact';
import { AskExamples } from '../components/AskExamples.tsx';
import { TaskMarkdown } from '../components/TaskMarkdown.tsx';
import { Button, StatusBadge } from '../design/primitives.tsx';
import { t } from '../store.ts';
import { askInGuide, extraSteps, firstStepsNow, firstStepsOpen, setFirstSteps, stepDef, useFirstSteps, type ExtraStepId, type FirstStepId } from './steps.ts';
import './first-steps.css';

function Step({ id, done }: { id: FirstStepId | ExtraStepId; done: boolean }): VNode {
  const tr = t.value;
  const step = stepDef(id);
  return (
    <li class="bt-guide-step">
      <h3 class="bt-guide-step-title">{tr(step.title)}</h3>
      {done ? <StatusBadge tone="green" icon="check">{tr('firstSteps.done')}</StatusBadge> : null}
      <div class="bt-guide-step-body">
        <TaskMarkdown text={tr(step.brief)} />
        {step.ideas ? (
          <>
            <p class="ds-meta">{tr('firstSteps.ideas')}</p>
            <AskExamples ids={step.ideas} onPick={askInGuide} />
          </>
        ) : null}
        <p class="bt-guide-step-go"><Button variant="secondary" size="sm" onClick={step.open}>{tr(step.go)}</Button></p>
      </div>
    </li>
  );
}

/**
 * Ajustes › Primeros pasos: every step with what it is and how it is done, whether or not Te toca
 * still shows them, and the way to have them there again.
 */
export function FirstStepsGuide(): VNode | null {
  useFirstSteps(true);
  const tr = t.value;
  const now = firstStepsNow();
  if (!now) return null;
  const open = firstStepsOpen();
  const extra = extraSteps();
  return (
    <div class="bt-guide-steps">
      <p class="ds-ui">{tr('firstSteps.lead')}</p>
      {now.next ? (
        <p class="bt-guide-step-go">
          <Button variant="secondary" size="sm" onClick={() => setFirstSteps(open ? 'closed' : 'open')}>
            {tr(open ? 'firstSteps.removeFrom' : 'firstSteps.show')}
          </Button>
        </p>
      ) : <p class="ds-ui">{tr('firstSteps.allDone')}</p>}
      <ol class="bt-guide-list">{now.steps.map((s) => <Step key={s.id} id={s.id} done={s.done} />)}</ol>
      <h2 class="bt-guide-steps-also">{tr('firstSteps.also')}</h2>
      <ul class="bt-guide-list">{extra.map((id) => <Step key={id} id={id} done={false} />)}</ul>
    </div>
  );
}
