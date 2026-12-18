import { useId, useState } from 'preact/hooks';
import type { VNode } from 'preact';
import { t } from '../../store.ts';
import { openRoutineSession } from '../../flow-session.ts';
import { Button, Field, TextArea } from '../../design/primitives.tsx';

/**
 * «Cambiar este paso» on the card of a step (plan of Flujos, tanda 3): what the person wants, and a
 * session about the routine that is told to touch only this step, try it and propose the change with
 * `replaces`. The way there is «Editar con IA»'s (src/wiring/flow-sessions.ts), with the step's id;
 * nothing of the routine changes until the person applies the new version on the card.
 */
export function StepAsk({ routineId, step }: { routineId: string; step: string }): VNode {
  const tr = t.value;
  const fieldId = useId();
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const send = async () => {
    const wanted = text.trim();
    if (!wanted || busy) return;
    setBusy(true);
    try {
      await openRoutineSession({ id: routineId }, { purpose: 'edit', step, text: wanted });
    } finally {
      setBusy(false);
    }
  };
  return (
    <form class="fs-ask" onSubmit={(e) => { e.preventDefault(); void send(); }}>
      <h4 class="fs-ask-title">{tr('flows.steps.changeTitle')}</h4>
      <p class="fv-step-meta">{tr('flows.steps.changeHint')}</p>
      <Field id={fieldId} label={tr('flows.steps.changeField')}>
        <TextArea id={fieldId} rows={2} value={text} placeholder={tr('flows.steps.changePlaceholder')} onInput={(e) => setText((e.target as HTMLTextAreaElement).value)} />
      </Field>
      <div class="fs-ask-actions">
        <Button type="submit" size="sm" ai disabled={busy || !text.trim()}>{tr('flows.steps.changeAction')}</Button>
      </div>
    </form>
  );
}
