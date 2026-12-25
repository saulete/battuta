import { useRef } from 'preact/hooks';
import { confirmState, dismissed } from '../confirm.ts';
import { t } from '../store.ts';
import { Button, Dialog } from '../design/primitives.tsx';

/** Esc or Cancelar closes it and does nothing else (one Esc, one thing). */
export function ConfirmDialog() {
  const c = confirmState.value;
  // The safe choice has the focus: Enter or Space never confirms something irreversible by accident.
  const cancel = useRef<HTMLButtonElement>(null);
  /** «Cancelar»: whoever asked hears its «no» (a button kept off while it asks). */
  const no = () => { const was = confirmState.value; confirmState.value = null; was?.onNo?.(); };
  /** Closed without an answer (Esc, a click outside): a «no» unless the asker tells them apart. */
  const dismiss = () => { const was = confirmState.value; confirmState.value = null; if (was) dismissed(was); };
  if (!c) return null;
  return (
    <Dialog
      alert
      title={c.title}
      onClose={dismiss}
      initialFocus={() => cancel.current}
      actions={<>
        <Button type="button" ref={cancel} onClick={no}>{t.value('life.cancel')}</Button>
        {c.alternative && (
          <Button type="button" onClick={() => { confirmState.value = null; void c.alternative!.run(); }}>{c.alternative.label}</Button>
        )}
        <Button variant={c.danger ? 'danger' : 'primary'} type="button" onClick={() => { confirmState.value = null; void c.onYes(); }}>{c.action}</Button>
      </>}
    >
      <p>{c.body}</p>
      {c.detail}
    </Dialog>
  );
}
