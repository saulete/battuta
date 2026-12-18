import { useEffect, useRef, useState } from 'preact/hooks';
import { appState, t } from '../store.ts';
import { api, ApiError } from '../api.ts';
import { ModelMenu } from '../components/ModelPicker.tsx';
import { ModelText } from '../components/ModelText.tsx';
import { Pill } from '../components/Pill.tsx';
import { ClassifyError, MailSettingsUnusable, SecretsReadOnlyNote } from './settings-mail-notes.tsx';
import { labelOf, opencodeFreeList, readyAssistant } from '../models.ts';
import { showToast } from '../toast.ts';
import { askConfirm } from '../confirm.ts';
import { EmptyNotice, Button, Field, Input, Select, StatusBadge, Switch, TextArea } from '../design/primitives.tsx';
import type { MailAccountSettings, MailCheckPart, MailCheckView, MailHostProvider, MailServerView, MailSettingsView } from '../../../src/shared/mail.ts';
import type { Key } from '../../../src/shared/i18n/t.ts';
import { MAIL_CHECK_REASON, MAIL_REASONS, troubled } from '../mail-reasons.ts';
import { MailFiltersCard } from '../components/mail/filters.tsx';
import { MailTagsCard } from './settings-mail-tags.tsx';
import { mailLive } from '../mail.ts';
import { copyText, MicrosoftGuide, RedirectBox } from './MailMicrosoftGuide.tsx';
import { MailToImap, TLSS } from './MailToImap.tsx';
import { MailNoticePicker } from './settings-mail-notices.tsx';
import { MailLimits, limitsDraftOf, mailLimitsOf, type MailLimitsDraft } from './MailLimits.tsx';
import { MailAccountOptions } from './MailAccountOptions.tsx';
import { APP_PASSWORD, MX_LABEL, PROVIDERS, presetOf, withAccount } from './settings-mail-providers.ts';
import { SECRET_NOTICE_MS, asciiDomain, checkOk, chipOf, dayOf, draftOf, editAccount, emptyAccount, int, lines, missingFields, msOf, number, serverLine, type AccountDraft, type RulesDraft, type SettingsErrors } from './settings-mail-form.ts';
import './settings-mail.css';

/** Ajustes › Correo: accounts, classification, rules and limits; the mailbox permissions come later. */
export function MailSettingsSection() {
  const tr = t.value;
  const [view, setView] = useState<MailSettingsView | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [form, setForm] = useState<AccountDraft | null>(null);
  const [accountError, setAccountError] = useState('');
  const [fieldErrors, setFieldErrors] = useState<Record<string, Key>>({});
  const [settingsErrors, setSettingsErrors] = useState<SettingsErrors>({});
  const formRef = useRef<HTMLDivElement>(null);
  const openerRef = useRef<HTMLElement | null>(null);
  const checkRef = useRef<HTMLDivElement>(null);
  /** The last check of the open form: running, or what it found when it did not get in. */
  const [check, setCheck] = useState<{ phase: 'checking' } | { phase: 'failed'; result: MailCheckView } | null>(null);
  /** Where the typed address's mail lives (its MX), and whether that picked the provider. */
  const [mx, setMx] = useState<{ provider: MailHostProvider; address: string; picked: boolean } | null>(null);
  /** The last Microsoft page opened, shown as a link in case the browser blocked the new tab. */
  const [signInLink, setSignInLink] = useState<{ id: string; url: string } | null>(null);
  const formKey = form ? (form.id ?? 'new') : '';
  const errId = (key: string): string | undefined => (fieldErrors[key] ? `mst-err-${key}` : undefined);
  const errText = (key: string): preact.JSX.Element | null => {
    const message = fieldErrors[key];
    if (!message) return null;
    return <span id={`mst-err-${key}`} class="error">{tr(message)}</span>;
  };
  const [model, setModel] = useState('');
  const [modelMenu, setModelMenu] = useState(false);
  const [tokens, setTokens] = useState('200000');
  const [ask, setAsk] = useState<'little' | 'normal' | 'much'>('normal');
  const [reviewDays, setReviewDays] = useState('14');
  const [criteria, setCriteria] = useState('');
  const [rules, setRules] = useState<RulesDraft>({ auto: true, spam: true, auth: true, blocked: true, self: true, serviceToModel: true, written: true, blockedText: '', correctionsText: '' });
  const [limits, setLimits] = useState<MailLimitsDraft>({ accounts: '20', folders: '200', perFolder: '1000', bodyDays: '30' });
  /** Respuestas: the model for drafts (none by default), the person's voice, the switch and the caps. */
  const [reply, setReply] = useState({ model: '', instructions: '', auto: true, saveSent: true, perSender: '10', burst: '15', tokens: '200000' });
  const [replyMenu, setReplyMenu] = useState(false);
  const patchReply = (patch: Partial<typeof reply>): void => { setReply({ ...reply, ...patch }); setDirty(true); };

  const reset = (v: MailSettingsView): void => {
    setReply({
      model: v.reply.model ?? '', instructions: v.reply.instructions, auto: v.reply.auto, saveSent: v.reply.saveSent,
      perSender: String(v.reply.perSenderPerHour), burst: String(v.reply.burstSeconds), tokens: String(v.reply.maxTokens),
    });
    setModel(v.classify.model ?? '');
    setTokens(String(v.classify.budget.maxTokens));
    setAsk(v.classify.ask);
    setReviewDays(String(v.classify.reviewDays));
    setCriteria(v.criteria);
    setRules({
      auto: v.rules.auto, spam: v.rules.spam, auth: v.rules.auth, blocked: v.rules.blocked, self: v.rules.self,
      serviceToModel: v.rules.serviceToModel, written: v.rules.written,
      blockedText: v.rules.blockedSenders.map((s) => s.value).join('\n'),
      correctionsText: v.corrections.map((c) => c.value).join('\n'),
    });
    setLimits(limitsDraftOf(v.limits));
    setFieldErrors({});
    setSettingsErrors({});
    setDirty(false);
  };
  const load = (): void => {
    setLoadFailed(false);
    void api.mail.settings().then((v) => { setView(v); reset(v); }, () => setLoadFailed(true));
  };
  useEffect(load, []);
  /** Only the accounts' lines: what the person is writing in the other cards is left alone. */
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
  useEffect(() => {
    if (!form) return;
    const frame = requestAnimationFrame(() => {
      formRef.current?.querySelector<HTMLInputElement>('input')?.focus();
    });
    return () => cancelAnimationFrame(frame);
  }, [formKey]);

  if (loadFailed) return <p class="error" role="alert">{tr('settingsMail.loadFailed')}</p>;
  if (!view) return null;
  const readOnly = view.secretsReadOnly;
  if (view.state === 'off') return <p class="error" role="alert">{tr('settingsMail.off')}</p>;
  if (view.state === 'version' || view.state === 'unreadable') return <MailSettingsUnusable state={view.state} />;

  const save = async (): Promise<void> => {
    if (busy) return;
    const invalid: SettingsErrors = {};
    if (int(tokens, 1, 2_000_000) === null) invalid.tokens = 'settingsMail.fieldBudget';
    if (int(reply.perSender, 1, 100) === null) invalid.perSender = 'settingsMail.reply.fieldPerSender';
    if (int(reply.burst, 1, 600) === null) invalid.burst = 'settingsMail.reply.fieldBurst';
    if (int(reply.tokens, 1_000, 2_000_000) === null) invalid.replyTokens = 'settingsMail.reply.fieldTokens';
    const limitValues = mailLimitsOf(limits);
    if (!limitValues) invalid.limits = 'settingsMail.limitsRange';
    setSettingsErrors(invalid);
    if (Object.keys(invalid).length) {
      requestAnimationFrame(() => {
        document.querySelector<HTMLElement>('[data-mail-settings-invalid="true"]')?.focus();
      });
      return;
    }
    const correctionValues = lines(rules.correctionsText);
    if (correctionValues.some((value) => !/^[^\s@]+@[^\s@]+$/.test(value))) {
      showToast(tr('settingsMail.correctionInvalid'));
      return;
    }
    const before = new Map(view.corrections.map((c) => [c.value.toLowerCase(), c.important]));
    const blocked: { value: string; kind: 'address' | 'domain' }[] = [];
    for (const raw of lines(rules.blockedText)) {
      const value = raw.trim();
      if (value.startsWith('@') || !value.includes('@')) {
        const domain = asciiDomain(value.replace(/^@/, ''));
        if (!domain) { showToast(tr('settingsMail.blockedInvalid')); return; }
        blocked.push({ value: `@${domain}`, kind: 'domain' });
      } else if (/^[^\s@]+@[^\s@]+$/.test(value)) {
        blocked.push({ value, kind: 'address' });
      } else {
        showToast(tr('settingsMail.blockedInvalid'));
        return;
      }
    }
    setBusy(true);
    try {
      const v = await api.mail.saveSettings({
        criteria,
        classify: { model: model.trim() ? model.trim() : null, budget: { maxTokens: number(tokens, 200_000) }, ask, reviewDays: number(reviewDays, 14) },
        rules: {
          auto: rules.auto, spam: rules.spam, auth: rules.auth, blocked: rules.blocked, self: rules.self,
          serviceToModel: rules.serviceToModel, written: rules.written,
          blockedSenders: blocked,
        },
        corrections: correctionValues.map((value) => ({ value, important: before.get(value.toLowerCase()) ?? true })),
        limits: limitValues!,
        reply: {
          model: reply.model.trim() ? reply.model.trim() : null,
          instructions: reply.instructions,
          auto: reply.auto,
          saveSent: reply.saveSent,
          perSenderPerHour: number(reply.perSender, 10),
          burstSeconds: number(reply.burst, 15),
          maxTokens: number(reply.tokens, 200_000),
        },
      });
      setView(v);
      reset(v);
      showToast(tr('settingsMail.saved'));
    } catch {
      showToast(tr('settingsMail.failed'));
    } finally { setBusy(false); }
  };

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

  const [checkingNow, setCheckingNow] = useState<string | null>(null);
  const checkingRef = useRef(false);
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
        reset(v);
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
      reset(v);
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
        reset(v);
        setForm(null);
        showToast(tr('settingsMail.removed'));
      } catch { showToast(tr('settingsMail.failed')); }
    },
  });

  const ready = appState.value?.ready ?? [], menuAssistant = readyAssistant(ready);
  const freeRefs = new Set((opencodeFreeList.value?.models ?? []).map((m) => m.value));
  const isFree = (ref: string): boolean => !!ref && (ref.startsWith('opencode/') || freeRefs.has(ref));
  const freeChosen = isFree(model);
  /** A number field of the Respuestas card, with its error and its help. */
  const replyNumber = (key: 'perSender' | 'burst' | 'tokens', label: Key, hint: Key, min: number, max: number): preact.JSX.Element => {
    const error = settingsErrors[key === 'tokens' ? 'replyTokens' : key];
    const id = `mst-reply-${key}`;
    return (
      <Field label={tr(label)}>
        <Input
          class="ds-num" type="number" required min={String(min)} max={String(max)}
          data-mail-settings-invalid={!!error} aria-invalid={!!error} aria-describedby={`${error ? `${id}-err ` : ''}${id}-hint`}
          value={reply[key]} onInput={(e) => patchReply({ [key]: (e.target as HTMLInputElement).value })}
        />
        {error ? <span id={`${id}-err`} class="error">{tr(error)}</span> : null}
        <span id={`${id}-hint`} class="meta">{tr(hint)}</span>
      </Field>
    );
  };

  const setRule = (key: 'auto' | 'spam' | 'auth' | 'blocked' | 'self' | 'serviceToModel' | 'written'): void => {
    setRules({ ...rules, [key]: !rules[key] });
    setDirty(true);
  };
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
        <summary>{tr('settingsMail.advanced')}</summary>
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
                  <Button size="sm" disabled={readOnly && a.password !== 'present' && !oauth} onClick={(e) => beginEdit(a, e.currentTarget as HTMLElement)}>{tr(missing && !oauth ? 'settingsMail.setPassword' : 'settingsMail.editAccount')}</Button>
                  {oauth && signedIn ? <Button size="sm" onClick={() => void signOut(a)}>{tr('settingsMail.ms.signOut')}</Button> : null}</>}
                  {why ? (
                    <p class="meta mst-account-why">{tr(why.title, { name: a.name })}{why.hint ? ` ${tr(why.hint)}` : ''}</p>
                  ) : null}
                  {secretSoon ? <p class="meta mst-account-why" data-mail-secret="soon">{tr(expires! < Date.now() ? 'settingsMail.ms.secretExpired' : 'settingsMail.ms.secretSoon', { day: dayOf(expires) })}</p> : null}
                  {signInLink?.id === a.id && !signedIn ? <p class="meta mst-account-link">{tr('settingsMail.ms.blocked')} <a href={signInLink.url} target="_blank" rel="noopener noreferrer">{tr('settingsMail.ms.openPage')}</a></p> : null}
                  <MailAccountOptions account={a} readOnly={readOnly} onSaved={(accounts) => setView((old) => (old ? { ...old, accounts } : old))} />
                </div>
              );
            })}
          </div>
        )}
        {accountForm ?? <div class="mst-actions"><Button size="sm" disabled={readOnly} onClick={(e) => beginAdd(e.currentTarget as HTMLElement)}>{tr('settingsMail.addAccount')}</Button></div>}
      </div>

      <div class="panel mst-card">
        <h2 class="mst-title">{tr('settingsMail.classification')}</h2>
        <div class="mst-grid">
          <Field labelFor={false} label={tr('settingsMail.model')}>
            <div class="mst-model">
              <Pill label={model ? <ModelText text={labelOf(model)} /> : tr('settingsMail.modelNone')} what={tr('settingsMail.model')} open={modelMenu} onToggle={setModelMenu} menuCls="model-menu">
                <ModelMenu
                  value={model || null}
                  assistant={menuAssistant}
                  also={ready.find((a) => a !== menuAssistant)}
                  noneLabel={tr('settingsMail.modelNone')}
                  onNone={() => { setModel(''); setDirty(true); setModelMenu(false); }}
                  onPick={(ref) => { setModel(ref); setDirty(true); setModelMenu(false); }}
                />
              </Pill>
            </div>
            <span class="meta">{tr('settingsMail.modelHint')}</span>
          </Field>
          <Field label={tr('settingsMail.budget')}><Input class="ds-num" type="number" required min="1" max="2000000" data-mail-settings-invalid={!!settingsErrors.tokens} aria-invalid={!!settingsErrors.tokens} aria-describedby={settingsErrors.tokens ? 'mst-err-budget' : undefined} value={tokens} onInput={(e) => { setTokens((e.target as HTMLInputElement).value); setDirty(true); }} />{settingsErrors.tokens ? <span id="mst-err-budget" class="error">{settingsErrors.tokens ? tr(settingsErrors.tokens) : null}</span> : null}</Field>
        </div>
        <div class="mst-rule">
          <Switch checked={rules.serviceToModel} onChange={() => setRule('serviceToModel')} aria-label={tr('settingsMail.serviceToModel')} />
          <span>{tr('settingsMail.serviceToModel')}</span>
        </div>
        <p class="meta">{tr('settingsMail.serviceToModelHint')}</p>
        <div class="mst-grid">
          <Field label={tr('settingsMail.ask')}>
            <Select value={ask} onChange={(e) => { setAsk((e.currentTarget as HTMLSelectElement).value as typeof ask); setDirty(true); }}>
              <option value="little">{tr('settingsMail.askLittle')}</option>
              <option value="normal">{tr('settingsMail.askNormal')}</option>
              <option value="much">{tr('settingsMail.askMuch')}</option>
            </Select>
            <span class="meta">{tr('settingsMail.askHint')}</span>
          </Field>
          <Field label={tr('settingsMail.reviewDays')}>
            <Select value={reviewDays} onChange={(e) => { setReviewDays((e.currentTarget as HTMLSelectElement).value); setDirty(true); }}>
              {['7', '14', '30'].includes(reviewDays) ? null : <option value={reviewDays}>{tr('settingsMail.reviewDaysN', { n: reviewDays })}</option>}
              <option value="7">{tr('settingsMail.reviewDays7')}</option>
              <option value="14">{tr('settingsMail.reviewDays14')}</option>
              <option value="30">{tr('settingsMail.reviewDays30')}</option>
            </Select>
            <span class="meta">{tr('settingsMail.reviewDaysHint')}</span>
          </Field>
        </div>
        <Field label={tr('settingsMail.criteria')}><TextArea rows={4} maxLength={4000} value={criteria} onInput={(e) => { setCriteria((e.target as HTMLTextAreaElement).value); setDirty(true); }} /><span class="meta">{tr('settingsMail.criteriaHint', { n: criteria.length })}</span></Field>
        <div class="mst-note"><strong>{tr('settingsMail.whatLeaves')}</strong><span>{tr('settingsMail.whatLeavesBody')}</span></div>
        {freeChosen ? <div class="mst-note is-warn"><strong>{tr('settingsMail.freeTitle')}</strong><span>{tr('settingsMail.freeBody')}</span></div> : null}
      </div>

      <div class="panel mst-card">
        <h2 class="mst-title">{tr('settingsMail.rules')}</h2>
        {([
          ['auto', 'settingsMail.ruleAuto'],
          ['spam', 'settingsMail.ruleSpam'],
          ['auth', 'settingsMail.ruleAuth'],
          ['self', 'settingsMail.ruleSelf'],
          ['blocked', 'settingsMail.ruleBlocked'],
          ['written', 'settingsMail.ruleWritten'],
        ] as const).map(([key, label]) => (
          <div key={key} class="mst-rule">
            <Switch checked={rules[key]} onChange={() => setRule(key)} aria-label={tr(label)} />
            <span>{tr(label)}</span>
          </div>
        ))}
        <p class="meta">{tr('settingsMail.ruleWrittenHint')}</p>
        {!view.accounts.some((a) => a.authservId) ? <p class="meta">{tr('settingsMail.authservRuleHint')}</p> : null}
        <div class="mst-grid">
          <Field label={tr('settingsMail.blocked')}><TextArea rows={3} value={rules.blockedText} onInput={(e) => { setRules({ ...rules, blockedText: (e.target as HTMLTextAreaElement).value }); setDirty(true); }} /><span class="meta">{tr('settingsMail.blockedHint')}</span></Field>
          <Field label={tr('settingsMail.corrections')}><TextArea rows={3} value={rules.correctionsText} onInput={(e) => { setRules({ ...rules, correctionsText: (e.target as HTMLTextAreaElement).value }); setDirty(true); }} /><span class="meta">{tr('settingsMail.correctionsHint')}</span></Field>
        </div>
        <details class="mst-advanced">
          <summary>{tr('settingsMail.rulesHelpTitle')}</summary>
          <p class="meta">{tr('settingsMail.rulesHelpBody')}</p>
        </details>
      </div>

      <MailTagsCard readOnly={readOnly} />

      <MailFiltersCard accounts={view.accounts} readOnly={readOnly} />

      <div class="panel mst-card" data-mail-settings="reply">
        <h2 class="mst-title">{tr('settingsMail.reply.title')}</h2>
        <Field labelFor={false} label={tr('settingsMail.reply.model')}>
          <div class="mst-model">
            <Pill label={reply.model ? <ModelText text={labelOf(reply.model)} /> : tr('settingsMail.reply.modelNone')} what={tr('settingsMail.reply.model')} open={replyMenu} onToggle={setReplyMenu} menuCls="model-menu">
              <ModelMenu
                value={reply.model || null}
                assistant={menuAssistant}
                also={ready.find((a) => a !== menuAssistant)}
                noneLabel={tr('settingsMail.reply.modelNone')}
                onNone={() => { patchReply({ model: '' }); setReplyMenu(false); }}
                onPick={(ref) => { patchReply({ model: ref }); setReplyMenu(false); }}
              />
            </Pill>
          </div>
          <span class="meta">{tr('settingsMail.reply.modelHint')}</span>
        </Field>
        <Field label={tr('settingsMail.reply.instructions')}><TextArea rows={3} maxLength={3000} value={reply.instructions} onInput={(e) => patchReply({ instructions: (e.target as HTMLTextAreaElement).value })} /><span class="meta">{tr('settingsMail.reply.instructionsHint', { n: reply.instructions.length })}</span></Field>
        <div class="mst-rule">
          <Switch checked={reply.auto} onChange={(on) => patchReply({ auto: on })} aria-label={tr('settingsMail.reply.auto')} aria-describedby="mst-reply-auto-hint" />
          <span>{tr('settingsMail.reply.auto')}</span>
        </div>
        <p id="mst-reply-auto-hint" class="meta">{tr(reply.model ? 'settingsMail.reply.autoHint' : 'settingsMail.reply.autoNoModel')}</p>
        <div class="mst-rule">
          <Switch checked={reply.saveSent} onChange={(on) => patchReply({ saveSent: on })} aria-label={tr('settingsMail.reply.saveSent')} aria-describedby="mst-reply-save-hint" />
          <span>{tr('settingsMail.reply.saveSent')}</span>
        </div>
        <p id="mst-reply-save-hint" class="meta">{tr('settingsMail.reply.saveSentHint')}</p>
        <div class="mst-note"><strong>{tr('settingsMail.whatLeaves')}</strong><span>{tr('settingsMail.reply.whatLeaves')}</span></div>
        {isFree(reply.model) ? <div class="mst-note is-warn"><strong>{tr('settingsMail.freeTitle')}</strong><span>{tr('settingsMail.freeBody')}</span></div> : null}
        <details class="mst-advanced" open={!!(settingsErrors.perSender || settingsErrors.burst || settingsErrors.replyTokens)}>
          <summary>{tr('settingsMail.reply.advanced')}</summary>
          <div class="mst-grid">
            {replyNumber('perSender', 'settingsMail.reply.perSender', 'settingsMail.reply.perSenderHint', 1, 100)}
            {replyNumber('burst', 'settingsMail.reply.burst', 'settingsMail.reply.burstHint', 1, 600)}
            {replyNumber('tokens', 'settingsMail.reply.tokens', 'settingsMail.reply.tokensHint', 1_000, 2_000_000)}
          </div>
        </details>
      </div>

      <MailLimits draft={limits} onChange={(patch) => { setLimits({ ...limits, ...patch }); setDirty(true); }} error={settingsErrors.limits} />

      {view.classifyError ? <ClassifyError error={view.classifyError} /> : null}
      <div class="mst-actions">
        <Button variant="primary" size="sm" disabled={busy || !dirty} onClick={() => void save()}>{tr('settingsMail.save')}</Button>
      </div>
      <p class="meta mst-later">{tr('settingsMail.later')}</p>
    </section>
  );
}
