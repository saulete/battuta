import { useState } from 'preact/hooks';
import { t } from '../store.ts';
import { api, ApiError } from '../api.ts';
import { showToast } from '../toast.ts';
import { Button, Dialog, Field, Input, Select } from '../design/primitives.tsx';
import type { MailAccountSettings, MailServerView, MailSettingsView } from '../../../src/shared/mail.ts';
import type { Key } from '../../../src/shared/i18n/t.ts';
import { MAIL_CHECK_REASON } from '../mail-reasons.ts';

/** The TLS modes a mail server is offered with, the same in the account form and here. */
export const TLSS: { id: MailServerView['tls']; label: Key }[] = [
  { id: 'implicit', label: 'settingsMail.tlsImplicit' },
  { id: 'starttls', label: 'settingsMail.tlsStarttls' },
  { id: 'plain', label: 'settingsMail.tlsPlain' },
];

/**
 * «Pasar a IMAP» for an account an earlier version read by POP: Battuta proposes the server, the
 * person confirms (or corrects it), and the server signs in before anything changes. If it does not
 * get in, the account stays as it was and the reason is said here. An account that signs in with the
 * account always goes to its provider's server, so it shows no fields; nor does one on a Battuta that
 * cannot save passwords (`BATTUTA_SECRETS=env`): its stored password only goes to the proposed server.
 */
export function MailToImap({ account, readOnly, onSettings, onSignIn }: { account: MailAccountSettings; readOnly: boolean; onSettings: (v: MailSettingsView) => void; onSignIn: () => void }): preact.JSX.Element {
  const tr = t.value;
  const [imap, setImap] = useState<MailServerView | null>(null);
  const [port, setPort] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  /** With the account, a refused token means signing in again: the existing «Entrar con la cuenta». */
  const [signInAgain, setSignInAgain] = useState(false);
  const [busy, setBusy] = useState(false);
  const oauth = !!account.oauth;
  const fixed = oauth || readOnly;

  const open = async (): Promise<void> => {
    if (busy) return;
    setBusy(true);
    try {
      const r = await api.mail.imapProposal(account.id);
      setImap(r.imap);
      setPort(String(r.imap.port));
      setPassword('');
      setError('');
      setSignInAgain(false);
    } catch { showToast(tr('settingsMail.toImap.failed')); }
    finally { setBusy(false); }
  };
  const close = (): void => { if (!busy) setImap(null); };
  const confirm = async (): Promise<void> => {
    if (!imap || busy) return;
    const n = Number(port);
    if (!imap.host.trim() || !Number.isInteger(n) || n < 1 || n > 65_535) { setError(tr('settingsMail.fieldServer')); return; }
    setBusy(true);
    setError('');
    setSignInAgain(false);
    try {
      const { result, settings } = await api.mail.toImap(account.id, { ...imap, host: imap.host.trim(), port: n }, password || undefined);
      onSettings(settings);
      if (result.ok) { setImap(null); showToast(tr('settingsMail.toImap.done', { name: account.name })); }
      else if (oauth && result.reason === 'needs-sign-in') { setSignInAgain(true); setError(tr('settingsMail.toImap.signInAgain')); }
      else setError(tr(MAIL_CHECK_REASON[result.reason ?? 'other']));
    } catch (e) {
      const code = e instanceof ApiError ? e.message : '';
      setError(tr(code === 'password-needed' ? 'settingsMail.toImap.passwordNeeded'
        : code === 'busy' ? 'settingsMail.toImap.busy'
        : code === 'secrets' ? 'settingsMail.toImap.secretsFailed'
        : 'settingsMail.toImap.failed'));
    } finally { setBusy(false); }
  };

  return (
    <>
      <Button variant="primary" size="sm" ariaBusy={busy && !imap} onClick={() => void open()}>{tr('mail.reason.actionToImap')}</Button>
      {imap ? (
        <Dialog
          title={tr('settingsMail.toImap.title', { name: account.name })}
          onClose={close}
          describedBy="mti-body"
          actions={<>
            <Button type="button" onClick={close}>{tr('life.cancel')}</Button>
            <Button variant="primary" type="button" ariaBusy={busy} onClick={() => void confirm()}>{busy ? tr('settingsMail.checking') : tr('mail.reason.actionToImap')}</Button>
          </>}
        >
          <p id="mti-body">{tr('settingsMail.toImap.body')}</p>
          {readOnly && !oauth ? <p class="meta">{tr('settingsMail.toImap.readOnly')}</p> : null}
          {fixed ? <p class="meta mono" data-mail-to-imap="server">{imap.host}:{imap.port}</p> : (
            <div class="mst-grid">
              <Field label={tr('settingsMail.imapHost')}><Input class=" mono" required value={imap.host} onInput={(e) => setImap({ ...imap, host: (e.target as HTMLInputElement).value })} /></Field>
              <Field label={tr('settingsMail.port')}><Input class="ds-num" type="number" min="1" max="65535" value={port} onInput={(e) => setPort((e.target as HTMLInputElement).value)} /></Field>
              <Field label={tr('settingsMail.security')}><Select value={imap.tls} onChange={(e) => setImap({ ...imap, tls: (e.target as HTMLSelectElement).value as MailServerView['tls'] })}>{TLSS.map((x) => <option key={x.id} value={x.id}>{tr(x.label)}</option>)}</Select></Field>
              <Field label={tr('settingsMail.password')}><Input type="password" autocomplete="new-password" value={password} placeholder={tr('settingsMail.toImap.passwordKeep')} onInput={(e) => setPassword((e.target as HTMLInputElement).value)} /></Field>
            </div>
          )}
          {error ? <p class="meta mst-account-why" role="alert" data-mail-to-imap="error">{error}</p> : null}
          {signInAgain ? <Button size="sm" onClick={onSignIn}>{tr('settingsMail.ms.signIn')}</Button> : null}
        </Dialog>
      ) : null}
    </>
  );
}
