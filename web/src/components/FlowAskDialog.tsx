import { useState } from 'preact/hooks';
import type { VNode } from 'preact';
import type { RoutineView } from '../../../src/shared/api.ts';
import { t } from '../store.ts';
import { openRoutineSession } from '../flow-session.ts';
import { Button, Dialog, Field, TextArea } from '../design/primitives.tsx';

export type FlowAskPurpose = 'fix' | 'edit' | 'improve';

/**
 * «Arreglarla», «Editar con IA» and «Buscar mejoras» on a routine with steps (plan of Flujos, second
 * part, C6): what the session will do and what the person adds, then the session. Nothing changes
 * here: the session proposes the new version, tried with the examples, and its card asks for the
 * enclosure's box again. What the person writes is required to edit, and to fix a run that went well
 * (there is nothing else to look for); optional after a failure and to look for improvements.
 */
export function FlowAskDialog({ routine, purpose, run, failed = false, onClose, onOpened }: {
  routine: Pick<RoutineView, 'id' | 'name'>;
  purpose: FlowAskPurpose;
  run?: string;
  failed?: boolean;
  onClose: () => void;
  onOpened?: (sessionId: string) => void;
}): VNode {
  const tr = t.value;
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const fieldId = `flow-ask-${purpose}-${routine.id}`;
  // A run that went well has nothing to fix: the same dialog asks for a change.
  const ask = purpose === 'fix' && !failed;
  const required = purpose === 'edit' || ask;
  const close = () => { if (!busy) onClose(); };
  const go = async () => {
    if (busy || (required && !text.trim())) return;
    setBusy(true);
    try {
      const sessionId = await openRoutineSession(routine, { purpose, ...(run ? { run } : {}), ...(text.trim() ? { text: text.trim() } : {}) });
      if (sessionId) { onOpened?.(sessionId); onClose(); }
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog
      title={tr(ask ? 'routines.fix.askTitle' : `flows.ask.${purpose}.title`, { name: routine.name })}
      onClose={close}
      initialFocus={() => document.getElementById(fieldId)}
      actions={<>
        <Button type="button" disabled={busy} onClick={close}>{tr('common.cancel')}</Button>
        <Button variant="primary" ai type="button" disabled={busy || (required && !text.trim())} onClick={() => void go()}>{tr(ask ? 'routines.fix.ask' : `flows.ask.${purpose}.action`)}</Button>
      </>}
    >
      <p>{tr(`flows.ask.${purpose}.lead`)}</p>
      <Field id={fieldId} label={tr(`flows.ask.${purpose}.field`)} hint={tr(required ? 'flows.ask.required' : 'flows.ask.optional')}>
        <TextArea id={fieldId} rows={3} placeholder={tr(`flows.ask.${purpose}.placeholder`)} value={text} onInput={(e) => setText((e.target as HTMLTextAreaElement).value)} />
      </Field>
    </Dialog>
  );
}
