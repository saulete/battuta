import { useState } from 'preact/hooks';
import type { VNode } from 'preact';
import type { RoutineView } from '../../../src/shared/api.ts';
import { t } from '../store.ts';
import { openRoutineSession } from '../flow-session.ts';
import { Button, Dialog, Field, TextArea } from '../design/primitives.tsx';

/**
 * «Pasarla a pasos» on an AI routine (plan of Flujos, second part, C5): says when steps are worth it
 * and what happens, and opens the session that checks it and proposes the flow. The routine does not
 * change here; the figures come on the flow's card only after its examples are tried.
 */
export function ToStepsDialog({ routine, onClose }: { routine: Pick<RoutineView, 'id' | 'name'>; onClose: () => void }): VNode {
  const tr = t.value;
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const fieldId = `to-steps-${routine.id}`;
  const close = () => { if (!busy) onClose(); };
  const go = async () => {
    if (busy) return;
    setBusy(true);
    try {
      if (await openRoutineSession(routine, { purpose: 'steps', ...(text.trim() ? { text: text.trim() } : {}) })) onClose();
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog
      title={tr('flows.toSteps.title', { name: routine.name })}
      onClose={close}
      initialFocus={() => document.getElementById(fieldId)}
      actions={<>
        <Button type="button" disabled={busy} onClick={close}>{tr('common.cancel')}</Button>
        <Button variant="primary" ai type="button" disabled={busy} onClick={() => void go()}>{tr('flows.toSteps.action')}</Button>
      </>}
    >
      <p>{tr('flows.toSteps.when')}</p>
      <p>{tr('flows.toSteps.after')}</p>
      <Field id={fieldId} label={tr('flows.toSteps.note')} hint={tr('flows.toSteps.noteHint')}>
        <TextArea id={fieldId} rows={2} placeholder={tr('flows.toSteps.placeholder')} value={text} onInput={(e) => setText((e.target as HTMLTextAreaElement).value)} />
      </Field>
    </Dialog>
  );
}
