import { useState } from 'preact/hooks';
import { t } from '../store.ts';
import { Button } from '../design/primitives.tsx';
import { labelsOf, undoChange } from './routine-builder.ts';
import type { RoutineDraftState } from '../routine-draft.ts';
import type { RoutineFormField } from './form-model.ts';

/**
 * The draft's changes as a card: the fields in the form's own words and «Deshacer», which puts back
 * the ones the person has not touched since. After undoing, a status line says what was put back: a
 * reader hears it, and the button is a normal one (Tab, Enter).
 */
export function ChangeCard({ draft, onDraft, title, compact = false }: {
  draft: RoutineDraftState; onDraft: (d: RoutineDraftState) => void;
  /** What the card is called where it is not the builder's own. */ title?: string;
  /** A session's narrow panel: one line under the draft's head, with «Deshacer» as a link at its end. */
  compact?: boolean;
}) {
  const tr = t.value;
  const [said, setSaid] = useState('');
  const changed = (draft.changed ?? []) as RoutineFormField[];
  if (!changed.length && !said) return null;
  const undo = () => {
    const r = undoChange(draft);
    onDraft(r.draft);
    setSaid(r.undone.length ? tr('builder.change.undone', { list: labelsOf(r.undone, tr) }) : '');
  };
  // In a session's panel: one line under the draft's head, no card of its own.
  if (compact) {
    return (
      <p class="meta builder-change-line" role="group" aria-labelledby="builder-change-title">
        {changed.length > 0 && <><strong id="builder-change-title">{title ?? tr('builder.change.title')}</strong>: {labelsOf(changed, tr)}</>}
        {draft.undo && changed.length > 0 && <> · <Button variant="link" onClick={undo}>{tr('builder.change.undo')}</Button></>}
        <span class={said ? '' : 'sr-only'} role="status">{said}</span>
      </p>
    );
  }
  return (
    <section class="panel builder-change" aria-labelledby="builder-change-title">
      <strong id="builder-change-title">{title ?? tr('builder.change.title')}</strong>{changed.length > 0 && <span class="meta">{labelsOf(changed, tr)}</span>}
      {draft.undo && <Button onClick={undo}>{tr('builder.change.undo')}</Button>}
      <span class="meta" role="status">{said}</span>
    </section>
  );
}
