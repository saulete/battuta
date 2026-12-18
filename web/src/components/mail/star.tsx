import { useRef, useState } from 'preact/hooks';
import { api } from '../../api.ts';
import { IconButton } from '../../design/primitives.tsx';
import { refreshMail } from '../../mail.ts';
import { t } from '../../store.ts';
import { showToast } from '../../toast.ts';

/**
 * The star of a thread, the same in the row and in the reader: a toggle (`aria-pressed`) that turns
 * at once and goes to the account (`\Flagged`); if the server refuses, it turns back and says so.
 * When the server does not keep the star, its tooltip says it stays only in Battuta.
 */
export function MailStar({ id, flagged, local, size = 'md' }: { id: string; flagged: boolean; local?: boolean; size?: 'sm' | 'md' }): preact.JSX.Element {
  const tr = t.value;
  // The click's value, kept until the list brings a new one for this thread (no effect that could
  // run after the click and undo it).
  const [mine, setMine] = useState<{ id: string; from: boolean; value: boolean } | null>(null);
  const on = mine && mine.id === id && mine.from === flagged ? mine.value : flagged;
  // One click at a time: a second one while the first is on its way is ignored, so the account
  // always ends as the star on screen (two requests crossing could arrive in the other order).
  const sending = useRef(false);
  const turn = (): void => {
    if (sending.current) return;
    sending.current = true;
    const next = !on;
    setMine({ id, from: flagged, value: next });
    api.mail.markThread(id, { flagged: next })
      .then(refreshMail, () => {
        setMine(null);
        showToast(tr('mail.markFailed'), undefined, { alert: true });
      })
      .finally(() => { sending.current = false; });
  };
  return (
    <IconButton
      icon="star"
      size={size}
      class="bt-mail-star"
      pressed={on}
      label={tr('mail.star')}
      tip={on && local ? tr('mail.starLocal') : undefined}
      onClick={turn}
    />
  );
}
