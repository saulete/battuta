import { useEffect, useState } from 'preact/hooks';
import type { MailAccountSettings } from '../../../src/shared/mail.ts';
import { api } from '../api.ts';
import { RichEditor } from '../components/mail/RichEditor.tsx';
import { mailText } from '../components/mail/rich-text.ts';
import { Button, Field, Select } from '../design/primitives.tsx';
import { t } from '../store.ts';
import { showToast } from '../toast.ts';

/**
 * The signature of each address of one account, inside its card in Ajustes › Correo: the main one
 * and every alias, with the basic format. The server cleans it and refuses an address that is not
 * the account's; an alias left empty uses the main address's signature.
 */
export function MailSignatures({ account, readOnly, onSaved }: {
  account: MailAccountSettings;
  readOnly: boolean;
  onSaved: (accounts: MailAccountSettings[]) => void;
}): preact.JSX.Element {
  const tr = t.value;
  const addresses = [account.address, ...account.aliases];
  const [address, setAddress] = useState(account.address);
  const [html, setHtml] = useState(account.signatures[account.address.toLowerCase()] ?? '');
  const [busy, setBusy] = useState(false);
  const signatureOf = (one: string): string => account.signatures[one.toLowerCase()] ?? '';

  // The chosen address brings its own signature; an address that left the account goes back to the main.
  useEffect(() => { setHtml(signatureOf(address)); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [address]);
  useEffect(() => {
    if (!addresses.some((one) => one === address)) setAddress(account.address);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [account.address, account.aliases.join(',')]);

  const save = async (): Promise<void> => {
    if (busy) return;
    if (html.length > 4_000) { showToast(tr('settingsMail.signature.tooLong'), undefined, { alert: true }); return; }
    setBusy(true);
    try {
      const next = { ...account.signatures, [address.toLowerCase()]: html };
      if (!mailText(html)) delete next[address.toLowerCase()];
      const view = await api.mail.setSignatures(account.id, next);
      onSaved(view.accounts);
      showToast(tr('settingsMail.signature.saved'));
    } catch {
      showToast(tr('settingsMail.signature.failed'), undefined, { alert: true });
    } finally { setBusy(false); }
  };

  return (
    <details class="mst-account-signature">
      <summary>{tr('settingsMail.signature.title')}</summary>
      <p class="meta">{tr('settingsMail.signature.intro')}</p>
      {addresses.length > 1 ? (
        <Field label={tr('settingsMail.signature.address')}>
          <Select value={address} disabled={busy || readOnly} onChange={(e) => setAddress((e.currentTarget as HTMLSelectElement).value)}>
            {addresses.map((one) => <option key={one} value={one}>{one}</option>)}
          </Select>
        </Field>
      ) : <p class="meta">{account.address}</p>}
      <Field label={tr('settingsMail.signature.editor', { address })}>
        <RichEditor
          value={html}
          onChange={setHtml}
          label={tr('settingsMail.signature.editor', { address })}
          placeholder={tr('settingsMail.signature.empty')}
          readOnly={readOnly || busy}
          toolbar
          field
        />
        <span class="meta">{tr('settingsMail.signature.hint')}</span>
      </Field>
      <Button size="sm" disabled={busy || readOnly} ariaBusy={busy} onClick={() => void save()}>{tr('settingsMail.signature.save')}</Button>
    </details>
  );
}
