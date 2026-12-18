import type { VNode } from 'preact';
import { Button } from '../../design/primitives.tsx';
import { openTask } from '../../tasks.ts';
import { t } from '../../store.ts';
import { openFirstSteps, FIRST_STEP_LINE, type TodayFirstSteps } from './today-steps.ts';

/**
 * «Primeros pasos» in «Hoy»: the progress of the four steps and the first one still open, with its
 * line and a way into the task. It is not drawn when there is nothing open or the install has none.
 */
export function TodaySteps({ steps }: { steps: TodayFirstSteps }): VNode {
  const tr = t.value;
  const count = { done: steps.done, total: steps.total };
  return (
    <section class="bt-today-steps">
      <div class="bt-today-steps-head">
        <h3 class="bt-today-label">{tr('inbox.today.firstSteps.title', count)}</h3>
        <Button variant="link" size="sm" class="bt-today-steps-more" iconRight="chevron-right" onClick={() => openFirstSteps(steps.space.path)}>
          {tr('inbox.today.firstSteps.see')}
        </Button>
      </div>
      <progress
        class="bt-today-steps-bar"
        max={steps.total}
        value={steps.done}
        aria-label={tr('inbox.today.firstSteps.progress', count)}
      />
      <div class="bt-today-step">
        <span class="bt-today-step-check" aria-hidden="true" />
        <div class="bt-today-step-text">
          <p class="bt-today-step-title"><strong>{steps.next.task.text}</strong></p>
          <p class="bt-today-step-line">{tr(FIRST_STEP_LINE[steps.next.id])}</p>
        </div>
        <Button
          variant="secondary"
          size="sm"
          ariaLabel={tr('inbox.today.firstSteps.startNamed', { name: steps.next.task.text })}
          onClick={() => openTask(steps.next.task.id)}
        >
          {tr('inbox.today.firstSteps.start')}
        </Button>
      </div>
    </section>
  );
}
