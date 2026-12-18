import { useEffect, useRef, useState } from 'preact/hooks';
import type { MailAccountSettings, MailNoticeLevel } from '../../../src/shared/mail.ts';
import { api } from '../api.ts';
import { Select } from '../design/primitives.tsx';
import { t } from '../store.ts';
import { showToast } from '../toast.ts';

/**
 * Ajustes › Correo › Avisos, one account at a time: important only (the default), every new message,
 * or none. It saves on its own, so it does not touch the other cards the person may be editing.
 */
export function MailNoticePicker({ account, onSaved }: {
  account: MailAccountSettings;
  onSaved: (accounts: MailAccountSettings[]) => void;
}): preact.JSX.Element {
  const tr = t.value;
  const [value, setValue] = useState<MailNoticeLevel>(account.notices ?? 'important');
  const [busy, setBusy] = useState(false);

  // Only a change from the server moves the picker. The first run of this effect can come after the
  // person has already chosen (a slow device): it must not put back what they changed.
  const shown = useRef(account.notices);
  useEffect(() => {
    if (shown.current === account.notices) return;
    shown.current = account.notices;
    setValue(account.notices ?? 'important');
  }, [account.notices]);

  const change = async (next: MailNoticeLevel): Promise<void> => {
    const before = value;
    setValue(next);
    setBusy(true);
    try {
      const view = await api.mail.setNotices(account.id, next);
      onSaved(view.accounts);
    } catch {
      setValue(before);
      showToast(tr('settingsMail.noticesFailed'), undefined, { alert: true });
    } finally { setBusy(false); }
  };

  return (
    <span class="mst-notices" data-mail-notices={account.id}>
      <Select
        size="sm"
        aria-label={tr('settingsMail.noticesOf', { name: account.name })}
        value={value}
        disabled={busy}
        onChange={(e) => void change((e.currentTarget as HTMLSelectElement).value as MailNoticeLevel)}
      >
        <option value="important">{tr('settingsMail.noticesImportant')}</option>
        <option value="all">{tr('settingsMail.noticesAll')}</option>
        <option value="none">{tr('settingsMail.noticesNone')}</option>
      </Select>
    </span>
  );
}
