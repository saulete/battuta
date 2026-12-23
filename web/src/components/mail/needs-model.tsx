import { useEffect, useRef, useState } from 'preact/hooks';
import { KNOWN_ASSISTANTS } from '../../../../src/shared/assistants.ts';
import { api } from '../../api.ts';
import { Button, PopoverMenu } from '../../design/primitives.tsx';
import { labelOf, opencodeFreeList, readyAssistant } from '../../models.ts';
import { appState, go, t } from '../../store.ts';
import { showToast } from '../../toast.ts';
import { ModelMenu } from '../ModelPicker.tsx';
import { ModelText } from '../ModelText.tsx';

/**
 * «Preparar borrador» or «Resumir el hilo» without a model: what is missing, what will leave Battuta
 * and the menu to choose it, in the place of the click. Choosing here is only for what the person
 * asks for by hand: the automatic drafts, which send and spend on their own, are left off and stay a
 * choice of Ajustes › Correo, whose link closes nothing (the window and its text wait in Correo).
 * Nothing is asked of the model until the person clicks again.
 */
export function MailNeedsModel({ title, action, onChosen }: {
  title: string;
  /** The button to click again once the model is chosen. */
  action: string;
  onChosen?: () => void;
}): preact.JSX.Element {
  const tr = t.value;
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [model, setModel] = useState<string | null>(null);
  const box = useRef<HTMLDivElement>(null);
  // The click that brought it gets its answer: the focus goes to the way out, with the group's name.
  useEffect(() => { box.current?.querySelector<HTMLElement>('button')?.focus(); }, []);

  const serving = readyAssistant(appState.value?.ready ?? []);
  const also = KNOWN_ASSISTANTS.find((a) => a !== serving);
  const free = !!model && (model.startsWith('opencode/') || !!opencodeFreeList.value?.models.some((m) => m.value === model));
  const pick = async (ref: string): Promise<void> => {
    setOpen(false);
    if (busy) return;
    setBusy(true);
    try {
      await api.mail.saveSettings({ reply: { model: ref, auto: false } });
      setModel(ref);
      onChosen?.();
    } catch {
      showToast(tr('settingsMail.failed'), undefined, { alert: true });
    } finally { setBusy(false); }
  };

  return (
    <div class="bt-mail-needs-model" role="group" aria-label={title} data-mail-needs-model ref={box}>
      <strong>{model ? tr('mail.needsModelReady', { action }) : title}</strong>
      <PopoverMenu
        open={open}
        onClose={() => setOpen(false)}
        role="dialog"
        label={tr('mail.rulesOnlyAction')}
        side="top"
        sheet
        class="bt-popover bt-model-popover"
        trigger={(
          <Button size="sm" iconRight="chevron-down" disabled={busy} ariaExpanded={open} ariaHaspopup="dialog" onClick={() => setOpen((v) => !v)}>
            {model ? <ModelText text={labelOf(model)} /> : tr('mail.rulesOnlyAction')}
          </Button>
        )}
      >
        <ModelMenu value={model} assistant={serving} {...(also ? { also } : {})} onPick={(ref) => void pick(ref)} />
      </PopoverMenu>
      <p><strong>{tr('settingsMail.whatLeaves')}:</strong> {tr('mail.needsModelLeaves')}</p>
      {free ? <p><strong>{tr('settingsMail.freeTitle')}:</strong> {tr('settingsMail.freeBody')}</p> : null}
      <p>{tr('mail.needsModelOnly')}</p>
      <Button variant="link" size="sm" onClick={() => go('settings', 'mail')}>{tr('mail.noAccountsAction')}</Button>
    </div>
  );
}
