import { useState } from 'preact/hooks';
import type { MailAccountSettings } from '../../../src/shared/mail.ts';
import { api } from '../api.ts';
import { Checkbox } from '../design/primitives.tsx';
import { t } from '../store.ts';
import { showToast } from '../toast.ts';
import { MailSignatures } from './MailSignatures.tsx';

/**
 * What one account of Ajustes › Correo has of its own under its line: the folders the pass reads
 * (unchecking one leaves it out of the pass, its mail untouched) and the signature of each of its
 * addresses. The inbox is read every pass by name, so it is not offered; Sent and Drafts are other
 * stores'.
 */
export function MailAccountOptions({ account, readOnly, onSaved }: {
  account: MailAccountSettings;
  readOnly: boolean;
  onSaved: (accounts: MailAccountSettings[]) => void;
}): preact.JSX.Element | null {
  const tr = t.value;
  const [busy, setBusy] = useState(false);
  const catalog = (account.folderCatalog ?? []).filter((f) => f.selectable && f.role !== 'inbox' && f.role !== 'sent' && f.role !== 'drafts');
  const hidden = new Set(account.hiddenFolders);
  const save = async (next: string[]): Promise<void> => {
    setBusy(true);
    try {
      const view = await api.mail.editAccount(account.id, { hiddenFolders: next });
      onSaved(view.accounts);
    } catch {
      showToast(tr('settingsMail.foldersFailed'), undefined, { alert: true });
    } finally { setBusy(false); }
  };
  const toggle = (name: string, read: boolean): void => {
    void save(read ? account.hiddenFolders.filter((one) => one !== name) : [...new Set([...account.hiddenFolders, name])]);
  };
  return (
    <>
      {catalog.length ? (
        <details class="mst-account-folders">
          <summary>{tr('settingsMail.foldersRead', { n: catalog.length - hidden.size })}</summary>
          <p class="meta">{tr('settingsMail.foldersReadHint')}</p>
          <ul class="mst-folder-list">
            {catalog.map((f) => (
              <li key={f.name} style={{ paddingLeft: `${f.depth * 12}px` }}>
                <label class="mst-folder-check">
                  <Checkbox
                    checked={!hidden.has(f.name)}
                    disabled={busy || readOnly}
                    onChange={(e) => toggle(f.name, e.currentTarget.checked)}
                  />
                  <span>{f.display}</span>
                  {f.role === 'junk' || f.role === 'trash' ? <span class="meta">{tr(f.role === 'junk' ? 'mail.filterSpam' : 'mail.folderTrash')}</span> : null}
                </label>
              </li>
            ))}
          </ul>
        </details>
      ) : null}
      <MailSignatures account={account} readOnly={readOnly} onSaved={onSaved} />
    </>
  );
}
