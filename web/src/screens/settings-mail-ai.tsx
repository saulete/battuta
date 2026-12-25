import { useState } from 'preact/hooks';
import type { MailSettingsView } from '../../../src/shared/mail.ts';
import { api } from '../api.ts';
import { ModelMenu } from '../components/ModelPicker.tsx';
import { ModelText } from '../components/ModelText.tsx';
import { Pill } from '../components/Pill.tsx';
import { Button, Field, Switch, TextArea } from '../design/primitives.tsx';
import { labelOf, readyAssistant } from '../models.ts';
import { appState, t } from '../store.ts';
import { showToast } from '../toast.ts';
import { useUnsaved } from './settings-general.ts';
import { ClassifyError, WhatLeaves } from './settings-mail-notes.tsx';

/**
 * Ajustes › Correo: the AI of the mail. Which model reads it and by which criteria, which one writes the
 * drafts and how the person writes. It saves only what it shows; the rules, the daily tokens and the
 * caps are in «Avanzado».
 */
export function MailAiCards({ view, onSaved }: { view: MailSettingsView; onSaved: (view: MailSettingsView) => void }): preact.JSX.Element {
  const tr = t.value;
  const [busy, setBusy] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [model, setModel] = useState(view.classify.model ?? '');
  const [modelMenu, setModelMenu] = useState(false);
  const [criteria, setCriteria] = useState(view.criteria);
  const [reply, setReply] = useState({ model: view.reply.model ?? '', instructions: view.reply.instructions, auto: view.reply.auto });
  const [replyMenu, setReplyMenu] = useState(false);
  const patchReply = (patch: Partial<typeof reply>): void => { setReply({ ...reply, ...patch }); setDirty(true); };
  useUnsaved(dirty);
  const ready = appState.value?.ready ?? [], menuAssistant = readyAssistant(ready);
  const save = async (): Promise<void> => {
    if (busy) return;
    setBusy(true);
    try {
      const v = await api.mail.saveSettings({
        criteria,
        classify: { model: model.trim() || null },
        reply: { model: reply.model.trim() || null, instructions: reply.instructions, auto: reply.auto },
      });
      setCriteria(v.criteria);
      setDirty(false);
      onSaved(v);
      showToast(tr('settingsMail.saved'));
    } catch {
      showToast(tr('settingsMail.failed'));
    } finally { setBusy(false); }
  };
  return (
    <>
      <div class="panel mst-card">
        <h2 class="mst-title">{tr('settingsMail.classification')}</h2>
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
        <Field label={tr('settingsMail.criteria')}><TextArea rows={4} maxLength={4000} value={criteria} onInput={(e) => { setCriteria((e.target as HTMLTextAreaElement).value); setDirty(true); }} /><span class="meta">{tr('settingsMail.criteriaHint', { n: criteria.length })}</span></Field>
        <WhatLeaves model={model} />
      </div>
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
        <WhatLeaves model={reply.model} what="settingsMail.reply.whatLeaves" />
      </div>
      {view.classifyError ? <ClassifyError error={view.classifyError} /> : null}
      <div class="mst-actions">
        <Button variant="primary" size="sm" disabled={busy || !dirty} onClick={() => void save()}>{tr('settingsMail.save')}</Button>
      </div>
    </>
  );
}
