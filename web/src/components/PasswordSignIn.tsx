import { useRef, useState } from 'preact/hooks';
import { signInWithPassword } from '../password-api.ts';
import { reloadPage } from '../paste-code.ts';
import { t } from '../store.ts';
import { Button, Field, Input } from '../design/primitives.tsx';
import type { Key } from '../../../src/shared/i18n/t.ts';

/**
 * The installation's password on the lock screen (spec 4): one secret, no user name. The form is
 * only drawn when the server says one is set. A wrong attempt is said and the field emptied; the
 * password is kept nowhere, in no URL and in no log, and five wrong ones in ten minutes answer
 * «too many» from the server.
 */
export function PasswordSignIn() {
  const tr = t.value;
  const [value, setValue] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<Key | null>(null);
  const field = useRef<HTMLInputElement>(null);
  const submit = async (e: Event) => {
    e.preventDefault();
    if (busy || !value) return;
    setBusy(true);
    setError(null);
    const r = await signInWithPassword(value);
    if (r === 'signed-in') {
      setValue('');
      reloadPage();
    } else {
      setError(r === 'too-many' ? 'locked.passwordTooMany' : r === 'wrong' ? 'locked.passwordWrong' : 'locked.passwordFailed');
      setValue('');
      field.current?.focus();
    }
    setBusy(false);
  };
  return (
    <form class="locked-paste locked-password" onSubmit={(e) => void submit(e)}>
      <Field id="locked-password" label={tr('locked.passwordLabel')} error={error ? tr(error) : undefined}>
        <div class="locked-paste-row">
          <Input ref={field} name="password" type="password" value={value} autocomplete="current-password" aria-describedby={error ? 'locked-password-help locked-password-hint' : 'locked-password-hint'} onInput={(e) => setValue((e.target as HTMLInputElement).value)} />
          <Button variant="primary" type="submit" disabled={busy || !value}>{tr('locked.passwordGo')}</Button>
        </div>
      </Field>
      <p class="meta" id="locked-password-hint">{tr('locked.passwordHint')}</p>
    </form>
  );
}
