import { useState } from 'preact/hooks';
import type { VNode } from 'preact';
import type { AssistantId } from '../../../../src/shared/assistants.ts';
import { KNOWN_ASSISTANTS } from '../../../../src/shared/assistants.ts';
import type { FlowCardStep, FlowRoutineView } from '../../../../src/shared/api.ts';
import { t, appState } from '../../store.ts';
import { api } from '../../api.ts';
import { shownModelText } from '../../model-names.ts';
import { readyAssistant } from '../../models.ts';
import { ModelText } from '../ModelText.tsx';
import { ModelMenu } from '../ModelPicker.tsx';
import { Button, PopoverMenu } from '../../design/primitives.tsx';
import { showToast } from '../../toast.ts';

/**
 * The model of an AI step, on its card (plan of Flujos, tanda 3): a short menu with «Por defecto», the
 * model the step runs now and the person's Favoritos; everything else — every provider the person has,
 * whichever assistant it serves, each under its provider — appears on searching, with no assistant
 * selector: what is chosen is a model. A step is a short question, so a model of another assistant
 * serves it just as well: choosing it only writes `modelo` and never moves the routine's assistant.
 * The choice is another version of the same flow, kept by the server at once, with no session; the
 * card reads the new version back.
 */
export function StepModel({ step, routineId, assistant, defaultModel, onSaved }: {
  step: FlowCardStep;
  routineId: string;
  assistant: AssistantId;
  defaultModel: string | null;
  onSaved: (v: FlowRoutineView) => void;
}): VNode {
  const tr = t.value;
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  // What the step says itself; null takes the routine's model or none, which is «Por defecto». The
  // default names the model it stands for: the routine's, which the run reads when the step says none.
  const own = step.ai?.own ?? null;
  const defaultLabel = defaultModel ? tr('flows.steps.modelDefaultNamed', { model: shownModelText(defaultModel) }) : tr('flows.steps.modelDefault');
  const label = own ? shownModelText(own) : defaultLabel;
  // Every known assistant's providers are offered, the catalogue's own models only for the one that
  // is ready: an AI step is a short question, and a provider is called directly even before that
  // assistant's program is downloaded, so those models work just as well.
  const ready = appState.value?.ready ?? [assistant];
  const serving = readyAssistant(ready);
  const also = KNOWN_ASSISTANTS.find((a) => a !== serving);
  const pick = async (ref: string | null) => {
    setOpen(false);
    if (ref === own) return;
    setBusy(true);
    try {
      const next = await api.setFlowStepModel(routineId, step.id, ref);
      showToast(tr('flows.steps.modelSaved'), undefined);
      onSaved(next);
    } catch {
      showToast(tr('flows.steps.modelFailed'), undefined, { alert: true });
    } finally {
      setBusy(false);
    }
  };
  return (
    <PopoverMenu
      open={open}
      onClose={() => setOpen(false)}
      role="dialog"
      label={tr('flows.steps.model')}
      side="bottom"
      sheet
      class="bt-popover bt-model-popover"
      trigger={
        <Button
          variant="ghost"
          size="sm"
          iconRight="chevron-down"
          active={open}
          disabled={busy}
          class="bt-model-btn"
          title={label}
          ariaLabel={`${tr('flows.steps.model')}: ${label}`}
          ariaExpanded={open}
          ariaHaspopup="dialog"
          onClick={() => setOpen(!open)}
        >
          <span class="bt-model-btn-label"><ModelText text={label} /></span>
        </Button>
      }
    >
      <ModelMenu value={own} assistant={serving} {...(also ? { also } : {})} onPick={(ref) => void pick(ref)} noneLabel={defaultLabel} onNone={() => void pick(null)} hideDefault brief />
    </PopoverMenu>
  );
}
