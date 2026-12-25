import { useState } from 'preact/hooks';
import type { MailSettingsView } from '../../../src/shared/mail.ts';
import { api } from '../api.ts';
import { Button, Field, Select, Switch, TextArea } from '../design/primitives.tsx';
import { t } from '../store.ts';
import { showToast } from '../toast.ts';
import { useUnsaved } from './settings-general.ts';
import { asciiDomain, lines, number, type RulesDraft } from './settings-mail-form.ts';
import { useMailSettings } from './settings-mail-load.tsx';
import { WhatLeaves } from './settings-mail-notes.tsx';
import './settings-mail.css';

/** Ajustes › Avanzado › Reglas del correo: what is decided without the model, and how much it asks. */
export function MailRulesSection(): preact.JSX.Element | null {
  const { view, setView, instead } = useMailSettings();
  return view && !instead ? <RulesForm view={view} onSaved={setView} /> : instead;
}

const rulesOf = (v: MailSettingsView): RulesDraft => ({
  auto: v.rules.auto, spam: v.rules.spam, auth: v.rules.auth, blocked: v.rules.blocked, self: v.rules.self,
  serviceToModel: v.rules.serviceToModel, written: v.rules.written,
  blockedText: v.rules.blockedSenders.map((s) => s.value).join('\n'),
  correctionsText: v.corrections.map((c) => c.value).join('\n'),
});

function RulesForm({ view, onSaved }: { view: MailSettingsView; onSaved: (view: MailSettingsView) => void }): preact.JSX.Element {
  const tr = t.value;
  const [busy, setBusy] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [ask, setAsk] = useState(view.classify.ask);
  const [reviewDays, setReviewDays] = useState(String(view.classify.reviewDays));
  const [rules, setRules] = useState<RulesDraft>(rulesOf(view));
  useUnsaved(dirty);
  const setRule = (key: 'auto' | 'spam' | 'auth' | 'blocked' | 'self' | 'serviceToModel' | 'written'): void => {
    setRules({ ...rules, [key]: !rules[key] });
    setDirty(true);
  };
  const save = async (): Promise<void> => {
    if (busy) return;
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
        classify: { ask, reviewDays: number(reviewDays, 14) },
        rules: {
          auto: rules.auto, spam: rules.spam, auth: rules.auth, blocked: rules.blocked, self: rules.self,
          serviceToModel: rules.serviceToModel, written: rules.written,
          blockedSenders: blocked,
        },
        corrections: correctionValues.map((value) => ({ value, important: before.get(value.toLowerCase()) ?? true })),
      });
      setRules(rulesOf(v));
      setDirty(false);
      onSaved(v);
      showToast(tr('settingsMail.saved'));
    } catch {
      showToast(tr('settingsMail.failed'));
    } finally { setBusy(false); }
  };
  return (
    <section class="st-section mst">
      <div class="panel mst-card">
        <h2 class="mst-title">{tr('settingsMail.askTitle')}</h2>
        <div class="mst-rule">
          <Switch checked={rules.serviceToModel} onChange={() => setRule('serviceToModel')} aria-label={tr('settingsMail.serviceToModel')} />
          <span>{tr('settingsMail.serviceToModel')}</span>
        </div>
        <p class="meta">{tr('settingsMail.serviceToModelHint')}</p>
        <WhatLeaves model={view.classify.model ?? ''} />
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
      <div class="mst-actions">
        <Button variant="primary" size="sm" disabled={busy || !dirty} onClick={() => void save()}>{tr('settingsMail.save')}</Button>
      </div>
    </section>
  );
}
