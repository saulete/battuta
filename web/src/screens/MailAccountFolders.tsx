import { useState } from 'preact/hooks';
import type { MailAccountSettings } from '../../../src/shared/mail.ts';
import { api } from '../api.ts';
import { Checkbox } from '../design/primitives.tsx';
import { t } from '../store.ts';
import { showToast } from '../toast.ts';

/**
 * The folders one account's pass reads: unchecking one leaves it out of the pass, its mail untouched.
 * The inbox is read every pass by name, so it is not offered; Sent and Drafts are other stores'.
 */
export function MailAccountFolders({ account, readOnly, onSaved }: {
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
  if (!catalog.length) return null;
  return (
    <details class="mst-account-folders" open>
      <summary>{account.name}: {tr('settingsMail.foldersRead', { n: catalog.length - hidden.size })}</summary>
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
  );
}
