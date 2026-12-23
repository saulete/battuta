import { Button, EmptyPane } from '../../design/primitives.tsx';
import { go, t } from '../../store.ts';

/**
 * Correo with no account yet: what it is and the way straight to adding one, instead of folders,
 * tabs and a search over nothing. The rest of what mail has to set is one click away too.
 */
export function MailWelcome(): preact.JSX.Element {
  const tr = t.value;
  return (
    <div class="bt-mail-welcome">
      <h1 class="sr-only">{tr('mail.tab')}</h1>
      <EmptyPane
        icon="mail"
        title={tr('mail.noAccounts')}
        body={tr('mail.noAccountsBody')}
        action={
          <>
            <Button variant="primary" onClick={() => go('settings', 'mail', undefined, { add: '1' })}>{tr('settingsMail.addAccount')}</Button>
            <Button variant="ghost" onClick={() => go('settings', 'mail')}>{tr('mail.noAccountsAction')}</Button>
          </>
        }
      />
    </div>
  );
}
