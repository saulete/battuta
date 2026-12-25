import { useEffect, useRef, useState } from 'preact/hooks';
import { routeQuery, t } from '../store.ts';
import { api, ApiError } from '../api.ts';
import { SecretsReadOnlyNote } from './settings-mail-notes.tsx';
import { showToast } from '../toast.ts';
import { askConfirm } from '../confirm.ts';
import { EmptyNotice, Button, Field, Input, Select, StatusBadge } from '../design/primitives.tsx';
import type { MailAccountSettings, MailCheckPart, MailCheckView, MailHostProvider, MailServerView, MailSettingsView } from '../../../src/shared/mail.ts';
import type { Key } from '../../../src/shared/i18n/t.ts';
import { MAIL_CHECK_REASON, MAIL_REASONS, troubled } from '../mail-reasons.ts';
import { copyText, MicrosoftGuide, RedirectBox } from './MailMicrosoftGuide.tsx';
import { MailToImap, TLSS } from './MailToImap.tsx';
import { MailNoticePicker } from './settings-mail-notices.tsx';
import { MailSignatures } from './MailSignatures.tsx';
import { MailAiCards } from './settings-mail-ai.tsx';
import { useMailSettings } from './settings-mail-load.tsx';
import { useUnsaved } from './settings-general.ts';
import { APP_PASSWORD, MX_LABEL, PROVIDERS, presetOf, withAccount } from './settings-mail-providers.ts';
import { SECRET_NOTICE_MS, askedForm, canEdit, checkOk, chipOf, dayOf, draftOf, editAccount, emptyAccount, int, missingFields, msOf, serverLine, touchedForm, type AccountDraft } from './settings-mail-form.ts';
import './settings-mail.css';

/**
 * Ajustes › Correo: the accounts, with their notices and signature, and the AI of the mail. The rules, tags,
 * filters, caps and folders are each a page of «Avanzado».
 */
export function MailSettingsSection() {
  const tr = t.value;
  const [form, setForm] = useState<AccountDraft | null>(null);
  /** Opened to go to one of its fields: that one takes the focus (settings-find.ts), not the first. */
  const toOption = useRef(false);
  const openAsked = (v: MailSettingsView): void => {
    const asked = askedForm(routeQuery.value, v);
    if (!asked) return;
    toOption.current = routeQuery.value.has('option');
    setForm(asked);
  };
  const { view, setView, instead, refreshAccounts } = useMailSettings(openAsked);
  const [busy, setBusy] = useState(false);
  const [accountError, setAccountError] = useState('');
  const [fieldErrors, setFieldErrors] = useState<Record<string, Key>>({});
  const formRef = useRef<HTMLDivElement>(null);
  const openerRef = useRef<HTMLElement | null>(null);
  const checkRef = useRef<HTMLDivElement>(null);
  /** The last check of the open form: running, or what it found when it did not get in. */
  const [check, setCheck] = useState<{ phase: 'checking' } | { phase: 'failed'; result: MailCheckView } | null>(null);
  /** Where the typed address's mail lives (its MX), and whether that picked the provider. */
  const [mx, setMx] = useState<{ provider: MailHostProvider; address: string; picked: boolean } | null>(null);
  /** The last Microsoft page opened, shown as a link in case the browser blocked the new tab. */
  const [signInLink, setSignInLink] = useState<{ id: string; url: string } | null>(null);
  const [checkingNow, setCheckingNow] = useState<string | null>(null);
  const checkingRef = useRef(false);
  const formKey = form ? (form.id ?? 'new') : '';
  const errId = (key: string): string | undefined => (fieldErrors[key] ? `mst-err-${key}` : undefined);
  const errText = (key: string): preact.JSX.Element | null => {
    const message = fieldErrors[key];
    if (!message) return null;
    return <span id={`mst-err-${key}`} class="error">{tr(message)}</span>;
  };
  useUnsaved(touchedForm(form, view));
  const option = routeQuery.value.get('option');
  useEffect(() => { if (view && !form) openAsked(view); }, [option]);
  useEffect(() => {
    if (!form) return;
    if (toOption.current) { toOption.current = false; return; }
    const frame = requestAnimationFrame(() => {
      formRef.current?.querySelector<HTMLInputElement>('input')?.focus();
    });
    return () => cancelAnimationFrame(frame);
  }, [formKey]);

  if (instead || !view) return instead;
  const readOnly = view.secretsReadOnly;

  const beginAdd = (opener?: HTMLElement | null): void => { setAccountError(''); setFieldErrors({}); setCheck(null); setMx(null); openerRef.current = opener ?? null; setForm(emptyAccount()); };
  const beginEdit = (a: MailAccountSettings, opener?: HTMLElement | null): void => { setAccountError(''); setFieldErrors({}); setCheck(null); setMx(null); openerRef.current = opener ?? null; setForm(editAccount(a)); };
  const closeForm = (): void => { setForm(null); setCheck(null); setMx(null); requestAnimationFrame(() => openerRef.current?.focus()); };
  // Any change makes the last check stale: the next save checks again.
  const patchForm = (patch: Partial<AccountDraft>): void => { if (form) { setForm({ ...form, ...patch }); setCheck(null); } };

  /** Asks where the address's mail lives; on a new account whose provider was not chosen, picks it. */
  const lookUp = async (address: string): Promise<void> => {
    const typed = address.trim();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(typed)) { setMx(null); return; }
    const found = await api.mail.provider(typed).catch(() => null);
    if (!found) { setMx(null); return; }
    const preset = presetOf(found.provider);
    const picked = !!form && !form.id && !form.providerTouched && !!preset && form.provider !== preset;
    if (picked && preset) {
      // Only if the address and the choice are still the same when the answer comes.
      setForm((f) => (f && f.address.trim() === typed && !f.providerTouched
        ? { ...f, provider: preset, imapHost: '', imapPort: '', smtpHost: '', smtpPort: '' }
        : f));
    }
    setMx({ provider: found.provider, address: typed, picked });
  };

  /**
   * «Entrar con la cuenta»: Microsoft's page opens in another tab (as for a connector); the link
   * stays on screen in case the browser kept the tab from opening.
   */
  const signIn = async (id: string): Promise<void> => {
    try {
      const { url } = await api.mail.signIn(id);
      setSignInLink({ id, url });
      globalThis.open?.(url, '_blank', 'noopener,noreferrer');
    } catch (e) {
      showToast(tr(e instanceof ApiError && e.message === 'client-secret' ? 'settingsMail.ms.fieldSecret' : 'settingsMail.ms.signInFailed'));
    }
  };
  const signOut = async (a: MailAccountSettings): Promise<void> => {
    try { const v = await api.mail.signOut(a.id); setView(v); showToast(tr('settingsMail.ms.signedOut')); }
    catch { showToast(tr('settingsMail.failed')); }
  };
  const copyAdminLink = async (id: string): Promise<void> => {
    try { const { url } = await api.mail.adminConsent(id); await copyText(url, 'settingsMail.ms.adminCopied'); }
    catch { showToast(tr('settingsMail.failed')); }
  };

  /** «Comprobar» of one account, from Ajustes: one read now, with its answer. */
  const checkNowAccount = async (a: MailAccountSettings): Promise<void> => {
    if (checkingRef.current) return;
    checkingRef.current = true;
    setCheckingNow(a.id);
    try {
      const r = await api.mail.checkNow(a.id);
      if (r.state === 'ok') {
        showToast(r.fetched === 1 ? tr('mail.checkAddedOne') : r.fetched > 1 ? tr('mail.checkAdded', { n: r.fetched }) : tr('mail.checkNothing'));
      } else {
        const why = r.reason && r.reason !== 'other' ? MAIL_REASONS[r.reason] : null;
        showToast(why ? tr(why.title, { name: a.name }) : tr('mail.checkFailed'));
      }
      refreshAccounts();
    } catch {
      showToast(tr('mail.checkFailed'));
    } finally {
      checkingRef.current = false;
      setCheckingNow(null);
    }
  };

  const retryAccount = async (a: MailAccountSettings): Promise<void> => {
    try {
      await api.mail.retryAccount(a.id);
      showToast(tr('settingsMail.retried'));
      // The watch starts again at once; the server's notice moves the chip as it connects.
      refreshAccounts();
    } catch { showToast(tr('settingsMail.failed')); }
  };

  /**
   * The user or a server changed and no password was typed: the stored one is never sent to the new
   * ones, so the field asks for it. Saving anyway is not offered for this.
   */
  const askPassword = (e: unknown): boolean => {
    if (!(e instanceof ApiError && e.message === 'password-needed')) return false;
    setFieldErrors({ password: 'settingsMail.passwordNeeded' });
    requestAnimationFrame(() => (formRef.current?.querySelector('input[type="password"]') as HTMLInputElement | null)?.focus());
    return true;
  };

  const saveAccount = async (anyway = false): Promise<void> => {
    if (!form || busy) return;
    const errors: Record<string, Key> = {};
    const oauth = withAccount(form.provider);
    if (!form.name.trim()) errors.name = 'settingsMail.fieldName';
    if (!/^[^\s@]+@[^\s@]+$/.test(form.address.trim())) errors.address = 'settingsMail.fieldAddress';
    if (!form.user.trim()) errors.user = 'settingsMail.fieldUser';
    if (oauth) {
      if (!/^[A-Za-z0-9-]{8,100}$/.test(form.clientId.trim())) errors.clientId = 'settingsMail.ms.fieldClientId';
      if (form.tenant.trim() && !/^[A-Za-z0-9][A-Za-z0-9.-]{0,199}$/.test(form.tenant.trim())) errors.tenant = 'settingsMail.ms.fieldTenant';
      const current = form.id ? view.accounts.find((a) => a.id === form.id) : undefined;
      if (view.signIn.server && !form.clientSecret && !current?.oauth?.hasSecret) errors.clientSecret = readOnly ? 'settingsMail.secretsReadOnlyTitle' : 'settingsMail.ms.fieldSecret';
      if (form.secretExpires && msOf(form.secretExpires) === null) errors.secretExpires = 'settingsMail.ms.fieldExpires';
    } else {
      if (!form.id && !readOnly && !form.password) errors.password = 'settingsMail.fieldPassword';
      if (!form.id && readOnly) errors.password = 'settingsMail.secretsReadOnlyTitle';
      if (form.provider === 'custom' && !form.imapHost.trim()) errors.imapHost = 'settingsMail.fieldServer';
      if (form.imapHost.trim() && int(form.imapPort, 1, 65_535) === null) errors.imapPort = 'settingsMail.fieldPort';
      if (form.provider === 'custom' && !form.smtpHost.trim()) errors.smtpHost = 'settingsMail.fieldSmtp';
      if (form.smtpHost.trim() && int(form.smtpPort, 1, 65_535) === null) errors.smtpPort = 'settingsMail.fieldPort';
    }
    if (int(form.keepImported, 1, 100_000) === null) errors.keepImported = 'settingsMail.fieldKeep';
    setFieldErrors(errors);
    if (Object.keys(errors).length) {
      requestAnimationFrame(() => {
        formRef.current?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus();
      });
      return;
    }
    setBusy(true);
    setAccountError('');
    const draft = draftOf(form);
    if (oauth) {
      // With the account there is no password to check: it is saved, and a new one (or one that is
      // not signed in) goes straight to Microsoft's page.
      try {
        const secret = form.clientSecret || undefined;
        const v = form.id
          ? await api.mail.editAccount(form.id, draft, undefined, secret)
          : await api.mail.addAccount(draft, undefined, secret);
        const saved = form.id ? v.accounts.find((a) => a.id === form.id) : v.accounts.find((a) => a.address.toLowerCase() === draft.address.toLowerCase());
        setView(v);
        closeForm();
        if (saved && saved.password !== 'present') await signIn(saved.id);
        else showToast(tr('settingsMail.ms.saved'));
      } catch {
        setAccountError(tr('settingsMail.accountFailed'));
      } finally { setBusy(false); }
      return;
    }
    // First, whether it gets in: the person hears it now, not later from the inbox. Saving anyway
    // stays possible, knowing it does not.
    if (!anyway) {
      setCheck({ phase: 'checking' });
      let result: MailCheckView;
      try {
        result = await api.mail.checkAccount(draft, form.password || undefined, form.id ?? undefined);
      } catch (e) {
        setCheck(null);
        if (!askPassword(e)) setAccountError(tr(e instanceof ApiError && e.status === 429 ? 'settingsMail.checkBusy' : 'settingsMail.checkFailed'));
        setBusy(false);
        return;
      }
      if (!checkOk(result)) {
        setCheck({ phase: 'failed', result });
        setBusy(false);
        requestAnimationFrame(() => checkRef.current?.focus());
        return;
      }
    }
    try {
      const v = form.id
        ? await api.mail.editAccount(form.id, draft, form.password || undefined)
        : await api.mail.addAccount(draft, form.password);
      setView(v);
      closeForm();
      showToast(tr(anyway ? 'settingsMail.accountSavedFailing' : 'settingsMail.accountSavedOk'));
    } catch (e) {
      setCheck(null);
      if (!askPassword(e)) setAccountError(tr(e instanceof ApiError && e.message === 'pop-unsupported' ? 'settingsMail.popUnsupported' : 'settingsMail.accountFailed'));
    } finally { setBusy(false); }
  };

  const checkLine = (label: Key, part: MailCheckPart): preact.JSX.Element => (
    <li class={part.ok ? 'is-ok' : 'is-bad'}>
      <strong>{tr(label)}:</strong> {part.ok ? tr('settingsMail.checkOk') : tr(MAIL_CHECK_REASON[part.reason ?? 'other'])}
    </li>
  );

  const providerLabel = (id: string): string => PROVIDERS.find((p) => p.id === id)?.label ?? tr('settingsMail.custom');
  const mxNote = (): preact.JSX.Element | null => {
    if (!form || !mx || mx.address !== form.address.trim()) return null;
    const label = mx.provider === 'zoho-other' ? tr('settingsMail.mxZohoOther') : MX_LABEL[mx.provider];
    const preset = presetOf(mx.provider);
    const matches = form.provider === mx.provider || (mx.provider === 'zoho-other' && form.provider === 'custom');
    if (matches) {
      return <div class="mst-note" role="status" data-mail-mx="match"><span>{tr(mx.picked ? 'settingsMail.mxPicked' : 'settingsMail.mxMatch', { provider: label })}</span></div>;
    }
    const microsoft = mx.provider === 'microsoft365' || mx.provider === 'outlook';
    return (
      <div class="mst-note is-warn" role="status" data-mail-mx="mismatch">
        <strong>{tr('settingsMail.mxMismatch', { provider: label, chosen: providerLabel(form.provider) })}</strong>
        {microsoft ? <span>{tr('settingsMail.mxMicrosoft')}</span> : null}
        {mx.provider === 'zoho-other' ? <span>{tr('settingsMail.mxZohoOtherHint')}</span> : null}
        {preset ? (
          <span><Button size="sm" onClick={() => patchForm({ provider: preset, providerTouched: true, imapHost: '', imapPort: '', smtpHost: '', smtpPort: '' })}>{tr('settingsMail.mxUse', { provider: label })}</Button></span>
        ) : null}
      </div>
    );
  };

  const removeAccount = (a: MailAccountSettings): void => askConfirm({
    title: tr('settingsMail.removeTitle', { name: a.name }),
    body: tr('settingsMail.removeBody'),
    action: tr('settingsMail.remove'),
    danger: true,
    onYes: async () => {
      try {
        const v = await api.mail.removeAccount(a.id);
        setView(v);
        setForm(null);
        showToast(tr('settingsMail.removed'));
      } catch { showToast(tr('settingsMail.failed')); }
    },
  });

  /** A field's help in plain words, with its id for the field's `aria-describedby`. */
  const hint = (name: string, key: Key, vars?: Record<string, string>): preact.JSX.Element => <span id={`mst-hint-${name}`} class="meta mst-hint">{tr(key, vars)}</span>;
  /** The field's help, then its error when it has one, then anything else that describes it. */
  const described = (name: string, ...more: string[]): string => [`mst-hint-${name}`, errId(name) ?? '', ...more].filter(Boolean).join(' ');
  const missing = form ? missingFields(form, {
    readOnly, server: view.signIn.server,
    hasSecret: !!(form.id && view.accounts.find((a) => a.id === form.id)?.oauth?.hasSecret),
  }) : [];
  const accountForm = form ? (
    <div ref={formRef} class="panel mst-account-form">
      <div class="mst-form-head">
        <h3>{tr(form.id ? 'settingsMail.editAccount' : 'settingsMail.addAccount')}</h3>
        <Button variant="link" type="button" onClick={closeForm}>{tr('settingsMail.cancel')}</Button>
      </div>
      <div class="mst-grid">
        <Field label={tr('settingsMail.name')}><Input required aria-invalid={!!fieldErrors.name} aria-describedby={described('name')} value={form.name} onInput={(e) => patchForm({ name: (e.target as HTMLInputElement).value })} />{hint('name', 'settingsMail.help.name')}{errText('name')}</Field>
        <Field label={tr('settingsMail.address')}><Input type="email" required aria-invalid={!!fieldErrors.address} aria-describedby={described('address')} value={form.address} onInput={(e) => patchForm({ address: (e.target as HTMLInputElement).value })} onBlur={(e) => void lookUp((e.target as HTMLInputElement).value)} />{hint('address', 'settingsMail.help.address')}{errText('address')}</Field>
        <Field label={tr('settingsMail.user')}><Input required aria-invalid={!!fieldErrors.user} aria-describedby={described('user')} value={form.user} onInput={(e) => patchForm({ user: (e.target as HTMLInputElement).value })} />{hint('user', 'settingsMail.help.user')}{errText('user')}</Field>
        {withAccount(form.provider) ? null : <Field label={tr('settingsMail.password')}><Input type="password" autocomplete="new-password" required={!form.id} aria-invalid={!!fieldErrors.password} aria-describedby={described('password', APP_PASSWORD[form.provider] ? 'mst-app-password' : '')} value={form.password} disabled={readOnly} placeholder={form.id ? tr('settingsMail.passwordKeep') : ''} onInput={(e) => patchForm({ password: (e.target as HTMLInputElement).value })} />{hint('password', APP_PASSWORD[form.provider] ? 'settingsMail.help.passwordApp' : form.id ? 'settingsMail.help.passwordEdit' : 'settingsMail.help.password')}{errText('password')}</Field>}
        <Field label={tr('settingsMail.provider')}>
          <Select aria-describedby="mst-hint-provider" value={form.provider} onChange={(e) => {
            const provider = (e.target as HTMLSelectElement).value;
            patchForm({ provider, providerTouched: true, imapHost: '', imapPort: '', smtpHost: '', smtpPort: '', advanced: provider === 'custom' || form.advanced });
          }}>
            {PROVIDERS.map((p) => <option key={p.id} value={p.id}>{p.label}</option>)}
            <option value="custom">{tr('settingsMail.custom')}</option>
          </Select>
          {hint('provider', 'settingsMail.help.provider')}
        </Field>
      </div>
      {APP_PASSWORD[form.provider] ? (
        <div id="mst-app-password" class="mst-note" data-mail-app-password={form.provider}>
          <strong>{tr('settingsMail.appPassword.title', { provider: providerLabel(form.provider) })}</strong>
          <span>{tr('settingsMail.appPassword.what', { provider: providerLabel(form.provider) })}</span>
          {APP_PASSWORD[form.provider]!.twoStep ? <span>{tr('settingsMail.appPassword.twoStep')}</span> : null}
          <span>{tr('settingsMail.appPassword.company')}</span>
          <span><a href={APP_PASSWORD[form.provider]!.url} target="_blank" rel="noopener noreferrer">{tr('settingsMail.appPassword.link', { provider: providerLabel(form.provider) })}</a></span>
        </div>
      ) : null}
      {mxNote()}
      {withAccount(form.provider) ? (
        <div class="mst-ms" data-mail-ms="form">
          <div class="mst-note"><span>{tr('settingsMail.ms.intro')}</span></div>
          <div class="mst-grid">
            <Field label={tr('settingsMail.ms.clientId')}><Input class=" mono" required autocomplete="off" spellcheck={false} aria-invalid={!!fieldErrors.clientId} aria-describedby={`mst-hint-client${errId('clientId') ? ` ${errId('clientId')}` : ''}`} value={form.clientId} placeholder="00000000-0000-0000-0000-000000000000" onInput={(e) => patchForm({ clientId: (e.target as HTMLInputElement).value })} /><span id="mst-hint-client" class="meta">{tr('settingsMail.ms.clientIdHint')}</span>{errText('clientId')}</Field>
            <Field label={tr('settingsMail.ms.tenant')}><Input class=" mono" autocomplete="off" spellcheck={false} aria-invalid={!!fieldErrors.tenant} aria-describedby={`mst-hint-tenant${errId('tenant') ? ` ${errId('tenant')}` : ''}`} value={form.tenant} placeholder={form.provider === 'outlook' ? 'consumers' : 'organizations'} onInput={(e) => patchForm({ tenant: (e.target as HTMLInputElement).value })} /><span id="mst-hint-tenant" class="meta">{tr('settingsMail.ms.tenantHint')}</span>{errText('tenant')}</Field>
            {view.signIn.server ? (
              <>
                <Field label={tr('settingsMail.ms.secret')}><Input type="password" autocomplete="new-password" disabled={readOnly} aria-invalid={!!fieldErrors.clientSecret} aria-describedby={errId('clientSecret')} value={form.clientSecret} placeholder={view.accounts.find((a) => a.id === form.id)?.oauth?.hasSecret ? tr('settingsMail.passwordKeep') : ''} onInput={(e) => patchForm({ clientSecret: (e.target as HTMLInputElement).value })} />{errText('clientSecret')}</Field>
                <Field label={tr('settingsMail.ms.expires')}><Input type="date" aria-invalid={!!fieldErrors.secretExpires} aria-describedby={`mst-hint-expires${errId('secretExpires') ? ` ${errId('secretExpires')}` : ''}`} value={form.secretExpires} onInput={(e) => patchForm({ secretExpires: (e.target as HTMLInputElement).value })} /><span id="mst-hint-expires" class="meta">{tr('settingsMail.ms.expiresHint')}</span>{errText('secretExpires')}</Field>
              </>
            ) : null}
          </div>
          <RedirectBox url={view.signIn.redirectUrl} />
          <MicrosoftGuide server={view.signIn.server} open={!form.id} adminLink={form.id ? () => void copyAdminLink(form.id!) : undefined} />
        </div>
      ) : null}
      <details class="mst-advanced" open={form.advanced} onToggle={(e) => patchForm({ advanced: (e.currentTarget as HTMLDetailsElement).open })}>
        <summary>{tr('settingsMail.serversAndMore')}</summary>
        <div class="mst-grid">
          {withAccount(form.provider) ? null : (
            <>
              <Field label={tr('settingsMail.imapHost')}><Input class=" mono" required={form.provider === 'custom'} aria-invalid={!!fieldErrors.imapHost} aria-describedby={described('imapHost')} value={form.imapHost} placeholder="imap.example.com" onInput={(e) => patchForm({ imapHost: (e.target as HTMLInputElement).value })} />{hint('imapHost', form.provider === 'custom' ? 'settingsMail.help.imapHostCustom' : 'settingsMail.help.imapHost')}{errText('imapHost')}</Field>
              <Field label={tr('settingsMail.port')}><Input class="ds-num" type="number" min="1" max="65535" aria-invalid={!!fieldErrors.imapPort} aria-describedby={described('imapPort')} value={form.imapPort} placeholder="993" onInput={(e) => patchForm({ imapPort: (e.target as HTMLInputElement).value })} />{hint('imapPort', 'settingsMail.help.port', { usual: '993' })}{errText('imapPort')}</Field>
              <Field label={tr('settingsMail.security')}><Select aria-describedby="mst-hint-imapTls" value={form.imapTls} onChange={(e) => patchForm({ imapTls: (e.target as HTMLSelectElement).value as MailServerView['tls'] })}>{TLSS.map((x) => <option key={x.id} value={x.id}>{tr(x.label)}</option>)}</Select>{hint('imapTls', 'settingsMail.help.security')}</Field>
            </>
          )}
          {withAccount(form.provider) ? null : (
            <>
              <Field label={tr('settingsMail.smtpHost')}><Input class=" mono" required={form.provider === 'custom'} aria-invalid={!!fieldErrors.smtpHost} aria-describedby={described('smtpHost')} value={form.smtpHost} placeholder="smtp.example.com" onInput={(e) => patchForm({ smtpHost: (e.target as HTMLInputElement).value })} />{hint('smtpHost', form.provider === 'custom' ? 'settingsMail.help.smtpHostCustom' : 'settingsMail.help.smtpHost')}{errText('smtpHost')}</Field>
              <Field label={tr('settingsMail.smtpPort')}><Input class="ds-num" type="number" min="1" max="65535" aria-invalid={!!fieldErrors.smtpPort} aria-describedby={described('smtpPort')} value={form.smtpPort} placeholder="587" onInput={(e) => patchForm({ smtpPort: (e.target as HTMLInputElement).value })} />{hint('smtpPort', 'settingsMail.help.smtpPort')}{errText('smtpPort')}</Field>
              <Field label={tr('settingsMail.smtpSecurity')}><Select aria-describedby="mst-hint-smtpTls" value={form.smtpTls} onChange={(e) => patchForm({ smtpTls: (e.target as HTMLSelectElement).value as MailServerView['tls'] })}>{TLSS.map((x) => <option key={x.id} value={x.id}>{tr(x.label)}</option>)}</Select>{hint('smtpTls', 'settingsMail.help.security')}</Field>
            </>
          )}
          <Field label={tr('settingsMail.authserv')}><Input class=" mono" aria-describedby="mst-hint-authserv" value={form.authservId} placeholder="mx.example.com" onInput={(e) => patchForm({ authservId: (e.target as HTMLInputElement).value })} />{hint('authserv', 'settingsMail.help.authserv')}</Field>
          <Field label={tr('settingsMail.aliases')}><Input aria-describedby="mst-hint-aliases" value={form.aliases} onInput={(e) => patchForm({ aliases: (e.target as HTMLInputElement).value })} />{hint('aliases', 'settingsMail.aliasesHint')}</Field>
          <Field label={tr('settingsMail.keepImported')}><Input class="ds-num" type="number" min="1" max="100000" required aria-invalid={!!fieldErrors.keepImported} aria-describedby={described('keepImported')} value={form.keepImported} onInput={(e) => patchForm({ keepImported: (e.target as HTMLInputElement).value })} />{hint('keepImported', 'settingsMail.help.keepImported')}{errText('keepImported')}</Field>
        </div>
        {withAccount(form.provider) ? <p class="meta">{tr('settingsMail.ms.servers')}</p> : null}
      </details>
      {accountError ? <p class="error" role="alert">{accountError}</p> : null}
      {/* What is still missing, said next to the button it keeps off; it follows what is typed. */}
      {missing.length ? <p id="mst-missing" class="meta mst-missing" role="status" data-mail-missing={missing.map((m) => m.field).join(' ')}>{tr('settingsMail.missing', { fields: missing.map((m) => tr(m.label)).join(', ') })}</p> : null}
      {check?.phase === 'checking' ? <p class="meta" role="status">{tr('settingsMail.checking')}</p> : null}
      {check?.phase === 'failed' ? (
        <div ref={checkRef} tabIndex={-1} class="mst-note is-warn mst-check" role="alert" data-mail-check="failed">
          <strong>{tr('settingsMail.checkFailedTitle')}</strong>
          <ul class="mst-check-list">
            {checkLine('settingsMail.checkReceive', check.result.receive)}
            {check.result.send ? checkLine('settingsMail.checkSend', check.result.send) : null}
          </ul>
          <span>{tr('settingsMail.checkFailedBody')}</span>
        </div>
      ) : null}
      <div class="mst-actions">
        <Button variant="primary" size="sm" disabled={busy || missing.length > 0} ariaDescribedby={missing.length ? 'mst-missing' : undefined} onClick={() => void saveAccount()}>{tr(withAccount(form.provider) && (!form.id || view.accounts.find((a) => a.id === form.id)?.password !== 'present') ? 'settingsMail.ms.signIn' : 'settingsMail.saveAccount')}</Button>
        {check?.phase === 'failed' ? <Button size="sm" disabled={busy} onClick={() => void saveAccount(true)}>{tr('settingsMail.saveAnyway')}</Button> : null}
        {form.id ? <Button size="sm" onClick={() => { const a = view.accounts.find((x) => x.id === form.id); if (a) removeAccount(a); }}>{tr('settingsMail.remove')}</Button> : null}
      </div>
    </div>
  ) : null;

  return (
    <section class="st-section mst">
      <span class="meta">{tr('settingsMail.intro')}</span>
      {readOnly ? <SecretsReadOnlyNote /> : null}

      <div class="panel mst-card">
        <h2 class="mst-title">{tr('settingsMail.accounts')}</h2>
        <p class="meta">{tr('settingsMail.accountsHint')}</p>
        <p class="meta">{tr('settingsMail.noticesHint')}</p>
        {view.accounts.length === 0 ? <EmptyNotice>{tr('settingsMail.noAccounts')}</EmptyNotice> : (
          <div class="mst-list">
            {view.accounts.map((a) => {
              const chip = chipOf(a);
              const why = a.status && troubled(a.status) && a.status.reason ? MAIL_REASONS[a.status.reason] : null;
              const missing = a.password !== 'present' || a.status?.reason === 'missing';
              // With the account: the sign-in instead of a password, and its application's notices.
              const oauth = !!a.oauth;
              const signedIn = oauth && a.password === 'present' && !(a.status?.reason && ['needs-sign-in', 'needs-admin', 'bad-app'].includes(a.status.reason));
              const expires = a.oauth?.secretExpiresAt;
              const secretSoon = !!expires && expires - Date.now() < SECRET_NOTICE_MS;
              return (
                <div key={a.id} class="mst-account" data-mail-account={a.id}>
                  <span class="mst-avatar" aria-hidden="true">{a.name.slice(0, 1).toUpperCase()}</span>
                  <span class="mst-account-main"><strong>{a.name}</strong><span class="meta">{a.address} · {oauth ? providerLabel(a.provider) : serverLine(a)}</span></span>
                  <StatusBadge tone={chip.ok ? 'green' : 'amber'}>{tr(oauth && a.password !== 'present' && !a.status?.reason ? 'mail.reason.signInChip' : chip.key)}</StatusBadge>
                  <MailNoticePicker account={a} onSaved={(accounts) => setView((old) => (old ? { ...old, accounts } : old))} />
                  {/* An account an earlier version read by POP is only passed to IMAP or removed. */}
                  {a.pop ? <><MailToImap account={a} onSettings={setView} readOnly={readOnly} onSignIn={() => void signIn(a.id)} /><Button size="sm" onClick={() => removeAccount(a)}>{tr('settingsMail.remove')}</Button></> : <>
                  {oauth && !signedIn ? <Button variant="primary" size="sm" onClick={() => void signIn(a.id)}>{tr('settingsMail.ms.signIn')}</Button> : null}
                  {oauth && a.status?.reason === 'needs-admin' ? <Button size="sm" onClick={() => void copyAdminLink(a.id)}>{tr('settingsMail.ms.copyAdmin')}</Button> : null}
                  {a.status && troubled(a.status) && !oauth ? <Button size="sm" onClick={() => void retryAccount(a)}>{tr('settingsMail.retry')}</Button> : null}
                  {oauth && signedIn && a.status && troubled(a.status) ? <Button size="sm" onClick={() => void retryAccount(a)}>{tr('settingsMail.retry')}</Button> : null}
                  <Button size="sm" ariaDisabled={checkingNow !== null || (readOnly && a.password !== 'present' && !oauth)} ariaBusy={checkingNow === a.id} onClick={() => void checkNowAccount(a)}>{checkingNow === a.id ? tr('mail.checking') : tr('mail.checkNow')}</Button>
                  <Button size="sm" disabled={!canEdit(a, readOnly)} onClick={(e) => beginEdit(a, e.currentTarget as HTMLElement)}>{tr(missing && !oauth ? 'settingsMail.setPassword' : 'settingsMail.editAccount')}</Button>
                  {oauth && signedIn ? <Button size="sm" onClick={() => void signOut(a)}>{tr('settingsMail.ms.signOut')}</Button> : null}</>}
                  {why ? (
                    <p class="meta mst-account-why">{tr(why.title, { name: a.name })}{why.hint ? ` ${tr(why.hint)}` : ''}</p>
                  ) : null}
                  {secretSoon ? <p class="meta mst-account-why" data-mail-secret="soon">{tr(expires! < Date.now() ? 'settingsMail.ms.secretExpired' : 'settingsMail.ms.secretSoon', { day: dayOf(expires) })}</p> : null}
                  {signInLink?.id === a.id && !signedIn ? <p class="meta mst-account-link">{tr('settingsMail.ms.blocked')} <a href={signInLink.url} target="_blank" rel="noopener noreferrer">{tr('settingsMail.ms.openPage')}</a></p> : null}
                  <MailSignatures account={a} readOnly={readOnly} onSaved={(accounts) => setView((old) => (old ? { ...old, accounts } : old))} />
                </div>
              );
            })}
          </div>
        )}
        {accountForm ?? <div class="mst-actions"><Button size="sm" disabled={readOnly} onClick={(e) => beginAdd(e.currentTarget as HTMLElement)}>{tr('settingsMail.addAccount')}</Button></div>}
      </div>

      <MailAiCards view={view} onSaved={setView} />
    </section>
  );
}
