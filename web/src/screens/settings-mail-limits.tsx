import { useState } from 'preact/hooks';
import type { MailSettingsView } from '../../../src/shared/mail.ts';
import type { Key } from '../../../src/shared/i18n/t.ts';
import { api } from '../api.ts';
import { MailFiltersCard } from '../components/mail/filters.tsx';
import { Button, Field, Input, Switch } from '../design/primitives.tsx';
import { t } from '../store.ts';
import { showToast } from '../toast.ts';
import { MailAccountFolders } from './MailAccountFolders.tsx';
import { MailLimits, limitsDraftOf, mailLimitsOf, type MailLimitsDraft } from './MailLimits.tsx';
import { useUnsaved } from './settings-general.ts';
import { int, number, type SettingsErrors } from './settings-mail-form.ts';
import { useMailSettings } from './settings-mail-load.tsx';
import { MailTagsCard } from './settings-mail-tags.tsx';
import './settings-mail.css';

/** Ajustes › Avanzado › Etiquetas del correo. */
export function MailTagsSection(): preact.JSX.Element | null {
  const { view, instead } = useMailSettings();
  return view && !instead ? <section class="st-section mst"><MailTagsCard readOnly={view.secretsReadOnly} /></section> : instead;
}

/** Ajustes › Avanzado › Filtros del correo. */
export function MailFiltersSection(): preact.JSX.Element | null {
  const { view, instead } = useMailSettings();
  return view && !instead ? <section class="st-section mst"><MailFiltersCard accounts={view.accounts} readOnly={view.secretsReadOnly} /></section> : instead;
}

/**
 * Ajustes › Avanzado › Topes, gasto y carpetas del correo: the tokens a day of the classification and of
 * the drafts, how the drafts are paced, the copy of what is sent, the caps per person, and the folders
 * each account reads (each one saved as it is ticked).
 */
export function MailLimitsSection(): preact.JSX.Element | null {
  const { view, setView, instead } = useMailSettings();
  return view && !instead ? <LimitsForm view={view} onView={setView} /> : instead;
}

const replyOf = (v: MailSettingsView) => ({
  saveSent: v.reply.saveSent, perSender: String(v.reply.perSenderPerHour), burst: String(v.reply.burstSeconds), tokens: String(v.reply.maxTokens),
});

function LimitsForm({ view, onView }: { view: MailSettingsView; onView: (view: MailSettingsView) => void }): preact.JSX.Element {
  const tr = t.value;
  const [busy, setBusy] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [settingsErrors, setSettingsErrors] = useState<SettingsErrors>({});
  const [tokens, setTokens] = useState(String(view.classify.budget.maxTokens));
  const [limits, setLimits] = useState<MailLimitsDraft>(limitsDraftOf(view.limits));
  const [reply, setReply] = useState(replyOf(view));
  const patchReply = (patch: Partial<typeof reply>): void => { setReply({ ...reply, ...patch }); setDirty(true); };
  useUnsaved(dirty);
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
    setBusy(true);
    try {
      const v = await api.mail.saveSettings({
        classify: { budget: { maxTokens: number(tokens, 200_000) } },
        limits: limitValues!,
        reply: {
          saveSent: reply.saveSent,
          perSenderPerHour: number(reply.perSender, 10),
          burstSeconds: number(reply.burst, 15),
          maxTokens: number(reply.tokens, 200_000),
        },
      });
      setTokens(String(v.classify.budget.maxTokens));
      setLimits(limitsDraftOf(v.limits));
      setReply(replyOf(v));
      setDirty(false);
      onView(v);
      showToast(tr('settingsMail.saved'));
    } catch {
      showToast(tr('settingsMail.failed'));
    } finally { setBusy(false); }
  };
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

  return (
    <section class="st-section mst">
      <div class="panel mst-card">
        <h2 class="mst-title">{tr('settingsMail.spend')}</h2>
        <div class="mst-grid">
          <Field label={tr('settingsMail.budget')}><Input class="ds-num" type="number" required min="1" max="2000000" data-mail-settings-invalid={!!settingsErrors.tokens} aria-invalid={!!settingsErrors.tokens} aria-describedby={`${settingsErrors.tokens ? 'mst-err-budget ' : ''}mst-budget-hint`} value={tokens} onInput={(e) => { setTokens((e.target as HTMLInputElement).value); setDirty(true); }} />{settingsErrors.tokens ? <span id="mst-err-budget" class="error">{tr(settingsErrors.tokens)}</span> : null}<span id="mst-budget-hint" class="meta">{tr('settingsMail.budgetHint')}</span></Field>
          {replyNumber('tokens', 'settingsMail.reply.tokens', 'settingsMail.reply.tokensHint', 1_000, 2_000_000)}
        </div>
      </div>
      <div class="panel mst-card" data-mail-settings="reply">
        <h2 class="mst-title">{tr('settingsMail.sending')}</h2>
        <div class="mst-grid">
          {replyNumber('perSender', 'settingsMail.reply.perSender', 'settingsMail.reply.perSenderHint', 1, 100)}
          {replyNumber('burst', 'settingsMail.reply.burst', 'settingsMail.reply.burstHint', 1, 600)}
        </div>
        <div class="mst-rule">
          <Switch checked={reply.saveSent} onChange={(on) => patchReply({ saveSent: on })} aria-label={tr('settingsMail.reply.saveSent')} aria-describedby="mst-reply-save-hint" />
          <span>{tr('settingsMail.reply.saveSent')}</span>
        </div>
        <p id="mst-reply-save-hint" class="meta">{tr('settingsMail.reply.saveSentHint')}</p>
      </div>
      <MailLimits draft={limits} onChange={(patch) => { setLimits({ ...limits, ...patch }); setDirty(true); }} error={settingsErrors.limits} />
      <div class="mst-actions">
        <Button variant="primary" size="sm" disabled={busy || !dirty} onClick={() => void save()}>{tr('settingsMail.save')}</Button>
      </div>
      <div class="panel mst-card">
        <h2 class="mst-title">{tr('settingsMail.foldersTitle')}</h2>
        <p class="meta">{tr('settingsMail.foldersReadHint')}</p>
        {view.accounts.map((a) => <MailAccountFolders key={a.id} account={a} readOnly={view.secretsReadOnly} onSaved={(accounts) => onView({ ...view, accounts })} />)}
      </div>
    </section>
  );
}
