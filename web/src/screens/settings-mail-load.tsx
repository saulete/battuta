import { useEffect, useRef, useState } from 'preact/hooks';
import type { MailSettingsView } from '../../../src/shared/mail.ts';
import { api } from '../api.ts';
import { mailLive } from '../mail.ts';
import { t } from '../store.ts';
import { MailSettingsUnusable } from './settings-mail-notes.tsx';

/**
 * The mail settings, read once by each page of Ajustes that shows a part of them. `instead`: what the
 * page says when they cannot be used (or nothing yet). The accounts follow the server: when it says that
 * one changed, only their lines are read again, and what the person is writing is left alone.
 */
export function useMailSettings(onLoad?: (view: MailSettingsView) => void): {
  view: MailSettingsView | null;
  setView: (next: MailSettingsView | ((old: MailSettingsView | null) => MailSettingsView | null)) => void;
  instead: preact.JSX.Element | null;
  refreshAccounts: () => void;
} {
  const tr = t.value;
  const [view, setView] = useState<MailSettingsView | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  useEffect(() => { void api.mail.settings().then((v) => { setView(v); onLoad?.(v); }, () => setLoadFailed(true)); }, []);
  const refreshAccounts = (): void => {
    void api.mail.settings().then((v) => setView((old) => (old ? { ...old, accounts: v.accounts } : v)), () => {});
  };
  // The server says when an account's state changes: the chip then says whether it got in or why
  // not, without a reload.
  const live = useRef(mailLive.value);
  useEffect(() => {
    if (live.current === mailLive.value) return;
    live.current = mailLive.value;
    refreshAccounts();
  }, [mailLive.value]);
  const instead = loadFailed ? <p class="error" role="alert">{tr('settingsMail.loadFailed')}</p>
    : view?.state === 'off' ? <p class="error" role="alert">{tr('settingsMail.off')}</p>
    : view?.state === 'version' || view?.state === 'unreadable' ? <MailSettingsUnusable state={view.state} />
    : null;
  return { view, setView, instead, refreshAccounts };
}
