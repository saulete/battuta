import { useState } from 'preact/hooks';
import { t } from '../store.ts';
import { Button } from '../design/primitives.tsx';
import { editInSession, type EditTarget } from '../automation.ts';

/**
 * «Editar» of a routine, recipe or skill (spec 6): the one button of its detail. It opens the session
 * that made it, on its «Automatizar» tab with the form loaded, or a new session that waits for the
 * person's first message; nothing is spent either way. Another draft open there is never replaced
 * unasked. A script's order still changes only through a session's proposal.
 */
export function EditButton({ target }: { target: EditTarget }) {
  const tr = t.value;
  const [opening, setOpening] = useState(false);
  const open = async () => {
    // A second click while the first goes would open a second session.
    if (opening) return;
    setOpening(true);
    try { await editInSession(target); } finally { setOpening(false); }
  };
  return <Button variant="link" disabled={opening} onClick={() => void open()}>{tr('builder.edit')}</Button>;
}
