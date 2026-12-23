import { useRef, useState } from 'preact/hooks';
import type { ComponentChildren, VNode } from 'preact';
import { ASSISTANT_NAMES, firstReadyAssistant } from '../../../../src/shared/assistants.ts';
import { ModelMenu } from '../../components/ModelPicker.tsx';
import { ModelText } from '../../components/ModelText.tsx';
import { Button, Field, Input, PopoverMenu, Select, Sheet } from '../../design/primitives.tsx';
import { shownModelText } from '../../model-names.ts';
import { assistantsOfModel } from '../../models.ts';
import { appState, t } from '../../store.ts';

/** What a task's session is started with; null, the default one. */
export interface TaskEngineValue { assistant: string | null; model: string | null }
export type TaskEngineChange = Partial<TaskEngineValue>;
/** `read`: what the control showed when it was opened, the `before` of the save. It may answer with the task as it is now. */
type OnEngine = (change: TaskEngineChange, read: TaskEngineChange) => void | Promise<{ model: string | null } | null>;

/** With no assistant of its own, a task starts with the first one ready. */
const startsWith = (assistant: string | null): string => assistant ?? firstReadyAssistant(appState.value?.ready);

/**
 * «Avanzado» of a task (its data and its «Editar»): the assistant, the model and, once it has a
 * session, where it works. Folded, it says what is not the default.
 */
export function TaskAdvanced({ id, value, place, engine = true, elevated = true, disabled, onChange, children }: {
  id: string;
  value: TaskEngineValue;
  /** Where its session works, when that is not the project's folder. */
  place?: string | null;
  /** A main task has no assistant of its own: only its place. */
  engine?: boolean;
  /** A sheet of its own, or a fold inside another one (the form). */
  elevated?: boolean;
  disabled: boolean;
  onChange: OnEngine;
  children?: ComponentChildren;
}): VNode {
  const tr = t.value;
  const [open, setOpen] = useState(false);
  const own = [
    engine && value.assistant ? (ASSISTANT_NAMES as Record<string, string>)[value.assistant] ?? value.assistant : null,
    engine && value.model ? shownModelText(value.model) : null,
    place,
  ].filter(Boolean).join(' · ');
  return (
    <Sheet class="bt-task-advanced" elevated={elevated} title={tr('tasks.advanced')} subtitle={!open && own ? own : undefined} fold={{ open, onToggle: () => setOpen(!open) }}>
      <div class="bt-task-meta">
        {engine ? <TaskEngine id={id} value={value} disabled={disabled} onChange={onChange} /> : null}
        {children}
      </div>
    </Sheet>
  );
}

function TaskEngine({ id, value, disabled, onChange }: {
  id: string;
  value: TaskEngineValue;
  disabled: boolean;
  onChange: OnEngine;
}): VNode {
  const tr = t.value;
  const [menu, setMenu] = useState(false);
  /** The model shown when the menu opened: another tab may change it before one is picked. */
  const read = useRef<string | null>(null);
  const { assistant, model } = value;
  const shown = model ? shownModelText(model) : tr('tasks.modelPlaceholder');

  const pickAssistant = (next: string | null) => {
    // A model only the other one serves goes back to the default; one of a provider not known here stays.
    const served = model ? assistantsOfModel(model) : [];
    const drops = served.length > 0 && !served.includes(startsWith(next));
    void onChange({ assistant: next, ...(drops ? { model: null } : {}) }, { assistant, ...(drops ? { model } : {}) });
  };
  const pickModel = (next: string | null) => {
    setMenu(false);
    if (next !== read.current) void onChange({ model: next }, { model: read.current });
  };

  return (
    <>
      <Field id={`tp-assistant-${id}`} label={tr('tasks.assistant')}>
        <Select data-field="assistant" value={assistant ?? ''} disabled={disabled} onChange={(e) => pickAssistant((e.target as HTMLSelectElement).value || null)}>
          <option value="">{tr('tasks.modelPlaceholder')}</option>
          {Object.entries(ASSISTANT_NAMES).map(([key, name]) => <option key={key} value={key}>{name}</option>)}
        </Select>
      </Field>
      <Field label={tr('tasks.model')} labelFor={false}>
        <PopoverMenu
          open={menu}
          onClose={() => setMenu(false)}
          role="dialog"
          label={tr('tasks.model')}
          sheet
          class="bt-popover bt-model-popover"
          trigger={(
            <Button
              id={`tp-model-${id}`}
              size="sm"
              iconRight="chevron-down"
              class="bt-model-btn"
              disabled={disabled}
              title={shown}
              ariaLabel={`${tr('tasks.model')}: ${shown}`}
              ariaExpanded={menu}
              ariaHaspopup="dialog"
              onClick={() => { read.current = model; setMenu(!menu); }}
            >
              <span class="bt-model-btn-label"><ModelText text={shown} /></span>
            </Button>
          )}
        >
          <ModelMenu value={model} assistant={startsWith(assistant)} hideDefault noneLabel={tr('tasks.modelPlaceholder')} onNone={() => pickModel(null)} onPick={pickModel} />
        </PopoverMenu>
      </Field>
      <OtherModel id={id} model={model} disabled={disabled} onChange={onChange} />
    </>
  );
}

/**
 * «Otro modelo»: the identifier of one the selector does not offer. Saved on leaving the field or
 * with Enter, and then empty: the selector above shows the model, and takes it back to the default.
 */
function OtherModel({ id, model, disabled, onChange }: { id: string; model: string | null; disabled: boolean; onChange: OnEngine }): VNode {
  const tr = t.value;
  const [text, setText] = useState('');
  /** The model there was when the writing began: another tab may change it before the save. */
  const read = useRef(model);
  const save = async () => {
    const next = text.trim();
    if (!next || next === read.current) { setText(''); return; }
    const now = await onChange({ model: next }, { model: read.current });
    // Not saved: what was written stays, to save it again on top of the model there is now.
    if (now === null) return;
    if (now && now.model !== next) read.current = now.model;
    else setText('');
  };
  return (
    <Field id={`tp-other-model-${id}`} label={tr('tasks.otherModel')} hint={tr('tasks.otherModelHint')}>
      <Input
        type="text"
        data-field="model"
        value={text}
        disabled={disabled}
        onInput={(e) => {
          if (!text) read.current = model;
          setText((e.target as HTMLInputElement).value);
        }}
        onBlur={() => void save()}
        onKeyDown={(e) => {
          if (e.key !== 'Enter') return;
          e.preventDefault();
          (e.target as HTMLInputElement).blur();
        }}
      />
    </Field>
  );
}
